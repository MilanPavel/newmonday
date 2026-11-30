import { GolemError, errorFromResponse, type Problem } from "./errors.ts";
import { readSse } from "./sse.ts";
import { ENDED, type ChatMessage, type GolemRuns, type Review, type RunEvent, type RunState, type RunStatus, type Verdict } from "./types.ts";

const STATES: readonly RunState[] = ["submitted", "working", "input-required", "completed", "failed", "canceled"];

export type HttpOptions = {
  /** Where `golem serve` listens, such as `http://golem:8080`. */
  url: string;
  /** A `gk_app_...` key. Sent as a bearer token, never logged. */
  key: string;
  /** The app's id for the person, for runs this process did not start. `start` takes its own. */
  user: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Waits between retries and reconnects. A test hands in one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Tries for one call refused with 429 or 503, the first included. Default 4. */
  attempts?: number;
  /** Consecutive failed connections of an event stream before giving up. Default 8. */
  reconnects?: number;
  /** How long a stream may be silent. golem sends a keepalive every 15 s. Default 45 s. */
  idleMs?: number;
  /** One call's time limit, streams excepted. Default 30 s. */
  timeoutMs?: number;
};

type Interrupt = { id: string; ask?: string; draft?: unknown };
type RunBody = {
  id: string;
  status: string;
  error?: { message?: string } | null;
  output?: { result?: unknown } | null;
  interrupts?: Interrupt[];
  usage?: { cost_usd?: number };
};

function state(value: string): RunState {
  if ((STATES as readonly string[]).includes(value)) return value as RunState;
  throw new Error(`golem sent a run state this app does not know: ${value}`);
}

/** Seconds from a `Retry-After` header: a number, or an HTTP date. Null when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (header.trim() !== "" && Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

const MAX_WAIT_MS = 60_000;

/**
 * The runs on a served golem, over its HTTP API (`docs/api/serve-v1.yaml` in golem) with plain
 * `fetch`. Every call after `start` carries the `user` that started the run, or `options.user`.
 */
export function httpRuns(options: HttpOptions): GolemRuns {
  const base = options.url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts = options.attempts ?? 4;
  const reconnects = options.reconnects ?? 8;
  const idleMs = options.idleMs ?? 45_000;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const users = new Map<string, string>();
  /** Answers given for a run that has more than one open review, until all are given. */
  const pending = new Map<string, Map<string, { id: string; verdict: Verdict; text?: string }>>();

  const userOf = (id: string) => users.get(id) ?? options.user;
  const backoff = (attempt: number) => Math.min(MAX_WAIT_MS, 500 * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2);

  async function problemOf(res: Response): Promise<Problem | null> {
    try {
      return (await res.json()) as Problem;
    } catch {
      return null;
    }
  }

  /** One call. Retries 429 and 503 (not a spent budget), honouring Retry-After. Nothing else. */
  async function call(
    method: "GET" | "POST",
    path: string,
    init: { query?: Record<string, string>; body?: unknown; headers?: Record<string, string>; stream?: boolean; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const url = `${base}${path}${init.query ? `?${new URLSearchParams(init.query)}` : ""}`;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method,
          headers: {
            authorization: `Bearer ${options.key}`,
            accept: init.stream ? "text/event-stream" : "application/json",
            ...(init.body === undefined ? {} : { "content-type": "application/json" }),
            ...init.headers,
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: init.stream ? init.signal : AbortSignal.timeout(timeoutMs),
        });
      } catch (cause) {
        const why = cause instanceof Error ? cause.message : String(cause);
        throw new GolemError(`cannot reach golem at ${base}: ${why}`, "unreachable", 0, "", null);
      }
      if (res.ok) return res;
      const problem = await problemOf(res);
      const error = errorFromResponse(res.status, problem, res.headers.get("x-request-id"));
      const transient = (res.status === 429 && error.code !== "budget_exceeded") || res.status === 503;
      if (!transient || attempt >= attempts) throw error;
      await sleep(Math.min(MAX_WAIT_MS, retryAfterMs(res.headers.get("retry-after")) ?? backoff(attempt)));
    }
  }

  const run = async (id: string): Promise<RunBody> =>
    (await (await call("GET", `/v1/runs/${encodeURIComponent(id)}`, { query: { user: userOf(id) } })).json()) as RunBody;

  const toStatus = (body: RunBody): RunStatus => ({
    id: body.id,
    state: state(body.status),
    error: body.error?.message ?? null,
    reviews: (body.interrupts ?? []).map((i): Review => ({ interrupt: i.id, ask: i.ask ?? "", draft: i.draft })),
  });

  const status = async (id: string) => toStatus(await run(id));

  async function* events(id: string): AsyncGenerator<RunEvent> {
    const first = await status(id);
    yield { kind: "state", state: first.state, error: first.error };
    if (ENDED.includes(first.state)) return;
    let last = 0; // the sequence number of the last event seen
    let shown: RunState = first.state;
    let error: string | null = null;
    let failures = 0;
    for (;;) {
      try {
        const res = await call("GET", `/v1/runs/${encodeURIComponent(id)}/events`, {
          query: { user: userOf(id) },
          headers: last > 0 ? { "last-event-id": String(last) } : {},
          stream: true,
        });
        if (res.body === null) throw new Error("golem sent no event stream");
        for await (const message of readSse(res.body, idleMs)) {
          failures = 0;
          const seq = Number(message.id);
          if (Number.isInteger(seq)) last = seq;
          const data = JSON.parse(message.data) as Record<string, unknown>;
          if (message.event === "run.error") {
            error = typeof data["message"] === "string" ? data["message"] : null;
          } else if (message.event === "step.started" || message.event === "step.finished") {
            yield {
              kind: "step",
              key: String(data["key"]),
              title: String(data["title"] ?? ""),
              status: message.event === "step.started" ? "running" : String(data["status"]),
            };
          } else if (message.event === "run.status") {
            const next = state(String(data["status"]));
            if (next === shown) continue;
            shown = next;
            if (next === "failed" && error === null) error = (await status(id)).error;
            yield { kind: "state", state: next, error: next === "failed" ? error : null };
            if (ENDED.includes(next)) return;
          }
        }
      } catch (cause) {
        // A refusal golem meant (wrong key, unknown run) ends it; a dropped line does not.
        if (cause instanceof GolemError && cause.kind !== "unreachable" && cause.kind !== "busy" && cause.kind !== "server") throw cause;
        if (failures + 1 >= reconnects) {
          if (cause instanceof GolemError) throw cause;
          throw new GolemError(`the event stream of run ${id} kept dropping: ${cause instanceof Error ? cause.message : String(cause)}`, "unreachable", 0, "", null);
        }
      }
      failures++;
      await sleep(backoff(failures));
    }
  }

  /** The text pieces of a streamed chat completion (`docs/api/serve.md`, Chat). */
  async function* chat(agent: string, messages: ChatMessage[], who: { user: string }, signal?: AbortSignal): AsyncGenerator<string> {
    let res: Response;
    try {
      res = await call("POST", "/v1/chat/completions", {
        body: { model: agent, messages, stream: true, user: who.user },
        stream: true,
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      if (signal?.aborted) return;
      throw cause;
    }
    if (res.body === null) throw new GolemError("golem sent no answer stream", "server", res.status, "", null);
    let finished = false;
    try {
      for await (const message of readSse(res.body, idleMs)) {
        if (message.data === "[DONE]") {
          finished = true;
          return;
        }
        const data = JSON.parse(message.data) as { error?: { message?: unknown; code?: unknown }; choices?: { delta?: { content?: unknown } }[] };
        if (data.error) {
          const code = typeof data.error.code === "string" ? data.error.code : "";
          throw new GolemError(`golem stopped the answer: ${typeof data.error.message === "string" ? data.error.message : "no reason given"}${code ? ` [${code}]` : ""}`, "server", 0, code, null);
        }
        const piece = data.choices?.[0]?.delta?.content;
        if (typeof piece === "string" && piece !== "") yield piece;
      }
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof GolemError) throw cause;
      throw new GolemError(`the answer was cut off: ${cause instanceof Error ? cause.message : String(cause)}`, "unreachable", 0, "", null);
    }
    if (!finished && !signal?.aborted) throw new GolemError("the answer was cut off before golem finished it", "unreachable", 0, "", null);
  }

  return {
    chat,
    async start(name, input, who) {
      const res = await call("POST", `/v1/workflows/${encodeURIComponent(name)}/runs`, {
        body: { input, user: who.user },
        headers: { "idempotency-key": crypto.randomUUID() },
      });
      const id = ((await res.json()) as RunBody).id;
      users.set(id, who.user);
      return id;
    },
    status,
    // golem's run says the cost of its steps and nothing else: no call count and no model name over HTTP.
    async usage(id) {
      const cost = (await run(id)).usage?.cost_usd;
      return { calls: null, costUsd: typeof cost === "number" ? cost : null, model: null };
    },
    async output(id) {
      const body = await run(id);
      const now = state(body.status);
      if (now !== "completed") throw new Error(`run ${id} is ${now}, it has no output`);
      return body.output?.result ?? null;
    },
    events,
    async cancel(id) {
      if (ENDED.includes((await status(id)).state)) return false;
      await call("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`, { query: { user: userOf(id) } });
      return true;
    },
    async answer(id, interrupt, verdict, text) {
      if (verdict === "edit" && !text) throw new Error("an edit needs the person's text");
      const open = (await status(id)).reviews.map((r) => r.interrupt);
      if (!open.includes(interrupt)) {
        throw new GolemError(`run ${id} has no open review ${interrupt}`, "conflict", 409, "run_not_waiting", null);
      }
      const given = pending.get(id) ?? new Map();
      given.set(interrupt, { id: interrupt, verdict, ...(text === undefined ? {} : { text }) });
      pending.set(id, given);
      // golem wants every open review answered in one call; wait until the app has answered them all.
      if (!open.every((key) => given.has(key))) return;
      pending.delete(id);
      await call("POST", `/v1/runs/${encodeURIComponent(id)}/resume`, {
        // The contract has no `user` on resume (the key is what proves the app); a server that reads one gets it.
        query: { user: userOf(id) },
        body: { answers: open.map((key) => given.get(key)) },
        headers: { "idempotency-key": crypto.randomUUID() },
      });
    },
  };
}
