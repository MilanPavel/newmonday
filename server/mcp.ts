import type { Database } from "bun:sqlite";
import { dayOf, Refused } from "./applications.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import { SCOPE_CLASSES, type Person } from "./feeds/home.ts";
import { KIND_MIN, prescore } from "./feeds/prescore.ts";
import { classified, dedupKey, dedupPrefix, flag, stored } from "./feeds/store.ts";
import { MAX_TEXT, toPlainText } from "./feeds/text.ts";
import { stripContacts } from "./golem/strip.ts";
import { ensurePerson, PERSON } from "./profile.ts";
import { researcherState, type ResearcherState } from "./researcher.ts";

/**
 * The job sites golem searches over MCP. `feed` is what a find's `postings.feed` holds. `name` is the credit: it is what a find shows as its source.
 * - `defaultOn`: whether the site is searched before the person has touched its switch. The two Czech sites are; the remote boards are not.
 * - `remote`: a board of remote jobs only; its finds are stored as remote, whatever their place text says (the text then says who may apply).
 * - `everyMinutes`: the least time between two searches of the site (its own rule), counted from the start of the last search that reached it.
 */
export type McpSite = { id: string; feed: string; name: string; url: string; defaultOn: boolean; remote: boolean; everyMinutes?: number };
export const MCP_SITES: readonly McpSite[] = [
  { id: "startupjobs", feed: "mcp:startupjobs", name: "StartupJobs.cz", url: "https://www.startupjobs.cz", defaultOn: true, remote: false },
  { id: "hitprace", feed: "mcp:hitprace", name: "Hitprace.cz", url: "https://www.hitprace.cz", defaultOn: true, remote: false },
  { id: "jobicy", feed: "mcp:jobicy", name: "Jobicy", url: "https://jobicy.com", defaultOn: false, remote: true, everyMinutes: 60 },
  { id: "himalayas", feed: "mcp:himalayas", name: "Himalayas", url: "https://himalayas.app", defaultOn: false, remote: true },
];

/** Searches a site is asked a day (the night's and "Search more sources" together): the usual number and the most. It is also what one `mcp_scout` run takes. */
export const DEFAULT_SEARCHES = 6;
export const MAX_SEARCHES = 6;
/** Ads read in full on one site in one run (the workflow's own limit). Only a read ad comes back with its text. */
export const READS = 5;
/** A find that its site has not returned for this many days is deleted. */
export const FIND_DAYS = 30;

/** SQL for "a posting this person may see": a feed's (shared) or their own find. A posting of another owner is answered like a missing one. */
export const MINE = `(owner IS NULL OR owner = ${PERSON})`;

export const siteOfId = (id: string): McpSite | undefined => MCP_SITES.find((s) => s.id === id);

/** What the person sees for a posting's source: a feed's name or a site's. */
export const feedName = (feed: string): string => MCP_SITES.find((s) => s.feed === feed)?.name ?? ADAPTERS.find((a) => a.feed === feed)?.name ?? feed;

export type SiteState = "waiting" | "running" | "done" | "skipped" | "failed";
/** What one site did in one search: tried (done, failed) or not tried (skipped, with the reason). */
export type SiteRun = {
  site: string;
  name: string;
  status: SiteState;
  searches: number;
  /** Ads the site listed, ads read with text, new finds kept, ads a feed or another site held already, ads left out (place, kind) or not ours. */
  found: number;
  read: number;
  added: number;
  duplicates: number;
  dropped: number;
  reason: string;
  /** True when the daily cap stopped it. */
  capped: boolean;
  /** True when the site's own rule of time between searches (`everyMinutes`) stopped it; `reason` says so. Absent otherwise. */
  paused?: boolean;
};

export const emptyRun = (s: McpSite, status: SiteState = "waiting", reason = ""): SiteRun => ({ site: s.id, name: s.name, status, searches: 0, found: 0, read: 0, added: 0, duplicates: 0, dropped: 0, reason, capped: false });

/** One ad as `mcp_scout` returns it, checked. */
export type Found = { id: string; title: string; company: string; link: string; place: string; text: string; source: string; posted: string | null };

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** The postings of an `mcp_scout` output that are well formed and from the site asked. Contact details are taken out of the title, the company and the text here, before anything is kept. */
export function readFinds(raw: unknown, feed: string): Found[] {
  const list = typeof raw === "object" && raw !== null ? (raw as { postings?: unknown }).postings : null;
  const out: Found[] = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    const link = str(o["link"], 2000);
    const id = str(o["id"], 200);
    const title = stripContacts(str(o["title"], 300));
    if (str(o["source"], 80) !== feed || !id || !title || !/^https?:\/\/\S+$/.test(link)) continue;
    const posted = str(o["posted"], 40).slice(0, 10);
    out.push({
      id,
      title,
      company: stripContacts(str(o["company"], 200)),
      link,
      place: str(o["place"], 300),
      text: stripContacts(toPlainText(typeof o["text"] === "string" ? o["text"] : "")).slice(0, MAX_TEXT),
      source: feed,
      posted: /^\d{4}-\d{2}-\d{2}$/.test(posted) ? posted : null,
    });
  }
  return out;
}

export type Stored = { added: number; seen: number; duplicates: number; dropped: number };

type Held = { id: number; owner: number | null };

/** The link without its query and a closing slash: a site may add tracking to the same address. */
const BARE_URL = "rtrim(substr(url, 1, instr(url || '?', '?') - 1), '/')";
const bare = (url: string): string => url.split(/[?#]/)[0]!.replace(/\/$/, "");

/**
 * Keep what a search found, for one person.
 * - A find is a row of `postings` with `feed = "mcp:<site>"` and `owner` set. Only that owner's queries see it.
 * - An ad the same site gave before is refreshed (`last_seen`). A row of another owner with the same site id or link is left alone and not stored (the table's keys are not per owner yet).
 * - An ad a feed (or one of the person's finds from another site) holds already, with the same company and title or the same link, is not stored twice: the first row stays and the second source is recorded for the person in `posting_sources`.
 * - An ad outside the person's scope, or whose title is not their kind (pre-score under 60), is not kept: it could never be scored.
 */
export function storeFinds(db: Database, owner: number, person: Person, finds: Found[], now: Date): Stored {
  const at = now.toISOString();
  const res: Stored = { added: 0, seen: 0, duplicates: 0, dropped: 0 };
  const classes = SCOPE_CLASSES[person.scope] as readonly string[];
  const inScope = classes.map((c) => `'${c}'`).join(",");
  const insert = db.query(
    `INSERT INTO postings (feed, feed_id, source, company, title, url, posted_at, place_raw, places, remote, scope_hint, cc_hint, unread, place_label,
       scope_class, place_step, prescore, dedup_key, raw, first_seen, last_seen, last_run, text, text_from, owner)
     VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?, ?, ?, ?, '{}', ?, ?, 0, ?, 'mcp', ?)`,
  );
  db.transaction(() => {
    for (const f of finds) {
      const same = (db.query("SELECT id, owner FROM postings WHERE feed = ? AND feed_id = ?").get(f.source, f.id) ??
        db.query("SELECT id, owner FROM postings WHERE feed = ? AND url = ?").get(f.source, f.link)) as Held | null;
      if (same) {
        if (same.owner !== owner) {
          res.dropped++;
          continue;
        }
        db.query("UPDATE postings SET last_seen = ?, closed_at = NULL, title = ?, company = ?, posted_at = ?, text = CASE WHEN ? <> '' THEN ? ELSE text END, remote_v = CASE WHEN ? <> '' THEN 0 ELSE remote_v END WHERE id = ?").run(at, f.title, f.company, f.posted, f.text, f.text, f.text, same.id);
        res.seen++;
        continue;
      }
      const { sp, unread, fromFeed } = stored({ title: f.title, text: f.text, place: { text: f.place, remote: MCP_SITES.find((x) => x.feed === f.source)?.remote ? true : null } });
      const { cls, label, step } = classified(sp, person, fromFeed);
      const score = prescore(f.title, person.roles);
      if (!classes.includes(cls) || score < KIND_MIN) {
        res.dropped++;
        continue;
      }
      // The same link is always the same ad. The same company and title is one only when the other row is in the person's scope too:
      // a company lists one title in several cities, and a row the person never sees must not swallow a find.
      const twin = db
        .query(
          `SELECT id FROM postings WHERE closed_at IS NULL AND (owner IS NULL OR owner = ?) AND feed <> ?
             AND (url = ? OR ${BARE_URL} = ? OR (dedup_key LIKE ? AND scope_class IN (${inScope})))
           ORDER BY owner IS NULL DESC, id LIMIT 1`,
        )
        .get(owner, f.source, f.link, bare(f.link), f.company ? dedupPrefix(f.company, f.title) : null) as { id: number } | null;
      if (twin) {
        db.query("INSERT INTO posting_sources (person, posting, source, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (person, posting, source) DO UPDATE SET seen_at = excluded.seen_at").run(owner, twin.id, f.source, at);
        res.duplicates++;
        continue;
      }
      insert.run(f.source, f.id, f.company, f.title, f.link, f.posted, sp.text, JSON.stringify(sp.places), flag(sp.remote), JSON.stringify(unread), label, cls, step, score, dedupKey(f.company, f.title, f.place), at, at, f.text, owner);
      res.added++;
    }
  })();
  return res;
}

/** A find the person acted on stays whatever its score: it is on the board, was prepared or rehearsed, or was moved there. */
const HELD = `(EXISTS (SELECT 1 FROM applications a WHERE a.posting = p.id) OR EXISTS (SELECT 1 FROM preparations q WHERE q.posting = p.id)
  OR EXISTS (SELECT 1 FROM rehearsals r WHERE r.posting = p.id) OR EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.state = 'moved'))`;

const erase = (db: Database, ids: number[]): void => {
  for (const id of ids) {
    db.query("DELETE FROM matches WHERE posting = ?").run(id);
    db.query("DELETE FROM posting_dismissals WHERE posting = ?").run(id);
    db.query("DELETE FROM posting_sources WHERE posting = ?").run(id);
    db.query("DELETE FROM postings WHERE id = ?").run(id);
  }
};

export type Purged = { notMatch: number; old: number };

/**
 * Retention of finds, applied after scores are saved and before a search:
 * - A find scored "skip" (under 40: not a match) is deleted, with its score. One not yet scored stays until it is.
 * - A find the site has not returned for 30 days is deleted (`last_seen`; a search is not a full list, so `markMissing` never closes a find).
 * - Whatever the person acted on stays (see `HELD`).
 * A match that is "maybe" or "strong" keeps title, company, place, link and its text for scoring (contacts already taken out).
 */
export function purgeFinds(db: Database, now: Date): Purged {
  const cutoff = new Date(+now - FIND_DAYS * 86_400_000).toISOString();
  return db.transaction((): Purged => {
    const skip = db
      .query(`SELECT p.id FROM postings p JOIN matches m ON m.posting = p.id AND m.person = p.owner WHERE p.owner IS NOT NULL AND m.verdict = 'skip' AND NOT ${HELD}`)
      .all() as { id: number }[];
    erase(db, skip.map((r) => r.id));
    const old = db.query(`SELECT p.id FROM postings p WHERE p.owner IS NOT NULL AND p.last_seen < ? AND NOT ${HELD}`).all(cutoff) as { id: number }[];
    erase(db, old.map((r) => r.id));
    return { notMatch: skip.length, old: old.length };
  })();
}

/**
 * A feed may list, after a find was kept, the ad the find is. The feed's row is the one that stays: the find's source is recorded on it
 * for its owner, a score or a "not for me" moves to it, and the find goes. A find the person acted on (see `HELD`) is left as it is.
 * Returns how many finds were merged.
 */
export function absorbFinds(db: Database, now: Date, person: Person): number {
  const at = now.toISOString();
  const inScope = SCOPE_CLASSES[person.scope].map((c) => `'${c}'`).join(",");
  const finds = db.query("SELECT p.id, p.owner, p.feed, p.url, p.company, p.title FROM postings p WHERE p.owner IS NOT NULL AND p.closed_at IS NULL").all() as { id: number; owner: number; feed: string; url: string; company: string; title: string }[];
  let merged = 0;
  db.transaction(() => {
    for (const f of finds) {
      const twin = db
        .query(`SELECT id FROM postings WHERE owner IS NULL AND closed_at IS NULL AND (url = ? OR ${BARE_URL} = ? OR (dedup_key LIKE ? AND scope_class IN (${inScope}))) ORDER BY id LIMIT 1`)
        .get(f.url, bare(f.url), f.company ? dedupPrefix(f.company, f.title) : null) as { id: number } | null;
      if (!twin) continue;
      if (db.query(`SELECT 1 FROM postings p WHERE p.id = ? AND ${HELD}`).get(f.id)) continue;
      db.query("INSERT INTO posting_sources (person, posting, source, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (person, posting, source) DO UPDATE SET seen_at = excluded.seen_at").run(f.owner, twin.id, f.feed, at);
      db.query("UPDATE OR IGNORE posting_sources SET posting = ? WHERE posting = ? AND person = ?").run(twin.id, f.id, f.owner);
      db.query("UPDATE OR IGNORE matches SET posting = ? WHERE posting = ? AND person = ?").run(twin.id, f.id, f.owner);
      erase(db, [f.id]);
      merged++;
    }
  })();
  return merged;
}

/** The searches a person's cap allows a site a day. */
export function capOf(db: Database, person = PERSON): number {
  return (db.query("SELECT mcp_searches AS n FROM people WHERE id = ?").get(person) as { n: number } | null)?.n ?? DEFAULT_SEARCHES;
}

/**
 * True when an error text says golem itself refused the call or did not have the tool, so no request reached the job site
 * (the words of golem's own errors; a site's error answer or a timeout is not one). Such a run counts no searches.
 */
export const golemRefused = (why: string): boolean => /unknown tool|no such tool|is denied by|needs the user's approval|was not approved|cannot ask for approval|run\.tool is not available|mcp server .{0,60}is not connected/i.test(why);

/** The number of searches a run really made, from `mcp_scout`'s `searches_made` for the site. An output without it (an older workflow) counts the asked ones. */
export function searchesMade(out: unknown, feed: string, asked: number): number {
  const made = typeof out === "object" && out !== null ? (out as { searches_made?: unknown }).searches_made : undefined;
  const n = typeof made === "object" && made !== null ? (made as Record<string, unknown>)[feed] : undefined;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? Math.min(n, asked) : asked;
}

/**
 * Runs of today that were counted as searches though golem refused them (an unknown tool, a denial, nothing started): their
 * count goes to zero, so the day's cap is not used up by calls that never reached a site. Returns how many rows changed.
 */
export function correctRefusedRuns(db: Database, now: Date, person = PERSON): number {
  const rows = db.query("SELECT id, reason FROM mcp_runs WHERE person = ? AND day = ? AND searches > 0 AND status = 'failed'").all(person, dayOf(now)) as { id: number; reason: string }[];
  const wrong = rows.filter((r) => golemRefused(r.reason) || /^golem did not start the run/.test(r.reason));
  for (const r of wrong) db.query("UPDATE mcp_runs SET searches = 0 WHERE id = ?").run(r.id);
  return wrong.length;
}

/** Searches made on a site on the local day of `now`, by nights and by "Search more sources". */
export function searchesToday(db: Database, site: string, now: Date, person = PERSON): number {
  return (db.query("SELECT COALESCE(SUM(searches), 0) AS n FROM mcp_runs WHERE person = ? AND site = ? AND day = ?").get(person, site, dayOf(now)) as { n: number }).n;
}

/** Whether a site is searched: the person's switch, and until they have touched it the site's own default (the remote boards start off). */
export function siteEnabled(db: Database, site: string, person = PERSON): boolean {
  const row = db.query("SELECT enabled FROM mcp_sites WHERE person = ? AND site = ?").get(person, site) as { enabled: number } | null;
  return row ? row.enabled === 1 : (siteOfId(site)?.defaultOn ?? true);
}

/**
 * Whole minutes a site still asks to be left alone, from its `everyMinutes` rule: 0 when it has none, when it was never searched, or when
 * enough time has passed. Only a run that reached the site counts (`searches > 0`); one golem refused does not.
 */
export function minutesToWait(db: Database, site: McpSite, now: Date, person = PERSON): number {
  if (!site.everyMinutes) return 0;
  const last = db.query("SELECT started_at AS at FROM mcp_runs WHERE person = ? AND site = ? AND searches > 0 ORDER BY started_at DESC LIMIT 1").get(person, site.id) as { at: string } | null;
  if (!last) return 0;
  const left = site.everyMinutes - (+now - +new Date(last.at)) / 60_000;
  return left > 0 ? Math.ceil(left) : 0;
}

/** The neutral reason of a site that waits for its own rule (Jobicy: one search an hour). One sentence, for "<site name>: <reason>". */
export const pauseReason = (minutes: number): string => `the site asks for one search an hour; the next one can run in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;

/** The switch of one site. It touches no other site and nothing else. */
export function setSiteEnabled(db: Database, site: string, enabled: unknown): void {
  if (!siteOfId(site)) throw new Refused("no such site", 404);
  if (typeof enabled !== "boolean") throw new Refused("enabled must be true or false");
  ensurePerson(db);
  db.query("INSERT INTO mcp_sites (person, site, enabled) VALUES (?, ?, ?) ON CONFLICT (person, site) DO UPDATE SET enabled = excluded.enabled").run(PERSON, site, enabled ? 1 : 0);
}

export function recordRun(db: Database, o: { site: string; trigger: string; at: Date; end: Date; run: SiteRun }): void {
  db.query("INSERT INTO mcp_runs (person, site, day, trigger, started_at, finished_at, status, searches, found, stored, duplicates, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    PERSON, o.site, dayOf(o.at), o.trigger, o.at.toISOString(), o.end.toISOString(), o.run.status, o.run.searches, o.run.found, o.run.added, o.run.duplicates, o.run.reason,
  );
}

export type McpSiteView = {
  id: string;
  feed: string;
  name: string;
  url: string;
  /** A board of remote jobs only. */
  remote: boolean;
  enabled: boolean;
  /** The least minutes between two searches of the site, when it asks for one; else null. */
  everyMinutes: number | null;
  /** When the site was last searched or tried (a search that was made or a try that failed, whatever it gave); null before the first. */
  lastSearchAt: string | null;
  /** What the last search that was tried said: "done" or "failed", and why when it failed. */
  lastStatus: "done" | "failed" | null;
  lastReason: string;
  /** Finds held now, and how many of them are matches (scored "maybe" or "strong"). */
  finds: number;
  matches: number;
  searchedToday: number;
  /** Searches the cap still allows today. */
  remainingToday: number;
};
/** `researcher`: can golem's researcher use the web (the last run that used it said); Sources shows "refused" with the other problems. */
export type McpView = { cap: number; maxCap: number; keepDays: number; researcher: ResearcherState; sites: McpSiteView[] };

/** What the Sources screen shows of the job sites. Counts are the person's own finds only. */
export function mcpView(db: Database, now: Date): McpView {
  const cap = capOf(db);
  return {
    cap,
    maxCap: MAX_SEARCHES,
    keepDays: FIND_DAYS,
    researcher: researcherState(db),
    sites: MCP_SITES.map((s) => {
      const last = db.query("SELECT finished_at AS at, status, reason FROM mcp_runs WHERE person = ? AND site = ? AND (searches > 0 OR status = 'failed') ORDER BY id DESC LIMIT 1").get(PERSON, s.id) as { at: string; status: string; reason: string } | null;
      const finds = (db.query("SELECT COUNT(*) AS n FROM postings WHERE owner = ? AND feed = ? AND closed_at IS NULL").get(PERSON, s.feed) as { n: number }).n;
      const matches = (db.query("SELECT COUNT(*) AS n FROM postings p JOIN matches m ON m.posting = p.id AND m.person = p.owner WHERE p.owner = ? AND p.feed = ? AND m.verdict <> 'skip'").get(PERSON, s.feed) as { n: number }).n;
      const used = searchesToday(db, s.id, now);
      return {
        id: s.id,
        feed: s.feed,
        name: s.name,
        url: s.url,
        remote: s.remote,
        enabled: siteEnabled(db, s.id),
        everyMinutes: s.everyMinutes ?? null,
        lastSearchAt: last?.at ?? null,
        lastStatus: last ? (last.status === "failed" ? "failed" : "done") : null,
        lastReason: last?.reason ?? "",
        finds,
        matches,
        searchedToday: used,
        remainingToday: Math.max(0, cap - used),
      };
    }),
  };
}

/** The other sources that gave a posting to the person: where else the same ad was found. Own rows only. */
export function alsoFound(db: Database, postings: number[]): Map<number, { feed: string; name: string }[]> {
  const out = new Map<number, { feed: string; name: string }[]>();
  if (!postings.length) return out;
  const rows = db.query(`SELECT posting, source FROM posting_sources WHERE person = ? AND posting IN (${postings.map(() => "?").join(",")}) ORDER BY seen_at, source`).all(PERSON, ...postings) as { posting: number; source: string }[];
  for (const r of rows) out.set(r.posting, [...(out.get(r.posting) ?? []), { feed: r.source, name: feedName(r.source) }]);
  return out;
}
