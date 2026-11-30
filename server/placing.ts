import type { Database } from "bun:sqlite";
import { cached, type GeoQuery } from "./geocode.ts";
import { countryCode, countryName, fold, gazetteer, km, readText, type Place } from "./feeds/places.ts";

/**
 * Where a posting is, as exactly as newmonday knows. In this order of trust:
 *   address: a street address in the posting itself (a feed field, or one found in its place text), geocoded;
 *   office:  the company's office in the posting's city (only when that city has exactly one office of the company);
 *   city:    only the city: no point of its own, the city's coordinates come separately as cityLat and cityLon;
 *   "":      nothing to place (a remote job, or a place that was not read).
 * A pin is never put where the place is not known.
 */
export const PLACE_HOWS = ["address", "office", "city"] as const;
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
function isStreetPart(part: string): boolean {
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
const placeKey = (p: Place): string | null => (p.city ? cityKey(p.city, p.cc && !REGION_CODES.has(p.cc) ? countryName(p.cc) : null) : null);

/** `address` with its city and country said once each: the string a geocoder is sent. Only the place of an office or a posting: nothing about the person. */
export function addressQuery(address: string, city: string | null, country: string | null, cc: string | null): GeoQuery {
  let q = address.trim();
  const has = (w: string) => fold(q).includes(fold(w));
  if (city && !has(city)) q += `, ${city}`;
  if (country && !has(country)) q += `, ${country}`;
  return { q, cc: cc && /^[A-Za-z]{2}$/.test(cc) && !REGION_CODES.has(cc.toUpperCase()) ? cc.toUpperCase() : null };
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

type Row = { id: number; company: string; places: string; remote: number | null; cc_hint: string | null; place_address: string; place_raw: string; lat: number | null; lon: number | null; place_how: string; office_id: number | null };
type Office = { id: number; city_key: string; lat: number; lon: number };
type Spot = { lat: number; lon: number };

const parse = (s: string): Place[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as Place[]) : [];
  } catch {
    return [];
  }
};

/** The offices of a company that are in the posting's city: those whose cleaned city is that city, else those whose point lies within CITY_KM of the city's point (the model's city text may be a district, a suburb or a postcode). */
export function officesIn<T extends Office>(mine: T[], keys: Set<string>, places: Place[]): T[] {
  const byName = mine.filter((o) => keys.has(o.city_key));
  if (byName.length) return byName;
  const spots: Spot[] = places.filter((p) => p.city && p.lat !== null && p.lon !== null).map((p) => ({ lat: p.lat as number, lon: p.lon as number }));
  return mine.filter((o) => spots.some((s) => km(s.lat, s.lon, o.lat, o.lon) <= CITY_KM));
}

export const companyKey = (name: string): string => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Decide where every open posting is, from what is already known: the geocode cache and the offices. It asks no one, so it is
 * cheap and can run after every change. Returns how many postings have a point of their own.
 */
export function placePostings(db: Database, now: Date): number {
  const rows = db
    .query("SELECT id, company, places, remote, cc_hint, place_address, place_raw, lat, lon, place_how, office_id FROM postings WHERE closed_at IS NULL")
    .all() as Row[];
  const offices = new Map<string, Office[]>();
  for (const o of db.query("SELECT id, company_key AS k, city_key, lat, lon FROM company_offices WHERE lat IS NOT NULL AND lon IS NOT NULL").all() as (Office & { k: string })[]) {
    const list = offices.get(o.k) ?? [];
    list.push(o);
    offices.set(o.k, list);
  }
  const update = db.query("UPDATE postings SET lat = ?, lon = ?, place_how = ?, office_id = ?, place_address = ? WHERE id = ?");
  let pointed = 0;
  db.transaction(() => {
    for (const r of rows) {
      const places = parse(r.places);
      const address = r.place_address || streetAddressIn(r.place_raw);
      let how: PlaceHow = "";
      let lat: number | null = null;
      let lon: number | null = null;
      let office: number | null = null;
      if (r.remote !== 1) {
        const hit = address ? cached(db, postingQuery(address, { places, ccHint: r.cc_hint }).query, now) : null;
        if (hit?.found) ({ how, lat, lon } = { how: "address", lat: hit.lat, lon: hit.lon });
        else {
          const mine = offices.get(companyKey(r.company));
          const keys = new Set(places.map(placeKey).filter((k): k is string => k !== null));
          // Offices in the posting's own cities. The posting names exactly one city and the company has exactly one office there: the posting's office. Anything else is a guess, and a guess is not a pin.
          const there = mine && keys.size === 1 ? officesIn(mine, keys, places) : [];
          const only = there.length === 1 ? there[0] : undefined;
          if (only) ({ how, lat, lon, office } = { how: "office", lat: only.lat, lon: only.lon, office: only.id });
          else if (places.some((p) => p.city)) how = "city";
        }
      }
      if (how === "address" || how === "office") pointed++;
      if (how !== r.place_how || lat !== r.lat || lon !== r.lon || office !== r.office_id || address !== r.place_address) update.run(lat, lon, how, office, address, r.id);
    }
  })();
  return pointed;
}

// ---- what the API says about a place ----------------------------------------------------------------------------------

/** The columns a query adds to a posting's row. `p` is the posting table's name or alias. */
export const placeColumns = (p: string): string =>
  `${p}.lat AS lat, ${p}.lon AS lon, ${p}.place_how AS placeHow, ${p}.places AS placesJson, (SELECT o.label FROM company_offices o WHERE o.id = ${p}.office_id) AS office`;

export type PlaceRaw = { lat: number | null; lon: number | null; placeHow: string; placesJson: string; office: string | null };

/**
 * A posting's place as the API gives it. lat and lon are the posting's own point (null when placeHow is "city" or empty);
 * cityLat and cityLon are its city's point, for a "no address" mark: a city level point, never to be drawn as a place of its own.
 */
export type PlaceOut = { lat: number | null; lon: number | null; placeHow: PlaceHow; office: string | null; cityLat: number | null; cityLon: number | null };

export function placeOut(r: PlaceRaw): PlaceOut {
  const city = parse(r.placesJson).find((p) => p.city && p.lat !== null && p.lon !== null);
  return {
    lat: r.lat,
    lon: r.lon,
    placeHow: (PLACE_HOWS as readonly string[]).includes(r.placeHow) ? (r.placeHow as PlaceHow) : "",
    office: r.office,
    cityLat: city?.lat ?? null,
    cityLon: city?.lon ?? null,
  };
}

/** `row` without the raw columns, with the place as the API gives it. */
export function withPlace<T extends PlaceRaw>(row: T): Omit<T, "placesJson"> & PlaceOut {
  const rest: Record<string, unknown> = { ...row };
  delete rest["placesJson"];
  return { ...rest, ...placeOut(row) } as Omit<T, "placesJson"> & PlaceOut;
}
