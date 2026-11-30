import type { Database } from "bun:sqlite";
import { resolveHome, scopeSql } from "./feeds/home.ts";
import type { Place } from "./feeds/places.ts";
import { cached, geocode, GeoError, type GeoQuery, type Geocoder } from "./geocode.ts";
import type { GolemHub } from "./golem/hub.ts";
import type { GolemRuns } from "./golem/types.ts";
import { dueCompanies, findOffices, OFFICES_TIMEOUT_MS, type OfficesRead } from "./offices.ts";
import { officeQuery, placePostings, postingQuery, streetAddressIn } from "./placing.ts";
import { PERSON } from "./profile.ts";
import { REFUSED_LINE } from "./researcher.ts";

/** What one night may spend on places. The geocoder is a shared public service: a few requests a night, never a bulk run. */
export type PlacesCaps = { companies: number; geocodes: number };
export const DEFAULT_CAPS: PlacesCaps = { companies: 5, geocodes: 30 };

/** What the night's offices reading did: offices kept, companies read, one refused (golem's researcher may not use the web) or failed (the first reason). */
export type OfficesTally = { found: number; read: number; refused: boolean; failed: string };
/** `counts`: companies read, offices found, addresses looked up, addresses that wait for the cap, postings with a point. `runs`: golem's run ids. `problems`: what failed, per company, in raw words. */
/** A company the step reads for offices, as it goes: waiting, reading, read (with the offices found), failed (the raw reason), or skipped (the reading ended before it). */
export type CompanyProgress = { company: string; status: "waiting" | "reading" | "read" | "failed" | "skipped"; offices: number; reason: string };

export type PlacesResult = { status: "done" | "skipped"; note: string; offices: OfficesTally; counts: { read: number; found: number; asked: number; waiting: number; pointed: number }; runs: string[]; problems: string[] };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type OfficeToGeocode = { id: number; address: string; city: string; country: string };

/** Offices of followed companies and of companies with a scored match, that have no point yet (find_offices keeps only those). */
const officesWithoutPoint = (db: Database): OfficeToGeocode[] =>
  db.query("SELECT id, address, city, country FROM company_offices WHERE lat IS NULL ORDER BY found_at, id").all() as OfficeToGeocode[];

type AddressRow = { places: string; place_raw: string; place_address: string; cc_hint: string | null };

/** The addresses of open postings in the person's scope, the ones with a strong match first. */
function postingAddresses(db: Database, scopeClause: string): { address: string; places: Place[]; ccHint: string | null }[] {
  const rows = db
    .query(
      `SELECT p.place_address, p.place_raw, p.places, p.cc_hint FROM postings p
       WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ?) AND p.remote IS NOT 1 AND ${scopeClause}
         AND (p.place_address <> '' OR p.place_raw <> '')
       ORDER BY EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.verdict = 'strong' AND m.state <> 'dismissed') DESC, p.prescore DESC, p.id DESC LIMIT 2000`,
    )
    .all(PERSON) as AddressRow[];
  const out: { address: string; places: Place[]; ccHint: string | null }[] = [];
  for (const r of rows) {
    const address = r.place_address || streetAddressIn(r.place_raw);
    if (!address) continue;
    let places: Place[] = [];
    try {
      places = JSON.parse(r.places) as Place[];
    } catch {
      // a place that cannot be read has no city to check the hit against
    }
    out.push({ address, places, ccHint: r.cc_hint });
  }
  return out;
}

/**
 * The night's places step, after scoring: golem reads the offices of a few companies (find_offices), a few addresses are
 * geocoded, and every posting is placed again. Each part has its own cap and its own failure: nothing here fails the night, a
 * problem is a line in the note. Only an office's or a posting's address string is ever sent to the geocoder, and only a company's
 * name to golem.
 */
export async function placesStep(d: { db: Database; hub: GolemHub; geocoder: Geocoder; now: () => Date; caps?: PlacesCaps; officesTimeoutMs?: number; onCompanies?: (rows: CompanyProgress[]) => void }): Promise<PlacesResult> {
  const { db } = d;
  const caps = d.caps ?? DEFAULT_CAPS;
  const lines: string[] = [];
  let read = 0;
  let asked = 0;
  let waitingTotal = 0;
  const runIds: string[] = [];
  const problems: string[] = [];
  const tally: OfficesTally = { found: 0, read: 0, refused: false, failed: "" };
  try {
    // 1. Offices: golem reads the public pages of a few companies, once each.
    const due = caps.companies > 0 ? dueCompanies(db, d.now(), caps.companies) : [];
    if (due.length) {
      let runs: GolemRuns | null = null;
      try {
        runs = await d.hub.get();
      } catch (e) {
        lines.push(`offices not read, golem is not reachable (${reason(e)})`);
        problems.push(`golem is not reachable: ${reason(e)}`);
      }
      const failed: OfficesRead[] = [];
      const rows: CompanyProgress[] = due.map((c) => ({ company: c, status: runs ? "waiting" : "skipped", offices: 0, reason: "" }));
      const show = (i: number, patch: Partial<CompanyProgress>): void => {
        Object.assign(rows[i]!, patch);
        d.onCompanies?.(rows.map((r) => ({ ...r })));
      };
      d.onCompanies?.(rows.map((r) => ({ ...r })));
      for (const [i, company] of (runs ? due : []).entries()) {
        show(i, { status: "reading" });
        const res = await findOffices(db, runs as GolemRuns, company, d.now, d.officesTimeoutMs ?? OFFICES_TIMEOUT_MS, (id) => runIds.push(id));
        // The first refusal ends the reading for the night: every other company would be refused the same, and none is recorded.
        if (res.refused) {
          tally.refused = true;
          for (const [j, r] of rows.entries()) if (j >= i) show(j, { status: "skipped", reason: j === i ? "refused" : "" });
          break;
        }
        if (res.error) {
          failed.push(res);
          show(i, { status: "failed", reason: res.error });
        } else {
          show(i, { status: "read", offices: res.offices });
          read++;
          tally.found += res.offices;
        }
      }
      tally.read = read;
      if (failed.length) tally.failed = failed[0]!.error ?? "";
      for (const f of failed) problems.push(`${f.company}: ${f.error}`);
      if (failed.length) lines.push(`offices not read for ${failed.map((f) => `${f.company} (${f.error})`).join("; ")}`.slice(0, 400));
    }

    // 2. Points: the offices first (a point for each serves many jobs), then the addresses in postings, within the cap.
    const geo = d.geocoder;
    if (geo.name === "off") lines.push("geocoding is off: only places already known are used");
    else {
      const person = resolveHome(db);
      let left = caps.geocodes;
      let waiting = 0;
      /** One address: from the cache when it is known, else asked while the cap lasts. Null when it had to wait. */
      const point = async (query: GeoQuery, near: { lat: number; lon: number } | null): Promise<{ lat: number; lon: number } | null> => {
        const hit = cached(db, query, d.now());
        if (hit) return hit.found ? hit : null;
        if (left <= 0) {
          waiting++;
          return null;
        }
        left--;
        asked++;
        const { result } = await geocode(db, geo, query, near, d.now());
        return result.found ? result : null;
      };
      try {
        // The offices first: one point serves all the jobs of an office.
        const setOffice = db.query("UPDATE company_offices SET lat = ?, lon = ? WHERE id = ?");
        for (const o of officesWithoutPoint(db)) {
          const { query, near } = officeQuery(o);
          const got = await point(query, near);
          if (got) setOffice.run(got.lat, got.lon, o.id);
        }
        // Then the addresses in postings, in the person's scope, the strong matches first.
        const seen = new Set<string>();
        for (const p of postingAddresses(db, scopeSql(person.scope, "p.scope_class"))) {
          const { query, near } = postingQuery(p.address, p);
          const key = `${query.q}|${query.cc ?? ""}`;
          if (seen.has(key)) continue;
          seen.add(key);
          await point(query, near);
        }
      } catch (e) {
        // The service did not answer: stop for tonight, what was asked is kept.
        if (e instanceof GeoError) lines.push(`geocoding stopped: ${e.message}`);
        else throw e;
      }
      waitingTotal = waiting;
      if (waiting) lines.push(`${waiting} ${waiting === 1 ? "place waits" : "places wait"} for another night (cap of ${caps.geocodes})`);
    }

    // 3. Every posting placed again, from what is known.
    const pointed = placePostings(db, d.now());
    // The refusal comes first: it is what the person has to act on. The rest of the step still ran (it needs no web).
    const head = `${read} ${read === 1 ? "company" : "companies"} read for offices, ${asked} places looked up${asked ? ` (cap ${caps.geocodes})` : ""}, ${pointed} postings with a point`;
    const note = (tally.refused ? [`offices not read: ${REFUSED_LINE}`, head, ...lines] : [head, ...lines]).join("; ");
    return { status: tally.refused && read === 0 ? "skipped" : "done", note, offices: tally, counts: { read, found: tally.found, asked, waiting: waitingTotal, pointed }, runs: runIds, problems };
  } catch (e) {
    // Not even the placing worked: the night goes on and says so in one line.
    return { status: "skipped", note: `places not done: ${reason(e)}${lines.length ? `; ${lines.join("; ")}` : ""}`, offices: tally, counts: { read, found: tally.found, asked, waiting: waitingTotal, pointed: 0 }, runs: runIds, problems: [...problems, reason(e)] };
  }
}
