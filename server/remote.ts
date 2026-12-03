/**
 * The Remote view's server side: the facts each fully remote posting states (read by patterns, see remoteFacts.ts), the person's
 * working day, the hours the two share, and the list with its four filters.
 */
import type { Database } from "bun:sqlite";
import { refreshEstimates } from "./area.ts";
import { Refused } from "./applications.ts";
import { resolveHome } from "./feeds/home.ts";
import { EUROPE, gazetteer, km } from "./feeds/places.ts";
import { reclassifyAll } from "./feeds/store.ts";
import { settleRemote } from "./feeds/remoteWording.ts";
import { logoKeys } from "./logos.ts";
import { verdictOf, type Verdict } from "./matches.ts";
import { placePostings, companyKey } from "./placing.ts";
import { PERSON } from "./profile.ts";
import { areaName, canHire, readFacts, type Extra, type Facts, type Hours, type Source } from "./remoteFacts.ts";
import { addDays, dayOf, isZone, momentOf, workDay } from "./zones.ts";
import { DEFAULT_END, DEFAULT_START, workingDay, workingDayView, type WorkingDay } from "./workingDay.ts";

/** The version of the reading: a change in the patterns raises it, and every posting is read again. */
export const FACTS_VERSION = 1;
/** How much of a posting's text is read: the first 40 000 characters. */
const MAX_TEXT = 40_000;
/** The hours a person must share with a team for the filter "4 h or more together". */
export const TOGETHER_HOURS = 4;
/** The team's day when a posting names only a zone: the same day as the person's default. */
const TEAM_START = DEFAULT_START;
const TEAM_END = DEFAULT_END;

// ---- hours the person and a team share --------------------------------------------------------------------------------

export type Together = {
  state: "core" | "zone" | "async" | "unknown";
  /** The team's zone and local hours, when stated. */
  teamZone: string;
  teamFrom: number | null;
  teamTo: number | null;
  /** The team's hours on the person's clock, minutes from midnight of the person's day (may be below 0 or above 1440). Null for async and unknown. */
  yourFrom: number | null;
  yourTo: number | null;
  /** Hours shared with the person's working day, in steps of half an hour; null for async and unknown. */
  together: number | null;
};

/**
 * The hours a team and the person share on the working day nearest `now`. Zones carry daylight saving: the same team is an hour
 * further away for some weeks of the year, and the answer follows the date.
 */
export function sharedHours(you: WorkingDay, h: Pick<Hours, "kind" | "zone" | "from" | "to">, now: Date): Together {
  const none = { teamZone: h.zone, teamFrom: h.from, teamTo: h.to, yourFrom: null, yourTo: null, together: null };
  if (h.kind === "async") return { state: "async", ...none, teamZone: "", teamFrom: null, teamTo: null };
  if ((h.kind !== "core" && h.kind !== "zone") || !isZone(h.zone)) return { state: "unknown", ...none, teamZone: "", teamFrom: null, teamTo: null };
  const from = h.kind === "core" && h.from !== null ? h.from : TEAM_START;
  const to = h.kind === "core" && h.to !== null ? h.to : TEAM_END;
  const day = workDay(you.zone, now.getTime());
  const ps = momentOf(day, you.start, you.zone);
  const pe = momentOf(day, you.end, you.zone);
  const midnight = momentOf(day, 0, you.zone);
  const base = dayOf(h.zone, ps);
  let best: { overlap: number; near: number; s: number; e: number } | null = null;
  for (const n of [-1, 0, 1]) {
    const d = addDays(base, n);
    const s = momentOf(d, from, h.zone);
    const e = momentOf(d, to, h.zone);
    const overlap = Math.max(0, Math.min(pe, e) - Math.max(ps, s));
    const near = Math.abs(s - ps);
    if (!best || overlap > best.overlap || (overlap === best.overlap && near < best.near)) best = { overlap, near, s, e };
  }
  const b = best as { overlap: number; s: number; e: number };
  return {
    state: h.kind,
    teamZone: h.zone,
    teamFrom: h.kind === "core" ? from : null,
    teamTo: h.kind === "core" ? to : null,
    yourFrom: Math.round((b.s - midnight) / 60000),
    yourTo: Math.round((b.e - midnight) / 60000),
    together: Math.round(b.overlap / 60000 / 30) / 2,
  };
}

// ---- reading the postings ---------------------------------------------------------------------------------------------

type PendingRow = { id: number; company: string; title: string; place_raw: string; places: string; remote: number | null; scope_hint: string; cc_hint: string | null; text: string };

const jsonList = (s: string): string[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
const placesOf = (s: string): { city: string | null; cc: string }[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as { city: string | null; cc: string }[]) : [];
  } catch {
    return [];
  }
};

const save = (db: Database, id: number, f: Facts, at: string): void => {
  db.query(
    `INSERT OR REPLACE INTO remote_facts (posting, version, read_at, area_kind, area_codes, area_source, area_text, contract, contract_source, contract_text,
       hours_kind, hours_zone, hours_from, hours_to, hours_source, hours_text, pay_min, pay_max, pay_currency, pay_period, pay_by_country, pay_source, pay_text,
       travel_count, travel_source, travel_text, kind, kind_source, extras)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, FACTS_VERSION, at, f.area.kind, JSON.stringify(f.area.codes), f.area.source, f.area.text, f.contract.kind, f.contract.source, f.contract.text,
    f.hours.kind, f.hours.zone, f.hours.from, f.hours.to, f.hours.source, f.hours.text, f.pay.min, f.pay.max, f.pay.currency, f.pay.period, f.pay.byCountry ? 1 : 0, f.pay.source, f.pay.text,
    f.travel.count, f.travel.source, f.travel.text, f.kind.value, f.kind.source, JSON.stringify(f.extras),
  );
};

export type ReadResult = { read: number; changed: number; left: number };

/**
 * Read one batch of the postings that have not been read for this version: settle whether each is fully remote (the `remote` flag
 * follows the rule), and read the facts of the ones that are. A posting that changed kind is classified again, and, with
 * `place`, placed again (a posting that is not remote gets its place, one that is remote loses it). By patterns only; nothing is asked of anyone.
 */
export function readPending(db: Database, now: Date, o: { limit?: number; place?: boolean } = {}): ReadResult {
  const rows = db
    .query(
      `SELECT id, company, title, place_raw, places, remote, scope_hint, cc_hint, substr(text, 1, ${MAX_TEXT}) AS text FROM postings WHERE remote_v < ? AND closed_at IS NULL ORDER BY id LIMIT ?`,
    )
    .all(FACTS_VERSION, o.limit ?? 300) as PendingRow[];
  if (!rows.length) return { read: 0, changed: 0, left: 0 };
  const at = now.toISOString();
  const changed: number[] = [];
  db.transaction(() => {
    for (const r of rows) {
      const places = placesOf(r.places);
      const flag = r.remote === null ? null : r.remote === 1;
      const next = settleRemote({ flag, place: r.place_raw, title: r.title, text: r.text, hasCity: places.some((p) => p.city) });
      if (next !== flag) {
        db.query("UPDATE postings SET remote = ? WHERE id = ?").run(next === null ? null : next ? 1 : 0, r.id);
        changed.push(r.id);
      }
      if (next === true) {
        const feedCodes = [...jsonList(r.scope_hint), ...(r.cc_hint ? [r.cc_hint] : []), ...places.map((p) => p.cc)];
        save(db, r.id, readFacts({ title: r.title, place: r.place_raw, text: r.text, feedCodes, companyAllRemote: null }), at);
      } else db.query("DELETE FROM remote_facts WHERE posting = ?").run(r.id);
      db.query("UPDATE postings SET remote_v = ? WHERE id = ?").run(FACTS_VERSION, r.id);
    }
  })();
  if (changed.length) {
    reclassifyAll(db, resolveHome(db), changed);
    if (o.place) placePostings(db, now);
  }
  return { read: rows.length, changed: changed.length, left: pending(db) };
}

/** How many open postings wait to be read. */
export const pending = (db: Database): number => (db.query("SELECT COUNT(*) AS n FROM postings WHERE remote_v < ? AND closed_at IS NULL").get(FACTS_VERSION) as { n: number }).n;

/** Read everything that waits, batch by batch, and place once at the end. For tests and the command line; the server uses `RemoteReader`. */
export function readAllPending(db: Database, now: Date, limit = 500): ReadResult {
  let read = 0;
  let changed = 0;
  for (;;) {
    const r = readPending(db, now, { limit });
    read += r.read;
    changed += r.changed;
    if (!r.read) break;
  }
  if (changed) placePostings(db, now);
  return { read, changed, left: pending(db) };
}

/**
 * Reads the stored postings once after the migration (and every posting that is new or has a new text), a small batch at a time with a
 * pause between batches, so the server answers while it works: 30 000 postings are a minute or so of work in 100-posting steps of about a tenth of a second each.
 */
export class RemoteReader {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private cancelled = false;
  constructor(private d: { db: Database; now: () => Date; batch?: number; pauseMs?: number; everyMs?: number }) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.cancelled = false;
    this.later(0);
  }

  stop(): void {
    this.stopped = true;
    this.cancelled = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private later(ms: number): void {
    this.timer = setTimeout(() => void this.run().then(() => this.d.everyMs && !this.stopped && this.later(this.d.everyMs)), ms);
    this.timer.unref?.();
  }

  /** Read all that waits, in batches, with a pause between them (so other requests are served). Never throws. */
  async run(): Promise<ReadResult> {
    let total = { read: 0, changed: 0, left: 0 };
    try {
      while (!this.cancelled) {
        const r = readPending(this.d.db, this.d.now(), { limit: this.d.batch ?? 100 });
        total = { read: total.read + r.read, changed: total.changed + r.changed, left: r.left };
        if (!r.read) break;
        await new Promise((res) => setTimeout(res, this.d.pauseMs ?? 5));
      }
      if (total.changed) placePostings(this.d.db, this.d.now());
    } catch (e) {
      console.error("remote facts:", e instanceof Error ? e.message : String(e));
    }
    return total;
  }
}

// ---- the list ---------------------------------------------------------------------------------------------------------

type FactsRow = {
  area_kind: string; area_codes: string; area_source: string; area_text: string; contract: string; contract_source: string; contract_text: string;
  hours_kind: string; hours_zone: string; hours_from: number | null; hours_to: number | null; hours_source: string; hours_text: string;
  pay_min: number | null; pay_max: number | null; pay_currency: string; pay_period: string; pay_by_country: number; pay_source: string; pay_text: string;
  travel_count: number | null; travel_source: string; travel_text: string; kind: string; kind_source: string; extras: string;
};

const src = (s: string): Source => (s === "posting" || s === "feed" || s === "company" ? s : "");

export type RemoteFactsOut = {
  /** Can a company that hires like this hire the person in their home country: "yes", "unclear" (the posting does not say) or "no". `why` says it in a few words. */
  canHire: { answer: "yes" | "unclear" | "no"; why: string };
  hiring: { kind: string; codes: string[]; name: string; source: Source; text: string };
  contract: { kind: "employee" | "partner" | "contractor" | ""; /** True for an employee, also through a partner company. */ employee: boolean; source: Source; text: string };
  hours: Together & { source: Source; text: string };
  pay: { shown: boolean; min: number | null; max: number | null; currency: string; period: string; byCountry: boolean; source: Source; text: string };
  travel: { count: number | null; source: Source; text: string };
  kind: { value: "whole" | "allowed" | ""; source: Source };
  extras: Extra[];
};

/** Whether a company's open postings are all fully remote (null for a company with one posting: that says nothing). Read when the list is made, so it is always current. */
function companyKinds(db: Database, company?: string): Map<string, boolean | null> {
  const rows = (company === undefined
    ? db.query("SELECT company, COUNT(*) AS n, SUM(remote = 1) AS r FROM postings WHERE closed_at IS NULL GROUP BY company").all()
    : db.query("SELECT company, COUNT(*) AS n, SUM(remote = 1) AS r FROM postings WHERE closed_at IS NULL AND company = ? GROUP BY company").all(company)) as { company: string; n: number; r: number }[];
  return new Map(rows.map((r) => [r.company, r.n < 2 ? null : r.r === r.n]));
}

function factsOut(f: FactsRow, you: WorkingDay, homeCc: string, now: Date, wholeCompany: boolean | null): RemoteFactsOut {
  const codes = jsonList(f.area_codes);
  const area = { kind: f.area_kind as "worldwide" | "region" | "countries" | "country" | "", codes, source: src(f.area_source), text: f.area_text };
  const answer = canHire(area, homeCc, EUROPE);
  const name = areaName(area);
  const contract = f.contract === "employee" || f.contract === "partner" || f.contract === "contractor" ? f.contract : "";
  const together = sharedHours(you, { kind: f.hours_kind as Hours["kind"], zone: f.hours_zone, from: f.hours_from, to: f.hours_to }, now);
  const shown = f.pay_min !== null || f.pay_max !== null;
  return {
    canHire: { answer, why: answer === "unclear" ? "the posting does not say who it hires" : answer === "yes" ? (area.kind === "worldwide" ? "hires worldwide" : `hires in ${name}`) : `hires ${name}` },
    hiring: { kind: area.kind, codes, name, source: area.source, text: area.text },
    contract: { kind: contract, employee: contract === "employee" || contract === "partner", source: src(f.contract_source), text: f.contract_text },
    hours: { ...together, source: src(f.hours_source), text: f.hours_text },
    pay: { shown, min: f.pay_min, max: f.pay_max, currency: f.pay_currency, period: f.pay_period, byCountry: f.pay_by_country === 1, source: src(f.pay_source), text: f.pay_text },
    travel: { count: f.travel_count, source: src(f.travel_source), text: f.travel_text },
    // What the posting says about itself wins; else what the company's other postings show.
    kind: f.kind === "whole" || f.kind === "allowed" ? { value: f.kind, source: src(f.kind_source) } : wholeCompany === null ? { value: "", source: "" } : { value: wholeCompany ? "whole" : "allowed", source: "company" },
    extras: (JSON.parse(f.extras || "[]") as Extra[]).filter((x) => typeof x?.text === "string"),
  };
}

export type RemotePosting = {
  id: number;
  title: string;
  company: string;
  companyKey: string;
  hasLogo: boolean;
  /** The label the posting has: "Remote · worldwide", "Remote · Brazil only", "Remote · region not stated". */
  label: string;
  url: string | null;
  score: number | null;
  verdict: Verdict | null;
  stale: boolean;
  estimate: number;
  /** Where the company sits (an office with a point, else the seat Wikidata names), for "where the team is"; null when no table knows a place. Never guessed. */
  seat: Seat | null;
  facts: RemoteFactsOut;
};

export type Seat = { lat: number; lon: number; /** The city, "" when only a point is known and no city is near it. */ place: string };

/** The nearest city of the bundled gazetteer within 40 km of a point: the name for a seat that is only a point. */
function cityNear(lat: number, lon: number): string {
  let best: { name: string; d: number } | null = null;
  const seen = new Set<unknown>();
  for (const c of gazetteer().values()) {
    if (seen.has(c)) continue;
    seen.add(c);
    const d = km(lat, lon, c.lat, c.lon);
    if (d <= 40 && (!best || d < best.d)) best = { name: c.name, d };
  }
  return best?.name ?? "";
}

/** One seat for each company that has one: the first office with a point (the company's own page, or one the person typed, before OpenStreetMap's), else a seat Wikidata names. */
function seatsOf(db: Database, keys: string[]): Map<string, Seat> {
  const out = new Map<string, Seat>();
  if (!keys.length) return out;
  const offices = db
    .query("SELECT company_key AS k, city, lat, lon FROM company_offices WHERE lat IS NOT NULL AND lon IS NOT NULL ORDER BY CASE source WHEN 'hand' THEN 0 WHEN 'page' THEN 1 ELSE 2 END, id")
    .all() as { k: string; city: string; lat: number; lon: number }[];
  for (const o of offices) if (!out.has(o.k)) out.set(o.k, { lat: o.lat, lon: o.lon, place: o.city });
  for (const s of db.query("SELECT company_key AS k, lat, lon FROM wikidata_seats ORDER BY rowid").all() as { k: string; lat: number; lon: number }[]) {
    if (!out.has(s.k)) out.set(s.k, { lat: s.lat, lon: s.lon, place: cityNear(s.lat, s.lon) });
  }
  const want = new Set(keys);
  for (const k of out.keys()) if (!want.has(k)) out.delete(k);
  return out;
}

export const REMOTE_FILTERS = ["canHire", "together", "employee", "pay"] as const;
export type RemoteFilter = (typeof REMOTE_FILTERS)[number];
export type RemoteQuery = { filters: Record<RemoteFilter, boolean>; limit: number };
export const DEFAULT_REMOTE_LIMIT = 100;
export const MAX_REMOTE_LIMIT = 500;

export type RemoteResult = {
  you: { homeCc: string; workingDay: { start: string; end: string; timeZone: string; timeZoneIsDefault: boolean } };
  filters: Record<RemoteFilter, boolean>;
  /** `total` remote jobs; `shown` pass the filters (before the limit); `hidden` do not. `byFilter`: how many pass each filter alone. `unread`: postings still waiting to be read (not in the list yet). */
  counts: { total: number; shown: number; hidden: number; byFilter: Record<RemoteFilter, number>; unread: number };
  /** The least hours together the filter `together` asks for. */
  togetherHours: number;
  postings: RemotePosting[];
};

const passes: Record<RemoteFilter, (f: RemoteFactsOut) => boolean> = {
  // "Unclear" is let through: the posting does not say no.
  canHire: (f) => f.canHire.answer !== "no",
  // Async and unknown hours are let through; it is the person's call.
  together: (f) => f.hours.together === null || f.hours.together >= TOGETHER_HOURS,
  employee: (f) => f.contract.employee,
  pay: (f) => f.pay.shown,
};

/** The query of `GET /api/remote`: `canHire=1`, `together=1`, `employee=1`, `pay=1` and `limit`. */
export function readRemoteQuery(q: URLSearchParams): RemoteQuery {
  const raw = q.get("limit");
  const limit = raw === null || raw === "" ? DEFAULT_REMOTE_LIMIT : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_REMOTE_LIMIT) throw new Refused(`limit is a whole number from 1 to ${MAX_REMOTE_LIMIT}`);
  return { filters: Object.fromEntries(REMOTE_FILTERS.map((k) => [k, q.get(k) === "1"])) as Record<RemoteFilter, boolean>, limit };
}

type ListRow = FactsRow & { id: number; title: string; company: string; label: string; url: string | null; estimate: number | null; score: number | null; verdict: string | null; old: number | null };

const SELECT = `SELECT p.id, p.title, p.company, p.place_label AS label, p.url, p.estimate, m.score, m.verdict,
    m.profile_version <> (SELECT profile_version FROM people WHERE id = ${PERSON}) AS old, f.*
  FROM postings p JOIN remote_facts f ON f.posting = p.id LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON}`;

const asPosting = (r: ListRow, you: WorkingDay, cc: string, now: Date, logos: Set<string>, kinds: Map<string, boolean | null>, seats: Map<string, Seat>): RemotePosting => ({
  id: r.id,
  title: r.title,
  company: r.company,
  companyKey: companyKey(r.company),
  hasLogo: logos.has(companyKey(r.company)),
  label: r.label,
  url: r.url,
  score: r.score,
  verdict: r.score === null ? null : ((r.verdict as Verdict | null) ?? verdictOf(r.score)),
  stale: r.old === 1,
  estimate: r.estimate ?? 0,
  seat: seats.get(companyKey(r.company)) ?? null,
  facts: factsOut(r, you, cc, now, kinds.get(r.company) ?? null),
});

/** The fully remote postings the person may see, with their facts, the four filters applied, and the counts the page needs. */
export function remoteList(db: Database, q: RemoteQuery, now: Date): RemoteResult {
  // A small batch of what waits is read before the answer: the list is then complete without a wait for the background reader.
  readPending(db, now, { limit: 100, place: true });
  refreshEstimates(db);
  const person = resolveHome(db);
  const you = workingDay(db);
  const logos = logoKeys(db);
  const kinds = companyKinds(db);
  const rows = db
    .query(
      `${SELECT} WHERE p.closed_at IS NULL AND p.remote = 1 AND (p.owner IS NULL OR p.owner = ${PERSON}) AND (m.id IS NULL OR m.state <> 'dismissed')
       AND NOT EXISTS (SELECT 1 FROM posting_dismissals d WHERE d.posting = p.id AND d.person = ${PERSON})`,
    )
    .all() as ListRow[];
  const seats = seatsOf(db, [...new Set(rows.map((r) => companyKey(r.company)))]);
  const all = rows.map((r) => asPosting(r, you, person.cc, now, logos, kinds, seats));
  const on = REMOTE_FILTERS.filter((k) => q.filters[k]);
  const shown = all.filter((p) => on.every((k) => passes[k](p.facts)));
  const byFilter = Object.fromEntries(REMOTE_FILTERS.map((k) => [k, all.filter((p) => passes[k](p.facts)).length])) as Record<RemoteFilter, number>;
  // Best first: scored, then by the quick estimate; a job the posting closes to the person's country goes after the open ones.
  const rank = (a: RemotePosting, b: RemotePosting): number =>
    Number(a.facts.canHire.answer === "no") - Number(b.facts.canHire.answer === "no") || (b.score ?? -1) - (a.score ?? -1) || b.estimate - a.estimate || b.id - a.id;
  return {
    you: { homeCc: person.cc, workingDay: workingDayView(db) },
    filters: q.filters,
    counts: { total: all.length, shown: shown.length, hidden: all.length - shown.length, byFilter, unread: pending(db) },
    togetherHours: TOGETHER_HOURS,
    postings: shown.sort(rank).slice(0, q.limit),
  };
}

/** One posting's remote facts (for the side panel); null when the posting is not fully remote or its facts are not read yet. */
export function remoteFactsOf(db: Database, id: number, now: Date): RemotePosting | null {
  readPending(db, now, { limit: 100, place: true });
  const r = db.query(`${SELECT} WHERE p.id = ? AND p.remote = 1`).get(id) as ListRow | null;
  if (!r) return null;
  return asPosting(r, workingDay(db), resolveHome(db).cc, now, logoKeys(db), companyKinds(db, r.company), seatsOf(db, [companyKey(r.company)]));
}
