import type { MatchRow, Scope, Verdict } from "./api.ts";
import type { MapInfo } from "./map-api.ts";

/** From this zoom on a posting that names only its city leaves the map for the tray: a pin at the city centre would claim a place nobody knows. */
export const CITY_ZOOM = 10;
/** Company names show on the pins from this zoom on. */
export const NAME_ZOOM = 11.5;

export type Pin = {
  /** One pin per point: an office (or address), or a city that is the only thing a posting names. */
  key: string;
  kind: "place" | "city";
  lat: number;
  lon: number;
  /** The matches here, best score first. */
  rows: MatchRow[];
  best: number;
  verdict: Verdict;
  /** The company when all the jobs are its, else null. */
  company: string | null;
  /** What the chip says: the office's address, or "<city>, no address". */
  label: string;
};

const finite = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);
const round = (n: number, d = 5): string => n.toFixed(d);

/** The most exact point newmonday knows for a match: its own (address, office), else its city's, else none. Never made up. */
export function pointOf(m: MatchRow): { kind: "place" | "city"; lat: number; lon: number } | null {
  if ((m.placeHow === "address" || m.placeHow === "office") && finite(m.lat) && finite(m.lon)) return { kind: "place", lat: m.lat, lon: m.lon };
  if (finite(m.cityLat) && finite(m.cityLon)) return { kind: "city", lat: m.cityLat, lon: m.cityLon };
  return null;
}

const cityName = (m: MatchRow): string => (m.place.split(",")[0] ?? "").trim() || "city";

/** The pins of some matches, best first, and the matches that have no point at all (remote, or a place nobody read): they go to the tray. */
export function placePins(rows: MatchRow[]): { pins: Pin[]; unplaced: MatchRow[] } {
  const groups = new Map<string, Pin>();
  const unplaced: MatchRow[] = [];
  for (const m of rows) {
    const p = pointOf(m);
    if (!p) {
      unplaced.push(m);
      continue;
    }
    const key = `${p.kind === "place" ? "p" : "c"}|${round(p.lat)},${round(p.lon)}`;
    const g = groups.get(key);
    if (g) {
      g.rows.push(m);
    } else {
      groups.set(key, { key, kind: p.kind, lat: p.lat, lon: p.lon, rows: [m], best: 0, verdict: "skip", company: null, label: "" });
    }
  }
  const pins = [...groups.values()];
  for (const g of pins) {
    g.rows.sort((a, b) => b.score - a.score);
    const top = g.rows[0]!;
    g.best = top.score;
    g.verdict = top.verdict;
    g.company = g.rows.every((r) => r.company === top.company) ? top.company : null;
    g.label = g.kind === "city" ? `${cityName(top)}, no address` : (g.rows.find((r) => r.office)?.office ?? (g.company ? `${g.company}, ${top.place}` : top.place));
  }
  pins.sort((a, b) => b.best - a.best);
  unplaced.sort((a, b) => b.score - a.score);
  return { pins, unplaced };
}

export type Box = { west: number; south: number; east: number; north: number };
/** How far the view's centre may be from a city for that city's no-address jobs to show in the tray. */
export const TRAY_KM = 15;

function kmBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const x = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}
const nearView = (p: { lat: number; lon: number }, b: Box): boolean => kmBetween((b.south + b.north) / 2, (b.west + b.east) / 2, p.lat, p.lon) <= TRAY_KM;

/** What the map shows at a zoom: the pins that stay on it, and the city-only matches that moved to the tray (those whose city the view is centred on, within 15 km: in a street view of the city, the tray stays). */
export function onTheMap(pins: Pin[], zoom: number, view: Box | null): { shown: Pin[]; tray: MatchRow[] } {
  if (zoom < CITY_ZOOM) return { shown: pins, tray: [] };
  const tray = pins.filter((p) => p.kind === "city" && (!view || nearView(p, view))).flatMap((p) => p.rows);
  tray.sort((a, b) => b.score - a.score);
  return { shown: pins.filter((p) => p.kind === "place"), tray };
}

export type PinFeature = {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: { key: string; kind: string; n: number; best: number; verdict: Verdict };
};

/** The features handed to the clustering source: one per pin. */
export function pinFeatures(pins: Pin[]): { type: "FeatureCollection"; features: PinFeature[] } {
  return {
    type: "FeatureCollection",
    features: pins.map((p) => ({ type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { key: p.key, kind: p.kind, n: p.rows.length, best: p.best, verdict: p.verdict } })),
  };
}

/** A circle on the ground, as a polygon: the "near" radius around home. */
export function circlePolygon(lat: number, lon: number, km: number, steps = 96): { type: "Feature"; geometry: { type: "Polygon"; coordinates: [number, number][][] }; properties: Record<string, never> } {
  const ring: [number, number][] = [];
  const dLat = km / 111.2;
  const dLon = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: {} };
}

export type Bounds = [[number, number], [number, number]];
const EUROPE: Bounds = [[-10, 36], [30, 58]];
const WORLD: Bounds = [[-125, -45], [150, 72]];

/** The box each scope fits: the radius around home, the home country, Europe, the world. Without a home the near and country scopes show Europe. */
export function scopeBounds(scope: Scope, home: MapInfo["home"]): Bounds {
  if (scope === "anywhere") return WORLD;
  if (scope === "europe" || !home) return EUROPE;
  if (scope === "country") {
    const b = home.countryBounds;
    if (b) {
      const padLon = Math.max(0.4, (b[2] - b[0]) * 0.08);
      const padLat = Math.max(0.3, (b[3] - b[1]) * 0.08);
      return [[b[0] - padLon, b[1] - padLat], [b[2] + padLon, b[3] + padLat]];
    }
    return [[home.lon - 4, home.lat - 2.5], [home.lon + 4, home.lat + 2.5]];
  }
  const dy = (home.radiusKm / 111.2) * 1.2;
  const dx = dy / Math.cos((home.lat * Math.PI) / 180);
  return [[home.lon - dx, home.lat - dy], [home.lon + dx, home.lat + dy]];
}

/**
 * The box around the pins of the current scope: the places (offices, addresses) when there are any, else the cities that have
 * only a "no address" pin; null with no pin at all. One point gets a box of a few hundred metres, so the map opens at street level.
 */
export function pinsBounds(pins: Pin[]): Bounds | null {
  const set = pins.some((p) => p.kind === "place") ? pins.filter((p) => p.kind === "place") : pins;
  if (!set.length) return null;
  const lons = set.map((p) => p.lon);
  const lats = set.map((p) => p.lat);
  let [w, e, s, n] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  if (e - w < 0.004) [w, e] = [w - 0.003, e + 0.003];
  if (n - s < 0.003) [s, n] = [s - 0.002, n + 0.002];
  return [[w, s], [e, n]];
}

const ORDER: Scope[] = ["near", "country", "europe", "anywhere"];
const spanOf = (b: Bounds): number => b[1][0] - b[0][0];

/**
 * The scope a zoomed-out view belongs to. Zooming out widens the scope when the view is clearly wider than the current one;
 * zooming in never narrows it (a person looking at a street in another city still wants that city's jobs). `lonSpan` is the
 * width in degrees of the part of the map the person can see.
 */
export function scopeForSpan(current: Scope, lonSpan: number, home: MapInfo["home"]): Scope {
  for (let i = ORDER.indexOf(current); i < ORDER.length; i++) {
    const s = ORDER[i]!;
    if (s === "anywhere" || lonSpan <= spanOf(scopeBounds(s, home)) * 1.5) return s;
  }
  return "anywhere";
}
