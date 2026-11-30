import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { ageWords } from "./words.ts";
import { detail, mcpState, row, search, serve, site, type Fake } from "./test-server.ts";

let fake: Fake;
const width = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });

beforeEach(() => {
  fake = serve();
  window.localStorage.clear();
  window.location.hash = "#today";
  width(1024);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const violations = async (el: Element) => (await axe.run(el, AXE)).violations.map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`);
const isList = (c: string) => /^GET \/api\/matches(\?.*)?$/.test(c);
const shown = async () => {
  render(<App />);
  return screen.findByRole("list", { name: /Matches|Dismissed/ });
};
const rowOf = (list: HTMLElement, title: RegExp) => within(list).getByRole("button", { name: title });
const titles = (list: HTMLElement) => within(list).getAllByRole("button").map((r) => r.querySelector(".tt")?.textContent);
const split = () => document.querySelector(".t-split") as HTMLElement;
const group = (name: string) => within(screen.getByRole("group", { name }));
/** The view switch's button for a layout. */
const view = (layout: "list" | "split" | "map") => document.querySelector(`[data-layout=${layout}]`) as HTMLButtonElement;
const searchBox = () => screen.getByText(/^Searching the job sites…$/).closest(".t-job") as HTMLElement;

describe("ageWords", () => {
  test("days, weeks, months", () => {
    expect([null, 0, 3, 14, 90].map(ageWords)).toEqual(["no date", "today", "3 d", "2 w", "3 mo"]);
  });
});

describe("the list", () => {
  test("one list, best score first: score, title, company, place, how it is placed, age, where it came from", async () => {
    const list = await shown();
    // The skip is out of "strong + maybe", the default.
    expect(titles(list)).toEqual(["Senior Data Engineer", "Analytics Engineer"]);
    const first = rowOf(list, /Senior Data Engineer/);
    expect(first.textContent).toContain("91");
    expect(first.textContent).toContain("Acme · Gent · near you");
    expect(first.textContent).toContain("3 d");
    expect(first.textContent).toContain("Greenhouse");
    const second = rowOf(list, /Analytics Engineer/);
    expect(second.textContent).toContain("Fjord Labs · Remote, Europe");
    expect(second.textContent).toContain("3 w");
    expect(second.textContent).toContain("StartupJobs.cz");
  });

  test("an ad first seen today says so, and one another source also had says where", async () => {
    const list = await shown();
    const first = rowOf(list, /Senior Data Engineer/);
    expect(within(first).getByText("new today")).toBeTruthy();
    expect(first.textContent).toContain("also on Lever");
    expect(within(rowOf(list, /Analytics Engineer/)).queryByText("new today")).toBeNull();
  });

  test("an unopened strong match has a blue dot; a maybe or an opened one does not", async () => {
    fake.matches[1]!.seen = false; // a maybe that was never opened
    const list = await shown();
    expect(within(rowOf(list, /Senior Data Engineer/)).getByRole("img", { name: "not opened yet" })).toBeTruthy();
    expect(within(rowOf(list, /Analytics Engineer/)).queryByRole("img")).toBeNull();
    expect(list.querySelectorAll(".new")).toHaveLength(1);
  });

  test("golem's first reason is on every row that has one", async () => {
    const list = await shown();
    expect(within(rowOf(list, /Senior Data Engineer/)).getByText(/Uses the whole stack you list/)).toBeTruthy();
    expect(within(rowOf(list, /Analytics Engineer/)).getByText(/dbt and Looker/)).toBeTruthy();
  });

  test("an old score says so on its row", async () => {
    fake.matches[2]!.verdict = "strong";
    fake.matches[2]!.score = 75;
    const list = await shown();
    expect(within(rowOf(list, /Software Engineer/)).getByText("old score")).toBeTruthy();
  });

  test("while it reads it says so; when the server fails it says so and offers to try again", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.startsWith("/api/today") ? Response.json((await import("./test-server.ts")).today()) : new Response("no", { status: 500 }))));
    render(<App />);
    expect((await screen.findByText(/The matches could not be read/)).textContent).toContain("500");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the filters", () => {
  test("a scope asks the server for that scope; the second scope is named after the country", async () => {
    await shown();
    expect(group("Scope").getAllByRole("button").map((b) => b.textContent)).toEqual(["near me", "Belgium", "Europe", "anywhere"]);
    expect(group("Scope").getByRole("button", { name: "Europe" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(group("Scope").getByRole("button", { name: "Belgium" }));
    await waitFor(() => expect(fake.calls).toContain("GET /api/matches?scope=country"));
    expect(group("Scope").getByRole("button", { name: "Belgium" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("a verdict filters the list with its count on the button, without asking again", async () => {
    const list = await shown();
    const asked = fake.calls.filter(isList).length;
    const verdict = group("Verdict");
    expect(verdict.getAllByRole("button").map((b) => b.textContent)).toEqual(["strong + maybe2", "strong1", "all3", "dismissed1"]);
    fireEvent.click(verdict.getByRole("button", { name: /^strong1/ }));
    expect(titles(list)).toEqual(["Senior Data Engineer"]);
    fireEvent.click(verdict.getByRole("button", { name: /^all/ }));
    expect(titles(list)).toEqual(["Senior Data Engineer", "Analytics Engineer", "Software Engineer"]);
    expect(fake.calls.filter(isList)).toHaveLength(asked);
  });

  test("the order can be changed to newest first", async () => {
    const list = await shown();
    fireEvent.click(group("Order").getByRole("button", { name: "newest" }));
    await waitFor(() => expect(fake.calls).toContain("GET /api/matches?sort=new"));
    await waitFor(() => expect(titles(screen.getByRole("list", { name: "Matches, newest first" }))).toEqual(["Analytics Engineer", "Senior Data Engineer"]));
    expect(list).toBeTruthy();
  });

  test("dismissed shows what was sent away, and it can be brought back", async () => {
    await shown();
    fireEvent.click(group("Verdict").getByRole("button", { name: /dismissed/ }));
    const list = await screen.findByRole("list", { name: "Dismissed matches" });
    expect(fake.calls).toContain("GET /api/matches?show=dismissed");
    fireEvent.click(rowOf(list, /Dismissed Engineer/));
    expect(await screen.findByRole("button", { name: "Bring it back" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Prepare application" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bring it back" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/4/restore"));
    expect(await screen.findByText("Back in the list.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("nothing dismissed, and no match with that verdict, each say so", async () => {
    fake.dismissed = [];
    await shown();
    fireEvent.click(group("Verdict").getByRole("button", { name: /dismissed/ }));
    expect(await screen.findByText(/Nothing dismissed/)).toBeTruthy();
    fake.matches = [fake.matches[2]!];
    fireEvent.click(group("Scope").getByRole("button", { name: "anywhere" }));
    fireEvent.click(group("Verdict").getByRole("button", { name: /strong \+ maybe/ }));
    expect(await screen.findByText(/No match with that verdict in this scope/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "show all 1" }));
    expect(await screen.findByRole("list", { name: "Matches, best score first" })).toBeTruthy();
  });

  test("with no scored match at all it says what will fill the list", async () => {
    fake.matches = [];
    await shown().catch(() => undefined);
    expect(await screen.findByText(/No scored matches in this scope yet/)).toBeTruthy();
  });
});

describe("the view switch: list · list + map · map", () => {
  test("list on a narrow screen, list + map on a wide one", async () => {
    width(1024);
    const a = render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    expect(split().className).toContain("l-list");
    expect(view("list").getAttribute("aria-pressed")).toBe("true");
    a.unmount();
    width(1440);
    render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    expect(split().className).toContain("l-split");
    expect(view("split").getAttribute("aria-pressed")).toBe("true");
  });

  test("the choice is remembered on this machine", async () => {
    const a = render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    fireEvent.click(view("map"));
    expect(split().className).toContain("l-map");
    expect(window.localStorage.getItem("newmonday-layout")).toBe("map");
    a.unmount();
    width(1440);
    render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    expect(split().className).toContain("l-map");
  });

  test("the map pane says the map arrives with the next update, and map-only offers the way back", async () => {
    await shown();
    expect(screen.getByRole("heading", { level: 2, name: "The map arrives with the next update" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to the list" })).toBeNull();
    fireEvent.click(view("map"));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    expect(split().className).toContain("l-list");
  });

  test("every mode has the same list, and a blocked storage does not break the switch", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const list = await shown();
    fireEvent.click(view("split"));
    expect(split().className).toContain("l-split");
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    set.mockRestore();
  });
});

describe("the drawer", () => {
  test("opens a match with everything it holds, and the actions", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    await within(drawer).findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    expect(drawer.textContent).toContain("Acme · Gent · posted 3 d ago");
    expect(within(drawer).getByRole("group", { name: "Score 91 of 100, strong" })).toBeTruthy();
    expect(within(drawer).getByText("Uses SQL and Python every day")).toBeTruthy();
    expect(within(drawer).getByText(/Asks for Kafka/)).toBeTruthy();
    expect(within(drawer).getByRole("heading", { name: "Why it fits" })).toBeTruthy();
    expect(within(drawer).getByRole("heading", { name: "What is missing" })).toBeTruthy();
    expect(drawer.querySelector("pre")!.textContent).toBe("Build the nightly pipeline.\n\n- SQL\n- Python");
    expect(within(drawer).getByRole("link", { name: "Prepare application" }).getAttribute("href")).toBe("#studio/1");
    expect(within(drawer).getByRole("button", { name: "To pipeline" })).toBeTruthy();
    expect(within(drawer).getByRole("button", { name: "Not for me" })).toBeTruthy();
    const original = within(drawer).getByRole("link", { name: /Open the original/ });
    expect(original.getAttribute("href")).toBe("https://jobs.example.test/1");
    expect(original.getAttribute("rel")).toBe("noopener noreferrer");
    expect(original.getAttribute("target")).toBe("_blank");
    expect(within(drawer).getByText(/from/).textContent).toContain("Greenhouse, also on Lever");
  });

  test("takes focus when it opens; opening it marks the match seen and the blue dot goes", async () => {
    const list = await shown();
    expect(within(rowOf(list, /Senior Data Engineer/)).getByRole("img", { name: "not opened yet" })).toBeTruthy();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    expect(document.activeElement).toBe(drawer);
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/1/seen"));
    await waitFor(() => expect(within(rowOf(list, /Senior Data Engineer/)).queryByRole("img")).toBeNull());
  });

  test("Escape closes it and focus returns to the row", async () => {
    const list = await shown();
    const r = rowOf(list, /Analytics Engineer/);
    r.focus();
    fireEvent.click(r);
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(r.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(r);
    expect(r.getAttribute("aria-current")).toBeNull();
  });

  test("the close button closes it too, and focus returns to the row", async () => {
    const list = await shown();
    const r = rowOf(list, /Senior Data Engineer/);
    fireEvent.click(r);
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(r);
  });

  test("the list keeps its place: the same list, the same scroll position, open and closed", async () => {
    const list = await shown();
    const rows = list.closest(".t-rows") as HTMLElement;
    rows.scrollTop = 120;
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(screen.getByRole("list", { name: /Matches/ })).toBe(list);
    expect(rows.scrollTop).toBe(120);
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    expect(screen.getByRole("list", { name: /Matches/ })).toBe(list);
    expect(rows.scrollTop).toBe(120);
  });

  test("opening another match while one is open shows the other", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  test("the posting's text is data from the web: markup in it is shown as it is", async () => {
    fake.details[1] = { ...fake.details[1]!, text: '<img src=x onerror="alert(1)"> <b>bold</b>' };
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText(/bold/);
    expect(drawer.querySelector("pre")!.textContent).toBe('<img src=x onerror="alert(1)"> <b>bold</b>');
    expect(drawer.querySelector("img, pre b")).toBeNull();
  });

  test("a posting scored on its title only, with an old score, says both, and can be scored again", async () => {
    const list = await shown();
    fireEvent.click(group("Verdict").getByRole("button", { name: /^all/ }));
    fireEvent.click(rowOf(list, /Software Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText(/golem gave no reasons/);
    expect(within(drawer).getByText(/your profile changed since golem read this/)).toBeTruthy();
    expect(within(drawer).getByText(/golem scored the title, company and place only/)).toBeTruthy();
    expect(within(drawer).getByText(/newMonday has no text for this posting/)).toBeTruthy();
    expect(within(drawer).queryByRole("link", { name: /Open the original/ })).toBeNull();
    fireEvent.click(within(drawer).getByRole("button", { name: "score again" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/score"));
    expect(fake.body("POST /api/matches/score")).toEqual({ posting: 3 });
  });

  test("score again says why when golem is not there, in the drawer", async () => {
    fake.scoreStatus = 503;
    const list = await shown();
    fireEvent.click(group("Verdict").getByRole("button", { name: /^all/ }));
    fireEvent.click(rowOf(list, /Software Engineer/));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "score again" }));
    expect((await within(drawer).findByRole("alert")).textContent).toMatch(/golem is not available: golem did not answer/);
  });

  test("an ad the feed closed says so", async () => {
    fake.details[1] = { ...fake.details[1]!, adClosed: true };
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText("ad closed");
    expect(within(drawer).getByText(/the feed no longer lists it/)).toBeTruthy();
  });

  test("a match that cannot be read says so, in the drawer", async () => {
    delete fake.details[1];
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    expect((await within(drawer).findByRole("alert")).textContent).toContain("not the answer expected");
    expect(within(drawer).getByRole("button", { name: "Close the match" })).toBeTruthy();
  });

  test("To pipeline moves the match, says so, closes the drawer and takes it off the list", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "To pipeline" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/1/pipeline"));
    expect(await screen.findByText("On the pipeline at “saved”.")).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole("list", { name: /Matches/ })).queryByRole("button", { name: /Senior Data Engineer/ })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Not for me sends it to the dismissed filter", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "Not for me" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/2/dismiss"));
    expect(await screen.findByText(/Hidden\. The “dismissed” filter brings it back/)).toBeTruthy();
    fireEvent.click(group("Verdict").getByRole("button", { name: /dismissed/ }));
    const dismissed = await screen.findByRole("list", { name: "Dismissed matches" });
    expect(titles(dismissed)).toContain("Analytics Engineer");
  });

  test("an action that fails says why in the drawer and keeps it open", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (String(input).endsWith("/pipeline") ? Response.json({ error: "no such match" }, { status: 404 }) : real(input, init))));
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "To pipeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe("no such match");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("passes an axe check with the list, and with the drawer open", async () => {
    const a = render(<App />);
    const list = await screen.findByRole("list", { name: /Matches/ });
    expect(await violations(a.container)).toEqual([]);
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    expect(await violations(a.container)).toEqual([]);
    fireEvent.click(view("split"));
    expect(await violations(a.container)).toEqual([]);
  });
});

describe("the line under the list: score and search", () => {
  test("says how many wait and offers the best of them; never more than ten at a time", async () => {
    await shown();
    expect(screen.getByText(/more wait for a score/).textContent).toBe("5 more wait for a score");
    expect(screen.getByRole("button", { name: "Score the best 5" })).toBeTruthy();
    fake.waiting = 25;
    fireEvent.click(group("Scope").getByRole("button", { name: "anywhere" }));
    expect(await screen.findByRole("button", { name: "Score the best 10" })).toBeTruthy();
  });

  test("Score the best N starts a batch, shows its progress live and reads the list again at the end", async () => {
    fake.batchEvents = [
      { kind: "batch", batch: { id: "b1", state: "running", startedAt: "x", total: 2, done: 1, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Fjord Labs", status: "done", score: 82, verdict: "strong", hadText: true }, { posting: 11, title: "Platform Engineer 11", company: "Fjord Labs", status: "scoring" }] } },
      { kind: "batch", batch: { id: "b1", state: "done", startedAt: "x", total: 2, done: 1, failed: 1, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Fjord Labs", status: "done", score: 82, verdict: "strong", hadText: true }, { posting: 11, title: "Platform Engineer 11", company: "Fjord Labs", status: "failed", error: "the model did not answer" }] } },
    ];
    await shown();
    const asked = fake.calls.filter(isList).length;
    fireEvent.click(screen.getByRole("button", { name: "Score the best 5" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/score"));
    expect(fake.body("POST /api/matches/score")).toEqual({ limit: 5 });
    const done = await screen.findByText("Done: 1 scored, 1 failed");
    const box = done.closest(".t-job") as HTMLElement;
    expect(within(box).getByText(/Platform Engineer 10/).closest("li")!.textContent).toContain("82 strong");
    expect(within(box).getByText(/the model did not answer/).closest("li")!.className).toBe("bad");
    await waitFor(() => expect(fake.calls.filter(isList).length).toBeGreaterThan(asked));
    fireEvent.click(within(box).getByRole("button", { name: "dismiss" }));
    expect(screen.queryByText("Done: 1 scored, 1 failed")).toBeNull();
  });

  test("Stop is there while the batch runs, and asks the server to cancel what is left", async () => {
    fake.batchEvents = [{ kind: "batch", batch: { id: "b1", state: "running", startedAt: "x", total: 2, done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Fjord Labs", status: "scoring" }] } }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Score the best 5" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/score/stop"));
  });

  test("a batch that is already running when the page opens is followed, and a second click says so", async () => {
    fake.batch = { id: "b9", state: "running", startedAt: "x", total: 3, done: 1, failed: 0, canceled: 0, error: null, items: [{ posting: 10, title: "Platform Engineer 10", company: "Fjord Labs", status: "scoring" }] };
    fake.batchEvents = [{ kind: "batch", batch: fake.batch }];
    await shown();
    expect(await screen.findByText("Scoring 1 of 3")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Scoring…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Postings are being scored already/);
    expect(fake.calls.filter((c) => c === "POST /api/matches/score")).toHaveLength(0);
  });

  test("without golem it says so in place, and the button still tries and says why it could not", async () => {
    fake.golem = { available: false, reason: "golem is not running here" };
    fake.scoreStatus = 503;
    await shown();
    expect(screen.getByText(/golem is not available: golem is not running here\. Scoring and the job-site search wait for it/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Score the best 5" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/golem is not available: golem did not answer/);
  });

  test("without a confirmed profile it says so with a way to the profile, and the button stays", async () => {
    fake.confirmed = false;
    await shown();
    const note = await screen.findByText(/Nothing is scored until you confirm a profile/);
    expect(within(note.closest("p")!).getByRole("link", { name: "Open the profile" }).getAttribute("href")).toBe("#profile");
    expect((screen.getByRole("button", { name: "Score the best 5" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("with nothing waiting it says so; the search stays", async () => {
    fake.waiting = 0;
    await shown();
    expect(screen.getByText("Nothing waits for a score in this scope.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Score the best/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Search more sources" })).toBeTruthy();
  });

  test("Search more sources: running, then finished with the new finds, and the list is read again", async () => {
    const run = search("running", [site("startupjobs", { status: "running" }), site("hitprace", { status: "waiting" })]);
    fake.searchEvents = [run, search("done", [site("startupjobs"), site("hitprace", { added: 0, duplicates: 0 })])];
    await shown();
    const asked = fake.calls.filter(isList).length;
    const button = screen.getByRole("button", { name: "Search more sources" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(fake.calls).toContain("POST /api/mcp/search"));
    const head = await screen.findByText("Search finished: 3 new finds");
    const box = head.closest(".t-job") as HTMLElement;
    expect(within(box).getByText(/StartupJobs\.cz/).closest("li")!.textContent).toContain("3 new finds, 1 already known");
    expect(within(box).getByText(/Hitprace\.cz/).closest("li")!.textContent).toContain("nothing new");
    await waitFor(() => expect(fake.calls.filter(isList).length).toBeGreaterThan(asked));
    expect(screen.getByRole("button", { name: "Search more sources" })).toBeTruthy();
  });

  test("a search under way shows each site, and a second click says so instead of starting another", async () => {
    fake.mcp = { mcp: mcpState(), search: search("running", [site("startupjobs", { status: "running" }), site("hitprace", { status: "waiting" })]) };
    fake.searchEvents = [fake.mcp.search!];
    await shown();
    await screen.findByText("Searching the job sites…");
    expect(within(searchBox()).getByText(/StartupJobs\.cz/).closest("li")!.textContent).toContain("searching…");
    expect(within(searchBox()).getByText(/Hitprace\.cz/).closest("li")!.textContent).toContain("waiting");
    const button = screen.getByRole("button", { name: "Searching…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/A search of the job sites is running/);
    expect(fake.calls).not.toContain("POST /api/mcp/search");
  });

  test("one site that failed is red and says why; the other still counts", async () => {
    fake.searchEvents = [search("done", [site("startupjobs"), site("hitprace", { status: "failed", added: 0, reason: "Hitprace.cz did not answer within 180 seconds" })])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    const head = await screen.findByText("Search finished, Hitprace.cz failed · 3 new finds");
    const box = head.closest(".t-job") as HTMLElement;
    const failed = within(box).getByText("Hitprace.cz").closest("li")!;
    expect(failed.className).toBe("bad");
    expect(failed.textContent).toContain("failed: Hitprace.cz did not answer within 180 seconds");
    expect(within(box).getByText("StartupJobs.cz").closest("li")!.className).toBe("ok");
  });

  test("when today's cap is reached it says so before the click, and the click says it per site", async () => {
    fake.mcp = { mcp: mcpState({ sites: [{ id: "startupjobs", name: "StartupJobs.cz", enabled: true, remainingToday: 0, searchedToday: 6 }, { id: "hitprace", name: "Hitprace.cz", enabled: true, remainingToday: 0, searchedToday: 6 }] }), search: null };
    const capped = site("startupjobs", { status: "skipped", capped: true, searches: 0, added: 0, reason: "today's cap of 6 searches on this site is reached" });
    fake.searchEvents = [search("done", [capped, { ...capped, site: "hitprace", name: "Hitprace.cz" }])];
    await shown();
    expect(await screen.findByText(/Today's searches are used up on every job site \(6 a site\)/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Search more sources" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    const head = await screen.findByText("Nothing was searched");
    const box = head.closest(".t-job") as HTMLElement;
    expect(within(box).getAllByText(/today's cap of 6 searches on this site is reached/)).toHaveLength(2);
    expect(box.querySelector("li.warn")).toBeTruthy();
  });

  test("without golem the search says so, site by site", async () => {
    fake.golem = { available: false, reason: "golem is not running here" };
    const why = "golem is not reachable (golem is not running here)";
    fake.searchEvents = [search("done", [site("startupjobs", { status: "skipped", added: 0, reason: why }), site("hitprace", { status: "skipped", added: 0, reason: why })])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    const head = await screen.findByText("Nothing was searched");
    expect(within(head.closest(".t-job") as HTMLElement).getAllByText(/not searched: golem is not reachable/)).toHaveLength(2);
  });

  test("when every job site is switched off it says so, with a way to Sources", async () => {
    fake.mcp = { mcp: mcpState({ sites: [{ id: "startupjobs", name: "StartupJobs.cz", enabled: false, remainingToday: 6, searchedToday: 0 }, { id: "hitprace", name: "Hitprace.cz", enabled: false, remainingToday: 6, searchedToday: 0 }] }), search: null };
    await shown();
    const note = await screen.findByText(/Every job site is switched off/);
    expect(within(note.closest("p")!).getByRole("link", { name: "Open Sources" }).getAttribute("href")).toBe("#sources");
  });

  test("a refused search says why", async () => {
    fake.searchStart = { status: 409, body: "a search of the job sites is already running" };
    fake.searchEvents = [search("running", [])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    expect((await screen.findByRole("alert")).textContent).toBe("a search of the job sites is already running");
  });
});

describe("detail used by the tests", () => {
  test("detail() carries a match's reasons and gaps", () => {
    expect(detail(row(1)).reasons).toHaveLength(2);
  });
});
