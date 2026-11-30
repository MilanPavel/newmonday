import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Night, Today, TodayMatch } from "./api.ts";
import { App } from "./app.tsx";

const STATS = { read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 2, applications: 0, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "near", home: "Brno, Czechia", nightHour: 5, nextNight: new Date(Date.now() + 3 * 3600_000 + 30_000).toISOString() };
const ONBOARDED = { onboarded: true, home: { place: "Brno, Czechia", scope: "near", radiusKm: 30, readable: true }, profile: { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] }, cv: null, wishes: "", night: { budget: 20, hour: 2 } };

const match = (posting: number, o: Partial<TodayMatch> = {}): TodayMatch => ({ posting, title: `Data Engineer ${posting}`, company: `Acme ${posting}`, place: "Brno", score: 91 - posting, verdict: "strong", state: "new", ...o });

const night = (o: Partial<Night> = {}): Night => ({
  id: 3,
  trigger: "timer",
  status: "done",
  startedAt: "2026-12-01T01:00:00.000Z",
  finishedAt: "2026-12-01T01:09:00.000Z",
  steps: [
    { key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 37 postings new" },
    { key: "pick", title: "Pick what to score", status: "done", note: "12 picked of at most 20, 11 with their text" },
    { key: "scout", title: "golem scores and writes the brief", status: "done", note: "12 of 12 scored, brief written" },
  ],
  feeds: 4,
  added: 37,
  picked: 12,
  scored: 12,
  cost: null,
  brief: "Two roles stand out.\n\nThe platform one uses SQL every day.",
  top: [1, 2],
  error: null,
  ...o,
});

const today = (o: Partial<Today> = {}): Today => ({
  confirmed: true,
  budget: 20,
  hour: 2,
  nextAt: "2026-12-02T01:00:00.000Z",
  night: night(),
  brief: { text: night().brief, at: "2026-12-01T01:00:00.000Z", night: 3 },
  top: [match(1), match(2, { verdict: "maybe", score: 62 })],
  needs: {
    strong: [match(1)],
    drafts: [{ id: 5, posting: 7, title: "Platform Engineer", company: "Harbor Labs" }],
    due: [{ id: 9, posting: 8, title: "Data Analyst", company: "Birch", stage: "applied", nextStep: "Ask for news", nextDate: "2026-12-01" }],
  },
  log: [night(), night({ id: 2, trigger: "manual", status: "failed", brief: "", top: [], steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 0 postings new" }, { key: "pick", title: "Pick what to score", status: "done", note: "3 picked of at most 20, 3 with their text" }, { key: "scout", title: "golem scores and writes the brief", status: "failed", note: "the model did not answer" }], scored: 0, picked: 3, added: 0 })],
  golem: { available: true, reason: null },
  ...o,
});

let server: { today: Today; runStatus: number; runError: string };
let calls: string[];
/** Push a night snapshot to the page's open event stream; end it with `end`. */
let push: (n: Night) => void;
let end: () => void;

beforeEach(() => {
  calls = [];
  server = { today: today(), runStatus: 202, runError: "a night is already running" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const url = new URL(input, "http://x");
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/api/profile") return Response.json(ONBOARDED);
      if (url.pathname === "/api/today") return Response.json(server.today);
      if (url.pathname === "/api/night/run") {
        if (server.runStatus !== 202) return Response.json({ error: server.runError }, { status: server.runStatus });
        return Response.json({ night: night({ id: 4, trigger: "manual", status: "running", brief: "", top: [], steps: night().steps.map((s) => ({ ...s, status: "waiting" as const, note: "" })) }) }, { status: 202 });
      }
      if (url.pathname === "/api/night/events") {
        const enc = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(c) {
              push = (n) => c.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "night", night: n })}\n\n`));
              end = () => c.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return Response.json(STATS);
    }),
  );
  window.location.hash = "#today";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("the Today screen", () => {
  test("shows the brief, the top matches, what needs you and the last nights", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("What the night found.");
    const brief = await screen.findByRole("region", { name: "The brief" });
    expect(within(brief).getByText(/Two roles stand out/).textContent).toContain("The platform one uses SQL every day.");
    expect(within(brief).getByText(/Last night: 4 feeds read, 37 new, 12 of 12 scored/)).toBeTruthy();
    expect(within(brief).getByText(/Next: 02:00/)).toBeTruthy();

    const top = screen.getByRole("region", { name: "The top of the night" });
    const rows = within(top).getAllByRole("link", { name: /Data Engineer/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("href")).toBe("#matches");
    expect(within(rows[0]!).getByText("90")).toBeTruthy();
    expect(within(top).getByRole("link", { name: "All matches" }).getAttribute("href")).toBe("#matches");

    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(within(needs).getByRole("link", { name: "Draft for Platform Engineer, Harbor Labs" }).getAttribute("href")).toBe("#studio/7");
    expect(within(needs).getByRole("link", { name: "Data Analyst, Birch" }).getAttribute("href")).toBe("#pipeline");
    expect(within(needs).getByText(/Ask for news, due 2026-12-01/)).toBeTruthy();
    expect(within(needs).getAllByRole("link", { name: /Data Engineer 1/ })).toHaveLength(1);

    const log = screen.getByRole("region", { name: "The last nights" });
    expect(within(log).getAllByRole("listitem")).toHaveLength(2);
    expect(within(log).getByText(/the model did not answer/)).toBeTruthy();
    expect(within(log).getByText(/started by you/)).toBeTruthy();
  });

  test("says in one line how fresh the data is", async () => {
    server.today = today({ fresh: "Data is fresh: 9 sources read, the newest 3 h ago, the oldest 5 h ago." });
    render(<App />);
    const brief = await screen.findByRole("region", { name: "The brief" });
    expect(within(brief).getByText("Data is fresh: 9 sources read, the newest 3 h ago, the oldest 5 h ago.")).toBeTruthy();
  });

  test("shows what golem wrote as text, never as HTML", async () => {
    server.today = today({
      brief: { text: 'Look at <b>this</b> <img src="x" onerror="alert(1)"> one.', at: "2026-12-01T01:00:00.000Z", night: 3 },
      top: [match(1, { title: "<i>Engineer</i>" })],
    });
    const { container } = render(<App />);
    const brief = await screen.findByRole("region", { name: "The brief" });
    expect(within(brief).getByText(/Look at <b>this<\/b> <img src="x" onerror="alert\(1\)"> one\./)).toBeTruthy();
    expect(container.querySelector(".main img")).toBeNull();
    expect(brief.querySelector("b")).toBeNull();
    expect(screen.getByRole("region", { name: "The top of the night" }).querySelector("i")).toBeNull();
    expect(screen.getByText("<i>Engineer</i>")).toBeTruthy();
  });

  test("on the first day says what will happen tonight and offers the button", async () => {
    server.today = today({ night: null, brief: null, top: [], log: [], needs: { strong: [], drafts: [], due: [] }, confirmed: true });
    render(<App />);
    const first = await screen.findByRole("region", { name: "Nothing has run yet" });
    expect(within(first).getByText(/Tonight at 02:00 newmonday reads the feeds/)).toBeTruthy();
    expect(within(first).getByText(/score up to 20 postings/)).toBeTruthy();
    expect(within(first).getByRole("button", { name: "Run the night shift now" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "The brief" })).toBeNull();
    expect(screen.queryByText(/Nothing is scored until you confirm/)).toBeNull();
  });

  test("on the first day without a confirmed profile says nothing is scored yet", async () => {
    server.today = today({ night: null, brief: null, top: [], log: [], needs: { strong: [], drafts: [], due: [] }, confirmed: false, budget: 0 });
    render(<App />);
    const first = await screen.findByRole("region", { name: "Nothing has run yet" });
    expect(within(first).getByText(/nothing \(the budget is 0\)/)).toBeTruthy();
    expect(within(first).getByRole("link", { name: "Start with your CV" }).getAttribute("href")).toBe("#start");
  });

  test("a night without golem says that scoring was skipped, and why", async () => {
    const skipped = night({
      brief: "",
      top: [],
      scored: 0,
      picked: 0,
      steps: [
        { key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 37 postings new" },
        { key: "pick", title: "Pick what to score", status: "skipped", note: "scoring skipped: golem is not reachable (golem is not running here)" },
        { key: "scout", title: "golem scores and writes the brief", status: "skipped", note: "scoring skipped: golem is not reachable (golem is not running here)" },
      ],
    });
    server.today = today({ night: skipped, brief: null, top: [], log: [skipped], golem: { available: false, reason: "golem is not running here" } });
    render(<App />);
    const log = await screen.findByRole("region", { name: "The last nights" });
    expect(within(log).getAllByText(/scoring skipped: golem is not reachable \(golem is not running here\)/).length).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toContain("golem is not reachable: golem is not running here");
    const brief = screen.getByRole("region", { name: "The brief" });
    expect(within(brief).getByText(/There is no brief yet/)).toBeTruthy();
    // The button still works without golem: the night reads the feeds.
    expect((within(brief).getByRole("button", { name: "Run the night shift now" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("shows the cost only when it is known", async () => {
    server.today = today({ log: [night({ cost: 0.09 })], night: night({ cost: 0.09 }) });
    render(<App />);
    expect((await screen.findAllByText(/12 of 12 scored, cost 0\.09/)).length).toBeGreaterThan(0);
  });

  test("run now shows the steps as they happen, then the new brief", async () => {
    server.today = today({ night: null, brief: null, top: [], log: [], needs: { strong: [], drafts: [], due: [] } });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Run the night shift now" }));
    await waitFor(() => expect(calls).toContain("GET /api/night/events"));
    expect(calls).toContain("POST /api/night/run");
    const running = night({ id: 4, status: "running", brief: "", top: [], steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 9 postings new" }, { key: "pick", title: "Pick what to score", status: "running", note: "" }, { key: "scout", title: "golem scores and writes the brief", status: "waiting", note: "" }] });
    act(() => push(running));
    const progress = await screen.findByText("The night shift is running");
    const box = progress.closest(".card") as HTMLElement;
    expect(within(box).getByText(/4 of 4 feeds answered, 9 postings new/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Running…" }) as HTMLButtonElement).disabled).toBe(true);

    // The night ends: the screen reads Today again and shows the brief.
    server.today = today({ log: [night({ id: 4, trigger: "manual" })], night: night({ id: 4, trigger: "manual" }) });
    act(() => {
      push(night({ id: 4, trigger: "manual" }));
      end();
    });
    expect(await screen.findByRole("region", { name: "The brief" })).toBeTruthy();
    expect(screen.queryByText("The night shift is running")).toBeNull();
    expect(calls.filter((c) => c === "GET /api/today")).toHaveLength(2);
  });

  test("run now says why when a night or a batch is running already", async () => {
    server.runStatus = 409;
    server.runError = "a batch is running in Matches; the night shift waits until it ends";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Run the night shift now" }));
    expect((await screen.findByRole("alert")).textContent).toBe("a batch is running in Matches; the night shift waits until it ends");
    expect(calls).not.toContain("GET /api/night/events");
  });

  test("a night that is running when the page opens is followed", async () => {
    const running = night({ id: 5, status: "running", brief: "", top: [] });
    server.today = today({ night: running, log: [running] });
    render(<App />);
    await waitFor(() => expect(calls).toContain("GET /api/night/events"));
    act(() => push(running));
    expect(await screen.findByText("The night shift is running")).toBeTruthy();
    act(() => end());
  });

  test("says so when the server does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    expect(await screen.findByText(/The server did not answer/)).toBeTruthy();
  });

  test("passes an axe check, with a brief and on the first day", async () => {
    const opts = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
    const a = render(<App />);
    await screen.findByRole("region", { name: "The brief" });
    expect((await axe.run(a.container, opts)).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    a.unmount();
    server.today = today({ night: null, brief: null, top: [], log: [], needs: { strong: [], drafts: [], due: [] } });
    const b = render(<App />);
    await screen.findByRole("region", { name: "Nothing has run yet" });
    expect((await axe.run(b.container, opts)).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("the header and the rail", () => {
  test("next sweep counts down to the server's next night, and the box shows its hour", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("05:00", { selector: ".kv b" })).toBeTruthy());
    const sweep = screen.getByText("next sweep", { selector: ".stat small" }).parentElement!;
    expect(within(sweep).getByText(/^[23]:\d\d:\d\d$/)).toBeTruthy();
  });
});
