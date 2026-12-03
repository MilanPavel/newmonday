import type { Database } from "bun:sqlite";
import type { Activity, Say } from "./activity.ts";
import { plainFailure } from "./notes.ts";
import { Refused } from "./applications.ts";
import { bestUnscoredIn, readBounds } from "./area.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import { toPlainText } from "./feeds/text.ts";
import type { Http } from "./feeds/types.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { readJudged, scoringProfile, type Judged } from "./judging.ts";
import { ENDED, type GolemRuns, type RunState } from "./golem/types.ts";
import { candidates, DEFAULT_BATCH, isVerdict, MAX_BATCH, personScope, verdictOf, type Pick, type Verdict } from "./matches.ts";
import { purgeFinds } from "./mcp.ts";
import { ensurePerson, PERSON } from "./profile.ts";

/** Postings scored at the same time. */
export const AT_ONCE = 2;

export type ItemStatus = "queued" | "text" | "scoring" | "done" | "failed" | "canceled";
export type BatchItem = { posting: number; title: string; company: string; status: ItemStatus; score?: number; verdict?: Verdict; error?: string; hadText?: boolean };
export type BatchState = "running" | "done" | "stopped" | "aborted";
export type BatchView = { id: string; state: BatchState; startedAt: string; total: number; done: number; failed: number; canceled: number; items: BatchItem[]; error: string | null };

/** `judged` is set when golem judged the posting (the new way); a score without it is the old kind. */
export type Score = { score: number; verdict: Verdict; reasons: string[]; gaps: string[]; judged?: Judged | null };

const MAX_LINES = 8;
const MAX_LINE = 300;

const lines = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().replace(/\s+/g, " ").slice(0, MAX_LINE))
    .filter(Boolean)
    .slice(0, MAX_LINES);

/** What golem's `score_one` returned, checked: a number from 0 to 100, a verdict, two short lists, and the judgments it rests on. Null when it is not that. */
export function readScore(raw: unknown): Score | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o["score"] !== "number" || !Number.isFinite(o["score"])) return null;
  const score = Math.min(100, Math.max(0, Math.round(o["score"])));
  return { score, verdict: isVerdict(o["verdict"]) ? o["verdict"] : verdictOf(score), reasons: lines(o["reasons"]), gaps: lines(o["gaps"]), judged: readJudged(o) };
}

export { profilePayload } from "./payload.ts";

type Batch = {
  view: BatchView;
  runs: GolemRuns;
  rows: Pick[];
  queue: Pick[];
  active: Set<string>;
  stopping: boolean;
  aborted: string | null;
  rev: number;
  waiters: Set<() => void>;
  profile: Record<string, unknown>;
  version: number;
  http: Http | undefined;
  /** The smaller job this batch is, and its line-maker; unset when nobody keeps jobs. */
  job?: number;
  say?: Say;
};

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `getJson` that asks each address once per batch: ten postings of one company share one call. */
export function memo(http: Http | undefined): Http | undefined {
  if (!http) return undefined;
  const seen = new Map<string, ReturnType<Http["getJson"]>>();
  return {
    getJson(url, opts) {
      let hit = seen.get(url);
      if (!hit) {
        hit = http.getJson(url, opts);
        seen.set(url, hit);
        hit.catch(() => seen.delete(url));
      }
      return hit;
    },
  };
}

/**
 * Scores a batch of postings with golem's `score_one`, two at a time. One batch runs at a time; it lives
 * in this process, and each score is saved as soon as it is in, so a restart loses only what was left.
 */
export class Scorer {
  private batch: Batch | null = null;
  /** Set by the app: a reason to refuse a new batch now (a night is running), or null. */
  guard: (() => string | null) | null = null;
  /** Set by the app: the smaller jobs. A batch is recorded there, says each posting as it ends, and ends with its result. */
  activity: Activity | null = null;

  constructor(
    private readonly db: Database,
    private readonly hub: GolemHub,
    private readonly http: Http | undefined,
    private readonly now: () => Date,
  ) {}

  view(): BatchView | null {
    return this.batch ? { ...this.batch.view, items: this.batch.view.items.map((i) => ({ ...i })) } : null;
  }

  running(): boolean {
    return this.batch?.view.state === "running";
  }

  /**
   * Pick the best candidates and start scoring them. Throws `Refused` (no confirmed profile, a bad size, a batch
   * already running) or whatever `hub.get()` throws when golem is not there; nothing is started then.
   */
  async start(body: unknown): Promise<BatchView> {
    const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const limit = b["limit"] === undefined ? DEFAULT_BATCH : b["limit"];
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) throw new Refused(`a batch is from 1 to ${MAX_BATCH} postings`);
    const only = b["posting"] === undefined ? undefined : Number(b["posting"]);
    if (only !== undefined && !Number.isInteger(only)) throw new Refused("posting must be a posting id");
    if (b["bounds"] !== undefined && b["bounds"] !== null && typeof b["bounds"] !== "object") throw new Refused("bounds must be {west, south, east, north}");
    const bounds = b["bounds"] ? readBounds(b["bounds"] as Record<string, unknown>) : null;
    if (this.running()) throw new Refused("a batch is already running", 409);
    const blocked = this.guard?.();
    if (blocked) throw new Refused(blocked, 409);
    ensurePerson(this.db);
    const row = this.db.query("SELECT profile, confirmed_at AS confirmedAt, profile_version AS version FROM people WHERE id = ?").get(PERSON) as { profile: string; confirmedAt: string | null; version: number };
    if (!row.confirmedAt) throw new Refused("confirm your profile first: golem scores postings against it", 409);
    const runs = await this.hub.get();
    // In an area: the best postings there that have no score, by the quick estimate; the scoring path is the same.
    const rows = bounds && only === undefined ? candidates(this.db, { scope: personScope(this.db), limit, ids: bestUnscoredIn(this.db, bounds, limit) }) : candidates(this.db, { scope: personScope(this.db), limit: only === undefined ? limit : 1, ...(only === undefined ? {} : { only }) });
    const items: BatchItem[] = rows.map((r) => ({ posting: r.id, title: r.title, company: r.company, status: "queued" }));
    const batch: Batch = {
      view: { id: crypto.randomUUID(), state: rows.length ? "running" : "done", startedAt: this.now().toISOString(), total: rows.length, done: 0, failed: 0, canceled: 0, items, error: null },
      runs,
      rows,
      queue: [...rows],
      active: new Set(),
      stopping: false,
      aborted: null,
      rev: 0,
      waiters: new Set(),
      profile: scoringProfile(this.db),
      version: row.version,
      http: memo(this.http),
    };
    this.batch = batch;
    if (rows.length && this.activity) {
      batch.job = this.activity.startJob("score", only !== undefined ? "Score one posting" : `Score the best ${rows.length}`, rows.length);
      batch.say = this.activity.jobSay(batch.job, "score");
      batch.say(`${rows.length} ${rows.length === 1 ? "posting" : "postings"} to score`, { done: 0, total: rows.length });
    } else if (this.activity) this.activity.finishJob(this.activity.startJob("score", only !== undefined ? "Score one posting" : "Score the best postings"), "done", "nothing to score");
    if (rows.length) void this.drive(batch);
    return this.view() as BatchView;
  }

  /** Cancel what is left: the postings waiting and the runs under way. The scores already in stay. */
  async stop(): Promise<BatchView | null> {
    const b = this.batch;
    if (!b || b.view.state !== "running") return this.view();
    b.stopping = true;
    for (const r of b.queue.splice(0)) this.settle(b, r.id, "canceled");
    this.emit(b);
    await Promise.allSettled([...b.active].map((id) => b.runs.cancel(id)));
    return this.view();
  }

  /** The batch as it changes: one snapshot now, one after each change, ending with the batch. Nothing when there was none. */
  async *watch(): AsyncGenerator<BatchView> {
    const b = this.batch;
    if (!b) return;
    for (;;) {
      const rev = b.rev;
      const snapshot = this.view() as BatchView;
      yield snapshot;
      // The end is the snapshot that said so, not the state by the time the reader comes back.
      if (snapshot.state !== "running") return;
      if (b.rev === rev) await new Promise<void>((resolve) => b.waiters.add(resolve));
    }
  }

  private emit(b: Batch): void {
    b.rev++;
    const waiting = [...b.waiters];
    b.waiters.clear();
    for (const w of waiting) w();
  }

  private settle(b: Batch, posting: number, status: ItemStatus, extra: Partial<BatchItem> = {}): void {
    const it = b.view.items.find((i) => i.posting === posting);
    if (!it) return;
    Object.assign(it, extra, { status });
    b.view.done = b.view.items.filter((i) => i.status === "done").length;
    b.view.failed = b.view.items.filter((i) => i.status === "failed").length;
    b.view.canceled = b.view.items.filter((i) => i.status === "canceled").length;
  }

  private async drive(b: Batch): Promise<void> {
    const worker = async () => {
      for (;;) {
        const row = b.stopping || b.aborted ? undefined : b.queue.shift();
        if (!row) return;
        await this.one(b, row);
      }
    };
    try {
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    } finally {
      for (const r of b.queue.splice(0)) this.settle(b, r.id, "canceled");
      // A find scored "skip" is not a match: it goes now that the scores are in.
      try {
        purgeFinds(this.db, this.now());
      } catch {
        // retention is tried again at the next search
      }
      b.view.state = b.stopping ? "stopped" : b.aborted ? "aborted" : "done";
      b.view.error = b.aborted;
      if (b.job !== undefined) {
        const strong = b.view.items.filter((i) => i.verdict === "strong").length;
        const maybe = b.view.items.filter((i) => i.verdict === "maybe").length;
        const bits = [`${b.view.done} scored`, `${strong} strong, ${maybe} maybe`, b.view.failed ? `${b.view.failed} could not be scored` : "", b.view.canceled ? `${b.view.canceled} not done` : "", b.aborted ?? ""].filter(Boolean);
        this.activity?.finishJob(b.job, b.stopping ? "stopped" : b.aborted ? "failed" : "done", bits.join(" · "));
      }
      this.emit(b);
    }
  }

  private textOf(b: Batch, row: Pick): Promise<string> {
    return postingText(this.db, b.http, row);
  }

  private async one(b: Batch, row: Pick): Promise<void> {
    this.settle(b, row.id, "text");
    this.emit(b);
    const text = await this.textOf(b, row);
    if (b.stopping) {
      this.settle(b, row.id, "canceled");
      this.emit(b);
      return;
    }
    this.settle(b, row.id, "scoring", { hadText: text !== "" });
    this.emit(b);
    let id: string;
    try {
      id = await b.runs.start("score_one", { profile: b.profile, posting: { id: String(row.id), title: row.title, company: row.company, place: row.place, text } }, { user: personUser(PERSON) });
    } catch (e) {
      // golem itself did not take the run: the rest would fail the same way.
      b.aborted = `golem did not start the run: ${reason(e)}`;
      this.settle(b, row.id, "failed", { error: reason(e) });
      this.emit(b);
      return;
    }
    this.db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'score_one', ?, 'submitted', ?)").run(id, PERSON, this.now().toISOString());
    b.active.add(id);
    if (b.stopping) await b.runs.cancel(id).catch(() => false);
    try {
      let end: { state: RunState; error: string | null } | null = null;
      for await (const ev of b.runs.events(id)) {
        if (ev.kind === "state" && ENDED.includes(ev.state)) {
          end = ev;
          break;
        }
      }
      if (!end) throw new Error("golem stopped sending events before the run ended");
      if (end.state === "canceled") {
        this.finish(id, "canceled", "the run was canceled", null);
        this.settle(b, row.id, "canceled");
      } else if (end.state === "failed") {
        const message = end.error ?? "golem gave no reason";
        this.finish(id, "failed", message, null);
        this.settle(b, row.id, "failed", { error: message });
      } else {
        const score = readScore(await b.runs.output(id));
        if (!score) {
          this.finish(id, "failed", "golem returned something that is not a score", null);
          this.settle(b, row.id, "failed", { error: "golem returned something that is not a score" });
        } else {
          this.save(b, row, score, text !== "", id);
          this.finish(id, "completed", null, score);
          this.settle(b, row.id, "done", { score: score.score, verdict: score.verdict });
        }
      }
    } catch (e) {
      this.finish(id, "failed", reason(e), null);
      this.settle(b, row.id, "failed", { error: reason(e) });
    } finally {
      b.active.delete(id);
    }
    const it = b.view.items.find((i) => i.posting === row.id);
    if (it && b.say) {
      const n = b.view.done + b.view.failed + b.view.canceled;
      const what = `${n} of ${b.view.total} · ${row.title}, ${row.company}`;
      if (it.status === "done") b.say(`${what} → ${it.score} ${it.verdict}`, { done: n, total: b.view.total });
      else if (it.status === "failed") b.say(`${what} could not be scored: ${plainFailure(it.error ?? "")}`, { level: "bad", done: n, total: b.view.total });
    }
    this.emit(b);
  }

  private save(b: Batch, row: Pick, s: Score, hadText: boolean, run: string): void {
    saveMatch(this.db, row.id, s, b.version, hadText, run, this.now());
  }

  private finish(id: string, status: string, error: string | null, result: Score | null): void {
    finishRun(this.db, id, status, error, result, this.now());
  }
}

/** The posting's text: held already, else from the feed's detail call. Never throws; no text means a score on the title alone. */
export async function postingText(db: Database, http: Http | undefined, row: Pick): Promise<string> {
  if (row.text) return row.text;
  const adapter = ADAPTERS.find((a) => a.feed === row.feed);
  if (!adapter?.detail || !http || !row.feedId) return "";
  try {
    const text = toPlainText(await adapter.detail({ feedId: row.feedId, source: row.source, url: row.url }, http));
    db.query("UPDATE postings SET text = ?, text_from = ?, remote_v = 0 WHERE id = ?").run(text, text ? "detail" : "none", row.id);
    return text;
  } catch {
    db.query("UPDATE postings SET text_from = 'none' WHERE id = ?").run(row.id);
    return "";
  }
}

/** Save one score as the person's match for the posting; a batch and a night save it the same way. */
export function saveMatch(db: Database, posting: number, s: Score, version: number, hadText: boolean, run: string, now: Date): void {
  db.query(
    `INSERT INTO matches (person, posting, score, verdict, reasons, gaps, profile_version, had_text, run, scored_at, scoring, judged, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       CASE WHEN EXISTS (SELECT 1 FROM applications a WHERE a.posting = ?2) THEN 'moved' WHEN EXISTS (SELECT 1 FROM posting_dismissals d WHERE d.person = ?1 AND d.posting = ?2) THEN 'dismissed' ELSE 'new' END)
     ON CONFLICT (person, posting) DO UPDATE SET score = excluded.score, verdict = excluded.verdict, reasons = excluded.reasons, gaps = excluded.gaps,
       profile_version = excluded.profile_version, had_text = excluded.had_text, run = excluded.run, scored_at = excluded.scored_at, scoring = excluded.scoring, judged = excluded.judged`,
  ).run(PERSON, posting, s.score, s.verdict, JSON.stringify(s.reasons), JSON.stringify(s.gaps), version, hadText ? 1 : 0, run, now.toISOString(), s.judged ? "new" : "old", s.judged ? JSON.stringify(s.judged) : "");
}

export function finishRun(db: Database, id: string, status: string, error: string | null, result: unknown, now: Date): void {
  db.query("UPDATE runs SET status = ?, error = ?, result = ?, finished_at = ? WHERE golem_run_id = ?").run(status, error, result ? JSON.stringify(result) : null, now.toISOString(), id);
}
