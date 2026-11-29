import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectGolem, resolveSocketPath, type GolemClient, type WorkflowNotice } from "@golem/client/node";
import { GolemError } from "./errors.ts";
import { ENDED, type GolemRuns, type Review, type RunEvent, type RunState, type RunStatus, type WorkflowName } from "./types.ts";

/** Where golem finds newmonday's workflows and agents: the folder the app's `golem/` holds. */
export const GOLEM_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "golem");

/** The part of the socket client this file uses, so a test can hand in a fake. */
export type WorkflowClient = Pick<
  GolemClient,
  "ready" | "listWorkflows" | "startWorkflow" | "workflowStatus" | "cancelWorkflow" | "answerWorkflowReview" | "onWorkflowEvent"
>;

export const CHAT_OVER_SOCKET =
  "golem's socket has no call to chat with a named agent, so rehearsing needs golem serve: start newmonday with GOLEM_URL and GOLEM_KEY";

const STATES: Record<string, RunState> = {
  pending: "submitted",
  running: "working",
  waiting: "input-required",
  done: "completed",
  failed: "failed",
  cancelled: "canceled",
};

export function runState(status: string): RunState {
  const state = STATES[status];
  if (state === undefined) throw new Error(`golem sent a run state this app does not know: ${status}`);
  return state;
}

/**
 * The workflows run by the daemon on this Mac, over its Unix socket. `folder` is the project
 * folder that holds `workflows/`; the daemon must trust it (see golem/README.md).
 *
 * golem on the socket has one person, so `who.user` is not sent anywhere. The HTTP implementation
 * (22.10) keeps each user's runs apart.
 */
export function socketRuns(client: WorkflowClient, folder: string = GOLEM_DIR): GolemRuns {
  const ids = new Map<string, string>();

  async function idOf(name: WorkflowName): Promise<string> {
    const known = ids.get(name);
    if (known !== undefined) return known;
    await client.ready;
    const { workflows } = await client.listWorkflows([folder]);
    const found = workflows.find((w) => w.name === name && w.project === folder);
    if (found === undefined) {
      throw new Error(`golem does not list the workflow ${name} in ${folder}; trust the folder first (golem/README.md)`);
    }
    if (found.state !== "ok") {
      throw new Error(`golem cannot run ${name}: it is ${found.state}${found.error ? `: ${found.error}` : ""}`);
    }
    ids.set(name, found.id);
    return found.id;
  }

  async function status(id: string): Promise<RunStatus> {
    await client.ready;
    const got = await client.workflowStatus(id);
    const reviews: Review[] = (got.reviews ?? []).map((r) => ({ interrupt: r.key, ask: r.ask, draft: r.draft }));
    return { id, state: runState(got.run.status), error: got.run.error ?? null, reviews };
  }

  return {
    canChat: false,
    // The socket runs a chat only as a session of the person's own app with its tools and prompt;
    // there is no call for one turn of a named agent. Say so, and let the screen say it too.
    async *chat() {
      throw new GolemError(CHAT_OVER_SOCKET, "unsupported", 0, "", null);
    },
    async start(name, input) {
      const workflow = await idOf(name);
      return (await client.startWorkflow(workflow, input)).workflow_run_id;
    },
    status,
    async output(id) {
      await client.ready;
      const got = await client.workflowStatus(id);
      const state = runState(got.run.status);
      if (state !== "completed") throw new Error(`run ${id} is ${state}, it has no output`);
      return got.run.result ?? null;
    },
    events: (id) => events(client, id, status),
    async cancel(id) {
      await client.ready;
      return (await client.cancelWorkflow(id)).cancelled;
    },
    async answer(id, interrupt, verdict, text) {
      if (verdict === "edit" && !text) throw new Error("an edit needs the person's text");
      await client.ready;
      await client.answerWorkflowReview(id, interrupt, verdict, text);
    },
  };
}

async function* events(client: WorkflowClient, id: string, status: (id: string) => Promise<RunStatus>): AsyncGenerator<RunEvent> {
  const queue: RunEvent[] = [];
  let wake: (() => void) | undefined;
  const push = (event: RunEvent) => {
    queue.push(event);
    wake?.();
  };
  await client.ready;
  // Listen first, then read the state, so a change between the two is not lost.
  const off = client.onWorkflowEvent((notice: WorkflowNotice) => {
    if (notice.params.workflow_run_id !== id) return;
    if (notice.kind === "run") {
      push({ kind: "state", state: runState(notice.params.status), error: notice.params.error ?? null });
    } else if (notice.kind === "step") {
      push({ kind: "step", key: notice.params.key, title: notice.params.title, status: notice.params.status });
    }
  });
  try {
    const now = await status(id);
    queue.unshift({ kind: "state", state: now.state, error: now.error });
    for (;;) {
      const event = queue.shift();
      if (event === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
        continue;
      }
      yield event;
      if (event.kind === "state" && ENDED.includes(event.state)) return;
    }
  } finally {
    off();
  }
}

/** Connects to the daemon's socket (`GOLEM_HOME` or `~/.golem`) and returns the runs over it. */
export function connectRuns(options: { socketPath?: string; folder?: string } = {}): { runs: GolemRuns; close: () => void } {
  const client = connectGolem({ socketPath: options.socketPath ?? resolveSocketPath(), clientName: "newmonday", reconnect: true });
  return { runs: socketRuns(client, options.folder), close: () => client.close() };
}
