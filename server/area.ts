import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { resolveHome } from "./feeds/home.ts";
import { explainPrescore } from "./feeds/prescore.ts";
import { EUROPE, km, titleScope, type Place } from "./feeds/places.ts";
import { companyKey, PLACE_HOWS, type PlaceHow } from "./placing.ts";
import { logoKeys } from "./logos.ts";
import { EMPTY_PROFILE, PERSON, stored, type Profile } from "./profile.ts";
import { verdictOf, type Verdict } from "./matches.ts";

// ---- the quick estimate: by code, for every open posting, no model ------------------------------------------------------

/** How much of a posting's text the estimate reads. */
const TEXT_CHARS = 2000;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "[\\p{L}\\p{N}]";
/** One regex for a list of phrases, each as a whole word (so "C" is not in "Cloud"); null for an empty list. */
const anyOf = (phrases: string[]): RegExp | null => {
  const list = [...new Set(phrases.map((p) => p.trim().toLowerCase()).filter(Boolean))].sort((a, b) => b.length - a.length);
  return list.length ? new RegExp(`(?<!${WORD})(?:${list.map(escapeRe).join("|")})(?!${WORD})`, "gu") : null;
};
const found = (re: RegExp | null, text: string): Set<string> => {
  const out = new Set<string>();
  if (!re) return out;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) out.add(m[0]);
  return out;
};

const STOP = new Set("with that this from have want next more less work working role roles team teams into very much also than then them they their about like some such where when what which while less want would could should still only over other".split(" "));
/** The words (4 letters or more) of free text that say something: used for "what I want next" and the wishes. */
const wordsOf = (...texts: string[]): string[] => [...new Set(texts.join(" ").toLowerCase().split(/[^\p{L}\p{N}+#]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))];

type Seniority = "manager" | "lead" | "staff" | "senior" | "junior" | "plain";
const seniorityOf = (title: string): Seniority => {
  const t = title.toLowerCase();
  if (/manager|head of|director|vp\b/.test(t)) return "manager";
  if (/\blead\b|team lead/.test(t)) return "lead";
  if (/staff|principal/.test(t)) return "staff";
  if (/intern|junior|graduate|trainee|working student/.test(t)) return "junior";
  if (/senior|\bsr\.?\b/.test(t)) return "senior";
  return "plain";
};
const WANTS: Record<string, Seniority[]> = { "hands-on senior": ["senior", "plain"], "staff or principal": ["staff"], lead: ["lead"], manager: ["manager"] };

/** What the estimate reads from the profile, ready to use on many postings. */
export type EstimateKit = { roles: string[]; skills: RegExp | null; wishes: RegExp | null; avoid: RegExp | null; levels: Set<Seniority>; belowLevel: boolean };

export function estimateKit(profile: Profile, roles: string[]): EstimateKit {
  const levels = new Set<Seniority>();
  for (const l of profile.levels) for (const s of WANTS[l] ?? []) levels.add(s);
  return { roles, skills: anyOf(profile.skills), wishes: anyOf(wordsOf(profile.next, ...profile.wishes)), avoid: anyOf(profile.avoid), levels, belowLevel: profile.belowLevel };
}

/**
 * A quick estimate (0 to 100) of how well a posting may fit, from its title and the start of its text. It builds on the pre-score
 * (the wanted roles in the title, the built-in list without any, seniority and "manager or sales" adjustments) and adds: the
 * profile's skills found in the title (+6 each) and the text (+2 each, together at most +20), words of "what I want next" and the
 * wishes (+4 in the title, +1 in the text, at most +10), the never-list (-40 in the title, -15 in the text), and the levels the person
 * looks for (a title above or below them -10; a junior title -30 when roles below the level are switched off). A title that
 * does not read as the person's kind is held at 35 at most; so is a remote job that `away` says the person may not do from where they live
 * (see `remoteAway`). Not a judgement: golem judges.
 */
export function estimate(title: string, text: string, kit: EstimateKit, away = false): number {
  const why = explainPrescore(title, kit.roles);
  const t = title.toLowerCase();
  const body = text.slice(0, TEXT_CHARS).toLowerCase();
  const inTitle = found(kit.skills, t);
  const inText = [...found(kit.skills, body)].filter((s) => !inTitle.has(s));
  const skills = Math.min(20, 6 * inTitle.size + 2 * inText.length);
  const wTitle = found(kit.wishes, t);
  const wText = [...found(kit.wishes, body)].filter((s) => !wTitle.has(s));
  const wishes = Math.min(10, 4 * wTitle.size + wText.length);
  let n = why.by === "none" ? Math.min(35, skills + wishes) : why.score + skills + wishes;
  if (found(kit.avoid, t).size) n -= 40;
  else if (found(kit.avoid, body).size) n -= 15;
  if (kit.levels.size) {
    const s = seniorityOf(title);
    if (s === "manager" && kit.levels.has("manager") && why.adjust.some((a) => a.startsWith("manager"))) n += 25;
    if (!kit.levels.has(s)) n -= s === "junior" && !kit.belowLevel ? 30 : 10;
  }
  if (away) n = Math.min(n, AWAY_CAP);
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** The version of the estimate's rules: a change here makes every estimate again. 2: a remote job closed to the person's country is held at `AWAY_CAP`. */
export const ESTIMATE_RULES = 2;
/** The most a remote job closed to the person's region may be estimated at: "unlikely". */
export const AWAY_CAP = 35;

/**
 * True when a remote job may not be done from the person's country: its remote scope (class `rno`) leaves the home country and, for a
 * European home, Europe out, or its title names a place that does ("... - Brazil/Remote", "US only") and not the home. Worldwide or an unstated
 * region is not away: the person is told, not turned away.
 */
export function remoteAway(title: string, scopeClass: string, homeCc: string): boolean {
  if (scopeClass === "rno") return true;
  const s = new Set(titleScope(title));
  if (!s.size || s.has("WORLD")) return false;
  return !(s.has(homeCc) || (EUROPE.has(homeCc) && s.has("EU")));
}

const kitOf = (db: Database): { kit: EstimateKit; signature: string } => {
  const profile = stored(db)?.profile ?? EMPTY_PROFILE;
  const roles = resolveHome(db).roles;
  const signature = JSON.stringify({ rules: ESTIMATE_RULES, cc: resolveHome(db).cc, roles, skills: profile.skills, wishes: profile.wishes, avoid: profile.avoid, next: profile.next, levels: profile.levels, belowLevel: profile.belowLevel });
  return { kit: estimateKit(profile, roles), signature };
};

/**
 * Give every open posting an estimate: those without one (new ones), and all of them when the profile (roles, skills, wishes, never-list,
 * next, levels) has changed since the last time. Cheap enough to call before a read; returns how many were computed.
 */
export function refreshEstimates(db: Database): number {
  const { kit, signature } = kitOf(db);
  const old = db.query("SELECT value FROM meta WHERE key = 'estimate'").get() as { value: string } | null;
  if (old?.value !== signature) db.query("UPDATE postings SET estimate = NULL").run();
  const cc = resolveHome(db).cc;
  const rows = db.query("SELECT id, title, remote, scope_class AS cls, substr(text, 1, ?) AS text FROM postings WHERE closed_at IS NULL AND estimate IS NULL").all(TEXT_CHARS) as { id: number; title: string; remote: number | null; cls: string; text: string }[];
  if (!rows.length && old?.value === signature) return 0;
  const set = db.query("UPDATE postings SET estimate = ? WHERE id = ?");
  db.transaction(() => {
    for (const r of rows) set.run(estimate(r.title, r.text, kit, r.remote === 1 && remoteAway(r.title, r.cls, cc)), r.id);
    db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('estimate', ?)").run(signature);
  })();
  return rows.length;
}

// ---- postings in a map area --------------------------------------------------------------------------------------------

export type Bounds = { west: number; south: number; east: number; north: number };
export const SHOWS = ["all", "scored", "good"] as const;
export type Show = (typeof SHOWS)[number];

export type AreaPosting = {
  id: number;
  title: string;
  company: string;
  /** The company's key (its name folded), the address of its logo: `/api/logo/<key>`. */
  companyKey: string;
  /** True when the app holds a logo for the company; the page asks for no other. */
  hasLogo: boolean;
  /** The posting's first city (as the feed named it), or its place text. */
  city: string;
  /** The point to draw: the posting's own (address or office), else its city's; null when none is known. */
  lat: number | null;
  lng: number | null;
  placeHow: PlaceHow | "none";
  /** True when the point is a street address or a company office; false when it is the city only (draw it in the city's bubble, not as a pin). */
  hasAddress: boolean;
  /** True when the point is only near the job: the company's office or seat in the posting's city (the posting named no address), or a district. The map draws it dashed and the card says "place is approximate". */
  approx: boolean;
  remote: boolean;
  /** The score golem gave, or null when not scored. */
  score: number | null;
  verdict: Verdict | null;
  /** Scored against an older version of the profile. */
  stale: boolean;
  /** The quick estimate from code (0 to 100). */
  estimate: number;
  /** A remote job that is closed to the person's country: its estimate is held at "unlikely" and it sorts after the open ones. */
  away: boolean;
  /** Kilometres from home; null when no home is set or the posting has no point. */
  distanceKm: number | null;
};

export type CityBubble = { city: string; lat: number; lng: number; count: number; scored: number; /** Strong or maybe. */ good: number; bestScore: number | null; bestEstimate: number };
export type AreaCounts = { total: number; scored: number; notScored: number; withoutAddress: number; remote: number; /** Postings the `show` filter lets through, before the limit. */ shown: number };
export type AreaResult = {
  mode: "area" | "anywhere";
  bounds: Bounds | null;
  show: Show;
  counts: AreaCounts;
  /** The best `limit` postings of the area, for the list. */
  postings: AreaPosting[];
  /** Every on-site posting of the area with a point, best first, at most `MAX_DOTS`: what the map draws as dots and tags. Only when asked for (`dots`), and only with bounds. */
  dots: AreaPosting[];
  cities: CityBubble[];
  remote: AreaPosting[];
};

export type AreaQuery = { bounds: Bounds | null; show: Show; remote: boolean; limit: number; /** Also answer `dots` (the map is close enough to draw every job). */ dots?: boolean };
/** The most dots one answer holds: a view with more shows the best of them, and zooming in shows the rest. */
export const MAX_DOTS = 2000;
export const DEFAULT_AREA_LIMIT = 100;
export const MAX_AREA_LIMIT = 500;
const MAX_CITIES = 300;

/** Bounds from a query string's west, south, east, north: null when none is given, a refusal when only some are or they are not degrees. West may be above east (a box across the 180th meridian). */
export function readBounds(q: URLSearchParams | Record<string, unknown>): Bounds | null {
  const get = (k: string): unknown => (q instanceof URLSearchParams ? q.get(k) : q[k]);
  const keys = ["west", "south", "east", "north"] as const;
  const given = keys.filter((k) => get(k) !== null && get(k) !== undefined && get(k) !== "");
  if (!given.length) return null;
  if (given.length < 4) throw new Refused("the bounds are west, south, east and north, all four");
  const n = Object.fromEntries(keys.map((k) => [k, typeof get(k) === "number" ? (get(k) as number) : Number(get(k))])) as Bounds;
  if (keys.some((k) => !Number.isFinite(n[k]))) throw new Refused("the bounds must be numbers");
  if (n.south < -90 || n.north > 90 || n.south > n.north) throw new Refused("south and north must be latitudes with south below north");
  if (n.west < -180 || n.west > 180 || n.east < -180 || n.east > 180) throw new Refused("west and east must be longitudes from -180 to 180");
  return n;
}

const inside = (b: Bounds, lat: number, lon: number): boolean => lat >= b.south && lat <= b.north && (b.west <= b.east ? lon >= b.west && lon <= b.east : lon >= b.west || lon <= b.east);

type Row = { id: number; title: string; company: string; label: string; remote: number | null; lat: number | null; lon: number | null; how: string; src: string; places: string; estimate: number | null; cls: string; score: number | null; verdict: string | null; old: number | null };

const parsePlaces = (s: string): Place[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as Place[]) : [];
  } catch {
    return [];
  }
};

/** The open postings a person may see, with their match (not the ones sent away). Own finds only; never another person's. */
const LOAD = `SELECT p.id, p.title, p.company, p.place_label AS label, p.remote, p.lat, p.lon, p.place_how AS how, p.place_source AS src, p.places, p.estimate, p.scope_class AS cls,
    m.score, m.verdict, m.profile_version <> (SELECT profile_version FROM people WHERE id = ${PERSON}) AS old
  FROM postings p LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON}
  WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ${PERSON}) AND (m.id IS NULL OR m.state <> 'dismissed')
  AND NOT EXISTS (SELECT 1 FROM posting_dismissals d WHERE d.posting = p.id AND d.person = ${PERSON})`;

type Placed = { post: AreaPosting; city: { name: string; lat: number; lng: number } | null };

/** Rank: scored first (best first), then not scored by estimate (best first), the remote jobs closed to the person's country last of those; the newest posting wins a tie. */
const byRank = (a: AreaPosting, b: AreaPosting): number => (b.score ?? -1) - (a.score ?? -1) || Number(a.away) - Number(b.away) || b.estimate - a.estimate || b.id - a.id;

function place(r: Row, home: { lat: number; lon: number } | null, cc: string, logos: Set<string>): Placed {
  const places = parsePlaces(r.places);
  const named = places.find((p) => p.city) ?? null;
  const cityPoint = places.find((p) => p.city && p.lat !== null && p.lon !== null) ?? null;
  const own = r.lat !== null && r.lon !== null;
  const lat = own ? r.lat : cityPoint?.lat ?? null;
  const lng = own ? r.lon : cityPoint?.lon ?? null;
  const how = (PLACE_HOWS as readonly string[]).includes(r.how) ? (r.how as PlaceHow) : "";
  const score = r.score;
  const post: AreaPosting = {
    id: r.id,
    title: r.title,
    company: r.company,
    companyKey: companyKey(r.company),
    hasLogo: logos.has(companyKey(r.company)),
    city: named?.city ?? r.label,
    lat,
    lng,
    placeHow: how || (cityPoint ? "city" : "none"),
    hasAddress: own && (how === "address" || how === "office"),
    // The job's own words gave no address: the point is the company's office or seat in its city (not one the person typed), or a district.
    approx: own && ((how === "office" && r.src !== "hand") || how === "district"),
    remote: r.remote === 1,
    score,
    verdict: score === null ? null : ((r.verdict as Verdict | null) ?? verdictOf(score)),
    stale: r.old === 1,
    estimate: r.estimate ?? 0,
    away: r.remote === 1 && remoteAway(r.title, r.cls, cc),
    distanceKm: home && lat !== null && lng !== null ? Math.round(km(home.lat, home.lon, lat, lng)) : null,
  };
  return { post, city: cityPoint?.city && cityPoint.lat !== null && cityPoint.lon !== null ? { name: cityPoint.city, lat: cityPoint.lat, lng: cityPoint.lon as number } : null };
}

const good = (p: AreaPosting): boolean => p.verdict === "strong" || p.verdict === "maybe";

/**
 * The open postings whose place lies in the bounds (or, without bounds, anywhere), ranked scored first and then by estimate; counts over
 * all of them; a bubble per city for zoomed-out views; and, when asked, the remote postings (they are not on the map). Nothing is hidden
 * by the person's scope: the map decides what the person looks at.
 */
export function postingsInArea(db: Database, q: AreaQuery): AreaResult {
  refreshEstimates(db);
  const person = resolveHome(db);
  const home = person.isDefault ? null : { lat: person.lat, lon: person.lon };
  const rows = db.query(LOAD).all() as Row[];
  const logos = logoKeys(db);
  const inArea: AreaPosting[] = [];
  const remote: AreaPosting[] = [];
  const bubbles = new Map<string, CityBubble>();
  let remoteCount = 0;
  for (const r of rows) {
    if (r.remote === 1) {
      remoteCount++;
      if (q.remote) remote.push(place(r, home, person.cc, logos).post);
      continue;
    }
    // A cheap test first: a posting with its own point outside the bounds needs nothing more.
    if (q.bounds && r.lat !== null && r.lon !== null && !inside(q.bounds, r.lat, r.lon)) continue;
    const { post, city } = place(r, home, person.cc, logos);
    if (q.bounds && (post.lat === null || post.lng === null || !inside(q.bounds, post.lat, post.lng))) continue;
    inArea.push(post);
    if (city) {
      const key = `${city.name.toLowerCase()}|${city.lat.toFixed(2)}|${city.lng.toFixed(2)}`;
      const b = bubbles.get(key) ?? { city: city.name, lat: city.lat, lng: city.lng, count: 0, scored: 0, good: 0, bestScore: null, bestEstimate: 0 };
      b.count++;
      if (post.score !== null) {
        b.scored++;
        b.bestScore = Math.max(b.bestScore ?? 0, post.score);
      }
      if (good(post)) b.good++;
      b.bestEstimate = Math.max(b.bestEstimate, post.estimate);
      bubbles.set(key, b);
    }
  }
  const shows = (p: AreaPosting): boolean => (q.show === "all" ? true : q.show === "scored" ? p.score !== null : good(p));
  const listed = inArea.filter(shows).sort(byRank);
  const scored = inArea.filter((p) => p.score !== null).length;
  return {
    mode: q.bounds ? "area" : "anywhere",
    bounds: q.bounds,
    show: q.show,
    counts: { total: inArea.length, scored, notScored: inArea.length - scored, withoutAddress: inArea.filter((p) => !p.hasAddress).length, remote: remoteCount, shown: listed.length },
    postings: listed.slice(0, q.limit),
    dots: q.dots && q.bounds ? inArea.filter((p) => p.lat !== null && p.lng !== null).sort(byRank).slice(0, MAX_DOTS) : [],
    cities: [...bubbles.values()].sort((a, b) => b.count - a.count || a.city.localeCompare(b.city)).slice(0, MAX_CITIES),
    remote: remote.filter(shows).sort(byRank).slice(0, q.limit),
  };
}

/** The postings the person sent away with "Not for me" while they had no score (the scored ones are in the matches' "dismissed" list), best estimate first. */
export function dismissedPostings(db: Database): AreaPosting[] {
  refreshEstimates(db);
  const person = resolveHome(db);
  const home = person.isDefault ? null : { lat: person.lat, lon: person.lon };
  const rows = db
    .query(
      `SELECT p.id, p.title, p.company, p.place_label AS label, p.remote, p.lat, p.lon, p.place_how AS how, p.place_source AS src, p.places, p.estimate, p.scope_class AS cls,
         NULL AS score, NULL AS verdict, 0 AS old
       FROM postings p JOIN posting_dismissals d ON d.posting = p.id AND d.person = ${PERSON}
       WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ${PERSON}) AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.person = ${PERSON})`,
    )
    .all() as Row[];
  const logos = logoKeys(db);
  return rows.map((r) => place(r, home, person.cc, logos).post).sort(byRank);
}

/** The query of `GET /api/postings/area`, checked. */
export function readAreaQuery(q: URLSearchParams): AreaQuery {
  const show = q.get("show") ?? "all";
  if (!(SHOWS as readonly string[]).includes(show)) throw new Refused(`show must be one of ${SHOWS.join(", ")}`);
  const raw = q.get("limit");
  const limit = raw === null || raw === "" ? DEFAULT_AREA_LIMIT : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AREA_LIMIT) throw new Refused(`limit is a whole number from 1 to ${MAX_AREA_LIMIT}`);
  return { bounds: readBounds(q), show: show as Show, remote: q.get("remote") === "1", limit, dots: q.get("dots") === "1" };
}

/** The ids of the best `limit` postings in the bounds that have no score, best estimate first: what "Score the best 10 here" sends to scoring. */
export function bestUnscoredIn(db: Database, bounds: Bounds, limit: number): number[] {
  const all = postingsInArea(db, { bounds, show: "all", remote: false, limit: Number.MAX_SAFE_INTEGER });
  return all.postings.filter((p) => p.score === null).sort((a, b) => b.estimate - a.estimate || b.id - a.id).slice(0, limit).map((p) => p.id);
}
