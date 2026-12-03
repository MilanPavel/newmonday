import type { Database } from "bun:sqlite";
import type { Activity } from "./activity.ts";
import { applyResolution, buildCandidates, bump, employersCap, markFollowed, markResolving, nextCandidate, reconcile, todayCount, waitingCount } from "./candidates.ts";
import { BgLoop, realClock, type Clock } from "./bgLoop.ts";
import type { CompanyFeed, Resolution } from "./resolver.ts";
import type { Turn } from "./turn.ts";

/**
 * Candidate employers resolved in the background (22.29.2). One worker in the server process takes the best waiting candidate (`nextCandidate`), asks the
 * company resolver where its jobs live, and keeps the answer. A board with open jobs at home that fit the owner's roles is followed by itself; any other
 * board found becomes a suggestion; a company on a system the app cannot read yet is only counted.
 *
 * Pace and network: the resolver keeps one outside request every 2 seconds per site for everyone who asks it (the owner's own "Add a company" goes through the
 * same pacer), and asks the hiring systems side by side, so a company costs a few seconds and not a minute. The worker sends nothing while the owner's request, the night or the places queue is running, and it shares the outside turn with the places worker
 * (`Turn`): one of the two works at a time, and each lets the other go first when the other waits. After every candidate it rests REST_MS. Its own daily cap
 * (candidates a day, a run setting, 0 turns it off).
 */

export const START_DELAY_MS = 60_000;
/** The rest after a candidate. Short: the places worker gets its turn through its wish (`Turn`), not through a long rest. */
export const REST_MS = 3_000;
/** The candidates are made again from the data when they are older than this. */
export const REBUILD_MS = 600_000;

export type TickResult = "off" | "paused" | "busy" | "capped" | "idle" | "worked" | "backoff";

export type EmployersStatus = {
  /** running: working or waiting for its turn; paused: by the owner, by a request of the owner, or by today's cap; off: not started, cap 0, or no network. */
  state: "running" | "paused" | "off";
  why: string;
  paused: boolean;
  waiting: number;
  today: { resolved: number; followed: number };
  cap: number;
  current: { company: string } | null;
};

export type EmployersDeps = {
  db: Database;
  /** The company resolver (one pace for everyone). Without it the worker is off. */
  resolve: ((ask: { name: string }) => Promise<Resolution>) | null;
  /** Follow a board and read it; resolves when the first read is over. */
  follow: (o: { name: string; feed: CompanyFeed; slug: string }) => Promise<void>;
  clock?: Clock;
  /** True while the owner's own request, the night or the places queue runs: the worker sends nothing then. */
  busy?: () => boolean;
  turn?: Turn;
  activity?: Activity;
  startDelayMs?: number;
  restMs?: number;
};

export class EmployersBackground extends BgLoop {
  private cur: EmployersStatus["current"] = null;
  private builtAt = -Infinity;
  private done = 0;

  constructor(private readonly d: EmployersDeps) {
    super(d.clock ?? realClock, d.startDelayMs ?? START_DELAY_MS);
  }

  private paused(): boolean {
    return (this.d.db.query("SELECT value FROM meta WHERE key = 'employers_bg_paused'").get() as { value: string } | null)?.value === "1";
  }

  setPaused(on: boolean): void {
    this.d.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('employers_bg_paused', ?)").run(on ? "1" : "0");
    this.poke();
  }

  /** Make the candidates again at the next turn (a setting changed). */
  refresh(): void {
    this.builtAt = -Infinity;
    this.poke();
  }

  private idleReason(): { result: TickResult; why: string } | null {
    if (!this.started) return { result: "off", why: "the background worker is not running" };
    if (!this.d.resolve) return { result: "off", why: "this server has no network" };
    const cap = employersCap(this.d.db);
    if (cap <= 0) return { result: "off", why: "the daily cap is 0" };
    if (this.paused()) return { result: "paused", why: "paused by you" };
    if (this.d.busy?.()) return { result: "busy", why: "your request or the run is using the network" };
    if (todayCount(this.d.db, this.now()).resolved >= cap) return { result: "capped", why: `today's cap of ${cap} companies is reached; it goes on tomorrow` };
    return null;
  }

  /** One turn: the best waiting candidate, resolved, kept, and followed when it fits. A service that did not answer leaves the candidate waiting for later. */
  override async tick(): Promise<TickResult> {
    const idle = this.idleReason();
    if (idle) return idle.result;
    if (this.d.turn && !this.d.turn.take("employers")) return "busy";
    try {
      return await this.work();
    } finally {
      this.d.turn?.give("employers");
    }
  }

  private async work(): Promise<TickResult> {
    const db = this.d.db;
    const resolve = this.d.resolve;
    if (!resolve) return "off";
    if (this.clock.now() - this.builtAt >= REBUILD_MS) {
      buildCandidates(db, this.now());
      this.builtAt = this.clock.now();
    } else reconcile(db, this.now());
    const next = nextCandidate(db, this.now());
    if (!next) return "idle";
    markResolving(db, next.key);
    this.cur = { company: next.name };
    try {
      let r: Resolution;
      try {
        r = await resolve({ name: next.name });
      } catch {
        r = { notFound: true, tried: [], incomplete: true };
      }
      if (this.stopping) {
        db.query("UPDATE candidates SET state = 'waiting' WHERE company_key = ? AND state = 'resolving'").run(next.key);
        return "paused";
      }
      const out = applyResolution(db, next.key, r, this.now());
      bump(db, this.now(), "resolved");
      this.done++;
      if (out.follow && !("notFound" in r)) await this.followIt(next.key, next.name, r.feed, r.slug);
      if (this.done % 50 === 0) this.say();
      return out.state === "waiting" ? "backoff" : "worked";
    } finally {
      this.cur = null;
    }
  }

  /** Follow a board that fits, unless the owner decided otherwise a moment ago. */
  private async followIt(key: string, name: string, feed: CompanyFeed, slug: string): Promise<void> {
    const db = this.d.db;
    const now = this.now();
    const row = db.query("SELECT state FROM candidates WHERE company_key = ?").get(key) as { state: string } | null;
    if (row?.state !== "suggested") return;
    if (db.query("SELECT 1 FROM companies WHERE feed = ? AND slug = ?").get(feed, slug)) {
      markFollowed(db, key, { auto: false, now });
      return;
    }
    try {
      await this.d.follow({ name, feed, slug });
    } catch {
      return;
    }
    markFollowed(db, key, { auto: true, now });
    bump(db, now, "followed");
  }

  /** A line in the activity log for every 50 candidates: a smaller job, started and finished at once. */
  private say(): void {
    const act = this.d.activity;
    if (!act) return;
    const t = todayCount(this.d.db, this.now());
    act.finishJob(act.startJob("places", "Looking for employers in the background"), "done", `${t.resolved} companies looked up today, ${t.followed} followed`);
  }

  protected pauseAfter(r: TickResult): number {
    return r === "worked" ? (this.d.restMs ?? REST_MS) : r === "busy" ? 15_000 : r === "backoff" ? 60_000 : r === "idle" ? 300_000 : r === "capped" ? 600_000 : 30_000;
  }

  status(): EmployersStatus {
    const idle = this.idleReason();
    return {
      state: !idle ? "running" : idle.result === "off" ? "off" : "paused",
      why: idle?.why ?? "",
      paused: this.paused(),
      waiting: waitingCount(this.d.db, this.now()),
      today: todayCount(this.d.db, this.now()),
      cap: employersCap(this.d.db),
      current: this.cur,
    };
  }
}
