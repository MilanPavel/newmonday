import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { dateLine, nightFacts, nightWhen, splitBrief } from "./words.ts";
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
    expect(splitBrief("Three roles stand out.\n\nThe first is best.\nThe second is near.")).toEqual({ headline: "Three roles stand out.", rest: "The first is best.\nThe second is near." });
    expect(splitBrief("One line only")).toEqual({ headline: "One line only", rest: "" });
    const now = new Date(2026, 11, 1, 9, 0);
    expect(nightWhen(new Date(2026, 11, 1, 2, 0).toISOString(), now)).toBe("last night 02:00");
    expect(nightWhen(new Date(2026, 10, 30, 23, 30).toISOString(), now)).toBe("last night 23:30");
    expect(nightWhen(new Date(2026, 10, 27, 2, 0).toISOString(), now)).toBe("27 Nov 02:00");
    expect(nightFacts(night({ cost: 0.09 }))).toEqual(["4 feeds read", "37 new", "12 of 12 scored", "cost 0.09"]);
  });
});

describe("the headline: golem's brief", () => {
  test("the first paragraph is the headline, the rest is the short text, under today's date", async () => {
    render(<App />);
    const b = await band();
    expect(within(b).getByText(/^[A-Z][a-z]+ \d{1,2} [A-Z][a-z]+$/)).toBeTruthy();
    expect(b.querySelector(".t-brief")!.textContent).toContain("The platform one at Acme 1 uses SQL every day. Acme 2 is a lighter fit.");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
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
    fake.today = today({ brief: { text: 'Look at <b>this</b>.\n\n<img src="x" onerror="alert(1)"> one.', at: new Date().toISOString(), night: 3 }, top: [match(1, { title: "<i>Engineer</i>" })] });
    const { container } = render(<App />);
    const h = await screen.findByRole("heading", { level: 1, name: "Look at <b>this</b>." });
    expect(h).toBeTruthy();
    expect(container.querySelector(".t-brief")!.textContent).toBe('<img src="x" onerror="alert(1)"> one.');
    expect(container.querySelector(".main img, .t-lead b, .t-lead i")).toBeNull();
  });

  test("a brief from an earlier day says which", async () => {
    fake.today = today({ brief: { text: "Old news.", at: "2026-11-02T01:00:00.000Z", night: 3 } });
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
    expect(line.textContent).toContain("reading the feeds failed: no feed answered");
    expect(within(line).getByText("Failed:")).toBeTruthy();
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
    expect(await within(b).findByText("the night is running")).toBeTruthy();
    const steps = within(b).getByRole("list", { name: "The night's steps" });
    expect(within(steps).getByText(/4 of 4 feeds answered, 9 postings new/)).toBeTruthy();
    const listCalls = fake.calls.filter(isList).length;

    fake.today = today({ log: [night({ id: 4, trigger: "manual" }), night()], night: night({ id: 4, trigger: "manual" }) });
    act(() => {
      fake.push(night({ id: 4, trigger: "manual" }));
      fake.end();
    });
    await waitFor(() => expect(within(b).queryByText("the night is running")).toBeNull());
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
