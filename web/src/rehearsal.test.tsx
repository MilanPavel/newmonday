/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Rehearsal, RehearsalCard, RehearsalHome, RehearsalMsg, RehearsalRow, TurnOut } from "./api.ts";
import { App } from "./app.tsx";
import { sections } from "./rehearsal.tsx";
import { prepOf, routeOf } from "./routes.ts";

const STATS = { read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 1, applications: 2, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "near", home: "Brno, Czechia" };
const ONBOARDED = { onboarded: true, home: { place: "Brno, Czechia", scope: "near", radiusKm: 30, readable: true }, profile: { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] }, cv: { name: "cv.txt", chars: 400 }, wishes: "" };

const CARD: RehearsalCard = { application: 1, posting: 7, title: "Senior Data Engineer", company: "Acme", stage: "interview", rehearsals: 0, last: null, open: null };
const OTHER: RehearsalCard = { application: 2, posting: 8, title: "Analyst", company: "Beta", stage: "applied", rehearsals: 1, last: "2026-11-20T09:00:00Z", open: null };
const SAVED: RehearsalCard = { application: 3, posting: 9, title: "Platform Engineer", company: "Gamma", stage: "saved", rehearsals: 0, last: null, open: null };

const msg = (id: number, role: "assistant" | "user", content: string, stopped = false): RehearsalMsg => ({ id, role, content, stopped, at: "2026-12-01T09:00:00Z" });
const rehearsal = (o: Partial<Rehearsal> = {}): Rehearsal => ({
  id: 3,
  posting: 7,
  title: "Senior Data Engineer",
  company: "Acme",
  status: "open",
  startedAt: "2026-12-01T09:00:00Z",
  endedAt: null,
  summary: null,
  messages: [],
  answers: 0,
  running: false,
  ...o,
});
const SUMMARY = "What to keep\nClear examples with numbers.\nWhat to work on\nSay what you decided, not only what the team did.\nQuestions to ask them\nHow is on-call shared?\nWhat does the first month look like?";

type Server = {
  home: RehearsalHome;
  cards: RehearsalCard[];
  rows: RehearsalRow[];
  saved: Rehearsal | null;
  details: Record<number, Rehearsal>;
  startStatus: number;
  turnStatus: number;
  /** The streams of the turns, newest last. */
  turns: { url: string; body: any; controller: ReadableStreamDefaultController<Uint8Array> }[];
};
let server: Server;
let calls: { method: string; url: string; body: any }[];
const enc = new TextEncoder();

const home = (o: Partial<RehearsalHome> = {}): RehearsalHome => ({ cards: server.cards, golem: { available: true, reason: null }, chat: { supported: true, reason: null }, ...o });

/** What the server says into the newest turn. */
const say = (out: TurnOut) => server.turns.at(-1)!.controller.enqueue(enc.encode(`data: ${JSON.stringify(out)}\n\n`));
const close = () => server.turns.at(-1)!.controller.close();
const delta = (text: string) => say({ kind: "delta", text });

beforeEach(() => {
  calls = [];
  server = { home: undefined as never, cards: [CARD, OTHER], rows: [], saved: null, details: {}, startStatus: 201, turnStatus: 200, turns: [] };
  server.home = home();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/api/stats") return Response.json(STATS);
      if (url === "/api/profile") return Response.json(ONBOARDED);
      if (url.startsWith("/api/rehearsals?") || url === "/api/rehearsals") {
        if (method === "POST") {
          if (server.startStatus !== 201) return Response.json({ error: "this server was started without golem", golem: false }, { status: server.startStatus });
          server.saved = rehearsal();
          server.rows = [{ id: 3, status: "open", startedAt: "2026-12-01T09:00:00Z", endedAt: null, answers: 0, hasSummary: false }, ...server.rows];
          return Response.json({ rehearsal: server.saved }, { status: 201 });
        }
        return Response.json({ ...server.home, cards: url.includes("all=1") ? [...server.cards, SAVED] : server.home.cards });
      }
      if (url === "/api/rehearsals/card/7") return Response.json({ card: CARD, rehearsals: server.rows });
      const one = /^\/api\/rehearsals\/(\d+)$/.exec(url);
      if (one) return Response.json({ rehearsal: server.details[Number(one[1])] ?? server.saved });
      const act = /^\/api\/rehearsals\/(\d+)\/(turn|end|stop)$/.exec(url);
      if (act?.[2] === "stop") return Response.json({ stopped: true });
      if (act) {
        if (server.turnStatus !== 200) return Response.json({ error: "golem is still answering: wait for it or stop it first" }, { status: server.turnStatus });
        let entry!: Server["turns"][number];
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            entry = { url, body, controller };
            server.turns.push(entry);
            init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
  window.location.hash = "#prep/7";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const shown = async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Senior Data Engineer", level: 2 });
};
const axeOk = async () => {
  const { violations } = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
};
const log = () => screen.getByRole("log", { name: "The conversation" });
const turnsSent = () => calls.filter((c) => /\/(turn|end)$/.test(c.url));

/** Start a rehearsal and let the first question come. */
async function started(): Promise<void> {
  await shown();
  fireEvent.click(screen.getByRole("button", { name: "Start a rehearsal" }));
  await waitFor(() => expect(server.turns).toHaveLength(1));
  delta("Tell me about ");
  delta("a pipeline you built.");
  await waitFor(() => expect(log().textContent).toContain("Tell me about a pipeline you built."));
  say({ kind: "done", message: msg(10, "assistant", "Tell me about a pipeline you built.") });
  close();
  await waitFor(() => expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).disabled).toBe(false));
}

describe("the routes", () => {
  test("#prep and #prep/12", () => {
    expect(routeOf("#prep")).toBe("prep");
    expect(routeOf("#prep/12")).toBe("prep");
    expect(prepOf("#prep/12")).toBe(12);
    expect(prepOf("#prep")).toBeNull();
    expect(prepOf("#prep/x")).toBeNull();
  });
});

describe("the summary's three parts", () => {
  test("are split at golem's headings, as text", () => {
    expect(sections(SUMMARY).map((s) => s.heading)).toEqual(["What to keep", "What to work on", "Questions to ask them"]);
    expect(sections(SUMMARY)[2]!.body).toBe("How is on-call shared?\nWhat does the first month look like?");
    expect(sections("## What to keep:\n- a\n**What to work on**\n- b")).toEqual([
      { heading: "What to keep", body: "- a" },
      { heading: "What to work on", body: "- b" },
    ]);
  });

  test("a summary without the headings is kept whole", () => {
    expect(sections("Good session. Work on numbers.")).toEqual([{ heading: null, body: "Good session. Work on numbers." }]);
    expect(sections("")).toEqual([]);
  });
});

describe("the cards", () => {
  test("lists the cards from applied on, the others on request, and a card opens its rehearsal", async () => {
    window.location.hash = "#prep";
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Say it out loud before they ask.");
    const list = await screen.findByRole("heading", { name: "Your cards" });
    const links = within(list.parentElement!).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["#prep/7", "#prep/8"]);
    expect(within(list.parentElement!).getByText(/Beta · applied · 1 rehearsal/)).toBeTruthy();
    expect(screen.getByText("Pick a card to rehearse its interview.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Show every card/));
    await screen.findByText(/Platform Engineer/);
    expect(calls.some((c) => c.url === "/api/rehearsals?all=1")).toBe(true);
    await axeOk();
  });

  test("no card at all says so", async () => {
    window.location.hash = "#prep";
    server.cards = [];
    server.home = home({ cards: [] });
    render(<App />);
    await screen.findByText("No card is at applied or later yet.");
  });
});

describe("a rehearsal under way", () => {
  test("start asks for the first question, and the answer streams in as it comes", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Start a rehearsal" }));
    await waitFor(() => expect(server.turns).toHaveLength(1));
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/rehearsals")?.body).toEqual({ posting: 7 });
    expect(turnsSent()[0]).toMatchObject({ url: "/api/rehearsals/3/turn", body: {} });
    // Nothing yet: a placeholder, and the box is locked while golem answers.
    await waitFor(() => expect(log().textContent).toContain("…"));
    delta("Tell me about ");
    await waitFor(() => expect(log().textContent).toContain("Tell me about"));
    delta("a pipeline you built.");
    await waitFor(() => expect(log().textContent).toContain("Tell me about a pipeline you built."));
    expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    await axeOk();
    say({ kind: "done", message: msg(10, "assistant", "Tell me about a pipeline you built.") });
    close();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    expect(within(log()).getByText("interviewer")).toBeTruthy();
  });

  test("an answer is sent as written, shown at once, and the next question streams", async () => {
    await started();
    const box = screen.getByLabelText("Your answer");
    fireEvent.change(box, { target: { value: "I ran nightly jobs." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(turnsSent().at(-1)).toMatchObject({ url: "/api/rehearsals/3/turn", body: { text: "I ran nightly jobs." } });
    expect(within(log()).getByText("I ran nightly jobs.")).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe("");
    await waitFor(() => expect(server.turns).toHaveLength(2));
    delta("Strong: concrete. Thin: no numbers. Why Acme?");
    await waitFor(() => expect(log().textContent).toContain("Why Acme?"));
    say({ kind: "done", message: msg(12, "assistant", "Strong: concrete. Thin: no numbers. Why Acme?") });
    close();
    await waitFor(() => expect(screen.getByText("1 answer")).toBeTruthy());
  });

  test("everything from golem is text, never HTML", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Start a rehearsal" }));
    await waitFor(() => expect(server.turns).toHaveLength(1));
    const evil = `<img src=x onerror="alert(1)"><b>bold</b> [link](javascript:alert(2)) <script>alert(3)</script>`;
    delta(evil);
    await waitFor(() => expect(log().textContent).toContain("<b>bold</b>"));
    say({ kind: "done", message: msg(10, "assistant", evil) });
    close();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    expect(log().querySelector("img, b, script, a")).toBeNull();
    expect(within(log()).getByText(evil)).toBeTruthy();
  });

  test("Stop ends the answer, keeps what was said and marks it", async () => {
    await started();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "My answer." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(server.turns).toHaveLength(2));
    delta("Strong: a clear start. ");
    await waitFor(() => expect(log().textContent).toContain("a clear start"));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/rehearsals/3/stop" && c.method === "POST")).toBe(true));
    say({ kind: "stopped", message: msg(12, "assistant", "Strong: a clear start.", true), restore: null });
    close();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    expect(log().textContent).toContain("Strong: a clear start.");
    expect(log().textContent).toContain("(stopped)");
    expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).disabled).toBe(false);
  });

  test("a stop before any text gives the answer back in the box", async () => {
    await started();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "My answer." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(server.turns).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    say({ kind: "stopped", message: null, restore: "My answer." });
    close();
    await waitFor(() => expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).value).toBe("My answer."));
    expect(within(log()).queryByText("My answer.")).toBeNull();
  });

  test("an error from golem is shown, and the answer is not lost", async () => {
    await started();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "My answer." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(server.turns).toHaveLength(2));
    say({ kind: "error", message: "golem stopped the answer: the model fell over", kept: null, restore: "My answer." });
    close();
    expect((await screen.findByRole("alert")).textContent).toContain("the model fell over");
    expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).value).toBe("My answer.");
  });

  test("a turn the server refuses says why and keeps the answer", async () => {
    await started();
    server.turnStatus = 409;
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "My answer." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("golem is still answering");
    expect((screen.getByLabelText("Your answer") as HTMLTextAreaElement).value).toBe("My answer.");
  });

  test("a stream that ends too early is reported", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Start a rehearsal" }));
    await waitFor(() => expect(server.turns).toHaveLength(1));
    delta("Half a ques");
    close();
    expect((await screen.findByRole("alert")).textContent).toContain("ended before the answer did");
    expect(screen.getByRole("button", { name: "Ask for the first question" })).toBeTruthy();
  });
});

describe("end and sum up", () => {
  test("asks for the summary and shows its three parts as text", async () => {
    await started();
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "My answer." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(server.turns).toHaveLength(2));
    say({ kind: "done", message: msg(12, "assistant", "Strong: yes. Next?") });
    close();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "End and sum up" }));
    await waitFor(() => expect(server.turns).toHaveLength(3));
    expect(turnsSent().at(-1)).toMatchObject({ url: "/api/rehearsals/3/end" });
    expect((screen.getByRole("button", { name: "End and sum up" }) as HTMLButtonElement).disabled).toBe(true);
    delta(SUMMARY.slice(0, 20));
    server.rows = [{ id: 3, status: "done", startedAt: "2026-12-01T09:00:00Z", endedAt: "2026-12-01T09:20:00Z", answers: 1, hasSummary: true }];
    say({
      kind: "summary",
      view: rehearsal({ status: "done", endedAt: "2026-12-01T09:20:00Z", summary: SUMMARY, answers: 1, messages: [msg(10, "assistant", "Tell me about a pipeline you built."), msg(11, "user", "My answer."), msg(12, "assistant", "Strong: yes. Next?")] }),
    });
    close();
    const region = await screen.findByRole("region", { name: "The summary" });
    for (const heading of ["What to keep", "What to work on", "Questions to ask them"]) expect(within(region).getByRole("heading", { name: heading })).toBeTruthy();
    expect(within(region).getByText(/How is on-call shared\?/)).toBeTruthy();
    // The rehearsal is over: no box, no Send. The conversation stays to read.
    expect(screen.queryByLabelText("Your answer")).toBeNull();
    expect(log().textContent).toContain("My answer.");
    expect(screen.getByRole("button", { name: "Start a rehearsal" })).toBeTruthy();
    await axeOk();
  });
});

describe("earlier rehearsals", () => {
  const done = rehearsal({ id: 2, status: "done", startedAt: "2026-11-20T09:00:00Z", endedAt: "2026-11-20T09:30:00Z", summary: SUMMARY, answers: 2, messages: [msg(1, "assistant", "Why this role?"), msg(2, "user", "Because of the data."), msg(3, "assistant", "Strong: honest. Next?"), msg(4, "user", "I like pipelines.")] });

  beforeEach(() => {
    server.rows = [{ id: 2, status: "done", startedAt: "2026-11-20T09:00:00Z", endedAt: "2026-11-20T09:30:00Z", answers: 2, hasSummary: true }];
    server.details[2] = done;
  });

  test("are listed, and one is read again with its summary", async () => {
    await shown();
    const list = screen.getByRole("heading", { name: "Earlier rehearsals of this card" }).parentElement!;
    expect(within(list).getByText(/2026-11-20 · 2 answers · with a summary/)).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Read the rehearsal of 2026-11-20" }));
    await screen.findByRole("region", { name: "The summary" });
    expect(log().textContent).toContain("Because of the data.");
    expect(screen.getByText(/What does the first month look like/)).toBeTruthy();
    expect(screen.queryByLabelText("Your answer")).toBeNull();
    await axeOk();
  });

  test("an open one is picked up where it was left", async () => {
    server.rows = [{ id: 3, status: "open", startedAt: "2026-12-01T09:00:00Z", endedAt: null, answers: 1, hasSummary: false }, ...server.rows];
    server.details[3] = rehearsal({ messages: [msg(10, "assistant", "Why this role?"), msg(11, "user", "Because of the data."), msg(12, "assistant", "Strong: honest. Next: why Acme?")], answers: 1 });
    await shown();
    await waitFor(() => expect(log().textContent).toContain("why Acme?"));
    expect(screen.queryByRole("button", { name: "Start a rehearsal" })).toBeNull();
    expect(screen.getByRole("button", { name: "End and sum up" })).toBeTruthy();
  });
});

describe("without golem", () => {
  test("the screen says so, Start is off, and earlier rehearsals still open", async () => {
    server.home = home({ golem: { available: false, reason: "this server was started without golem" }, chat: { supported: false, reason: null } });
    server.rows = [{ id: 2, status: "done", startedAt: "2026-11-20T09:00:00Z", endedAt: "2026-11-20T09:30:00Z", answers: 1, hasSummary: true }];
    server.details[2] = rehearsal({ id: 2, status: "done", summary: SUMMARY, answers: 1, messages: [msg(1, "assistant", "Why this role?"), msg(2, "user", "Because.")] });
    await shown();
    expect(screen.getByText(/golem is not available: this server was started without golem/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start a rehearsal" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Read the rehearsal of/ }));
    await screen.findByRole("region", { name: "The summary" });
    expect(log().textContent).toContain("Why this role?");
    await axeOk();
  });

  test("on the socket it says chat needs golem serve", async () => {
    server.home = home({ chat: { supported: false, reason: "newmonday reaches golem over its socket, and the socket cannot chat with an agent. Start newmonday against golem serve (GOLEM_URL and GOLEM_KEY) to rehearse." } });
    await shown();
    expect(screen.getByText(/the socket cannot chat with an agent/)).toBeTruthy();
    expect(screen.getByText(/GOLEM_URL and GOLEM_KEY/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start a rehearsal" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a start that golem refuses is said, with its reason", async () => {
    server.startStatus = 503;
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Start a rehearsal" }));
    expect((await screen.findByRole("alert")).textContent).toContain("golem is not available: this server was started without golem");
  });
});

describe("the pipeline", () => {
  test("a card leads to its rehearsal", async () => {
    window.location.hash = "#pipeline";
    const app = { id: 1, posting: 7, title: "Senior Data Engineer", company: "Acme", place: "Brno", url: null, stage: "interview", position: 0, note: "", nextStep: "", nextDate: null, stageSince: "2026-11-30T00:00:00Z", days: 1, history: [], studio: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/stats") return Response.json(STATS);
        if (url === "/api/profile") return Response.json(ONBOARDED);
        return Response.json({ today: "2026-12-01", stages: ["saved", "drafting", "applied", "interview", "offer", "closed"], applications: [app] });
      }),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Senior Data Engineer/ }));
    expect((await screen.findByRole("link", { name: "Rehearse the interview" })).getAttribute("href")).toBe("#prep/7");
  });
});
