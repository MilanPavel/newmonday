import { existsSync } from "node:fs";
import { ENDED, type GolemRuns, type RunEvent } from "./types.ts";

/** How the app reaches golem. `get` connects on first use and says plainly why it could not. */
export interface GolemHub {
  get(): Promise<GolemRuns>;
}

/** Where `get` fails: the text is shown to the person as it is. */
export class GolemUnavailable extends Error {
  override readonly name = "GolemUnavailable";
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Rejects with `GolemUnavailable` when `p` has not settled in `ms`. */
function within<T>(what: string, ms: number, p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new GolemUnavailable(`golem did not answer (${what}, ${Math.round(ms / 1000)} s)`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The calls of `runs`, each with a time limit, so a daemon that is not there fails fast instead of waiting for ever. */
export function withLimits(runs: GolemRuns, ms: number): GolemRuns {
  return {
    // A chat answer may take as long as a model does; the stream's own idle limit guards it.
    chat: (agent, messages, who, signal) => runs.chat(agent, messages, who, signal),
    ...(runs.check ? { check: () => within("check", ms, runs.check!()) } : {}),
    start: (name, input, who) => within("start", ms, runs.start(name, input, who)),
    status: (id) => within("status", ms, runs.status(id)),
    output: (id) => within("output", ms, runs.output(id)),
    cancel: (id) => within("cancel", ms, runs.cancel(id)),
    ...(runs.usage ? { usage: (id: string) => within("usage", ms, runs.usage!(id)) } : {}),
    answer: (id, interrupt, verdict, text) => within("answer", ms, runs.answer(id, interrupt, verdict, text)),
    async *events(id) {
      const it = runs.events(id)[Symbol.asyncIterator]();
      try {
        // The first event must come in time; after that a run may be quiet for as long as a model call takes.
        let next = await within("events", ms, it.next());
        while (!next.done) {
          const event: RunEvent = next.value;
          yield event;
          if (event.kind === "state" && ENDED.includes(event.state)) return;
          next = await it.next();
        }
      } finally {
        // Not awaited: an iterator stuck on a call that never answers would hold this for ever.
        void it.return?.().catch(() => undefined);
      }
    },
  };
}

/**
 * One place that opens golem, on first use. `open` is `openRuns` with the environment; it may throw
 * (no key, a bad address); that failure is not kept, so the next call tries again. The socket
 * client reconnects by itself, so starting golem later is enough.
 */
export function lazyHub(open: () => { runs: GolemRuns; close: () => void }, ms = 8000): GolemHub {
  let held: GolemRuns | null = null;
  return {
    async get() {
      if (!held) {
        try {
          held = withLimits(open().runs, ms);
        } catch (e) {
          throw new GolemUnavailable(reason(e));
        }
      }
      return held;
    },
  };
}

/** The hub of a server started with `NEWMONDAY_GOLEM=off`: golem is never opened. */
export function offHub(): GolemHub {
  return { get: () => Promise.reject(new GolemUnavailable("golem is not reachable: switched off for this server")) };
}

/** What `socketHub` needs of the connection; `connectRuns` is the real one. */
export type SocketConnection = { runs: GolemRuns; close: () => void; state: () => { status: string } };

export type SocketHubOptions = {
  socketPath: string;
  /** Opens the connection; it may throw. */
  connect: () => SocketConnection;
  /** Is there a socket file to connect to? A missing one is the common case and needs no attempt. */
  exists?: (path: string) => boolean;
  /** First wait between two tries, doubled up to `maxMs`. */
  startMs?: number;
  maxMs?: number;
  /** Per call limit, as `lazyHub`. */
  limitMs?: number;
};

export type SocketHub = GolemHub & { start(): void; stop(): void };

/** True for the error a connect to `path` leaves when nothing listens there (no file, a stale file, no right to it). */
export function isSocketConnectError(e: unknown, path: string): boolean {
  const err = e as { syscall?: unknown; address?: unknown } | null;
  return typeof err === "object" && err !== null && err.syscall === "connect" && err.address === path;
}

const guarded = new Set<string>();

/**
 * The golem client opens its socket and only then listens for its error; Bun can raise a failed
 * connect (no file, a stale file) before that, as an uncaught exception that ends the process.
 * The client reconnects by itself, so that one error, for that one path, is dropped; anything
 * else ends the process as it would have.
 */
export function guardSocketErrors(path: string): void {
  if (guarded.has(path)) return;
  if (guarded.size === 0) {
    process.on("uncaughtException", (e) => {
      if ([...guarded].some((p) => isSocketConnectError(e, p))) return;
      console.error(e);
      process.exit(1);
    });
  }
  guarded.add(path);
}

/**
 * golem over its socket, kept in the background. Until the connection stands, `get` says golem is
 * not reachable and why; `start` tries (at once, then after 0.5 s, doubling to 30 s) so that a daemon
 * started later is found without a restart. Once connected, the client's own reconnect handles a
 * drop, and `get` reports it while the link is down. Nothing here can end the process.
 */
export function socketHub(options: SocketHubOptions): SocketHub {
  const { socketPath, connect, exists = (p) => existsSync(p), startMs = 500, maxMs = 30000, limitMs = 8000 } = options;
  let conn: SocketConnection | null = null;
  let limited: GolemRuns | null = null;
  let lastError: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = startMs;
  let stopped = false;

  function attempt(): void {
    timer = undefined;
    if (stopped || conn) return;
    if (exists(socketPath)) {
      try {
        conn = connect();
        limited = withLimits(conn.runs, limitMs);
        lastError = null;
        return;
      } catch (e) {
        lastError = reason(e);
      }
    }
    timer = setTimeout(attempt, wait);
    wait = Math.min(wait * 2, maxMs);
  }

  return {
    start() {
      if (stopped || conn || timer) return;
      guardSocketErrors(socketPath);
      attempt();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      conn?.close();
    },
    async get() {
      if (!conn || !limited) {
        throw new GolemUnavailable(`golem is not reachable: ${lastError ?? `no daemon is listening on ${socketPath}`}`);
      }
      const status = conn.state().status;
      if (status !== "connected" && status !== "connecting") {
        throw new GolemUnavailable(`golem is not reachable: the daemon on ${socketPath} is not answering`);
      }
      return limited;
    },
  };
}
