import type { Database } from "bun:sqlite";
import { ADAPTERS } from "./feeds/adapters.ts";
import { ingest, type IngestResult } from "./feeds/ingest.ts";
import type { Adapter, Http } from "./feeds/types.ts";
import { REAL_TIMER, type Timer } from "./night.ts";

/** The hourly read runs from this local hour up to, but not at, the second one. The night has the rest. */
export const DAY_FROM = 6;
export const DAY_TO = 22;

export type HourlyDeps = {
  db: Database;
  /** The same HTTP client the night read uses, so its one limiter holds for both. */
  http: Http | undefined;
  now: () => Date;
  /** True while the night shift runs: the hourly read waits for the next hour. */
  nightRunning: () => boolean;
  timer?: Timer;
  adapters?: Adapter[];
};

export type HourlyOutcome = { read: true; result: IngestResult } | { read: false; why: string };

/** The next full hour after `now`, local time. */
export function nextHour(now: Date): Date {
  const next = new Date(now);
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return next;
}

/**
 * The hourly read: during the day, once an hour, the feeds that answer a conditional request are asked "anything
 * new?". Most answers are a 304. It reads and closes ads like the night read does and nothing more: it never
 * calls golem or any model, and scoring stays at night within the budget.
 */
export class HourlyRead {
  private handle: unknown = null;
  private stopped = true;
  private active = false;
  private job: Promise<unknown> = Promise.resolve();
  private readonly timer: Timer;

  constructor(private readonly d: HourlyDeps) {
    this.timer = d.timer ?? REAL_TIMER;
  }

  running(): boolean {
    return this.active;
  }

  /** Resolves when the read under way (if any) is over. */
  idle(): Promise<unknown> {
    return this.job;
  }

  start(): void {
    this.stopped = false;
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.handle !== null) this.timer.clear(this.handle);
    this.handle = null;
  }

  private arm(): void {
    this.handle = this.timer.set(() => this.fire(), +nextHour(this.d.now()) - +this.d.now());
  }

  private fire(): void {
    this.handle = null;
    if (this.stopped) return;
    this.job = this.read().catch(() => undefined);
    this.arm();
  }

  /** One hourly read now, or the reason it did not happen. Never throws. */
  async read(): Promise<HourlyOutcome> {
    const hour = this.d.now().getHours();
    if (!this.d.http) return { read: false, why: "this server has no network access to the feeds" };
    if (hour < DAY_FROM || hour >= DAY_TO) return { read: false, why: "it is night: the night shift reads the feeds" };
    if (this.d.nightRunning()) return { read: false, why: "the night shift is running" };
    if (this.active) return { read: false, why: "the last hourly read is still running" };
    this.active = true;
    try {
      return { read: true, result: await ingest(this.d.db, { http: this.d.http, adapters: this.d.adapters ?? ADAPTERS, kind: "hourly", now: this.d.now }) };
    } catch (e) {
      return { read: false, why: e instanceof Error ? e.message : String(e) };
    } finally {
      this.active = false;
    }
  }
}
