import { km, fold } from "./feeds/places.ts";
import { CITY_KM, addressKey, isStreetPart } from "./placing.ts";
import { cityBox, plain, sameName } from "./osm.ts";

/**
 * The outside sources of the background worker, each as a small function over an injected `fetch` (a test hands in a fake, so no
 * test touches the network). Only a company's name and a city's box leave the machine, and the company's own public pages are read.
 * Every request that leaves is first announced to a `gate`, the worker's pace (one request every 5 s overall, a daily cap).
 */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Gate = () => Promise<void>;

/** The app's name and nothing else: no person, no address. */
export const AGENT = "newmonday";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
export const WIKIDATA_URL = "https://www.wikidata.org/w/api.php";
export const ARES_URL = "https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/vyhledat";

/** A service that did not answer well: a limit (429), a busy server (5xx), a timeout or a broken answer. The worker backs off that service. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

type Called = { res: Response; text: string };

export type CallOptions = { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal | undefined; method?: string; body?: string; headers?: Record<string, string> };

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    if (n >= max) {
      await reader.cancel();
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max));
}

/** One request: a timeout, a size cap, the app's name as the agent. A limit or a busy server throws `ServiceError`; other statuses are the caller's to read. */
export async function call(f: Fetch, url: string, o: CallOptions = {}): Promise<Called> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 30_000);
  const signal = o.signal ? AbortSignal.any([timeout, o.signal]) : timeout;
  let res: Response;
  try {
    res = await f(url, { method: o.method ?? "GET", headers: { "User-Agent": AGENT, ...o.headers }, ...(o.body !== undefined ? { body: o.body } : {}), signal });
  } catch (e) {
    throw new ServiceError(e instanceof Error ? (e.name === "TimeoutError" ? "no answer in time" : e.message) : String(e));
  }
  if (res.status === 429 || res.status >= 500) {
    const after = Number(res.headers.get("retry-after"));
    await res.body?.cancel().catch(() => undefined);
    throw new ServiceError(`HTTP ${res.status}`, res.status, Number.isFinite(after) && after > 0 ? after * 1000 : null);
  }
  try {
    return { res, text: await readCapped(res, o.maxBytes ?? 4_000_000) };
  } catch (e) {
    throw new ServiceError(e instanceof Error ? e.message : String(e));
  }
}

const json = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError(`${what} gave an answer that is not JSON`);
  }
};
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, n = 200): string => (typeof v === "string" ? v.trim().slice(0, n) : "");

// ---- Overpass: every named office in a city, one request ------------------------------------------------------------------------

/** The most offices kept for one city. */
export const MAX_OFFICES_PER_CITY = 20_000;
/** How far from a city's point the box reaches; a bigger box would make an answer too large for a public server. */
export const OVERPASS_RADIUS_KM = 15;

/** `kind` is the OpenStreetMap `office` tag ("it", "company", ...), "building" for a bare `building=office`, "" when unknown. */
export type OfficeFeature = { name: string; names: string[]; lat: number; lon: number; address: string; kind?: string };

/** The query for one city: the nodes, ways and relations with a name and an `office` tag, or a name and `building=office`. */
export function overpassQuery(lat: number, lon: number, radiusKm: number = OVERPASS_RADIUS_KM): string {
  const [w, s, e, n] = cityBox(lat, lon, radiusKm);
  const bb = `${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)}`;
  return `[out:json][timeout:25];(nwr["office"]["name"](${bb});nwr["building"="office"]["name"](${bb}););out center tags;`;
}

/** The offices of an Overpass answer; a server that ran out of time or memory says so in `remark` and its answer is not a full one. */
export function parseOverpass(raw: unknown): OfficeFeature[] {
  const root = obj(raw);
  const remark = str(root["remark"], 300);
  if (/runtime error|timed out|out of memory/i.test(remark)) throw new ServiceError(`Overpass: ${remark}`);
  if (!Array.isArray(root["elements"])) throw new ServiceError("Overpass gave an answer with no elements");
  const out: OfficeFeature[] = [];
  for (const el of root["elements"] as unknown[]) {
    const e = obj(el);
    const tags = obj(e["tags"]);
    const centre = obj(e["center"]);
    const lat = Number(e["lat"] ?? centre["lat"]);
    const lon = Number(e["lon"] ?? centre["lon"]);
    const name = str(tags["name"]);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const names = new Set<string>([name]);
    for (const k of ["brand", "operator", "official_name", "alt_name", "short_name", "name:en"]) for (const part of str(tags[k], 300).split(";")) if (part.trim()) names.add(part.trim().slice(0, 120));
    const street = str(tags["addr:street"], 100);
    const number = str(tags["addr:housenumber"], 20);
    const kind = str(tags["office"], 40).toLowerCase() || (str(tags["building"], 20) === "office" ? "building" : "");
    out.push({ name, names: [...names].slice(0, 8), lat, lon, address: street ? [street, number].filter(Boolean).join(" ") : "", kind });
    if (out.length >= MAX_OFFICES_PER_CITY) break;
  }
  return out;
}

export async function fetchOverpass(f: Fetch, gate: Gate, lat: number, lon: number, o: { url?: string; signal?: AbortSignal | undefined } = {}): Promise<OfficeFeature[]> {
  await gate();
  const { res, text } = await call(f, o.url ?? OVERPASS_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `data=${encodeURIComponent(overpassQuery(lat, lon))}`, timeoutMs: 40_000, maxBytes: 30_000_000, signal: o.signal });
  if (!res.ok) throw new ServiceError(`HTTP ${res.status}`, res.status);
  return parseOverpass(json(text, "Overpass"));
}

/** The office of a company among a city's offices: a name that stands for the company (legal forms, case and accents aside; the brand, operator and official name count), within CITY_KM of the city; the nearest. */
export function matchOffice(company: string, features: OfficeFeature[], centre: { lat: number; lon: number }): OfficeFeature | undefined {
  return features
    .filter((f) => f.names.some((n) => sameName(company, n)) && km(centre.lat, centre.lon, f.lat, f.lon) <= CITY_KM)
    .sort((a, b) => km(centre.lat, centre.lon, a.lat, a.lon) - km(centre.lat, centre.lon, b.lat, b.lon))[0];
}

// ---- Wikidata: the company's own entry ------------------------------------------------------------------------------------------

export type WikiFacts = { id: string; website: string; logo: string; seats: { lat: number; lon: number }[] };

// What an entry's one-line description says of a business, and of a thing that is not one (a person, a place, a work).
const BUSINESS_WORDS = /\b(company|corporation|business|enterprise|firm|manufacturer|retailer|bank|startup|start-up|conglomerate|multinational|publisher|brewery|airline|consultancy|agency|organi[sz]ation|group|vendor|provider|developer|maker|distributor|operator|insurer|insurance|supplier|studio|holding|chain|cooperative|co-operative|brand)\b/i;
const NOT_BUSINESS_WORDS = /\b(born|footballer|singer|actor|actress|politician|surname|given name|family name|disambiguation|species|village|municipality|town|river|album|film|novel|song|painter|writer|player|mountain|asteroid)\b/i;
// instance of: kinds of business or organisation, and kinds it must never be.
const BUSINESS_KINDS = new Set(["Q4830453", "Q783794", "Q891723", "Q6881511", "Q43229", "Q167037", "Q658255", "Q161726", "Q1058914", "Q134161"]);
const NEVER_KINDS = new Set(["Q5", "Q4167410", "Q101352", "Q202444", "Q13406463", "Q486972", "Q515"]);

/** Is this entry a business, from its description and what it is an instance of? A person, a place or a page about a name never is. */
export function isBusiness(description: string, kinds: string[]): boolean {
  if (kinds.some((k) => NEVER_KINDS.has(k)) || NOT_BUSINESS_WORDS.test(description)) return false;
  return kinds.some((k) => BUSINESS_KINDS.has(k)) || BUSINESS_WORDS.test(description);
}

const claimsOf = (claims: Record<string, unknown>, prop: string): Record<string, unknown>[] =>
  arr(claims[prop])
    .map(obj)
    // A claim that ended (it has an end time) is a former headquarters or site.
    .filter((c) => c["rank"] !== "deprecated" && !("P582" in obj(c["qualifiers"])))
    .sort((a, b) => Number(b["rank"] === "preferred") - Number(a["rank"] === "preferred"));
const valueOf = (claim: Record<string, unknown>): unknown => obj(obj(claim["mainsnak"])["datavalue"])["value"];
const coords = (v: unknown): { lat: number; lon: number } | null => {
  const c = obj(v);
  const lat = Number(c["latitude"]);
  const lon = Number(c["longitude"]);
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
};

/** A website from a claim: an http(s) address on a public host. */
export function publicUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const h = u.hostname.toLowerCase();
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (!h.includes(".") || h === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.endsWith(".local") || h.endsWith(".internal")) return "";
    return u.toString().slice(0, 300);
  } catch {
    return "";
  }
}

const ENTERTAINMENT_WORDS = /\b(band|musical group|music group|duo|video game|game|genus|missile|film|novel|series|sea monster|mythical)\b/i;
export type WikiSite = { id: string; website: string; sitelinks: number };

/**
 * The sites of the companies called `name` on Wikidata, the most widely known first (22.32.1). A name can match several entries ("Kraken" is
 * an exchange, a shipping line and a monster), so every business entry whose label or matched alias is the name counts, up to `max`, and the
 * entry count of language editions (sitelinks) puts the best known first. Two requests: the search, and the claims of all hits at once.
 */
export async function fetchWikidataSites(f: Fetch, gate: Gate, name: string, max = 3, o: { url?: string; signal?: AbortSignal | undefined } = {}): Promise<WikiSite[]> {
  const base = o.url ?? WIKIDATA_URL;
  const ask = async (params: Record<string, string>): Promise<Record<string, unknown>> => {
    await gate();
    const { res, text } = await call(f, `${base}?${new URLSearchParams({ ...params, format: "json" })}`, { timeoutMs: 20_000, maxBytes: 3_000_000, signal: o.signal });
    if (!res.ok) throw new ServiceError(`HTTP ${res.status}`, res.status);
    return obj(json(text, "Wikidata"));
  };
  const found = await ask({ action: "wbsearchentities", search: name.slice(0, 120), language: "en", uselang: "en", type: "item", limit: "10" });
  const want = plain(name);
  const hits = arr(found["search"])
    .map(obj)
    .filter((s) => {
      const m = obj(s["match"]);
      return (plain(str(s["label"])) === want || (m["type"] === "alias" && plain(str(m["text"])) === want)) && /^Q\d+$/.test(str(s["id"])) && !NOT_BUSINESS_WORDS.test(str(s["description"]));
    })
    .slice(0, 6);
  if (!hits.length) return [];
  const entities = obj(obj(await ask({ action: "wbgetentities", ids: hits.map((h) => str(h["id"])).join("|"), props: "claims|sitelinks" }))["entities"]);
  const out: WikiSite[] = [];
  for (const hit of hits) {
    const id = str(hit["id"]);
    const entity = obj(entities[id]);
    const claims = obj(entity["claims"]);
    const kinds = claimsOf(claims, "P31").map((c) => str(obj(valueOf(c))["id"]));
    const description = str(hit["description"]);
    // A business by `isBusiness`, or any other entry with an official site that is no person, place, band, game or work (an exchange, a platform).
    if (ENTERTAINMENT_WORDS.test(description) || (!isBusiness(description, kinds) && (kinds.some((k) => NEVER_KINDS.has(k)) || NOT_BUSINESS_WORDS.test(description)))) continue;
    const website = claimsOf(claims, "P856").map((c) => publicUrl(str(valueOf(c), 300))).find(Boolean) ?? "";
    if (website) out.push({ id, website, sitelinks: Object.keys(obj(entity["sitelinks"])).length });
  }
  return out.sort((a, b) => b.sitelinks - a.sitelinks).slice(0, max);
}

/**
 * The company named `name` on Wikidata, or null. Two or three requests: a search by name; the best entry's claims; and, when the headquarters
 * place carries no coordinates of its own, the place's coordinates. An entry counts only when its label (or the alias the search matched) is
 * the company's name once legal forms are dropped, and it is a business by `isBusiness`.
 */
export async function fetchWikidata(f: Fetch, gate: Gate, name: string, o: { url?: string; signal?: AbortSignal | undefined } = {}): Promise<WikiFacts | null> {
  const base = o.url ?? WIKIDATA_URL;
  const ask = async (params: Record<string, string>): Promise<Record<string, unknown>> => {
    await gate();
    const { res, text } = await call(f, `${base}?${new URLSearchParams({ ...params, format: "json" })}`, { timeoutMs: 20_000, maxBytes: 3_000_000, signal: o.signal });
    if (!res.ok) throw new ServiceError(`HTTP ${res.status}`, res.status);
    return obj(json(text, "Wikidata"));
  };
  const found = await ask({ action: "wbsearchentities", search: name.slice(0, 120), language: "en", uselang: "en", type: "item", limit: "5" });
  const want = plain(name);
  const hit = arr(found["search"])
    .map(obj)
    .find((s) => {
      const m = obj(s["match"]);
      return (plain(str(s["label"])) === want || (m["type"] === "alias" && plain(str(m["text"])) === want)) && /^Q\d+$/.test(str(s["id"])) && !NOT_BUSINESS_WORDS.test(str(s["description"]));
    });
  if (!hit) return null;
  const id = str(hit["id"]);
  const entity = obj(obj(obj(await ask({ action: "wbgetentities", ids: id, props: "claims" }))["entities"])[id]);
  const claims = obj(entity["claims"]);
  const kinds = claimsOf(claims, "P31").map((c) => str(obj(valueOf(c))["id"]));
  if (!isBusiness(str(hit["description"]), kinds)) return null;
  const website = claimsOf(claims, "P856").map((c) => publicUrl(str(valueOf(c), 300))).find(Boolean) ?? "";
  const logo = claimsOf(claims, "P154").map((c) => str(valueOf(c), 200)).find(Boolean) ?? "";
  const seats: { lat: number; lon: number }[] = [];
  let looked = 0;
  for (const c of claimsOf(claims, "P159")) {
    // A qualifier is a snak: its value sits straight under datavalue.
    const own = coords(obj(obj(arr(obj(c["qualifiers"])["P625"]).map(obj)[0])["datavalue"])["value"]);
    if (own) {
      seats.push(own);
      continue;
    }
    const place = str(obj(valueOf(c))["id"]);
    if (!/^Q\d+$/.test(place) || looked >= 2) continue;
    looked++;
    const got = obj(await ask({ action: "wbgetclaims", entity: place, property: "P625" }));
    const pt = coords(valueOf(arr(obj(got["claims"])["P625"]).map(obj)[0] ?? {}));
    if (pt) seats.push(pt);
  }
  return { id, website, logo, seats };
}

// ---- the company's own site, by code --------------------------------------------------------------------------------------------

export const MAX_SITE_PAGES = 3;
export const SITE_PAGE_BYTES = 1_000_000;

export type Robots = { allow: string[]; disallow: string[] };

/** The rules of robots.txt for an agent: its own group when there is one, else the group for every agent. */
export function parseRobots(text: string, agent: string = AGENT): Robots {
  const groups: { agents: string[]; allow: string[]; disallow: string[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let collecting = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] as string).toLowerCase();
    const val = (m[2] as string).trim();
    if (key === "user-agent") {
      if (!cur || !collecting) {
        cur = { agents: [], allow: [], disallow: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      collecting = true;
    } else if (cur && (key === "allow" || key === "disallow")) {
      collecting = false;
      if (val) cur[key].push(val);
    } else collecting = false;
  }
  const mine = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  return { allow: use.flatMap((g) => g.allow), disallow: use.flatMap((g) => g.disallow) };
}

const robotsRe = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")}`);

/** May a page be read? The longest matching rule wins, and an allow wins a tie. */
export function robotsAllows(r: Robots, pathAndQuery: string): boolean {
  let best = -1;
  let allowed = true;
  for (const [rules, ok] of [[r.disallow, false] as const, [r.allow, true] as const]) {
    for (const p of rules) {
      if (!robotsRe(p).test(pathAndQuery)) continue;
      if (p.length > best || (p.length === best && ok)) {
        best = p.length;
        allowed = ok;
      }
    }
  }
  return allowed;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—" };
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** The visible text of a page, a line for each block. */
export function textOf(html: string): string {
  return decode(
    html
      .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|td|h[1-6]|address|section|article|footer|header)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n");
}

const CONTACT_WORDS = /contact|about|imprint|impressum|kontakt|o-nas|o nas|onas|company|legal-notice|who-we-are/i;

/** Links that say contact, about, imprint or impressum, on the same site, best first (the text counts more than the path); at most `max`. */
export function contactLinks(html: string, base: string, max: number): string[] {
  let host = "";
  try {
    host = new URL(base).hostname.replace(/^www\./, "");
  } catch {
    return [];
  }
  const found: { url: string; score: number }[] = [];
  for (const m of html.matchAll(/<a\s[^>]*?href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = decode((m[2] as string).replace(/<[^>]+>/g, " ")).trim().slice(0, 60);
    try {
      const u = new URL(decode(m[1] as string), base);
      if ((u.protocol !== "http:" && u.protocol !== "https:") || u.hostname.replace(/^www\./, "") !== host) continue;
      u.hash = "";
      const score = (/contact|kontakt|imprint|impressum/i.test(text) ? 3 : 0) + (CONTACT_WORDS.test(text) ? 1 : 0) + (/contact|kontakt|imprint|impressum/i.test(u.pathname) ? 2 : 0) + (CONTACT_WORDS.test(u.pathname) ? 1 : 0);
      if (score > 0 && u.toString() !== base) found.push({ url: u.toString(), score });
    } catch {
      // a link that is not an address is skipped
    }
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => b.score - a.score)
    .filter((l) => (seen.has(l.url) ? false : (seen.add(l.url), true)))
    .slice(0, max)
    .map((l) => l.url);
}

type Where = { isCity: (locality: string) => boolean };

const clean = (s: string): string => s.replace(/\s+/g, " ").replace(/^[\s,;|]+|[\s,;|]+$/g, "").slice(0, 200);

function walkLd(v: unknown, out: { street: string; locality: string }[], depth = 0): void {
  if (depth > 8) return;
  if (Array.isArray(v)) return void v.forEach((x) => walkLd(x, out, depth + 1));
  const o = obj(v);
  if (!Object.keys(o).length) return;
  const type = arr(o["@type"]).concat(o["@type"]).map((t) => String(t));
  if (type.includes("PostalAddress") || ("streetAddress" in o && "addressLocality" in o)) {
    const street = str(o["streetAddress"]);
    const locality = str(o["addressLocality"]);
    if (street && locality) out.push({ street, locality });
  }
  for (const val of Object.values(o)) if (typeof val === "object") walkLd(val, out, depth + 1);
}

/**
 * The street addresses a page names in the city: a schema.org PostalAddress (JSON-LD or microdata), else a postal address in the text, a
 * street and number followed by a postcode and the city. Only an address in the city counts (`isCity` says whether a name is the city).
 */
export function addressesInPage(html: string, w: Where): string[] {
  const found: string[] = [];
  const add = (street: string): void => void (street && found.push(clean(street)));
  const ld: { street: string; locality: string }[] = [];
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walkLd(JSON.parse((m[1] as string).trim()), ld);
    } catch {
      // a broken block is skipped
    }
  }
  for (const a of ld) if (w.isCity(a.locality)) add(a.street);
  for (const m of html.matchAll(/itemtype\s*=\s*["']https?:\/\/schema\.org\/PostalAddress["'][\s\S]{0,1500}/gi)) {
    const block = m[0];
    const street = /itemprop\s*=\s*["']streetAddress["'][^>]*>([^<]+)</i.exec(block)?.[1];
    const locality = /itemprop\s*=\s*["']addressLocality["'][^>]*>([^<]+)</i.exec(block)?.[1];
    if (street && locality && w.isCity(decode(locality).trim())) add(decode(street));
  }
  if (!found.length) {
    const text = textOf(html);
    // "Sample Road 12, 110 00 Brno" or "Sample Road 12\n11000 Brno": a street part, then a postcode, then the city.
    for (const m of text.matchAll(/(\d{3}\s?\d{2}|\d{4,5}|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})[ ,]+(\p{L}[\p{L}.'’-]*(?:[ -]\p{L}[\p{L}.'’-]*){0,2})(?:\s+\d{1,2})?/gu)) {
      const city = (m[2] as string).trim();
      if (!w.isCity(city)) continue;
      const before = text.slice(Math.max(0, (m.index ?? 0) - 100), m.index ?? 0);
      const parts = before.split(/[,\n|•·;]/).map((p) => p.trim()).filter(Boolean);
      const street = parts.reverse().find((p) => isStreetPart(p));
      if (street) add(street);
    }
  }
  const seen = new Set<string>();
  return found.filter((a) => (seen.has(addressKey(a)) ? false : (seen.add(addressKey(a)), true)));
}

export type SiteRead = { addresses: string[]; pages: number; note: string };

/**
 * Read at most MAX_SITE_PAGES pages of a company's site: the page given, then the links that say contact, about or imprint. A page is read
 * only when robots.txt allows it for this agent, it is HTML, and it is on the same site; each read has a timeout and a cap of SITE_PAGE_BYTES.
 * Returns the addresses in the city that the pages name.
 */
export async function readSite(f: Fetch, gate: Gate, website: string, w: Where, o: { signal?: AbortSignal | undefined } = {}): Promise<SiteRead> {
  const start = publicUrl(website);
  if (!start) return { addresses: [], pages: 0, note: "no usable website" };
  const origin = new URL(start).origin;
  let rules: Robots = { allow: [], disallow: [] };
  await gate();
  try {
    const { res, text } = await call(f, `${origin}/robots.txt`, { timeoutMs: 10_000, maxBytes: 200_000, signal: o.signal });
    if (res.ok) rules = parseRobots(text);
    else if (res.status >= 400 && res.status < 500) rules = { allow: [], disallow: [] };
  } catch (e) {
    if (e instanceof ServiceError && e.message === "no answer in time") return { addresses: [], pages: 0, note: "the site did not answer" };
    return { addresses: [], pages: 0, note: "robots.txt could not be read, so the site is left alone" };
  }
  const queue = [start];
  const done = new Set<string>();
  const addresses: string[] = [];
  let pages = 0;
  while (queue.length && pages < MAX_SITE_PAGES) {
    const url = queue.shift() as string;
    if (done.has(url)) continue;
    done.add(url);
    const u = new URL(url);
    if (!robotsAllows(rules, u.pathname + u.search)) continue;
    await gate();
    pages++;
    let got: Called;
    try {
      got = await call(f, url, { timeoutMs: 10_000, maxBytes: SITE_PAGE_BYTES, headers: { Accept: "text/html" }, signal: o.signal });
    } catch {
      continue;
    }
    const ct = got.res.headers.get("content-type") ?? "";
    let landed = origin;
    try {
      landed = new URL(got.res.url || url).origin;
    } catch {
      // a response with no address is taken as the page asked for
    }
    if (!got.res.ok || !/html/i.test(ct) || landed.replace("//www.", "//") !== origin.replace("//www.", "//")) continue;
    addresses.push(...addressesInPage(got.text, w));
    // The contact links robots.txt allows, best first; a page it forbids does not take a place.
    if (pages === 1) queue.push(...contactLinks(got.text, url, 8).filter((l) => robotsAllows(rules, new URL(l).pathname + new URL(l).search)).slice(0, MAX_SITE_PAGES - 1));
  }
  const seen = new Set<string>();
  return { addresses: addresses.filter((a) => (seen.has(addressKey(a)) ? false : (seen.add(addressKey(a)), true))), pages, note: "" };
}

// ---- ARES: the Czech register of companies --------------------------------------------------------------------------------------

export type Seat = { name: string; city: string; address: string };

/** The legal form of a sole trader: the seat of such a business is a person's home, so it is never used. */
const SOLE_TRADER_FORMS = new Set(["100", "101", "102", "103", "104", "105"]);

/**
 * The registered seat of the one company named `name` in the Czech register, or null: a name equal to the company's once legal forms are
 * dropped (several equal names, or none, give null), not a sole trader. Only the company's name is sent.
 */
export async function fetchAres(f: Fetch, gate: Gate, name: string, o: { url?: string; signal?: AbortSignal | undefined } = {}): Promise<Seat | null> {
  await gate();
  const { res, text } = await call(f, o.url ?? ARES_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ obchodniJmeno: name.slice(0, 120), start: 0, pocet: 10 }), timeoutMs: 20_000, maxBytes: 3_000_000, signal: o.signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new ServiceError(`HTTP ${res.status}`, res.status);
  const subjects = arr(obj(json(text, "ARES"))["ekonomickeSubjekty"]).map(obj);
  const want = plain(name);
  const same = subjects.filter((s) => plain(str(s["obchodniJmeno"])) === want && !SOLE_TRADER_FORMS.has(str(s["pravniForma"], 10)));
  const seats = new Set(same.map((s) => str(obj(s["sidlo"])["textovaAdresa"], 200)));
  if (same.length === 0 || seats.size !== 1) return null;
  const sidlo = obj((same[0] as Record<string, unknown>)["sidlo"]);
  const address = str(sidlo["textovaAdresa"], 200);
  return address ? { name: str((same[0] as Record<string, unknown>)["obchodniJmeno"]), city: str(sidlo["nazevObce"], 80), address } : null;
}

/** Folded, for comparing a seat's city with a posting's. */
export const foldCity = (s: string): string => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
