/**
 * What the rest of the app uses to run golem's workflows. Two implementations are planned: over
 * the daemon's socket now (socket.ts), over golem serve's HTTP API with 22.10. The states are
 * those of the planned serve API (21.4).
 */

export type RunState = "submitted" | "working" | "input-required" | "completed" | "failed" | "canceled";

export const ENDED: readonly RunState[] = ["completed", "failed", "canceled"];

export type WorkflowName = "intake" | "score_one" | "nightly_scout" | "prepare_application";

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

export interface GolemRuns {
  /** Start a workflow. Resolves with the run id once golem has accepted it. */
  start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }): Promise<string>;
  status(id: string): Promise<RunStatus>;
  /** The JSON a completed run returned. Rejects for a run that has not completed. */
  output(id: string): Promise<unknown>;
  /** Changes of one run, ending after its last state. A run that ended already yields its state only. */
  events(id: string): AsyncIterable<RunEvent>;
  /** Stop a run. False when it had ended already. */
  cancel(id: string): Promise<boolean>;
  /** Answer a review. `edit` takes the person's `text`; `approve` and `reject` need none. */
  answer(id: string, interrupt: string, verdict: Verdict, text?: string): Promise<void>;
}
