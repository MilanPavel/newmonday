import type { Database } from "bun:sqlite";
import { scopeSql } from "./feeds/home.ts";

type Scope = Parameters<typeof scopeSql>[0];
import { countryName, fold, km, type Place } from "./feeds/places.ts";
import { GeoError, RETRY_NEGATIVE_MS, type Box, type Geocoder, type PlaceCandidate } from "./geocode.ts";
import { resolveHome } from "./feeds/home.ts";
import { CITY_KM, citiesOf, companyKey, mergeOffices, officesIn } from "./placing.ts";
import { PERSON } from "./profile.ts";

/** A company in a city, one lookup of OpenStreetMap: what the queue works through. */
export type CityPair = { companyKey: string; company: string; cityKey: string; city: string; cc: string | null; lat: number; lon: number; strong: boolean };

/** The box of a city for a bounded search: CITY_KM each way from the city's point. */
export function cityBox(lat: number, lon: number, radiusKm: number = CITY_KM): Box {
  const dLat = radiusKm / 111;
  const dLon = radiusKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

// Words of a legal form, which a company's name may or may not carry.
const LEGAL = /\b(s\.?\s?r\.?\s?o\.?|a\.?\s?s\.?|spol|gmbh|ag|se|inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|company|sa|bv|nv|oy|ab|as|kft|sp\s?z\s?o\s?o|group|holding|holdings)\b\.?/g;
export const plain = (s: string): string => fold(s).replace(LEGAL, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** Does OpenStreetMap's name stand for this company? Equal once legal forms are dropped, or one is the other plus whole words at the end ("Acme" and "Acme Prague"). A name that only shares a word is not the company. */
export function sameName(wanted: string, got: string): boolean {
  const a = plain(wanted);
  const b = plain(got);
  if (a.length < 2 || b.length < 2) return false;
  if (a === b) return true;
  return b.startsWith(`${a} `) || a.startsWith(`${b} `);
}

/** The address string OpenStreetMap's hit gives: the street and its number, else the first parts of its long name. */
export function candidateAddress(c: PlaceCandidate): string {
  if (c.road) return [c.road, c.houseNumber].filter(Boolean).join(" ");
  return c.display.split(",").slice(0, 3).join(",").trim().slice(0, 200);
}

/** Has this company in this city been asked already? A positive answer is kept for good, a "not found" for 30 days. */
export function osmKnown(db: Database, companyK: string, cityK: string, now: Date): boolean {
  const r = db.query("SELECT found, fetched_at AS at FROM osm_lookups WHERE company_key = ? AND city_key = ?").get(companyK, cityK) as { found: number; at: string } | null;
  if (!r) return false;
  return r.found === 1 || +now - Date.parse(r.at) < RETRY_NEGATIVE_MS;
}

/**
 * Ask OpenStreetMap for one company inside one city's box, and keep the answer, "not found" too. Only the company's name and the city's
 * box are sent. A hit counts only when its name is the company's and it lies within CITY_KM of the city: a seat elsewhere never counts.
 * Throws `GeoError` when the service did not answer (nothing is kept then). Returns whether an address was kept.
 */
export async function lookupOsm(db: Database, geocoder: Geocoder, pair: CityPair, now: Date): Promise<boolean> {
  if (!geocoder.findPlace) throw new GeoError("this geocoder cannot look up a company");
  const got = await geocoder.findPlace(pair.company, cityBox(pair.lat, pair.lon), pair.cc);
  const hit = got.filter((c) => c.rank >= 26 && sameName(pair.company, c.name) && km(pair.lat, pair.lon, c.lat, c.lon) <= CITY_KM).sort((a, b) => km(pair.lat, pair.lon, a.lat, a.lon) - km(pair.lat, pair.lon, b.lat, b.lon))[0];
  const at = now.toISOString();
  db.transaction(() => {
    db.query(
      `INSERT OR REPLACE INTO osm_lookups (company_key, city_key, company, city, found, address, lat, lon, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(pair.companyKey, pair.cityKey, pair.company, pair.city, hit ? 1 : 0, hit ? candidateAddress(hit) : "", hit?.lat ?? null, hit?.lon ?? null, at);
    if (hit) {
      db.query(
        `INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'osm')
         ON CONFLICT (company_key, address, city_key) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, found_at = excluded.found_at WHERE company_offices.source = 'osm'`,
      ).run(pair.companyKey, pair.company, pair.company, candidateAddress(hit) || pair.company, pair.city, pair.cityKey, pair.cc ? (countryName(pair.cc) ?? "") : "", hit.lat, hit.lon, at);
      // The page's office at the same address (spelled another way) is the same office; this one has the point.
      mergeOffices(db);
    }
  })();
  return !!hit;
}

export type PairFilter = {
  /** The person's scope: only postings that belong to it. Left out, every open posting counts. */
  scope?: Scope;
  bounds?: Box;
  company?: string;
  posting?: number;
};

type Row = { id: number; company: string; places: string; cc_hint: string | null; strong: number };

/**
 * The companies in cities that still lack an address, strong matches first: the postings are open, not remote, with no point of
 * their own (or only a district's); of several cities a posting lists, the one nearest the person's home counts. A pair is left out when the company already has an office in that city
 * (found on its page, in OpenStreetMap or typed) or OpenStreetMap was asked about it already.
 */
export function candidatePairs(db: Database, now: Date, f: PairFilter = {}): CityPair[] {
  const rows = db
    .query(
      `SELECT p.id, p.company, p.places, p.cc_hint,
         EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.verdict = 'strong' AND m.state <> 'dismissed') AS strong
       FROM postings p
       WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ?) AND p.remote IS NOT 1 AND p.place_how IN ('', 'city', 'district')${f.scope ? ` AND ${scopeSql(f.scope, "p.scope_class")}` : ""}${f.posting ? " AND p.id = ?" : ""}
       ORDER BY strong DESC, p.prescore DESC, p.id DESC`,
    )
    .all(...[PERSON, ...(f.posting ? [f.posting] : [])]) as Row[];
  const offices = new Map<string, { id: number; city_key: string; lat: number; lon: number }[]>();
  for (const o of db.query("SELECT id, company_key AS k, city_key, lat, lon FROM company_offices WHERE lat IS NOT NULL AND lon IS NOT NULL").all() as { id: number; k: string; city_key: string; lat: number; lon: number }[]) {
    const list = offices.get(o.k) ?? [];
    list.push(o);
    offices.set(o.k, list);
  }
  const person = resolveHome(db);
  const home = { lat: person.lat, lon: person.lon };
  const wantKey = f.company ? companyKey(f.company) : "";
  const seen = new Set<string>();
  const out: CityPair[] = [];
  for (const r of rows) {
    const ck = companyKey(r.company);
    if (!ck || (wantKey && ck !== wantKey)) continue;
    let places: Place[] = [];
    try {
      places = JSON.parse(r.places) as Place[];
    } catch {
      continue;
    }
    // The city the posting would be placed in: of several listed, the one nearest the person's home (the one its label shows).
    const first = citiesOf(places, home).find((c) => c.place.lat !== null && c.place.lon !== null);
    if (!first) continue;
    const c = first.place as Place & { lat: number; lon: number };
    const ck2 = first.key;
    const id = `${ck}|${ck2}`;
    if (seen.has(id)) continue;
    if (f.bounds) {
      const [w, s, e, n] = f.bounds;
      const inside = c.lon >= w && c.lon <= e && c.lat >= s && c.lat <= n;
      // A map zoomed into one city holds the city's point only when it is near the middle: its centre near the city counts too.
      const centre = km((s + n) / 2, (w + e) / 2, c.lat, c.lon) <= CITY_KM;
      if (!inside && !centre) continue;
    }
    seen.add(id);
    const mine = offices.get(ck);
    if (mine && officesIn(mine, new Set([ck2]), [c]).length) continue;
    if (osmKnown(db, ck, ck2, now)) continue;
    out.push({ companyKey: ck, company: r.company, cityKey: ck2, city: c.city as string, cc: c.cc && !["EU", "XX"].includes(c.cc) ? c.cc : r.cc_hint, lat: c.lat, lon: c.lon, strong: r.strong === 1 });
  }
  return out;
}
