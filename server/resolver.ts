import type { Database } from "bun:sqlite";
import { ADAPTERS } from "./feeds/adapters.ts";
import { resolveHome } from "./feeds/home.ts";
import { classifyVia } from "./feeds/places.ts";
import { KIND_MIN, prescore } from "./feeds/prescore.ts";
import { lastRunId, stored, upsertPosting } from "./feeds/store.ts";
import { COMPANY_FEEDS, HttpError, type Adapter, type FeedId, type Http } from "./feeds/types.ts";
import { plain, sameName } from "./osm.ts";
import { companyKey } from "./placing.ts";
import { call, fetchWikidataSites, parseRobots, publicUrl, robotsAllows, ServiceError, type Fetch } from "./placeSources.ts";
import type { Clock } from "./placeBackground.ts";

/**
 * Company name (and an optional website or careers link) in; the hiring system and board id out, or "not found".
 *
 * The ladder: (a) a link that is a hiring-system address; (b) name variants tried on each system the app reads, through the public anonymous
 * JSON each adapter already uses; (c) the company's careers page, fetched once and searched for an embedded or linked system. A board found
 * by name counts only when it is the company's own: the board names it (Greenhouse, SmartRecruiters, Workable) and the name matches, or the
 * board names nobody (Ashby, Lever, Personio) and its job texts mention the company, or its id is the company's own domain. A board reached
 * from the company's own link or page counts as it is. A slug that merely answers never counts.
 */

export type CompanyFeed = Extract<FeedId, "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "workable" | "personio">;

export type Found = {
  feed: CompanyFeed;
  slug: string;
  /** The board's own name for the company ("" when the system gives none). */
  boardName: string;
  open: number;
  /** Open jobs placed in the owner's home country (or near home). */
  inCountry: number;
  /** Of those, the jobs whose title fits the owner's roles (pre-score 60 or more). */
  fit?: number;
  /** The board was longer than one read takes, so `open` is a lower bound. */
  truncated?: boolean;
  /** How it was reached, in words: "its link", "the name on Ashby", "its careers page". */
  how: string;
  /** Every board found, this one included (a company with several brands has several). Absent on answers kept before 22.32.1. */
  boards?: Board[];
  /** What was done, in plain words: "read 3 pages, found 4 boards". */
  did?: string;
};
/** One board of a company. The fields of `Found` above are those of the best board; `boards` lists them all. */
export type Board = Omit<Found, "boards" | "did">;

export type NotFound = {
  notFound: true;
  /** What was tried, in words, in order. */
  tried: string[];
  /** The hiring system the company uses when the app cannot read it yet ("workday"), and the address that showed it. */
  system?: string;
  url?: string;
  /** Something did not answer (not a clean "no"), so the result is not kept and can be asked again. */
  incomplete?: boolean;
  /** What was done, in plain words: "read 2 pages, found no board". */
  did?: string;
};

export type Resolution = Found | NotFound;
export type Ask = { name: string; link?: string | undefined };

/** A hiring system the app cannot read yet: seen, counted, not read. */
export const UNREADABLE = ["workday", "eightfold", "successfactors", "oracle", "taleo", "icims", "teamtailor", "recruitee", "bamboohr"] as const;
export type Unreadable = (typeof UNREADABLE)[number];

export const KEEP_DAYS = 30;
export const GAP_MS = 2000;
const DAY_MS = 86_400_000;
const MAX_VARIANTS = 8;
const PAGE_BYTES = 1_000_000;
/** Pages read for one ask, the careers page and the one link deeper together. */
export const MAX_PAGES = 5;
/** Boards kept from one ask. */
export const MAX_BOARDS = 8;
/** Sites tried for one name when Wikidata knows several companies of that name, and pages for each after the first. */
export const MAX_SITES = 3;
export const MAX_GUESS_PAGES = 3;
/** Pages for one ask, all its sites together. */
const MAX_TOTAL_PAGES = 9;
/** Links followed one step deeper from a careers page that names no board. */
export const MAX_HOPS = 3;

// ---- addresses -----------------------------------------------------------------------------------------------------------------

export type Spotted = { kind: "readable"; feed: CompanyFeed; slug: string } | { kind: "unreadable"; system: Unreadable; url: string };

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const seg = (u: URL, i: number): string => {
  try {
    return decodeURIComponent(u.pathname.split("/").filter(Boolean)[i] ?? "");
  } catch {
    return "";
  }
};

const UNREADABLE_HOSTS: [RegExp, Unreadable][] = [
  [/(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$/, "workday"],
  [/(^|\.)eightfold\.ai$/, "eightfold"],
  [/(^|\.)successfactors\.(com|eu)$|(^|\.)sapsf\.(com|eu)$/, "successfactors"],
  [/(^|\.)taleo\.net$/, "taleo"],
  [/(^|\.)oraclecloud\.com$/, "oracle"],
  [/(^|\.)icims\.com$/, "icims"],
  [/(^|\.)teamtailor\.com$/, "teamtailor"],
  [/(^|\.)recruitee\.com$/, "recruitee"],
  [/(^|\.)bamboohr\.com$/, "bamboohr"],
];

/** What a web address says about hiring: a board the app reads (with its id), a system it cannot read, or nothing. */
export function spot(raw: string): Spotted | null {
  let u: URL;
  try {
    u = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
  } catch {
    return null;
  }
  const h = u.hostname.toLowerCase();
  const ok = (feed: CompanyFeed, slug: string): Spotted | null => (SLUG.test(slug) ? { kind: "readable", feed, slug: feed === "smartrecruiters" ? slug : slug.toLowerCase() } : null);
  if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(h) || h === "boards-api.greenhouse.io") {
    const first = seg(u, 0);
    // The embedded form carries the board in `for=`; the API names it after /v1/boards/.
    if (first === "embed") return ok("greenhouse", u.searchParams.get("for") ?? "");
    if (first === "v1" && seg(u, 1) === "boards") return ok("greenhouse", seg(u, 2));
    return ok("greenhouse", first);
  }
  if (h === "jobs.ashbyhq.com") return ok("ashby", seg(u, 0));
  if (h === "api.ashbyhq.com" && seg(u, 0) === "posting-api") return ok("ashby", seg(u, 2));
  if (/^jobs(\.eu)?\.lever\.co$/.test(h)) return ok("lever", seg(u, 0));
  if (h === "jobs.smartrecruiters.com" || h === "careers.smartrecruiters.com" || h === "widget.smartrecruiters.com") return ok("smartrecruiters", seg(u, 0));
  if (h === "apply.workable.com") return seg(u, 0) === "api" ? null : ok("workable", seg(u, 0));
  const pers = /^([a-z0-9-]+)\.jobs\.personio\.(com|de)$/.exec(h);
  if (pers) return ok("personio", pers[1] as string);
  for (const [re, system] of UNREADABLE_HOSTS) if (re.test(h)) return { kind: "unreadable", system, url: `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 300) };
  return null;
}

const URL_IN_TEXT = /(?:https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>\\)\]}]*)?/gi;

/** Every hiring system a page's source names (script, iframe or link), readable ones first, each once. */
export function spotInPage(html: string): Spotted[] {
  const text = html.replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const out: Spotted[] = [];
  const seen = new Set<string>();
  let n = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    if (++n > 2000) break;
    const s = spot(m[0]);
    if (!s) continue;
    const id = s.kind === "readable" ? `${s.feed}/${s.slug}` : s.system;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(s);
  }
  return [...out.filter((s) => s.kind === "readable"), ...out.filter((s) => s.kind === "unreadable")];
}

// ---- careers links -------------------------------------------------------------------------------------------------------------

const CAREERS_WORDS = /career|\bjobs?\b|open[\s_-]*roles?|open[\s_-]*positions?|vacanc|join[\s_-]*(us|our|the)|work[\s_-]*(with|for)[\s_-]*us|we[\s_'’-]*re[\s_-]*hiring|hiring|kari[eé]ra|karriere|volna[\s_-]*mista|volná[\s_-]*místa|pracovni[\s_-]*(nabidk|pozic)|pracovní[\s_-]*(nabídk|pozic)|nabidka[\s_-]*prace|nabídka[\s_-]*práce|stellenangebot|offene[\s_-]*stellen/i;
/** Sites a careers link must not lead to: social networks, job aggregators, stores. A company's page links these without sending careers traffic there. */
const NOT_CAREERS_HOSTS = /(^|\.)(linkedin|facebook|twitter|x|instagram|youtube|tiktok|glassdoor|indeed|jobs\.cz|prace\.cz|profesia|github|google|apple|microsoft|wikipedia|medium|whatsapp|telegram|pinterest)\.(com|cz|sk|org|net|co)$/i;
const NOT_PAGES = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp4|css|js|ico|xml)(\?|$)/i;

/**
 * The links of a page that look like the way to its careers (22.32.1), best first: on the same site before another site. A link to another
 * site counts only when its own address or its words say careers, and it is not a social network or a job aggregator. Hiring-system
 * addresses are left out (`spotInPage` finds those). At most `max`, each once, never the page itself.
 */
export function careersLinks(html: string, base: string, max = 6): string[] {
  let from: URL;
  try {
    from = new URL(base);
  } catch {
    return [];
  }
  const self = from.host.replace(/^www\./, "");
  const seen = new Set<string>([`${self}${from.pathname.replace(/\/$/, "")}${from.search}`]);
  const out: { url: string; own: boolean; strong: number }[] = [];
  let n = 0;
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (++n > 3000) break;
    const href = (m[1] ?? m[2] ?? "").replace(/&amp;/g, "&").trim();
    if (!href || href.startsWith("#") || /^(mailto|tel|javascript):/i.test(href)) continue;
    let u: URL;
    try {
      u = new URL(href, from);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    u.hash = "";
    if (spot(u.href) || NOT_PAGES.test(u.pathname + u.search)) continue;
    const text = (m[3] ?? "").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    const inUrl = CAREERS_WORDS.test(decodeURIComponent(u.pathname + u.search).replace(/\+/g, " "));
    const inText = text.length > 0 && text.length <= 40 && CAREERS_WORDS.test(text);
    if (!inUrl && !inText) continue;
    const host = u.host.toLowerCase().replace(/^www\./, "");
    // A sister host of the same name (www, cz, careers) is the same site; another site must not be a social network or an aggregator.
    const own = host === self || hostLabel(host) === hostLabel(self);
    if (!own && NOT_CAREERS_HOSTS.test(host)) continue;
    const id = `${host}${u.pathname.replace(/\/$/, "")}${u.search}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ url: u.href, own, strong: inUrl && inText ? 2 : inUrl ? 1 : 0 });
  }
  out.sort((a, b) => Number(b.own) - Number(a.own) || b.strong - a.strong);
  return out.slice(0, max).map((o) => o.url);
}

/** "example.com/careers" or "https://example.com": an address, whether or not it carries a scheme. */
export function asLink(raw: string): string {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return "";
  const withScheme = /^https?:\/\//i.test(t) ? t : /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(:\d+)?(\/|$|\?|#)/i.test(t) ? `https://${t}` : "";
  return withScheme ? publicUrl(withScheme) : "";
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
/** The name part of a host: "example" for "careers.example.co.uk". */
export function hostLabel(host: string): string {
  const p = host.split(".").filter(Boolean);
  if (p.length < 2) return p[0] ?? "";
  const second = p[p.length - 2] as string;
  return p.length > 2 && second.length <= 3 && (p[p.length - 1] as string).length === 2 ? (p[p.length - 3] as string) : second;
}

// ---- the names -----------------------------------------------------------------------------------------------------------------

const SUFFIX_WORDS = /\b(hq|labs?|io|jobs|careers|technologies|technology|software|tech)$/;

/** Board ids to try on one system for a company: short, most likely first, never more than eight. */
export function variants(feed: CompanyFeed, name: string, host = ""): string[] {
  const base = plain(name);
  const words = base.split(" ").filter(Boolean);
  if (!words.length) return [];
  const squashed = words.join("");
  const hyphen = words.join("-");
  const trimmed = words.length > 1 && SUFFIX_WORDS.test(base) ? words.slice(0, -1) : words;
  const label = hostLabel(host);
  const list = [squashed, hyphen, trimmed.join(""), trimmed.join("-"), label, host && feed === "ashby" ? host : "", feed === "ashby" && !host ? `${squashed}.com` : "", `${squashed}hq`, `${squashed}jobs`];
  if (feed === "smartrecruiters") list.splice(2, 0, words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""));
  const out = [...new Set(list.filter((s) => s && SLUG.test(s)))];
  return out.slice(0, MAX_VARIANTS);
}

const mentions = (text: string, name: string): boolean => {
  const a = plain(name);
  return a.length >= 3 && ` ${plain(text)} `.includes(` ${a} `);
};

/** Could a board found through a site that was guessed from the name be this company's? Not when it names itself something else entirely. */
export function plausible(name: string, boardName: string, slug: string, host: string): boolean {
  if (!boardName) return true;
  if (sameName(name, boardName)) return true;
  const words = (t: string): string[] => plain(t).split(" ").filter((w) => w.length >= 3);
  const theirs = new Set(words(boardName));
  if (words(name).some((w) => theirs.has(w))) return true;
  const label = hostLabel(host);
  return label.length >= 3 && (plain(boardName).replace(/ /g, "").includes(label) || slug.toLowerCase().includes(label));
}

// ---- the resolver --------------------------------------------------------------------------------------------------------------

export type ResolverDeps = {
  db: Database;
  /** All outside requests go through this; tests hand in a fake. */
  fetch: Fetch;
  now?: () => Date;
  /** The pace clock; tests hand in a fake whose sleep moves time. */
  clock?: Clock;
  adapters?: Adapter[];
};

type Page = { systems: Spotted[]; links: string[] };
type Probe = { found: boolean; boardName: string; open: number; inCountry: number; fit: number; truncated: boolean; sample: string };
type ProbeRow = { found: number; board_name: string; open: number; in_country: number; in_country_fit: number; truncated: number; sample: string; asked_at: string };

const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
const SYSTEM_NAME: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", smartrecruiters: "SmartRecruiters", workable: "Workable", personio: "Personio",
  workday: "Workday", eightfold: "Eightfold", successfactors: "SuccessFactors", oracle: "Oracle", taleo: "Taleo", icims: "iCIMS", teamtailor: "Teamtailor", recruitee: "Recruitee", bamboohr: "BambooHR" };
export const systemName = (feed: string): string => SYSTEM_NAME[feed] ?? feed;

/** Build the resolver. One instance keeps the pace (one outside request every 2 s) for everyone who calls it. */
export function createResolver(d: ResolverDeps): (ask: Ask) => Promise<Resolution> {
  const { db } = d;
  const now = d.now ?? ((): Date => new Date());
  const clock = d.clock ?? realClock;
  const adapters = d.adapters ?? ADAPTERS;

  // ---- the pace: requests go one at a time, GAP_MS apart
  let chain: Promise<unknown> = Promise.resolve();
  let last = -Infinity;
  const gate = (): Promise<void> => {
    const turn = chain.then(async () => {
      const wait = last + GAP_MS - clock.now();
      if (wait > 0) await clock.sleep(wait);
      last = clock.now();
    });
    chain = turn.catch(() => undefined);
    return turn;
  };

  const fresh = (at: string): boolean => now().getTime() - Date.parse(at) < KEEP_DAYS * DAY_MS;

  const http: Http = {
    async getJson(url) {
      await gate();
      const { res, text } = await call(d.fetch, url, { timeoutMs: 20_000, maxBytes: 30_000_000, headers: { Accept: "application/json" } });
      if (!res.ok) throw new HttpError(res.status, url);
      try {
        return { json: JSON.parse(text) as unknown };
      } catch {
        throw new HttpError(422, url);
      }
    },
    async getText(url) {
      await gate();
      const { res, text } = await call(d.fetch, url, { timeoutMs: 20_000, maxBytes: 30_000_000, headers: { Accept: "application/xml, text/xml" } });
      if (!res.ok) throw new HttpError(res.status, url);
      return { text };
    },
  };

  /** Ask one board (or remember that it was asked): its name when the system gives one, its open jobs, the ones at home. A service that failed to answer throws. */
  const probe = async (feed: CompanyFeed, slug: string): Promise<Probe> => {
    const row = db.query("SELECT found, board_name, open, in_country, in_country_fit, truncated, sample, asked_at FROM board_probes WHERE feed = ? AND slug = ?").get(feed, slug) as ProbeRow | null;
    if (row && row.in_country_fit >= 0 && fresh(row.asked_at)) return { found: row.found === 1, boardName: row.board_name, open: row.open, inCountry: row.in_country, fit: row.in_country_fit, truncated: row.truncated === 1, sample: row.sample };
    const adapter = adapters.find((a) => a.feed === feed);
    if (!adapter) throw new Error(`no adapter for ${feed}`);
    const person = resolveHome(db);
    let out: Probe = { found: false, boardName: "", open: 0, inCountry: 0, fit: 0, truncated: false, sample: "" };
    try {
      const got = await adapter.fetch({ name: "", slug }, http, { maxPages: 3 });
      const ps = got.postings;
      if (ps.length) {
        // Greenhouse's list carries no company name; the board's own page does.
        let boardName = ps.find((p) => p.company)?.company ?? "";
        if (feed === "greenhouse") {
          try {
            const r = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`);
            if ("json" in r && r.json && typeof r.json === "object") boardName = String((r.json as { name?: unknown }).name ?? "");
          } catch (e) {
            if (e instanceof ServiceError) throw e;
          }
        }
        const home = ps.filter((p) => ["near", "cz"].includes(classifyVia(stored(p).sp, person).cls));
        const inCountry = home.length;
        const fit = home.filter((p) => prescore(p.title, person.roles) >= KIND_MIN).length;
        const sample = ps.slice(0, 20).map((p) => `${p.title}\n${p.text ?? ""}`).join("\n").slice(0, 20_000);
        out = { found: true, boardName, open: ps.length, inCountry, fit, truncated: got.truncated === true, sample };
      }
    } catch (e) {
      // Not a board (404, a page that is not JSON, a list in another shape) is an answer; a service that did not answer is not.
      if (e instanceof ServiceError) throw e;
    }
    db.query("INSERT OR REPLACE INTO board_probes (feed, slug, found, board_name, open, in_country, in_country_fit, truncated, home_cc, sample, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      feed, slug, out.found ? 1 : 0, out.boardName, out.open, out.inCountry, out.fit, out.truncated ? 1 : 0, person.cc, out.sample, now().toISOString(),
    );
    return out;
  };

  const robotsFor = async (origin: string): Promise<{ rules: ReturnType<typeof parseRobots>; ok: boolean }> => {
    const row = db.query("SELECT body, fetched_at FROM robots_files WHERE origin = ?").get(origin) as { body: string; fetched_at: string } | null;
    if (row && fresh(row.fetched_at)) return { rules: parseRobots(row.body), ok: true };
    await gate();
    try {
      const { res, text } = await call(d.fetch, `${origin}/robots.txt`, { timeoutMs: 10_000, maxBytes: 200_000 });
      const body = res.ok ? text : res.status >= 400 && res.status < 500 ? "" : null;
      if (body === null) return { rules: { allow: [], disallow: [] }, ok: false };
      db.query("INSERT OR REPLACE INTO robots_files (origin, body, fetched_at) VALUES (?, ?, ?)").run(origin, body, now().toISOString());
      return { rules: parseRobots(body), ok: true };
    } catch {
      return { rules: { allow: [], disallow: [] }, ok: false };
    }
  };

  /** A careers page read once: what hiring systems it names and the links on it that look like careers. `null` when it was not read (robots, not HTML, no answer). */
  const readPage = async (url: string, tried: string[]): Promise<Page | null> => {
    const row = db.query("SELECT status, systems, fetched_at FROM careers_pages WHERE url = ?").get(url) as { status: number; systems: string; fetched_at: string } | null;
    if (row && fresh(row.fetched_at)) {
      if (row.status !== 200) return null;
      const kept = JSON.parse(row.systems) as Spotted[] | Page;
      // Pages kept before 22.32.1 hold the systems only; one that named none is read again for its links.
      if (!Array.isArray(kept)) return kept;
      if (kept.length) return { systems: kept, links: [] };
    }
    const u = new URL(url);
    const robots = await robotsFor(u.origin);
    if (!robots.ok) {
      tried.push(`${u.host}: robots.txt could not be read, so the page was left alone`);
      return null;
    }
    if (!robotsAllows(robots.rules, u.pathname + u.search)) {
      tried.push(`${u.host}${u.pathname}: its robots.txt asks not to be read`);
      return null;
    }
    await gate();
    let status = 0;
    let found: Spotted[] = [];
    let links: string[] = [];
    try {
      const { res, text } = await call(d.fetch, url, { timeoutMs: 10_000, maxBytes: PAGE_BYTES, headers: { Accept: "text/html" } });
      status = res.ok && /html/i.test(res.headers.get("content-type") ?? "") ? 200 : res.status === 200 ? 415 : res.status;
      if (status === 200) {
        found = spotInPage(text);
        links = careersLinks(text, res.url || url);
      }
      // A careers address that forwards to a hiring system is the answer itself.
      const landed = res.url ? spot(res.url) : null;
      if (landed && !found.some((f) => JSON.stringify(f) === JSON.stringify(landed))) found = [landed, ...found];
      if (landed && status !== 200 && res.ok) status = 200;
    } catch {
      return null;
    }
    const page: Page = { systems: found, links };
    db.query("INSERT OR REPLACE INTO careers_pages (url, status, systems, fetched_at) VALUES (?, ?, ?, ?)").run(url, status, JSON.stringify(page), now().toISOString());
    return status === 200 ? page : null;
  };

  const saved = (key: string, link: string): Resolution | null => {
    const r = db.query("SELECT result, resolved_at FROM company_resolutions WHERE company_key = ? AND link = ?").get(key, link) as { result: string; resolved_at: string } | null;
    if (!r || !fresh(r.resolved_at)) return null;
    try {
      return JSON.parse(r.result) as Resolution;
    } catch {
      return null;
    }
  };

  /** The website the places job learned for this company, under the name as the postings spell it or with legal forms dropped. */
  const websiteOf = (name: string): string => {
    try {
      for (const k of [...new Set([companyKey(name), plain(name)])]) {
        const w = (db.query("SELECT website FROM company_facts WHERE company_key = ? AND website <> ''").get(k) as { website: string } | null)?.website;
        if (w) return w;
      }
    } catch {
      // no company_facts table: no website
    }
    return "";
  };

  /** The site that came with the app for this company (the shipped directory), under the name or its legal-form-free key. */
  const directorySite = (name: string): string => {
    try {
      for (const k of [...new Set([companyKey(name), plain(name)])]) {
        const w = (db.query("SELECT site FROM company_directory WHERE company_key = ? AND site <> ''").get(k) as { site: string } | null)?.site;
        if (w) return asLink(w);
      }
    } catch {
      // no directory table: no site
    }
    return "";
  };

  const resolve = async (ask: Ask): Promise<Resolution> => {
    const link = ask.link ? asLink(ask.link) : "";
    const hired = link ? spot(link) : null;
    let name = ask.name.trim();
    if (!name) name = hired?.kind === "readable" ? hired.slug : hostLabel(hostOf(link));
    const key = plain(name) || companyKey(name);
    if (!key) return { notFound: true, tried: ["a name or a link is needed"], incomplete: true };
    const cached = saved(key, link);
    if (cached) return cached;

    const tried: string[] = [];
    let incomplete = false;
    const finish = (r: Resolution): Resolution => {
      const keep = !("notFound" in r) || !r.incomplete;
      if (keep) {
        db.query("INSERT OR REPLACE INTO company_resolutions (company_key, link, name, result, found, system, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
          key, link, name, JSON.stringify(r), "notFound" in r ? 0 : 1, "notFound" in r ? (r.system ?? "") : r.feed, now().toISOString(),
        );
      }
      return r;
    };
    const asked = async (feed: CompanyFeed, slug: string): Promise<Probe | null> => {
      try {
        const p = await probe(feed, slug);
        tried.push(`${systemName(feed)} "${slug}"`);
        return p;
      } catch {
        incomplete = true;
        tried.push(`${systemName(feed)} "${slug}" did not answer`);
        return null;
      }
    };
    const board = (feed: CompanyFeed, slug: string, p: Probe, how: string): Board => ({ feed, slug, boardName: p.boardName, open: p.open, inCountry: p.inCountry, fit: p.fit, ...(p.truncated ? { truncated: true } : {}), how });
    const unreadable = (s: Extract<Spotted, { kind: "unreadable" }>): NotFound => ({ notFound: true, tried, system: s.system, url: s.url, did: didWords(0) });
    let pagesRead = 0;
    let siteNote = "";
    let sitesTried = 0;
    /** What was done, in plain words. */
    const didWords = (boards: number, byName = false): string => {
      const pages = pagesRead ? `read ${pagesRead} ${pagesRead === 1 ? "page" : "pages"}` : "";
      const result =
        boards && byName ? [sitesTried ? "found no board on its sites" : "", "found a board by its name"].filter(Boolean).join(", ")
        : boards ? `found ${boards} ${boards === 1 ? "board" : "boards"}`
        : sitesTried ? "found no board on its sites or by its name" : "found no board by its name";
      return [siteNote, pages, result].filter(Boolean).join(", ");
    };
    /** The answer for the boards found: the best one (most jobs at home, then most jobs) speaks for the company, all are listed. */
    const foundAll = (list: Board[], byName = false): Found => {
      const best = [...list].sort((a, b) => b.inCountry - a.inCountry || b.open - a.open)[0] as Board;
      return { ...best, boards: list, did: didWords(list.length, byName) };
    };

    // (a) the link is a hiring-system address
    if (hired?.kind === "unreadable") {
      tried.push(`its link is a ${hired.system} address`);
      return finish(unreadable(hired));
    }
    if (hired?.kind === "readable") {
      const p = await asked(hired.feed, hired.slug);
      if (p?.found) return finish(foundAll([board(hired.feed, hired.slug, p, "its link")]));
      if (p) tried.push(`its link points at ${systemName(hired.feed)} "${hired.slug}", which has no open jobs`);
    }

    // The company's own site: the link's host when it is not a hiring system, else what the places job learned, else what came with the app,
    // else Wikidata. A name can match several companies there, so up to three sites are tried in turn, the best known first, and the one whose
    // pages name no board is simply not it. A site found by name alone is a guess about which company is meant: its boards are checked against the name.
    type Site = { url: string; guessed: boolean };
    const sites: Site[] = [];
    const given = link && !hired ? link : websiteOf(name) || directorySite(name);
    if (given) {
      sites.push({ url: given, guessed: false });
      if (!(link && !hired)) siteNote = `its site is ${hostOf(given)}`;
    } else {
      try {
        const found = await fetchWikidataSites(d.fetch, gate, name, MAX_SITES);
        for (const w of found) {
          const url = asLink(w.website);
          if (url && !sites.some((x) => hostOf(x.url) === hostOf(url))) sites.push({ url, guessed: true });
        }
        siteNote = sites.length ? `Wikidata gave ${sites.length} ${sites.length === 1 ? "site" : "sites"} (${sites.map((x) => hostOf(x.url)).join(", ")})` : "Wikidata has no site for this name";
        if (!sites.length) tried.push(siteNote);
      } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        // A limit, a busy server or a timeout is "ask again later"; any other refusal is an answer: no site.
        if (e.status === null || e.status === 429 || e.status >= 500) incomplete = true;
        tried.push(`Wikidata did not answer (${e.message})`);
        siteNote = "Wikidata did not answer";
      }
    }
    // The host the slug guesses use: the company's own, never one that was only a guess.
    const host = sites[0] && !sites[0].guessed ? hostOf(sites[0].url) : "";

    // (b) the careers page of each site, and one link deeper when it names no board
    const boards: Board[] = [];
    const have = new Set<string>();
    let unread: Extract<Spotted, { kind: "unreadable" }> | null = null;
    const take = async (systems: Spotted[], how: string, site: Site): Promise<void> => {
      for (const s of systems) {
        if (s.kind === "unreadable") {
          unread ??= s;
          continue;
        }
        const id = `${s.feed}/${s.slug}`;
        if (have.has(id) || boards.length >= MAX_BOARDS) continue;
        have.add(id);
        const p = await asked(s.feed, s.slug);
        if (!p?.found) continue;
        if (site.guessed && !plausible(name, p.boardName, s.slug, hostOf(site.url))) {
          tried.push(`${systemName(s.feed)} "${s.slug}" belongs to "${p.boardName}", which is not ${name}, so it was left`);
          continue;
        }
        boards.push(board(s.feed, s.slug, p, how));
      }
    };
    const visited = new Set<string>();
    for (const [i, site] of sites.entries()) {
      // The best known site may use the pages of a whole ask; a second or third guess gets a few.
      const budget = i === 0 ? MAX_PAGES : MAX_GUESS_PAGES;
      let mine = 0;
      const origin = new URL(site.url).origin;
      const start = link && !hired && i === 0 ? [link] : ["/careers", "/jobs", "/about/careers"].map((p) => `${origin}${p}`);
      const visit = async (url: string, how: string): Promise<Page | null> => {
        if (visited.has(url) || mine >= budget || pagesRead >= MAX_TOTAL_PAGES) return null;
        visited.add(url);
        const page = await readPage(url, tried);
        if (!page) return null;
        mine++;
        pagesRead++;
        tried.push(`the careers page ${new URL(url).host}${new URL(url).pathname}`);
        await take(page.systems, how, site);
        return page;
      };
      const links: string[] = [];
      for (const url of start) {
        const page = await visit(url, "its careers page");
        if (!page) continue;
        if (page.systems.length) break;
        links.push(...page.links);
        if (page.links.length) break;
      }
      // No board on the page: the careers-looking links on it, one step deeper, a few pages at most.
      if (!boards.length && !unread) {
        let hops = 0;
        for (const url of [...new Set(links)]) {
          if (hops >= MAX_HOPS) break;
          if (visited.has(url)) continue;
          hops++;
          const page = await visit(url, `a careers page linked from ${new URL(start[0] as string).host}`);
          if (page?.systems.length) break;
        }
      }
      if (boards.length || unread) break;
    }
    if (!sites.length) tried.push("no website known, so no careers page was read");
    sitesTried = sites.length;
    if (boards.length) return finish(foundAll(boards));

    // (c) the name on each system the app reads, after the pages: a slug is a guess
    for (const feed of COMPANY_FEEDS as CompanyFeed[]) {
      for (const slug of variants(feed, name, host)) {
        const p = await asked(feed, slug);
        if (!p?.found) continue;
        const own = slug === host && host !== "";
        const named = p.boardName ? sameName(name, p.boardName) : mentions(p.sample, name);
        if (own || named) return finish(foundAll([board(feed, slug, p, own ? `the company's domain on ${systemName(feed)}` : `the name on ${systemName(feed)}`)], true));
        tried.push(`${systemName(feed)} "${slug}" belongs to ${p.boardName ? `"${p.boardName}"` : "another company"}, so it was left`);
      }
    }
    if (unread) return finish(unreadable(unread));
    return finish({ notFound: true, tried, did: didWords(0), ...(incomplete ? { incomplete: true } : {}) });
  };

  return resolve;
}

// ---- following a result ---------------------------------------------------------------------------------------------------------

/** Follow a board the resolver found: the company row at once, the first full read after it, in the background. */
export function followBoard(db: Database, o: { name: string; feed: CompanyFeed; slug: string }, read: { http: Http; adapters?: Adapter[]; now?: () => Date }): { id: number; name: string; feed: CompanyFeed; slug: string; done: Promise<void> } {
  const name = o.name.trim();
  db.query("INSERT OR IGNORE INTO companies (name, feed, slug) VALUES (?, ?, ?)").run(name, o.feed, o.slug);
  const c = db.query("SELECT id, name, feed, slug FROM companies WHERE feed = ? AND slug = ?").get(o.feed, o.slug) as { id: number; name: string; feed: CompanyFeed; slug: string };
  const adapter = (read.adapters ?? ADAPTERS).find((a) => a.feed === o.feed);
  const now = read.now ?? ((): Date => new Date());
  const done = (async (): Promise<void> => {
    if (!adapter) return;
    try {
      const got = await adapter.fetch({ name: c.name, slug: c.slug }, read.http);
      const at = now().toISOString();
      const person = resolveHome(db);
      db.transaction(() => {
        for (const p of got.postings) upsertPosting(db, p, c.slug, lastRunId(db), at, person);
        db.query("UPDATE companies SET last_ok = ?, last_error = NULL WHERE id = ?").run(at, c.id);
      })();
    } catch (e) {
      db.query("UPDATE companies SET last_error = ? WHERE id = ?").run(e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200), c.id);
    }
  })();
  return { ...c, done };
}
