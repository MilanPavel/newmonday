import { GolemError } from "./errors.ts";
import { ENDED, type ChatMessage, type GolemRuns, type RunEvent } from "./types.ts";

/** The one agent a turn can be run for over the socket: the workflow `rehearse_turn` asks it. */
export const SOCKET_AGENT = "interviewer";

const END = Symbol("aborted");

/**
 * One chat turn as one run of the workflow `rehearse_turn`, for a client that has no chat call.
 * The system messages become the briefing, the rest the history. Yields the whole answer as one
 * piece when the run completes. Aborting `signal` cancels the run and ends the stream quietly.
 */
export async function* chatByWorkflow(runs: GolemRuns, agent: string, messages: ChatMessage[], who: { user: string }, signal?: AbortSignal): AsyncGenerator<string> {
  if (agent !== SOCKET_AGENT) throw new GolemError(`over golem's socket only the ${SOCKET_AGENT} agent can be asked, not ${agent}`, "unsupported", 0, "", null);
  const history = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
  if (history.length === 0 || history[history.length - 1]!.role !== "user") throw new GolemError("a chat turn needs the person's message last", "invalid", 0, "", null);
  const briefing = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  if (signal?.aborted) return;
  const id = await runs.start("rehearse_turn", { briefing, messages: history }, who);
  const aborted = new Promise<typeof END>((resolve) => {
    if (signal?.aborted) resolve(END);
    else signal?.addEventListener("abort", () => resolve(END), { once: true });
  });
  const stop = async (): Promise<void> => {
    await runs.cancel(id).catch(() => false);
  };
  const it = runs.events(id)[Symbol.asyncIterator]();
  let last: RunEvent | null = null;
  try {
    for (;;) {
      const next = await Promise.race([it.next(), aborted]);
      if (next === END) {
        await stop();
        return;
      }
      if (next.done) break;
      if (next.value.kind !== "state") continue;
      last = next.value;
      if (ENDED.includes(next.value.state)) break;
      if (next.value.state === "input-required") {
        await stop();
        throw new GolemError("the rehearsal turn asked for a review, which it never should", "server", 0, "", null);
      }
    }
  } finally {
    void it.return?.().catch(() => undefined);
  }
  if (signal?.aborted) {
    await stop();
    return;
  }
  if (last?.kind !== "state" || last.state === "failed") throw new GolemError(last?.kind === "state" && last.error ? last.error : "golem's run ended without an answer", "server", 0, "", null);
  if (last.state === "canceled") throw new GolemError("the run was canceled in golem", "server", 0, "", null);
  const out = await runs.output(id);
  const text = typeof out === "object" && out !== null && "message" in out ? (out as { message: unknown }).message : null;
  if (typeof text !== "string") throw new GolemError("golem's run returned no message", "server", 0, "", null);
  yield text;
}
