import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveHome } from "./feeds/home.ts";
import { gazetteer, km, NEAR_KM } from "./feeds/places.ts";
import { PERSON } from "./profile.ts";

/** The offline map's file name: put it in the data folder, next to the database. */
export const TILES_FILE = "map.pmtiles";

/** Where the offline tiles file belongs for a database at `dbFile`; null for an in-memory database. */
export const tilesPathFor = (dbFile: string): string | null => (dbFile === ":memory:" ? null : join(dirname(dbFile), TILES_FILE));

const isFile = (path: string | null | undefined): path is string => {
  if (!path) return false;
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
};

export type MapInfo = {
  /** "offline": the tiles are one local file, served by this app; "online": OpenFreeMap's. */
  tiles: "online" | "offline";
  /** The address the page reads the file from, when offline. */
  file: string | null;
  bytes: number | null;
  /** The person's home point and the "near" radius, for the ring; null until a home is set (the default home is not theirs). It is drawn here and never sent anywhere. */
  home: { lat: number; lon: number; radiusKm: number; /** [west, south, east, north] of the home country's cities, to fit "my country" on the map; null when unknown. */ countryBounds: [number, number, number, number] | null; /** [west, south, east, north] around the open on-site jobs that have a point inside the radius: the map starts fitted to it; null when there are none. */ jobsBox: [number, number, number, number] | null } | null;
};

/** The box around the open on-site postings with a point of their own within `radiusKm` of a home; null when there is none. One narrow query, not a read of every posting. */
export function jobsBoxAround(db: Database, home: { lat: number; lon: number }, radiusKm: number): [number, number, number, number] | null {
  const dLat = radiusKm / 111.2;
  const dLon = dLat / Math.max(0.01, Math.cos((home.lat * Math.PI) / 180));
  const rows = db
    .query(`SELECT lat, lon FROM postings WHERE closed_at IS NULL AND remote IS NOT 1 AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND (owner IS NULL OR owner = ${PERSON})`)
    .all(home.lat - dLat, home.lat + dLat, home.lon - dLon, home.lon + dLon) as { lat: number; lon: number }[];
  let box: [number, number, number, number] | null = null;
  for (const r of rows) {
    if (km(home.lat, home.lon, r.lat, r.lon) > radiusKm) continue;
    box = box ? [Math.min(box[0], r.lon), Math.min(box[1], r.lat), Math.max(box[2], r.lon), Math.max(box[3], r.lat)] : [r.lon, r.lat, r.lon, r.lat];
  }
  return box;
}

const boundsOfCountry = new Map<string, [number, number, number, number] | null>();
/** The box around the cities of one country in the bundled gazetteer (so "my country" fits the map without a table of countries). */
export function countryBounds(cc: string): [number, number, number, number] | null {
  if (boundsOfCountry.has(cc)) return boundsOfCountry.get(cc) ?? null;
  let box: [number, number, number, number] | null = null;
  for (const c of gazetteer().values()) {
    if (c.cc !== cc) continue;
    box = box ? [Math.min(box[0], c.lon), Math.min(box[1], c.lat), Math.max(box[2], c.lon), Math.max(box[3], c.lat)] : [c.lon, c.lat, c.lon, c.lat];
  }
  boundsOfCountry.set(cc, box);
  return box;
}

export const TILES_URL = "/api/map/tiles.pmtiles";

/** Which tiles the page uses, and where the home is. */
export function mapInfo(db: Database, tilesFile: string | null | undefined): MapInfo {
  const person = resolveHome(db);
  const radiusKm = person.radiusKm ?? NEAR_KM;
  const home = person.isDefault ? null : { lat: person.lat, lon: person.lon, radiusKm, countryBounds: countryBounds(person.cc), jobsBox: jobsBoxAround(db, person, radiusKm) };
  if (isFile(tilesFile)) return { tiles: "offline", file: TILES_URL, bytes: statSync(tilesFile).size, home };
  return { tiles: "online", file: null, bytes: null, home };
}

/** `Range: bytes=a-b` for a file of `size` bytes: [start, end] inclusive, or "bad" when it cannot be met; null for no (or an unusable) header. */
export function parseRange(header: string | null, size: number): [number, number] | "bad" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "bad";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "bad";
  return [start, end];
}

/** The tiles file with HTTP range requests (the pmtiles library reads only the bytes it needs). 404 when there is no file. */
export function serveTiles(req: Request, tilesFile: string | null | undefined): Response {
  if (!isFile(tilesFile)) return Response.json({ error: "no offline map file" }, { status: 404 });
  const st = statSync(tilesFile);
  const size = st.size;
  const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const base = { "accept-ranges": "bytes", etag, "content-type": "application/octet-stream", "cache-control": "no-cache" };
  const range = parseRange(req.headers.get("range"), size);
  if (range === "bad") return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
  const file = Bun.file(tilesFile);
  if (range === null) return new Response(file, { headers: { ...base, "content-length": String(size) } });
  const [start, end] = range;
  return new Response(file.slice(start, end + 1), { status: 206, headers: { ...base, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` } });
}
