import type { Database } from "bun:sqlite";
// profile.ts first: mcp.ts reads PERSON when it is loaded.
import { PERSON } from "./profile.ts";
import { SCOPE_CLASSES, resolveHome } from "./feeds/home.ts";
import { countryName, km, NEAR_KM } from "./feeds/places.ts";
import { KIND_MIN } from "./feeds/prescore.ts";
import { COMPANY_FEEDS } from "./feeds/types.ts";
import { feedName } from "./mcp.ts";
import { plain } from "./osm.ts";
import { CITY_KM, companyKey as rawKey } from "./placing.ts";
import { leftWords, paceFrom } from "./progress.ts";
import { NO_SIGNS, rankOf, type Signs } from "./rank.ts";
import { canHire } from "./remoteFacts.ts";
import { EUROPE } from "./feeds/places.ts";

/** A company's key: its name with legal forms, case and accents dropped, so "Fennel Works s.r.o." and "Fennel Works" are one (the resolver keys its answers the same way). */
export const companyKey = (name: string): string => plain(name) || rawKey(name);
import type { Resolution } from "./resolver.ts";
import { systemName } from "./resolver.ts";

/**
 * Candidate employers (22.29.2): companies the app has reasons to look at, kept in the `candidates` table with the reason, a value and a state.
 *   waiting -> resolving -> found | not_found | unreadable(system); then suggested (shown to the owner), followed (by the owner or by newMonday),
 *   hidden (the owner said no, or unfollowed it: never added again).
 * Sources: (1) the named offices OpenStreetMap lists for the cities the places job downloaded, near home, in the home country or looked at on the map,
 * with company-like tags only; (2) the companies of stored postings from job sites and plain feeds that are not followed.
 * Wikidata ("seated in <country>") is not a source: the only thing stored of it is a company's coordinates, and asking for more costs requests.
 */

export type CandidateState = "waiting" | "resolving" | "found" | "not_found" | "unreadable" | "followed" | "suggested" | "hidden";

/** The most office candidates one city adds. */
export const MAX_PER_CITY = 300;
const DAY_MS = 86_400_000;
/** A "not found" or an unreadable system is asked again after this long (the resolver keeps its own answers as long). */
export const RETRY_DAYS = 30;
/**
 * The version of the way the resolver looks for a board. A "not found" is kept with the version that said it; when this number goes up (the resolver learned
 * a better way, e.g. to read the company's careers page), every older "not found" is asked once more, and the resolver's own kept answer for it is dropped.
 */
export const VERDICT_V = 1;
/** A resolution that did not get an answer from the network is tried again after this long. */
export const INCOMPLETE_MS = 3_600_000;
export const VIEW_DAYS = 7;

export type Reason = { src: string; text: string };

// ---- offices: what is noise ------------------------------------------------------------------------------------------------

/** `office=` values of an employer that hires for the owner's kind of work, best first. */
const KIND_RANK: Record<string, number> = { it: 0, software: 0, telecommunication: 0, research: 1, engineer: 1, company: 2, consulting: 2, financial: 3, insurance: 3, logistics: 3, building: 5 };
/** A legal form at the end or in the middle of a name: what a hiring company usually carries (and what a bare `building=office` needs to count). */
const LEGAL = /(?:^|[\s,(])(s\.?\s?r\.?\s?o\.?|a\.?\s?s\.?|spol\.|gmbh|ag|se|ltd\.?|limited|inc\.?|corp\.?|llc|plc|oy|ab|as|bv|b\.v\.|nv|sa|sas|s\.a\.|s\.p\.a\.|spa|sp\.\s?z\.?\s?o\.?\s?o\.?|kft|zrt|sarl|co\.)(?=$|[\s,.)])/i;
/** Words of a name that are not an employer: law, health, state, church, schools, associations. */
const NOT_EMPLOYER = new RegExp(
  [
    "advok[aá]t", "advokatn", "law (?:firm|office|offices)", "lawyer", "attorney", "solicitor", "rechtsanw", "notar", "not[aá][rř]sk", "legal",
    "(?<![\\p{L}\\p{N}])dental", "(?<![\\p{L}\\p{N}])dentist", "zubn[ií]", "stomatolog", "clinic", "klinik", "kliniek", "medical", "l[eé]ka[rř]", "doctor", "pharmac", "l[eé]k[aá]rn", "hospital", "nemocnic", "veterin", "psycholog", "physio", "fyzio", "kosmet", "beauty", "salon", "(?<![\\p{L}\\p{N}])hair",
    "embassy", "velvyslanectv", "konzul", "consulate", "ministerstv", "ministry", "(?<![\\p{L}\\p{N}])[uú][rř]ad", "magistr[aá]t", "municipal", "obecn[ií]", "city hall", "town hall", "radnic", "police", "policie", "(?<![\\p{L}\\p{N}])court(?![\\p{L}\\p{N}])", "(?<![\\p{L}\\p{N}])soud(?![\\p{L}\\p{N}])", "prosecutor", "state office", "government", "(?<![\\p{L}\\p{N}])vl[aá]da(?![\\p{L}\\p{N}])", "finan[cč]n[ií] spr[aá]va", "customs",
    "church", "kostel", "farnost", "parish", "diecez", "mosque", "synagog",
    "school", "[sš]kol[aay]", "gymn[aá]z", "kindergarten", "mate[rř]sk", "univerz", "university", "fakulta", "faculty", "academy", "akademie",
    "association", "asociace", "spolek", "sdru[zž]en", "nad[aá]ce", "foundation", "nadace", "charity", "komora", "chamber of", "(?<![\\p{L}\\p{N}])union(?![\\p{L}\\p{N}])", "(?<![\\p{L}\\p{N}])odbor",
    "accountant", "[uú][cč]etn", "tax advis", "da[nň]ov", "real estate", "realit", "makl[eé][rř]", "notary", "bailiff", "exekut", "insolven",
    "co-?working", "virtual office", "sídlo", "business center", "business centre", "k[aá]vov", "restaurant", "hotel", "caf[eé](?![\\p{L}\\p{N}])",
  ].join("|"),
  "iu",
);

export type OfficeRow = { name: string; kind: string; lat: number; lon: number };

/** Is this named office plausibly an employer of the owner's kind? A kind we do not know ("" in cities downloaded before kinds were kept, or a bare building) needs a legal form in the name. */
export function plausibleOffice(o: { name: string; kind: string }): boolean {
  const name = o.name.trim();
  if (name.length < 3 || name.length > 80 || !/\p{L}/u.test(name)) return false;
  if (NOT_EMPLOYER.test(name)) return false;
  const kind = o.kind.toLowerCase();
  if (kind in KIND_RANK && kind !== "building") return true;
  if (kind === "" || kind === "building") return LEGAL.test(name);
  return false;
}

/** Which offices of a city come first: the kind of work, a legal form, then the name. */
const officeKind = (o: { kind: string }): number => KIND_RANK[o.kind.toLowerCase()] ?? (o.kind === "" ? 4 : 9);
const officeOrder = (o: { name: string; kind: string }): number => officeKind(o) * 2 + (LEGAL.test(o.name) ? 0 : 1);

const titleCase = (s: string): string => s.replace(/(^|[\s-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());

// ---- value ---------------------------------------------------------------------------------------------------------------

/** The signs a company's candidacy rests on: see rank.ts. */
type Found = { name: string; signs: Signs; reasons: Reason[]; /** The sources that named it, by id. */ srcs: Set<string> };

/** Every candidate the data holds now, by company key, not yet valued with the fit and the number of sources. */
export function gather(db: Database, now: Date): Map<string, Found> {
  const person = resolveHome(db);
  const radius = person.radiusKm ?? NEAR_KM;
  const out = new Map<string, Found>();
  const add = (name: string, sign: Partial<Signs>, reason: Reason): void => {
    const key = companyKey(name);
    if (!key) return;
    let have = out.get(key);
    if (!have) {
      have = { name: name.trim(), signs: { ...NO_SIGNS }, reasons: [], srcs: new Set() };
      out.set(key, have);
    }
    const g = have.signs;
    g.near ||= sign.near === true;
    g.home ||= sign.home === true;
    g.remoteHome ||= sign.remoteHome === true;
    g.viewed ||= sign.viewed === true;
    if (sign.postings) g.postings += sign.postings;
    if (sign.officeKind !== undefined && sign.officeKind !== null) g.officeKind = g.officeKind === null ? sign.officeKind : Math.min(g.officeKind, sign.officeKind);
    have.srcs.add(reason.src);
    if (!have.reasons.some((r) => r.text === reason.text) && have.reasons.length < 6) have.reasons.push(reason);
  };

  // (1) offices in the cities already downloaded
  const viewed = (db.query("SELECT spot FROM map_views WHERE seen_at >= ?").all(new Date(+now - VIEW_DAYS * DAY_MS).toISOString()) as { spot: string }[]).map((r) => r.spot.split("|").map(Number) as [number, number]);
  const cities = db.query("SELECT city_key AS cityKey, cc FROM overpass_cities").all() as { cityKey: string; cc: string }[];
  for (const c of cities) {
    const rows = db.query("SELECT name, kind, lat, lon FROM overpass_offices WHERE city_key = ? AND cc = ?").all(c.cityKey, c.cc) as OfficeRow[];
    const kept: { o: OfficeRow; sign: Partial<Signs> }[] = [];
    for (const o of rows) {
      if (!plausibleOffice(o)) continue;
      const near = km(person.lat, person.lon, o.lat, o.lon) <= radius;
      const home = c.cc === person.cc;
      const seen = viewed.some(([la, lo]) => km(la, lo, o.lat, o.lon) <= CITY_KM);
      if (near || home || seen) kept.push({ o, sign: { near, home: home || near, viewed: seen, officeKind: officeKind(o) } });
    }
    kept.sort((a, b) => officeOrder(a.o) - officeOrder(b.o) || a.o.name.localeCompare(b.o.name));
    for (const { o, sign } of kept.slice(0, MAX_PER_CITY)) add(o.name, sign, { src: "osm", text: `office in ${titleCase(c.cityKey)}` });
  }

  // (2) companies of stored postings from job sites and plain feeds that are not followed. A fully remote posting that states no region counts when its
  // facts say the company hires the home country (the same reading the Remote page uses).
  const classes = new Set<string>(SCOPE_CLASSES[person.scope]);
  const posts = db
    .query(
      `SELECT p.company, p.feed, p.place_label AS label, p.scope_class AS cls, f.area_kind AS areaKind, f.area_codes AS areaCodes
       FROM postings p LEFT JOIN remote_facts f ON f.posting = p.id
       WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ?) AND p.company <> '' AND p.feed NOT IN (${COMPANY_FEEDS.map((x) => `'${x}'`).join(",")}) ORDER BY p.id DESC`,
    )
    .all(PERSON) as { company: string; feed: string; label: string | null; cls: string; areaKind: string | null; areaCodes: string | null }[];
  for (const p of posts) {
    const open = p.cls === "rok" || (p.cls === "run" && p.areaKind !== null && canHire({ kind: p.areaKind as "worldwide", codes: codesOf(p.areaCodes), source: "", text: "" }, person.cc, EUROPE) === "yes");
    if (!classes.has(p.cls) && !open) continue;
    const sign: Partial<Signs> = { postings: 1, near: p.cls === "near", home: p.cls === "near" || p.cls === "cz", remoteHome: open };
    // The label carries the distance after a dot ("Brno, Czechia · 186 km"): the place alone is the reason.
    const place = (p.label ?? "").split("·")[0]!.trim();
    add(p.company, sign, { src: p.feed, text: open ? `a remote posting on ${feedName(p.feed)} open to ${countryName(person.cc) ?? "your country"}` : `a posting on ${feedName(p.feed)}${place ? ` in ${place}` : ""}` });
  }
  return out;
}

const codesOf = (s: string | null): string[] => {
  try {
    const v = JSON.parse(s ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const keysFollowed = (db: Database): Set<string> => new Set((db.query("SELECT name FROM companies").all() as { name: string }[]).map((c) => companyKey(c.name)));

/** The best title score of the open postings of each company, by company key. */
function bestFit(db: Database): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of db.query("SELECT company, MAX(prescore) AS best FROM postings WHERE closed_at IS NULL AND company <> '' AND prescore IS NOT NULL GROUP BY company").all() as { company: string; best: number }[]) {
    const k = companyKey(r.company);
    if (k) out.set(k, Math.max(out.get(k) ?? 0, r.best));
  }
  return out;
}

/** Make the candidates up to date: new ones wait, old ones keep their state and get their reasons and value again. Followed companies are not candidates. Returns how many are new. */
export function buildCandidates(db: Database, now: Date): number {
  reconcile(db, now);
  const followed = keysFollowed(db);
  const fit = bestFit(db);
  let added = 0;
  const at = now.toISOString();
  db.transaction(() => {
    for (const [key, c] of gather(db, now)) {
      if (followed.has(key)) continue;
      const sources = c.srcs.size;
      const value = rankOf({ ...c.signs, sources, fit: (fit.get(key) ?? 0) >= KIND_MIN });
      const have = db.query("SELECT state FROM candidates WHERE company_key = ?").get(key) as { state: string } | null;
      if (!have) {
        db.query("INSERT INTO candidates (company_key, name, reasons, sources, value, state, created_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?)").run(key, c.name.slice(0, 80), JSON.stringify(c.reasons), sources, value, at);
        added++;
      } else db.query("UPDATE candidates SET reasons = ?, sources = ?, value = ? WHERE company_key = ?").run(JSON.stringify(c.reasons), sources, value, key);
    }
    // Old not-found answers are asked again after RETRY_DAYS, and once more when the resolver's way changed (VERDICT_V).
    db.query("UPDATE candidates SET state = 'waiting' WHERE state IN ('not_found', 'unreadable') AND tried_at < ?").run(new Date(+now - RETRY_DAYS * DAY_MS).toISOString());
    askAgainOldVerdicts(db);
    db.query("UPDATE candidates SET state = 'waiting' WHERE state = 'resolving'").run();
  })();
  return added;
}

/** A "not found" from an older way of looking is not final: it waits again, and the resolver's kept answer for it is dropped so it really looks again. Returns how many. */
export function askAgainOldVerdicts(db: Database): number {
  const old = db.query("SELECT company_key AS key FROM candidates WHERE state = 'not_found' AND verdict_v < ?").all(VERDICT_V) as { key: string }[];
  for (const o of old) db.query("DELETE FROM company_resolutions WHERE company_key = ? AND found = 0").run(o.key);
  db.query("UPDATE candidates SET state = 'waiting', verdict_v = ? WHERE state = 'not_found' AND verdict_v < ?").run(VERDICT_V, VERDICT_V);
  return old.length;
}

/**
 * Bring the states in line with what the owner did on the Companies list: a company the owner follows is `followed` (not by newMonday), a company newMonday
 * followed and the owner then removed is `hidden`, so it is never added again.
 */
export function reconcile(db: Database, now: Date): void {
  const at = now.toISOString();
  const rows = db.query("SELECT company_key AS key, state, auto, feed, slug FROM candidates WHERE state IN ('waiting','resolving','found','not_found','unreadable','suggested','followed','hidden')").all() as { key: string; state: string; auto: number; feed: string; slug: string }[];
  const have = new Set((db.query("SELECT feed || '/' || slug AS id FROM companies").all() as { id: string }[]).map((r) => r.id));
  const names = keysFollowed(db);
  for (const r of rows) {
    const onList = r.feed !== "" && have.has(`${r.feed}/${r.slug}`);
    if (r.state === "followed" && !onList && !names.has(r.key)) db.query("UPDATE candidates SET state = 'hidden', note = ?, decided_at = ? WHERE company_key = ?").run(r.auto ? "followed by newMonday, then unfollowed by you" : "unfollowed by you", at, r.key);
    else if (r.state !== "followed" && (onList || names.has(r.key))) db.query("UPDATE candidates SET state = 'followed', auto = 0, decided_at = ? WHERE company_key = ?").run(at, r.key);
  }
}

/** The owner stopped following a company: it is never suggested or followed by newMonday again. */
export function noteUnfollowed(db: Database, c: { name: string }, now: Date): void {
  const key = companyKey(c.name);
  if (!key) return;
  const at = now.toISOString();
  db.query(
    `INSERT INTO candidates (company_key, name, state, note, decided_at, created_at) VALUES (?, ?, 'hidden', 'unfollowed by you', ?, ?)
     ON CONFLICT (company_key) DO UPDATE SET state = 'hidden', note = 'unfollowed by you', decided_at = excluded.decided_at`,
  ).run(key, c.name.slice(0, 80), at, at);
}

/** The owner says no to a suggestion (or to any candidate). */
export function hide(db: Database, key: string, now: Date): boolean {
  return db.query("UPDATE candidates SET state = 'hidden', note = 'hidden by you', decided_at = ? WHERE company_key = ? AND state <> 'followed'").run(now.toISOString(), key).changes > 0;
}

// ---- resolving -----------------------------------------------------------------------------------------------------------

export type Candidate = { key: string; name: string; value: number; reasons: Reason[] };

/** The best waiting candidate that is not on a rest after an answer that did not come. */
export function nextCandidate(db: Database, now: Date): Candidate | null {
  const r = db.query("SELECT company_key AS key, name, value, reasons FROM candidates WHERE state = 'waiting' AND (tried_at IS NULL OR tried_at < ?) ORDER BY value DESC, created_at, name, company_key LIMIT 1").get(new Date(+now - INCOMPLETE_MS).toISOString()) as { key: string; name: string; value: number; reasons: string } | null;
  return r ? { key: r.key, name: r.name, value: r.value, reasons: parseReasons(r.reasons) } : null;
}

export const waitingCount = (db: Database, now: Date): number => (db.query("SELECT COUNT(*) AS n FROM candidates WHERE state = 'waiting' AND (tried_at IS NULL OR tried_at < ?)").get(new Date(+now - INCOMPLETE_MS).toISOString()) as { n: number }).n;

export function markResolving(db: Database, key: string): void {
  db.query("UPDATE candidates SET state = 'resolving' WHERE company_key = ? AND state = 'waiting'").run(key);
}

const parseReasons = (s: string): Reason[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? (v as Reason[]) : [];
  } catch {
    return [];
  }
};

/** "Ashby · 90 open · 36 in Czechia · 4 your kind". */
export function summaryOf(r: { feed: string; open: number; inCountry: number; fit?: number | undefined; truncated?: boolean | undefined }, cc: string): string {
  const where = countryName(cc) ?? "your country";
  return `${systemName(r.feed)} · ${r.truncated ? "at least " : ""}${r.open} open · ${r.inCountry} in ${where}${r.fit ? ` · ${r.fit} your kind` : ""}`;
}

/** The auto-follow rule: the board has at least one open job in the home country, and at least one of those has a title that fits the owner's roles (pre-score 60 or more). */
export const fitsOwner = (r: { inCountry: number; fit?: number | undefined }): boolean => r.inCountry > 0 && (r.fit ?? 0) > 0;

export type Outcome = { state: "suggested" | "not_found" | "unreadable" | "waiting"; follow: boolean };

/** Keep what the resolver said. A candidate the owner decided about meanwhile (hidden, followed) keeps its state. Returns what is to happen next. */
export function applyResolution(db: Database, key: string, r: Resolution, now: Date): Outcome {
  const cc = resolveHome(db).cc;
  const at = now.toISOString();
  const live = "state IN ('waiting','resolving')";
  if (!("notFound" in r)) {
    const summary = summaryOf(r, cc);
    const changed = db.query(`UPDATE candidates SET state = 'suggested', feed = ?, slug = ?, system = ?, open = ?, in_country = ?, fit = ?, summary = ?, tried_at = ? WHERE company_key = ? AND ${live}`).run(r.feed, r.slug, r.feed, r.open, r.inCountry, r.fit ?? 0, summary, at, key).changes;
    return { state: "suggested", follow: changed > 0 && fitsOwner(r) };
  }
  if (r.incomplete) {
    db.query(`UPDATE candidates SET state = 'waiting', tried_at = ?, summary = 'a service did not answer; asked again later' WHERE company_key = ? AND ${live}`).run(at, key);
    return { state: "waiting", follow: false };
  }
  if (r.system) {
    db.query(`UPDATE candidates SET state = 'unreadable', system = ?, summary = ?, tried_at = ? WHERE company_key = ? AND ${live}`).run(r.system, `hires on ${systemName(r.system)}, which newMonday does not read yet`, at, key);
    return { state: "unreadable", follow: false };
  }
  db.query(`UPDATE candidates SET state = 'not_found', summary = 'no job board found', verdict_v = ?, tried_at = ? WHERE company_key = ? AND ${live}`).run(VERDICT_V, at, key);
  return { state: "not_found", follow: false };
}

/** The board is followed. By newMonday (`auto`) it keeps the reason in words: "followed by newMonday on 2026-11-30: office in Prague, 36 jobs in Czechia, 4 your kind". */
export function markFollowed(db: Database, key: string, o: { auto: boolean; now: Date }): void {
  const c = db.query("SELECT reasons, in_country AS inCountry, fit FROM candidates WHERE company_key = ?").get(key) as { reasons: string; inCountry: number; fit: number } | null;
  if (!c) return;
  const cc = resolveHome(db).cc;
  const why = parseReasons(c.reasons)[0]?.text ?? "a company near you";
  const note = o.auto ? `followed by newMonday on ${o.now.toISOString().slice(0, 10)}: ${why}, ${c.inCountry} ${c.inCountry === 1 ? "job" : "jobs"} in ${countryName(cc) ?? "your country"}${c.fit ? `, ${c.fit} your kind` : ""}` : "";
  db.query("UPDATE candidates SET state = 'followed', auto = ?, note = ?, decided_at = ? WHERE company_key = ?").run(o.auto ? 1 : 0, note, o.now.toISOString(), key);
}

// ---- the daily count and cap -----------------------------------------------------------------------------------------------

export const DEFAULT_EMPLOYERS_CAP = 300;
export const MAX_EMPLOYERS_CAP = 5000;

export const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const employersCap = (db: Database): number => (db.query("SELECT employers_bg_cap AS n FROM people WHERE id = ?").get(PERSON) as { n: number } | null)?.n ?? DEFAULT_EMPLOYERS_CAP;

export function setEmployersCap(db: Database, n: unknown, ensure: () => void): boolean {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_EMPLOYERS_CAP) return false;
  ensure();
  db.query("UPDATE people SET employers_bg_cap = ? WHERE id = ?").run(n, PERSON);
  return true;
}

export const todayCount = (db: Database, now: Date): { resolved: number; followed: number } => (db.query("SELECT resolved, followed FROM employers_bg_days WHERE day = ?").get(dayOf(now)) as { resolved: number; followed: number } | null) ?? { resolved: 0, followed: 0 };

export function bump(db: Database, now: Date, col: "resolved" | "followed"): void {
  db.query(`INSERT INTO employers_bg_days (day, ${col}) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET ${col} = ${col} + 1`).run(dayOf(now));
}

// ---- what the page shows ---------------------------------------------------------------------------------------------------

export type Suggested = { key: string; name: string; why: string; found: string; feed: string; slug: string; value: number };
export type Unread = { system: string; label: string; n: number };

export type EmployersView = {
  suggested: Suggested[];
  /** Companies on a system newMonday does not read yet, by system, most first. */
  unread: Unread[];
  counts: { waiting: number; suggested: number; followedByUs: number; hidden: number; notFound: number };
  /** The honest numbers of the search: what waits, what was tried today, what was found and followed so far, and about how long the rest takes. */
  progress: { waiting: number; triedToday: number; cap: number; found: number; followed: number; perDay: number | null; left: string };
};

const whyOf = (reasons: Reason[]): string => {
  const texts = reasons.map((r) => r.text);
  return texts.slice(0, 2).join("; ") + (texts.length > 2 ? ` and ${texts.length - 2} more` : "");
};

export function employersView(db: Database, now: Date): EmployersView {
  reconcile(db, now);
  const suggested = (db.query("SELECT company_key AS key, name, reasons, summary, feed, slug, value FROM candidates WHERE state = 'suggested' ORDER BY value DESC, name").all() as { key: string; name: string; reasons: string; summary: string; feed: string; slug: string; value: number }[]).map(
    (r): Suggested => ({ key: r.key, name: r.name, why: whyOf(parseReasons(r.reasons)), found: r.summary, feed: r.feed, slug: r.slug, value: r.value }),
  );
  const unread = (db.query("SELECT system, COUNT(*) AS n FROM candidates WHERE state = 'unreadable' GROUP BY system ORDER BY n DESC, system").all() as { system: string; n: number }[]).map((r): Unread => ({ system: r.system, label: systemName(r.system), n: r.n }));
  const n = (state: string, extra = ""): number => (db.query(`SELECT COUNT(*) AS n FROM candidates WHERE state = ? ${extra}`).get(state) as { n: number }).n;
  const waiting = waitingCount(db, now);
  const followedByUs = n("followed", "AND auto = 1");
  const today = todayCount(db, now);
  const finished = (db.query("SELECT resolved FROM employers_bg_days WHERE day < ? AND resolved > 0 ORDER BY day DESC LIMIT 7").all(dayOf(now)) as { resolved: number }[]).map((r) => r.resolved);
  const perDay = paceFrom(finished, today.resolved);
  const found = (db.query("SELECT COUNT(*) AS n FROM candidates WHERE state IN ('suggested', 'followed') AND feed <> ''").get() as { n: number }).n;
  return {
    suggested,
    unread,
    counts: { waiting, suggested: suggested.length, followedByUs, hidden: n("hidden"), notFound: n("not_found") },
    progress: { waiting, triedToday: today.resolved, cap: employersCap(db), found, followed: followedByUs, perDay, left: leftWords(waiting, perDay) },
  };
}

/** What a followed company says of how it came: set on companies newMonday followed by itself. */
export function addedBy(db: Database): Map<string, { note: string; at: string }> {
  return new Map((db.query("SELECT feed, slug, note, decided_at AS at FROM candidates WHERE state = 'followed' AND auto = 1 AND feed <> ''").all() as { feed: string; slug: string; note: string; at: string }[]).map((r) => [`${r.feed}/${r.slug}`, { note: r.note, at: r.at }]));
}
