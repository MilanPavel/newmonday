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
