import { afterEach, describe, expect, test } from "bun:test";
import { runContract, type Harness } from "./contract.ts";
import { GolemError } from "./errors.ts";
import { FakeServe, KEY, USER } from "./http.fake.ts";
import { httpRuns, retryAfterMs, type HttpOptions } from "./http.ts";
import { chooseGolem } from "./select.ts";
import { readSse } from "./sse.ts";
import type { RunEvent } from "./types.ts";

let fake: FakeServe;
let sleeps: number[] = [];

function runs(extra: Partial<HttpOptions> = {}) {
  sleeps = [];
  return httpRuns({
    url: fake.url,
    key: KEY,
    user: USER,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
}

const problem = (status: number, code: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: "x", title: code, status, detail: `${code} happened`, code, request_id: "req_9" }), {
    status,
    headers: { "content-type": "application/problem+json", ...headers },
  });

async function collect(iterable: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  for await (const e of iterable) out.push(e);
  return out;
}

async function httpHarness(): Promise<Harness> {
  fake = new FakeServe();
  fake.keepWaiting = true;
  return {
    runs: runs(),
    id: fake.id,
    set(run) {
      fake.state = run.state;
      fake.error = run.error;
      fake.output = run.output;
      fake.interrupts = (run.reviews ?? []).map((r) => ({ id: r.interrupt, kind: "review", title: "Review", ask: r.ask, draft: r.draft }));
    },
    async listening() {
      while (fake.streamsOpened === 0) await new Promise((r) => setTimeout(r, 5));
    },
    emit(event, other = false) {
      if (other) return; // a stream carries one run; another run's events never arrive
      if (event.kind === "step") {
        fake.append("step.finished", { key: event.key, kind: "agent", title: event.title, status: event.status });
        return;
      }
      if (event.error !== null) fake.append("run.error", { code: "workflow_failed", message: event.error });
      fake.state = event.state;
      fake.append("run.status", { status: event.state });
    },
    started: () =>
      fake.calls("POST", /\/runs$/).map((c) => ({ name: c.path.split("/")[3] ?? "", input: (c.body as { input: unknown }).input })),
    answered: () =>
      fake.calls("POST", /\/resume$/).flatMap((c) =>
        (c.body as { answers: { id: string; verdict: string; text?: string }[] }).answers.map((a) => ({
          interrupt: a.id,
          verdict: a.verdict,
          ...(a.text === undefined ? {} : { text: a.text }),
        })),
      ),
    cancelled: () => fake.calls("POST", /\/cancel$/).length,
    stop: () => fake.stop(),
  };
}

runContract("http", httpHarness);

describe("http", () => {
  afterEach(() => fake.stop());

  test("start sends the key, an idempotency key, and the person's id in the body", async () => {
    fake = new FakeServe();
    const id = await runs().start("score_one", { posting: { id: "1" } }, { user: "person-7" });
    expect(id).toBe("run_1");
    const call = fake.calls("POST", /runs$/)[0];
    expect(call?.path).toBe("/v1/workflows/score_one/runs");
    expect(call?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call?.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.body).toEqual({ input: { posting: { id: "1" } }, user: "person-7" });
  });

  test("every later call carries the user of the run", async () => {
    fake = new FakeServe();
    fake.state = "input-required";
    fake.interrupts = [{ id: "review", kind: "review", title: "t", ask: "a", draft: 1 }];
    const r = runs();
    await r.status("run_1");
    await r.cancel("run_1");
    fake.state = "input-required";
    await r.answer("run_1", "review", "approve");
    fake.state = "completed";
    await r.output("run_1");
    await collect(r.events("run_1"));
    const gets = fake.seen.filter((s) => s.method === "GET" || s.path.endsWith("cancel"));
    expect(gets.length).toBeGreaterThan(4);
    for (const s of gets) expect(s.query.get("user")).toBe(USER);
  });

  test("a start with a retry reuses its idempotency key", async () => {
    fake = new FakeServe();
    fake.queue.push(problem(503, "draining", { "retry-after": "1" }));
    await runs().start("intake", {}, { user: USER });
    const keys = fake.calls("POST", /runs$/).map((c) => c.headers.get("idempotency-key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test("a wrong key is 'unauthorized', says so, does not leak the key, and is not retried", async () => {
    fake = new FakeServe();
    const error = await httpRuns({ url: fake.url, key: "gk_app_wrong", user: USER }).status("run_1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GolemError);
    const e = error as GolemError;
    expect([e.kind, e.status, e.code, e.requestId]).toEqual(["unauthorized", 401, "invalid_key", "req_1"]);
    expect(e.message).toContain("GOLEM_KEY");
    expect(e.message).not.toContain("gk_app_wrong");
    expect(fake.seen).toHaveLength(1);
  });

  test("each class of problem becomes a typed error and is not retried", async () => {
    const cases: [number, string, string][] = [
      [400, "user_required", "invalid"],
      [404, "not_found", "not_found"],
      [409, "idempotency_conflict", "conflict"],
      [410, "events_expired", "gone"],
      [413, "payload_too_large", "invalid"],
      [422, "input_invalid", "invalid"],
      [500, "internal_error", "server"],
      [502, "upstream_error", "server"],
    ];
    for (const [status, code, kind] of cases) {
      fake = new FakeServe();
      fake.queue.push(problem(status, code));
      const e = (await runs().status("run_1").catch((x: unknown) => x)) as GolemError;
      expect([e.kind, e.status, e.code, e.requestId]).toEqual([kind, status, code, "req_9"]);
      expect(e.message).toContain(`${code} happened`);
      expect(fake.seen).toHaveLength(1);
      expect(sleeps).toEqual([]);
      fake.stop();
    }
    fake = new FakeServe();
  });

  test("a body that is not a problem document still gives a typed error", async () => {
    fake = new FakeServe();
    fake.queue.push(new Response("<html>bad gateway</html>", { status: 502 }));
    const e = (await runs().status("run_1").catch((x: unknown) => x)) as GolemError;
    expect([e.kind, e.status, e.code]).toEqual(["server", 502, ""]);
  });

  test("429 waits Retry-After and tries again", async () => {
    fake = new FakeServe();
    fake.queue.push(problem(429, "rate_limited", { "retry-after": "2" }));
    expect((await runs().status("run_1")).state).toBe("working");
    expect(sleeps).toEqual([2000]);
    expect(fake.seen).toHaveLength(2);
  });

  test("503 without Retry-After backs off, longer each time, and gives up after the attempts", async () => {
    fake = new FakeServe();
    for (let i = 0; i < 4; i++) fake.queue.push(problem(503, "not_ready"));
    const e = (await runs({ attempts: 4 }).status("run_1").catch((x: unknown) => x)) as GolemError;
    expect([e.kind, e.status, e.code]).toEqual(["busy", 503, "not_ready"]);
    expect(fake.seen).toHaveLength(4);
    expect(sleeps).toHaveLength(3);
    // 500 ms, 1 s, 2 s, each between half and all of it
    [500, 1000, 2000].forEach((full, i) => {
      expect(sleeps[i]).toBeGreaterThanOrEqual(full / 2);
      expect(sleeps[i]).toBeLessThanOrEqual(full);
    });
  });

  test("a spent budget is a 429 that is not retried", async () => {
    fake = new FakeServe();
    fake.queue.push(problem(429, "budget_exceeded", { "retry-after": "60" }));
    const e = (await runs().status("run_1").catch((x: unknown) => x)) as GolemError;
    expect([e.kind, e.code]).toEqual(["busy", "budget_exceeded"]);
    expect(fake.seen).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test("Retry-After is read as seconds or as a date, and capped", async () => {
    expect(retryAfterMs("3")).toBe(3000);
    expect(retryAfterMs(null)).toBeNull();
    expect(retryAfterMs("soon")).toBeNull();
    expect(retryAfterMs("Wed, 21 Oct 2026 07:28:05 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"))).toBe(5000);
    fake = new FakeServe();
    fake.queue.push(problem(429, "rate_limited", { "retry-after": "3600" }));
    await runs().status("run_1");
    expect(sleeps).toEqual([60_000]);
  });

  test("no answer from golem is 'unreachable' and is not retried", async () => {
    fake = new FakeServe();
    const url = fake.url;
    fake.stop();
    const e = (await httpRuns({ url, key: KEY, user: USER }).status("run_1").catch((x: unknown) => x)) as GolemError;
    expect([e.kind, e.status]).toEqual(["unreachable", 0]);
    fake = new FakeServe();
  });

  test("events resume with Last-Event-ID after each dropped connection, until the terminal event", async () => {
    fake = new FakeServe();
    fake.append("run.status", { status: "working" });
    fake.append("step.started", { key: "a", kind: "agent", title: "A", attempts: 1 });
    fake.append("step.finished", { key: "a", kind: "agent", title: "A", status: "done" });
    fake.append("run.interrupt", { id: "r", kind: "review", title: "t", ask: "a", draft: 1 });
    fake.append("run.status", { status: "input-required" });
    fake.append("run.status", { status: "completed" });
    fake.dropAfter = 2;
    const seen = await collect(runs().events("run_1"));
    expect(seen).toEqual([
      { kind: "state", state: "working", error: null },
      { kind: "step", key: "a", title: "A", status: "running" },
      { kind: "step", key: "a", title: "A", status: "done" },
      { kind: "state", state: "input-required", error: null },
      { kind: "state", state: "completed", error: null },
    ]);
    const asked = fake.calls("GET", /events$/).map((c) => c.headers.get("last-event-id"));
    expect(asked).toEqual([null, "2", "4"]);
    expect(sleeps).toHaveLength(2);
  });

  test("a stream that fails to connect is tried again; a failed run carries its error", async () => {
    fake = new FakeServe();
    fake.append("run.status", { status: "working" });
    fake.append("run.error", { code: "workflow_failed", message: "boom" });
    fake.append("run.status", { status: "failed" });
    let calls = 0;
    const flaky: NonNullable<HttpOptions["fetch"]> = (input, init) => {
      if (String(input).endsWith("/events?user=person-1") && calls++ === 0) return Promise.reject(new Error("socket hang up"));
      return fetch(input, init);
    };
    const seen = await collect(runs({ fetch: flaky }).events("run_1"));
    expect(seen).toEqual([
      { kind: "state", state: "working", error: null },
      { kind: "state", state: "failed", error: "boom" },
    ]);
    expect(sleeps).toHaveLength(1);
  });

  test("a stream that keeps failing ends with an error after the reconnects", async () => {
    fake = new FakeServe();
    const never: NonNullable<HttpOptions["fetch"]> = (input, init) =>
      String(input).includes("/events") ? Promise.reject(new Error("down")) : fetch(input, init);
    const error = await collect(runs({ fetch: never, reconnects: 3 }).events("run_1")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GolemError);
    expect((error as GolemError).kind).toBe("unreachable");
    expect(sleeps).toHaveLength(2);
  });

  test("a stream refused with 404 or 401 ends with that error at once", async () => {
    fake = new FakeServe();
    const e = (await collect(httpRuns({ url: fake.url, key: "nope", user: USER }).events("run_1")).catch((x: unknown) => x)) as GolemError;
    expect(e.kind).toBe("unauthorized");
    const gone = (await collect(runs().events("run_2")).catch((x: unknown) => x)) as GolemError;
    expect(gone.kind).toBe("not_found");
  });

  test("answer waits until every open review has an answer, then sends them in one call", async () => {
    fake = new FakeServe();
    fake.state = "input-required";
    fake.interrupts = [
      { id: "review:a", kind: "review", title: "A", ask: "a", draft: 1 },
      { id: "review:b", kind: "review", title: "B", ask: "b", draft: 2 },
    ];
    const r = runs();
    await r.answer("run_1", "review:b", "reject", "no");
    expect(fake.calls("POST", /resume$/)).toHaveLength(0);
    await r.answer("run_1", "review:a", "approve");
    const resume = fake.calls("POST", /resume$/);
    expect(resume).toHaveLength(1);
    expect(resume[0]?.body).toEqual({
      answers: [
        { id: "review:a", verdict: "approve" },
        { id: "review:b", verdict: "reject", text: "no" },
      ],
    });
    expect(resume[0]?.headers.get("idempotency-key")).toBeTruthy();
  });

  test("answer to a review that is not open is a conflict, and a 422 from golem keeps its code", async () => {
    fake = new FakeServe();
    fake.state = "working";
    const e = (await runs().answer("run_1", "review", "approve").catch((x: unknown) => x)) as GolemError;
    expect([e.kind, e.code]).toEqual(["conflict", "run_not_waiting"]);
    fake.state = "input-required";
    fake.interrupts = [{ id: "review", kind: "review", title: "t", ask: "a", draft: 1 }];
    const refuse: NonNullable<HttpOptions["fetch"]> = (input, init) =>
      String(input).includes("/resume") ? Promise.resolve(problem(422, "answers_incomplete")) : fetch(input, init);
    const refused = (await runs({ fetch: refuse }).answer("run_1", "review", "approve").catch((x: unknown) => x)) as GolemError;
    expect([refused.kind, refused.status, refused.code]).toEqual(["invalid", 422, "answers_incomplete"]);
  });
});

async function said(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const piece of iterable) out.push(piece);
  return out;
}

describe("chat", () => {
  const ask = [{ role: "system" as const, content: "briefing" }, { role: "user" as const, content: "hello" }];

  test("posts the agent, the history and the user, and gives the text pieces in order", async () => {
    fake = new FakeServe();
    try {
      fake.chat.pieces = ["One ", "question", "?"];
      const c = runs();
      expect(await said(c.chat("interviewer", ask, { user: "person-7" }))).toEqual(["One ", "question", "?"]);
      const [seen] = fake.calls("POST", /^\/v1\/chat\/completions$/);
      expect(seen!.body).toEqual({ model: "interviewer", messages: ask, stream: true, user: "person-7" });
      expect(seen!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect(seen!.headers.get("accept")).toBe("text/event-stream");
    } finally {
      fake.stop();
    }
  });

  test("aborting the signal ends the stream quietly and closes the connection to golem", async () => {
    fake = new FakeServe();
    try {
      fake.chat.hang = true;
      const ctl = new AbortController();
      const got: string[] = [];
      for await (const piece of runs().chat("interviewer", ask, { user: "p" }, ctl.signal)) {
        got.push(piece);
        if (got.length === 2) ctl.abort();
      }
      expect(got).toEqual(["Tell me about", " a pipeline you built."]);
      for (let i = 0; i < 100 && fake.chat.cancelled === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(fake.chat.cancelled).toBe(1);
      // Aborted before the call: nothing is said and no error is thrown.
      const early = new AbortController();
      early.abort();
      expect(await said(runs().chat("interviewer", ask, { user: "p" }, early.signal))).toEqual([]);
    } finally {
      fake.stop();
    }
  });

  test("an error before the first text is golem's problem document as an error", async () => {
    fake = new FakeServe();
    try {
      fake.chat.agents = [];
      const error = await said(runs().chat("interviewer", ask, { user: "p" })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GolemError);
      expect(error).toMatchObject({ kind: "not_found", code: "model_not_found", status: 404 });
      fake.chat.agents = ["interviewer"];
      await expect(said(runs().chat("interviewer", [{ role: "assistant", content: "x" }], { user: "p" }))).rejects.toMatchObject({ kind: "invalid" });
      // A bad key is said as such, not retried.
      const wrong = httpRuns({ url: fake.url, key: "gk_app_wrong", user: "p", sleep: async () => undefined });
      await expect(said(wrong.chat("interviewer", ask, { user: "p" }))).rejects.toMatchObject({ kind: "unauthorized" });
    } finally {
      fake.stop();
    }
  });

  test("an error after the text began, or a stream that stops short, is an error after the pieces", async () => {
    fake = new FakeServe();
    try {
      fake.chat.pieces = ["Half an"];
      fake.chat.failAfter = "the model fell over";
      const got: string[] = [];
      const failed = (async () => {
        for await (const piece of runs().chat("interviewer", ask, { user: "p" })) got.push(piece);
      })();
      await expect(failed).rejects.toThrow(/the model fell over \[model_failed\]/);
      expect(got).toEqual(["Half an"]);
      fake.chat.failAfter = null;
      fake.chat.cutOff = true;
      await expect(said(runs().chat("interviewer", ask, { user: "p" }))).rejects.toMatchObject({ kind: "unreachable", message: expect.stringContaining("cut off") });
    } finally {
      fake.stop();
    }
  });

  test("a busy golem is asked again, and a golem that is not there is said so", async () => {
    fake = new FakeServe();
    try {
      fake.queue.push(problem(429, "rate_limited", { "retry-after": "2" }));
      expect(await said(runs().chat("interviewer", ask, { user: "p" }))).toHaveLength(2);
      expect(sleeps).toEqual([2000]);
      const dead = httpRuns({ url: "http://127.0.0.1:1", key: KEY, user: "p", sleep: async () => undefined });
      await expect(said(dead.chat("interviewer", ask, { user: "p" }))).rejects.toMatchObject({ kind: "unreachable" });
    } finally {
      fake.stop();
    }
  });
});

describe("server-sent events", () => {
  const body = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;

  test("reads id, event and data, joins data lines, takes CRLF, skips comments", async () => {
    const wire = ": keepalive\r\n\r\nid: 3\r\nevent: run.status\r\ndata: {\"a\":\r\ndata: 1}\r\n\r\nretry: 5\ndata: bare\n\n";
    const out = [];
    for await (const m of readSse(body(wire), 1000)) out.push(m);
    expect(out).toEqual([
      { id: "3", event: "run.status", data: '{"a":\n1}' },
      { id: "3", event: "message", data: "bare" },
    ]);
  });

  test("a silent stream is an error after the idle time", async () => {
    const quiet = new ReadableStream<Uint8Array>({ start: () => undefined });
    await expect(readSse(quiet, 20).next()).rejects.toThrow(/went quiet/);
  });
});

describe("choosing socket or HTTP", () => {
  test("without GOLEM_URL it is the socket, whatever else is set", () => {
    expect(chooseGolem({})).toEqual({ mode: "socket" });
    expect(chooseGolem({ GOLEM_KEY: "gk_app_x" })).toEqual({ mode: "socket" });
  });

  test("GOLEM_URL with GOLEM_KEY is HTTP; the key may come from a file", async () => {
    expect(chooseGolem({ GOLEM_URL: "http://golem:8080", GOLEM_KEY: " gk_app_x " })).toEqual({ mode: "http", url: "http://golem:8080", key: "gk_app_x" });
    const file = `${process.env["TMPDIR"] ?? "/tmp"}/newmonday-key-${process.pid}`;
    await Bun.write(file, "gk_app_from_file\n");
    expect(chooseGolem({ GOLEM_URL: "http://golem:8080", GOLEM_KEY_FILE: file })).toEqual({ mode: "http", url: "http://golem:8080", key: "gk_app_from_file" });
    expect(() => chooseGolem({ GOLEM_URL: "http://golem:8080", GOLEM_KEY_FILE: `${file}.missing` })).toThrow(/cannot be read/);
    await Bun.file(file).delete();
  });

  test("GOLEM_URL without a key, or not an http address, is an error that does not print a key", () => {
    expect(() => chooseGolem({ GOLEM_URL: "http://golem:8080" })).toThrow(/GOLEM_KEY/);
    expect(() => chooseGolem({ GOLEM_URL: "golem:8080", GOLEM_KEY: "gk_app_secret" })).toThrow(/http/);
    try {
      chooseGolem({ GOLEM_URL: "golem:8080", GOLEM_KEY: "gk_app_secret" });
    } catch (e) {
      expect(String(e)).not.toContain("gk_app_secret");
    }
  });
});

describe("usage over HTTP", () => {
  test("is the cost golem recorded for the run's steps; calls and the model are not sent, so they are null", async () => {
    fake = new FakeServe();
    fake.cost = 0.0026;
    const r = runs();
    expect(await r.usage!(fake.id)).toEqual({ calls: null, costUsd: 0.0026, model: null });
    fake.cost = undefined;
    expect(await r.usage!(fake.id)).toEqual({ calls: null, costUsd: null, model: null });
    fake.stop();
  });
});
