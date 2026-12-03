/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { clock } from "./drill.tsx";
import type { Drill, DrillAnswer, Feedback } from "./drill-api.ts";
import { InterviewPrep } from "./prep.tsx";
import type { Pack, PrepList } from "./prep-api.ts";
import { prepRouteOf, type PrepRoute } from "./routes.ts";

const iv = { date: "2026-12-03", time: "10:00", minutes: 60, round: 2, rounds: 3, kind: "technical", place: "online" };
const TEXTS = ["Write a query for late shipments.", "Have you worked with streaming?", "Tell us about a pipeline you made boring."];
const q = (id: number, text: string, o: any = {}) => ({ id, text, rank: id, why: [{ kind: "posting", text: "reason", sources: [] }], addedBy: "golem", practised: 0, state: "new", lastPractised: null, ...o });
const READY = (n: number): Pack["ready"] => ({ items: [{ key: "questions" as const, state: n ? ("half" as const) : ("no" as const), label: `${n} of 3 questions practised`, done: n, total: 3 }], percent: 10 });
const pack = (o: Partial<Pack> = {}): Pack => ({
  id: 1, kind: "posting", status: "ready", error: null, application: 10, posting: 7, title: "Data Engineer", company: "Harbor Labs", round: 2, interview: iv, daysTo: 3, steps: [], builtAt: "2026-11-29T10:00:00Z", missing: [],
  sources: [], facts: [], process: [], questions: TEXTS.map((t, i) => q(i + 1, t)), gaps: [], stories: [], askThem: [], money: { lines: [], floorSet: false }, notes: "", debriefs: [], ready: READY(0), ...o,
});
const summary = (id: number) => ({ id, status: "ready" as const, percent: 10, builtAt: null, missing: 0 });
const list = (o: Partial<PrepList> = {}): PrepList => ({
  today: "2026-11-30", upcoming: [{ application: 10, posting: 7, title: "Data Engineer", company: "Harbor Labs", stage: "interview", interview: iv, daysTo: 3, pack: summary(1) }], undated: [],
  usual: summary(2), stories: 1, settings: { floor: null, floorSet: false, cap: 2 }, golem: { available: true, reason: null }, ...o,
});
const FB: Feedback = {
  structure: { verdict: "strong", note: "clear STAR" },
  specifics: { verdict: "strong", note: '"40 jobs", "weekly to rare"' },
  fit: { verdict: "ok", note: "no word on their planners" },
  length: { verdict: "ok", note: "2 min 40 s, aim for 2" },
  strong: "you owned the gap and bridged it.",
  thin: "say where dbt sits once events stream in; they will ask.",
};
const answered = (slot: number, o: Partial<DrillAnswer> = {}): DrillAnswer => ({ slot, question: slot + 1, text: TEXTS[slot]!, outcome: "answered", answer: "Not in production.", reply: "Where would dbt sit?", replyError: null, feedback: FB, feedbackNote: null, words: 3, state: "ok", ...o });
const drill = (o: Partial<Drill> = {}): Drill => ({
  id: 5, pack: 1, status: "open", minutes: 20, startedAt: new Date(Date.now() - 60_000).toISOString(), endedAt: null, now: new Date().toISOString(), position: 0,
  questions: TEXTS.map((t, slot) => ({ slot, id: slot + 1, text: t, why: [] })), answers: [], role: "one of Thursday's two engineers", title: "Data Engineer", company: "Harbor Labs", kind: "posting", running: false, ...o,
});

let P: Pack;
let U: Pack;
let L: PrepList;
let D: Drill | null;
let golem: { available: boolean; reason: string | null };
/** What a turn answers with: events for the stream, or a refusal. */
let turn: (text: string) => Response;
const calls: string[] = [];
const body = (i?: RequestInit) => (i?.body ? JSON.parse(String(i.body)) : {});
const sse = (...events: any[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));

/** What the server does to a drill when the page asks, kept just far enough to show what the page does. */
const applyAnswer = (text: string, o: Partial<DrillAnswer> = {}): Drill => {
  const d = D!;
  D = { ...d, now: new Date().toISOString(), answers: [...d.answers.filter((a) => a.slot !== d.position), answered(d.position, { answer: text, ...o })] };
  P = { ...P, questions: P.questions.map((x, i) => (i === d.position ? { ...x, practised: 1, state: "ok" as const } : x)), ready: READY(1) };
  return D;
};

beforeEach(() => {
  P = pack();
  U = pack({ id: 2, kind: "usual", application: null, posting: null, title: "The usual questions", company: "", questions: [q(11, "Walk me through your CV."), q(12, "Tell me about a failure.")] });
  L = list();
  D = null;
  golem = { available: true, reason: null };
  turn = (text) => {
    const d = applyAnswer(text);
    return sse({ kind: "delta", text: "Where would " }, { kind: "delta", text: "dbt sit?" }, { kind: "done", drill: d });
  };
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url} ${init?.body ?? ""}`.trim());
    let m: RegExpExecArray | null;
    if (url === "/api/prep") return Response.json(L);
    if ((m = /^\/api\/prep\/packs\/(\d+)\/drill$/.exec(url))) {
      if (method === "GET") return Response.json({ drill: D, golem });
      const b = body(init);
      const pk = +m[1]! === 2 ? U : P;
      if (pk.questions.length === 0) return Response.json({ error: "this pack has no questions yet: build it first, or add a question of your own" }, { status: 409 });
      const order = b.first ? [pk.questions.find((x) => x.id === b.first)!, ...pk.questions.filter((x) => x.id !== b.first)] : pk.questions;
      D = drill({ id: 5, pack: pk.id, kind: pk.kind, role: pk.kind === "usual" ? "a recruiter on a first call" : "one of Thursday's two engineers", questions: order.map((x, slot) => ({ slot, id: x.id, text: x.text, why: [] })) });
      return Response.json({ drill: D, golem }, { status: 201 });
    }
    if ((m = /^\/api\/prep\/packs\/(\d+)$/.exec(url))) return Response.json({ pack: +m[1]! === 2 ? U : P });
    if (/^\/api\/prep\/packs\/\d+\/events$/.test(url)) return new Response("");
    if (url === "/api/prep/drills/5/turn") {
      const b = body(init);
      return turn(b.text);
    }
    if (url === "/api/prep/drills/5/next") {
      const d = D!;
      const has = d.answers.some((a) => a.slot === d.position);
      const answers = has ? d.answers : [...d.answers, { ...answered(d.position), outcome: "skipped" as const, answer: "", reply: "", feedback: null, state: null }];
      const position = d.position + 1;
      D = { ...d, answers, position, status: position >= d.questions.length ? "done" : "open", endedAt: position >= d.questions.length ? new Date().toISOString() : null, now: new Date().toISOString() };
      return Response.json({ drill: D });
    }
    if (url === "/api/prep/drills/5/practised") {
      const d = D!;
      D = { ...d, answers: [...d.answers, answered(d.position, { outcome: "marked", answer: "", reply: "", feedback: null, state: "thin" })] };
      return Response.json({ drill: D });
    }
    if (url === "/api/prep/drills/5/end") {
      D = { ...D!, status: "done", endedAt: new Date().toISOString() };
      return Response.json({ drill: D });
    }
    if (url === "/api/prep/drills/5/stop") return Response.json({ stopped: true });
    if (url === "/api/stories") return Response.json({ stories: [], draft: { state: "idle", error: null, added: 0, startedAt: null }, golem });
    if (url === "/api/applications") return Response.json({ today: "2026-11-30", applications: [{ id: 10, posting: 7, pack: { id: 1 } }] });
    return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", feedsList: [] });
  }));
  window.location.hash = "";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.location.hash = "";
});

const open = (route: PrepRoute = { kind: "card", application: 10, drill: { mode: "new" } }) => render(<InterviewPrep route={route} onChange={() => undefined} />);
/** The panel once it has what it shows (not while it opens). */
const panel = async () => {
  const p = await screen.findByRole("complementary", { name: "Rehearsal" });
  await waitFor(() => expect(p.getAttribute("aria-busy")).not.toBe("true"));
  return p;
};
const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const answerBox = async () => (await screen.findByLabelText(/Your answer to:/)) as HTMLTextAreaElement;
const send = async (text: string) => {
  const box = await answerBox();
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(within(await panel()).getByRole("button", { name: "Send" }));
};

describe("opening the drill", () => {
  test("Rehearse 20 min opens a panel: question 1 of 3, the clock, whom the interviewer plays, the answer box with the focus", async () => {
    const { container } = render(<InterviewPrep route={{ kind: "card", application: 10 }} onChange={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "Harbor Labs, Data Engineer" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Rehearse 20 min" }).getAttribute("href")).toBe("#prep/a/10/drill/new");
    open();
    const p = await panel();
    await waitFor(() => expect(within(p).getByText(/Rehearsal · question 1 of 3/).textContent).toMatch(/19:\d\d left/));
    expect(within(p).getByRole("heading", { level: 2, name: TEXTS[0]! })).toBeTruthy();
    expect(within(p).getByText("the interviewer plays one of Thursday's two engineers")).toBeTruthy();
    expect(within(p).getByRole("button", { name: "Send" })).toBeTruthy();
    expect(within(p).getByRole("button", { name: "Skip" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Your answer to:/)));
    expect(calls).toContain("POST /api/prep/packs/1/drill {}");
    // the pack stays under the panel
    expect(container.querySelector(".pr-main")).toBeTruthy();
    // no voice in this ticket
    expect(p.textContent).not.toMatch(/🎙|out loud: /);
  });

  test("goes on with the pack's open drill instead of starting another, also from the bare /drill", async () => {
    D = drill({ position: 1, answers: [answered(0)] });
    open({ kind: "card", application: 10, drill: { mode: "resume" } });
    const p = await panel();
    expect(within(p).getByText(/question 2 of 3/)).toBeTruthy();
    // the last answer's feedback stays under the next question, as the design shows it
    expect(within(p).getByText("On your last answer")).toBeTruthy();
    expect(calls.some((c) => c.startsWith("POST /api/prep/packs/1/drill"))).toBe(false);
  });

  test("practise on one question starts a drill with that question first", async () => {
    open({ kind: "card", application: 10, drill: { mode: "question", question: 3 } });
    const p = await panel();
    expect(within(p).getByRole("heading", { level: 2, name: TEXTS[2]! })).toBeTruthy();
    expect(calls).toContain('POST /api/prep/packs/1/drill {"first":3}');
  });

  test("a finished drill shows its summary on /drill, and starts a new one on Rehearse", async () => {
    D = drill({ status: "done", endedAt: new Date().toISOString(), position: 3, answers: [answered(0), answered(1, { outcome: "skipped", answer: "", feedback: null, state: null }), answered(2, { outcome: "skipped", answer: "", feedback: null, state: null })] });
    const { unmount } = open({ kind: "card", application: 10, drill: { mode: "resume" } });
    expect(await screen.findByRole("heading", { level: 2, name: /Done: 1 of 3 questions practised/ })).toBeTruthy();
    unmount();
    open({ kind: "card", application: 10, drill: { mode: "new" } });
    expect(await screen.findByRole("heading", { level: 2, name: TEXTS[0]! })).toBeTruthy();
  });

  test("the usual questions have a drill too, with no posting", async () => {
    open({ kind: "usual", drill: { mode: "new" } });
    const p = await panel();
    expect(within(p).getByText("the interviewer plays a recruiter on a first call")).toBeTruthy();
    expect(within(p).getByRole("heading", { level: 2, name: "Walk me through your CV." })).toBeTruthy();
    expect(calls).toContain("POST /api/prep/packs/2/drill {}");
  });

  test("closing goes back to the pack, and a phone gets a back link to it", async () => {
    open();
    const p = await panel();
    expect(within(p).getByRole("link", { name: /Close the rehearsal/ }).getAttribute("href")).toBe("#prep/a/10");
    expect(within(p).getByRole("link", { name: "← Back to the pack" }).getAttribute("href")).toBe("#prep/a/10");
  });
});

describe("a turn", () => {
  test("Send shows the answer, the interviewer's reply and the feedback on four lines and two points; the pack's Ready bar moves at once", async () => {
    open();
    await panel();
    await send("Not in production. I moved 40 jobs.");
    const p = await panel();
    expect(await within(p).findByRole("heading", { name: "On your answer" })).toBeTruthy();
    expect(within(p).getByText("Not in production. I moved 40 jobs.")).toBeTruthy();
    expect(within(p).getByText("Where would dbt sit?")).toBeTruthy();
    for (const label of ["Structure", "Specifics", "Fits Harbor", "Length"]) expect(within(p).getByText(label)).toBeTruthy();
    expect(within(p).getByText("2 min 40 s, aim for 2")).toBeTruthy();
    expect(p.textContent).toContain("Strong: you owned the gap and bridged it.");
    expect(p.textContent).toContain("Thin: say where dbt sits once events stream in; they will ask.");
    expect(calls).toContain('POST /api/prep/drills/5/turn {"text":"Not in production. I moved 40 jobs."}');
    // the feedback has the focus, so a screen reader reads it
    await waitFor(() => expect(document.activeElement?.id).toBe("dr-fb"));
    // the pack under the panel asks again and shows the new count
    expect(await screen.findByText("1 of 3 questions practised")).toBeTruthy();
    expect(screen.getByText("practised 1× · ok")).toBeTruthy();
  });

  test("Next question goes on, the focus goes to the answer box, and the last feedback stays below it", async () => {
    open();
    await panel();
    await send("An answer.");
    const p = await panel();
    await within(p).findByRole("heading", { name: "On your answer" });
    fireEvent.click(within(p).getByRole("button", { name: "Next question" }));
    expect(await within(p).findByRole("heading", { level: 2, name: TEXTS[1]! })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Your answer to:/)));
    expect(within(p).getByText(/question 2 of 3/)).toBeTruthy();
    expect(within(p).getByRole("heading", { name: "On your last answer" })).toBeTruthy();
  });

  test("Skip goes on without an answer, and nothing is lost", async () => {
    open();
    const p = await panel();
    await within(p).findByRole("button", { name: "Skip" });
    fireEvent.click(within(p).getByRole("button", { name: "Skip" }));
    expect(await within(p).findByRole("heading", { level: 2, name: TEXTS[1]! })).toBeTruthy();
    expect(calls).toContain("POST /api/prep/drills/5/next {}");
  });

  test("Ctrl + Enter sends, and an empty answer is said, not refused silently", async () => {
    open();
    const p = await panel();
    const box = await answerBox();
    fireEvent.click(within(p).getByRole("button", { name: "Send" }));
    expect((await within(p).findByRole("alert")).textContent).toBe("Write your answer first.");
    expect(calls.some((c) => c.includes("/turn"))).toBe(false);
    fireEvent.change(box, { target: { value: "By keyboard." } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(await within(p).findByRole("heading", { name: "On your answer" })).toBeTruthy();
  });

  test("the reply streams in as it comes, and Stop gives the answer back", async () => {
    let push!: (s: string) => void;
    const enc = new TextEncoder();
    turn = () =>
      new Response(
        new ReadableStream({
          start(c) {
            push = (s) => c.enqueue(enc.encode(s));
          },
        }),
      );
    open();
    await panel();
    await send("My answer.");
    const p = await panel();
    await waitFor(() => expect(push).toBeTruthy());
    act(() => push(`data: ${JSON.stringify({ kind: "delta", text: "Fair. " })}\n\n`));
    expect(await within(p).findByText("Fair.")).toBeTruthy();
    expect(within(p).getByText("Rating your answer…")).toBeTruthy();
    fireEvent.click(within(p).getByRole("button", { name: "Stop" }));
    expect(await within(p).findByText(/Stopped\. Your answer is still here\./)).toBeTruthy();
    expect((await answerBox()).value).toBe("My answer.");
    expect(calls).toContain("POST /api/prep/drills/5/stop {}");
  });

  test("a turn that fails keeps the answer in the box and says why", async () => {
    turn = () => sse({ kind: "delta", text: "Fa" }, { kind: "error", message: "golem is not reachable: connection refused", restore: "Mine." });
    open();
    await panel();
    await send("Mine.");
    const p = await panel();
    expect((await within(p).findByRole("alert")).textContent).toContain("golem is not reachable: connection refused");
    expect((await answerBox()).value).toBe("Mine.");
    // and it can be sent again
    turn = (t) => sse({ kind: "done", drill: applyAnswer(t) });
    fireEvent.click(within(p).getByRole("button", { name: "Send" }));
    expect(await within(p).findByRole("heading", { name: "On your answer" })).toBeTruthy();
  });

  test("a turn refused before it starts is said", async () => {
    turn = () => Response.json({ error: "golem is still answering: wait for it or stop it first" }, { status: 409 });
    open();
    await panel();
    await send("Mine.");
    expect((await within(await panel()).findByRole("alert")).textContent).toContain("golem is still answering");
  });

  test("a reply cut short says so, and the feedback is still there; no feedback says why", async () => {
    turn = (t) => sse({ kind: "done", drill: applyAnswer(t, { reply: "Where wo", replyError: "the connection to golem was cut off", feedback: null, feedbackNote: "The feedback did not come back in the right shape, even after a second try, so there is none for this answer." }) });
    open();
    await panel();
    await send("Mine.");
    const p = await panel();
    expect(await within(p).findByText(/stopped short: the connection to golem was cut off/)).toBeTruthy();
    expect(within(p).getByText(/even after a second try, so there is none for this answer/)).toBeTruthy();
    expect(within(p).queryByText("Structure")).toBeNull();
    // Answer again puts the answer back in the box
    fireEvent.click(within(p).getByRole("button", { name: "Answer again" }));
    expect((await answerBox()).value).toBe("Mine.");
  });
});

describe("the clock", () => {
  test("counts down from the server's time, in minutes and seconds, and is not a live region", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    D = drill({ startedAt: new Date(Date.now() - 18 * 60_000).toISOString(), now: new Date().toISOString() });
    open({ kind: "card", application: 10, drill: { mode: "resume" } });
    const p = await panel();
    await waitFor(() => expect(within(p).getByText(/question 1 of 3/).textContent).toMatch(/1:5\d left|2:0\d left/));
    const timer = p.querySelector(".dr-t")!;
    expect(timer.closest("[aria-live]")).toBeNull();
    const before = timer.textContent;
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(timer.textContent).not.toBe(before);
    // the status region holds nothing yet: the seconds are never announced
    expect(p.querySelector("[role=status][aria-live=polite]")?.textContent).toBe("");
  });

  test("announces a minute mark once, politely, and never every second", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    D = drill({ startedAt: new Date(Date.now() - (20 * 60 - 62) * 1000).toISOString(), now: new Date().toISOString() });
    open({ kind: "card", application: 10, drill: { mode: "resume" } });
    const p = await panel();
    const region = p.querySelector("[role=status][aria-live=polite]")!;
    await waitFor(() => expect(within(p).getByText(/question 1 of 3/).textContent).toMatch(/1:\d\d left/));
    expect(region.textContent).toBe("");
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      if (region.textContent && seen.at(-1) !== region.textContent) seen.push(region.textContent);
    }
    expect(seen).toEqual(["1 minute left"]);
  });

  test("at zero it says time is up and lets the person finish: nothing is cut off", async () => {
    D = drill({ startedAt: new Date(Date.now() - 21 * 60_000).toISOString(), now: new Date().toISOString() });
    open({ kind: "card", application: 10, drill: { mode: "resume" } });
    const p = await panel();
    await waitFor(() => expect(within(p).getByText(/question 1 of 3/).textContent).toContain("time is up"));
    expect(within(p).getByText("Time is up. Finish your answer: nothing is cut off.")).toBeTruthy();
    // the box and Send still work
    await send("Finishing my answer after the time.");
    expect(await within(p).findByRole("heading", { name: "On your answer" })).toBeTruthy();
  });

  test("formats the time as m:ss", () => {
    expect(clock(102)).toBe("1:42");
    expect(clock(1200)).toBe("20:00");
    expect(clock(5)).toBe("0:05");
  });
});

describe("golem is not available", () => {
  test("says why in place, and never disables anything: Send, Skip and Mark practised all work", async () => {
    golem = { available: false, reason: "this server was started without golem" };
    L = list({ golem });
    open();
    const p = await panel();
    expect(await within(p).findByText(/golem is not available: this server was started without golem\./)).toBeTruthy();
    expect(p.textContent).toContain("There will be no reply and no feedback.");
    for (const name of ["Send", "Skip", "Mark practised"]) expect((within(p).getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(p).getByRole("button", { name: "Mark practised" }));
    expect(await within(p).findByText(/Marked practised\. It counts in the pack/)).toBeTruthy();
    expect(calls).toContain("POST /api/prep/drills/5/practised {}");
    fireEvent.click(within(p).getByRole("button", { name: "Next question" }));
    expect(await within(p).findByRole("heading", { level: 2, name: TEXTS[1]! })).toBeTruthy();
  });

  test("an answer sent without golem is kept, with the reason there is no feedback", async () => {
    golem = { available: false, reason: "golem is not running" };
    turn = (t) => sse({ kind: "done", drill: applyAnswer(t, { reply: "", feedback: null, state: "thin", feedbackNote: "golem is not available (golem is not running), so there is no reply and no feedback. The question is marked practised." }) });
    open();
    await panel();
    await send("Out loud, then typed.");
    expect(await within(await panel()).findByText(/so there is no reply and no feedback\. The question is marked practised\./)).toBeTruthy();
  });
});

describe("the other states", () => {
  test("an empty pack says so: no questions yet, back to the pack, nothing broken", async () => {
    P = pack({ questions: [] });
    open();
    const p = await panel();
    expect(await within(p).findByRole("heading", { name: "No questions to rehearse yet" })).toBeTruthy();
    expect(p.textContent).toContain("You can also write one of your own");
    expect(within(p).getByRole("link", { name: "Back to the pack" }).getAttribute("href")).toBe("#prep/a/10");
  });

  test("a card with no pack yet says to build it first", async () => {
    L = list({ upcoming: [{ ...list().upcoming[0]!, pack: null }] });
    open();
    const p = await panel();
    expect(await within(p).findByRole("heading", { name: "This card has no prep pack yet" })).toBeTruthy();
  });

  test("a drill that does not open says why and can try again", async () => {
    const real = globalThis.fetch;
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (fail && String(url).endsWith("/drill") && (init?.method ?? "GET") === "GET" ? Response.json({ error: "the database is locked" }, { status: 500 }) : real(url, init))));
    open();
    const p = await panel();
    expect(await within(p).findByRole("heading", { name: "The rehearsal did not open" })).toBeTruthy();
    expect(p.textContent).toContain("the database is locked");
    fail = false;
    fireEvent.click(within(p).getByRole("button", { name: "Try again" }));
    expect(await within(await panel()).findByRole("heading", { level: 2, name: TEXTS[0]! })).toBeTruthy();
  });

  test("the last question done: a summary of what was strong and what to work on, and back to the pack", async () => {
    D = drill({ position: 2, answers: [answered(0), answered(1, { outcome: "skipped", answer: "", feedback: null, state: null })] });
    open({ kind: "card", application: 10, drill: { mode: "resume" } });
    const p = await panel();
    await send("The last one.");
    fireEvent.click(await within(p).findByRole("button", { name: "Finish" }));
    expect(await within(p).findByRole("heading", { level: 2, name: /Done: 2 of 3 questions practised/ })).toBeTruthy();
    expect(within(p).getByRole("heading", { name: "What was strong" })).toBeTruthy();
    expect(within(p).getByRole("heading", { name: "What to work on" })).toBeTruthy();
    expect(within(p).getAllByText("You owned the gap and bridged it.").length).toBeGreaterThan(0);
    expect(within(p).getAllByText("Say where dbt sits once events stream in; they will ask.").length).toBeGreaterThan(0);
    expect(within(p).getByText("skipped")).toBeTruthy();
    expect(within(p).getByRole("link", { name: "Back to the pack" }).getAttribute("href")).toBe("#prep/a/10");
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    // and it can be done again
    fireEvent.click(within(p).getByRole("button", { name: "Rehearse again" }));
    expect(await within(p).findByRole("heading", { level: 2, name: TEXTS[0]! })).toBeTruthy();
  });

  test("End the rehearsal finishes it early", async () => {
    open();
    const p = await panel();
    fireEvent.click(await within(p).findByRole("button", { name: "End the rehearsal" }));
    expect(await within(p).findByRole("heading", { level: 2, name: /Nothing answered this time/ })).toBeTruthy();
    expect(within(p).getByText("No question was answered.")).toBeTruthy();
  });
});

describe("the old rehearsal's addresses", () => {
  test("#prep/7 goes to the drill of that card, #prep/rehearse to the drill of the usual questions", async () => {
    expect(prepRouteOf("#prep/7")).toEqual({ kind: "legacy", posting: 7 });
    open({ kind: "legacy", posting: 7 });
    await waitFor(() => expect(window.location.hash).toBe("#prep/a/10/drill/new"));
    open({ kind: "legacy", posting: null });
    await waitFor(() => expect(window.location.hash).toBe("#prep/usual/drill/new"));
  });

  test("a posting with no card goes to the list of packs", async () => {
    open({ kind: "legacy", posting: 999 });
    await waitFor(() => expect(window.location.hash).toBe("#prep"));
  });

  test("the app opens the drill from the address", async () => {
    window.location.hash = "#prep/a/10/drill";
    render(<App />);
    expect(await screen.findByRole("complementary", { name: "Rehearsal" })).toBeTruthy();
  });
});

describe("accessibility", () => {
  test("passes an axe check at the question, with feedback, without golem, empty, and at the summary", async () => {
    const check = async (container: HTMLElement) => {
      const r = await axe.run(container, AXE);
      expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    };
    const first = open();
    await panel();
    await answerBox();
    await check(first.container);
    await send("An answer.");
    await within(await panel()).findByRole("heading", { name: "On your answer" });
    await check(first.container);
    fireEvent.click(within(await panel()).getByRole("button", { name: "End the rehearsal" }));
    await within(await panel()).findByRole("heading", { level: 2, name: /Done/ });
    await check(first.container);
    first.unmount();

    golem = { available: false, reason: "golem is not running" };
    D = null;
    const away = open();
    await within(await panel()).findByText(/golem is not available/);
    await check(away.container);
    away.unmount();

    golem = { available: true, reason: null };
    P = pack({ questions: [] });
    D = null;
    const empty = open();
    await within(await panel()).findByRole("heading", { name: "No questions to rehearse yet" });
    await check(empty.container);
  });
});
