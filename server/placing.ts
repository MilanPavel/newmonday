import type { Database } from "bun:sqlite";
import { cached, MAX_FROM_CITY_KM, type GeoQuery } from "./geocode.ts";
import { addressInText, districtInPlace } from "./textAddress.ts";
import { resolveHome } from "./feeds/home.ts";
import { countryCode, countryName, fold, gazetteer, km, readText, type Place } from "./feeds/places.ts";

/**
 * Where a posting is, as exactly as newmonday knows. In this order of trust:
 *   address: a street address in the posting itself (a feed field, or one found in its place text), geocoded;
 *   office:  the company's office in the posting's city (only when that city has exactly one office of the company);
 *   district: only a district named in the posting (the point is the district's, not a street's);
 *   city:    only the city: no point of its own, the city's coordinates come separately as cityLat and cityLon;
 *   "":      nothing to place (a remote job, or a place that was not read).
 * A pin is never put where the place is not known.
 */
export const PLACE_HOWS = ["address", "office", "district", "city"] as const;
export type PlaceHow = (typeof PLACE_HOWS)[number] | "";

// ---- reading an address out of a place string -----------------------------------------------------------------------

// "Šumavská 15", "Hlavní 12/3", "Main Street 22a": a name, then a house number.
const STREET_NUMBER = /^\p{L}[\p{L}.'’ -]{2,}\s\d{1,4}[a-zA-Z]?(?:\/\d{1,4}[a-zA-Z]?)?$/u;
// "221 Baker Street", "12 Rue de la Paix": the number first, then a name with a word that says "street".
const NUMBER_STREET = /^\d{1,4}[a-zA-Z]?\s+\p{L}[\p{L}.'’ -]+$/u;
const STREET_WORD = /\b(street|st\.?|road|rd\.?|avenue|ave\.?|lane|drive|square|boulevard|blvd|rue|via|strasse|straße|str\.|gasse|platz|weg|ulice|ul\.|třída|nábřeží|náměstí|namesti|nám\.|ulica|calle|plaza)\b/i;
// A word before a number that is not a street: "Floor 3", "Prague 5", "UTC 2".
const NOT_STREET = /^(floor|level|office|room|zone|utc|gmt|week|day|days|team|region|district|area|plan|unit|group|phase|step|tier|grade|class|part|building|block|suite|apt|apartment|hybrid|remote|home|days? in office)\b/i;

/** Is this one comma-separated part a street and a number? */
export function isStreetPart(part: string): boolean {
  const t = part.trim();
  if (t.length > 60) return false;
  if (STREET_NUMBER.test(t)) {
    const name = t.replace(/\s\d.*$/, "");
    // "Prague 5" and "Floor 3" are not streets.
    return !gazetteer().has(fold(name)) && !NOT_STREET.test(name);
  }
  return NUMBER_STREET.test(t) && STREET_WORD.test(t);
}

/**
 * A street address inside a place string, or "". A place string is one or several places ("Brno; Prague"): the address is the
 * one place that holds a street and a number, and only when exactly one place does, so two offices never become one.
 */
export function streetAddressIn(text: string): string {
  const entries = text
    .split(/[;|\n]/)
    .map((e) => e.trim())
    .filter(Boolean);
  const withStreet = entries.filter((e) => e.split(",").some(isStreetPart));
  return withStreet.length === 1 ? (withStreet[0] as string).slice(0, 200) : "";
}

// ---- the query a geocoder is sent -----------------------------------------------------------------------------------

const REGION_CODES = new Set(["EU", "XX"]);

/** How near an office's point must be to a posting's city point for the office to be in that city. */
export const CITY_KM = 25;

const POSTCODE = [/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g, /\b\d{3}\s\d{2}\b/g, /\b\d{4,5}(?:-\d{3,4})?\b/g];

/**
 * A city name without what a street address adds to it: the postcode ("110 00 Prague 1", "SW1A 1AA London"), a district number
 * ("Prague 8") and a district name after a dash ("Brno-Veveri": the part before the dash, when that is a city the gazetteer knows).
 */
export function cleanCity(city: string, country?: string | null): string {
  let t = city;
  for (const re of POSTCODE) t = t.replace(re, " ");
  t = t.replace(/\b\d+\b/g, " ").replace(/\s+/g, " ").replace(/^[\s,.\-–]+|[\s,.\-–]+$/g, "");
  if (!t) return city.trim();
  const known = (x: string): boolean => readText(country ? `${x}, ${country}` : x).places.some((p) => p.city);
  if (known(t)) return t;
  for (const part of t.split(/\s*[-–/,(]\s*/)) if (part && known(part)) return part;
  return t;
}

/** The folded city a gazetteer would name for `city` in the country: "Praha" and "Prague" meet in one key, and "110 00 Prague 1" is "prague". */
export function cityKey(city: string, country: string | null | undefined): string {
  const clean = cleanCity(city, country);
  const read = readText(country ? `${clean}, ${country}` : clean).places.find((p) => p.city);
  return fold(read?.city ?? clean).trim();
}

/** The city key of a posting's place, from the name the feed gave. */
export const placeKey = (p: Place): string | null => (p.city ? cityKey(p.city, p.cc && !REGION_CODES.has(p.cc) ? countryName(p.cc) : null) : null);

/** `address` with its city and country said once each: the string a geocoder is sent. Only the place of an office or a posting: nothing about the person. */
export function addressQuery(address: string, city: string | null, country: string | null, cc: string | null): GeoQuery {
  let q = address.trim();
  const has = (w: string) => fold(q).includes(fold(w));
  if (city && !has(city)) q += `, ${city}`;
  if (country && !has(country)) q += `, ${country}`;
  return { q, cc: cc && /^[A-Za-z]{2}$/.test(cc) && !REGION_CODES.has(cc.toUpperCase()) ? cc.toUpperCase() : null };
}

/** An address without what differs between spellings: diacritics, case, punctuation and spacing ("Na Příkopě 959/27" and "na prikope 959 27" meet). */
export const addressKey = (a: string): string => fold(a).replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The cities a posting lists, each once, the one nearest `home` first (the city its label shows); cities with no point come last, in
 * the order listed. A place with no city is not one of them.
 */
export function citiesOf(places: Place[], home: Spot | null): { key: string; place: Place }[] {
  const seen = new Map<string, Place>();
  for (const p of places) {
    const key = placeKey(p);
    if (key === null) continue;
    const have = seen.get(key);
    if (!have || (have.lat === null && p.lat !== null)) seen.set(key, p);
  }
  const all = [...seen].map(([key, place], i) => ({ key, place, i }));
  const far = (c: { place: Place }): number => (home && c.place.lat !== null && c.place.lon !== null ? km(home.lat, home.lon, c.place.lat, c.place.lon) : Number.POSITIVE_INFINITY);
  return all.sort((a, b) => (far(a) === far(b) ? a.i - b.i : far(a) - far(b))).map(({ key, place }) => ({ key, place }));
}

/**
 * Display order of the sources of an address, best first: the person's own; a posting's text; the company's own site read by code
 * (an address that names the city); OpenStreetMap (an office tagged there, or found by name); the company's page read by golem;
 * the headquarters Wikidata names (coarse: one seat, near the city); the registered seat (the legal address, often not where people sit).
 * golem's page read outranks the two seats because it names an office, not a seat.
 */
export const SOURCE_ORDER = ["hand", "text", "site", "osm", "page", "wikidata", "register", "shipped"] as const;
export const sourceRank = (s: string | undefined): number => {
  const i = (SOURCE_ORDER as readonly string[]).indexOf(s ?? "page");
  return i < 0 ? SOURCE_ORDER.length : i;
};

/**
 * One office per company, city and address: the same address from two sources (differing only by diacritics, case or spacing) is
 * one office. The one with a point stays; of equals, the source that comes first in SOURCE_ORDER, then the older. Postings that
 * pointed at a removed office point at the one that stays. Returns how many offices went.
 */
export function mergeOffices(db: Database): number {
  const rows = db.query("SELECT id, company_key AS k, city_key AS c, address, source, lat FROM company_offices").all() as { id: number; k: string; c: string; address: string; source: string; lat: number | null }[];
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const id = `${r.k}|${r.c}|${addressKey(r.address)}`;
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  let gone = 0;
  db.transaction(() => {
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => Number(b.lat !== null) - Number(a.lat !== null) || sourceRank(a.source) - sourceRank(b.source) || a.id - b.id);
      const win = g[0] as (typeof rows)[number];
      for (const l of g.slice(1)) {
        db.query("UPDATE postings SET office_id = ? WHERE office_id = ?").run(win.id, l.id);
        db.query("DELETE FROM company_offices WHERE id = ?").run(l.id);
        gone++;
      }
    }
  })();
  return gone;
}

export type PostingPlace = { places: Place[]; ccHint: string | null };

/** The query for a posting's address, and the point of its city (to refuse a hit far away from it). */
export function postingQuery(address: string, p: PostingPlace): { query: GeoQuery; near: { lat: number; lon: number } | null } {
  const first = p.places.find((x) => x.city) ?? p.places[0];
  const cc = first?.cc && !REGION_CODES.has(first.cc) ? first.cc : p.ccHint;
  const near = p.places.find((x) => x.lat !== null && x.lon !== null);
  return { query: addressQuery(address, first?.city ?? null, cc ? countryName(cc) : null, cc ?? null), near: near && near.lat !== null && near.lon !== null ? { lat: near.lat, lon: near.lon } : null };
}

/** The query for an office the researcher found, and its city's point. */
export function officeQuery(o: { address: string; city: string; country: string }): { query: GeoQuery; near: { lat: number; lon: number } | null } {
  const read = readText(o.city ? `${o.city}, ${o.country}` : o.country).places.find((p) => p.lat !== null && p.lon !== null);
  const cc = countryCode(o.country) ?? read?.cc ?? null;
  return { query: addressQuery(o.address, o.city || null, o.country || null, cc), near: read && read.lat !== null && read.lon !== null ? { lat: read.lat, lon: read.lon } : null };
}

// ---- placing the postings ---------------------------------------------------------------------------------------------

type Row = { id: number; company: string; places: string; remote: number | null; cc_hint: string | null; place_address: string; place_raw: string; lat: number | null; lon: number | null; place_how: string; office_id: number | null; place_source: string; text_address: string; text_district: string; text_read: number; text: string; text_len: number };
type Office = { id: number; city_key: string; lat: number; lon: number; source?: string };
type Spot = { lat: number; lon: number };

/** Where a point came from, as the API says it. */
export const PLACE_SOURCES = ["text", "osm", "page", "hand", "site", "wikidata", "register", "shipped"] as const;
export type PlaceSource = (typeof PLACE_SOURCES)[number] | "";

const parse = (s: string): Place[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as Place[]) : [];
  } catch {
    return [];
  }
};

/** The offices of a company that are in the posting's city: those whose cleaned city is that city, else those whose point lies within CITY_KM of the city's point (the model's city text may be a district, a suburb or a postcode). An office elsewhere is never one of them. */
export function officesIn<T extends Office>(mine: T[], keys: Set<string>, places: Place[]): T[] {
  const byName = mine.filter((o) => keys.has(o.city_key));
  if (byName.length) return byName;
  const spots: Spot[] = places.filter((p) => p.city && p.lat !== null && p.lon !== null).map((p) => ({ lat: p.lat as number, lon: p.lon as number }));
  return mine.filter((o) => spots.some((s) => km(s.lat, s.lon, o.lat, o.lon) <= CITY_KM));
}

export const companyKey = (name: string): string => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/** The query for a district in a posting's city. */
export function districtQuery(district: string, p: PostingPlace): { query: GeoQuery; near: { lat: number; lon: number } | null } {
  return postingQuery(district, p);
}

/**
 * Of the offices in the posting's city, the one to use: the person's own typed address first; else the first kind that has offices
 * (the company's site, golem's page read, OpenStreetMap, then the two seats, then the directory that came with the app; page before OpenStreetMap is older than the display order and kept). Two offices of a kind, and the posting does not say which: the one nearest the
 * city's centre (when the centre is known; else none, a guess without a centre is not a pin). The API then says `placeApprox`.
 */
export function officeFor<T extends Office>(there: T[], centre?: Spot | null): T | undefined {
  const hand = there.filter((o) => o.source === "hand");
  if (hand.length) return hand.sort((a, b) => b.id - a.id)[0];
  for (const kind of ["site", "page", "osm", "wikidata", "register", "shipped"]) {
    const of = there.filter((o) => (o.source ?? "page") === kind);
    if (of.length === 1) return of[0];
    if (of.length && centre) return of.sort((a, b) => km(centre.lat, centre.lon, a.lat, a.lon) - km(centre.lat, centre.lon, b.lat, b.lon) || a.id - b.id)[0];
    if (of.length) return undefined;
  }
  return undefined;
}

/**
 * Decide where every open posting is, from what is already known: the geocode cache and the offices. It asks no one, so it is
 * cheap and can run after every change. In this order: the person's typed address of the company in that city; an address in the
 * posting (its field, its place, its text); the company's office in the city (found on its page, else in OpenStreetMap); the
 * district named in the posting; only the city. A posting that lists several cities takes the company's office in the one nearest
 * the person's home, else in the first listed that has one. An office in a city the posting does not list is never used. Returns how many postings have a point.
 */
export function placePostings(db: Database, now: Date): number {
  const rows = db
    .query(
      `SELECT id, company, places, remote, cc_hint, place_address, place_raw, lat, lon, place_how, office_id, place_source, text_address, text_district, text_read,
         CASE WHEN length(text) <> text_read THEN text ELSE '' END AS text, length(text) AS text_len FROM postings WHERE closed_at IS NULL`,
    )
    .all() as Row[];
  const offices = new Map<string, Office[]>();
  for (const o of db.query("SELECT id, company_key AS k, city_key, lat, lon, source FROM company_offices WHERE lat IS NOT NULL AND lon IS NOT NULL").all() as (Office & { k: string })[]) {
    const list = offices.get(o.k) ?? [];
    list.push(o);
    offices.set(o.k, list);
  }
  const update = db.query("UPDATE postings SET lat = ?, lon = ?, place_how = ?, office_id = ?, place_address = ?, place_source = ? WHERE id = ?");
  const readText = db.query("UPDATE postings SET text_address = ?, text_district = ?, text_read = ? WHERE id = ?");
  const person = resolveHome(db);
  const home: Spot = { lat: person.lat, lon: person.lon };
  let pointed = 0;
  db.transaction(() => {
    for (const r of rows) {
      const places = parse(r.places);
      // What the text says is read once per text (by code, no one is asked).
      if (r.text_len !== r.text_read) {
        const t = addressInText(r.text);
        r.text_address = t.address;
        r.text_district = t.district;
        r.text_read = r.text_len;
        readText.run(t.address, t.district, r.text_len, r.id);
      }
      const address = r.place_address || streetAddressIn(r.place_raw) || r.text_address;
      const district = r.text_district || districtInPlace(r.place_raw);
      let how: PlaceHow = "";
      let source: PlaceSource = "";
      let lat: number | null = null;
      let lon: number | null = null;
      let office: number | null = null;
      if (r.remote !== 1) {
        const mine = offices.get(companyKey(r.company));
        // The company's offices in one of the posting's cities: the city nearest the person's home (the one its label shows), else the next one listed that has an office. An office in a city the posting does not list is never used.
        let there: Office[] = [];
        let centre: Place | undefined;
        if (mine) {
          for (const c of citiesOf(places, home)) {
            there = officesIn(mine, new Set([c.key]), [c.place]);
            if (there.length) {
              centre = c.place;
              break;
            }
          }
        }
        const typed = there.filter((o) => o.source === "hand");
        const hit = address ? cached(db, postingQuery(address, { places, ccHint: r.cc_hint }).query, now) : null;
        const place = { places, ccHint: r.cc_hint };
        const inCity = (h: { lat: number; lon: number }): boolean => {
          const c = places.find((p) => p.city && p.lat !== null && p.lon !== null);
          return !c || km(c.lat as number, c.lon as number, h.lat, h.lon) <= MAX_FROM_CITY_KM;
        };
        const dist = district ? cached(db, districtQuery(district, place).query, now) : null;
        if (typed.length) {
          const o = officeFor(typed) as Office;
          ({ how, lat, lon, office, source } = { how: "office", lat: o.lat, lon: o.lon, office: o.id, source: "hand" });
        } else if (hit?.found) ({ how, source, lat, lon } = { how: "address", source: "text", lat: hit.lat, lon: hit.lon });
        else {
          const only = officeFor(there, centre && centre.lat !== null && centre.lon !== null ? { lat: centre.lat, lon: centre.lon } : null);
          if (only) ({ how, lat, lon, office, source } = { how: "office", lat: only.lat, lon: only.lon, office: only.id, source: ((PLACE_SOURCES as readonly string[]).includes(only.source ?? "") ? only.source : "page") as PlaceSource });
          else if (dist?.found && inCity(dist)) ({ how, source, lat, lon } = { how: "district", source: "text", lat: dist.lat, lon: dist.lon });
          else if (places.some((p) => p.city)) how = "city";
        }
      }
      if (how === "address" || how === "office" || how === "district") pointed++;
      if (how !== r.place_how || lat !== r.lat || lon !== r.lon || office !== r.office_id || address !== r.place_address || source !== r.place_source) update.run(lat, lon, how, office, address, source, r.id);
    }
  })();
  return pointed;
}

// ---- what the API says about a place ----------------------------------------------------------------------------------

/** The columns a query adds to a posting's row. `p` is the posting table's name or alias. */
export const placeColumns = (p: string): string =>
  `${p}.lat AS lat, ${p}.lon AS lon, ${p}.place_how AS placeHow, ${p}.place_source AS placeSource, (SELECT COUNT(*) FROM company_offices o2, company_offices o1 WHERE o1.id = ${p}.office_id AND o2.company_key = o1.company_key AND o2.city_key = o1.city_key AND o2.source = o1.source AND o2.lat IS NOT NULL) AS officesHere, ${p}.places AS placesJson, (SELECT o.label FROM company_offices o WHERE o.id = ${p}.office_id) AS office`;

export type PlaceRaw = { lat: number | null; lon: number | null; placeHow: string; placeSource?: string; officesHere?: number; placesJson: string; office: string | null };

/**
 * A posting's place as the API gives it. lat and lon are the posting's own point (null when placeHow is "city" or empty);
 * cityLat and cityLon are its city's point, for a "no address" mark: a city level point, never to be drawn as a place of its own.
 */
export type PlaceOut = { lat: number | null; lon: number | null; placeHow: PlaceHow; /** Where the point came from: text, osm, page or hand; empty without a point. */ placeSource: PlaceSource; /** True when the posting is pinned to one of several offices of the company in its city (the one nearest the city's centre). */ placeApprox: boolean; /** True when the point is the company's office or seat in the city, or a district, not an address the posting named (not an office the person typed): the card says "place is approximate". */ approx: boolean; office: string | null; cityLat: number | null; cityLon: number | null };

export function placeOut(r: PlaceRaw): PlaceOut {
  const city = parse(r.placesJson).find((p) => p.city && p.lat !== null && p.lon !== null);
  return {
    lat: r.lat,
    lon: r.lon,
    placeHow: (PLACE_HOWS as readonly string[]).includes(r.placeHow) ? (r.placeHow as PlaceHow) : "",
    placeSource: (PLACE_SOURCES as readonly string[]).includes(r.placeSource ?? "") ? (r.placeSource as PlaceSource) : "",
    placeApprox: r.placeHow === "office" && (r.officesHere ?? 0) > 1 && r.placeSource !== "hand",
    approx: r.lat !== null && r.lon !== null && ((r.placeHow === "office" && r.placeSource !== "hand") || r.placeHow === "district"),
    office: r.office,
    cityLat: city?.lat ?? null,
    cityLon: city?.lon ?? null,
  };
}

/** `row` without the raw columns, with the place as the API gives it. */
export function withPlace<T extends PlaceRaw>(row: T): Omit<T, "placesJson"> & PlaceOut {
  const rest: Record<string, unknown> = { ...row };
  delete rest["placesJson"];
  delete rest["officesHere"];
  return { ...rest, ...placeOut(row) } as Omit<T, "placesJson"> & PlaceOut;
}
