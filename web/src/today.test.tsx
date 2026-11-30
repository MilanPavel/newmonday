import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { dateLine, nightFacts, nightWhen, stepShort } from "./words.ts";
import { match, night, serve, today, type Fake } from "./test-server.ts";

let fake: Fake;
beforeEach(() => {
  fake = serve();
  window.localStorage.clear();
  window.location.hash = "#today";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const isList = (c: string) => /^GET \/api\/matches(\?.*)?$/.test(c);
const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const violations = async (el: Element) => (await axe.run(el, AXE)).violations.map((v) => `${v.id}: ${v.help}`);
const band = async () => (await screen.findByRole("heading", { level: 1, name: "Two roles stand out." })).closest(".t-band") as HTMLElement;

describe("the words of the page", () => {
  test("the date, the brief and the night", () => {
    expect(dateLine(new Date(2026, 10, 30))).toBe("Monday 30 November");
    expect(stepShort({ key: "mcp", title: "Search", status: "done", note: "full", short: "short" })).toBe("short");
    expect(stepShort({ key: "mcp", title: "Search", status: "done", note: "full" })).toBe("full");
    const now = new Date(2026, 11, 1, 9, 0);
    expect(nightWhen(new Date(2026, 11, 1, 2, 0).toISOString(), now)).toBe("last night 02:00");
    expect(nightWhen(new Date(2026, 10, 30, 23, 30).toISOString(), now)).toBe("last night 23:30");
    expect(nightWhen(new Date(2026, 10, 27, 2, 0).toISOString(), now)).toBe("27 Nov 02:00");
    expect(nightFacts(night({ cost: 0.09 }))).toEqual(["4 feeds read", "37 new", "12 of 12 scored", "cost 0.09"]);
    expect(nightFacts(night({ cost: 0.09, officesLine: "2 offices found" }))).toEqual(["4 feeds read", "37 new", "12 of 12 scored", "2 offices found", "cost 0.09"]);
    expect(nightFacts(night({ unscoredLine: "2 postings could not be scored" }))).toContain("2 postings could not be scored");
    expect(nightFacts(night({ officesLine: "offices not read: the researcher may not use the web" }))).toContain("offices not read: the researcher may not use the web");
  });
});

/** jsdom has no layout: say a paragraph's text is taller than its box, as three lines of a long brief are. */
function clampedIf(tall: boolean) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("t-brief") && tall ? 120 : 40;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
}

describe("the brief is at most three lines", () => {
  afterEach(() => vi.restoreAllMocks());

  test("a long brief shows more, which opens the rest in place and less closes it", async () => {
    clampedIf(true);
    render(<App />);
    const b = await band();
    const para = b.querySelector(".t-brief") as HTMLElement;
    expect(para.classList.contains("open")).toBe(false);
    const more = within(b).getByRole("button", { name: "more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.getAttribute("aria-controls")).toBe(para.id);
    fireEvent.click(more);
    expect(para.classList.contains("open")).toBe(true);
    const less = within(b).getByRole("button", { name: "less" });
    expect(less.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(less);
    expect(para.classList.contains("open")).toBe(false);
  });

  test("a brief that fits shows no control", async () => {
    clampedIf(false);
    render(<App />);
    const b = await band();
    expect(within(b).queryByRole("button", { name: "more" })).toBeNull();
    expect(within(b).queryByRole("button", { name: "less" })).toBeNull();
  });
});

describe("the headline: golem's brief", () => {
  test("the headline is golem's short one, the brief is text under it, under today's date", async () => {
    render(<App />);
    const b = await band();
    expect(within(b).getByText(/^[A-Z][a-z]+ \d{1,2} [A-Z][a-z]+$/)).toBeTruthy();
    expect(b.querySelector(".t-brief")!.textContent).toContain("The platform one at Acme 1 uses SQL every day. Acme 2 is a lighter fit.");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  test("a long brief stays body text: the headline is the server's short one, never the paragraph", async () => {
    const long = "Harbor Labs is the best fit for its SQL work and a team in your city, and Northwind is close behind but asks for Kafka. ".repeat(6).trim();
    fake.today = today({ brief: { headline: "Three roles stand out.", text: long, at: new Date().toISOString(), night: 3 } });
    render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "Three roles stand out." });
    expect(h.textContent).toBe("Three roles stand out.");
    expect(h.closest(".t-band")!.querySelector(".t-brief")!.textContent).toBe(long);
  });

  test("a company the brief names opens that match in the drawer", async () => {
    render(<App />);
    const b = await band();
    fake.details[1] = { ...fake.details[1]!, title: "Platform Engineer", company: "Acme 1" };
    fireEvent.click(within(b).getByRole("button", { name: "Acme 1" }));
    expect(await screen.findByRole("dialog", { name: /Platform Engineer, Acme 1/ })).toBeTruthy();
    expect(fake.calls).toContain("GET /api/matches/1");
  });

  test("shows what golem wrote as text, never as HTML", async () => {
    fake.today = today({ brief: { headline: "Look at <b>this</b>.", text: '<img src="x" onerror="alert(1)"> one.', at: new Date().toISOString(), night: 3 }, top: [match(1, { title: "<i>Engineer</i>" })] });
    const { container } = render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "Look at <b>this</b>." });
    expect(h).toBeTruthy();
    expect(container.querySelector(".t-brief")!.textContent).toBe('<img src="x" onerror="alert(1)"> one.');
    expect(container.querySelector(".main img, .t-lead b, .t-lead i")).toBeNull();
  });

  test("a brief from an earlier day says which", async () => {
    fake.today = today({ brief: { headline: "Nothing stood out last night.", text: "Old news.", at: "2026-11-02T01:00:00.000Z", night: 3 } });
    render(<App />);
    expect(await screen.findByText(/brief of \d{1,2} Nov/)).toBeTruthy();
  });

  test("with no brief it says so, and why", async () => {
    const last = night({ brief: "", top: [], scored: 0, picked: 0 });
    fake.today = today({ night: last, brief: null, top: [], log: [last] });
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "No brief this morning." })).toBeTruthy();
    expect(screen.getByText(/The last night scored nothing/)).toBeTruthy();
  });

  test("on the first day it says what happens tonight; without a profile, that nothing is scored", async () => {
    fake.today = today({ night: null, brief: null, top: [], log: [], needs: { drafts: [], due: [] }, confirmed: false, budget: 0 });
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Nothing has run yet." })).toBeTruthy();
    expect(screen.getByText(/Tonight at 02:00 newMonday reads the feeds/)).toBeTruthy();
    expect(screen.getByText(/nothing \(the budget is 0\)/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start with your CV" }).getAttribute("href")).toBe("#start");
    expect(screen.getByText(/no night has run yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "history" })).toBeNull();
    expect(screen.getByRole("button", { name: "run now" })).toBeTruthy();
  });

  test("says so when the server does not answer, and keeps a heading", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    expect(await screen.findByText(/The server did not answer/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today");
  });
});

describe("the night line", () => {
  test("says how last night went, and offers history and run now", async () => {
    render(<App />);
    const b = await band();
    const line = b.querySelector(".t-night") as HTMLElement;
    expect(line.textContent).toMatch(/last night \d\d:\d\d · 4 feeds read · 37 new · 12 of 12 scored/);
    expect(line.className).not.toContain("bad");
    expect(within(line).getByRole("button", { name: "history" })).toBeTruthy();
    expect(within(line).getByRole("button", { name: "run now" })).toBeTruthy();
  });

  test("history lists the nights before, and a failed one is red and says why", async () => {
    render(<App />);
    const b = await band();
    const button = within(b).getByRole("button", { name: "history" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const panel = b.querySelector(".t-hist") as HTMLElement;
    expect(panel.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    const items = within(panel).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]!.className).toBe("bad");
    expect(items[0]!.textContent).toContain("scoring failed: the model did not answer");
    expect(items[0]!.textContent).toContain("started by you");
    fireEvent.click(button);
    expect(panel.hidden).toBe(true);
  });

  test("the line itself is red when last night failed", async () => {
    const failed = night({ id: 7, status: "failed", brief: "", top: [], scored: 0, steps: [{ key: "ingest", title: "Read the feeds", status: "failed", note: "no feed answered" }, { key: "pick", title: "Pick what to score", status: "waiting", note: "" }, { key: "scout", title: "golem scores and writes the brief", status: "waiting", note: "" }] });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const line = document.querySelector(".t-night") as HTMLElement;
    expect(line.className).toContain("bad");
    expect(line.textContent).toContain("reading the feeds failed");
    expect(within(line).getByText("Failed:")).toBeTruthy();
    // the reason is a step under the line
    const steps = screen.getByRole("list", { name: "What failed" });
    expect(steps.textContent).toContain("Read the feeds: no feed answered");
    expect(within(steps).queryByRole("button", { name: "more" })).toBeNull();
  });

  test("a failed job-site step says a few words per site, with golem's raw text behind more", async () => {
    const raw = `unknown tool "search_offers"; available tools: ${Array.from({ length: 20 }, (_, i) => `tool_${i}`).join(", ")}. Available tools: ${Array.from({ length: 20 }, (_, i) => `tool_${i}`).join(", ")}`;
    const failed = night({
      id: 8,
      status: "failed",
      brief: "",
      top: [],
      scored: 0,
      steps: [{ key: "mcp", title: "Search the job sites", status: "failed", note: `Site A: failed, ${raw}; Site B: failed, timed out`, short: "Site A: golem does not have this site's tools (check the MCP servers in golem); Site B: no answer in time" }],
    });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const steps = screen.getByRole("list", { name: "What failed" });
    expect(steps.textContent).toContain("Site A: golem does not have this site's tools");
    const more = within(steps).getByRole("button", { name: "more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    const full = steps.querySelector(".t-full") as HTMLElement;
    expect(full.hidden).toBe(true);
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.textContent).toBe("less");
    expect(full.hidden).toBe(false);
    expect(full.textContent).toContain("tool_19");
    expect(more.getAttribute("aria-controls")).toBe(full.id);
  });

  test("a night that skipped scoring says why in the line", async () => {
    const skipped = night({ brief: "", top: [], scored: 0, picked: 0, steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "ok" }, { key: "pick", title: "Pick what to score", status: "skipped", note: "scoring skipped: golem is not reachable (golem is not running here)" }, { key: "scout", title: "golem scores and writes the brief", status: "skipped", note: "scoring skipped: golem is not reachable (golem is not running here)" }] });
    fake.today = today({ night: skipped, log: [skipped], brief: null, top: [], golem: { available: false, reason: "golem is not running here" } });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    expect((document.querySelector(".t-night") as HTMLElement).textContent).toContain("scoring skipped: golem is not reachable");
    expect(screen.getByText(/golem is not reachable: golem is not running here\. A night still reads the feeds/)).toBeTruthy();
    // run now still works without golem: the night reads the feeds
    fireEvent.click(screen.getByRole("button", { name: "run now" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/night/run"));
  });

  test("shows the cost only when it is known", async () => {
    const paid = night({ cost: 0.09 });
    fake.today = today({ night: paid, log: [paid] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    expect((document.querySelector(".t-night") as HTMLElement).textContent).toContain("12 of 12 scored · cost 0.09");
  });

  test("run now shows the steps as they happen, then reads the page and the list again", async () => {
    render(<App />);
    const b = await band();
    fireEvent.click(within(b).getByRole("button", { name: "run now" }));
    await waitFor(() => expect(fake.calls).toContain("GET /api/night/events"));
    expect(fake.calls).toContain("POST /api/night/run");
    const running = night({ id: 4, status: "running", brief: "", top: [], steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 9 postings new" }, { key: "pick", title: "Pick what to score", status: "running", note: "" }, { key: "scout", title: "golem scores and writes the brief", status: "waiting", note: "" }] });
    act(() => fake.push(running));
    // one line: the step the night is at, and "details" for the list
    expect(await within(b).findByText("the night is running · step 2 of 3: Pick what to score")).toBeTruthy();
    const steps = within(b).getByRole("list", { name: "The night's steps", hidden: true });
    expect((steps.parentElement as HTMLElement).hidden).toBe(true);
    const details = within(b).getByRole("button", { name: "details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect((steps.parentElement as HTMLElement).hidden).toBe(false);
    expect(within(steps).getByText(/4 of 4 feeds answered, 9 postings new/)).toBeTruthy();
    const listCalls = fake.calls.filter(isList).length;

    fake.today = today({ log: [night({ id: 4, trigger: "manual" }), night()], night: night({ id: 4, trigger: "manual" }) });
    act(() => {
      fake.push(night({ id: 4, trigger: "manual" }));
      fake.end();
    });
    await waitFor(() => expect(within(b).queryByText(/the night is running/)).toBeNull());
    expect(fake.calls.filter((c) => c === "GET /api/today")).toHaveLength(2);
    await waitFor(() => expect(fake.calls.filter(isList).length).toBeGreaterThan(listCalls));
  });

  test("run now says why when a night or a batch is running already, in place", async () => {
    fake.runStatus = 409;
    fake.runError = "postings are being scored; the night shift waits until that ends";
    render(<App />);
    const b = await band();
    fireEvent.click(within(b).getByRole("button", { name: "run now" }));
    expect((await within(b).findByRole("alert")).textContent).toBe("postings are being scored; the night shift waits until that ends");
    expect(fake.calls).not.toContain("GET /api/night/events");
  });

  test("run now while a night runs says so instead of starting another", async () => {
    const running = night({ id: 5, status: "running", brief: "", top: [] });
    fake.today = today({ night: running, log: [running] });
    render(<App />);
    await waitFor(() => expect(fake.calls).toContain("GET /api/night/events"));
    act(() => fake.push(running));
    fireEvent.click(await screen.findByRole("button", { name: "run now" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/A night is running already/);
    expect(fake.calls.filter((c) => c === "POST /api/night/run")).toHaveLength(0);
    act(() => fake.end());
  });
});

describe("needs you", () => {
  test("drafts that wait and cards that are due, each leading to its place", async () => {
    render(<App />);
    const needs = await screen.findByRole("complementary", { name: /Needs you/ });
    expect(within(needs).getByRole("heading", { level: 2 }).textContent).toBe("Needs you · 2");
    const draft = within(needs).getByRole("link", { name: /Platform Engineer, Fjord Labs/ });
    expect(draft.getAttribute("href")).toBe("#studio/7");
    expect(draft.textContent).toContain("golem's draft waits for your review");
    const due = within(needs).getByRole("link", { name: /Data Analyst, Larch/ });
    expect(due.getAttribute("href")).toBe("#pipeline");
    expect(due.textContent).toMatch(/Ask for news · was due 1 Jan/);
  });

  test("a card due today says so; nothing to do says that", async () => {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    fake.today = today({ needs: { drafts: [], due: [{ id: 9, posting: 8, title: "Data Analyst", company: "Larch", stage: "applied", nextStep: "", nextDate: day }] } });
    const a = render(<App />);
    expect((await screen.findByRole("link", { name: /Data Analyst, Larch/ })).textContent).toContain("next step · due today");
    a.unmount();
    fake.today = today({ needs: { drafts: [], due: [] } });
    render(<App />);
    expect(await screen.findByText(/Nothing needs you right now/)).toBeTruthy();
  });
});

describe("the page", () => {
  test("is one page: the old Matches and Today links lead here, and no old pieces are left", async () => {
    window.location.hash = "#today/matches";
    render(<App />);
    await band();
    expect(screen.queryByText("The top of the night")).toBeNull();
    expect(screen.queryByText("The last nights")).toBeNull();
    expect(screen.queryByRole("link", { name: "All matches" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Screens" }).querySelector("[aria-current=page]")!.textContent).toContain("Today");
  });

  test("passes an axe check with a brief, and on the first day", async () => {
    const a = render(<App />);
    await band();
    await screen.findByRole("list", { name: "Matches, best score first" });
    expect(await violations(a.container)).toEqual([]);
    a.unmount();
    fake.today = today({ night: null, brief: null, top: [], log: [], needs: { drafts: [], due: [] } });
    const b = render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Nothing has run yet." });
    expect(await violations(b.container)).toEqual([]);
  });
});

describe("the header", () => {
  test("next sweep counts down to the server's next night", async () => {
    render(<App />);
    const sweep = screen.getByText(/next sweep/, { selector: ".sweep" });
    await waitFor(() => expect(within(sweep).getAllByText(/^[23]:\d\d$/)).toHaveLength(1));
  });
});
