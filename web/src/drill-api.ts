/** The client of the drill API: a rehearsal session over a pack's questions, its turns (streamed) and its end. */
import { ApiError } from "./api.ts";
import { call, has, isObj, type GolemState, type QState, type Why } from "./prep-api.ts";

export type Verdict = "strong" | "ok" | "thin";
export type Line = { verdict: Verdict; note: string };
export type Feedback = { structure: Line; specifics: Line; fit: Line; length: Line; strong: string; thin: string };
export type Outcome = "answered" | "skipped" | "marked";
export type DrillAnswer = {
  slot: number;
  question: number | null;
  text: string;
  outcome: Outcome;
  answer: string;
  reply: string;
  replyError: string | null;
  feedback: Feedback | null;
  feedbackNote: string | null;
  words: number;
  state: QState | null;
};
export type Drill = {
  id: number;
  pack: number;
  status: "open" | "done";
  minutes: number;
  startedAt: string;
  endedAt: string | null;
  /** The server's clock when this was read. */
  now: string;
  position: number;
  questions: { slot: number; id: number | null; text: string; why: Why[] }[];
  answers: DrillAnswer[];
  /** Whom the interviewer plays, a phrase after "the interviewer plays". */
  role: string;
  title: string;
  company: string;
  kind: "posting" | "usual";
  running: boolean;
};
export type Drilled = { drill: Drill; golem: GolemState };

export type TurnOut =
  | { kind: "delta"; text: string }
  | { kind: "done"; drill: Drill }
  | { kind: "stopped"; restore: string; drill: Drill }
  | { kind: "error"; message: string; restore: string | null };

const hasDrill = (v: Record<string, unknown>) => isObj(v["drill"]) && Array.isArray((v["drill"] as Record<string, unknown>)["questions"]);

/** The pack's latest drill, open or finished; `drill` is null when it never had one. */
export const fetchDrillOf = (pack: number) => call<{ drill: Drill | null; golem: GolemState }>("GET", `/api/prep/packs/${pack}/drill`, undefined, (v) => "drill" in v);
/** Start a drill. `first` is the question to start with; `minutes` the clock (20 by default). */
export const startDrill = (pack: number, o: { first?: number; minutes?: number } = {}) => call<Drilled>("POST", `/api/prep/packs/${pack}/drill`, o, hasDrill);
export const nextQuestion = async (id: number) => (await call<{ drill: Drill }>("POST", `/api/prep/drills/${id}/next`, {}, hasDrill)).drill;
export const markPractised = async (id: number) => (await call<{ drill: Drill }>("POST", `/api/prep/drills/${id}/practised`, {}, hasDrill)).drill;
export const endDrill = async (id: number) => (await call<{ drill: Drill }>("POST", `/api/prep/drills/${id}/end`, {}, hasDrill)).drill;
export const stopTurn = (id: number) => call<{ stopped: boolean }>("POST", `/api/prep/drills/${id}/stop`, {}, has("stopped"));

/**
 * Run one turn: the answer in, the interviewer's reply as it streams, then how it ended. Resolves when the stream ends; rejects with the
 * server's reason when the turn is refused before it starts. Aborting `signal` closes the stream, which stops the turn.
 */
export async function runTurn(id: number, text: string, on: (out: TurnOut) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/prep/drills/${id}/turn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal });
  } catch (e) {
    if (signal.aborted) return;
    throw new ApiError(e instanceof Error && e.name !== "TypeError" ? e.message : "the newMonday server did not answer");
  }
  if (!res.ok || !res.body) {
    const answer: unknown = await res.json().catch(() => null);
    throw new ApiError(isObj(answer) && typeof answer["error"] === "string" ? answer["error"] : `the drill: ${res.status}`);
  }
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  let ended = false;
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as TurnOut;
    if (out.kind !== "delta") ended = true;
    on(out);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decode.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      blocks.forEach(take);
      if (done) break;
    }
  } catch (e) {
    if (signal.aborted) return;
    throw e;
  }
  if (buffer.trim()) take(buffer);
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newMonday ended before the answer did", restore: text });
}
