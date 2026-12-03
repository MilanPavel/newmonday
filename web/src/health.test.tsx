import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { groupProblems, needsYou, selfWords, steps, tiles } from "./health.ts";
import { NOTHING, SETTINGS, stage } from "./run-fixtures.ts";
import type { RunInfo, RunProblem, RunState, RunStage } from "./run-api.ts";

type P = RunProblem & { cause?: string; subject?: string; fixes?: "run" | "background" };
const p = (text: string, o: Partial<P> = {}): P => ({ text, action: "", details: "", ...o });

const SITE_NAMES = ["StartupJobs.cz", "Hitprace.cz", "Jobicy", "Himalayas"];
const notConnected = SITE_NAMES.map((n) => p(`${n}: golem is not connected to this site's server right now.`, { action: `golem reconnects by itself; search again in a minute. If it stays, check '${n.toLowerCase()}'`, details: `mcp: server '${n.toLowerCase()}' not connected`, cause: "sites/not-connected", subject: n }));
const siteRows = SITE_NAMES.map((name) => ({ site: name.toLowerCase(), name, status: "failed", searches: 0, found: 0, added: 0, reason: "not connected", capped: false, queries: [] }));
const sitesFailed = stage("sites", { status: "failed", counts: { sites: 4 }, detail: { sites: siteRows }, problems: notConnected });
const feedsOk = stage("feeds", { status: "done", counts: { feeds: 11, read: 10, seen: 21677, new: 1815 }, problems: [p("Ashby: it did not answer.", { action: "It is tried again next run", details: "ETIMEDOUT", cause: "feeds/timeout", subject: "Ashby", fixes: "run" })] });
const placesOk = stage("places", { status: "done", counts: { offices: 2, waiting: 3 }, problems: ["Artificial Analysis", "Reddit"].map((c) => p(`The offices of ${c} were not read: no answer in time.`, { details: `${c}: timeout`, cause: "places/timeout", subject: c, fixes: "background" })) });
const scoreOk = stage("score", { status: "done", counts: { scored: 20, strong: 3 } });
const pickOk = stage("pick", { status: "done", counts: { picked: 20 } });
const briefOk = stage("brief", { status: "done" });
const STAGES = [feedsOk, sitesFailed, pickOk, scoreOk, placesOk, briefOk];

describe("groupProblems", () => {
  test("the same cause on four job sites is one problem that names them all, with one action and every raw text once", () => {
    const g = groupProblems([sitesFailed]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ cause: "sites/not-connected", retry: "sites", needs: true, fixes: null, subjects: SITE_NAMES, what: "golem is not connected to the 4 job sites." });
    expect(g[0]!.todo).toContain("MCP servers");
    expect(g[0]!.details).toHaveLength(4);
  });

  test("the key decides, not the words: one site with other words but the same key joins; another key stays apart", () => {
    const odd = stage("sites", { problems: [p("Alpha says something else.", { cause: "sites/not-connected", subject: "Alpha" }), p("Beta asked to slow down.", { cause: "sites/slow-down", subject: "Beta", fixes: "run" })] });
    const g = groupProblems([odd]);
    expect(g.map((x) => [x.cause, x.subjects])).toEqual([["sites/not-connected", ["Alpha"]], ["sites/slow-down", ["Beta"]]]);
    expect(groupProblems([stage("sites", { problems: [...notConnected, odd.problems[0]!] })])[0]!.subjects).toHaveLength(5);
  });

  test("picking and scoring skipped for one reason is one problem", () => {
    const same = p("Nothing is scored without a confirmed profile.", { action: "save your profile first", cause: "score/no-profile" });
    const g = groupProblems([stage("pick", { status: "skipped", problems: [same] }), stage("score", { status: "skipped", problems: [same] })]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ retry: "score", needs: true, subjects: [], what: "Nothing is scored without a confirmed profile." });
  });

  test("what a run or a background worker retries fixes itself, and comes after what needs a person", () => {
    const g = groupProblems(STAGES);
    expect(g.map((x) => [x.cause, x.needs])).toEqual([["sites/not-connected", true], ["feeds/timeout", false], ["places/timeout", false]]);
    expect(needsYou(g)).toHaveLength(1);
    expect(g[2]).toMatchObject({ what: "2 companies failed the same way.", fixes: "background", subjects: ["Artificial Analysis", "Reddit"] });
    expect(selfWords(g[1]!, "02:00")).toBe("It is tried again in the next run, at 02:00.");
    expect(selfWords(g[2]!, "02:00")).toMatch(/background reader/);
  });

  test("a problem of a run stored before the keys is a problem of its own that needs a person", () => {
    const old = stage("places", { problems: [p("One thing."), p("Another thing.")] });
    expect(groupProblems([old]).map((x) => [x.cause, x.needs, x.retry])).toEqual([["places/older-0", true, "places"], ["places/older-1", true, "places"]]);
  });

  test("no problems, no groups; a stage the server sent without problems does not break it", () => {
    expect(groupProblems(NOTHING.stages)).toEqual([]);
    expect(groupProblems([{ key: "score" } as RunStage])).toEqual([]);
  });
});

describe("the tiles and the six steps", () => {
  test("real numbers: feeds, sites with the cause, places, scoring; the tone follows the groups", () => {
    const groups = groupProblems(STAGES);
    const t = tiles(STAGES, groups, { placed: 862, total: 1412 });
    expect(t.map((x) => [x.key, x.big, x.tone])).toEqual([["feeds", "10 of 11", "work"], ["sites", "0 of 4", "bad"], ["places", "61 %", "work"], ["score", "20", "good"]]);
    expect(t[1]!.sub).toBe("one cause, see below");
    expect(t[0]!.sub).toBe("21,677 postings read · 1,815 new");
    expect(t[3]!.sub).toBe("scored in the last run · 3 strong");
  });

  test("a step that has not run says so; places without the map numbers fall back to the run's offices", () => {
    const t = tiles(NOTHING.stages, [], null);
    expect(t.every((x) => x.tone === "idle" && x.sub === "has not run yet")).toBe(true);
    expect(tiles(STAGES, [], null)[2]).toMatchObject({ big: "2", sub: "offices found in the last run" });
  });

  test("the six steps: how each ended in a few words", () => {
    const s = steps(STAGES);
    expect(s.map((x) => x.title)).toEqual(["Feeds", "Job sites", "Pick", "Score", "Places", "Brief"]);
    expect(s[0]).toMatchObject({ ok: true, lines: ["10 of 11 read", "1,815 new"] });
    expect(s[1]).toMatchObject({ ok: false, lines: ["0 of 4", "a problem"] });
    expect(s[4]!.lines).toEqual(["2 offices found", "3 for later"]);
    expect(s[5]!.lines).toEqual(["written"]);
  });
});

// ---- the page ------------------------------------------------------------------------------------------------------------

const RUN: RunInfo = { id: 12, status: "done", startedAt: new Date(Date.now() - 3_600_000).toISOString(), finishedAt: new Date(Date.now() - 3_600_000 + 14_000).toISOString(), startedBy: "person", only: null, stopped: false, stop: "", calls: null, cost: null, error: null, stages: STAGES };
const STATE: RunState = { running: false, run: RUN, stages: STAGES.map((s) => ({ ...s, run: 12 })), next: { at: new Date(Date.now() + 5 * 3_600_000).toISOString(), hour: 2 }, missed: null, settings: SETTINGS, searchesLeft: 4, history: [RUN] };
let state: RunState = STATE;
let calls: string[] = [];
let refuse: string | null = null;

beforeEach(() => {
  state = STATE;
  calls = [];
  refuse = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      calls.push(key);
      if (key === "GET /api/run") return Response.json(state);
      if (key === "GET /api/run/12") return Response.json({ run: RUN });
      if (key === "GET /api/run/events") return new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { headers: { "Content-Type": "text/event-stream" } });
      if (key.startsWith("POST /api/run")) return refuse ? Response.json({ error: refuse }, { status: 409 }) : Response.json({ run: RUN }, { status: 202 });
      if (key === "GET /api/sources/overview") return Response.json({ map: { placed: 862, notRead: 550, remote: 10, cities: [], classes: {} } });
      return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const open = (hash = "#admin/health") => {
  window.location.hash = hash;
  return render(<App />);
};

describe("Admin, Health", () => {
  test("four tiles from real numbers, one problem for the four sites, what fixes itself with when, the last run as six steps", async () => {
    const { container } = open();
    expect(await screen.findByText("Needs you · 1")).toBeTruthy();
    const tileText = Array.from(container.querySelectorAll(".tile")).map((t) => t.textContent);
    expect(tileText).toEqual([
      "Job feeds10 of 1121,677 postings read · 1,815 new",
      "Job sites (through golem)0 of 4one cause, see below",
      "Company places61 %862 of 1,412 postings have a place on the map · 3 companies wait, working in the background",
      "Scoring20scored in the last run · 3 strong",
    ]);
    const need = container.querySelectorAll(".prob:not(.self)");
    expect(need).toHaveLength(1);
    expect(need[0]!.textContent).toContain("golem is not connected to the 4 job sites.");
    expect(need[0]!.textContent).toContain("StartupJobs.cz, Hitprace.cz, Jobicy and Himalayas.");
    expect(need[0]!.textContent).toContain("What to do:");
    expect(within(need[0] as HTMLElement).getAllByRole("button")).toHaveLength(1);
    // the raw texts are behind a fold, each once
    expect(need[0]!.querySelectorAll("details pre")).toHaveLength(4);
    expect(screen.getByText("Fixes itself · 2", { exact: false })).toBeTruthy();
    const selves = container.querySelectorAll(".prob.self");
    expect(selves).toHaveLength(2);
    expect(selves[0]!.textContent).toContain("It is tried again in the next run, at ");
    expect(selves[1]!.textContent).toContain("The background reader tries again later.");
    expect(selves[1]!.textContent).toContain("Artificial Analysis and Reddit.");
    expect(screen.getByText(/^Last run · /)).toBeTruthy();
    const six = within(screen.getByRole("list", { name: "The six steps of the last run" })).getAllByRole("listitem");
    expect(six.map((l) => l.textContent)).toEqual(["1 Feeds10 of 11 read1,815 new", "2 Job sites0 of 4a problem", "3 Pick20 picked", "4 Score20 scored3 strong", "5 Places2 offices found3 for later", "6 Briefwritten"]);
    expect(screen.getByRole("button", { name: "Run now" })).toBeTruthy();
    expect(screen.getByText(/next run at \d\d:\d\d/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "all runs and the log" }).getAttribute("href")).toBe("#admin/run");
    // the header pill counts exactly the groups of "Needs you"
    expect(await screen.findByRole("link", { name: "Admin · 1 needs you" })).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  });

  test("the retry button starts the step of the cause; a self-fixing one has its own button; the server's sentence shows in place", async () => {
    open();
    await screen.findByText("Needs you · 1");
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(calls).toContain("POST /api/run/stage/sites"));
    fireEvent.click(screen.getByRole("button", { name: "Read now" }));
    await waitFor(() => expect(calls).toContain("POST /api/run/stage/feeds"));
    refuse = "a run is already going";
    fireEvent.click(screen.getAllByRole("button", { name: "Try now" })[0]!);
    expect((await screen.findByRole("status")).textContent).toBe("a run is already going");
  });

  test("Run now starts a run", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() => expect(calls).toContain("POST /api/run"));
  });

  test("with nothing wrong: no problems, no pill count; with nothing run yet: tiles say so", async () => {
    state = { ...STATE, stages: STATE.stages.map((s) => ({ ...s, problems: [] })) };
    open();
    expect(await screen.findByText("Needs you · 0")).toBeTruthy();
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Admin" })).toBeTruthy();
  });

  test("nothing has run yet", async () => {
    state = NOTHING;
    const { container } = open();
    expect(await screen.findByText("Nothing has run yet.")).toBeTruthy();
    // feeds, sites and scoring have not run; the places tile has the map's numbers
    expect(container.querySelectorAll(".tile.idle")).toHaveLength(3);
  });

  test("a run going is said, with the way to watch and stop it", async () => {
    state = { ...STATE, running: true, run: { ...RUN, status: "running", finishedAt: null } };
    open();
    expect((await screen.findByText(/A run is going now/)).textContent).toContain("Runs and log");
    expect(screen.getByRole("link", { name: "Watch it in Runs and log" }).getAttribute("href")).toBe("#admin/run");
  });

  test("the old Run links land on Runs and log", async () => {
    open("#sources/run/12");
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Runs and log");
    expect(await screen.findByRole("heading", { name: /^Run of / })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the run" })).toBeTruthy();
  });
});

describe("Admin, Runs and log", () => {
  test("a table of runs with the mock's columns; the result says how many problems; the log opens on problems only", async () => {
    const quiet: RunInfo = { ...RUN, id: 13, stages: [feedsOk, { ...stage("sites", { status: "done", detail: { sites: siteRows.map((x) => ({ ...x, status: "done" })) } }) }, pickOk, scoreOk, stage("places", { status: "done" }), briefOk] };
    const fine: RunInfo = { ...RUN, id: 14, stages: [{ ...feedsOk, problems: [] }, sitesFailed, pickOk, scoreOk, stage("places", { status: "done" }), briefOk].map((x) => (x.key === "sites" ? { ...x, status: "done" as const, problems: [] } : x)) };
    state = { ...STATE, history: [{ ...RUN, id: 12 }, quiet, fine], run: { ...RUN, log: [{ id: 1, at: RUN.startedAt, stage: "feeds", level: "", text: "Greenhouse read" }, { id: 2, at: RUN.startedAt, stage: "sites", level: "bad", text: "Job sites: golem is not connected" }] } };
    open("#admin/run");
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Started by", "Took", "Feeds", "Sites", "Scored", "Places", "Result"]);
    const result = (n: number) => within(within(table).getAllByRole("row")[n]!).getAllByRole("cell").map((c) => c.textContent);
    expect(result(1).slice(1)).toEqual(["you", "14 s", "10/11", "0/4", "20", "2", "✗ search the job sites failed · why"]);
    expect(result(2).slice(-1)).toEqual(["! 1 problem · why"]);
    expect(result(3).slice(-1)).toEqual(["✓ fine"]);
    const log = () => within(screen.getByRole("log", { name: "What is happening" }));
    expect(log().getByText("Job sites: golem is not connected")).toBeTruthy();
    expect(log().queryByText("Greenhouse read")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^everything/ }));
    expect(log().getByText("Greenhouse read")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^problems only/ }));
    expect(log().queryByText("Greenhouse read")).toBeNull();
  });

  test("a running run keeps the live view: stop buttons and the steps with their own retry", async () => {
    const running: RunInfo = { ...RUN, status: "running", finishedAt: null, log: [{ id: 1, at: RUN.startedAt, stage: "feeds", level: "", text: "Greenhouse read" }] };
    state = { ...STATE, running: true, run: running };
    open("#admin/run");
    expect(await screen.findByRole("button", { name: "Stop after this step" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop now" })).toBeTruthy();
    // a run that goes shows every line
    expect(within(screen.getByRole("log", { name: "What is happening" })).getByText("Greenhouse read")).toBeTruthy();
    expect(screen.getAllByRole("listitem", { name: /^Step \d:/ })).toHaveLength(6);
  });
});
