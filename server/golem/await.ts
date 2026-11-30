import { ENDED, type GolemRuns } from "./types.ts";

export type Settled = { ok: true; output: unknown } | { ok: false; error: string; canceled: boolean };

/** Follow a run to its end. `onStep` hears each step. Never throws for a run that fails: that is `ok: false` with golem's reason. */
export async function awaitRun(runs: GolemRuns, id: string, onStep?: (key: string, title: string, status: string) => void): Promise<Settled> {
  try {
    for await (const event of runs.events(id)) {
      if (event.kind === "step") {
        onStep?.(event.key, event.title, event.status);
        continue;
      }
      if (!ENDED.includes(event.state)) continue;
      if (event.state === "completed") return { ok: true, output: await runs.output(id) };
      if (event.state === "canceled") return { ok: false, error: "the run was canceled", canceled: true };
      return { ok: false, error: event.error ?? "golem gave no reason", canceled: false };
    }
    return { ok: false, error: "golem stopped sending events before the run ended", canceled: false };
  } catch (e) {
    return { ok: false, error: `lost contact with golem: ${e instanceof Error ? e.message : String(e)}`, canceled: false };
  }
}
