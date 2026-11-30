/**
 * What every GolemRuns implementation must do, written once. socket.test.ts runs it against a
 * fake daemon, http.test.ts against a fake `golem serve`. Each hands in a Harness: the
 * implementation plus a way to script the fake behind it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { GolemRuns, Review, RunEvent, RunState } from "./types.ts";

export type Scripted = { state: RunState; error?: string; output?: unknown; reviews?: Review[] };

export interface Harness {
  runs: GolemRuns;
  /** The id of the one run the fake knows. `start` returns it. */
  id: string;
  /** What the fake says about the run from now on. */
  set(run: Scripted): void;
  /** Resolves once the fake has a client listening for the run's events. */
  listening(): Promise<void>;
  /** The fake announces a change of the run, or of another run (`other`). */
  emit(event: RunEvent, other?: boolean): void;
  started(): { name: string; input: unknown }[];
  answered(): { interrupt: string; verdict: string; text?: string }[];
  cancelled(): number;
  stop(): void;
}

export function runContract(label: string, make: () => Promise<Harness>): void {
  describe(label, () => {
    registerContract(make);
  });
}

function registerContract(make: () => Promise<Harness>): void {
  let h: Harness;
  const open = async (run: Scripted = { state: "working" }) => {
    h = await make();
    h.set(run);
    return h;
  };
  afterEach(() => h.stop());
  const t = (name: string, body: () => Promise<void>) => test(name, body);

  t("start sends the workflow and its input and returns the run id", async () => {
    await open({ state: "submitted" });
    expect(await h.runs.start("prepare_application", { cv: "text" }, { user: "person-1" })).toBe(h.id);
    expect(h.started()).toEqual([{ name: "prepare_application", input: { cv: "text" } }]);
  });

  t("a drill's feedback is a run: drill_feedback takes the briefing, the question and the answer, and its output is the checked object", async () => {
    const feedback = { structure: { verdict: "strong", note: "clear story" }, specifics: { verdict: "ok", note: "one number" }, fit: { verdict: "thin", note: "nothing about them" }, strong: "Keep the result.", thin: "Name the team." };
    await open({ state: "completed", output: feedback });
    const input = { briefing: "You play: one of the two engineers.", question: "Have you worked with streaming?", answer: "Not in production." };
    expect(await h.runs.start("drill_feedback", input, { user: "person-1" })).toBe(h.id);
    expect(h.started()).toEqual([{ name: "drill_feedback", input }]);
    expect(await h.runs.output(h.id)).toEqual(feedback);
  });

  t("status gives the serve API's states, the error and the open reviews", async () => {
    await open();
    const review = { interrupt: "review", ask: "Send?", draft: { letter: "hi" } };
    const all: RunState[] = ["submitted", "working", "input-required", "completed", "failed", "canceled"];
    for (const state of all) {
      h.set({ state, error: state === "failed" ? "boom" : undefined, reviews: state === "input-required" ? [review] : [] });
      const got = await h.runs.status(h.id);
      expect(got.state).toBe(state);
      expect(got.error).toBe(state === "failed" ? "boom" : null);
      expect(got.reviews).toEqual(state === "input-required" ? [review] : []);
    }
  });

  t("output is the result of a completed run and an error for any other", async () => {
    await open({ state: "completed", output: { status: "approved" } });
    expect(await h.runs.output(h.id)).toEqual({ status: "approved" });
    h.set({ state: "input-required", reviews: [{ interrupt: "review", ask: "?", draft: null }] });
    await expect(h.runs.output(h.id)).rejects.toThrow(/input-required, it has no output/);
  });

  t("cancel says whether it stopped a run, and false for one that had ended", async () => {
    await open({ state: "working" });
    expect(await h.runs.cancel(h.id)).toBe(true);
    h.set({ state: "completed" });
    expect(await h.runs.cancel(h.id)).toBe(false);
  });

  t("answer sends the verdict and the text; an edit without text is refused", async () => {
    await open({ state: "input-required", reviews: [{ interrupt: "review", ask: "Send?", draft: "d" }] });
    await h.runs.answer(h.id, "review", "edit", "shorter please");
    await h.runs.answer(h.id, "review", "approve");
    await h.runs.answer(h.id, "review", "reject", "wrong tone");
    expect(h.answered()).toEqual([
      { interrupt: "review", verdict: "edit", text: "shorter please" },
      { interrupt: "review", verdict: "approve" },
      { interrupt: "review", verdict: "reject", text: "wrong tone" },
    ]);
    await expect(h.runs.answer(h.id, "review", "edit")).rejects.toThrow(/needs the person's text/);
    expect(h.answered()).toHaveLength(3);
  });

  t("events give the state, then the steps and states of this run only, and end with the run", async () => {
    await open({ state: "working" });
    const seen: RunEvent[] = [];
    const done = (async () => {
      for await (const event of h.runs.events(h.id)) seen.push(event);
    })();
    await h.listening();
    const step: RunEvent = { kind: "step", key: "research", title: "Research the company", status: "done" };
    h.emit(step);
    h.emit(step, true);
    h.emit({ kind: "state", state: "input-required", error: null });
    h.emit({ kind: "state", state: "completed", error: null });
    await done;
    expect(seen).toEqual([
      { kind: "state", state: "working", error: null },
      step,
      { kind: "state", state: "input-required", error: null },
      { kind: "state", state: "completed", error: null },
    ]);
  });

  t("events of a run that has ended give its state and stop", async () => {
    await open({ state: "failed", error: "boom" });
    const seen: RunEvent[] = [];
    for await (const event of h.runs.events(h.id)) seen.push(event);
    expect(seen).toEqual([{ kind: "state", state: "failed", error: "boom" }]);
  });
}
