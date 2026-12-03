import { readFileSync } from "node:fs";
import { FULL_REMOTE_WORDING, hybridLabel } from "./remoteWording.ts";
import type { PlaceInput } from "./types.ts";

/** Place classes, nearest first. Each is relative to the person's home. */
export const CLASSES = ["near", "rok", "cz", "eu", "run", "rno", "world", "unk"] as const;
export type PlaceClass = (typeof CLASSES)[number];
const RANK: Record<PlaceClass, number> = { near: 0, rok: 1, cz: 2, eu: 3, run: 4, rno: 5, world: 6, unk: 7 };

/** The home a posting is measured from. */
export type Home = { cc: string; lat: number; lon: number; /** How far "near" reaches; NEAR_KM when absent. */ radiusKm?: number };

/** One place a posting is in. cc is "EU" or "XX" for a region read without a country (Europe, North America). */
export type Place = { city: string | null; cc: string; lat: number | null; lon: number | null };
export type ReadPlaces = { places: Place[]; unread: string[]; /** True when the places came from the feed's structured fields, not from its text. */ fromFeed?: boolean };

export const NEAR_KM = 30;

export const EUROPE = new Set(
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE GB CH NO IS UA RS BA ME MK AL MD LI".split(" "),
);

export const COUNTRY: Record<string, string> = {
  "czech republic": "CZ", czechia: "CZ", germany: "DE", deutschland: "DE", "united states": "US", usa: "US", us: "US", "u.s.": "US",
  "united states of america": "US", "united kingdom": "GB", uk: "GB", england: "GB", scotland: "GB", france: "FR", spain: "ES",
  italy: "IT", poland: "PL", netherlands: "NL", "the netherlands": "NL", ireland: "IE", portugal: "PT", austria: "AT",
  switzerland: "CH", sweden: "SE", norway: "NO", denmark: "DK", finland: "FI", belgium: "BE", romania: "RO", hungary: "HU",
  slovakia: "SK", bulgaria: "BG", greece: "GR", croatia: "HR", serbia: "RS", ukraine: "UA", estonia: "EE", latvia: "LV",
  lithuania: "LT", slovenia: "SI", luxembourg: "LU", canada: "CA", mexico: "MX", brazil: "BR", argentina: "AR", colombia: "CO",
  chile: "CL", india: "IN", japan: "JP", china: "CN", singapore: "SG", australia: "AU", "new zealand": "NZ", israel: "IL",
  turkey: "TR", "south korea": "KR", korea: "KR", "south africa": "ZA", "united arab emirates": "AE", uae: "AE",
  philippines: "PH", indonesia: "ID", vietnam: "VN", thailand: "TH", malaysia: "MY", taiwan: "TW", "hong kong": "HK",
  egypt: "EG", nigeria: "NG", kenya: "KE", pakistan: "PK", "saudi arabia": "SA", peru: "PE", "costa rica": "CR", cyprus: "CY",
  malta: "MT", iceland: "IS", georgia: "GE", armenia: "AM", qatar: "QA",
  schweiz: "CH", suisse: "CH", svizzera: "CH", "österreich": "AT", osterreich: "AT", "españa": "ES", italia: "IT", polska: "PL", nederland: "NL",
  "belgië": "BE", belgique: "BE", sverige: "SE", norge: "NO", danmark: "DK", suomi: "FI", "česko": "CZ", "česká republika": "CZ", brasil: "BR",
};

/** Country name (as a feed writes it) to its two-letter code. */
export const countryCode = (name: string | null | undefined): string | null => COUNTRY[(name ?? "").trim().toLowerCase()] ?? null;

const STATES = new Set(
  (
    "alabama alaska arizona arkansas california colorado connecticut delaware florida hawaii idaho illinois indiana iowa kansas kentucky " +
    "louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada ohio oklahoma oregon " +
    "pennsylvania tennessee texas utah vermont virginia washington wisconsin wyoming"
  ).split(" "),
);
for (const s of ["new york", "new jersey", "new mexico", "north carolina", "south carolina", "new hampshire", "rhode island", "west virginia", "north dakota", "south dakota"]) STATES.add(s);
const ST2 = new Set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" "));

// ---- the gazetteer -------------------------------------------------------------------------------------------------

type City = { name: string; cc: string; lat: number; lon: number; pop: number };
export type Gazetteer = Map<string, City>;

// Names that are also ordinary words or much bigger places elsewhere.
/** Lower case without accents: "Zürich", "Zurich" and "zuerich"'s ASCII cousin meet in one key. */
export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Places feeds write that GeoNames names differently.
const ALIASES: Record<string, City> = {
  "washington d.c": { name: "Washington, D.C.", cc: "US", lat: 38.895, lon: -77.036, pop: 700000 },
  "washington dc": { name: "Washington, D.C.", cc: "US", lat: 38.895, lon: -77.036, pop: 700000 },
  "washington d.c.": { name: "Washington, D.C.", cc: "US", lat: 38.895, lon: -77.036, pop: 700000 },
};

const NOT_CITIES = ["remote", "hybrid", "global", "york", "of", "mobile", "reading", "union", "university", "enterprise", "home", "central"];

/** Parse the bundled file (`data/cities.tsv`: id, name, ascii name, country, lat, lon, population, other names). Larger places win a shared name. */
export function parseGazetteer(tsv: string): Gazetteer {
  const g: Gazetteer = new Map();
  for (const line of tsv.split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    const [, name = "", ascii = "", cc = "", lat = "0", lon = "0", pop = "0", alt = ""] = f;
    const city: City = { name, cc, lat: Number(lat), lon: Number(lon), pop: Number(pop) };
    for (const n of new Set([name, ascii, ...alt.split("|").filter(Boolean)].map(fold))) {
      const old = g.get(n);
      if (n && (!old || old.pop < city.pop)) g.set(n, city);
    }
  }
  for (const bad of NOT_CITIES) g.delete(bad);
  for (const [k, c] of Object.entries(ALIASES)) g.set(k, c);
  return g;
}

let bundled: Gazetteer | undefined;
/** GeoNames cities15000, cut down (CC BY 4.0, credited in the README). */
export function gazetteer(): Gazetteer {
  bundled ??= parseGazetteer(readFileSync(new URL("./data/cities.tsv", import.meta.url), "utf8"));
  return bundled;
}

/** The name a country goes by in a home place string, so `readText` reads it back ("Czechia"). */
const COUNTRY_NAMES: Record<string, string> = { CZ: "Czechia" };
export function countryName(cc: string): string | null {
  if (COUNTRY_NAMES[cc]) return COUNTRY_NAMES[cc] ?? null;
  const key = Object.keys(COUNTRY).find((k) => COUNTRY[k] === cc && /^[a-z ]{4,}$/.test(k));
  return key ? key.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : null;
}

export type PlaceHit = { city: string; cc: string; country: string | null; /** The string kept as the home place. */ place: string };

/** Cities whose name starts with what was typed, the biggest first. The home place string is one `readText` reads back. */
export function searchPlaces(q: string, g: Gazetteer = gazetteer(), limit = 8): PlaceHit[] {
  const want = fold(q.trim());
  if (want.length < 2) return [];
  const found = new Set<City>();
  for (const [name, city] of g) if (name.startsWith(want)) found.add(city);
  return [...found]
    .sort((a, b) => b.pop - a.pop || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((c) => {
      const country = countryName(c.cc);
      return { city: c.name, cc: c.cc, country, place: country ? `${c.name}, ${country}` : `${c.cc}-${c.name}` };
    });
}

export function km(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p = Math.PI / 180;
  const x = Math.sin(((lat2 - lat1) * p) / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(((lon2 - lon1) * p) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}

// ---- reading a place -----------------------------------------------------------------------------------------------

// Wording that says the job can be done from home.
export const REMOTE_WORDING = /remote|anywhere|work from home|distributed|wfh|home.?based|home.?office|worldwide|\b(us|uk) only\b/i;
// How you work, not where: nothing to read in it.
const MODE_WORDING = /^(hybrid|on-?site|in-?office|office|office based|flexible|multiple( locations?)?|various|n\/a|tbd|other)$/i;
// A region and nothing else: Europe is a place class of its own, the others are elsewhere.
const EUROPE_REGION = /^(europe|emea|eu|eea|european union|european economic area)$/i;
const OTHER_REGION = /^(north america|namer|americas|latin america|latam|apac|asia|asia pacific|middle east|africa)$/i;

function lookup(g: Gazetteer, name: string, cc?: string | null): City | undefined {
  const l = fold(name)
    .replace(/^(remote|hybrid|onsite|on-site|greater|metro)\s+/, "")
    .replace(" area", "")
    .replace(/\s+(office|hq|headquarters|only)$/, "")
    .trim();
  const c = g.get(l);
  if (!c || l in COUNTRY) return undefined;
  if (cc && c.cc !== cc) return undefined;
  return c;
}

const asPlace = (c: City): Place => ({ city: c.name, cc: c.cc, lat: c.lat, lon: c.lon });

/** Read the places in a free text: "Brno, Czechia; Prague, Czechia", "US-WA-Bellevue", "Europe". Parts it cannot read are returned as `unread`. */
export function readText(text: string, g: Gazetteer = gazetteer()): ReadPlaces {
  const places: Place[] = [];
  const unread: string[] = [];
  if (!text) return { places, unread };
  const t = text.replace(/\(.*?\)/g, " ");
  const parts = t.split(/[;|/•·\n]|\bor\b|\band\b| - | – |&/).map((x) => x.replace(/^[ .\-–]+|[ .\-–]+$/g, ""));
  for (const part of parts) {
    if (!part) continue;
    // "US-WA-Bellevue": country, state, city
    const code = part.match(/^([A-Z]{2})-(?:[A-Z0-9]{2,3}-)?([\p{L} .'’]+)$/u);
    if (code) {
      const c = lookup(g, code[2] ?? "", code[1]);
      places.push(c ? asPlace(c) : { city: null, cc: code[1] ?? "", lat: null, lon: null });
      continue;
    }
    if (EUROPE_REGION.test(part)) {
      places.push({ city: null, cc: "EU", lat: null, lon: null });
      continue;
    }
    if (OTHER_REGION.test(part)) {
      places.push({ city: null, cc: "XX", lat: null, lon: null });
      continue;
    }
    const toks = part.split(",").map((x) => x.trim().replace(/\s+(office|hq|only)$/i, "")).filter(Boolean);
    if (!toks.length) continue;
    let cc: string | null = null;
    for (const tok of toks) {
      const l = tok.toLowerCase();
      if (l === "georgia") continue; // a US state or a country: decided below
      if (COUNTRY[l]) cc = COUNTRY[l];
      else if (STATES.has(l) || ST2.has(tok)) cc = "US";
    }
    if (!cc && toks.some((t) => t.toLowerCase() === "georgia")) {
      // "Atlanta, Georgia" is the state; "Tbilisi, Georgia" is the country.
      cc = toks.some((t) => lookup(g, t, "US")) ? "US" : "GE";
    }
    let found: City | undefined;
    for (const tok of toks) {
      const c = lookup(g, tok, cc);
      if (c) {
        found = c;
        break;
      }
    }
    if (found) places.push(asPlace(found));
    else if (cc) places.push({ city: null, cc, lat: null, lon: null });
    else if (!REMOTE_WORDING.test(part) && !MODE_WORDING.test(part) && part.length > 2) unread.push(part);
  }
  return { places, unread };
}

/** The feed's structured fields first (coordinates, or a city and country); only then the text. */
export function readPlaces(input: PlaceInput, g: Gazetteer = gazetteer()): ReadPlaces {
  const places: Place[] = [];
  for (const s of input.structured ?? []) {
    const cc = s.cc?.toUpperCase() ?? "";
    if (s.lat !== undefined && s.lon !== undefined && Number.isFinite(s.lat) && Number.isFinite(s.lon) && cc) {
      places.push({ city: s.city ?? null, cc, lat: s.lat, lon: s.lon });
    } else if (s.city) {
      const c = lookup(g, s.city, cc || null);
      if (c) places.push(asPlace(c));
      else if (cc) places.push({ city: null, cc, lat: null, lon: null });
    } else if (cc) places.push({ city: null, cc, lat: null, lon: null });
  }
  if (places.length) return { places, unread: [], fromFeed: true };
  return readText(input.text, g);
}

/** Who may apply to a remote job, from its wording: a set of "WORLD", "EU", "XX" and country codes. */
export function remoteScope(text: string, places: Place[] = []): string[] {
  const t = text.toLowerCase();
  const s = new Set<string>();
  if (/worldwide|anywhere|global|international|world\b/.test(t)) s.add("WORLD");
  if (/europe|emea|\beu\b|\beea\b|\bcet\b/.test(t)) s.add("EU");
  for (const [n, c] of Object.entries(COUNTRY)) if (n.length > 3 && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t)) s.add(c);
  for (const p of places) s.add(p.cc);
  if (s.has("GE") && places.some((p) => p.cc === "US")) s.delete("GE");
  if (/\b(us|usa|u\.s\.)\b/.test(t) || /north america|americas|\bamer\b/.test(t)) s.add("US");
  if (/apac|latam|asia/.test(t)) s.add("XX");
  if (/\buk\b/.test(t)) s.add("GB");
  return [...s];
}

/** Region words a title may name next to "remote" or "only", on top of the country names. */
const TITLE_REGIONS = ["us", "usa", "u.s.", "uk", "eu", "europe", "emea", "eea", "worldwide", "anywhere", "north america", "americas", "latam", "apac"];
const TITLE_NAMES = [...new Set([...Object.keys(COUNTRY).filter((n) => n.length > 3 || n === "us" || n === "uk"), ...TITLE_REGIONS])].sort((a, b) => b.length - a.length);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TITLE_RE = (() => {
  const name = `(?<![\\p{L}\\p{N}])(${TITLE_NAMES.map(esc).join("|")})(?![\\p{L}\\p{N}])`;
  const tie = "(?:remote|only)";
  const gap = "[\\s/\\-\\u2013\\u2014(),|:]{0,4}(?:(?:in|from|within|across|based in)\\s+)?";
  return { after: new RegExp(`${tie}${gap}${name}`, "giu"), before: new RegExp(`${name}${"[\\s/\\-\\u2013\\u2014(),|:]{0,4}"}(?:-?based\\s+)?${tie}`, "giu") };
})();

/**
 * Who may apply to a remote job, read from its title, and only where the title names it plainly: a country or region
 * next to "remote" or "only" ("... - Brazil/Remote", "Remote (US only)", "Remote Europe"). A name anywhere else in the title
 * ("Berlin Wall Designer") says nothing. A set of "WORLD", "EU", "XX" and country codes, like `remoteScope`.
 */
export function titleScope(title: string): string[] {
  const out = new Set<string>();
  for (const re of [TITLE_RE.after, TITLE_RE.before]) {
    re.lastIndex = 0;
    for (let m = re.exec(title); m; m = re.exec(title)) {
      const name = m[1] ?? "";
      if (name.toLowerCase() === "us" && name !== "US") continue; // the word "us" is not the country
      for (const c of remoteScope(name)) out.add(c);
    }
  }
  return [...out];
}

// ---- the class of a posting ----------------------------------------------------------------------------------------

/** What is kept of a posting's place, enough to classify it again for another home. */
export type StoredPlace = {
  text: string;
  places: Place[];
  remote: boolean | null;
  scopeHint: string[];
  ccHint: string | null;
  /** The posting's title: a remote limit it names ("Brazil/Remote") counts like one in the place text. */
  title?: string;
};

const spaced = (n: number) => n.toLocaleString("en").replace(/,/g, " ");
const classOfCountry = (cc: string, home: Home): PlaceClass => (cc === home.cc ? "cz" : cc === "EU" || EUROPE.has(cc) ? "eu" : "world");

/** Which part of the reader decided the class: the places read, the feed's country field, the remote wording, or none (nothing was read). */
export type PlaceVia = "places" | "country" | "remote" | "none";

/** The reader step shown on the Sources screen: the feed's own fields, the gazetteer, the remote wording, or "none" (kept as written). */
export const PLACE_STEPS = ["feed", "gazetteer", "remote", "none"] as const;
export type PlaceStep = (typeof PLACE_STEPS)[number];

/** The step for a class decided by `via`. `fromFeed` is true when the places came from the feed's structured fields, not from its text. */
export const stepOf = (via: PlaceVia, fromFeed: boolean): PlaceStep => (via === "places" ? (fromFeed ? "feed" : "gazetteer") : via === "country" ? "feed" : via === "remote" ? "remote" : "none");

const NAMES: Record<string, string> = { US: "US", GB: "UK", AE: "UAE", EU: "Europe", XX: "another region" };
/** A country code as a person reads it: "US", "UK", "Brazil"; a code the list does not know stays as it is. */
export const scopeName = (cc: string): string => {
  if (NAMES[cc]) return NAMES[cc];
  const n = Object.keys(COUNTRY).find((k) => COUNTRY[k] === cc && k.length > 3);
  return n ? n.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : cc;
};

/** The label of a remote posting: "Remote · worldwide", "Remote · Brazil only" or "Remote · region not stated". Never a bare "only". */
export function remoteLabel(scope: Iterable<string>): string {
  const s = new Set(scope);
  if (s.has("WORLD")) return "Remote · worldwide";
  if (!s.size) return "Remote · region not stated";
  const names = [...new Set([...s].map(scopeName))].sort();
  return `Remote · ${names.slice(0, 3).join("/")}${names.length > 3 ? " +" + (names.length - 3) : ""} only`;
}

/** The class of a posting relative to the home, and the label shown for it. */
export function classify(sp: StoredPlace, home: Home): { cls: PlaceClass; label: string } {
  const { cls, label } = classifyVia(sp, home);
  return { cls, label };
}

/** `classify`, and which reader step decided it. */
export function classifyVia(sp: StoredPlace, home: Home): { cls: PlaceClass; label: string; via: PlaceVia } {
  let best: { cls: PlaceClass; label: string; via: PlaceVia } = { cls: "unk", label: (sp.text || "?").slice(0, 40), via: "none" };
  // Remote means fully remote: a label that says hybrid is on-site, whatever else it says (see remoteWording.ts).
  const isRemote = !hybridLabel(`${sp.text} ${sp.title ?? ""}`) && (sp.remote === true || (sp.remote === null && FULL_REMOTE_WORDING.test(sp.text)));
  if (!(sp.remote === true && isRemote)) {
    for (const p of sp.places) {
      let r: { cls: PlaceClass; label: string };
      if (p.lat === null || p.lon === null) {
        r = { cls: classOfCountry(p.cc, home), label: p.cc === "EU" ? "Europe" : p.cc === "XX" ? "Elsewhere" : p.cc };
      } else {
        const d = Math.round(km(home.lat, home.lon, p.lat, p.lon));
        r = d <= (home.radiusKm ?? NEAR_KM) ? { cls: "near", label: `${p.city ?? p.cc} · ${d} km` } : { cls: classOfCountry(p.cc, home), label: `${p.city ?? p.cc} · ${spaced(d)} km` };
      }
      if (RANK[r.cls] < RANK[best.cls]) best = { ...r, via: "places" };
    }
    if (!sp.places.length && sp.ccHint && !isRemote) best = { cls: classOfCountry(sp.ccHint, home), label: sp.ccHint, via: "country" };
  }
  if (isRemote) {
    const s = new Set([...sp.scopeHint, ...remoteScope(sp.text, sp.places), ...(sp.title ? titleScope(sp.title) : [])]);
    if (sp.ccHint) s.add(sp.ccHint);
    const open = s.has("WORLD") || s.has(home.cc) || (EUROPE.has(home.cc) && s.has("EU"));
    const cls: PlaceClass = open ? "rok" : s.size ? "rno" : "run";
    const r = { cls, label: remoteLabel(s) };
    if (RANK[r.cls] < RANK[best.cls] || best.cls === "unk") best = { ...r, via: "remote" };
  }
  return best;
}
