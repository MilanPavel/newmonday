import type { Database } from "bun:sqlite";
import { resolveHome, SCOPE_CLASSES } from "./feeds/home.ts";
import { EUROPE, km, NEAR_KM, type Place } from "./feeds/places.ts";
import { citiesOf, companyKey } from "./placing.ts";
import { PERSON } from "./profile.ts";

/** A company in a city whose postings still lack an address, with how much it matters to the owner. */
export type RankedPair = { companyKey: string; company: string; cityKey: string; city: string; cc: string | null; lat: number; lon: number; priority: number; tier: number; postings: number };

export const VIEW_DAYS = 7;
const DAY_MS = 86_400_000;
/** A map view counts as "looked at the city" when it is this small: a region, not a country or a continent. */
export const ZOOMED_LAT = 2.5;
export const ZOOMED_LON = 4;

/** The key a city's point is remembered under: the point to two decimals (the gazetteer gives a city one point). */
export const spotOf = (lat: number, lon: number): string => `${lat.toFixed(2)}|${lon.toFixed(2)}`;

/**
 * The owner looked at a part of the map: when it is zoomed in (a region, not a country), the cities whose centre fell inside are kept with
 * the time, for a week. Cheap: one upsert for each city on the screen.
 */
export function recordViews(db: Database, bounds: { west: number; south: number; east: number; north: number } | null, cities: { lat: number; lng: number }[], now: Date): void {
  if (!bounds || !cities.length) return;
  const lonSpan = bounds.west <= bounds.east ? bounds.east - bounds.west : bounds.east + 360 - bounds.west;
  if (bounds.north - bounds.south > ZOOMED_LAT || lonSpan > ZOOMED_LON) return;
  const at = now.toISOString();
  const put = db.query("INSERT INTO map_views (spot, seen_at) VALUES (?, ?) ON CONFLICT (spot) DO UPDATE SET seen_at = excluded.seen_at");
  db.transaction(() => {
    for (const c of cities) put.run(spotOf(c.lat, c.lng), at);
    db.query("DELETE FROM map_views WHERE seen_at < ?").run(new Date(+now - VIEW_DAYS * DAY_MS).toISOString());
  })();
}

/** The place tier of a city: near home 100, the home country 70, a city the owner looked at in the last 7 days 60, Europe 30, the rest 10. */
export function tierOf(c: { lat: number; lon: number; cc: string | null }, home: { lat: number; lon: number; cc: string; radiusKm?: number | undefined }, viewed: Set<string>): number {
  if (km(home.lat, home.lon, c.lat, c.lon) <= (home.radiusKm ?? NEAR_KM)) return 100;
  if (c.cc && c.cc === home.cc) return 70;
  if (viewed.has(spotOf(c.lat, c.lon))) return 60;
  if (c.cc && EUROPE.has(c.cc)) return 30;
  return 10;
}

type Row = { company: string; places: string; cc_hint: string | null; cls: string; estimate: number; verdict: number };

/**
 * Every company-and-city pair that has an open, non-remote posting with no address of its own, in the owner's scope, best first.
 * priority = place tier + the best posting there (a strong match 40, a maybe 25, else its quick estimate / 4) + min(10, postings there).
 * Remote postings never make a pair, and a pair whose postings are all outside the owner's scope is left out.
 */
export function rankPairs(db: Database, now: Date): RankedPair[] {
  const person = resolveHome(db);
  const inScope = new Set<string>(SCOPE_CLASSES[person.scope]);
  const rows = db
    .query(
      `SELECT p.company, p.places, p.cc_hint, p.scope_class AS cls, COALESCE(p.estimate, 0) AS estimate,
         COALESCE((SELECT MAX(CASE m.verdict WHEN 'strong' THEN 2 WHEN 'maybe' THEN 1 ELSE 0 END) FROM matches m WHERE m.posting = p.id AND m.state <> 'dismissed'), 0) AS verdict
       FROM postings p
       WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ?) AND p.remote IS NOT 1 AND p.place_how IN ('', 'city', 'district')`,
    )
    .all(PERSON) as Row[];
  const viewed = new Set((db.query("SELECT spot FROM map_views WHERE seen_at >= ?").all(new Date(+now - VIEW_DAYS * DAY_MS).toISOString()) as { spot: string }[]).map((r) => r.spot));
  const home = { lat: person.lat, lon: person.lon };
  const by = new Map<string, { pair: Omit<RankedPair, "priority" | "postings">; best: number; n: number }>();
  for (const r of rows) {
    if (!inScope.has(r.cls)) continue;
    const ck = companyKey(r.company);
    if (!ck) continue;
    let places: Place[] = [];
    try {
      places = JSON.parse(r.places) as Place[];
    } catch {
      continue;
    }
    const first = citiesOf(places, home).find((c) => c.place.lat !== null && c.place.lon !== null);
    if (!first) continue;
    const c = first.place as Place & { lat: number; lon: number };
    const id = `${ck}|${first.key}`;
    const cc = c.cc && !["EU", "XX"].includes(c.cc) ? c.cc : r.cc_hint;
    const value = r.verdict === 2 ? 40 : r.verdict === 1 ? 25 : Math.round(r.estimate / 4);
    const have = by.get(id);
    if (have) {
      have.best = Math.max(have.best, value);
      have.n++;
    } else by.set(id, { pair: { companyKey: ck, company: r.company, cityKey: first.key, city: c.city as string, cc, lat: c.lat, lon: c.lon, tier: tierOf({ lat: c.lat, lon: c.lon, cc }, { ...home, cc: person.cc, radiusKm: person.radiusKm }, viewed) }, best: value, n: 1 });
  }
  return [...by.values()]
    .map((g) => ({ ...g.pair, postings: g.n, priority: g.pair.tier + g.best + Math.min(10, g.n) }))
    .sort((a, b) => b.priority - a.priority || b.postings - a.postings || a.company.localeCompare(b.company));
}
