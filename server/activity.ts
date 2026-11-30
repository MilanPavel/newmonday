import type { Database } from "bun:sqlite";
import { capNote } from "./notes.ts";

/**
 * What is happening, in plain lines. A run (the night, "Run now") and a smaller job (score N from Today, "Search more sources",
 * an offices request) each write lines as things happen; the lines are kept with the run or the job and shown on Sources, Run.
 * `Say` is the one small helper a step uses: `say("feed X: 14 open, 2 new")`, with a progress when it knows its total.
 */

/** The most lines kept for one run or one job; the oldest go first. */
export const MAX_LINES = 300;
const MAX_TEXT = 300;

export type Level = "" | "good" | "bad";
export type LogLine = { id: number; at: string; stage: string; level: Level; text: string };
export type Progress = { done?: number; total?: number; level?: Level };
/** A step's way to tell what it does: one plain line, and how far it is when it knows. */
export type Say = (text: string, how?: Progress) => void;

export type Scope = { run: number } | { job: number };

export type JobKind = "score" | "search" | "offices" | "places";
export type JobStatus = "running" | "done" | "failed" | "stopped";
export type JobView = { id: number; kind: JobKind; title: string; status: JobStatus; startedAt: string; finishedAt: string | null; result: string; line: string; done: number | null; total: number | null };

/** What runs right now, for the "now" line on Run and the header pill. */
export type Now = {
  kind: "run" | "job";
  id: number;
  /** One or two words for the pill: "scoring", "reading feeds". */
  short: string;
  /** Step N of M for a run; null for a smaller job. */
  step: number | null;
  of: number | null;
  title: string;
  line: string;
  done: number | null;
  total: number | null;
};

/** What the page gets of the smaller jobs: the jobs (newest first) and the one that runs. */
export type JobsView = { jobs: JobView[]; now: Now | null };

type JobRow = { id: number; kind: string; title: string; status: string; started_at: string; finished_at: string | null; result: string; line: string; done: number | null; total: number | null };

const SHORT: Record<JobKind, string> = { score: "scoring", search: "searching sites", offices: "offices", places: "places" };

const jobView = (r: JobRow): JobView => ({ id: r.id, kind: r.kind as JobKind, title: r.title, status: r.status as JobStatus, startedAt: r.started_at, finishedAt: r.finished_at, result: r.result, line: r.line, done: r.done, total: r.total });

/** Plain lines and smaller jobs, kept in the database. */
export class Activity {
  private rev = 0;
  private waiters = new Set<() => void>();

  constructor(
    private readonly db: Database,
    private readonly now: () => Date,
  ) {
    // A job that was running when the process stopped will never finish.
    db.query("UPDATE jobs SET status = 'failed', result = 'the server stopped during this job', finished_at = ? WHERE status = 'running'").run(now().toISOString());
  }

  /** Write one line for a run or a job; keeps at most MAX_LINES for it. */
  log(scope: Scope, stage: string, text: string, level: Level = ""): void {
    const run = "run" in scope ? scope.run : null;
    const job = "job" in scope ? scope.job : null;
    const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    if (!clean) return;
    this.db.query("INSERT INTO activity_log (run, job, at, stage, level, text) VALUES (?, ?, ?, ?, ?, ?)").run(run, job, this.now().toISOString(), stage, level, clean);
    // Cap: keep the newest MAX_LINES of this scope (ids are increasing, so the line MAX_LINES back is the edge).
    const col = run !== null ? "run" : "job";
    const edge = this.db.query(`SELECT id FROM activity_log WHERE ${col} = ? ORDER BY id DESC LIMIT 1 OFFSET ?`).get(run ?? job, MAX_LINES) as { id: number } | null;
    if (edge) this.db.query(`DELETE FROM activity_log WHERE ${col} = ? AND id <= ?`).run(run ?? job, edge.id);
  }

  /** The lines of a run or a job, oldest first. */
  lines(scope: Scope): LogLine[] {
    const col = "run" in scope ? "run" : "job";
    const ref = "run" in scope ? scope.run : (scope as { job: number }).job;
    const rows = this.db.query(`SELECT id, at, stage, level, text FROM activity_log WHERE ${col} = ? ORDER BY id`).all(ref) as { id: number; at: string; stage: string; level: string; text: string }[];
    return rows.map((r) => ({ id: r.id, at: r.at, stage: r.stage, level: (r.level === "good" || r.level === "bad" ? r.level : "") as Level, text: r.text }));
  }

  /** Start a smaller job: it is recorded, listed, and says what it does while it runs. */
  startJob(kind: JobKind, title: string, total: number | null = null): number {
    const id = Number(this.db.query("INSERT INTO jobs (kind, title, status, started_at, total, done) VALUES (?, ?, 'running', ?, ?, ?)").run(kind, title, this.now().toISOString(), total, total === null ? null : 0).lastInsertRowid);
    this.log({ job: id }, kind, `${title}: started`);
    this.poke();
    return id;
  }

  /** The `say` of a job: a line to its log, and the live line with its progress. */
  jobSay(id: number, stage = ""): Say {
    return (text, how = {}) => {
      this.log({ job: id }, stage, text, how.level ?? "");
      this.db.query("UPDATE jobs SET line = ?, done = COALESCE(?, done), total = COALESCE(?, total) WHERE id = ? AND status = 'running'").run(text.slice(0, MAX_TEXT), how.done ?? null, how.total ?? null, id);
      this.poke();
    };
  }

  finishJob(id: number, status: Exclude<JobStatus, "running">, result: string): void {
    this.db.query("UPDATE jobs SET status = ?, result = ?, finished_at = ?, line = '' WHERE id = ?").run(status, result.slice(0, MAX_TEXT), this.now().toISOString(), id);
    this.log({ job: id }, "", result || status, status === "failed" ? "bad" : "good");
    this.poke();
  }

  jobs(n = 20): JobView[] {
    return (this.db.query("SELECT * FROM jobs ORDER BY id DESC LIMIT ?").all(n) as JobRow[]).map(jobView);
  }

  job(id: number): JobView | null {
    const r = this.db.query("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | null;
    return r ? jobView(r) : null;
  }

  /** The job that runs now, as the "now" line. */
  nowJob(): Now | null {
    const r = this.db.query("SELECT * FROM jobs WHERE status = 'running' ORDER BY id DESC LIMIT 1").get() as JobRow | null;
    if (!r) return null;
    return { kind: "job", id: r.id, short: SHORT[r.kind as JobKind] ?? r.kind, step: null, of: null, title: r.title, line: r.line || `${r.title}: started`, done: r.done, total: r.total };
  }

  view(): JobsView {
    return { jobs: this.jobs(), now: this.nowJob() };
  }

  private poke(): void {
    this.rev++;
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const w of waiting) w();
  }

  /** The jobs as they change: a snapshot now, one after each change, ending when none runs. Nothing when none runs at the start. */
  async *watch(): AsyncGenerator<JobsView> {
    if (!this.nowJob()) return;
    for (;;) {
      const rev = this.rev;
      const v = this.view();
      yield v;
      if (!v.now) return;
      if (this.rev === rev) await new Promise<void>((resolve) => this.waiters.add(resolve));
    }
  }
}

/** Two streams as one: each value as it comes, until both have ended. */
export async function* merge<T>(...streams: AsyncGenerator<T>[]): AsyncGenerator<T> {
  const next = (i: number) => streams[i]!.next().then((r) => ({ i, r }));
  const open = new Map<number, ReturnType<typeof next>>(streams.map((_, i) => [i, next(i)]));
  try {
    while (open.size) {
      const { i, r } = await Promise.race(open.values());
      if (r.done) open.delete(i);
      else {
        yield r.value;
        open.set(i, next(i));
      }
    }
  } finally {
    await Promise.allSettled(streams.map((s) => s.return(undefined)));
  }
}

/** The site rows of a search as lines: say what changed since the last snapshot. `prev` is kept by the caller between calls. */
export function saySites(prev: Map<string, string>, sites: { site: string; name: string; status: string; searches: number; found: number; added: number; reason: string }[], say: Say): void {
  const finished = sites.filter((s) => s.status !== "waiting" && s.status !== "running").length;
  for (const s of sites) {
    if (prev.get(s.site) === s.status) continue;
    prev.set(s.site, s.status);
    const total = sites.length;
    if (s.status === "running") say(`${s.name}: searching`, { total, done: finished });
    else if (s.status === "done") say(`${s.name}: ${s.searches} ${s.searches === 1 ? "search" : "searches"}, ${s.found} found, ${s.added} new`, { total, done: finished });
    else if (s.status === "failed") say(`${s.name}: it did not answer${s.reason ? `, ${s.reason.slice(0, 120)}` : ""}`, { level: "bad", total, done: finished });
    else if (s.status === "skipped") say(`${s.name}: skipped${s.reason ? `, ${s.reason.slice(0, 120)}` : ""}`, { total, done: finished });
  }
}

/** "Search more sources" runs outside a night: record it as a smaller job, with a line for each site, and end it with the result. */
export function trackSearch(activity: Activity, scout: { watch(): AsyncGenerator<{ sites: Parameters<typeof saySites>[1] }>; done(): Promise<{ sites: { name: string; status: string; found: number; added: number; capped: boolean; paused?: boolean; reason?: string }[] }> }, cap: number): void {
  const id = activity.startJob("search", "Search more sources", null);
  const say = activity.jobSay(id, "search");
  void (async () => {
    try {
      const told = new Map<string, string>();
      for await (const v of scout.watch()) saySites(told, v.sites, say);
      const end = await scout.done();
      const tried = end.sites.filter((s) => s.status === "done" || s.status === "failed");
      const failed = end.sites.filter((s) => s.status === "failed").length;
      const capped = end.sites.filter((s) => s.capped);
      const paused = end.sites.filter((s) => s.paused);
      const notes = [...capped.map((s) => capNote(s.name, cap)), ...paused.map((s) => `${s.name}: ${s.reason ?? ""}`)].filter(Boolean);
      const text = tried.length === 0 ? (notes.length ? notes.join(" ") : "no site was searched") : `${end.sites.reduce((n, s) => n + s.found, 0)} found · ${end.sites.reduce((n, s) => n + s.added, 0)} new${failed ? ` · ${failed} could not be searched` : ""}`;
      activity.finishJob(id, tried.length > 0 && failed === tried.length ? "failed" : "done", text);
    } catch (e) {
      activity.finishJob(id, "failed", e instanceof Error ? e.message : String(e));
    }
  })();
}
