import type { Database } from "bun:sqlite";
import { ADAPTERS } from "./adapters.ts";
import { freshLine, health } from "./fresh.ts";
import { isScope, resolveHome, scopeSql, type Scope } from "./home.ts";
import { NEAR_KM } from "./places.ts";
import { KIND_MIN, STRONG_MIN } from "./prescore.ts";
import { mcpView } from "../mcp.ts";
import type { FeedId } from "./types.ts";

const n = (db: Database, sql: string, ...args: (string | number)[]): number => (db.query(sql).get(...args) as { n: number }).n;
/** The feeds' own postings: a person's finds (owner set) are not part of what the feeds hold. */
const OPEN = "closed_at IS NULL AND owner IS NULL";

/** The scope asked for, else the person's own. */
export const scopeOf = (db: Database, asked: string | null): Scope => (isScope(asked) ? asked : resolveHome(db).scope);

export type Funnel = { read: number; inScope: number; yourKind: number; strong: number };

export function funnel(db: Database, scope: Scope): Funnel {
  const inScope = scopeSql(scope);
  // One pass over the open postings.
  const r = db
    .query(
      `SELECT COUNT(*) AS read, COALESCE(SUM(${inScope}), 0) AS inScope, COALESCE(SUM(${inScope} AND prescore >= ${KIND_MIN}), 0) AS yourKind, COALESCE(SUM(${inScope} AND prescore >= ${STRONG_MIN}), 0) AS strong
       FROM postings WHERE ${OPEN}`,
    )
    .get() as Funnel;
  return { read: r.read, inScope: r.inScope, yourKind: r.yourKind, strong: r.strong };
}

type Count = { text: string; n: number };

export function sources(db: Database, asked: string | null, now: Date = new Date()) {
  const scope = scopeOf(db, asked);
  const person = resolveHome(db);
  const byClass = db
    .query(`SELECT feed, scope_class AS cls, COUNT(*) AS n, COUNT(DISTINCT source) AS cos FROM postings WHERE ${OPEN} GROUP BY feed, scope_class`)
    .all() as { feed: string; cls: string; n: number; cos: number }[];
  const sourcesOf = db.query(`SELECT feed, COUNT(DISTINCT source) AS cos FROM postings WHERE ${OPEN} AND source <> '' GROUP BY feed`).all() as { feed: string; cos: number }[];
  const followed = db.query("SELECT feed, COUNT(*) AS n FROM companies GROUP BY feed").all() as { feed: string; n: number }[];
  const lastRun = db.query("SELECT id, started_at AS startedAt, finished_at AS finishedAt FROM ingest_runs ORDER BY id DESC LIMIT 1").get() as { id: number; startedAt: string; finishedAt: string | null } | null;
  const runs = lastRun
    ? (db.query("SELECT feed, asked, answered, postings, added, duplicates, error FROM feed_runs WHERE run = ?").all(lastRun.id) as {
        feed: string; asked: number; answered: number; postings: number; added: number; duplicates: number; error: string | null;
      }[])
    : [];
  const fresh = health(db, now);
  const feeds = ADAPTERS.map((a) => {
    const row = { feed: a.feed as FeedId, name: a.name, group: a.group, companies: 0, followed: 0, read: 0, near: 0, rok: 0, cz: 0, eu: 0, run: 0, rno: 0, world: 0, unk: 0 };
    for (const c of byClass.filter((x) => x.feed === a.feed)) {
      row.read += c.n;
      if (c.cls in row) (row as unknown as Record<string, number>)[c.cls] = c.n;
    }
    row.companies = sourcesOf.find((x) => x.feed === a.feed)?.cos ?? 0;
    row.followed = followed.find((x) => x.feed === a.feed)?.n ?? 0;
    const { lastGoodAt, ageHours, added, closed, warning } = fresh.find((x) => x.feed === a.feed) as ReturnType<typeof health>[number];
    return { ...row, lastGoodAt, ageHours, added, closed, warning, lastRun: runs.find((r) => r.feed === a.feed) ?? null };
  });
  const unreadRows = db
    .query(`SELECT j.value AS text, COUNT(*) AS n FROM postings p, json_each(p.unread) j WHERE p.${OPEN} GROUP BY j.value ORDER BY n DESC, text LIMIT 14`)
    .all() as Count[];
  const unread = {
    distinct: n(db, `SELECT COUNT(DISTINCT j.value) AS n FROM postings p, json_each(p.unread) j WHERE p.${OPEN}`),
    postings: n(db, `SELECT COUNT(*) AS n FROM postings WHERE ${OPEN} AND unread <> '[]'`),
    examples: unreadRows,
  };
  const unclear = {
    postings: n(db, `SELECT COUNT(*) AS n FROM postings WHERE ${OPEN} AND scope_class = 'run'`),
    examples: db
      .query(`SELECT COALESCE(NULLIF(place_raw, ''), '(no place given)') AS text, COUNT(*) AS n FROM postings WHERE ${OPEN} AND scope_class = 'run' GROUP BY text ORDER BY n DESC, text LIMIT 8`)
      .all() as Count[],
  };
  return {
    home: { place: person.place, cc: person.cc, scope: person.scope, radiusKm: person.radiusKm ?? NEAR_KM, isDefault: person.isDefault },
    scope,
    funnel: funnel(db, scope),
    feeds,
    unread,
    unclear,
    lastRun,
    fresh: freshLine(db, now),
    companies: n(db, "SELECT COUNT(*) AS n FROM companies"),
    mcp: mcpView(db, now),
  };
}

export type PostingsQuery = { q: string; scope: Scope; feed: string | null; after: string | null; limit: number };

/** The raw postings, best pre-score first. `after` is the `next` of the previous page. */
export function postings(db: Database, p: PostingsQuery) {
  const where = [OPEN, scopeSql(p.scope)];
  const args: (string | number)[] = [];
  if (p.feed && ADAPTERS.some((a) => a.feed === p.feed)) {
    where.push("feed = ?");
    args.push(p.feed);
  }
  const q = p.q.trim();
  if (q) {
    where.push("(title LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\')");
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    args.push(like, like);
  }
  const total = n(db, `SELECT COUNT(*) AS n FROM postings WHERE ${where.join(" AND ")}`, ...args);
  const m = p.after?.match(/^(\d+):(\d+)$/);
  if (m) {
    where.push("(prescore < ? OR (prescore = ? AND id < ?))");
    args.push(Number(m[1]), Number(m[1]), Number(m[2]));
  }
  const rows = db
    .query(
      `SELECT id, title, company, feed, url, posted_at AS postedAt, place_label AS place, scope_class AS cls, prescore FROM postings
       WHERE ${where.join(" AND ")} ORDER BY prescore DESC, id DESC LIMIT ?`,
    )
    .all(...args, p.limit + 1) as { id: number; prescore: number }[];
  const page = rows.slice(0, p.limit);
  const last = page[page.length - 1];
  return { total, postings: page, next: rows.length > p.limit && last ? `${last.prescore}:${last.id}` : null };
}

export function companies(db: Database) {
  return db
    .query(
      `SELECT c.id, c.name, c.feed, c.slug, c.last_ok AS lastOk, c.last_error AS lastError,
         (SELECT COUNT(*) FROM postings p WHERE p.feed = c.feed AND p.source = c.slug AND p.closed_at IS NULL) AS open
       FROM companies c ORDER BY c.name COLLATE NOCASE`,
    )
    .all();
}
