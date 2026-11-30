/** A fake `golem serve` for tests: the runs calls of docs/api/serve-v1.yaml, on a local port. */
import { ENDED, type RunState } from "./types.ts";

export type Seen = { method: string; path: string; query: URLSearchParams; headers: Headers; body: unknown };
type Interrupt = { id: string; kind: "review"; title: string; ask: string; draft: unknown };

export const KEY = "gk_app_test";
export const USER = "person-1";

const problem = (status: number, code: string, detail: string, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: `https://golem.dev/problems/${code}`, title: code, status, detail, code, request_id: "req_1" }), {
    status,
    headers: { "content-type": "application/problem+json", "x-request-id": "req_1", ...extra },
  });

export class FakeServe {
  readonly seen: Seen[] = [];
  /** What the run is. `id` is the one run the fake knows. */
  readonly id = "run_1";
  state: RunState = "working";
  error: string | undefined;
  output: unknown;
  interrupts: Interrupt[] = [];
  /** The events of the run, `id:` is the index plus one. */
  readonly log: { event: string; data: unknown }[] = [];
  /** Responses to hand out, one per request, before any real handling. */
  readonly queue: Response[] = [];
  /** Close each event stream after this many events of one connection, without ending it. */
  dropAfter: number | null = null;
  streamsOpened = 0;
  /** Leave the run `input-required` after a resume, so a test can answer again. */
  keepWaiting = false;
  /** What the run's `usage.cost_usd` says; undefined leaves `usage` empty of a cost. */
  cost: number | undefined = 0;
  /** What `POST /v1/chat/completions` answers. */
  readonly chat = {
    /** The agents the fake knows; any other `model` is a 404 `model_not_found`. */
    agents: ["interviewer"],
    /** The text pieces of the answer. A function gets the request's messages, so a test can answer by history. */
    pieces: ["Tell me about", " a pipeline you built."] as string[] | ((messages: { role: string; content: string }[]) => string[]),
    /** Send the pieces, then stay open until the client goes away. */
    hang: false,
    /** After the pieces, send an error object instead of `[DONE]`. */
    failAfter: null as string | null,
    /** Close the stream after the pieces with no `[DONE]`. */
    cutOff: false,
    /** How many answer streams the client closed before they ended. */
    cancelled: 0,
  };
  private streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private server: ReturnType<typeof Bun.serve>;

  constructor() {
    this.server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: (req) => this.handle(req) });
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  calls(method: string, path: RegExp): Seen[] {
    return this.seen.filter((s) => s.method === method && path.test(s.path));
  }

  /** Append an event; open streams get it, and end after a terminal status. */
  append(event: string, data: unknown): void {
    this.log.push({ event, data });
    for (const controller of this.streams) {
      try {
        controller.enqueue(this.frame(this.log.length, event, data));
        if (event === "run.status" && ENDED.includes((data as { status: RunState }).status)) {
          controller.close();
          this.streams.delete(controller);
        }
      } catch {
        this.streams.delete(controller);
      }
    }
  }

  private frame(seq: number, event: string, data: unknown): Uint8Array {
    return new TextEncoder().encode(`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private run() {
    const now = "2026-12-01T09:00:00Z";
    return {
      id: this.id,
      workflow: "prepare_application",
      user: USER,
      status: this.state,
      created_at: now,
      updated_at: now,
      interrupts: this.state === "input-required" ? this.interrupts : [],
      usage: this.cost === undefined ? {} : { cost_usd: this.cost },
      metadata: {},
      ...(this.state === "failed" ? { error: { code: "workflow_failed", message: this.error ?? "failed" } } : {}),
      ...(this.state === "completed" ? { output: { result: this.output ?? null, items: [] } } : {}),
    };
  }

  private json(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-request-id": "req_1", ...headers } });
  }

  private async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const text = req.method === "POST" ? await req.text() : "";
    this.seen.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body: text ? JSON.parse(text) : undefined });
    const queued = this.queue.shift();
    if (queued !== undefined) return queued;
    if (req.headers.get("authorization") !== `Bearer ${KEY}`) return problem(401, "invalid_key", "The key is wrong.");
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") return this.complete(body);
    const start = /^\/v1\/workflows\/([^/]+)\/runs$/.exec(url.pathname);
    if (start && req.method === "POST") {
      if (typeof body["user"] !== "string") return problem(400, "user_required", "user is required");
      return this.json(this.run(), 202, { location: `/v1/runs/${this.id}` });
    }
    const one = /^\/v1\/runs\/([^/]+)(\/events|\/cancel|\/resume)?$/.exec(url.pathname);
    if (!one) return problem(404, "not_found", "no such route");
    const [, id, action] = one;
    const user = url.searchParams.get("user");
    if (action !== "/resume" && user === null) return problem(400, "user_required", "user is required");
    if (id !== this.id || (user !== null && user !== USER)) return problem(404, "not_found", "no such run");
    if (action === undefined) return this.json(this.run());
    if (action === "/cancel") {
      if (!ENDED.includes(this.state)) this.state = "canceled";
      return this.json(this.run());
    }
    if (action === "/resume") {
      if (this.state !== "input-required") return problem(409, "run_not_waiting", "the run is not waiting");
      const answers = body["answers"] as { id: string; verdict: string; text?: string }[];
      if (this.interrupts.some((i) => !answers.some((a) => a.id === i.id))) return problem(422, "answers_incomplete", "answer every question");
      const reply = this.run();
      if (!this.keepWaiting) this.state = "working";
      return this.json(reply, 202);
    }
    return this.stream(req);
  }

  private complete(body: Record<string, unknown>): Response {
    const user = body["safety_identifier"] ?? body["user"];
    if (typeof user !== "string" || user === "") return problem(400, "user_required", "a chat request needs a user");
    if (typeof body["model"] !== "string" || !this.chat.agents.includes(body["model"])) return problem(404, "model_not_found", `no agent named ${String(body["model"])}`);
    if ("tools" in body) return problem(400, "tools_not_supported", "tools are not supported");
    const messages = Array.isArray(body["messages"]) ? (body["messages"] as { role: string; content: string }[]) : [];
    if (messages.at(-1)?.role !== "user") return problem(400, "invalid_request", "the last message must be from the user");
    if (body["stream"] !== true) return this.json({ choices: [{ message: { role: "assistant", content: "" } }] });
    const pieces = typeof this.chat.pieces === "function" ? this.chat.pieces(messages) : this.chat.pieces;
    const enc = new TextEncoder();
    const line = (data: unknown) => enc.encode(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
    const chunk = (delta: unknown, finish: string | null = null) => ({ id: "chatcmpl_1", object: "chat.completion.chunk", model: body["model"], choices: [{ index: 0, delta, finish_reason: finish }] });
    let at = -1;
    const out = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        at++;
        if (at === 0) return controller.enqueue(line(chunk({ role: "assistant" })));
        if (at <= pieces.length) return controller.enqueue(line(chunk({ content: pieces[at - 1] })));
        if (this.chat.hang) await new Promise<void>(() => undefined);
        if (this.chat.failAfter !== null) {
          controller.enqueue(line({ error: { message: this.chat.failAfter, type: "server_error", code: "model_failed" } }));
          return controller.close();
        }
        if (this.chat.cutOff) return controller.close();
        if (at === pieces.length + 1) return controller.enqueue(line(chunk({}, "stop")));
        controller.enqueue(line("[DONE]"));
        controller.close();
      },
      cancel: () => {
        this.chat.cancelled++;
      },
    });
    return new Response(out, { headers: { "content-type": "text/event-stream", "x-request-id": "req_1" } });
  }

  private stream(req: Request): Response {
    this.streamsOpened++;
    const after = Number(req.headers.get("last-event-id") ?? new URL(req.url).searchParams.get("starting_after") ?? 0);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const replay = this.log.slice(after);
        for (const [i, e] of replay.entries()) {
          if (this.dropAfter !== null && sent >= this.dropAfter) {
            controller.close();
            return;
          }
          controller.enqueue(this.frame(after + i + 1, e.event, e.data));
          sent++;
          if (e.event === "run.status" && ENDED.includes((e.data as { status: RunState }).status)) {
            controller.close();
            return;
          }
        }
        this.streams.add(controller);
      },
      cancel: () => undefined,
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "x-request-id": "req_1" } });
  }

  stop(): void {
    for (const controller of this.streams) {
      try {
        controller.close();
      } catch {
        // already closed
      }
    }
    void this.server.stop(true);
  }
}
