import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { FAILED, FEEDING, FINISHED, HISTORY, IDLE_WITH_JOBS, JOB_RUNNING, JOB_RUNNING_NOW, LIVE, LOG, NOTHING, SITES_MIXED, NOW_SCORING, REFUSED, RUNNING, STOPPED } from "./run-fixtures.ts";
import type { JobView, RunInfo, RunState } from "./run-api.ts";

let state: RunState = NOTHING;
let calls: string[] = [];
let bodies: Record<string, unknown> = {};
let refuse: Record<string, { status: number; error: string }> = {};
let push: ((run: RunInfo) => void) | null = null;
let pushJobs: ((jobs: JobView[], now: typeof NOW_SCORING | null) => void) | null = null;

beforeEach(() => {
  calls = [];
  bodies = {};
  refuse = {};
  push = null;
  pushJobs = null;
  state = NOTHING;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      calls.push(key);
      if (init?.body) bodies[key] = JSON.parse(String(init.body));
      const no = refuse[key];
      if (no) return Response.json({ error: no.error }, { status: no.status });
      if (key === "GET /api/run") return Response.json(state);
      if (key === "GET /api/run/events") {
        const enc = new TextEncoder();
        let ctl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
        push = (run) => ctl.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "night", night: run })}\n\n`));
        pushJobs = (jobs, now) => ctl.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "jobs", jobs, now })}\n\n`));
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (key === "GET /api/run/now") return Response.json({ now: state.now ?? null });
      if (/^GET \/api\/run\/job\/\d+$/.test(key)) return Response.json({ job: state.jobs?.[0], lines: [{ id: 50, at: new Date().toISOString(), stage: "score", level: "", text: "1 of 10 · Data Engineer, Larch Works → 80 strong" }] });
      if (key === "GET /api/run/7") return Response.json({ run: state.history.find((h) => h.id === 7) ?? HISTORY[0] });
      if (key === "GET /api/run/99") return Response.json({ error: "no such run" }, { status: 404 });
      if (key === "PUT /api/run/settings") return Response.json({ settings: { ...state.settings, ...(bodies[key] as object) } });
      if (key === "POST /api/run/stop") return Response.json({ ok: true, note: "the run stops after this step" });
      if (key.startsWith("POST /api/run")) return Response.json({ run: state.run }, { status: 202 });
      if (url.pathname.startsWith("/api/sources")) return Response.json({ error: "not in this test" }, { status: 500 });
      return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const open = (hash: string, s: RunState) => {
  state = s;
  window.location.hash = hash;
  return render(<App />);
};
const audit = async (container: HTMLElement) => {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
};
const row = (n: number) => screen.getByRole("listitem", { name: new RegExp(`^Step ${n}:`) });
/** The span of a row that reads exactly this (its numbers are links inside it). */
const span = (r: number, text: string) => within(row(r)).getByText((_, el) => el?.tagName === "SPAN" && el.textContent === text);
const numLink = (r: number, text: string) => span(r, text).querySelector("a")?.getAttribute("href");
const nothingBroken = () => {
  const text = document.body.textContent ?? "";
  expect(text).not.toContain("null");
  expect(text).not.toContain("undefined");
  expect(text).not.toContain("NaN");
  expect(text).not.toContain("$0.00");
};

describe("Sources, the Run tab", () => {
  test("Runs and log is the page the old bare #sources opens; it has no tabs, and the side list lights it", async () => {
    open("#sources", NOTHING);
    expect((await screen.findByRole("heading", { level: 1, name: "Runs and log" })).textContent).toBe("Runs and log");
    expect(screen.queryByRole("navigation", { name: /sections/ })).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Admin" })).getByRole("link", { name: "Runs and log" }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByRole("heading", { name: /Next run/ })).toBeTruthy();
  });

  test("nothing has run: the next run, Run now, and what each step will do", async () => {
    const { container } = open("#sources", NOTHING);
    expect((await screen.findByRole("heading", { name: /Next run (tonight|today|\d)/ })).textContent).toMatch(/at \d\d:\d\d, in \d+ h \d\d min|in \d+ min/);
    expect(screen.getByText(/Nothing has run yet/)).toBeTruthy();
    expect(screen.getAllByText(/^has not run yet/).length).toBeGreaterThanOrEqual(6);
    expect(within(row(5)).getByText(/will read up to 5 companies/)).toBeTruthy();
    expect(within(row(4)).getByText(/will score at most 20 postings/)).toBeTruthy();
    expect(within(row(1)).getByText("plain downloads of the job feeds, no model")).toBeTruthy();
    expect(screen.queryByText("Earlier runs")).toBeNull();
    nothingBroken();
    await audit(container);
  });

  test("running at step 4: the step, the time, calls and cost so far, the stop buttons, the postings in work", async () => {
    const { container } = open("#sources", RUNNING);
    const head = await screen.findByRole("heading", { name: /Running now/ });
    expect(head.textContent).toBe("Running now · step 4 of 6 · golem scores the postings");
    expect(document.querySelector(".rn-head .sm")?.textContent).toMatch(/by you · .* so far · 14 model calls, \$0\.02 so far/);
    expect(screen.getByRole("button", { name: "Stop after this step" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop now" })).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("3");
    expect(span(4, "13 of 20 scored")).toBeTruthy();
    expect(within(row(4)).getByText(/in work now: Senior AI Engineer at Apify Example/)).toBeTruthy();
    expect(within(row(5)).getByText(/will read up to 5 companies/)).toBeTruthy();
    nothingBroken();
    await audit(container);
  });

  test("counts change without a reload when the stream sends the run", async () => {
    open("#sources", RUNNING);
    await screen.findByRole("heading", { name: /Running now/ });
    await waitFor(() => expect(push).toBeTruthy());
    const before = calls.filter((c) => c === "GET /api/run").length;
    const next = structuredClone(RUNNING.run!);
    next.stages[3] = { ...next.stages[3]!, counts: { ...next.stages[3]!.counts, scored: 14, strong: 4 }, detail: { inWork: [{ id: 9, title: "Cloud Engineer", company: "Lindgren Example" }] } };
    act(() => push!(next));
    await waitFor(() => expect(span(4, "14 of 20 scored")).toBeTruthy());
    expect(within(row(4)).getByText(/in work now: Cloud Engineer at Lindgren Example/)).toBeTruthy();
    expect(calls.filter((c) => c === "GET /api/run").length).toBe(before);
    const done = { ...next, status: "done" as const, finishedAt: next.startedAt };
    state = { ...FINISHED };
    act(() => push!(done));
    await waitFor(() => expect(screen.getByRole("heading", { name: /Next run/ })).toBeTruthy());
  });

  test("the feeds row lists every feed with its status; a failed one says why, its raw text only behind technical details", async () => {
    open("#sources", FEEDING);
    await screen.findByRole("heading", { name: /Running now/ });
    expect(row(1).textContent).toContain("2 of 5 read");
    fireEvent.click(within(row(1)).getByText(/Each feed \(5\), 1 did not answer/));
    const items = row(1).querySelectorAll(".rn-list li");
    expect(items).toHaveLength(5);
    expect(items[0]?.textContent).toContain("read");
    expect(within(items[1] as HTMLElement).getByText("did not answer")).toBeTruthy();
    expect(within(items[1] as HTMLElement).getByText("it did not answer (timeout)")).toBeTruthy();
    expect(within(items[3] as HTMLElement).getByText("reading")).toBeTruthy();
    expect(within(items[4] as HTMLElement).getByText("waits")).toBeTruthy();
    expect(within(items[0] as HTMLElement).getByRole("link", { name: /Greenhouse boards/ }).getAttribute("href")).toBe("#sources/feeds/greenhouse");
    const raw = items[1]!.querySelector("pre") as HTMLElement;
    expect(raw.hidden).toBe(true);
    fireEvent.click(within(items[1] as HTMLElement).getByRole("button", { name: "technical details" }));
    expect(raw.hidden).toBe(false);
    expect(raw.textContent).toContain("ETIMEDOUT");
  });

  test("every number links to the list behind it", async () => {
    open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(numLink(1, "4 of 5 read")).toBe("#sources/feeds");
    expect(numLink(1, "21,993 postings seen")).toBe("#sources/postings");
    expect(numLink(2, "37 found")).toBe("#sources/sites");
    expect(numLink(3, "→ 61 in your scope")).toBe("#sources/postings");
    expect(numLink(4, "19 of 20 scored")).toBe("#today");
    expect(numLink(5, "2 of up to 5 companies read")).toBe("#sources/companies");
    expect(numLink(5, "3 offices found")).toBe("#sources/places");
    expect(numLink(6, "2 of 2 prep packs ready")).toBe("#prep");
  });

  test("a job site search says which finds were not found by an earlier search of the run", async () => {
    open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    fireEvent.click(within(row(2)).getByText(/Each site and its searches/));
    expect(within(row(2)).getByText("found 9, 4 not found by an earlier search of this run")).toBeTruthy();
    expect(within(row(2)).getByText('"typescript" remote')).toBeTruthy();
    expect(within(row(2)).getAllByText(/kept as new/).length).toBe(1);
    expect(row(2).textContent).not.toMatch(/new to you/);
  });

  test("a site not connected and a site at its cap: the step is done, the cap is a plain note, the other site a problem, each site shows its state", async () => {
    open("#sources", SITES_MIXED);
    await screen.findByRole("heading", { name: /Next run/ });
    const r = row(2);
    expect(r.querySelector(".state")?.textContent).toMatch(/^done/);
    const note = within(r).getByRole("note");
    expect(note.textContent).toBe("Hitprace.cz: today's 6 searches are used; the next ones run tomorrow. The limit is in the settings below.");
    expect(note.closest(".rn-fix")).toBeNull();
    const fix = within(r).getAllByRole("group", { name: "A problem" });
    expect(fix).toHaveLength(1);
    expect(fix[0]!.textContent).toContain("StartupJobs.cz: golem is not connected to this site's server right now.");
    expect(fix[0]!.textContent).toContain("What to do: Golem reconnects by itself; search again in a minute. If it stays, open golem → Settings → MCP servers and check 'startupjobs'.");
    fireEvent.click(within(r).getByText(/Each site and its searches/));
    expect(within(r).getByText("not connected · 0 of 6 searches used today · last result: failed, golem is not connected to this site's server")).toBeTruthy();
    expect(within(r).getByText("connected · 6 of 6 searches used today · last result: answered")).toBeTruthy();
  });

  test("the places step names what it does now: code first, golem only for strong matches", async () => {
    open("#sources", NOTHING);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(row(5).textContent).toContain("Place the jobs");
    expect(row(5).textContent).toContain("addresses from the posting text and OpenStreetMap, by code; golem reads a company page only for strong matches");
    expect(row(5).textContent).not.toContain("researcher reads company pages");
  });

  test("cost, calls and the model that golem did not report are not shown as 0 or null", async () => {
    open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(within(row(4)).getByText(/calls and cost not reported/)).toBeTruthy();
    expect(within(row(4)).getByText("run-7f3a91")).toBeTruthy();
    nothingBroken();
  });

  test("reported cost, calls and model show on the step", async () => {
    open("#sources", REFUSED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(within(row(4)).getByText(/14 model calls · \$0\.02 · example-model-1/)).toBeTruthy();
  });

  test("a failed step says what happened and what to do; the raw error is behind technical details", async () => {
    const { container } = open("#sources", FAILED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(row(4).querySelector(".state")?.textContent).toMatch(/^failed/);
    expect(within(row(4)).getByText("Scoring failed: golem did not answer.")).toBeTruthy();
    expect(within(row(4)).getByText("What to do: Start golem, then run this step again.")).toBeTruthy();
    const raw = row(4).querySelector("pre") as HTMLElement;
    expect(raw.hidden).toBe(true);
    expect(within(row(4)).getByRole("button", { name: "technical details" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(row(4)).getByRole("button", { name: "technical details" }));
    expect(raw.hidden).toBe(false);
    expect(raw.textContent).toContain("ECONNREFUSED");
    expect(screen.getByRole("heading", { name: /Next run/ }).parentElement?.textContent).toContain("failed");
    await audit(container);
  });

  test("the offices problem is the shared researcher-refused help, with the rules to copy", async () => {
    open("#sources", REFUSED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(within(row(5)).getByRole("button", { name: "copy the rules" })).toBeTruthy();
    expect(within(row(5)).getByText(/Add two rules to golem's config/)).toBeTruthy();
    expect(screen.getByText(/The run at .* did not happen, the server was off/)).toBeTruthy();
  });

  test("a run that was stopped says so and its rest is skipped", async () => {
    open("#sources", STOPPED);
    await screen.findByRole("heading", { name: /Next run/ });
    expect(screen.getByText(/stopped before the end/, { selector: ".rn-head .sm" })).toBeTruthy();
    expect(row(4).querySelector(".state")?.textContent).toMatch(/^stopped/);
    expect(within(row(5)).getByText("the run was stopped")).toBeTruthy();
  });

  test("a company's status shows in the list under the offices row", async () => {
    open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    fireEvent.click(within(row(5)).getByText(/Each company \(3\), 1 not read/));
    const li = row(5).querySelectorAll(".rn-list li");
    expect(li[0]?.textContent).toContain("Northwind Analytics and Logistics Holding");
    expect(li[0]?.textContent).toContain("2 offices");
    expect(li[1]?.textContent).toContain("it could not be read");
  });

  test("Run now starts a run and asks again", async () => {
    open("#sources", NOTHING);
    fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() => expect(calls).toContain("POST /api/run"));
    // the page asks at the start and after the start; the header pill asks once too
    await waitFor(() => expect(calls.filter((c) => c === "GET /api/run").length).toBe(3));
  });

  test("nothing is disabled: a step started while a run goes shows the server's sentence in place", async () => {
    refuse["POST /api/run/stage/feeds"] = { status: 409, error: "a run is going now; wait until it ends, or stop it" };
    open("#sources", RUNNING);
    await screen.findByRole("heading", { name: /Running now/ });
    const button = within(row(1)).getByRole("button", { name: "read feeds again" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(await within(row(1)).findByText("a run is going now; wait until it ends, or stop it")).toBeTruthy();
    expect(document.querySelectorAll("button:disabled")).toHaveLength(0);
  });

  test("the score step runs picking and scoring; the pick step takes you to the limit", async () => {
    open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    fireEvent.click(within(row(4)).getByRole("button", { name: "pick and score again" }));
    await waitFor(() => expect(calls).toContain("POST /api/run/stage/score"));
    fireEvent.click(within(row(3)).getByRole("button", { name: "change the limit" }));
    expect(document.activeElement).toBe(screen.getByLabelText(/Postings scored in a run/));
  });

  test("stop after this step and stop now say what they did", async () => {
    open("#sources", RUNNING);
    fireEvent.click(await screen.findByRole("button", { name: "Stop after this step" }));
    await waitFor(() => expect(bodies["POST /api/run/stop"]).toEqual({ mode: "after" }));
    expect(await screen.findByText("the run stops after this step")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop now" }));
    await waitFor(() => expect(bodies["POST /api/run/stop"]).toEqual({ mode: "now" }));
  });

  test("the shares of the limit by place are edited here, and a note about a scaled set is shown", async () => {
    open("#sources", FINISHED);
    fireEvent.change(await screen.findByLabelText(/Remote \(%\)/), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies["PUT /api/run/settings"]).toMatchObject({ shares: { home: 50, remote: 40, elsewhere: 25 } }));
  });

  test("the Picking row says how many postings are in each place and how many were picked from each", async () => {
    open("#sources", FINISHED);
    await screen.findByLabelText("Runs at");
    expect(span(3, "4 near home, 6 in Czechia, 9 remote, 15 elsewhere")).toBeTruthy();
    expect(span(3, "picked 4 near home, 6 in Czechia, 5 remote, 5 elsewhere")).toBeTruthy();
  });

  test("the hour and the limits are saved here, and a refused value says why", async () => {
    open("#sources", FINISHED);
    fireEvent.change(await screen.findByLabelText("Runs at"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText(/Postings scored in a run/), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies["PUT /api/run/settings"]).toEqual({ hour: 5, budget: 30, searches: 2, offices: 5, places: 40 }));
    expect(await screen.findByText(/Saved/)).toBeTruthy();
    refuse["PUT /api/run/settings"] = { status: 400, error: "the companies read for offices is a whole number from 0 to 10" };
    fireEvent.change(screen.getByLabelText(/Companies read for offices/), { target: { value: "99" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("the companies read for offices is a whole number from 0 to 10")).toBeTruthy();
  });

  test("the runs table has the mock's columns; a row opens the run as it ended, with golem's run ids and a way back", async () => {
    const { container } = open("#sources", FINISHED);
    await screen.findByRole("heading", { name: /Next run/ });
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Started by", "Took", "Feeds", "Sites", "Scored", "Places", "Result"]);
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    expect(within(table).getByText("refused")).toBeTruthy();
    expect(within(table).getByText(/✗ scoring failed/)).toBeTruthy();
    const link = within(table).getAllByRole("link", { name: /^(today|yesterday|\d)/ })[1]!;
    expect(link.getAttribute("href")).toBe("#admin/run/7");
    window.location.hash = "#sources/run/7";
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    expect(await screen.findByRole("heading", { name: /^Run of / })).toBeTruthy();
    expect(within(row(4)).getByText("Scoring failed: golem did not answer.")).toBeTruthy();
    expect(span(1, "4 of 5 read")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the run" }).getAttribute("href")).toBe("#admin/run");
    expect(within(row(4)).queryByRole("button", { name: /again/ })).toBeNull();
    await audit(container);
  });

  test("an earlier run that is not there says so and leads back", async () => {
    open("#sources/run/99", FINISHED);
    expect(await screen.findByText(/This run did not open/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the run" })).toBeTruthy();
  });

  test("when the run does not load it says so and offers to try again", async () => {
    refuse["GET /api/run"] = { status: 500, error: "the server broke" };
    open("#sources", NOTHING);
    expect(await screen.findByText(/The run did not load/)).toBeTruthy();
    delete refuse["GET /api/run"];
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: /Next run/ })).toBeTruthy();
  });
});

describe("what is happening", () => {
  test("a run shows the now line, a bar, and the log with its bad lines marked", async () => {
    const { container } = open("#sources", LIVE);
    const now = await screen.findByRole("region", { name: "Now" });
    expect(within(now).getByText("Step 4 of 6 · golem scores the postings")).toBeTruthy();
    expect(within(now).getByText("2 of 20")).toBeTruthy();
    expect(within(now).getByRole("status").textContent).toBe(NOW_SCORING.line);
    expect(within(now).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
    const log = screen.getByRole("log", { name: "What is happening" });
    expect(within(log).getAllByText(/./).length).toBeGreaterThan(5);
    expect(within(log).getByText("Lever: it did not answer (timeout)").className).toBe("bad");
    nothingBroken();
    await audit(container);
  });

  test("the stream moves the now line and adds log lines without asking again", async () => {
    open("#sources", LIVE);
    await screen.findByRole("region", { name: "Now" });
    await waitFor(() => expect(push).toBeTruthy());
    const before = calls.filter((c) => c === "GET /api/run").length;
    const next = structuredClone(LIVE.run!);
    next.now = { ...NOW_SCORING, done: 3, line: "3 of 20 · Analytics Engineer, Fennel Foods → 58 maybe" };
    next.log = [...LOG, { id: 9, at: LOG[0]!.at, stage: "score", level: "", text: "3 of 20 · Analytics Engineer, Fennel Foods → 58 maybe" }];
    act(() => push!(next));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Now" })).getByText("3 of 20")).toBeTruthy());
    expect(within(screen.getByRole("log", { name: "What is happening" })).getByText("3 of 20 · Analytics Engineer, Fennel Foods → 58 maybe")).toBeTruthy();
    expect(calls.filter((c) => c === "GET /api/run").length).toBe(before);
  });

  test("a step without a total has a line and no bar", async () => {
    open("#sources", { ...LIVE, now: { ...NOW_SCORING, done: null, total: null, line: "reading the feeds" } });
    const now = await screen.findByRole("region", { name: "Now" });
    expect(within(now).getByText("reading the feeds")).toBeTruthy();
    expect(within(now).queryByRole("progressbar")).toBeNull();
  });

  test("idle: the last run's log stays, and the smaller jobs are listed with when, what and result", async () => {
    const { container } = open("#sources", IDLE_WITH_JOBS);
    expect(await screen.findByRole("heading", { name: /^What happened/ })).toBeTruthy();
    // an ended run opens on its problems only; "everything" shows every line
    const log = () => within(screen.getByRole("log", { name: "What is happening" }));
    expect(log().getByText("Lever: it did not answer (timeout)")).toBeTruthy();
    expect(log().queryByText("Greenhouse boards: 9120 open, 61 new")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^everything/ }));
    expect(log().getByText("Greenhouse boards: 9120 open, 61 new")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Now" })).toBeNull();
    const table = screen.getByRole("table", { name: /Smaller jobs/ });
    expect(within(table).getByText("Score the best 10")).toBeTruthy();
    expect(within(table).getByText("27 found · 8 new")).toBeTruthy();
    expect(within(table).getByText("7 scored · 2 strong, 5 maybe · 3 could not be scored").className).toBe("bad");
    nothingBroken();
    await audit(container);
  });

  test("a smaller job's lines open from its row", async () => {
    open("#sources", IDLE_WITH_JOBS);
    const table = await screen.findByRole("table", { name: /Smaller jobs/ });
    fireEvent.click(within(table).getAllByRole("button", { name: "lines" })[0]!);
    expect(await within(table).findByText("1 of 10 · Data Engineer, Larch Works → 80 strong")).toBeTruthy();
    expect(calls.some((c) => c.startsWith("GET /api/run/job/"))).toBe(true);
  });

  test("a job from Today shows the same live line while it runs, and the page follows it to its end", async () => {
    open("#sources", JOB_RUNNING);
    const now = await screen.findByRole("region", { name: "Now" });
    expect(within(now).getByText("Score the best 10")).toBeTruthy();
    expect(within(now).getByText("4 of 10")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Next run/ })).toBeTruthy();
    expect(await screen.findByRole("log", { name: "What is happening" })).toBeTruthy();
    await waitFor(() => expect(pushJobs).toBeTruthy());
    act(() => pushJobs!([{ ...JOB_RUNNING.jobs![0]!, done: 5, line: "5 of 10 · x" }, ...JOB_RUNNING.jobs!.slice(1)], { ...JOB_RUNNING_NOW, done: 5, line: "5 of 10 · x" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Now" })).getByText("5 of 10")).toBeTruthy());
  });

  test("an opened earlier run shows its kept log", async () => {
    state = { ...FINISHED, history: [{ ...HISTORY[0]!, log: LOG }, ...HISTORY.slice(1)] };
    window.location.hash = "#sources/run/7";
    render(<App />);
    expect(await screen.findByRole("heading", { name: /^Run of / })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^everything/ }));
    expect(within(screen.getByRole("log", { name: "What is happening" })).getByText("Greenhouse boards: 9120 open, 61 new")).toBeTruthy();
  });

  test("the header pill says what runs, on any page, and a click opens Admin, Runs and log; idle it says when the data was updated", async () => {
    state = LIVE;
    window.location.hash = "#profile";
    const { unmount } = render(<App />);
    const pill = await screen.findByText("running · scoring · 2/20");
    expect(pill.closest("a")?.getAttribute("href")).toBe("#admin/run");
    expect(screen.queryByText(/^updated/)).toBeNull();
    unmount();
    state = NOTHING;
    render(<App />);
    expect(await screen.findByText(/^updated/)).toBeTruthy();
    expect(screen.queryByText(/^running/)).toBeNull();
  });
});

