import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { dateLine, nightFacts, nightWhen, problems, stepShort } from "./words.ts";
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
const band = async () => (await screen.findByRole("heading", { level: 1, name: "Two roles stand out." })).closest(".t-card") as HTMLElement;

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
    expect(nightFacts(night({ prep: { day: "2026-12-01", cap: 3, packs: [{ id: 1, title: "A", status: "ready" }, { id: 2, title: "B", status: "ready" }], note: "" } }))).toContain("2 prep packs refreshed");
    expect(nightFacts(night({ prep: { day: null, cap: 0, packs: [], note: "the packs were not refreshed: no golem" } }))).toContain("prep packs not refreshed");
    expect(nightFacts(night({ unscoredLine: "2 postings could not be scored" }))).toContain("2 postings could not be scored");
    expect(nightFacts(night({ officesLine: "offices not read: the researcher may not use the web" }))).toContain("offices not read: the researcher may not use the web");
  });
});

describe("the brief card", () => {
  test("is the first thing in the list column, before the rows, and the old top block is gone", async () => {
    render(<App />);
    const b = await band();
    const rows = b.closest(".t-rows") as HTMLElement;
    expect(rows).toBeTruthy();
    expect(rows.firstElementChild).toBe(b.parentElement);
    expect(document.querySelector(".t-band")).toBeNull();
    expect(b.querySelector(".t-brief")!.className).toBe("t-brief");
  });

  test("shows the whole brief: no clamp, no more or less", async () => {
    const long = "Harbor Labs is the best fit for its SQL work and a team in your city. ".repeat(10).trim();
    fake.today = today({ brief: { headline: "Three roles stand out.", text: long, at: new Date().toISOString(), night: 3 } });
    render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "Three roles stand out." });
    const b = h.closest(".t-card") as HTMLElement;
    expect(b.querySelector(".t-brief")!.textContent).toBe(long);
    expect(within(b).queryByRole("button", { name: "more" })).toBeNull();
    expect(within(b).queryByRole("button", { name: "less" })).toBeNull();
  });

  test("needs you sits under the card in the same column", async () => {
    render(<App />);
    const b = await band();
    const needs = await screen.findByRole("complementary", { name: /Needs you/ });
    expect(needs.closest(".t-rows")).toBe(b.closest(".t-rows"));
    expect(b.compareDocumentPosition(needs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(h.closest(".t-card")!.querySelector(".t-brief")!.textContent).toBe(long);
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
    expect(container.querySelector(".main img, .t-card b, .t-card i")).toBeNull();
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
    expect(items[0]!.textContent).toContain("scoring failed");
    expect(items[0]!.textContent).not.toContain("the model did not answer");
    expect(items[0]!.textContent).toContain("started by you");
    fireEvent.click(button);
    expect(panel.hidden).toBe(true);
  });

  test("the line itself is red when last night failed, and the reason is a plain problem under it", async () => {
    const failed = night({ id: 7, status: "failed", brief: "", top: [], scored: 0, steps: [{ key: "ingest", title: "Read the feeds", status: "failed", note: "no feed answered" }, { key: "pick", title: "Pick what to score", status: "waiting", note: "" }, { key: "scout", title: "golem scores and writes the brief", status: "waiting", note: "" }] });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const line = document.querySelector(".t-night") as HTMLElement;
    expect(line.className).toContain("bad");
    expect(line.textContent).toContain("reading the feeds failed");
    expect(line.textContent).not.toContain("no feed answered");
    expect(within(line).getByText("Failed:")).toBeTruthy();
    const list = screen.getByRole("list", { name: "What went wrong" });
    expect(within(list).getByText("Reading the feeds failed: no feed answered.")).toBeTruthy();
    // the step's text is one short line that the page can say as it is: nothing hidden to open
    expect(within(list).queryByRole("button", { name: "technical details" })).toBeNull();
  });

  test("two problems: each is a sentence and what to do; the raw text is closed, shown once and whole when opened", async () => {
    const raw = `ValidationError for ScoreBatch: ${Array.from({ length: 30 }, (_, i) => `field_${i} Input should be a valid string`).join("; ")}`;
    const failed = night({
      id: 8,
      status: "failed",
      brief: "",
      top: [],
      scored: 0,
      officesLine: "offices not read: the researcher may not use the web",
      steps: [
        { key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered" },
        { key: "scout", title: "golem scores and writes the brief", status: "failed", note: raw, short: "the model's answers could not be used" },
        { key: "places", title: "Place the postings", status: "skipped", note: "offices not read: golem's researcher may not use the web: allow web_search and web_fetch in golem (golem/README.md); 0 companies read" },
      ],
    });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const list = screen.getByRole("list", { name: "What went wrong" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain("Scoring failed, so nothing new was scored.");
    expect(items[0]!.textContent).toContain("Run the night again.");
    expect(items[1]!.textContent).toContain("golem refused the researcher's web tools, so no offices were read.");
    expect(items[1]!.textContent).toContain("Add two rules to golem's config: Settings, Config file, in the golem app.");
    expect(within(items[1]!).getByRole("button", { name: "copy the rules" })).toBeTruthy();
    expect(items[1]!.textContent).toContain("This allows web search and web fetch for every chat and agent in golem.");
    // the raw text is nowhere on the page while the details are closed
    const details = within(items[0]!).getByRole("button", { name: "technical details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    const full = items[0]!.querySelector(".t-raw") as HTMLElement;
    expect(full.hidden).toBe(true);
    expect(details.getAttribute("aria-controls")).toBe(full.id);
    expect(document.querySelector(".t-night")!.textContent).not.toContain("field_");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(full.hidden).toBe(false);
    // whole, not cut, and once on the page
    expect(full.textContent).toBe(raw);
    expect(document.body.textContent!.split("field_29").length - 1).toBe(1);
    fireEvent.click(details);
    expect(full.hidden).toBe(true);
    // the night can be run again whatever went wrong
    fireEvent.click(screen.getByRole("button", { name: "run now" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/night/run"));
  });

  test("a failed job-site step: a sentence with a few words per site, golem's text behind technical details", async () => {
    const raw = `unknown tool "search_offers"; available tools: ${Array.from({ length: 20 }, (_, i) => `tool_${i}`).join(", ")}.`;
    const failed = night({
      id: 9,
      status: "failed",
      brief: "",
      top: [],
      scored: 0,
      steps: [{ key: "mcp", title: "Search the job sites", status: "failed", note: `Site A: failed, ${raw}; Site B: failed, timed out`, short: "Site A: golem does not have this site's tools (check the MCP servers in golem); Site B: no answer in time" }],
    });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const list = screen.getByRole("list", { name: "What went wrong" });
    expect(list.textContent).toContain("Searching the job sites failed: Site A: golem does not have this site's tools");
    expect((list.querySelector(".t-raw") as HTMLElement).hidden).toBe(true);
    fireEvent.click(within(list).getByRole("button", { name: "technical details" }));
    expect(list.querySelector(".t-raw")!.textContent).toContain("tool_19");
  });

  test("a night that skipped scoring because golem is not reachable says so in the card, once", async () => {
    const note = "scoring skipped: golem is not reachable (golem is not running here)";
    const skipped = night({ brief: "", top: [], scored: 0, picked: 0, steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "ok" }, { key: "pick", title: "Pick what to score", status: "skipped", note }, { key: "scout", title: "golem scores and writes the brief", status: "skipped", note }] });
    fake.today = today({ night: skipped, log: [skipped], brief: null, top: [], golem: { available: false, reason: "golem is not running here" } });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText(/golem is not reachable: golem is not running here\. A night still reads the feeds/)).toBeTruthy();
    // the note says it; the problem list does not say it a second time
    expect(screen.queryByRole("list", { name: "What went wrong" })).toBeNull();
    // run now still works without golem: the night reads the feeds
    fireEvent.click(screen.getByRole("button", { name: "run now" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/night/run"));
  });

  test("a night that did not fail but skipped a step shows the problem too", async () => {
    const capped = night({ steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "ok" }, { key: "mcp", title: "Search the job sites", status: "skipped", note: "today's cap of 3 searches on this site is reached; nights and \"Search more sources\" share it, and it starts again tomorrow", short: "today's cap of 3 searches on this site is reached" }, { key: "scout", title: "golem scores and writes the brief", status: "done", note: "12 of 12 scored" }] });
    fake.today = today({ night: capped, log: [capped] });
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const list = screen.getByRole("list", { name: "What went wrong" });
    expect(list.textContent).toContain("cap of searches on a site is reached");
    expect(list.textContent).toContain("starts again tomorrow");
    expect((document.querySelector(".t-night") as HTMLElement).className).not.toContain("bad");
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

describe("the map view", () => {
  test("a one-line headline strip over the map opens the brief in a small panel and closes it again", async () => {
    window.localStorage.setItem("newmonday-layout", "map");
    render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "Two roles stand out." });
    expect(h.closest(".t-bstrip")).toBeTruthy();
    // the list column, and so the card, is not on the page; the strip is the only h1
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.querySelector(".t-card")).toBeNull();
    const strip = h.closest(".t-bstrip") as HTMLElement;
    expect(strip.textContent).toContain("2 need you");
    const open = within(strip).getByRole("button", { name: "read the brief" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(open);
    const panel = document.querySelector(".t-bpanel") as HTMLElement;
    expect(panel).toBeTruthy();
    expect(open.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.textContent).toContain("The platform one at Acme 1 uses SQL every day.");
    expect(within(panel).getByRole("complementary", { name: /Needs you/ })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    fireEvent.click(within(strip).getByRole("button", { name: "close" }));
    expect(document.querySelector(".t-bpanel")).toBeNull();
  });

  test("Escape closes the panel; a failed night shows in the strip and its problems in the panel", async () => {
    window.localStorage.setItem("newmonday-layout", "map");
    const failed = night({ id: 7, status: "failed", brief: "", top: [], scored: 0, steps: [{ key: "scout", title: "golem scores and writes the brief", status: "failed", note: "the model did not answer" }] });
    fake.today = today({ night: failed, log: [failed], brief: null, top: [], needs: { drafts: [], due: [] } });
    render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "No brief this morning." });
    const strip = h.closest(".t-bstrip") as HTMLElement;
    expect(strip.textContent).toContain("✗ night failed");
    expect(strip.textContent).not.toContain("need you");
    fireEvent.click(within(strip).getByRole("button", { name: "read the brief" }));
    const panel = document.querySelector(".t-bpanel") as HTMLElement;
    expect(within(panel).getByText("Scoring failed, so nothing new was scored.")).toBeTruthy();
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(document.querySelector(".t-bpanel")).toBeNull();
  });

  test("Escape on the strip's own button closes the panel too", async () => {
    window.localStorage.setItem("newmonday-layout", "map");
    render(<App />);
    const open = await screen.findByRole("button", { name: "read the brief" });
    fireEvent.click(open);
    expect(document.querySelector(".t-bpanel")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "close" }), { key: "Escape" });
    expect(document.querySelector(".t-bpanel")).toBeNull();
  });
});

describe("the problems of a night", () => {
  const step = (key: "ingest" | "mcp" | "pick" | "scout" | "places", status: "failed" | "skipped" | "done", note: string, short?: string) => ({ key, title: key, status, note, ...(short ? { short } : {}) });

  test("known cases get plain words and what to do", () => {
    const n = night({ status: "failed", steps: [step("scout", "failed", "boom in full", "boom"), step("places", "skipped", "offices not read: golem's researcher may not use the web: allow web_search and web_fetch in golem (golem/README.md)"), step("mcp", "skipped", "today's cap of 3 searches on this site is reached; it starts again tomorrow")] });
    const p = problems(n);
    expect(p.map((x) => x.todo)).toEqual(["Run the night again.", "Add two rules to golem's config: Settings, Config file, in the golem app.", "It starts again tomorrow. You can raise today's limit in Profile → Night shift."]);
    expect(p[0]!.raw).toBe("boom in full");
  });

  test("golem not reachable is one problem for two skipped steps; steps with nothing to do are none", () => {
    const why = "scoring skipped: golem is not reachable (no socket)";
    const p = problems(night({ steps: [step("pick", "skipped", why), step("scout", "skipped", why), step("places", "skipped", "not reached"), step("ingest", "done", "ok")] }));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ what: "Nothing was scored: golem was not reachable.", golem: true, raw: why });
    expect(problems(night({ steps: [step("scout", "skipped", "nothing to score")] }))).toEqual([]);
  });

  test("an unknown case says the reason itself, short, and keeps the long text behind the details", () => {
    const long = "the disk is full. ".repeat(40).trim();
    const p = problems(night({ status: "failed", steps: [step("ingest", "failed", long, "the disk is full.")] }));
    expect(p[0]!.what).toBe("Reading the feeds failed: the disk is full.");
    expect(p[0]!.raw).toBe(long);
    expect(problems(night({ status: "failed", error: "it broke", steps: [] }))[0]!.what).toBe("The night failed: It broke.");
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
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("complementary", { name: /Needs you/ })).toBeNull();
    expect(screen.queryByText(/Needs you/)).toBeNull();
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

describe("the match hash", () => {
  test("#today/match/ID opens the drawer; Escape closes it and the hash goes back to #today", async () => {
    window.location.hash = "#today/match/1";
    render(<App />);
    const dialog = await screen.findByRole("dialog", { name: /Senior Data Engineer, Acme/ });
    expect(dialog).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(window.location.hash).toBe("#today"));
  });

  test("the close button also returns the hash", async () => {
    window.location.hash = "#today/match/1";
    render(<App />);
    await screen.findByRole("dialog", { name: /Senior Data Engineer, Acme/ });
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    await waitFor(() => expect(window.location.hash).toBe("#today"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a hash change while Today is open opens the match", async () => {
    render(<App />);
    await band();
    act(() => {
      window.location.hash = "#today/match/2";
    });
    expect(await screen.findByRole("dialog", { name: /Analytics Engineer, Fjord Labs/ })).toBeTruthy();
  });

  test("an id that is not there says so in one line and opens no dialog", async () => {
    window.location.hash = "#today/match/999";
    render(<App />);
    expect(await screen.findByText(/Match 999 is not in the current view/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(await band()).toBeTruthy();
  });
});
