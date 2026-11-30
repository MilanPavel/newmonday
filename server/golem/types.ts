/**
 * What the rest of the app uses to run golem's workflows. Two implementations are planned: over
 * the daemon's socket now (socket.ts), over golem serve's HTTP API with 22.10. The states are
 * those of the planned serve API (21.4).
 */

export type RunState = "submitted" | "working" | "input-required" | "completed" | "failed" | "canceled";

export const ENDED: readonly RunState[] = ["completed", "failed", "canceled"];

export type WorkflowName = "intake" | "score_one" | "nightly_scout" | "prepare_application" | "rehearse_turn" | "mcp_scout" | "find_offices" | "prep_pack" | "draft_stories" | "thank_you" | "drill_feedback";

export type Review = {
  /** What `answer` calls the interrupt. */
  interrupt: string;
  ask: string;
  draft: unknown;
};

export type RunStatus = {
  id: string;
  state: RunState;
  error: string | null;
  /** The reviews the run waits on. Not empty exactly when `state` is `input-required`. */
  reviews: Review[];
};

export type RunEvent =
  | { kind: "state"; state: RunState; error: string | null }
  | { kind: "step"; key: string; title: string; status: string };

export type Verdict = "approve" | "edit" | "reject";

/** One message of a chat with an agent, in the OpenAI shape that `golem serve` speaks. */
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type RunUsage = { calls: number | null; costUsd: number | null; model: string | null };

export interface GolemRuns {
  /**
   * One turn of a chat with an agent. The call is stateless: `messages` is everything the agent
   * should see, and the last one must be the person's. `system` is extra context for the agent,
   * never a replacement for its own instructions. Aborting `signal` ends it quietly (the turn is
   * canceled at golem). Rejects with a `GolemError`.
   *
   * Over HTTP the answer comes as the pieces of its text, in order (chat completions). Over the
   * socket, which has no chat call, a turn is one run of the workflow `rehearse_turn`, so the
   * whole answer comes as one piece when the run ends, and only the `interviewer` agent is known.
   */
  chat(agent: string, messages: ChatMessage[], who: { user: string }, signal?: AbortSignal): AsyncIterable<string>;
  /**
   * Optional: fail now, with a plain reason, when golem cannot be used (not reachable, or the
   * app's folder is not trusted). The socket has it; HTTP learns from its first call.
   */
  check?(): Promise<void>;
  /** Start a workflow. Resolves with the run id once golem has accepted it. */
  start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }): Promise<string>;
  status(id: string): Promise<RunStatus>;
  /** The JSON a completed run returned. Rejects for a run that has not completed. */
  output(id: string): Promise<unknown>;
  /** Changes of one run, ending after its last state. A run that ended already yields its state only. */
  events(id: string): AsyncIterable<RunEvent>;
  /** Stop a run. False when it had ended already. */
  cancel(id: string): Promise<boolean>;
  /**
   * Optional: what golem reports a run used: model calls, cost in dollars and the model's name; null where it does not say.
   * Over the socket the steps say all three; over HTTP golem's run says the cost only.
   */
  usage?(id: string): Promise<RunUsage>;
  /** Answer a review. `edit` takes the person's `text`; `approve` and `reject` need none. */
  answer(id: string, interrupt: string, verdict: Verdict, text?: string): Promise<void>;
}
