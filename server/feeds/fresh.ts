import type { Database } from "bun:sqlite";
import { ADAPTERS } from "./adapters.ts";
import type { FeedId } from "./types.ts";

/** A source that answered nothing this many nights in a row gets a warning. */
export const FAILED_NIGHTS = 3;
/** "Used to return many": some earlier read gave at least this many ads. */
export const MANY = 10;
/** A last good read older than this is stale. */
export const STALE_HOURS = 30;

export type Health = {
  feed: FeedId;
  /** The end of the last read that was answered, or null when none was. */
  lastGoodAt: string | null;
  /** Whole hours since then. */
  ageHours: number | null;
  /** Ads first seen and ads closed since the last night read began. */
  added: number;
  closed: number;
  /** One short line, or null when the source is fine. */
  warning: string | null;
};

type Read = { asked: number; answered: number; unchanged: number; postings: number; error: string | null; at: string; kind: string };

const HOUR = 3_600_000;

/** What the person is told about each source: how old its data is, what changed, and whether something is wrong. */
export function health(db: Database, now: Date): Health[] {
  const night = db.query("SELECT started_at AS at FROM ingest_runs WHERE kind = 'full' ORDER BY id DESC LIMIT 1").get() as { at: string } | null;
  const since = night?.at ?? new Date(+now - 24 * HOUR).toISOString();
  return ADAPTERS.map((a) => {
    const reads = db
      .query(
        `SELECT f.asked, f.answered, f.unchanged, f.postings, f.error, COALESCE(r.finished_at, r.started_at) AS at, r.kind
         FROM feed_runs f JOIN ingest_runs r ON r.id = f.run WHERE f.feed = ? AND f.asked > 0 ORDER BY f.run DESC LIMIT 60`,
      )
      .all(a.feed) as Read[];
    const good = reads.find((r) => r.answered > 0);
    const count = (col: "first_seen" | "closed_at"): number => (db.query(`SELECT COUNT(*) AS n FROM postings WHERE feed = ? AND ${col} >= ?`).get(a.feed, since) as { n: number }).n;
    return { feed: a.feed, lastGoodAt: good?.at ?? null, ageHours: good ? Math.max(0, Math.floor((+now - Date.parse(good.at)) / HOUR)) : null, added: count("first_seen"), closed: count("closed_at"), warning: warning(reads) };
  });
}

/** A warning for a source that failed three nights in a row, or that answered with no ads after it used to give many. */
export function warning(reads: Read[]): string | null {
  const nights = reads.filter((r) => r.kind === "full").slice(0, FAILED_NIGHTS);
  if (nights.length === FAILED_NIGHTS && nights.every((r) => r.answered === 0)) {
    return `failed ${FAILED_NIGHTS} nights in a row${nights[0]?.error ? `: ${nights[0].error}` : ""}`;
  }
  const last = reads[0];
  if (last && last.answered > 0 && last.postings === 0 && last.unchanged === 0) {
    const most = Math.max(0, ...reads.slice(1).map((r) => r.postings));
    if (most >= MANY) return `returned no ads, and it used to return ${most}`;
  }
  return null;
}

/** One line on how fresh the data is, for the top of the brief. */
export function freshLine(db: Database, now: Date): string {
  const read = health(db, now).filter((h) => h.lastGoodAt !== null);
  if (read.length === 0) return "No feed has been read yet.";
  const stale = read.filter((h) => (h.ageHours ?? 0) >= STALE_HOURS);
  const warned = read.filter((h) => h.warning !== null).length;
  const newest = Math.min(...read.map((h) => h.ageHours ?? 0));
  const oldest = Math.max(...read.map((h) => h.ageHours ?? 0));
  const age = (h: number): string => (h < 1 ? "under an hour" : h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`);
  const tail = warned ? `; ${warned} ${warned === 1 ? "source needs" : "sources need"} a look on Sources` : "";
  if (stale.length) return `${stale.length} of ${read.length} sources are older than ${STALE_HOURS} hours (the oldest ${age(oldest)})${tail}.`;
  return `Data is fresh: ${read.length} ${read.length === 1 ? "source" : "sources"} read, the newest ${age(newest)} ago, the oldest ${age(oldest)} ago${tail}.`;
}
