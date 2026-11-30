import type { Database } from "bun:sqlite";
import { ADAPTERS, adapterOf, isCompanyFeed } from "./adapters.ts";
import { resolveHome, type Person } from "./home.ts";
import { EMPTY_DOUBT, lastRunId, markMissing, openCount, seedCompanies, syncHome, touchSource, upsertPosting } from "./store.ts";
import { COMPANY_FEEDS, type Adapter, type FeedId, type FetchResult, type Http } from "./types.ts";

export type IngestOptions = {
  http: Http;
  /** At most this many followed companies, spread over the company feeds. All when omitted. */
  maxCompanies?: number;
  /** Only these feeds. All when omitted. */
  only?: FeedId[];
  /** Page cap for the feeds with pages. */
  maxPages?: number;
  adapters?: Adapter[];
  /** "hourly" reads only the feeds that give validators (an ETag or a change date), so most answers are a 304. Default "full". */
  kind?: ReadKind;
  now?: () => Date;
  log?: (line: string) => void;
};

export type ReadKind = "full" | "hourly";
export type FeedSummary = { feed: FeedId; asked: number; answered: number; unchanged: number; postings: number; added: number; duplicates: number; error: string | null };
export type IngestResult = { run: number; feeds: FeedSummary[]; person: Person };

type CompanyRow = { id: number; name: string; feed: string; slug: string };

/** Thrown by the hourly read's client for a source with no stored validator: no request is made. */
class Skipped extends Error {}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Take up to `max` companies round-robin over the feeds, so a small run still touches every company feed. */
function pickCompanies(rows: CompanyRow[], max: number | undefined): CompanyRow[] {
  if (max === undefined || max >= rows.length) return rows;
  const lists = new Map<string, CompanyRow[]>();
  for (const r of rows) lists.set(r.feed, [...(lists.get(r.feed) ?? []), r]);
  const out: CompanyRow[] = [];
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const list of lists.values()) {
      const r = list[i];
      if (r && out.length < max) {
        out.push(r);
        any = true;
      }
    }
    if (!any) break;
  }
  return out;
}

/** Read the feeds once: every followed company on its feed, every board. One feed failing never stops the others. */
export async function ingest(db: Database, o: IngestOptions): Promise<IngestResult> {
  const log = o.log ?? (() => undefined);
  const now = () => (o.now?.() ?? new Date()).toISOString();
  const kind = o.kind ?? "full";
  const adapters = (o.adapters ?? ADAPTERS).filter((a) => (!o.only || o.only.includes(a.feed)) && (kind === "full" || a.validators));
  seedCompanies(db);
  const person = resolveHome(db);
  syncHome(db, person);

  const run = Number(db.query("INSERT INTO ingest_runs (started_at, kind) VALUES (?, ?)").run(now(), kind).lastInsertRowid);

  const wanted = adapters.filter((a) => isCompanyFeed(a.feed)).map((a) => a.feed);
  const rows = db
    .query(`SELECT id, name, feed, slug FROM companies WHERE feed IN (${wanted.map(() => "?").join(",") || "''"}) ORDER BY id`)
    .all(...wanted) as CompanyRow[];
  const tasks: { adapter: Adapter; company?: CompanyRow }[] = [
    ...pickCompanies(rows, o.maxCompanies).map((company) => ({ adapter: adapters.find((a) => a.feed === company.feed) as Adapter, company })),
    ...adapters.filter((a) => !isCompanyFeed(a.feed)).map((adapter) => ({ adapter })),
  ];

  // An hourly read asks a source only when a validator is stored for it, so every answer can be a 304. It never downloads a whole list.
  const http: Http =
    kind === "hourly"
      ? {
          ...o.http,
          getJson: async (url, opts) => (opts?.conditional && o.http.known?.(url) ? o.http.getJson(url, opts) : Promise.reject(new Skipped())),
          getText: async (url, opts) => (opts?.conditional && o.http.known?.(url) && o.http.getText ? o.http.getText(url, opts) : Promise.reject(new Skipped())),
        }
      : o.http;
  const sums = new Map<FeedId, FeedSummary>();
  for (const a of adapters) sums.set(a.feed, { feed: a.feed, asked: 0, answered: 0, unchanged: 0, postings: 0, added: 0, duplicates: 0, error: null });

  // Every task goes through the one request limiter inside `http`, so this is as polite as one at a time per slot.
  await Promise.all(
    tasks.map(async ({ adapter, company }) => {
      const sum = sums.get(adapter.feed) as FeedSummary;
      sum.asked++;
      const source = company?.slug ?? "";
      const label = company ? `${adapter.feed}/${company.slug}` : adapter.feed;
      let res: FetchResult;
      try {
        res = await adapter.fetch(company ? { name: company.name, slug: company.slug } : undefined, http, o.maxPages ? { maxPages: o.maxPages } : undefined);
      } catch (e) {
        if (e instanceof Skipped) {
          sum.asked--;
          return;
        }
        const err = message(e);
        if (company) db.query("UPDATE companies SET last_error = ? WHERE id = ?").run(err, company.id);
        sum.error ??= company ? `${company.slug}: ${err}` : err;
        log(`${label}: ${err}`);
        return;
      }
      const at = now();
      sum.answered++;
      if (res.notModified) {
        sum.unchanged++;
        touchSource(db, adapter.feed, source, run, at);
      } else {
        db.transaction(() => {
          for (const p of res.postings) {
            const r = upsertPosting(db, p, source, run, at, person);
            if (r === "added") sum.added++;
            else if (r === "duplicate") sum.duplicates++;
          }
        })();
        sum.postings += res.postings.length;
        // Only a read that gave the whole list can say what is gone. A read cut at a page cap cannot, and an
        // answer with no ads from a source that holds many is more likely a broken feed than a closed company.
        const scope = company ? source : null;
        const doubted = res.postings.length === 0 && openCount(db, adapter.feed, scope) >= EMPTY_DOUBT;
        if (!res.truncated && !doubted) markMissing(db, adapter.feed, scope, run, at);
      }
      if (company) db.query("UPDATE companies SET last_ok = ?, last_error = NULL WHERE id = ?").run(at, company.id);
      log(`${label}: ${res.notModified ? "not modified" : `${res.postings.length} postings`}`);
    }),
  );

  const ins = db.query("INSERT INTO feed_runs (run, feed, asked, answered, unchanged, postings, added, duplicates, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const s of sums.values()) ins.run(run, s.feed, s.asked, s.answered, s.unchanged, s.postings, s.added, s.duplicates, s.error);
  db.query("UPDATE ingest_runs SET finished_at = ? WHERE id = ?").run(now(), run);
  return { run, feeds: [...sums.values()], person };
}

export type FollowStep = { ok: boolean; text: string };
export type FollowResult = {
  found: boolean;
  steps: FollowStep[];
  company?: { id: number; name: string; feed: FeedId; slug: string };
  open: number;
  near: number;
  rok: number;
};

const slugs = (name: string): string[] => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const plain = words.join("").toLowerCase().replace(/[^a-z0-9]/g, "");
  const dashed = words.join("-").toLowerCase().replace(/[^a-z0-9-]/g, "");
  const camel = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("").replace(/[^A-Za-z0-9]/g, "");
  return [...new Set([plain, dashed, camel].filter(Boolean))];
};

/** "Follow a company": try the name on each company feed and keep the first that answers with postings. */
export async function follow(db: Database, http: Http, name: string, adapters: Adapter[] = ADAPTERS, now: () => Date = () => new Date()): Promise<FollowResult> {
  const steps: FollowStep[] = [];
  const person = resolveHome(db);
  syncHome(db, person);
  const candidates = slugs(name);
  if (!candidates.length) return { found: false, steps: [{ ok: false, text: "a company name is needed" }], open: 0, near: 0, rok: 0 };
  for (const feed of COMPANY_FEEDS) {
    const adapter = adapters.find((a) => a.feed === feed);
    if (!adapter) continue;
    for (const slug of candidates) {
      // Only SmartRecruiters has capitalised company ids.
      if (feed !== "smartrecruiters" && slug !== slug.toLowerCase()) continue;
      let res: FetchResult;
      try {
        res = await adapter.fetch({ name: name.trim(), slug }, http, { maxPages: 1 });
      } catch {
        continue;
      }
      if (!res.postings.length) continue;
      db.query("INSERT OR IGNORE INTO companies (name, feed, slug) VALUES (?, ?, ?)").run(name.trim(), feed, slug);
      const c = db.query("SELECT id, name, feed, slug FROM companies WHERE feed = ? AND slug = ?").get(feed, slug) as { id: number; name: string; feed: FeedId; slug: string };
      // One full look now, so the person sees the roles. It joins the latest run, so no posting ages.
      const full = await adapter.fetch({ name: c.name, slug }, http).catch(() => res);
      const at = now().toISOString();
      db.transaction(() => {
        for (const p of full.postings) upsertPosting(db, p, slug, lastRunId(db), at, person);
      })();
      db.query("UPDATE companies SET last_ok = ?, last_error = NULL WHERE id = ?").run(at, c.id);
      const n = db
        .query("SELECT COUNT(*) AS open, COALESCE(SUM(scope_class = 'near'), 0) AS near, COALESCE(SUM(scope_class = 'rok'), 0) AS rok FROM postings WHERE feed = ? AND source = ? AND closed_at IS NULL")
        .get(feed, slug) as { open: number; near: number; rok: number };
      steps.push(
        { ok: true, text: `found on ${adapter.name} as "${slug}": public ${feed === "personio" ? "XML" : "JSON"} feed, no key` },
        { ok: true, text: `${n.open} open roles right now` },
        { ok: true, text: `${n.near} near ${person.place}, ${n.rok} remote you can take` },
      );
      return { found: true, steps, company: c, ...n };
    }
  }
  steps.push(
    { ok: false, text: `"${name.trim()}" did not answer on ${COMPANY_FEEDS.map((f) => adapterOf(f).name).join(", ")}` },
    { ok: false, text: "it may use another system; reading a careers page for JobPosting data is a later step" },
  );
  return { found: false, steps, open: 0, near: 0, rok: 0 };
}
