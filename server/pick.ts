import type { Database } from "bun:sqlite";
import { refreshEstimates } from "./area.ts";
import { resolveHome } from "./feeds/home.ts";
import { countryName } from "./feeds/places.ts";
import { pool } from "./matches.ts";

/** The places the night picks from, in the order it serves them. */
export const GROUPS = ["near", "country", "remote", "elsewhere"] as const;
export type Group = (typeof GROUPS)[number];
export type Counts = Record<Group, number>;

/** How the night's limit is shared: near home and the country together, remote, everywhere else. Three whole numbers that sum to 100. */
export type Shares = { home: number; remote: number; elsewhere: number };
export const DEFAULT_SHARES: Shares = { home: 50, remote: 25, elsewhere: 25 };

/**
 * Make three shares that sum to 100. Numbers that already do are kept; otherwise they are scaled to 100 (the rounding left over goes to the
 * biggest share) and `note` says so. Three zeros go back to the default.
 */
export function normaliseShares(s: Shares): { shares: Shares; note: string } {
  const sum = s.home + s.remote + s.elsewhere;
  if (sum === 100) return { shares: s, note: "" };
  const was = `${s.home} + ${s.remote} + ${s.elsewhere} = ${sum}`;
  if (sum <= 0) return { shares: DEFAULT_SHARES, note: `The shares were all 0, so the default ${DEFAULT_SHARES.home} / ${DEFAULT_SHARES.remote} / ${DEFAULT_SHARES.elsewhere} is used.` };
  const keys = ["home", "remote", "elsewhere"] as const;
  const out = { home: 0, remote: 0, elsewhere: 0 };
  for (const k of keys) out[k] = Math.floor((s[k] * 100) / sum);
  const biggest = keys.reduce((a, k) => (s[k] > s[a] ? k : a), "home" as (typeof keys)[number]);
  out[biggest] += 100 - out.home - out.remote - out.elsewhere;
  return { shares: out, note: `The shares did not add up to 100 (${was}), so they were scaled to ${out.home} / ${out.remote} / ${out.elsewhere}.` };
}

/**
 * How many to take from each group. The limit is cut by the shares (home and country together get `home`, near home first, then the
 * country with what is left of that half). A group that has too few gives what it did not use to the next group in the order near,
 * country, remote, elsewhere, and after the last back to the first, until the whole limit is used or nothing is left.
 */
export function split(limit: number, shares: Shares, have: Counts): Counts {
  const share = (pct: number): number => Math.floor((limit * pct) / 100);
  const half = share(shares.home);
  const remote = share(shares.remote);
  const elsewhere = Math.max(0, limit - half - remote);
  const take: Counts = { near: 0, country: 0, remote: 0, elsewhere: 0 };
  take.near = Math.min(have.near, half);
  take.country = Math.min(have.country, half - take.near);
  take.remote = Math.min(have.remote, remote);
  take.elsewhere = Math.min(have.elsewhere, elsewhere);
  // What each group was meant to take and did not: the near share is `half`, the country's is what the near group left of it.
  const quota: Counts = { near: half, country: half - take.near, remote, elsewhere };
  let spare = 0;
  for (const g of GROUPS) {
    // Short groups pass their unused share on, in order, each to the groups after it (cyclic).
    // Near home's unused part is already the country's quota, so near passes nothing on by itself.
    const unused = quota[g] - take[g];
    if (g === "near" || unused <= 0 || have[g] > take[g]) continue;
    spare += unused;
    const at = GROUPS.indexOf(g);
    for (let i = 1; i < GROUPS.length && spare > 0; i++) {
      const next = GROUPS[(at + i) % GROUPS.length]!;
      const add = Math.min(spare, have[next] - take[next]);
      take[next] += add;
      spare -= add;
    }
  }
  return take;
}

export type Picked = { ids: number[]; have: Counts; taken: Counts; country: string; byPlace: boolean };

const groupOf = (cls: string): Group => (cls === "near" ? "near" : cls === "cz" ? "country" : cls === "rok" || cls === "run" || cls === "rno" ? "remote" : "elsewhere");

/**
 * Choose the ids to score: open postings with no score, grouped by place (near home, the owner's country, remote, the rest) and cut by the
 * shares. Inside a group: best quick estimate first, newest first on a tie. Without a home set, `byPlace` is false and nothing is chosen
 * here (the caller keeps picking by keywords).
 */
export function pickByPlace(db: Database, limit: number, shares: Shares): Picked {
  const person = resolveHome(db);
  const have: Counts = { near: 0, country: 0, remote: 0, elsewhere: 0 };
  const taken: Counts = { near: 0, country: 0, remote: 0, elsewhere: 0 };
  const country = (person.isDefault ? null : countryName(person.cc)) ?? "your country";
  if (person.isDefault) return { ids: [], have, taken, country, byPlace: false };
  refreshEstimates(db);
  const by: Record<Group, { id: number; estimate: number }[]> = { near: [], country: [], remote: [], elsewhere: [] };
  for (const r of pool(db, person.scope)) by[groupOf(r.cls)].push(r);
  for (const g of GROUPS) {
    have[g] = by[g].length;
    by[g].sort((a, b) => b.estimate - a.estimate || b.id - a.id);
  }
  const take = split(limit, shares, have);
  const ids: number[] = [];
  for (const g of GROUPS) {
    taken[g] = take[g];
    ids.push(...by[g].slice(0, take[g]).map((r) => r.id));
  }
  return { ids, have, taken, country, byPlace: true };
}

/** The funnel in plain words: "38 near home, 61 in Czechia, 96 remote, 225 elsewhere". */
export function haveLine(have: Counts, country: string): string {
  return `${have.near} near home, ${have.country} in ${country}, ${have.remote} remote, ${have.elsewhere} elsewhere`;
}

/** "picked 10 near home, 5 remote, 5 elsewhere": groups with nothing picked are left out. */
export function takenLine(taken: Counts, country: string): string {
  const parts = GROUPS.filter((g) => taken[g] > 0).map((g) => `${taken[g]} ${g === "near" ? "near home" : g === "country" ? `in ${country}` : g}`);
  return `picked ${parts.length ? parts.join(", ") : "nothing"}`;
}
