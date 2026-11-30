import type { Database } from "bun:sqlite";
import { ADAPTERS } from "./feeds/adapters.ts";
import { resolveHome } from "./feeds/home.ts";
import { classifyVia } from "./feeds/places.ts";
import { KIND_MIN, prescore } from "./feeds/prescore.ts";
import { lastRunId, stored, upsertPosting } from "./feeds/store.ts";
import { COMPANY_FEEDS, HttpError, type Adapter, type FeedId, type Http } from "./feeds/types.ts";
import { plain, sameName } from "./osm.ts";
import { companyKey } from "./placing.ts";
import { call, parseRobots, publicUrl, robotsAllows, ServiceError, type Fetch } from "./placeSources.ts";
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
};

export type NotFound = {
  notFound: true;
  /** What was tried, in words, in order. */
  tried: string[];
  /** The hiring system the company uses when the app cannot read it yet ("workday"), and the address that showed it. */
  system?: string;
  url?: string;
  /** Something did not answer (not a clean "no"), so the result is not kept and can be asked again. */
  incomplete?: boolean;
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
  const list = [squashed, hyphen, trimmed.join(""), trimmed.join("-"), label, host && feed === "ashby" ? host : "", `${squashed}hq`, `${squashed}jobs`];
  if (feed === "smartrecruiters") list.splice(2, 0, words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""));
  const out = [...new Set(list.filter((s) => s && SLUG.test(s)))];
  return out.slice(0, MAX_VARIANTS);
}

const mentions = (text: string, name: string): boolean => {
  const a = plain(name);
  return a.length >= 3 && ` ${plain(text)} `.includes(` ${a} `);
};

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

  /** A careers page read once: what hiring systems it names. `null` when it was not read (robots, not HTML, no answer). */
  const readPage = async (url: string, tried: string[]): Promise<Spotted[] | null> => {
    const row = db.query("SELECT status, systems, fetched_at FROM careers_pages WHERE url = ?").get(url) as { status: number; systems: string; fetched_at: string } | null;
    if (row && fresh(row.fetched_at)) return row.status === 200 ? (JSON.parse(row.systems) as Spotted[]) : null;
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
    try {
      const { res, text } = await call(d.fetch, url, { timeoutMs: 10_000, maxBytes: PAGE_BYTES, headers: { Accept: "text/html" } });
      status = res.ok && /html/i.test(res.headers.get("content-type") ?? "") ? 200 : res.status === 200 ? 415 : res.status;
      if (status === 200) found = spotInPage(text);
      // A careers address that forwards to a hiring system is the answer itself.
      const landed = res.url ? spot(res.url) : null;
      if (landed && !found.some((f) => JSON.stringify(f) === JSON.stringify(landed))) found = [landed, ...found];
      if (landed && status !== 200 && res.ok) status = 200;
    } catch {
      return null;
    }
    db.query("INSERT OR REPLACE INTO careers_pages (url, status, systems, fetched_at) VALUES (?, ?, ?, ?)").run(url, status, JSON.stringify(found), now().toISOString());
    return status === 200 ? found : null;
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
    const found = (feed: CompanyFeed, slug: string, p: Probe, how: string): Found => ({ feed, slug, boardName: p.boardName, open: p.open, inCountry: p.inCountry, fit: p.fit, ...(p.truncated ? { truncated: true } : {}), how });
    const unreadable = (s: Extract<Spotted, { kind: "unreadable" }>): NotFound => ({ notFound: true, tried, system: s.system, url: s.url });

    // (a) the link is a hiring-system address
    if (hired?.kind === "unreadable") {
      tried.push(`its link is a ${hired.system} address`);
      return finish(unreadable(hired));
    }
    if (hired?.kind === "readable") {
      const p = await asked(hired.feed, hired.slug);
      if (p?.found) return finish(found(hired.feed, hired.slug, p, "its link"));
      if (p) tried.push(`its link points at ${systemName(hired.feed)} "${hired.slug}", which has no open jobs`);
    }

    // The company's own site: the link's host when it is not a hiring system, else what the places job learned.
    const site = link && !hired ? link : websiteOf(name);
    const host = hostOf(site);

    // (b) the name on each system the app reads
    for (const feed of COMPANY_FEEDS as CompanyFeed[]) {
      for (const slug of variants(feed, name, host)) {
        const p = await asked(feed, slug);
        if (!p?.found) continue;
        const own = slug === host && host !== "";
        const named = p.boardName ? sameName(name, p.boardName) : mentions(p.sample, name);
        if (own || named) return finish(found(feed, slug, p, own ? `the company's domain on ${systemName(feed)}` : `the name on ${systemName(feed)}`));
        tried.push(`${systemName(feed)} "${slug}" belongs to ${p.boardName ? `"${p.boardName}"` : "another company"}, so it was left`);
      }
    }

    // (c) the careers page
    if (site) {
      const origin = new URL(site).origin;
      const pages = link && !hired ? [link] : ["/careers", "/jobs", "/about/careers"].map((p) => `${origin}${p}`);
      let unread: Extract<Spotted, { kind: "unreadable" }> | null = null;
      for (const url of pages) {
        const systems = await readPage(url, tried);
        if (systems === null) continue;
        tried.push(`the careers page ${new URL(url).host}${new URL(url).pathname}`);
        for (const s of systems) {
          if (s.kind === "unreadable") {
            unread ??= s;
            continue;
          }
          const p = await asked(s.feed, s.slug);
          if (p?.found) return finish(found(s.feed, s.slug, p, "its careers page"));
        }
        // A page that was read is the one look: the other paths are not tried.
        if (systems.length || unread) break;
      }
      if (unread) return finish(unreadable(unread));
    } else tried.push("no website known, so no careers page was read");

    return finish({ notFound: true, tried, ...(incomplete ? { incomplete: true } : {}) });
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
