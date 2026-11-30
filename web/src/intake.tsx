import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, cancelRun, EMPTY_CV, followRun, startIntake, type CvEvidence, type Profile, type RunOut } from "./api.ts";

export type Step = { key: string; title: string; status: string };

export type IntakeState =
  | { phase: "idle" }
  | { phase: "running"; steps: Step[]; run: string | null }
  | { phase: "done"; steps: Step[]; profile: Profile; homePlace: string; experience: CvEvidence }
  | { phase: "failed"; steps: Step[]; message: string; golemDown: boolean };

const steps = (s: IntakeState): Step[] => (s.phase === "idle" ? [] : s.steps);

function reduce(s: IntakeState, out: RunOut): IntakeState {
  if (s.phase !== "running") return s;
  if (out.kind === "step") {
    const at = s.steps.findIndex((x) => x.key === out.key);
    const next = { key: out.key, title: out.title, status: out.status };
    return { ...s, steps: at < 0 ? [...s.steps, next] : s.steps.map((x, i) => (i === at ? next : x)) };
  }
  if (out.kind === "result") return { phase: "done", steps: s.steps, profile: out.profile, homePlace: out.homePlace, experience: out.experience ?? EMPTY_CV };
  if (out.kind === "error") return { phase: "failed", steps: s.steps, message: out.message, golemDown: false };
  return s;
}

/** Start `intake` on golem and follow it live. A failure says why; the caller keeps its form. */
export function useIntake() {
  const [state, setState] = useState<IntakeState>({ phase: "idle" });
  const abort = useRef<AbortController | null>(null);
  const current = useRef<string | null>(null);
  const run = useCallback(async (body: { cv?: string; cvName?: string; wishes?: string }) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    current.current = null;
    setState({ phase: "running", steps: [], run: null });
    const fail = (e: unknown) => {
      if (ctl.signal.aborted) return;
      setState((s) => ({ phase: "failed", steps: steps(s), message: e instanceof Error ? e.message : String(e), golemDown: e instanceof ApiError && e.golem === false }));
    };
    let id: string;
    try {
      id = await startIntake(body);
    } catch (e) {
      fail(e);
      return;
    }
    if (ctl.signal.aborted) return;
    current.current = id;
    setState((s) => (s.phase === "running" ? { ...s, run: id } : s));
    try {
      await followRun(id, (out) => !ctl.signal.aborted && setState((s) => reduce(s, out)), ctl.signal);
    } catch (e) {
      fail(e);
    }
  }, []);
  const stop = useCallback(() => {
    abort.current?.abort();
    if (current.current) void cancelRun(current.current).catch(() => undefined);
    setState({ phase: "idle" });
  }, []);
  const reset = useCallback(() => setState({ phase: "idle" }), []);
  useEffect(() => () => abort.current?.abort(), []);
  return { state, run, stop, reset };
}

/** The run's steps as they come, in the mock's reading list. */
export function RunSteps({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <ul className="steps read" aria-live="polite">
      {steps.map((st) => (
        <li key={st.key} className={st.status === "failed" ? "bad" : st.status === "done" ? "ok" : undefined}>
          <i>{st.status === "done" ? "✓" : st.status === "failed" ? "✗" : "…"}</i> {st.title}
        </li>
      ))}
      {running && !steps.length ? (
        <li>
          <i>…</i> waiting for golem to pick it up
        </li>
      ) : null}
    </ul>
  );
}
