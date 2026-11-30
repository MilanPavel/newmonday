import type { Database } from "bun:sqlite";
import { dayOf } from "../applications.ts";
import { feedName, mcpView, MCP_SITES } from "../mcp.ts";
import { placeColumns, withPlace, type PlaceRaw } from "../placing.ts";
import { PERSON } from "../profile.ts";
import { ADAPTERS, isCompanyFeed } from "./adapters.ts";
import { freshLine, health } from "./fresh.ts";
import { resolveHome, SCOPES, SCOPE_CLASSES, scopeSql, type Scope } from "./home.ts";
import { CLASSES, EUROPE, km, NEAR_KM, type Place, type PlaceClass, type PlaceStep } from "./places.ts";
import { addedBy } from "../candidates.ts";
import { explainPrescore, KIND_MIN } from "./prescore.ts";
import { CLOSE_AFTER } from "./store.ts";
import { scopeOf } from "./queries.ts";
import { USER_AGENT } from "./http.ts";
import type { FeedId } from "./types.ts";

/**
 * What the Sources screen shows beyond the first answer of `/api/sources`: the funnel, the nights, the map, each feed's read and its
 * companies, one posting's whole reasoning, and the places the reader could not place. All of it is read from the database.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const NIGHTS = 14;
/** The feeds' own postings: a person's finds (owner set) are not part of what the feeds hold. */
const OPEN = "closed_at IS NULL AND owner IS NULL";
/** What a person may see of a posting: the feeds' (shared) and their own finds. */
const VISIBLE = `(owner IS NULL OR owner = ${PERSON})`;

const n = (db: Database, sql: string, ...args: (string | number)[]): number => (db.query(sql).get(...args) as { n: number }).n;
const list = (v: string): string[] => {
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
};
const safeUrl = (u: string): string | null => (/^https?:\/\/\S+$/.test(u) ? u : null);

// ---- the funnel ----------------------------------------------------------------------------------------------------

export type FunnelStep = {
  key: "read" | "inArea" | "yourKind" | "scored" | "strong";
  label: string;
  note: string;
  n: number;
  /** The share of the step before that is kept (0 to 1); null for the first step. */
  share: number | null;
  /** True for golem's steps (they cost tokens); the others are newmonday's own reading, free and local. */
  golem: boolean;
};

type Counts = { read: number; kind: number; scored: number; strong: number };

/**
 * Every ad read, those in the scope, those whose title is the person's kind (pre-score 60 or more), those golem scored and the strong
 * ones (score 70 or more), for each scope. The feeds' postings only: a find of a job site is the person's own and has its own count.
 */
export function funnels(db: Database): Record<Scope, FunnelStep[]> {
  const by = new Map<string, Counts>();
  const at = (cls: string): Counts => {
    let c = by.get(cls);
    if (!c) by.set(cls, (c = { read: 0, kind: 0, scored: 0, strong: 0 }));
    return c;
  };
  for (const r of db.query(`SELECT scope_class AS cls, COUNT(*) AS read, COALESCE(SUM(prescore >= ${KIND_MIN}), 0) AS kind FROM postings WHERE ${OPEN} GROUP BY scope_class`).all() as { cls: string; read: number; kind: number }[]) {
    Object.assign(at(r.cls), { read: r.read, kind: r.kind });
  }
  for (const r of db
    .query(
      `SELECT p.scope_class AS cls, COUNT(*) AS scored, COALESCE(SUM(m.verdict = 'strong'), 0) AS strong FROM matches m JOIN postings p ON p.id = m.posting
       WHERE m.person = ? AND p.closed_at IS NULL AND p.owner IS NULL GROUP BY p.scope_class`,
    )
    .all(PERSON) as { cls: string; scored: number; strong: number }[]) {
    Object.assign(at(r.cls), { scored: r.scored, strong: r.strong });
  }
  const sum = (classes: readonly string[], k: keyof Counts): number => classes.reduce((t, c) => t + (by.get(c)?.[k] ?? 0), 0);
  const all = [...by.keys()];
  const out = {} as Record<Scope, FunnelStep[]>;
  for (const s of SCOPES) {
    const inArea = SCOPE_CLASSES[s];
    const counts = [sum(all, "read"), sum(inArea, "read"), sum(inArea, "kind"), sum(inArea, "scored"), sum(inArea, "strong")];
    const meta: [FunnelStep["key"], string, string, boolean][] = [
      ["read", "Open postings read", `all ${ADAPTERS.length} feeds`, false],
      ["inArea", "In your scope", s, false],
      ["yourKind", "Your kind", `the title matches a role you want (pre-score ${KIND_MIN} or more)`, false],
      ["scored", "Scored by golem", "against the current profile or an older one", true],
      ["strong", "Strong matches", "golem scored 70 or more", true],
    ];
    out[s] = meta.map(([key, label, note, golem], i) => ({ key, label, note, n: counts[i] ?? 0, share: i === 0 ? null : (counts[i - 1] ?? 0) > 0 ? (counts[i] ?? 0) / (counts[i - 1] as number) : 0, golem }));
  }
  return out;
}

// ---- nights --------------------------------------------------------------------------------------------------------

export type Night = { day: string; added: number; closed: number };

/** The last 14 days, oldest first, each with the ads first seen and the ads closed by the reads of that (local) day. */
const emptyNights = (now: Date): Night[] => Array.from({ length: NIGHTS }, (_, i) => ({ day: dayOf(new Date(+now - (NIGHTS - 1 - i) * DAY)), added: 0, closed: 0 }));

type RunRow = { feed: string; at: string; added: number; closed: number };

function nightsOf(rows: RunRow[], now: Date): Night[] {
  const out = emptyNights(now);
  const byDay = new Map(out.map((x) => [x.day, x]));
  for (const r of rows) {
    const d = byDay.get(dayOf(new Date(r.at)));
    if (d) {
      d.added += r.added;
      d.closed += r.closed;
    }
  }
  return out;
}

/** The feed_runs of the last 15 days (a day of room for the time zone). */
const recentRuns = (db: Database, now: Date, feed?: string): RunRow[] =>
  db
    .query(`SELECT f.feed, r.started_at AS at, f.added, f.closed FROM feed_runs f JOIN ingest_runs r ON r.id = f.run WHERE r.started_at >= ? ${feed ? "AND f.feed = ?" : ""}`)
    .all(new Date(+now - (NIGHTS + 1) * DAY).toISOString(), ...(feed ? [feed] : [])) as RunRow[];

// ---- reading an error in words -------------------------------------------------------------------------------------

const STATUS_WORDS: Record<number, string> = {
  401: "401: the feed asked for a sign-in",
  403: "403: the feed refused the request",
  404: "404: the board moved or closed",
  410: "410: the board is gone",
  429: "429: the feed said we ask too often",
  503: "503: the feed was not available",
};

/** An error as stored ("404 from https://…", "slug: aborted") in a few words, without the address. */
export function inWords(error: string | null, retries = 0): string | null {
  if (!error) return null;
  const e = error.replace(/^[\w.-]+: (?=\d{3} from |.*(abort|timeout|timed out))/i, "");
  const m = e.match(/^(\d{3}) from /);
  let words: string;
  if (m) {
    const code = Number(m[1]);
    words = STATUS_WORDS[code] ?? (code >= 500 ? `${code}: the feed's server failed` : `${code}: the feed did not accept the request`);
    if (retries > 0 && (code === 429 || code === 503)) words += `, tried ${retries} times more and gave up`;
  } else if (/abort|timeout|timed out/i.test(e)) words = "no answer in time";
  else words = e.replace(/https?:\/\/\S+/g, "").trim().slice(0, 160) || "failed";
  return words;
}

// ---- feeds ---------------------------------------------------------------------------------------------------------

export type FeedStatus = "ok" | "warn" | "bad" | "unread";

/** How each feed is asked, in words for the feed's panel. */
const HOW: Record<FeedId, { kind: string; how: string }> = {
  greenhouse: { kind: "per company", how: "One call per followed company. The list has no text, so the text is fetched once per posting when it is scored." },
  lever: { kind: "per company", how: "One call per followed company. The text comes with the list." },
  ashby: { kind: "per company", how: "One call per followed company. The text comes with the list." },
  smartrecruiters: { kind: "per company", how: "One call per followed company, 100 postings a page, at most 5 pages. The text is fetched per posting when it is scored." },
  workable: { kind: "per company", how: "One widget call per followed company; the details are asked once per company when one of its postings is scored." },
  personio: { kind: "per company", how: "One XML call per followed company. The text comes with the list." },
  remotive: { kind: "whole board", how: "The whole board in one request. The text comes with it." },
  remoteok: { kind: "whole board", how: "The whole board in one request. The text comes with it." },
  arbeitnow: { kind: "board, paged", how: "Follows its links to the next page, at most 10 pages. The text comes with it." },
  himalayas: { kind: "board, paged", how: "Follows its cursor, 20 postings a page, at most 15 pages. The text comes with it." },
  hn: { kind: "monthly threads", how: "Once a day, 5 requests: the two newest Who is hiring threads (each comment is an ad, read by code) and the YC job stories. The text comes with it." },
};
export const POLITE = { userAgent: USER_AGENT, concurrency: 4, conditional: true } as const;

type FeedRunRow = {
  run: number;
  kind: string;
  startedAt: string;
  finishedAt: string | null;
  asked: number;
  answered: number;
  unchanged: number;
  postings: number;
  added: number;
  duplicates: number;
  closed: number;
  requests: number;
  retries: number;
  tookMs: number;
  truncated: number;
  skipped: number;
  error: string | null;
};

const RUN_COLUMNS = `f.run, r.kind, r.started_at AS startedAt, r.finished_at AS finishedAt, f.asked, f.answered, f.unchanged, f.postings, f.added, f.duplicates, f.closed, f.requests, f.retries,
  f.took_ms AS tookMs, f.truncated, f.skipped, f.error`;

/** The last `limit` night reads of a feed (reads that asked something), newest first. */
const lastRuns = (db: Database, feed: string, limit: number): FeedRunRow[] =>
  db.query(`SELECT ${RUN_COLUMNS} FROM feed_runs f JOIN ingest_runs r ON r.id = f.run WHERE f.feed = ? AND r.kind = 'full' AND f.asked > 0 ORDER BY f.run DESC LIMIT ?`).all(feed, limit) as FeedRunRow[];

export type RunView = Omit<FeedRunRow, "startedAt" | "finishedAt" | "unchanged" | "kind"> & { at: string; finishedAt: string | null; notModified: number; error: string | null; errorWords: string | null; failed: boolean };

const runView = (r: FeedRunRow): RunView => {
  const { startedAt, unchanged, ...rest } = r;
  return { ...rest, at: startedAt, notModified: unchanged, errorWords: inWords(r.error, r.retries), failed: r.asked > 0 && r.answered === 0 };
};

export type FeedRow = {
  feed: FeedId;
  name: string;
  group: string;
  kind: string;
  status: FeedStatus;
  /** What is wrong, in words; null when nothing. */
  message: string | null;
  followed: number;
  /** The last night read of this feed, or null before the first. */
  last: RunView | null;
  lastGoodAt: string | null;
  open: number;
  /** Open postings by place class. */
  classes: Record<PlaceClass, number>;
  /** Ads first seen and closed in the last night read; duplicates dropped in it. */
  added: number;
  closed: number;
  duplicates: number;
  /** 14 nights, oldest first. */
  nights: Night[];
};

const noClasses = (): Record<PlaceClass, number> => Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<PlaceClass, number>;

/** The companies of the feed that did not answer in its last night read, with what was said. */
function failedCompanies(db: Database, feed: string, run: number): { name: string; slug: string; error: string | null }[] {
  return db
    .query(`SELECT COALESCE(c.name, cr.source) AS name, cr.source AS slug, cr.error FROM company_runs cr LEFT JOIN companies c ON c.feed = cr.feed AND c.slug = cr.source WHERE cr.run = ? AND cr.feed = ? AND cr.answered = 0 ORDER BY name COLLATE NOCASE`)
    .all(run, feed) as { name: string; slug: string; error: string | null }[];
}

function feedStatus(db: Database, feed: FeedId, last: FeedRunRow | undefined, warning: string | null, open: number): { status: FeedStatus; message: string | null } {
  if (!last) return { status: "unread", message: null };
  const parts: string[] = [];
  let status: FeedStatus = "ok";
  if (last.answered === 0) {
    status = "bad";
    const words = inWords(last.error, last.retries) ?? "no answer";
    parts.push(`Did not answer: ${words}.${open ? ` The ${open} postings held stay open; nothing was closed.` : ""}`);
  } else {
    if (last.answered < last.asked) {
      status = "warn";
      const failed = failedCompanies(db, feed, last.run);
      const shown = failed.slice(0, 4).map((f) => f.name);
      const why = inWords(failed[0]?.error ?? last.error, 0);
      parts.push(`${last.asked - last.answered} of ${last.asked} did not answer${why ? ` (${why})` : ""}: ${shown.join(", ")}${failed.length > shown.length ? ` and ${failed.length - shown.length} more` : ""}. Their postings stay open until ${CLOSE_AFTER} reads miss them.`);
    }
    if (last.truncated > 0) {
      status = "warn";
      parts.push(isCompanyFeed(feed) ? `${last.truncated} ${last.truncated === 1 ? "company was" : "companies were"} read only up to the page cap, so none of their postings were closed.` : "Stopped at the page cap, so nothing was closed.");
    }
  }
  if (status !== "bad" && warning) {
    status = "warn";
    parts.push(`${warning[0]?.toUpperCase() ?? ""}${warning.slice(1)}.`);
  }
  return { status, message: parts.length ? parts.join(" ") : null };
}

const ORDER: Record<FeedStatus, number> = { bad: 0, warn: 1, ok: 2, unread: 3 };

/** One row per feed, in the order of the adapters; sort by `status` to put problems first. */
export function feedRows(db: Database, now: Date): FeedRow[] {
  const open = db.query(`SELECT feed, scope_class AS cls, COUNT(*) AS n FROM postings WHERE ${OPEN} GROUP BY feed, scope_class`).all() as { feed: string; cls: string; n: number }[];
  const followed = db.query("SELECT feed, COUNT(*) AS n FROM companies GROUP BY feed").all() as { feed: string; n: number }[];
  const fresh = health(db, now);
  const runs = recentRuns(db, now);
  return ADAPTERS.map((a) => {
    const classes = noClasses();
    for (const r of open.filter((x) => x.feed === a.feed)) if (r.cls in classes) classes[r.cls as PlaceClass] = r.n;
    const total = Object.values(classes).reduce((t, v) => t + v, 0);
    const [last] = lastRuns(db, a.feed, 1);
    const f = fresh.find((x) => x.feed === a.feed);
    const { status, message } = feedStatus(db, a.feed, last, f?.warning ?? null, total);
    return {
      feed: a.feed,
      name: a.name,
      group: a.group,
      kind: HOW[a.feed].kind,
      status,
      message,
      followed: followed.find((x) => x.feed === a.feed)?.n ?? 0,
      last: last ? runView(last) : null,
      lastGoodAt: f?.lastGoodAt ?? null,
      open: total,
      classes,
      added: last?.added ?? 0,
      closed: last?.closed ?? 0,
      duplicates: last?.duplicates ?? 0,
      nights: nightsOf(runs.filter((r) => r.feed === a.feed), now),
    };
  });
}

export type FeedDetail = FeedRow & {
  how: string;
  polite: typeof POLITE;
  /** The last 7 night reads, newest first. */
  runs: RunView[];
  /** The followed companies (company feeds): open ads, when each last answered, and the problem in words. */
  companies: CompanyRow[];
};

export function feedDetail(db: Database, feed: string, now: Date): FeedDetail | null {
  const row = feedRows(db, now).find((r) => r.feed === feed);
  if (!row) return null;
  return { ...row, how: HOW[row.feed].how, polite: POLITE, runs: lastRuns(db, row.feed, 7).map(runView), companies: isCompanyFeed(row.feed) ? companyRows(db, resolveHome(db).scope, row.feed) : [] };
}

// ---- companies -----------------------------------------------------------------------------------------------------

export type CompanyRow = {
  id: number;
  name: string;
  feed: FeedId;
  feedName: string;
  slug: string;
  open: number;
  inScope: number;
  yourKind: number;
  /** When the company last answered (a 304 counts); null before it did. */
  lastAnswered: string | null;
  /** What went wrong at its last read, in words; null when nothing. */
  problem: string | null;
  /** The last read was cut at the page cap. */
  capped: boolean;
  /** Set when newMonday followed the company by itself: why, in words, and when. */
  addedBy: { note: string; at: string } | null;
};

/** The followed companies, problems first, then by open postings. */
export function companyRows(db: Database, scope: Scope, feed?: string, q = ""): CompanyRow[] {
  const counts = db
    .query(
      `SELECT feed, source, COUNT(*) AS open, COALESCE(SUM(${scopeSql(scope)}), 0) AS inScope, COALESCE(SUM(${scopeSql(scope)} AND prescore >= ${KIND_MIN}), 0) AS yourKind
       FROM postings WHERE closed_at IS NULL AND owner IS NULL AND source <> '' ${feed ? "AND feed = ?" : ""} GROUP BY feed, source`,
    )
    .all(...(feed ? [feed] : [])) as { feed: string; source: string; open: number; inScope: number; yourKind: number }[];
  const by = new Map(counts.map((c) => [`${c.feed}/${c.source}`, c]));
  // The newest read of each company, for the page cap.
  const last = new Map(
    (db.query(`SELECT cr.feed, cr.source, cr.truncated, cr.retries FROM company_runs cr WHERE cr.run = (SELECT MAX(run) FROM company_runs x WHERE x.feed = cr.feed AND x.source = cr.source) ${feed ? "AND cr.feed = ?" : ""}`).all(...(feed ? [feed] : [])) as { feed: string; source: string; truncated: number; retries: number }[]).map((r) => [`${r.feed}/${r.source}`, r]),
  );
  const added = addedBy(db);
  const like = `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = db
    .query(`SELECT id, name, feed, slug, last_ok AS lastOk, last_error AS lastError FROM companies WHERE 1 ${feed ? "AND feed = ?" : ""} ${q.trim() ? "AND name LIKE ? ESCAPE '\\'" : ""}`)
    .all(...(feed ? [feed] : []), ...(q.trim() ? [like] : [])) as { id: number; name: string; feed: FeedId; slug: string; lastOk: string | null; lastError: string | null }[];
  const out = rows.map((c): CompanyRow => {
    const k = by.get(`${c.feed}/${c.slug}`);
    const l = last.get(`${c.feed}/${c.slug}`);
    return {
      id: c.id,
      name: c.name,
      feed: c.feed,
      feedName: feedName(c.feed),
      slug: c.slug,
      open: k?.open ?? 0,
      inScope: k?.inScope ?? 0,
      yourKind: k?.yourKind ?? 0,
      lastAnswered: c.lastOk,
      problem: inWords(c.lastError, l?.retries ?? 0),
      capped: l?.truncated === 1,
      addedBy: added.get(`${c.feed}/${c.slug}`) ?? null,
    };
  });
  return out.sort((a, b) => Number(b.problem !== null) - Number(a.problem !== null) || Number(b.capped) - Number(a.capped) || b.open - a.open || a.name.localeCompare(b.name));
}

// ---- the overview --------------------------------------------------------------------------------------------------

/** `eu` is true when the city's country is in Europe, so the screen can keep the cities of a scope without a country list of its own. */
export type City = { city: string; cc: string; lat: number; lon: number; open: number; yourKind: number; km: number; eu: boolean };

/** Open postings per city (city level only), the biggest first. A posting that names two cities counts in both. */
export function cities(db: Database, limit = 2000): { cities: City[]; total: number } {
  const home = resolveHome(db);
  // The places of a posting are one JSON text that many postings share (every posting in Brno holds the same one), so count the texts
  // first and open each distinct one once: cheap on a large table.
  const rows = db
    .query(
      `SELECT json_extract(j.value, '$.city') AS city, json_extract(j.value, '$.cc') AS cc, json_extract(j.value, '$.lat') AS lat, json_extract(j.value, '$.lon') AS lon,
         SUM(g.open) AS open, SUM(g.kind) AS yourKind
       FROM (SELECT places, COUNT(*) AS open, SUM(prescore >= ${KIND_MIN}) AS kind FROM postings WHERE ${OPEN} AND places <> '[]' GROUP BY places) g, json_each(g.places) j
       WHERE json_extract(j.value, '$.lat') IS NOT NULL AND json_extract(j.value, '$.city') IS NOT NULL
       GROUP BY city, cc, lat, lon ORDER BY open DESC, city LIMIT ?`,
    )
    .all(limit) as { city: string; cc: string; lat: number; lon: number; open: number; yourKind: number }[];
  return { cities: rows.map((r) => ({ ...r, km: Math.round(km(home.lat, home.lon, r.lat, r.lon)), eu: EUROPE.has(r.cc) })), total: rows.reduce((t, r) => t + r.open, 0) };
}

/** How many open postings sit in each place class (the feeds' own). */
export function classCounts(db: Database): Record<PlaceClass, number> {
  const out = noClasses();
  for (const r of db.query(`SELECT scope_class AS cls, COUNT(*) AS n FROM postings WHERE ${OPEN} GROUP BY scope_class`).all() as { cls: string; n: number }[]) if (r.cls in out) out[r.cls as PlaceClass] = r.n;
  return out;
}

export function overview(db: Database, asked: string | null, now: Date) {
  const scope = scopeOf(db, asked);
  const home = resolveHome(db);
  const feeds = feedRows(db, now);
  const run = db.query("SELECT id, kind, started_at AS startedAt, finished_at AS finishedAt FROM ingest_runs WHERE kind = 'full' ORDER BY id DESC LIMIT 1").get() as { id: number; kind: string; startedAt: string; finishedAt: string | null } | null;
  const classes = classCounts(db);
  const map = cities(db);
  const all = funnels(db);
  return {
    home: { place: home.place, cc: home.cc, lat: home.lat, lon: home.lon, radiusKm: home.radiusKm ?? NEAR_KM, scope: home.scope, isDefault: home.isDefault },
    scope,
    header: {
      feeds: ADAPTERS.length,
      followed: n(db, "SELECT COUNT(*) AS n FROM companies"),
      open: Object.values(classes).reduce((t, v) => t + v, 0),
      lastRun: run ? { at: run.startedAt, finishedAt: run.finishedAt, tookMs: run.finishedAt ? Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : null } : null,
      failed: feeds.filter((f) => f.status === "bad").length,
      needLook: feeds.filter((f) => f.status === "warn").length,
      fresh: freshLine(db, now),
    },
    funnel: all[scope],
    funnels: all,
    nights: nightsOf(recentRuns(db, now), now),
    map: { cities: map.cities, placed: map.total, remote: classes.rok + classes.rno + classes.run, notRead: classes.unk, classes },
    /** Last night, feed by feed, problems first. */
    feeds: [...feeds].sort((a, b) => ORDER[a.status] - ORDER[b.status]),
    mcp: mcpView(db, now),
  };
}

// ---- postings ------------------------------------------------------------------------------------------------------

export type SourcePostingsQuery = { q: string; scope: Scope; feed: string | null; cls: string | null; place: string | null; after: string | null; limit: number };

const KNOWN_FEEDS = new Set<string>([...ADAPTERS.map((a) => a.feed), ...MCP_SITES.map((s) => s.feed)]);
const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The open postings the person may see (the feeds' and their own finds), best pre-score first, searchable by text, feed and class. `after` is the `next` of the previous page. */
export function sourcePostings(db: Database, p: SourcePostingsQuery) {
  const where = ["closed_at IS NULL", VISIBLE, scopeSql(p.scope)];
  const args: (string | number)[] = [];
  if (p.feed && KNOWN_FEEDS.has(p.feed)) {
    where.push("feed = ?");
    args.push(p.feed);
  }
  if (p.cls && (CLASSES as readonly string[]).includes(p.cls)) {
    where.push("scope_class = ?");
    args.push(p.cls);
  }
  const q = p.q.trim();
  if (q) {
    where.push("(title LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\')");
    args.push(like(q), like(q));
  }
  if (p.place) {
    where.push("(place_raw = ? OR EXISTS (SELECT 1 FROM json_each(postings.unread) u WHERE u.value = ?))");
    args.push(p.place, p.place);
  }
  const total = n(db, `SELECT COUNT(*) AS n FROM postings WHERE ${where.join(" AND ")}`, ...args);
  const m = p.after?.match(/^(\d+):(\d+)$/);
  if (m) {
    where.push("(prescore < ? OR (prescore = ? AND id < ?))");
    args.push(Number(m[1]), Number(m[1]), Number(m[2]));
  }
  const rows = db
    .query(
      `SELECT id, title, company, feed, url, posted_at AS postedAt, place_label AS place, scope_class AS cls, place_step AS step, prescore, first_seen AS firstSeen, last_seen AS lastSeen, ${placeColumns("postings")} FROM postings
       WHERE ${where.join(" AND ")} ORDER BY prescore DESC, id DESC LIMIT ?`,
    )
    .all(...args, p.limit + 1) as ({ id: number; feed: string; url: string; prescore: number } & PlaceRaw)[];
  const page = rows.slice(0, p.limit);
  const scores = new Map<number, { score: number; verdict: string }>();
  if (page.length) {
    for (const r of db.query(`SELECT posting, score, verdict FROM matches WHERE person = ? AND posting IN (${page.map(() => "?").join(",")})`).all(PERSON, ...page.map((r) => r.id)) as { posting: number; score: number; verdict: string }[]) scores.set(r.posting, r);
  }
  const last = page[page.length - 1];
  return {
    total,
    postings: page.map((r) => ({ ...withPlace(r), url: safeUrl(r.url), feedName: feedName(r.feed), golem: scores.get(r.id) ?? null })),
    next: rows.length > p.limit && last ? `${last.prescore}:${last.id}` : null,
  };
}

const STEP_NAMES: Record<PlaceStep, string> = { feed: "the feed's own fields", gazetteer: "the gazetteer", remote: "the remote wording", none: "nothing it knows" };

/** One posting's whole reasoning, or null when there is none visible to the person. */
export function postingReasoning(db: Database, id: number, now: Date) {
  const r = db.query(`SELECT * FROM postings WHERE id = ? AND ${VISIBLE}`).get(id) as Record<string, unknown> | null;
  if (!r) return null;
  const home = resolveHome(db);
  const places = JSON.parse(String(r["places"])) as Place[];
  const coords = places.filter((x): x is Place & { lat: number; lon: number } => x.lat !== null && x.lon !== null);
  const nearest = coords.length ? Math.min(...coords.map((x) => km(home.lat, home.lon, x.lat, x.lon))) : null;
  const why = explainPrescore(String(r["title"]), home.roles);
  const step = String(r["place_step"]) as PlaceStep | "";
  const match = db.query("SELECT score, verdict, scored_at AS scoredAt, state, profile_version <> (SELECT profile_version FROM people WHERE id = matches.person) AS stale FROM matches WHERE person = ? AND posting = ?").get(PERSON, id) as
    | { score: number; verdict: string; scoredAt: string; state: string; stale: number }
    | null;
  const dupes = db.query("SELECT feed, url, first_seen AS firstSeen, last_seen AS lastSeen FROM posting_dupes WHERE posting = ? ORDER BY first_seen, feed").all(id) as { feed: string; url: string; firstSeen: string; lastSeen: string }[];
  const also = db.query("SELECT source AS feed, seen_at AS seenAt FROM posting_sources WHERE person = ? AND posting = ? ORDER BY seen_at, source").all(PERSON, id) as { feed: string; seenAt: string }[];
  const prescore = Number(r["prescore"]);
  return {
    id,
    title: String(r["title"]),
    company: String(r["company"]),
    url: safeUrl(String(r["url"])),
    feed: String(r["feed"]),
    feedName: feedName(String(r["feed"])),
    /** Set for a find of a job site: it is the person's own. */
    own: r["owner"] !== null,
    postedAt: (r["posted_at"] as string | null) ?? null,
    place: {
      /** What the feed said, as it said it. */
      said: String(r["place_raw"]),
      remote: r["remote"] === null ? null : r["remote"] === 1,
      scopeHint: list(String(r["scope_hint"])),
      ccHint: (r["cc_hint"] as string | null) ?? null,
      /** What the reader made of it. */
      read: places,
      unread: list(String(r["unread"])),
      /** The reader step that decided the class: "feed", "gazetteer", "remote" or "none" ("" before the posting is classified again). */
      step,
      stepName: step ? STEP_NAMES[step] : null,
      cls: String(r["scope_class"]),
      label: String(r["place_label"]),
      /** Distance from home to the nearest place with coordinates. */
      km: nearest === null ? null : Math.round(nearest),
      home: { place: home.place, radiusKm: home.radiusKm ?? NEAR_KM },
    },
    prescore: { ...why, score: prescore, kindMin: KIND_MIN, candidate: prescore >= KIND_MIN },
    life: {
      firstSeen: String(r["first_seen"]),
      lastSeen: String(r["last_seen"]),
      closedAt: (r["closed_at"] as string | null) ?? null,
      open: r["closed_at"] === null,
      /** Reads in a row that answered without it; it closes at `closeAfter`. */
      missed: Number(r["missed"]),
      closeAfter: CLOSE_AFTER,
      ageHours: Math.max(0, Math.floor((+now - Date.parse(String(r["last_seen"]))) / HOUR)),
    },
    /** Copies dropped because this posting held the same company, title and place; and, for a find, the other sites that gave it. */
    duplicates: dupes.map((d) => ({ ...d, name: feedName(d.feed), url: safeUrl(d.url) })),
    alsoOn: also.map((a) => ({ ...a, name: feedName(a.feed) })),
    golem: match ? { score: match.score, verdict: match.verdict, scoredAt: match.scoredAt, state: match.state, stale: match.stale === 1 } : null,
  };
}

// ---- places not read -----------------------------------------------------------------------------------------------

export type Count = { text: string; n: number };

/** The place strings the reader could not place, and the remote ones that do not say who may apply, with how many postings each holds. */
export function placesNotRead(db: Database, o: { q?: string; limit?: number } = {}) {
  const limit = Math.min(500, Math.max(1, o.limit ?? 50));
  const q = (o.q ?? "").trim();
  const arg = q ? [like(q)] : [];
  const unreadWhere = `p.${OPEN} AND p.unread <> '[]'`;
  const unclearWhere = `${OPEN} AND scope_class = 'run' ${q ? "AND place_raw LIKE ? ESCAPE '\\'" : ""}`;
  return {
    unread: {
      distinct: n(db, `SELECT COUNT(DISTINCT j.value) AS n FROM postings p, json_each(p.unread) j WHERE ${unreadWhere}`),
      postings: n(db, `SELECT COUNT(*) AS n FROM postings p WHERE ${unreadWhere}`),
      strings: db
        .query(`SELECT j.value AS text, COUNT(*) AS n FROM postings p, json_each(p.unread) j WHERE ${unreadWhere} ${q ? "AND j.value LIKE ? ESCAPE '\\'" : ""} GROUP BY j.value ORDER BY n DESC, text LIMIT ?`)
        .all(...arg, limit) as Count[],
    },
    unclear: {
      distinct: n(db, `SELECT COUNT(DISTINCT place_raw) AS n FROM postings WHERE ${OPEN} AND scope_class = 'run'`),
      postings: n(db, `SELECT COUNT(*) AS n FROM postings WHERE ${OPEN} AND scope_class = 'run'`),
      strings: db
        .query(`SELECT COALESCE(NULLIF(place_raw, ''), '(no place given)') AS text, COUNT(*) AS n FROM postings WHERE ${unclearWhere} GROUP BY place_raw ORDER BY n DESC, text LIMIT ?`)
        .all(...arg, limit) as Count[],
    },
  };
}
