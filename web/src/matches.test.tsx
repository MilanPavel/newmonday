/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BatchView, Candidate, MatchDetail, MatchList, MatchRow } from "./api.ts";
import { App } from "./app.tsx";
import { ageWords } from "./matches.tsx";

const STATS = { read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 2, applications: 0, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "near", home: "Brno, Czechia" };
const ONBOARDED = { onboarded: true, home: { place: "Brno, Czechia", scope: "near", radiusKm: 30, readable: true }, profile: { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] }, cv: null, wishes: "" };

const row = (posting: number, o: Partial<MatchRow> = {}): MatchRow => ({
  posting,
  title: `Data Engineer ${posting}`,
  company: `Acme ${posting}`,
  place: "Brno",
  cls: "near",
  url: `https://jobs.example.test/${posting}`,
  postedAt: "2026-11-28",
  ageDays: 3,
  prescore: 88,
  score: 80,
  verdict: "strong",
  stale: false,
  state: "new",
  hadText: true,
  scoredAt: "2026-12-01T09:00:00Z",
  firstSeen: "2026-11-20T10:00:00Z",
  newToday: false,
  ...o,
});
const detail = (r: MatchRow, o: Partial<MatchDetail> = {}): MatchDetail => ({ ...r, reasons: ["Uses SQL and Python every day", "Pipelines are the whole job"], gaps: ["Asks for Kafka, which your profile does not list"], text: "Build the nightly pipeline.\n\n- SQL\n- Python", ...o });
const candidate = (posting: number): Candidate => ({ posting, title: `Platform Engineer ${posting}`, company: "Harbor Labs", place: "Prague", cls: "near", url: null, postedAt: null, ageDays: null, prescore: 74, stale: false });

type Server = { matches: MatchRow[]; dismissed: MatchRow[]; candidates: Candidate[]; golem: { available: boolean; reason: string | null }; confirmed: boolean; details: Record<number, MatchDetail>; batch: BatchView | null; scoreStatus: number; events: unknown[] };
let server: Server;
let calls: string[];

const sse = (outs: unknown[]) => new Response(new ReadableStream({ start: (c) => (outs.forEach((o) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`))), c.close()) }), { headers: { "content-type": "text/event-stream" } });

const listFor = (url: URL): MatchList => {
  const verdict = url.searchParams.get("verdict");
  const dismissed = url.searchParams.get("show") === "dismissed";
  const live = server.matches.filter((m) => !verdict || m.verdict === verdict);
  return {
    scope: (url.searchParams.get("scope") as any) ?? "near",
    matches: dismissed ? server.dismissed : live,
    counts: { all: server.matches.length, strong: server.matches.filter((m) => m.verdict === "strong").length, maybe: server.matches.filter((m) => m.verdict === "maybe").length, skip: server.matches.filter((m) => m.verdict === "skip").length, dismissed: server.dismissed.length, stale: 0, waiting: server.candidates.length },
    candidates: server.candidates,
    confirmed: server.confirmed,
    golem: server.golem,
    batch: server.batch,
  };
};

beforeEach(() => {
  calls = [];
  const a = row(1, { score: 91, title: "Senior Data Engineer", company: "Acme", ageDays: 3 });
  const b = row(2, { score: 55, verdict: "maybe", title: "Analytics Engineer", company: "Harbor Labs", cls: "rok", place: "Remote, Europe", ageDays: 21 });
  const c = row(3, { score: 20, verdict: "skip", title: "Software Engineer", company: "Birch & Co", stale: true, hadText: false, ageDays: 0, url: null });
  server = {
    matches: [a, b, c],
    dismissed: [row(4, { state: "dismissed", title: "Dismissed Engineer", score: 61, verdict: "maybe" })],
    candidates: [candidate(10), candidate(11)],
    golem: { available: true, reason: null },
    confirmed: true,
    details: { 1: detail(a), 2: detail(b), 3: detail(c, { text: "", reasons: [], gaps: [] }), 4: detail(row(4, { state: "dismissed", title: "Dismissed Engineer", score: 61, verdict: "maybe" })) },
    batch: null,
    scoreStatus: 202,
    events: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const url = new URL(input, "http://x");
      calls.push(`${method} ${url.pathname}${url.search}${init?.body ? ` ${String(init.body)}` : ""}`);
      if (url.pathname === "/api/profile") return Response.json(ONBOARDED);
      if (url.pathname === "/api/matches" && method === "GET") return Response.json(listFor(url));
      if (url.pathname === "/api/matches/score" && method === "POST") {
        if (server.scoreStatus === 503) return Response.json({ error: "golem did not answer (start, 8 s)", golem: false }, { status: 503 });
        const limit = (JSON.parse(String(init?.body)) as { limit?: number }).limit ?? 1;
        const batch: BatchView = { id: "b1", state: "running", startedAt: "x", total: Math.min(limit, 2), done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Harbor Labs", status: "queued" as const }, { posting: 11, title: "Platform Engineer 11", company: "Harbor Labs", status: "queued" as const }].slice(0, limit) };
        return Response.json({ batch }, { status: 202 });
      }
      if (url.pathname === "/api/matches/score/events") return sse(server.events);
      if (url.pathname === "/api/matches/score/stop") return Response.json({ batch: null });
      const one = /^\/api\/matches\/(\d+)(?:\/(pipeline|dismiss|restore))?$/.exec(url.pathname);
      if (one) {
        const id = Number(one[1]);
        if (!one[2]) return Response.json({ match: server.details[id] });
        if (one[2] === "restore") {
          const back = server.dismissed.find((m) => m.posting === id);
          server.dismissed = server.dismissed.filter((m) => m.posting !== id);
          if (back) server.matches.push({ ...back, state: "new" });
        } else {
          const gone = server.matches.find((m) => m.posting === id);
          server.matches = server.matches.filter((m) => m.posting !== id);
          if (one[2] === "dismiss" && gone) server.dismissed.push({ ...gone, state: "dismissed" });
        }
        return Response.json({ ok: true });
      }
      return Response.json(STATS);
    }),
  );
  window.location.hash = "#matches";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const shown = async () => {
  render(<App />);
  return screen.findByRole("list", { name: "Matches, best score first" });
};
const open = async (title: RegExp) => {
  const list = await shown();
  fireEvent.click(within(list).getByRole("button", { name: title }));
  return screen.findByRole("heading", { level: 2, name: /Senior Data Engineer|Analytics Engineer|Software Engineer|Dismissed Engineer/ });
};

describe("ageWords", () => {
  test("days, weeks, months", () => {
    expect([null, 0, 3, 14, 90].map(ageWords)).toEqual(["no date", "today", "3 d", "2 w", "3 mo"]);
  });
});

describe("the list", () => {
  test("rows show company, title, place, scope class, age, score and verdict, best score first", async () => {
    const list = await shown();
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.querySelector(".mtitle")?.textContent)).toEqual(["Senior Data Engineer", "Analytics Engineer", "Software Engineer"]);
    expect(rows[0]?.textContent).toContain("91");
    expect(rows[0]?.textContent).toContain("Acme · Brno");
    expect(rows[0]?.textContent).toContain("near you · 3 d");
    expect(rows[0]?.textContent).toContain("strong");
    expect(rows[1]?.textContent).toContain("Harbor Labs · Remote, Europe");
    expect(rows[1]?.textContent).toContain("remote, open to you · 3 w");
    expect(rows[1]?.textContent).toContain("maybe");
    expect(rows[2]?.textContent).toContain("old score");
    expect(rows[2]?.textContent).toContain("today");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("The roles worth reading, best fit first.");
  });

  test("the candidates wait below with their title match, and the button names the batch", async () => {
    await shown();
    expect(screen.getByRole("button", { name: "Score the best 10" })).toBeTruthy();
    const waiting = screen.getByRole("table", { name: /waiting for a score/i });
    expect(within(waiting).getAllByRole("row")).toHaveLength(3);
    expect(waiting.textContent).toContain("74");
    expect(screen.getByText(/Waiting for a score · 2/)).toBeTruthy();
  });

  test("the batch size is held between 1 and 30", async () => {
    await shown();
    const input = screen.getByLabelText("How many") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "99" } });
    expect(screen.getByRole("button", { name: "Score the best 30" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "7" } });
    expect(screen.getByRole("button", { name: "Score the best 7" })).toBeTruthy();
  });
});

describe("how new a match is", () => {
  test("an ad first seen today says so, and the order can be changed to newest first", async () => {
    server.matches = [row(1, { title: "Old one" }), row(2, { title: "Fresh one", score: 60, verdict: "maybe", newToday: true, firstSeen: "2026-12-01T07:00:00Z" })];
    const list = await shown();
    const rows = within(list).getAllByRole("button");
    expect(rows[0]?.textContent).not.toContain("new today");
    expect(rows[1]?.textContent).toContain("new today");
    const order = screen.getByRole("group", { name: "Order" });
    expect(within(order).getByRole("button", { name: "best score" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(order).getByRole("button", { name: "newest" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("GET /api/matches?") && c.includes("sort=new"))).toBe(true));
    await screen.findByRole("list", { name: "Matches, newest first" });
    expect(within(order).getByRole("button", { name: "newest" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("the filters", () => {
  test("a verdict asks the server for that verdict, with its count on the button", async () => {
    await shown();
    const group = screen.getByRole("group", { name: "Verdict" });
    expect(within(group).getByRole("button", { name: "strong 1" })).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "maybe 1" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("GET /api/matches?") && c.includes("verdict=maybe"))).toBe(true));
    const list = await screen.findByRole("list", { name: "Matches, best score first" });
    await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(1));
    expect(within(list).getByText("Analytics Engineer")).toBeTruthy();
  });

  test("a scope asks the server for that scope", async () => {
    await shown();
    fireEvent.click(within(screen.getByRole("group", { name: "Scope" })).getByRole("button", { name: "Europe" }));
    await waitFor(() => expect(calls.some((c) => c.includes("scope=europe"))).toBe(true));
    expect(within(screen.getByRole("group", { name: "Scope" })).getByRole("button", { name: "Europe" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("dismissed shows what was sent away, and it can be brought back", async () => {
    await shown();
    fireEvent.click(within(screen.getByRole("group", { name: "Verdict" })).getByRole("button", { name: "dismissed 1" }));
    const list = await screen.findByRole("list", { name: "Dismissed matches" });
    fireEvent.click(within(list).getByRole("button", { name: /Dismissed Engineer/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Bring it back" }));
    await waitFor(() => expect(calls).toContain("POST /api/matches/4/restore"));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Dismissed matches" })).toBeNull());
  });

  test("nothing dismissed says so", async () => {
    server.dismissed = [];
    await shown();
    fireEvent.click(within(screen.getByRole("group", { name: "Verdict" })).getByRole("button", { name: "dismissed 0" }));
    expect(await screen.findByText("Nothing dismissed.")).toBeTruthy();
  });
});

describe("the open match", () => {
  test("shows the score, why it fits, what is missing, the text as plain text and a link to the original", async () => {
    await open(/Senior Data Engineer/);
    const panel = screen.getByRole("region", { name: "Senior Data Engineer" });
    expect(within(panel).getByLabelText("Score 91 of 100, strong")).toBeTruthy();
    expect(within(panel).getByText("Uses SQL and Python every day")).toBeTruthy();
    expect(within(panel).getByText("Asks for Kafka, which your profile does not list")).toBeTruthy();
    expect(panel.querySelector(".ptext")?.textContent).toBe("Build the nightly pipeline.\n\n- SQL\n- Python");
    const link = within(panel).getByRole("link", { name: /Open the original/ });
    expect(link.getAttribute("href")).toBe("https://jobs.example.test/1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  test("the text is data from the web: markup in it is shown as it is, never as HTML", async () => {
    server.details[1] = detail(server.matches[0]!, { text: '<img src=x onerror="alert(1)"><b>bold</b> <script>alert(2)</script>' });
    await open(/Senior Data Engineer/);
    const text = document.querySelector(".ptext");
    expect(text?.textContent).toBe('<img src=x onerror="alert(1)"><b>bold</b> <script>alert(2)</script>');
    expect(text?.querySelector("img, b, script")).toBeNull();
  });

  test("a posting scored on title only, with an old score, says both, and can be scored again", async () => {
    await open(/Software Engineer/);
    expect(screen.getByText(/scored on the title, company and place only/)).toBeTruthy();
    expect(screen.getByText(/old score: your profile changed/)).toBeTruthy();
    expect(screen.getByText("newmonday has no text for this posting.")).toBeTruthy();
    expect(screen.getByText("golem gave no reasons.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open the original/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "score again" }));
    await waitFor(() => expect(calls).toContain('POST /api/matches/score {"posting":3}'));
  });

  test("To pipeline moves the match and takes it off the list", async () => {
    await open(/Senior Data Engineer/);
    fireEvent.click(screen.getByRole("button", { name: "To pipeline" }));
    await waitFor(() => expect(calls).toContain("POST /api/matches/1/pipeline"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Senior Data Engineer/ })).toBeNull());
    expect(screen.queryByRole("region", { name: "Senior Data Engineer" })).toBeNull();
  });

  test("Not for me sends it to the dismissed filter", async () => {
    await open(/Analytics Engineer/);
    fireEvent.click(screen.getByRole("button", { name: "Not for me" }));
    await waitFor(() => expect(calls).toContain("POST /api/matches/2/dismiss"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Analytics Engineer/ })).toBeNull());
    expect(within(screen.getByRole("group", { name: "Verdict" })).getByRole("button", { name: "dismissed 2" })).toBeTruthy();
  });
});

describe("scoring", () => {
  test("Score the best 10 starts a batch, shows its progress live and ends with the list reloaded", async () => {
    const running = (done: number): BatchView => ({
      id: "b1",
      state: "running",
      startedAt: "x",
      total: 2,
      done,
      failed: 0,
      canceled: 0,
      error: null,
      items: [
        { posting: 10, title: "Platform Engineer 10", company: "Harbor Labs", status: done ? "done" : "scoring", score: 77, verdict: "strong", hadText: true },
        { posting: 11, title: "Platform Engineer 11", company: "Harbor Labs", status: done ? "scoring" : "queued" },
      ],
    });
    server.events = [{ kind: "batch", batch: running(1) }, { kind: "batch", batch: { ...running(2), state: "done", items: running(1).items.map((i) => ({ ...i, status: "done", score: 70, verdict: "strong" as const })) } }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Score the best 10" }));
    await waitFor(() => expect(calls).toContain('POST /api/matches/score {"limit":10}'));
    expect(await screen.findByText(/Done: 2 scored/)).toBeTruthy();
    expect(screen.getByText(/Platform Engineer 10/, { selector: "b" })).toBeTruthy();
    // the batch ended: the list is asked for again
    await waitFor(() => expect(calls.filter((c) => c === "GET /api/matches" || c.startsWith("GET /api/matches?")).length).toBeGreaterThanOrEqual(2));
  });

  test("Stop is there while the batch runs, and asks the server to cancel what is left", async () => {
    server.batch = { id: "b1", state: "running", startedAt: "x", total: 2, done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Harbor Labs", status: "scoring" }] };
    server.events = [{ kind: "batch", batch: server.batch }];
    await shown();
    expect(await screen.findByText(/Scoring 0 of 2/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Score the best 10" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls).toContain("POST /api/matches/score/stop"));
  });

  test("a failed posting says why and the rest still count", async () => {
    const batch: BatchView = { id: "b1", state: "done", startedAt: "x", total: 2, done: 1, failed: 1, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Harbor Labs", status: "failed", error: "the model did not answer" }, { posting: 11, title: "Platform Engineer 11", company: "Harbor Labs", status: "done", score: 66, verdict: "maybe", hadText: false }] };
    server.events = [{ kind: "batch", batch }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Score the best 10" }));
    expect(await screen.findByText(/Done: 1 scored, 1 failed/)).toBeTruthy();
    expect(screen.getByText(/the model did not answer/)).toBeTruthy();
    expect(screen.getByText(/66 maybe \(title only\)/)).toBeTruthy();
  });
});

describe("without golem, or without a profile", () => {
  test("the screen says golem is not there and still lists the candidates with their title match", async () => {
    server.golem = { available: false, reason: "golem did not answer (start, 8 s)" };
    server.matches = [];
    render(<App />);
    expect(await screen.findByText(/golem is not available: golem did not answer/)).toBeTruthy();
    expect(screen.getByRole("table", { name: /waiting for a score/i }).textContent).toContain("Platform Engineer 10");
    expect(screen.getByText(/No scored matches in this scope yet/)).toBeTruthy();
  });

  test("pressing the button when golem is gone says why and keeps the screen", async () => {
    server.scoreStatus = 503;
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Score the best 10" }));
    expect((await screen.findByRole("alert")).textContent).toBe("golem is not available: golem did not answer (start, 8 s)");
    expect(screen.getByRole("list", { name: "Matches, best score first" })).toBeTruthy();
  });

  test("with no confirmed profile the button is off and the screen says why", async () => {
    server.confirmed = false;
    await shown();
    expect((screen.getByRole("button", { name: "Score the best 10" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Confirm your profile first/)).toBeTruthy();
  });
});

describe("accessibility", () => {
  test("the list passes an axe check", async () => {
    await shown();
    const { violations } = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("an open match passes an axe check", async () => {
    await open(/Senior Data Engineer/);
    await screen.findByText("Uses SQL and Python every day");
    const { violations } = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("a running batch passes an axe check", async () => {
    server.batch = { id: "b1", state: "running", startedAt: "x", total: 1, done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Harbor Labs", status: "scoring" }] };
    server.events = [{ kind: "batch", batch: server.batch }];
    await shown();
    await screen.findByText(/Scoring 0 of 1/);
    const { violations } = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
