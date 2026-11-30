import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { personUser } from "./golem/select.ts";
import { ENDED, type GolemRuns } from "./golem/types.ts";
import { PERSON } from "./profile.ts";
import { finishRun } from "./scoring.ts";
import { cityKey, companyKey, mergeOffices, placePostings } from "./placing.ts";
import { scopeSql } from "./feeds/home.ts";
import type { Place } from "./feeds/places.ts";
import { noteResearcher, researcherOf, researcherRefusal } from "./researcher.ts";

/** An office of a company is read again after this long (or when the person asks). */
export const REREAD_MS = 90 * 86_400_000;
/** A read that failed is tried again after this long. */
export const RETRY_FAILED_MS = 7 * 86_400_000;
/** golem has this long to read one company. */
export const OFFICES_TIMEOUT_MS = 240_000;
const MAX_OFFICES = 10;

export type Office = { label: string; address: string; city: string; country: string; sourceUrl: string };
export type OfficeRow = Office & { id: number; company: string; lat: number | null; lon: number | null; foundAt: string; /** page, osm or hand. */ source: string };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Offices out of find_offices's answer, checked again here: golem's schema is the first check, this is the second. Bad rows are dropped. */
export function readOffices(out: unknown, wanted: string[] = []): Office[] {
  const list = typeof out === "object" && out !== null ? (out as { offices?: unknown }).offices : undefined;
  const found: Office[] = [];
  for (const item of Array.isArray(list) ? (list as unknown[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    const address = text(o["address"], 200);
    const city = text(o["city"], 80);
    if (!address || !city) continue;
    const url = text(o["source_url"], 300);
    found.push({ label: text(o["label"], 80) || city, address, city, country: text(o["country"], 80), sourceUrl: /^https?:\/\/\S+$/.test(url) ? url : "" });
  }
  // The offices in the cities the company's postings are in come first, so the cap never drops the city that is wanted.
  const want = new Set(wanted.map((c) => cityKey(c, null)));
  const rank = (o: Office): number => (want.has(cityKey(o.city, o.country)) ? 0 : 1);
  return found
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
    .slice(0, MAX_OFFICES)
    .map((x) => x.o);
}

/** The cities of a company's open postings, the most postings first (at most 10): what find_offices is told to look for first. Only place names, nothing about the person. */
export function companyCities(db: Database, company: string): string[] {
  const key = companyKey(company);
  const count = new Map<string, { name: string; n: number }>();
  for (const r of db.query("SELECT company, places FROM postings WHERE closed_at IS NULL AND remote IS NOT 1").all() as { company: string; places: string }[]) {
    if (companyKey(r.company) !== key) continue;
    let places: Place[] = [];
    try {
      places = JSON.parse(r.places) as Place[];
    } catch {
      continue;
    }
    for (const c of new Set(places.map((p) => p.city).filter((c): c is string => !!c))) {
      const k = cityKey(c, null);
      const e = count.get(k) ?? { name: c, n: 0 };
      e.n++;
      count.set(k, e);
    }
  }
  return [...count.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 10).map((e) => e.name);
}

/**
 * The one-time pass at start, no model and no geocoder: the city keys of the offices already stored are made again (the keys
 * of "110 00 Prague 1" and "602 00 Brno-Veveri" were never the city), the same address stored twice is made one, then every posting is placed again. Run twice, it
 * changes nothing the second time. Returns how many offices got another key.
 */
export function attachStoredOffices(db: Database, now: Date): number {
  let changed = 0;
  db.transaction(() => {
    const set = db.query("UPDATE OR IGNORE company_offices SET city_key = ? WHERE id = ?");
    for (const o of db.query("SELECT id, city, country, city_key FROM company_offices").all() as { id: number; city: string; country: string; city_key: string }[]) {
      const key = cityKey(o.city, o.country);
      if (key !== o.city_key && set.run(key, o.id).changes) changed++;
    }
  })();
  // Offices stored twice (the same address from two sources, spelled differently) become one.
  mergeOffices(db);
  placePostings(db, now);
  return changed;
}

/** Keep the offices of one company. Offices that are not in the new list go; the ones that stay keep their point. */
export function storeOffices(db: Database, company: string, offices: Office[], now: Date): number {
  const key = companyKey(company);
  const at = now.toISOString();
  db.transaction(() => {
    const keep: number[] = [];
    for (const o of offices) {
      const row = db
        .query(
          `INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (company_key, address, city_key) DO UPDATE SET label = excluded.label, country = excluded.country, source_url = excluded.source_url, found_at = excluded.found_at WHERE company_offices.source = 'page' RETURNING id`,
        )
        .get(key, company, o.label, o.address, o.city, cityKey(o.city, o.country), o.country, o.sourceUrl, at) as { id: number } | null;
      // The same address typed by the person or found in OpenStreetMap stays what it was.
      if (row) keep.push(row.id);
    }
    // A read that found nothing never wipes what an earlier one found. Only the page's own offices go: the person's and OpenStreetMap's stay.
    if (keep.length) db.query(`DELETE FROM company_offices WHERE company_key = ? AND source = 'page' AND id NOT IN (${keep.map(() => "?").join(",")})`).run(key, ...keep);
    // The same address from two sources is one office.
    mergeOffices(db);
    db.query("UPDATE postings SET office_id = NULL, place_how = '' WHERE office_id IS NOT NULL AND office_id NOT IN (SELECT id FROM company_offices)").run();
  })();
  return offices.length;
}

function record(db: Database, company: string, now: Date, found: number, error: string | null): void {
  db.query(
    `INSERT INTO company_office_runs (company_key, company, ran_at, found, error, requested_at) VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT (company_key) DO UPDATE SET company = excluded.company, ran_at = excluded.ran_at, found = excluded.found, error = excluded.error, requested_at = NULL`,
  ).run(companyKey(company), company, now.toISOString(), found, error);
}

/** The person asks for a company's offices to be read again; the next night does it. */
export function requestOffices(db: Database, company: string, now: Date): void {
  const name = company.trim();
  if (!name || name.length > 120) throw new Refused("a company name is needed", 400);
  db.query(
    `INSERT INTO company_office_runs (company_key, company, requested_at) VALUES (?, ?, ?)
     ON CONFLICT (company_key) DO UPDATE SET requested_at = excluded.requested_at`,
  ).run(companyKey(name), name, now.toISOString());
}

/**
 * The companies whose offices are due, most wanted first: the ones the person asked for, then the ones with matches near the person
 * (strong, then maybe), then matches farther away, then the followed ones. Due is: never read, read more than 90 days ago, failed more than 7 days ago, or asked for. At most `cap`.
 * `modelOnly`: the night's list once code has placed what it can: the asked-for ones, then only companies with a strong match that has no address yet.
 */
export function dueCompanies(db: Database, now: Date, cap: number, modelOnly = false): string[] {
  const runs = new Map((db.query("SELECT company_key AS k, ran_at AS at, error, requested_at AS req FROM company_office_runs").all() as { k: string; at: string | null; error: string | null; req: string | null }[]).map((r) => [r.k, r]));
  const due = (name: string): boolean => {
    const r = runs.get(companyKey(name));
    if (!r || r.at === null) return true;
    if (r.req) return true;
    return +now - Date.parse(r.at) >= (r.error ? RETRY_FAILED_MS : REREAD_MS);
  };
  const asked = (db.query("SELECT company FROM company_office_runs WHERE requested_at IS NOT NULL ORDER BY requested_at").all() as { company: string }[]).map((r) => r.company);
  // Companies with open, non-remote postings and a match, in the order of the person's scope: near me first (strong, then maybe), then the rest.
  const near = scopeSql("near", "p.scope_class");
  const unplaced = modelOnly ? "AND p.place_how IN ('', 'city', 'district')" : "";
  const matched = (verdict: string, inNear: boolean | null): string[] =>
    (db
      .query(
        `SELECT p.company AS company FROM matches m JOIN postings p ON p.id = m.posting
         WHERE m.verdict = ? AND m.state <> 'dismissed' AND p.closed_at IS NULL AND p.remote IS NOT 1 ${unplaced} ${inNear === null ? "" : inNear ? `AND ${near}` : `AND NOT (${near})`}
         GROUP BY p.company ORDER BY MAX(m.score) DESC, p.company`,
      )
      .all(verdict) as { company: string }[]).map((r) => r.company);
  const ranked = modelOnly ? [...matched("strong", true), ...matched("strong", false)] : [...matched("strong", true), ...matched("maybe", true), ...matched("strong", false), ...matched("maybe", false)];
  const followed = modelOnly ? [] : (db.query("SELECT name FROM companies ORDER BY name COLLATE NOCASE").all() as { name: string }[]).map((r) => r.name);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of [...asked, ...ranked, ...followed]) {
    const key = companyKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (due(name)) out.push(name);
    if (out.length >= cap) break;
  }
  return out;
}

/** `refused`: golem's researcher may not use the web. Nothing is recorded for the company, so it is read once the web is allowed. */
export type OfficesRead = { company: string; offices: number; error: string | null; refused?: boolean };

/**
 * Ask golem's find_offices about one company and keep its answer. Only the company's name goes to golem (no website is known
 * yet, so none), never anything about the person. A run that fails is recorded with its reason and tried again in a week.
 */
export async function findOffices(db: Database, runs: GolemRuns, company: string, now: () => Date, timeoutMs: number = OFFICES_TIMEOUT_MS, onRun?: (id: string) => void): Promise<OfficesRead> {
  let id: string;
  try {
    const cities = companyCities(db, company);
    id = await runs.start("find_offices", { company, website: "", cities }, { user: personUser(PERSON) });
  } catch (e) {
    // golem could not be asked: nothing is recorded, the company is still due tomorrow.
    return { company, offices: 0, error: `golem did not start the run: ${reason(e)}` };
  }
  db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'find_offices', ?, 'submitted', ?)").run(id, PERSON, now().toISOString());
  onRun?.(id);
  const refused = (): OfficesRead => {
    noteResearcher(db, "refused");
    finishRun(db, id, "completed", null, { refused: true }, now());
    return { company, offices: 0, error: null, refused: true };
  };
  const fail = (why: string): OfficesRead => {
    if (researcherRefusal(why)) return refused();
    finishRun(db, id, "failed", why, null, now());
    record(db, company, now(), 0, why);
    return { company, offices: 0, error: why };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const wait = async (): Promise<{ state: string; error: string | null } | null> => {
      for await (const ev of runs.events(id)) if (ev.kind === "state" && ENDED.includes(ev.state)) return ev;
      return null;
    };
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), timeoutMs);
      (timer as { unref?: () => void }).unref?.();
    });
    const end = await Promise.race([wait(), late]);
    if (end === "late") {
      await runs.cancel(id).catch(() => false);
      return fail(`golem did not answer within ${Math.max(1, Math.round(timeoutMs / 1000))} seconds`);
    }
    if (!end) return fail("golem stopped sending events before the run ended");
    if (end.state === "canceled") return fail("the run was canceled");
    if (end.state === "failed") return fail(end.error ?? "golem gave no reason");
    const out = await runs.output(id);
    if (researcherOf(out) === "refused") return refused();
    if (researcherOf(out) === "ok") noteResearcher(db, "ok");
    const offices = readOffices(out, companyCities(db, company));
    storeOffices(db, company, offices, now());
    // Every posting of this company is placed again from what is known now (no new call).
    placePostings(db, now());
    record(db, company, now(), offices.length, null);
    finishRun(db, id, "completed", null, { offices: offices.length }, now());
    return { company, offices: offices.length, error: null };
  } catch (e) {
    return fail(reason(e));
  } finally {
    clearTimeout(timer);
  }
}

/** The offices kept for one company (by name), or for all. Newest company first inside the name order. */
export function listOffices(db: Database, company?: string): OfficeRow[] {
  const where = company ? "WHERE company_key = ?" : "";
  return db
    .query(`SELECT id, company, label, address, city, country, source_url AS sourceUrl, source, lat, lon, found_at AS foundAt FROM company_offices ${where} ORDER BY company COLLATE NOCASE, id`)
    .all(...(company ? [companyKey(company)] : [])) as OfficeRow[];
}

/** One company's read state, for the person to see: when, how many, what went wrong, whether another is asked for. */
export function officesState(db: Database, company: string): { ranAt: string | null; found: number; error: string | null; requested: boolean } | null {
  const r = db.query("SELECT ran_at AS ranAt, found, error, requested_at AS req FROM company_office_runs WHERE company_key = ?").get(companyKey(company)) as { ranAt: string | null; found: number; error: string | null; req: string | null } | null;
  return r ? { ranAt: r.ranAt, found: r.found, error: r.error, requested: r.req !== null } : null;
}
