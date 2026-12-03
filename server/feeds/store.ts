import type { Database } from "bun:sqlite";
import { scopeHintOf } from "./adapters.ts";
import seed from "./data/companies.json";
import type { Person } from "./home.ts";
import { classifyVia, readPlaces, readText, stepOf, type Place, type PlaceStep, type StoredPlace } from "./places.ts";
import { streetAddressIn } from "../placing.ts";
import { noteFeedLogo } from "../logos.ts";
import { prescore } from "./prescore.ts";
import { settleRemote } from "./remoteWording.ts";
import type { FeedPosting, Followed } from "./types.ts";
import type { ValidatorStore } from "./http.ts";

/** Seed the followed companies with those that answered on 2026-11-29. Only into an empty table: the person's own list is never touched. */
export function seedCompanies(db: Database): number {
  const n = (db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n;
  if (n > 0) return 0;
  const ins = db.query("INSERT OR IGNORE INTO companies (name, feed, slug) VALUES (?, ?, ?)");
  db.transaction(() => {
    for (const c of seed as { name: string; feed: string; slug: string }[]) ins.run(c.name, c.feed, c.slug);
  })();
  return seed.length;
}

/** ETag and Last-Modified values kept in the database, so a second run asks "anything new?" and often hears 304. */
export function validatorStore(db: Database): ValidatorStore {
  return {
    get: (url) => {
      const r = db.query("SELECT etag, last_modified AS lastModified FROM http_cache WHERE url = ?").get(url) as
        | { etag: string | null; lastModified: string | null }
        | null;
      return r ?? undefined;
    },
    set: (url, v) => {
      db.query("INSERT OR REPLACE INTO http_cache (url, etag, last_modified) VALUES (?, ?, ?)").run(url, v.etag ?? null, v.lastModified ?? null);
    },
  };
}

export const lastRunId = (db: Database): number => (db.query("SELECT COALESCE(MAX(id), 0) AS n FROM ingest_runs").get() as { n: number }).n;

export const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
/** Company + title + place, lower-cased and stripped of punctuation: two feeds carrying one job give one key. */
export const dedupKey = (company: string, title: string, place: string): string => `${norm(company)}|${norm(title)}|${norm(place)}`;
/** The key's company and title part, for a `LIKE` over every place: a search may spell the place another way than the feed. It holds only letters, digits, spaces and "|", so nothing in it is a wildcard. */
export const dedupPrefix = (company: string, title: string): string => `${norm(company)}|${norm(title)}|%`;

export const stored = (p: Pick<FeedPosting, "place"> & { title?: string; text?: string }): { sp: StoredPlace; unread: string[]; fromFeed: boolean } => {
  const read = readPlaces(p.place);
  // Remote means fully remote (remoteWording.ts): a posting that asks for office days is stored as not remote.
  const remote = settleRemote({ flag: p.place.remote, place: p.place.text, title: p.title ?? "", text: p.text ?? "", hasCity: read.places.some((x) => x.city) });
  return {
    sp: { text: p.place.text, places: read.places, remote, scopeHint: scopeHintOf(p.place), ccHint: p.place.ccHint ?? null, title: p.title },
    unread: read.unread,
    fromFeed: read.fromFeed === true,
  };
};

/** Classify a place and name the reader step that decided it. */
export function classified(sp: StoredPlace, person: Person, fromFeed: boolean): { cls: string; label: string; step: PlaceStep } {
  const { cls, label, via } = classifyVia(sp, person);
  return { cls, label, step: stepOf(via, fromFeed) };
}

export type UpsertResult = "added" | "seen" | "duplicate";

/**
 * Keep one posting. De-duplication: by (feed, feed id) first, then by company + title + place against the other feeds.
 * A posting seen again gets its last_seen and run, and opens again if it had been closed.
 */
export function upsertPosting(db: Database, p: FeedPosting, source: string, run: number, now: string, person: Person): UpsertResult {
  const known = db.query("SELECT id, text FROM postings WHERE feed = ? AND feed_id = ?").get(p.feed, p.feedId) as { id: number; text: string } | null;
  // The description may have come from an earlier read or a detail call: it counts for the remote reading even when this list call has none.
  const { sp, unread, fromFeed } = stored({ ...p, text: p.text || known?.text || "" });
  const { cls, label, step } = classified(sp, person, fromFeed);
  const key = dedupKey(p.company, p.title, p.place.text);
  const address = (p.place.address?.trim() || streetAddressIn(p.place.text)).slice(0, 200);
  const refresh = { now, run };
  if (p.logo) noteFeedLogo(db, p.company, p.logo);

  const byId = known;
  if (byId) {
    db.query(
      `UPDATE postings SET title = ?, url = ?, posted_at = ?, place_raw = ?, places = ?, remote = ?, scope_hint = ?, cc_hint = ?, unread = ?,
         place_label = ?, scope_class = ?, place_step = ?, place_address = ?, prescore = ?, dedup_key = ?, last_seen = ?, last_run = ?, closed_at = NULL, missed = 0,
         remote_v = CASE WHEN title <> ? OR place_raw <> ? OR (? <> '' AND text <> ?) THEN 0 ELSE remote_v END,
         text = CASE WHEN ? <> '' THEN ? ELSE text END, text_from = CASE WHEN ? <> '' THEN 'list' ELSE text_from END WHERE id = ?`,
    ).run(p.title, p.url, p.postedAt, sp.text, JSON.stringify(sp.places), flag(sp.remote), JSON.stringify(sp.scopeHint), sp.ccHint, JSON.stringify(unread), label, cls, step, address, prescore(p.title, person.roles), key, refresh.now, refresh.run, p.title, sp.text, p.text ?? "", p.text ?? "", p.text ?? "", p.text ?? "", p.text ?? "", byId.id);
    return "seen";
  }
  const twin = db.query("SELECT id FROM postings WHERE dedup_key = ? AND feed <> ? AND owner IS NULL LIMIT 1").get(key, p.feed) as { id: number } | null;
  if (twin) {
    db.query("UPDATE postings SET last_seen = ?, last_run = ?, closed_at = NULL, missed = 0 WHERE id = ?").run(refresh.now, refresh.run, twin.id);
    db.query(
      `INSERT INTO posting_dupes (posting, feed, feed_id, url, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (posting, feed, feed_id) DO UPDATE SET url = excluded.url, last_seen = excluded.last_seen`,
    ).run(twin.id, p.feed, p.feedId, p.url, now, now);
    return "duplicate";
  }
  db.query(
    `INSERT INTO postings (feed, feed_id, source, company, title, url, posted_at, place_raw, places, remote, scope_hint, cc_hint, unread, place_label,
       scope_class, place_step, place_address, prescore, dedup_key, raw, first_seen, last_seen, last_run, text, text_from)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)
     ON CONFLICT (feed, url) DO UPDATE SET last_seen = excluded.last_seen, last_run = excluded.last_run, closed_at = NULL, missed = 0`,
  ).run(p.feed, p.feedId, source, p.company, p.title, p.url, p.postedAt, sp.text, JSON.stringify(sp.places), flag(sp.remote), JSON.stringify(sp.scopeHint), sp.ccHint, JSON.stringify(unread), label, cls, step, address, prescore(p.title, person.roles), key, now, now, run, p.text ?? "", p.text ? "list" : "");
  return "added";
}

export const flag = (b: boolean | null): number | null => (b === null ? null : b ? 1 : 0);

/** A 304 says nothing changed: what we hold from that source is still open. */
export function touchSource(db: Database, feed: string, source: string, run: number, now: string): void {
  db.query("UPDATE postings SET last_seen = ?, last_run = ?, missed = 0 WHERE feed = ? AND source = ? AND closed_at IS NULL").run(now, run, feed, source);
}

/** An ad closes after this many reads in a row that answered without it. One missing read can be a feed error. */
export const CLOSE_AFTER = 2;
/** A source that holds this many open ads and answers with none is doubted: the read does not count against its ads. */
export const EMPTY_DOUBT = 10;

/** How many open postings a source holds. Source null is the whole feed (a board). */
export function openCount(db: Database, feed: string, source: string | null): number {
  const where = source === null ? "feed = ?" : "feed = ? AND source = ?";
  const args = source === null ? [feed] : [feed, source];
  return (db.query(`SELECT COUNT(*) AS n FROM postings WHERE ${where} AND closed_at IS NULL`).get(...args) as { n: number }).n;
}

/**
 * A read of a source that answered in full (not a 304, not cut at a page cap, not an error): every open
 * posting it did not list in this run misses once, and one that missed twice in a row is closed. Closed,
 * never deleted. A posting seen resets its count in `upsertPosting`. Source null is the whole feed (a board).
 * Returns how many closed.
 */
export function markMissing(db: Database, feed: string, source: string | null, run: number, now: string): number {
  const where = source === null ? "feed = ?" : "feed = ? AND source = ?";
  const args = source === null ? [feed] : [feed, source];
  return db.transaction(() => {
    db.query(`UPDATE postings SET missed = missed + 1 WHERE ${where} AND closed_at IS NULL AND last_run <> ?`).run(...args, run);
    return db.query(`UPDATE postings SET closed_at = ? WHERE ${where} AND closed_at IS NULL AND missed >= ?`).run(now, ...args, CLOSE_AFTER).changes;
  })();
}

/** `L4` is the version of the label wording (4: remote means fully remote): change it and every label is made again. */
const signature = (p: Person) => `L4|${p.cc}|${p.lat}|${p.lon}|${p.roles.join(",")}|${p.radiusKm ?? ""}`;

/** Classify every posting again (class, label, pre-score) for the person's home and roles. Cheap: nothing is fetched. */
export function reclassifyAll(db: Database, person: Person, ids?: number[]): number {
  type Row = { id: number; title: string; place_raw: string; places: string; remote: number | null; scope_hint: string; cc_hint: string | null };
  const cols = "SELECT id, title, place_raw, places, remote, scope_hint, cc_hint FROM postings";
  const rows = (ids ? db.query(`${cols} WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) : db.query(cols).all()) as Row[];
  const upd = db.query("UPDATE postings SET place_label = ?, scope_class = ?, place_step = ?, prescore = ? WHERE id = ?");
  db.transaction(() => {
    for (const r of rows) {
      const sp: StoredPlace = {
        text: r.place_raw,
        places: JSON.parse(r.places) as Place[],
        remote: r.remote === null ? null : r.remote === 1,
        scopeHint: JSON.parse(r.scope_hint) as string[],
        ccHint: r.cc_hint,
        title: r.title,
      };
      // Whether the feed's own fields gave the places is not kept; places that its text does not read to the same result came from them.
      const fromFeed = sp.places.length > 0 && JSON.stringify(readText(sp.text).places) !== JSON.stringify(sp.places);
      const { cls, label, step } = classified(sp, person, fromFeed);
      upd.run(label, cls, step, prescore(r.title, person.roles), r.id);
    }
  })();
  return rows.length;
}

/** If the home, the country or the wanted roles changed since the last classification, classify all again. */
export function syncHome(db: Database, person: Person): boolean {
  const sig = signature(person);
  const old = db.query("SELECT value FROM meta WHERE key = 'home'").get() as { value: string } | null;
  if (old?.value === sig) return false;
  reclassifyAll(db, person);
  db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('home', ?)").run(sig);
  return true;
}

export type CompanyRow = Followed & { id: number; feed: string };
