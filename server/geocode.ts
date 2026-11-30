import type { Database } from "bun:sqlite";
import { createHttp, USER_AGENT } from "./feeds/http.ts";
import { fold, km } from "./feeds/places.ts";

/**
 * The geocoder: an address string in, a point out. It is sent an office or a posting's address and nothing else: never the
 * person's home, name or profile. Two implementations: "nominatim" (OpenStreetMap's public service, used by its policy) and "off".
 */
export type GeoQuery = { /** The address string, as it is sent. */ q: string; /** Two-letter country code when known: the search is kept to it. */ cc?: string | null };
export type GeoHit = { lat: number; lon: number; /** Nominatim's place_rank: 26 is a street, 30 a house. */ rank: number; display: string };

/** A box on the map: [west, south, east, north]. */
export type Box = [number, number, number, number];
/** One place OpenStreetMap holds under a name, inside a box. */
export type PlaceCandidate = { name: string; lat: number; lon: number; rank: number; road: string; houseNumber: string; display: string };

export interface Geocoder {
  readonly name: "nominatim" | "off";
  /** Places named `name` inside `box` only (the company's name and the city's box are all that is sent). Absent on a geocoder that cannot. Throws `GeoError` like `lookup`. */
  findPlace?(name: string, box: Box, cc?: string | null): Promise<PlaceCandidate[]>;
  /** The best hit, or null when the service knows none. Throws `GeoError` when it could not be asked or did not answer well. */
  lookup(q: GeoQuery): Promise<GeoHit | null>;
}

export class GeoError extends Error {
  override readonly name = "GeoError";
}

/** The geocoder that is off: it knows nothing and asks no one. */
export const OFF: Geocoder = { name: "off", lookup: async () => null };

export const GEOCODERS = ["nominatim", "off"] as const;
export type GeocoderSetting = (typeof GEOCODERS)[number];

/** The setting, kept in `meta`. On by default (the owner agreed to Nominatim). */
export function geocoderSetting(db: Database): GeocoderSetting {
  const row = db.query("SELECT value FROM meta WHERE key = 'geocoder'").get() as { value: string } | null;
  return row?.value === "off" ? "off" : "nominatim";
}

export function setGeocoder(db: Database, value: unknown): GeocoderSetting {
  if (!GEOCODERS.includes(value as GeocoderSetting)) throw new GeoError("the geocoder is nominatim or off");
  db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('geocoder', ?)").run(value as string);
  return value as GeocoderSetting;
}

/** The geocoder to use now: the one the server was given, unless the setting says off. */
export const activeGeocoder = (db: Database, given: Geocoder | undefined): Geocoder => (given && geocoderSetting(db) === "nominatim" ? given : OFF);

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A limiter: each caller gets a turn at least `ms` after the one before, in the order they asked. The slot is taken at once, so
 * calls made together queue up and never run in parallel.
 */
export function spacer(ms: number, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = wait): () => Promise<void> {
  let next = 0;
  return async () => {
    const at = Math.max(now(), next);
    next = at + ms;
    if (at > now()) await sleep(at - now());
  };
}

export type NominatimOptions = {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  baseUrl?: string;
  /** The gap between two requests; the policy's 1000 ms unless a test shortens it. */
  gapMs?: number;
  userAgent?: string;
};

/** Nominatim's usage policy allows one request a second, for the whole application. */
export const NOMINATIM_GAP_MS = 1000;

/**
 * Nominatim over the app's polite HTTP client (a timeout, back-off on 429 and 503, a generic User-Agent that names no
 * person) and its own limiter of one request a second. Make one for the whole app: the limiter lives in it.
 */
export function nominatim(o: NominatimOptions = {}): Geocoder {
  const http = createHttp({ concurrency: 1, timeoutMs: 15_000, retries: 2, userAgent: o.userAgent ?? USER_AGENT, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.sleep ? { sleep: o.sleep } : {}) });
  const turn = spacer(o.gapMs ?? NOMINATIM_GAP_MS, o.now, o.sleep);
  const base = o.baseUrl ?? "https://nominatim.openstreetmap.org/search";
  return {
    name: "nominatim",
    async findPlace(name, box, cc) {
      const params = new URLSearchParams({ q: name, format: "jsonv2", limit: "5", addressdetails: "1", bounded: "1", viewbox: `${box[0]},${box[3]},${box[2]},${box[1]}` });
      if (cc) params.set("countrycodes", cc.toLowerCase());
      let answer: Awaited<ReturnType<typeof http.getJson>>;
      try {
        await turn();
        answer = await http.getJson(`${base}?${params}`);
      } catch (e) {
        throw new GeoError(`Nominatim did not answer: ${e instanceof Error ? e.message : String(e)}`);
      }
      if ("notModified" in answer || !Array.isArray(answer.json)) throw new GeoError("Nominatim gave an answer that is not a list");
      const out: PlaceCandidate[] = [];
      for (const item of answer.json as Record<string, unknown>[]) {
        const lat = Number(item["lat"]);
        const lon = Number(item["lon"]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
        const a = (typeof item["address"] === "object" && item["address"] !== null ? item["address"] : {}) as Record<string, unknown>;
        const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
        const rank = Number(item["place_rank"]);
        out.push({ name: str(item["name"], 200), lat, lon, rank: Number.isFinite(rank) ? rank : 0, road: str(a["road"], 120), houseNumber: str(a["house_number"], 20), display: str(item["display_name"], 300) });
      }
      return out;
    },
    async lookup(q) {
      const params = new URLSearchParams({ q: q.q, format: "jsonv2", limit: "1", addressdetails: "0" });
      if (q.cc) params.set("countrycodes", q.cc.toLowerCase());
      let answer: Awaited<ReturnType<typeof http.getJson>>;
      try {
        await turn();
        answer = await http.getJson(`${base}?${params}`);
      } catch (e) {
        throw new GeoError(`Nominatim did not answer: ${e instanceof Error ? e.message : String(e)}`);
      }
      if ("notModified" in answer || !Array.isArray(answer.json)) throw new GeoError("Nominatim gave an answer that is not a list");
      const first = answer.json[0] as Record<string, unknown> | undefined;
      if (!first) return null;
      const lat = Number(first["lat"]);
      const lon = Number(first["lon"]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new GeoError("Nominatim gave a point that is not on the earth");
      const rank = Number(first["place_rank"]);
      return { lat, lon, rank: Number.isFinite(rank) ? rank : 0, display: typeof first["display_name"] === "string" ? first["display_name"].slice(0, 300) : "" };
    },
  };
}

/** A district is accepted from this rank up (a city district is 16, a suburb 20, a neighbourhood 22). */
export const MIN_DISTRICT_RANK = 16;
/** A hit must be at least a street: a town or a district would put a pin where no office is. */
export const MIN_RANK = 26;
/** A hit farther than this from the city the address is said to be in is a wrong match. */
export const MAX_FROM_CITY_KM = 60;
/** A negative answer is asked again after this long; a positive one never. */
export const RETRY_NEGATIVE_MS = 30 * 86_400_000;

/** The key a query is kept under: lower case, no accents, single spaces. */
export const cacheKey = (q: GeoQuery): string => `${fold(q.q).replace(/\s+/g, " ").trim()}|${(q.cc ?? "").toLowerCase()}`;

export type Cached = { found: true; lat: number; lon: number; display: string } | { found: false };

/** What the cache holds for a query: null when it was never asked, or a negative answer is old enough to ask again. */
export function cached(db: Database, q: GeoQuery, now: Date): Cached | null {
  const r = db.query("SELECT found, lat, lon, display, fetched_at AS at FROM geocode_cache WHERE query = ?").get(cacheKey(q)) as { found: number; lat: number | null; lon: number | null; display: string; at: string } | null;
  if (!r) return null;
  if (r.found === 1 && r.lat !== null && r.lon !== null) return { found: true, lat: r.lat, lon: r.lon, display: r.display };
  return +now - Date.parse(r.at) >= RETRY_NEGATIVE_MS ? null : { found: false };
}

/**
 * Ask the geocoder unless the cache already knows, and keep the answer for good (a negative one too). `near` is the city the
 * address is said to be in: a hit too far from it, or coarser than a street, is kept as "not found". Throws `GeoError`
 * (nothing is kept then: the service did not answer, which says nothing about the address).
 */
export async function geocode(db: Database, geocoder: Geocoder, q: GeoQuery, near: { lat: number; lon: number } | null, now: Date, minRank: number = MIN_RANK): Promise<{ result: Cached; asked: boolean }> {
  const hit = cached(db, q, now);
  if (hit) return { result: hit, asked: false };
  const got = await geocoder.lookup(q);
  const good = got !== null && got.rank >= minRank && (!near || km(near.lat, near.lon, got.lat, got.lon) <= MAX_FROM_CITY_KM);
  db.query("INSERT OR REPLACE INTO geocode_cache (query, found, lat, lon, place_rank, display, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(cacheKey(q), good ? 1 : 0, good ? got.lat : null, good ? got.lon : null, got?.rank ?? null, got?.display ?? "", now.toISOString());
  return { result: good ? { found: true, lat: got.lat, lon: got.lon, display: got.display } : { found: false }, asked: true };
}
