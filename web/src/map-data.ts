import type { Area, AreaPosting, Bounds as Box, MatchRow, Scope } from "./api.ts";
import type { MapInfo } from "./map-api.ts";

export type { Box };

/** Below this zoom the map draws one circle per city, with its count; from it on, a dot for every job, a name tag where there is room, and a bubble per city for the postings with no place of their own. */
export const CITY_ZOOM = 8.5;

/** The key of a company's logo: its name folded (the server's `companyKey`). */
export const logoKey = (name: string): string => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/** How wide a company name may be on a tag, in pixels, at a zoom: short when zoomed out, longer as the map opens. A hovered or selected tag shows it whole. */
export const nameMax = (zoom: number): number => (zoom < 10 ? 52 : zoom < 11 ? 68 : zoom < 12 ? 88 : zoom < 13 ? 108 : zoom < 14 ? 132 : 160);
/** About how wide a character of the name is (11 px type). */
const CHAR_W = 6;

/** A tag's width in pixels, from what it shows: the logo, the score, the name cut to `nameMax`, and "+N". Used to tell which tags overlap. */
export function tagWidth(m: Pick<Mark, "text" | "name" | "sub">, zoom: number): number {
  const name = m.name ? Math.min(m.name.length * CHAR_W, nameMax(zoom)) + 6 : 0;
  const more = m.sub ? m.sub.length * 6 + 6 : 0;
  // padding 12, border 3, logo 16 + gap 6, the score
  return 12 + 3 + 22 + m.text.length * 8 + name + more;
}

const finite = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);
const round = (n: number, d = 5): string => n.toFixed(d);

/** What the quick estimate says in words, for a posting that has no score: the box on its row shows "–" with these. */
export const estimateWord = (e: number): string => (e >= 70 ? "looks close" : e >= 48 ? "possible" : "unlikely");

/** A match the person sent away, in the shape of the area's postings, so one list draws both. */
export function fromMatch(m: MatchRow): AreaPosting {
  const own = (m.placeHow === "address" || m.placeHow === "office") && finite(m.lat) && finite(m.lon);
  const lat = own ? m.lat : (m.cityLat ?? null);
  const lng = own ? m.lon : (m.cityLon ?? null);
  return {
    id: m.posting,
    title: m.title,
    company: m.company,
    companyKey: logoKey(m.company),
    city: (m.place.split(",")[0] ?? "").trim() || m.place,
    lat,
    lng,
    placeHow: m.placeHow || (finite(lat) ? "city" : "none"),
    hasAddress: own,
    ...(m.approx !== undefined ? { approx: m.approx } : {}),
    remote: false,
    score: m.score,
    verdict: m.verdict,
    stale: m.stale,
    estimate: m.prescore,
    distanceKm: null,
  };
}

/** One thing drawn on the map. A tag is the address of one or more postings, a bubble is a city's postings without an address, a circle is a whole city. */
export type Mark = {
  key: string;
  kind: "circle" | "tag" | "bubble";
  lat: number;
  lng: number;
  /** The postings it stands for (none for a circle: it is a count from the server, not a list). */
  ids: number[];
  verdict: "strong" | "maybe" | "skip" | "none";
  /** The big text: the best score, or "–". For a circle, the count. */
  text: string;
  /** The small text: "+2" on a tag with more postings, "best 82", "no score" on a circle. */
  sub: string;
  /** A tag: the company of its best posting, cut by the page to fit; its logo's key and whether the server holds the logo. */
  name: string;
  logoKey: string;
  hasLogo: boolean;
  /** How many more postings are at the same address (tag only). */
  more: number;
  /** Circle: its diameter in pixels. */
  size: number;
  /** Words for the screen reader and the tooltip. */
  label: string;
  /** The city a circle or a bubble belongs to. */
  city: string;
  /** A tag whose postings sit at the company's office or seat, or at a district, not at an address the posting named: drawn dashed ("place is approximate"). */
  approx: boolean;
  /** Who takes room first when tags overlap: the best score, else the quick estimate under it. */
  rank: number;
};

const verdictOf = (p: AreaPosting): Mark["verdict"] => (p.score === null ? "none" : (p.verdict ?? "skip"));
const isApprox = (p: AreaPosting): boolean => p.approx ?? p.placeHow === "district";
const rank = (a: AreaPosting, b: AreaPosting): number => (b.score ?? -1) - (a.score ?? -1) || b.estimate - a.estimate || b.id - a.id;
const plus = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * What the map draws for an area read. Zoomed out: one circle per city, counted by the server's `cities` (so a thousand postings are
 * a handful of circles that zoom in on a click). Zoomed in: a tag for every address (the best job there, "+N" for the others) and
 * one dashed bubble per city for the postings that name only the city. The map draws a dot for each tag; which tags get room is
 * decided on screen (`placeTags`). Everything is shown: the map has no filter.
 */
export function marksFor(area: Area, zoom: number): Mark[] {
  if (zoom < CITY_ZOOM) {
    const out: Mark[] = [];
    for (const c of area.cities) {
      const n = c.count;
      const best = c.bestScore;
      out.push({
        key: `c|${c.city}|${round(c.lat, 2)}|${round(c.lng, 2)}`,
        kind: "circle",
        lat: c.lat,
        lng: c.lng,
        ids: [],
        verdict: "none",
        text: String(n),
        sub: best !== null ? `${n === 1 ? "job" : "jobs"} · best ${best}` : `${n === 1 ? "job" : "jobs"} · no score`,
        name: "",
        logoKey: "",
        hasLogo: false,
        more: 0,
        size: Math.round(66 + Math.sqrt(n) * 8),
        label: `${c.city}: ${plus(n, "job")}${best !== null ? `, best score ${best}` : ", none scored"}. Zoom in.`,
        city: c.city,
        approx: false,
        rank: best ?? -1,
      });
    }
    return out;
  }
  const out: Mark[] = [];
  const at = new Map<string, AreaPosting[]>();
  const nowhere = new Map<string, { city: string; lat: number; lng: number; list: AreaPosting[] }>();
  for (const p of area.dots ?? area.postings) {
    if (p.remote || !finite(p.lat) || !finite(p.lng)) continue;
    if (p.hasAddress || p.placeHow === "district") {
      const k = `${round(p.lat)},${round(p.lng)}`;
      const g = at.get(k);
      if (g) g.push(p);
      else at.set(k, [p]);
    } else {
      const k = p.city.toLowerCase();
      const g = nowhere.get(k);
      if (g) g.list.push(p);
      else nowhere.set(k, { city: p.city, lat: p.lat, lng: p.lng, list: [p] });
    }
  }
  for (const [k, list] of at) {
    list.sort(rank);
    const top = list[0]!;
    const companies = new Set(list.map((p) => p.company));
    out.push({
      key: `t|${k}`,
      kind: "tag",
      lat: top.lat!,
      lng: top.lng!,
      ids: list.map((p) => p.id),
      verdict: verdictOf(top),
      text: top.score === null ? "–" : String(top.score),
      sub: list.length > 1 ? `+${list.length - 1}` : "",
      name: top.company,
      logoKey: top.companyKey ?? logoKey(top.company),
      hasLogo: top.hasLogo !== false,
      more: list.length - 1,
      size: 0,
      label: list.length === 1 ? `${top.score ?? "not scored"}: ${top.title}, ${top.company}` : `${plus(list.length, "posting")} at ${companies.size === 1 ? top.company : "this address"}, best ${top.score ?? "not scored"}`,
      city: top.city,
      approx: list.every(isApprox),
      rank: (top.score ?? -1) + top.estimate / 1000,
    });
  }
  for (const [k, g] of nowhere) {
    g.list.sort(rank);
    out.push({
      key: `b|${k}`,
      kind: "bubble",
      lat: g.lat,
      lng: g.lng,
      ids: g.list.map((p) => p.id),
      verdict: "none",
      text: `${g.city} · ${g.list.length} without address`,
      sub: "",
      name: "",
      logoKey: "",
      hasLogo: false,
      more: 0,
      size: 0,
      label: `${g.city}: ${plus(g.list.length, "posting")} without an address. Show them in the list.`,
      city: g.city,
      approx: false,
      rank: -2,
    });
  }
  out.sort((a, b) => b.rank - a.rank || a.key.localeCompare(b.key));
  return out;
}

/** A tag on screen: where its point is (the tag stands above it), how big it is and who takes room first (its mark's `rank`). */
export type Spot = { key: string; x: number; y: number; w: number; h: number; rank: number };

/** The gap, in pixels, left between two tags, and between a tag and the dot under it. */
const TAG_GAP = 4;

/**
 * Which tags get room. The best scores take room first; a tag that would overlap one already placed stays a dot (every job has its dot
 * anyway), and zooming in moves the points apart so it gets its room then. A tag stands above its point, centred on it. Greedy and
 * cheap: the tags placed are few, so each test only looks at them. Returns the keys of the tags to draw.
 */
export function placeTags(spots: Spot[], most = Infinity): Set<string> {
  const placed: { l: number; r: number; t: number; b: number }[] = [];
  const out = new Set<string>();
  for (const s of [...spots].sort((a, b) => b.rank - a.rank || a.key.localeCompare(b.key))) {
    if (out.size >= most) break;
    const box = { l: s.x - s.w / 2 - TAG_GAP / 2, r: s.x + s.w / 2 + TAG_GAP / 2, t: s.y - s.h - TAG_GAP, b: s.y };
    if (placed.some((u) => box.l < u.r && box.r > u.l && box.t < u.b && box.b > u.t)) continue;
    placed.push(box);
    out.add(s.key);
  }
  return out;
}

/** The view a map reports can run past the globe; the server wants longitudes in -180..180 and latitudes in -90..90. */
export function clampBox(b: Box): Box {
  const span = b.east - b.west;
  const lng = (n: number) => Math.max(-180, Math.min(180, n));
  return { west: span >= 360 ? -180 : lng(b.west), east: span >= 360 ? 180 : lng(b.east), south: Math.max(-85, Math.min(85, b.south)), north: Math.max(-85, Math.min(85, b.north)) };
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

/** The box the map starts in, and "around home" frames: the jobs around the home (never tighter than about 5 km across, so one job is not a street). Null when the server knows of none. */
export function fittedBox(home: MapInfo["home"]): Bounds | null {
  const b = home?.jobsBox;
  if (!b) return null;
  const padLat = Math.max(0, 0.05 - (b[3] - b[1])) / 2;
  const padLon = Math.max(0, 0.08 - (b[2] - b[0])) / 2;
  return [[b[0] - padLon, b[1] - padLat], [b[2] + padLon, b[3] + padLat]];
}

/** The places the "jump to" chips go to. They only move the map. */
export type Jump = "near" | "city" | "country" | "europe";

/** A box that frames one city (about 30 km across). */
export function cityBox(lat: number, lng: number): Bounds {
  const dy = 0.13;
  const dx = (dy / Math.cos((lat * Math.PI) / 180)) * 1.6;
  return [[lng - dx, lat - dy], [lng + dx, lat + dy]];
}

/** The box a map of about 800 by 700 pixels shows when it is centred on a point at a zoom (what the Places tab asks for). */
export function boxAt(lat: number, lng: number, zoom: number): Bounds {
  const dx = (360 * (800 / 512)) / 2 ** zoom / 2;
  const dy = (dx * 0.875) * Math.cos((lat * Math.PI) / 180);
  return [[lng - dx, lat - dy], [lng + dx, lat + dy]];
}

/** Kilometres between two points. */
export function kmBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180;
  const x = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}

/** The box a jump frames; null when it needs a home and there is none. */
export function jumpBounds(to: Jump, home: MapInfo["home"]): Bounds | null {
  if (to === "europe") return EUROPE;
  if (!home) return null;
  if (to === "city") return cityBox(home.lat, home.lon);
  return scopeBounds(to === "near" ? "near" : "country", home);
}

/** The box a map of `w` by `h` pixels shows when it is fitted to `b` (what the list asks for while no map is on screen, as on a phone's list view). */
export function viewOf(b: Bounds, w = 760, h = 640): Box {
  const lat = (a: number) => Math.log(Math.tan(Math.PI / 4 + (a * Math.PI) / 360));
  const un = (y: number) => ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
  const spanLng = Math.max(1e-6, b[1][0] - b[0][0]);
  const spanY = Math.max(1e-6, lat(b[1][1]) - lat(b[0][1]));
  // pixels per degree of longitude and per unit of Mercator y, the tighter of the two fits
  const k = Math.min(w / spanLng, h / ((spanY * 180) / Math.PI));
  const cx = (b[0][0] + b[1][0]) / 2;
  const cy = (lat(b[0][1]) + lat(b[1][1])) / 2;
  const halfLng = w / k / 2;
  const halfY = ((h / k / 2) * Math.PI) / 180;
  return clampBox({ west: cx - halfLng, east: cx + halfLng, south: un(cy - halfY), north: un(cy + halfY) });
}
