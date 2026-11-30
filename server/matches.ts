import type { Database } from "bun:sqlite";
import { Refused, create, dayOf } from "./applications.ts";
import { resolveHome, scopeSql, type Scope } from "./feeds/home.ts";
import { KIND_MIN } from "./feeds/prescore.ts";
import { readJudged, type Judged } from "./judging.ts";
import { alsoFound, feedName } from "./mcp.ts";
import { placeColumns, withPlace, type PlaceOut, type PlaceRaw } from "./placing.ts";
import { PERSON } from "./profile.ts";

export const VERDICTS = ["strong", "maybe", "skip"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const isVerdict = (v: unknown): v is Verdict => VERDICTS.includes(v as Verdict);

/** The biggest batch a person can ask for, and the usual one. The cost is in their hands. */
export const MAX_BATCH = 30;
export const DEFAULT_BATCH = 10;

/** The verdict golem's workflow defines for a score: strong from 70, maybe from 40, else skip. */
export const verdictOf = (score: number): Verdict => (score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip");

export type MatchRow = {
  posting: number;
  title: string;
  company: string;
  place: string;
  cls: string;
  url: string | null;
  postedAt: string | null;
  /** Whole days since the posting's date; null when the feed gave none. */
  ageDays: number | null;
  /** Where the ad came from: a feed's id or a job site's ("mcp:startupjobs"), and its name. */
  source: string;
  sourceName: string;
  /** Other sources that gave this person the same ad (the first row stays; the second source is added here). */
  alsoOn: { feed: string; name: string }[];
  prescore: number;
  score: number;
  verdict: Verdict;
  /** Scored against an older version of the profile. */
  stale: boolean;
  /** How it was scored: "new" is five judgments with evidence, "old" the one number with two lists (old matches stay as they are until scored again). */
  scoring: "old" | "new";
  state: "new" | "moved" | "dismissed";
  /** False when no text could be had and the score rests on title, company and place. */
  hadText: boolean;
  scoredAt: string;
  /** When newmonday first saw the ad. */
  firstSeen: string;
  /** First seen today, local time. */
  newToday: boolean;
  /** The person has opened the match. A strong match that is not seen yet gets a blue dot. */
  seen: boolean;
  /** golem's first reason, for the list row; empty when it gave none. */
  firstReason: string;
} & PlaceOut;

/** `adClosed`: the feed does not list the ad any more (a posting added by hand is never closed). */
/** `judged` holds the requirements, the five judgments and the notes of a "new" score; null for an "old" one. */
export type MatchDetail = MatchRow & { reasons: string[]; gaps: string[]; text: string; adClosed: boolean; judged: Judged | null };

export type Candidate = { posting: number; title: string; company: string; place: string; cls: string; url: string | null; postedAt: string | null; ageDays: number | null; source: string; sourceName: string; alsoOn: { feed: string; name: string }[]; prescore: number; stale: boolean };

/** What a person may see of a posting: the shared ones (feeds) and their own finds. Never another person's. */
const VISIBLE = `(p.owner IS NULL OR p.owner = ${PERSON})`;

const safeUrl = (u: string): string | null => (/^https?:\/\/\S+$/.test(u) ? u : null);

const ageOf = (postedAt: string | null, now: Date): number | null => {
  const t = postedAt ? Date.parse(postedAt) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((+now - t) / 86_400_000)) : null;
};

const list = (v: string): string[] => {
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
};

const COLUMNS = `m.posting, p.title, p.company, p.place_label AS place, p.scope_class AS cls, p.url, p.posted_at AS postedAt, p.feed AS source, p.prescore, p.first_seen AS firstSeen,
  m.score, m.verdict, m.scoring, m.state, m.had_text AS hadText, m.scored_at AS scoredAt, m.seen_at IS NOT NULL AS seen, m.reasons,
  m.profile_version <> (SELECT profile_version FROM people WHERE id = m.person) AS stale, ${placeColumns("p")}`;
const FROM = "FROM matches m JOIN postings p ON p.id = m.posting WHERE m.person = ? AND p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = m.person)";

type Raw = Omit<MatchRow, "ageDays" | "url" | "stale" | "hadText" | "newToday" | "sourceName" | "alsoOn" | "seen" | "firstReason" | keyof PlaceOut> & PlaceRaw & { url: string; stale: number; hadText: number; seen: number; reasons: string };

const shape = (raw: Raw, now: Date, also: Map<number, { feed: string; name: string }[]>): MatchRow => {
  const { reasons, ...r } = raw;
  return { ...withPlace(r), url: safeUrl(r.url), ageDays: ageOf(r.postedAt, now), stale: r.stale === 1, hadText: r.hadText === 1, seen: r.seen === 1, firstReason: list(reasons)[0]?.trim() ?? "", newToday: dayOf(new Date(r.firstSeen)) === dayOf(now), sourceName: feedName(r.source), alsoOn: also.get(r.posting) ?? [] };
};

export type Counts = { all: number; strong: number; maybe: number; skip: number; dismissed: number; stale: number; waiting: number };

export type MatchList = { scope: Scope; matches: MatchRow[]; counts: Counts; candidates: Candidate[] };

export type Sort = "score" | "new";
export const isSort = (v: unknown): v is Sort => v === "score" || v === "new";

/** The matches in a scope, best score first (or the ads seen most recently first, with `sort: "new"`); `dismissed` shows the ones the person sent away instead of the live ones. */
export function listMatches(db: Database, q: { scope: Scope; verdict: Verdict | null; dismissed: boolean; sort?: Sort }, now: Date): MatchList {
  const inScope = `AND ${scopeSql(q.scope, "p.scope_class")}`;
  const n = (where: string): number => (db.query(`SELECT COUNT(*) AS n ${FROM} ${inScope} ${where}`).get(PERSON) as { n: number }).n;
  const counts: Counts = {
    all: n("AND m.state = 'new'"),
    strong: n("AND m.state = 'new' AND m.verdict = 'strong'"),
    maybe: n("AND m.state = 'new' AND m.verdict = 'maybe'"),
    skip: n("AND m.state = 'new' AND m.verdict = 'skip'"),
    dismissed: n("AND m.state = 'dismissed'"),
    stale: n("AND m.state = 'new' AND m.profile_version <> (SELECT profile_version FROM people WHERE id = m.person)"),
    waiting: 0,
  };
  const where = [q.dismissed ? "m.state = 'dismissed'" : "m.state = 'new'"];
  const args: string[] = [];
  if (q.verdict && !q.dismissed) {
    where.push("m.verdict = ?");
    args.push(q.verdict);
  }
  const rows = db.query(`SELECT ${COLUMNS} ${FROM} ${inScope} AND ${where.join(" AND ")} ORDER BY ${q.sort === "new" ? "p.first_seen DESC, m.score DESC" : "m.score DESC, p.prescore DESC"}, m.posting DESC LIMIT 300`).all(PERSON, ...args) as Raw[];
  const waiting = candidates(db, { scope: q.scope, limit: MAX_BATCH });
  counts.waiting = waitingCount(db, q.scope);
  const also = alsoFound(db, [...rows.map((r) => r.posting), ...waiting.map((c) => c.id)]);
  return { scope: q.scope, matches: rows.map((r) => shape(r, now, also)), counts, candidates: waiting.map((c) => ({ posting: c.id, title: c.title, company: c.company, place: c.place, cls: c.cls, url: safeUrl(c.url), postedAt: c.postedAt, ageDays: ageOf(c.postedAt, now), source: c.feed, sourceName: feedName(c.feed), alsoOn: also.get(c.id) ?? [], prescore: c.prescore, stale: c.stale })) };
}

/** One match with its reasons, gaps and text. An ad the feed has closed since still opens, marked `adClosed`: a brief or an open page may name it. */
export function matchDetail(db: Database, posting: number, now: Date): MatchDetail {
  const r = db
    .query(`SELECT ${COLUMNS}, m.gaps, m.judged, p.text, p.closed_at IS NOT NULL AND p.feed <> 'manual' AS adClosed
      FROM matches m JOIN postings p ON p.id = m.posting WHERE m.person = ? AND (p.owner IS NULL OR p.owner = m.person) AND m.posting = ?`)
    .get(PERSON, posting) as (Raw & { gaps: string; text: string; adClosed: number; judged: string }) | null;
  if (!r) throw new Refused("no such match", 404);
  const { gaps, text, adClosed, judged, ...row } = r;
  return { ...shape(row, now, alsoFound(db, [posting])), reasons: list(r.reasons), gaps: list(gaps), text, adClosed: adClosed === 1, judged: judgedOf(judged) };
}

/** A posting as the feed gave it: what the drawer of a posting that has no score yet shows. The text is data, never read as anything else. */
export type PostingDetail = { id: number; title: string; company: string; place: string; url: string | null; postedAt: string | null; ageDays: number | null; sourceName: string; text: string; remote: boolean; scored: boolean; /** Sent away with "Not for me" while it had no score. */ dismissed: boolean };

/** One open or closed posting a person may see (the shared ones and their own), with or without a score. */
export function postingDetail(db: Database, id: number, now: Date): PostingDetail {
  const r = db
    .query(`SELECT p.id, p.title, p.company, p.place_label AS place, p.url, p.posted_at AS postedAt, p.feed, p.text, p.remote,
      EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.person = ${PERSON}) AS scored,
      EXISTS (SELECT 1 FROM posting_dismissals d WHERE d.posting = p.id AND d.person = ${PERSON}) AS dismissed
      FROM postings p WHERE p.id = ? AND (p.owner IS NULL OR p.owner = ${PERSON})`)
    .get(id) as { id: number; title: string; company: string; place: string; url: string; postedAt: string | null; feed: string; text: string; remote: number | null; scored: number; dismissed: number } | null;
  if (!r) throw new Refused("no such posting", 404);
  return { id: r.id, title: r.title, company: r.company, place: r.place, url: safeUrl(r.url ?? ""), postedAt: r.postedAt, ageDays: ageOf(r.postedAt, now), sourceName: feedName(r.feed), text: r.text ?? "", remote: r.remote === 1, scored: r.scored === 1, dismissed: r.dismissed === 1 };
}

/** The stored judgments of a "new" score; null when there are none or they do not read. */
function judgedOf(stored: string): Judged | null {
  try {
    const raw: unknown = JSON.parse(stored);
    return typeof raw === "object" && raw !== null ? readJudged(raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The person has opened a match: its blue dot goes. Opening it again changes nothing. */
export function markSeen(db: Database, posting: number, now: Date): void {
  const r = db.query("UPDATE matches SET seen_at = COALESCE(seen_at, ?) WHERE person = ? AND posting = ?").run(now.toISOString(), PERSON, posting);
  if (!r.changes) throw new Refused("no such match", 404);
}

/** What a scoring run needs from a posting. */
export type Pick = { id: number; title: string; company: string; place: string; cls: string; url: string; postedAt: string | null; prescore: number; feed: string; feedId: string; source: string; text: string; stale: boolean };

/** `again`: "score again" on one posting. That one may be on the board (a posting taken there unscored can be scored later) or sent away (it is scored and stays sent away). */
const notYet = (again: boolean) => `(m.id IS NULL OR (m.state = 'new' AND (m.profile_version <> (SELECT profile_version FROM people WHERE id = ${PERSON})${again ? " OR m.scoring = 'old'" : ""})))
${again ? "" : `
  AND NOT EXISTS (SELECT 1 FROM posting_dismissals d WHERE d.posting = p.id AND d.person = ${PERSON})
  AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.posting = p.id)`}`;
const NOT_YET = notYet(false);

/**
 * Open postings in the scope whose title says "your kind", best pre-score first, that have no score against
 * the current profile, were not sent away and are not on the board. A stale score makes a posting a
 * candidate again; an old-kind score does not, except when `only` names the posting ("score again"). `only` names one posting: it is taken whatever its scope or pre-score. `ids` names the postings to take (an area's best, in that order), whatever their scope or pre-score.
 */
export function candidates(db: Database, o: { scope: Scope; limit: number; only?: number; ids?: number[] }): Pick[] {
  const ids = o.ids?.filter((n) => Number.isInteger(n));
  const where = ids ? [`p.id IN (${ids.join(",") || "NULL"})`] : o.only === undefined ? [scopeSql(o.scope, "p.scope_class"), `p.prescore >= ${KIND_MIN}`] : ["p.id = ?"];
  const rows = db
    .query(
      `SELECT p.id, p.title, p.company, p.place_label AS place, p.scope_class AS cls, p.url, p.posted_at AS postedAt, p.prescore, p.feed, p.feed_id AS feedId, p.source, p.text,
         m.id IS NOT NULL AS stale
       FROM postings p LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON}
       WHERE p.closed_at IS NULL AND ${VISIBLE} AND ${where.join(" AND ")} AND ${notYet(o.only !== undefined)}
       ORDER BY p.prescore DESC, p.id DESC LIMIT ?`,
    )
    .all(...(o.only === undefined || ids ? [] : [o.only]), o.limit) as (Omit<Pick, "stale" | "feedId"> & { feedId: string | null; stale: number })[];
  const out = rows.map((r) => ({ ...r, feedId: r.feedId ?? "", stale: r.stale === 1 }));
  return ids ? out.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : out;
}

/** The postings `candidates` would pick from (in the scope, of the person's kind, not scored yet): id, place class and quick estimate, newest first. */
export function pool(db: Database, scope: Scope): { id: number; cls: string; estimate: number }[] {
  return db
    .query(
      `SELECT p.id, p.scope_class AS cls, COALESCE(p.estimate, 0) AS estimate FROM postings p LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON}
       WHERE p.closed_at IS NULL AND ${VISIBLE} AND ${scopeSql(scope, "p.scope_class")} AND p.prescore >= ${KIND_MIN} AND ${NOT_YET} ORDER BY p.id DESC`,
    )
    .all() as { id: number; cls: string; estimate: number }[];
}

function waitingCount(db: Database, scope: Scope): number {
  const sql = `SELECT COUNT(*) AS n FROM postings p LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON}
    WHERE p.closed_at IS NULL AND ${VISIBLE} AND ${scopeSql(scope, "p.scope_class")} AND p.prescore >= ${KIND_MIN} AND ${NOT_YET}`;
  return (db.query(sql).get() as { n: number }).n;
}

/**
 * The funnel behind a run's picking stage, for the postings with no score against the current profile (and not on the board):
 * all of them, those in the scope, those whose title says "your kind".
 */
export function funnelCounts(db: Database, scope: Scope): { fresh: number; inScope: number; yourKind: number } {
  const n = (extra: string): number =>
    (db.query(`SELECT COUNT(*) AS n FROM postings p LEFT JOIN matches m ON m.posting = p.id AND m.person = ${PERSON} WHERE p.closed_at IS NULL AND ${VISIBLE} AND ${NOT_YET}${extra}`).get() as { n: number }).n;
  return { fresh: n(""), inScope: n(` AND ${scopeSql(scope, "p.scope_class")}`), yourKind: n(` AND ${scopeSql(scope, "p.scope_class")} AND p.prescore >= ${KIND_MIN}`) };
}

/** A posting the person may see, scored or not; a refusal when there is none. */
const seeable = (db: Database, posting: number): boolean => db.query(`SELECT 1 FROM postings p WHERE p.id = ? AND ${VISIBLE}`).get(posting) !== null;

/** Put the posting on the board at "saved" and take it off the list. A posting already on the board is not added twice. One with no score goes there too (it can be scored later). */
export function toPipeline(db: Database, posting: number, now: Date): void {
  db.transaction(() => {
    const scored = db.query("SELECT 1 FROM matches WHERE person = ? AND posting = ?").get(PERSON, posting) !== null;
    if (!scored && !seeable(db, posting)) throw new Refused("no such match", 404);
    try {
      create(db, { posting, stage: "saved" }, now);
    } catch (e) {
      if (!(e instanceof Refused && e.status === 409)) throw e;
    }
    db.query("UPDATE matches SET state = 'moved' WHERE person = ? AND posting = ?").run(PERSON, posting);
    db.query("DELETE FROM posting_dismissals WHERE person = ? AND posting = ?").run(PERSON, posting);
  })();
}

/** "Not for me" hides a posting; `undo` brings it back. A posting with no score is marked in `posting_dismissals`, one with a score keeps the state on its match. */
export function dismiss(db: Database, posting: number, undo: boolean): void {
  db.transaction(() => {
    const has = db.query("SELECT 1 FROM matches WHERE person = ? AND posting = ?").get(PERSON, posting) !== null;
    if (!has && !seeable(db, posting)) throw new Refused("no such match", 404);
    if (has) db.query("UPDATE matches SET state = ? WHERE person = ? AND posting = ? AND state <> 'moved'").run(undo ? "new" : "dismissed", PERSON, posting);
    if (undo) db.query("DELETE FROM posting_dismissals WHERE person = ? AND posting = ?").run(PERSON, posting);
    else if (!has && !db.query("SELECT 1 FROM applications WHERE posting = ?").get(posting)) db.query("INSERT OR IGNORE INTO posting_dismissals (person, posting, at) VALUES (?, ?, ?)").run(PERSON, posting, new Date().toISOString());
  })();
}

export const personScope = (db: Database): Scope => resolveHome(db).scope;
