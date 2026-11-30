import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The protocol version the fake daemon announces. Any version @golem/client accepts will do.
const PROTOCOL_MAJOR = 2;
const PROTOCOL_MINOR = 188;
import { connectRuns } from "./socket.ts";
import { runContract, type Harness, type Scripted } from "./contract.ts";
import { ENDED, type GolemRuns, type RunEvent } from "./types.ts";

const FOLDER = "/app/golem";
const ID = "/app/golem/workflows/prepare_application.py::prepare_application";

type Call = { method: string; params: Record<string, unknown> };

/** A daemon on a Unix socket that answers the few methods newmonday uses, from `answers`. */
class FakeDaemon {
  readonly calls: Call[] = [];
  readonly sockets: Socket[] = [];
  answers: Record<string, (params: Record<string, unknown>) => unknown> = {};
  readonly dir = mkdtempSync(join(tmpdir(), "newmonday-"));
  readonly path = join(this.dir, "golem.sock");
  private server: Server;

  constructor() {
    this.server = createServer((socket) => {
      this.sockets.push(socket);
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          this.handle(socket, JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> });
        }
      });
      socket.on("error", () => undefined);
    });
  }

  listen(): Promise<void> {
    return new Promise((resolve) => this.server.listen(this.path, resolve));
  }

  private handle(socket: Socket, message: { id: number; method: string; params: Record<string, unknown> }): void {
    if (message.method === "hello") {
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocol_major: PROTOCOL_MAJOR, protocol_minor: PROTOCOL_MINOR, local_ui: false } })}\n`);
      return;
    }
    this.calls.push({ method: message.method, params: message.params });
    const answer = this.answers[message.method];
    const reply =
      answer === undefined
        ? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no ${message.method}` } }
        : { jsonrpc: "2.0", id: message.id, result: answer(message.params) };
    socket.write(`${JSON.stringify(reply)}\n`);
  }

  notify(method: string, params: unknown): void {
    for (const socket of this.sockets) socket.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  stop(): void {
    for (const socket of this.sockets) socket.destroy();
    this.server.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

const info = (status: string, extra: Record<string, unknown> = {}) => ({
  workflow_run_id: "wr_1",
  workflow_id: ID,
  name: "prepare_application",
  trigger: "manual",
  status,
  ...extra,
});

const entry = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `${FOLDER}/workflows/${name}.py::${name}`,
  name,
  path: `${FOLDER}/workflows/${name}.py`,
  // What a real daemon sends: the folder the workflow's file is in.
  project: `${FOLDER}/workflows`,
  state: "ok",
  ...extra,
});

let daemon: FakeDaemon;
let closeRuns: () => void = () => undefined;

async function connect(): Promise<GolemRuns> {
  daemon = new FakeDaemon();
  await daemon.listen();
  daemon.answers["workflow.list"] = () => ({
    workflows: [entry("intake"), entry("prepare_application"), entry("rehearse_turn"), entry("drill_feedback"), entry("score_one", { state: "broken", error: "SyntaxError" })],
  });
  const { runs, close } = connectRuns({ socketPath: daemon.path, folder: FOLDER });
  closeRuns = close;
  return runs;
}

afterEach(() => {
  closeRuns();
  daemon.stop();
});

const called = (method: string) => daemon.calls.filter((c) => c.method === method);

test("start finds the workflow in newmonday's folder, sends the input and returns the run id", async () => {
  const runs = await connect();
  daemon.answers["workflow.start"] = () => ({ workflow_run_id: "wr_1" });
  const id = await runs.start("prepare_application", { cv: "text" }, { user: "u1" });
  expect(id).toBe("wr_1");
  expect(called("workflow.list")[0]?.params).toEqual({ folders: [FOLDER] });
  expect(called("workflow.start")[0]?.params).toEqual({ id: ID, inputs: { cv: "text" } });
  await runs.start("prepare_application", {}, { user: "u1" });
  expect(called("workflow.list")).toHaveLength(1);
});

test("start also finds a workflow whose project is the app's folder itself (older daemons)", async () => {
  const runs = await connect();
  daemon.answers["workflow.list"] = () => ({ workflows: [entry("intake", { project: FOLDER })] });
  daemon.answers["workflow.start"] = () => ({ workflow_run_id: "wr_old" });
  expect(await runs.start("intake", { cv: "x" }, { user: "person-1" })).toBe("wr_old");
});

test("a workflow of the same name in another folder is not ours", async () => {
  const runs = await connect();
  daemon.answers["workflow.list"] = () => ({ workflows: [entry("intake", { project: "/somewhere/else/workflows" })] });
  await expect(runs.start("intake", { cv: "x" }, { user: "person-1" })).rejects.toThrow(/does not list the workflow intake/);
});

test("start says why a workflow cannot run, and does not send the user anywhere", async () => {
  const runs = await connect();
  await expect(runs.start("score_one", {}, { user: "u1" })).rejects.toThrow(/broken: SyntaxError/);
  await expect(runs.start("nightly_scout", {}, { user: "u1" })).rejects.toThrow(/does not list the workflow nightly_scout/);
  expect(called("workflow.start")).toHaveLength(0);
  expect(JSON.stringify(daemon.calls)).not.toContain("u1");
});

test("status maps golem's states to the serve API's and lists open reviews", async () => {
  const runs = await connect();
  const states: Record<string, string> = {
    pending: "submitted",
    running: "working",
    waiting: "input-required",
    done: "completed",
    failed: "failed",
    cancelled: "canceled",
  };
  for (const [golem, wanted] of Object.entries(states)) {
    daemon.answers["workflow.status"] = () => ({
      run: info(golem, golem === "failed" ? { error: "boom" } : {}),
      steps: [],
      reviews: golem === "waiting" ? [{ key: "review", ask: "Send?", draft: { letter: "hi" }, answered: false, created_at: "now" }] : [],
    });
    const got = await runs.status("wr_1");
    expect<string>(got.state).toBe(wanted);
    expect(got.error).toBe(golem === "failed" ? "boom" : null);
    expect(got.reviews).toEqual(golem === "waiting" ? [{ interrupt: "review", ask: "Send?", draft: { letter: "hi" } }] : []);
  }
});

test("output is the result of a completed run and an error for any other", async () => {
  const runs = await connect();
  daemon.answers["workflow.status"] = () => ({ run: info("done", { result: { status: "approved" } }), steps: [] });
  expect(await runs.output("wr_1")).toEqual({ status: "approved" });
  daemon.answers["workflow.status"] = () => ({ run: info("waiting"), steps: [] });
  await expect(runs.output("wr_1")).rejects.toThrow(/input-required, it has no output/);
});

test("cancel and answer go to golem as they are", async () => {
  const runs = await connect();
  daemon.answers["workflow.cancel"] = () => ({ cancelled: true });
  daemon.answers["workflow.review.answer"] = () => ({ run: info("running") });
  expect(await runs.cancel("wr_1")).toBe(true);
  await runs.answer("wr_1", "review", "edit", "shorter please");
  await runs.answer("wr_1", "review", "approve");
  expect(called("workflow.review.answer").map((c) => c.params)).toEqual([
    { workflow_run_id: "wr_1", key: "review", verdict: "edit", text: "shorter please" },
    { workflow_run_id: "wr_1", key: "review", verdict: "approve" },
  ]);
  await expect(runs.answer("wr_1", "review", "edit")).rejects.toThrow(/needs the person's text/);
});

test("events yield the state, then the steps and states of this run only, and end with the run", async () => {
  const runs = await connect();
  daemon.answers["workflow.status"] = () => ({ run: info("running"), steps: [] });
  const seen: RunEvent[] = [];
  const done = (async () => {
    for await (const event of runs.events("wr_1")) seen.push(event);
  })();
  while (called("workflow.status").length === 0) await new Promise((r) => setTimeout(r, 5));
  const step = { workflow_run_id: "wr_1", key: "research", kind: "agent", status: "done", title: "Research the company" };
  daemon.notify("workflow.step.done", step);
  daemon.notify("workflow.step.done", { ...step, workflow_run_id: "wr_other" });
  daemon.notify("workflow.run.waiting", { workflow_run_id: "wr_1", status: "waiting", name: "x", workflow_id: "x" });
  daemon.notify("workflow.run.done", { workflow_run_id: "wr_1", status: "done", name: "x", workflow_id: "x" });
  await done;
  expect(seen).toEqual([
    { kind: "state", state: "working", error: null },
    { kind: "step", key: "research", title: "Research the company", status: "done" },
    { kind: "state", state: "input-required", error: null },
    { kind: "state", state: "completed", error: null },
  ]);
});

test("events of a run that has ended give its state and stop", async () => {
  const runs = await connect();
  daemon.answers["workflow.status"] = () => ({ run: info("failed", { error: "boom" }), steps: [] });
  const seen: RunEvent[] = [];
  for await (const event of runs.events("wr_1")) seen.push(event);
  expect(seen).toEqual([{ kind: "state", state: "failed", error: "boom" }]);
});

const GOLEM_STATES: Record<string, string> = {
  submitted: "pending",
  working: "running",
  "input-required": "waiting",
  completed: "done",
  failed: "failed",
  canceled: "cancelled",
};

/** The socket fake, scripted through the contract's Harness. */
async function socketHarness(): Promise<Harness> {
  const runs = await connect();
  let script: Scripted = { state: "working" };
  const started: { name: string; input: unknown }[] = [];
  const answered: { interrupt: string; verdict: string; text?: string }[] = [];
  let cancelled = 0;
  daemon.answers["workflow.start"] = (p) => {
    started.push({ name: String(p["id"]).replace(/^.*\/workflows\/|\.py::.*$/g, ""), input: p["inputs"] });
    return { workflow_run_id: "wr_1" };
  };
  daemon.answers["workflow.status"] = () => ({
    run: info(GOLEM_STATES[script.state] ?? "", {
      ...(script.error === undefined ? {} : { error: script.error }),
      ...(script.output === undefined ? {} : { result: script.output }),
    }),
    steps: [],
    reviews: (script.reviews ?? []).map((r) => ({ key: r.interrupt, ask: r.ask, draft: r.draft, answered: false, created_at: "now" })),
  });
  daemon.answers["workflow.cancel"] = () => {
    cancelled++;
    return { cancelled: !ENDED.includes(script.state) };
  };
  daemon.answers["workflow.review.answer"] = (p) => {
    const text = p["text"];
    answered.push({ interrupt: String(p["key"]), verdict: String(p["verdict"]), ...(typeof text === "string" ? { text } : {}) });
    return { run: info("running") };
  };
  return {
    runs,
    id: "wr_1",
    set: (run) => {
      script = run;
    },
    async listening() {
      while (called("workflow.status").length === 0) await new Promise((r) => setTimeout(r, 5));
    },
    emit(event, other = false) {
      const workflow_run_id = other ? "wr_other" : "wr_1";
      if (event.kind === "step") {
        daemon.notify(`workflow.step.${event.status}`, { workflow_run_id, key: event.key, kind: "agent", status: event.status, title: event.title });
      } else {
        const status = GOLEM_STATES[event.state] ?? "";
        daemon.notify(`workflow.run.${status}`, { workflow_run_id, status, name: "x", workflow_id: "x" });
      }
    },
    started: () => started,
    answered: () => answered,
    cancelled: () => cancelled,
    stop: () => undefined, // the afterEach above closes the client and the daemon
  };
}

runContract("socket", socketHarness);

const TURN = [
  { role: "system" as const, content: "Posting: Data Engineer at Acme" },
  { role: "user" as const, content: "I am ready. Ask me the first question." },
];
const said = async (it: AsyncIterable<string>): Promise<string[]> => {
  const got: string[] = [];
  for await (const piece of it) got.push(piece);
  return got;
};

test("chat over the socket runs the workflow rehearse_turn and yields the whole answer as one piece", async () => {
  const runs = await connect();
  daemon.answers["workflow.start"] = () => ({ workflow_run_id: "wr_1" });
  daemon.answers["workflow.status"] = () => ({ run: info("done", { result: { message: "Tell me about a pipeline." } }), steps: [], reviews: [] });
  expect(await said(runs.chat("interviewer", TURN, { user: "person-1" }))).toEqual(["Tell me about a pipeline."]);
  expect(called("workflow.start")[0]?.params).toEqual({
    id: `${FOLDER}/workflows/rehearse_turn.py::rehearse_turn`,
    inputs: { briefing: "Posting: Data Engineer at Acme", messages: [{ role: "user", content: "I am ready. Ask me the first question." }] },
  });
});

test("a failed turn rejects with golem's reason, and another agent is refused before the daemon hears of it", async () => {
  const runs = await connect();
  daemon.answers["workflow.start"] = () => ({ workflow_run_id: "wr_1" });
  daemon.answers["workflow.status"] = () => ({ run: info("failed", { error: "the model fell over" }), steps: [], reviews: [] });
  await expect(said(runs.chat("interviewer", TURN, { user: "p" }))).rejects.toMatchObject({ message: "the model fell over" });
  await expect(said(runs.chat("coach", TURN, { user: "p" }))).rejects.toMatchObject({ kind: "unsupported" });
  expect(called("workflow.start")).toHaveLength(1);
});

test("aborting the signal cancels the run and ends the stream quietly", async () => {
  const runs = await connect();
  daemon.answers["workflow.start"] = () => ({ workflow_run_id: "wr_1" });
  daemon.answers["workflow.status"] = () => ({ run: info("running"), steps: [], reviews: [] });
  daemon.answers["workflow.cancel"] = () => ({ cancelled: true });
  const ctl = new AbortController();
  const turn = said(runs.chat("interviewer", TURN, { user: "p" }, ctl.signal));
  while (called("workflow.status").length === 0) await new Promise((r) => setTimeout(r, 5));
  ctl.abort();
  expect(await turn).toEqual([]);
  expect(called("workflow.cancel")[0]?.params).toMatchObject({ workflow_run_id: "wr_1" });
});

test("check says to trust the folder when golem does not list rehearse_turn or drill_feedback, and passes when it does", async () => {
  const runs = await connect();
  await expect(runs.check!()).resolves.toBeUndefined();
  daemon.answers["workflow.list"] = () => ({ workflows: [entry("intake")] });
  const fresh = connectRuns({ socketPath: daemon.path, folder: FOLDER });
  try {
    await expect(fresh.runs.check!()).rejects.toThrow(/trust the folder/);
  } finally {
    fresh.close();
  }
  // the turn's reply is listed, the feedback is not: the drill cannot run either
  daemon.answers["workflow.list"] = () => ({ workflows: [entry("rehearse_turn")] });
  const half = connectRuns({ socketPath: daemon.path, folder: FOLDER });
  try {
    await expect(half.runs.check!()).rejects.toThrow(/drill_feedback/);
  } finally {
    half.close();
  }
});

test("usage counts the finished model steps, names the model and takes the run's cost from golem", async () => {
  const runs = await connect();
  const step = (key: string, kind: string, status: string, extra: Record<string, unknown> = {}) => ({ key, kind, status, title: key, ...extra });
  daemon.answers["workflow.status"] = () => ({
    run: info("done", { cost_usd: 0.0031 }),
    steps: [step("a", "llm", "done", { model: "anthropic/claude-haiku-5-5", cost_usd: 0.001 }), step("b", "agent", "done", { model: "anthropic/claude-haiku-5-5", cost_usd: 0.002 }), step("c", "tool", "done"), step("d", "llm", "running", { model: "x" }), step("e", "llm", "failed", { model: "anthropic/claude-haiku-5-5" })],
  });
  expect(await runs.usage!("wr_1")).toEqual({ calls: 3, costUsd: 0.0031, model: "anthropic/claude-haiku-5-5" });
});

test("usage of a run with no model step is zero calls, no model and the cost golem says", async () => {
  const runs = await connect();
  daemon.answers["workflow.status"] = () => ({ run: info("done"), steps: [{ key: "t", kind: "tool", status: "done", title: "t" }] });
  expect(await runs.usage!("wr_1")).toEqual({ calls: 0, costUsd: 0, model: null });
});
