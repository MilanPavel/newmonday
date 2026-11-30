/** The scheduling both background workers share (22.28.1, 22.29.2): a start after a delay, a loop of turns, sleeps that end early, a stop that waits. */

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Thrown by a worker's gate when it was told to stop. */
export class Stopped extends Error {}

export abstract class BgLoop {
  protected started = false;
  protected stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;

  constructor(protected readonly clock: Clock, private readonly startDelayMs: number) {}

  /** One turn of the worker; the loop reads its result with `pauseAfter`. */
  abstract tick(): Promise<string>;
  /** How long to wait after a turn that came to this. */
  protected abstract pauseAfter(result: string): number;

  protected now(): Date {
    return new Date(this.clock.now());
  }

  /** Sleep that ends early when the worker is told to stop or its settings change. */
  protected nap(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let over = false;
      const end = (): void => {
        if (over) return;
        over = true;
        this.wake = null;
        resolve();
      };
      this.wake = end;
      void this.clock.sleep(ms).then(end);
    });
  }

  protected poke(): void {
    this.wake?.();
  }

  /** Start working after the delay. Without a start nothing is ever sent. `loop: false` only switches the worker on (a test drives `tick` itself). */
  start(loop = true): void {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    if (loop) this.loop = this.go();
  }

  private async go(): Promise<void> {
    await this.nap(this.startDelayMs);
    while (!this.stopping) {
      let r = "idle";
      try {
        r = await this.tick();
      } catch (e) {
        if (e instanceof Stopped) break;
        r = "backoff";
      }
      if (this.stopping) break;
      await this.nap(this.pauseAfter(r));
    }
  }

  /** Stop at once: a sleep ends, and the loop is awaited. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.started = false;
    this.poke();
    await this.loop?.catch(() => undefined);
    this.loop = null;
  }
}
