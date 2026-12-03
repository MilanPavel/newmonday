import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { SETTINGS, stage } from "./run-fixtures.ts";
import { groupProblems, needsYou } from "./health.ts";
import { sourceItems } from "./admin-sources.tsx";

const classes = (o: Record<string, number> = {}) => ({ near: 0, rok: 0, cz: 0, eu: 0, world: 0, run: 0, rno: 0, unk: 0, ...o });
const nights = Array.from({ length: 14 }, (_, i) => ({ day: `2026-11-${String(17 + i).padStart(2, "0")}`, added: 10 + i, closed: 5 + (i % 4) }));
const run = { run: 2, at: "2026-11-30T01:00:00Z", finishedAt: "2026-11-30T01:01:00Z", asked: 3, answered: 2, notModified: 1, postings: 40, added: 7, duplicates: 2, closed: 1, requests: 3, retries: 0, tookMs: 61000, truncated: 0, error: null, errorWords: null, failed: false };
const FEEDS = [
  { feed: "greenhouse", name: "Greenhouse", group: "boards", kind: "per company", status: "warn", message: "Test Co did not answer: 404: the board moved or closed.", followed: 3, last: run, lastGoodAt: null, open: 30, classes: classes({ near: 10, eu: 20 }), added: 7, closed: 1, duplicates: 2, nights },
  { feed: "remoteok", name: "Remote OK", group: "remote", kind: "whole board", status: "bad", message: "Did not answer: 429.", followed: 0, last: { ...run, answered: 0, asked: 1, failed: true }, lastGoodAt: null, open: 8, classes: classes({ rok: 8 }), added: 0, closed: 0, duplicates: 0, nights },
  { feed: "personio", name: "Personio", group: "boards", kind: "per company", status: "unread", message: null, followed: 0, last: null, lastGoodAt: null, open: 0, classes: classes(), added: 0, closed: 0, duplicates: 0, nights },
];
const MCP_BASE = { cap: 6, maxCap: 6, keepDays: 30, sites: [{ id: "startupjobs", feed: "mcp:startupjobs", name: "Test Jobs", url: "https://jobs.example.test", remote: false, everyMinutes: null, enabled: true, lastSearchAt: "2026-11-30T01:00:00Z", lastStatus: "failed", lastReason: "the site did not answer", finds: 2, matches: 1, searchedToday: 1, remainingToday: 5 }] };
const MCP: typeof MCP_BASE & { researcher?: string } = MCP_BASE;
const OVERVIEW = (scope = "near") => ({
  home: { place: "Prague, Czechia", cc: "CZ", lat: 50.0755, lon: 14.4378, radiusKm: 30, scope: "near", isDefault: true },
  scope,
  header: { feeds: 3, followed: 3, open: 38, lastRun: { at: "2026-11-30T01:00:00Z", finishedAt: "2026-11-30T01:06:00Z", tookMs: 360000 }, failed: 1, needLook: 1, fresh: "" },
  funnel: [
    { key: "read", label: "Open postings read", note: "all 3 feeds", n: 38, share: null, golem: false },
    { key: "inArea", label: "In your scope", note: scope, n: 20, share: 0.5, golem: false },
    { key: "yourKind", label: "Your kind", note: "the title matches a role you want", n: 8, share: 0.4, golem: false },
    { key: "scored", label: "Scored by golem", note: "", n: 3, share: 0.37, golem: true },
  ],
  nights,
  map: { cities: [{ city: "Prague", cc: "CZ", lat: 50.0755, lon: 14.4378, open: 10, yourKind: 4, km: 0, eu: true }, { city: "Berlin", cc: "DE", lat: 52.52, lon: 13.405, open: 20, yourKind: 5, km: 280, eu: true }], placed: 30, remote: 8, notRead: 2, classes: classes() },
  feeds: FEEDS,
  mcp: MCP,
});
const COMPANIES = [
  { id: 1, name: "Broken Co", feed: "greenhouse", feedName: "Greenhouse", slug: "broken", open: 0, inScope: 0, yourKind: 0, lastAnswered: "2026-11-26T01:00:00Z", problem: "404: the board moved or closed", capped: false },
  { id: 2, name: "Fine Co", feed: "lever", feedName: "Lever", slug: "fine", open: 9, inScope: 4, yourKind: 2, lastAnswered: "2026-11-30T01:00:00Z", problem: null, capped: false },
];

const COMPANY_BY_US = { id: 3, name: "Fennel Works", feed: "ashby", feedName: "Ashby", slug: "fennel", open: 90, inScope: 36, yourKind: 4, lastAnswered: "2026-11-30T01:00:00Z", problem: null, capped: false, addedBy: { note: "followed by newMonday on 2026-11-30: office in Prague, 36 jobs in Czechia, 4 your kind", at: "2026-11-30T01:00:00Z" } };
const EMPLOYERS = {
  suggested: [
    { key: "birch works", name: "Birch Works", why: "office in Prague; a posting on Remotive in Prague", found: "Ashby · 20 open · 6 in Czechia", feed: "ashby", slug: "birch", value: 150 },
    { key: "alder works", name: "Alder Works", why: "office in Brno", found: "Lever · 9 open · 0 in Czechia", feed: "lever", slug: "alder", value: 70 },
  ],
  unread: [{ system: "workday", label: "Workday", n: 14 }, { system: "teamtailor", label: "Teamtailor", n: 6 }],
  counts: { waiting: 40, suggested: 2, followedByUs: 1, hidden: 0, notFound: 3 },
  progress: { waiting: 40, triedToday: 12, cap: 300, found: 16, followed: 1, perDay: 200, left: "At about 200 a day, the rest takes about a day." },
  status: { state: "running", why: "", paused: false, waiting: 40, today: { resolved: 12, followed: 1 }, cap: 300, current: { company: "Cedar Works" } },
};

const P = (text: string, o: object) => ({ text, action: "", details: "", ...o });
/** What Health reads: Remote OK did not answer (a run tries again), Test Jobs is not connected (a person must act). */
const RUN_STATE = {
  running: false,
  run: null,
  stages: [
    stage("feeds", { status: "done", counts: { feeds: 3, read: 2 }, problems: [P("Remote OK: it did not answer.", { cause: "feeds/timeout", subject: "Remote OK", fixes: "run" })] }),
    stage("sites", { status: "failed", counts: { sites: 1 }, problems: [P("Test Jobs: golem is not connected to this site's server right now.", { cause: "sites/not-connected", subject: "Test Jobs" })] }),
  ],
  history: [],
  next: { at: "2026-12-02T01:00:00.000Z", hour: 2 },
  settings: SETTINGS,
};

let calls: string[] = [];
let failing = new Set<string>();
let resolved: unknown = {};
let bodies: unknown[] = [];
beforeEach(() => {
  calls = [];
  failing = new Set();
  resolved = {};
  bodies = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      calls.push(`${key}${url.search}`);
      if (failing.has(url.pathname)) return Response.json({ error: "boom" }, { status: 500 });
      if (url.pathname === "/api/sources/overview") return Response.json(OVERVIEW(url.searchParams.get("scope") ?? "near"));
      if (url.pathname === "/api/sources/feeds") return Response.json({ feeds: FEEDS });
      if (url.pathname === "/api/sources/feeds/greenhouse") return Response.json({ ...FEEDS[0], how: "One call per company.", polite: { userAgent: "x", concurrency: 4, conditional: true }, runs: [run], companies: COMPANIES });
      if (url.pathname === "/api/sources/companies") return Response.json({ companies: [...COMPANIES, COMPANY_BY_US] });
      if (url.pathname === "/api/employers") return Response.json(EMPLOYERS);
      if (url.pathname.startsWith("/api/employers/") && init?.method === "POST") return Response.json({ followed: true, hidden: true });
      if (url.pathname === "/api/employers/background") return Response.json(EMPLOYERS.status);
      if (url.pathname === "/api/run") return Response.json(RUN_STATE);
      if (url.pathname === "/api/mcp") return Response.json({ mcp: MCP, search: null });
      if (url.pathname === "/api/mcp/sites/startupjobs") return Response.json({ mcp: { ...MCP, sites: [{ ...MCP.sites[0], enabled: JSON.parse(String(init?.body)).enabled }] } });
      if (init?.body && url.pathname.startsWith("/api/companies")) bodies.push(JSON.parse(String(init.body)));
      if (url.pathname === "/api/companies/resolve") return Response.json(resolved);
      if (url.pathname === "/api/companies" && init?.method === "POST") return Response.json({ found: true, reading: true, note: "Followed. Its jobs are being read now; they show up here in a minute." });
      if (url.pathname === "/api/companies/1" && init?.method === "DELETE") return Response.json({ name: "Broken Co", closed: 0 });
      if (url.pathname === "/api/companies/3" && init?.method === "DELETE") return Response.json({ name: "Fennel Works", closed: 4 });
      if (url.pathname === "/api/sources") return Response.json({ feeds: [], funnel: {} });
      return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" });
    }),
  );
});
afterEach(() => {
  delete MCP.researcher;
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const open = (hash: string) => {
  window.location.hash = hash;
  return render(<App />);
};
const audit = async (container: HTMLElement) => {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
};

describe("Sources, companies", () => {
  test("problems first; unfollow asks once", async () => {
    const { container } = open("#admin/companies/followed");
    expect(await screen.findByText("Broken Co")).toBeTruthy();
    expect(screen.getByText("404: the board moved or closed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow Broken Co" }));
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    await audit(container);
    fireEvent.click(screen.getByRole("button", { name: "yes, unfollow" }));
    expect(await screen.findByText(/Broken Co is no longer followed/)).toBeTruthy();
    expect(calls).toContain("DELETE /api/companies/1");
  });

  test("suggestions with why and what was found, follow and hide, the unread systems, the worker's line", async () => {
    const { container } = open("#admin/companies/followed");
    expect(await screen.findByText("Birch Works")).toBeTruthy();
    expect(screen.getByText("office in Prague; a posting on Remotive in Prague")).toBeTruthy();
    expect(screen.getByText("Ashby · 20 open · 6 in Czechia")).toBeTruthy();
    expect(screen.getByText(/On systems newMonday does not read yet: Workday 14, Teamtailor 6\./)).toBeTruthy();
    expect(container.textContent).toContain("now: Cedar Works");
    const numbers = screen.getByRole("list", { name: "How the search is going" }).textContent;
    expect(numbers).toBe("40 waiting12 tried today, of 300 a day at most16 found1 followed by newMonday");
    expect(screen.getByText("At about 200 a day, the rest takes about a day.")).toBeTruthy();
    await audit(container);
    fireEvent.click(screen.getByRole("button", { name: "Follow Birch Works" }));
    expect(await screen.findByText(/Birch Works is followed/)).toBeTruthy();
    expect(calls).toContain("POST /api/employers/follow");
    fireEvent.click(screen.getByRole("button", { name: "Hide Alder Works" }));
    expect(await screen.findByText(/Alder Works is hidden/)).toBeTruthy();
    expect(calls).toContain("POST /api/employers/hide");
    fireEvent.click(screen.getByRole("button", { name: "pause" }));
    await waitFor(() => expect(calls).toContain("PUT /api/employers/background"));
  });

  test("the filter 'added by newMonday' shows the reason and unfollows in one click", async () => {
    open("#admin/companies/followed");
    expect(await screen.findByText("Fine Co")).toBeTruthy();
    expect(screen.getByText(/followed by newMonday on 2026-11-30: office in Prague, 36 jobs in Czechia, 4 your kind/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("added by newMonday"));
    expect(screen.queryByText("Fine Co")).toBeNull();
    expect(screen.getByText("Fennel Works")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow Fennel Works" }));
    expect(calls).toContain("DELETE /api/companies/3");
  });

  test("a failing suggestions call leaves the companies list alone", async () => {
    failing.add("/api/employers");
    open("#admin/companies/followed");
    expect(await screen.findByText("Broken Co")).toBeTruthy();
    expect(await screen.findByText(/The suggestions could not be read/)).toBeTruthy();
  });

  const look = async (value: string) => {
    open("#admin/companies/followed");
    await screen.findByText("Broken Co");
    fireEvent.change(screen.getByLabelText("Add a company"), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Look" }));
  };

  test("add a company: found says the system, the jobs and the home country; Follow is one call", async () => {
    resolved = { feed: "ashby", slug: "example.test", boardName: "", open: 90, inCountry: 36, how: "the company's domain on Ashby", homeCountry: "Czechia" };
    await look("Acme Widgets");
    expect(await screen.findByText(/Found on Ashby: 90 open jobs, 36 in Czechia\./)).toBeTruthy();
    expect(bodies[0]).toEqual({ name: "Acme Widgets" });
    fireEvent.click(screen.getByRole("button", { name: "Follow" }));
    expect(await screen.findByText(/Its jobs are being read now/)).toBeTruthy();
    expect(bodies[1]).toEqual({ name: "Acme Widgets", feed: "ashby", slug: "example.test" });
  });

  test("add a company by link: the board's own name stands for the company", async () => {
    resolved = { feed: "greenhouse", slug: "madeup", boardName: "Madeup Ltd", open: 1, inCountry: 0, how: "its link", homeCountry: "Czechia" };
    await look("https://boards.greenhouse.io/madeup");
    expect(await screen.findByText(/Found on Greenhouse: 1 open job, 0 in Czechia\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Follow" }));
    await screen.findByText(/Its jobs are being read now/);
    expect(bodies[1]).toEqual({ name: "Madeup Ltd", feed: "greenhouse", slug: "madeup" });
  });

  test("add a company: a system that is not read yet is named", async () => {
    resolved = { notFound: true, tried: ['Greenhouse "zeta"'], system: "workday", url: "https://zeta.wd5.myworkdayjobs.com/External" };
    await look("Zeta Corp");
    expect(await screen.findByText("Not found on the systems newMonday reads. Its careers page uses Workday, which is not read yet.")).toBeTruthy();
  });

  test("add a company: nothing found lists what was tried and offers a second field for the careers link", async () => {
    resolved = { notFound: true, tried: ['Greenhouse "zeta"', 'Greenhouse "zetahq"', 'Lever "zeta"', "the careers page zeta.test/careers"] };
    await look("Zeta Corp");
    expect(await screen.findByText(/Nothing found: tried Greenhouse \(zeta, zetahq\); Lever \(zeta\); the careers page zeta\.test\/careers\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Its careers link"), { target: { value: "zeta.test/careers" } });
    fireEvent.click(screen.getByRole("button", { name: "Look again" }));
    await waitFor(() => expect(bodies[1]).toEqual({ name: "Zeta Corp", link: "zeta.test/careers" }));
  });

  test("add a company: an empty field and a failed call are sentences in place, nothing is disabled", async () => {
    open("#admin/companies/followed");
    await screen.findByText("Broken Co");
    fireEvent.click(screen.getByRole("button", { name: "Look" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Type a company name or paste its careers link first/);
    failing.add("/api/companies/resolve");
    fireEvent.change(screen.getByLabelText("Add a company"), { target: { value: "Zeta" } });
    fireEvent.click(screen.getByRole("button", { name: "Look" }));
    expect((await screen.findByText(/boom\. Nothing was changed; try again\./)).getAttribute("role")).toBe("alert");
    expect((screen.getByRole("button", { name: "Look" }) as HTMLButtonElement).disabled).toBe(false);
  });
});


describe("Sources, one table", () => {
  const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr") as HTMLElement;

  test("feeds and job sites in one table; each state is what Health says", async () => {
    const { container } = open("#admin/sources");
    const remote = await rowOf("Remote OK");
    expect(within(remote).getByText("retrying")).toBeTruthy();
    expect(within(remote).getByText(/did not answer · read again at \d\d:\d\d/)).toBeTruthy();
    expect(within(await rowOf("Test Jobs")).getByText("needs you")).toBeTruthy();
    expect(within(await rowOf("Test Jobs")).getByText("golem is not connected to this site's server right now")).toBeTruthy();
    expect(within(await rowOf("Greenhouse")).getByText("fine")).toBeTruthy();
    const personio = await rowOf("Personio");
    expect(within(personio).getByText("not read yet")).toBeTruthy();
    expect(within(personio).getByText("feed")).toBeTruthy();
    expect(within(await rowOf("Test Jobs")).getByText("job site")).toBeTruthy();
    expect(screen.getByRole("button", { name: "with a problem 2" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "+ add a source" }).getAttribute("href")).toBe("#admin/companies");
    await audit(container);
  });

  test("the kind chips and 'with a problem' filter the table", async () => {
    open("#admin/sources");
    await rowOf("Greenhouse");
    fireEvent.click(screen.getByRole("button", { name: "job sites 1" }));
    expect(screen.queryByRole("link", { name: "Greenhouse" })).toBeNull();
    expect(screen.getByRole("link", { name: "Test Jobs" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^all / }));
    fireEvent.click(screen.getByRole("button", { name: "with a problem 2" }));
    expect(screen.queryByRole("link", { name: "Greenhouse" })).toBeNull();
    expect(screen.getByRole("link", { name: "Remote OK" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Test Jobs" })).toBeTruthy();
  });

  test("a feed row opens the feed panel at its own address; Escape closes it", async () => {
    open("#admin/sources");
    fireEvent.click(await rowOf("Greenhouse"));
    expect(window.location.hash).toBe("#admin/sources/feeds/greenhouse");
    const panel = await screen.findByRole("complementary", { name: "Greenhouse, its last night" });
    expect(within(panel).getByText("Broken Co")).toBeTruthy();
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(window.location.hash).toBe("#admin/sources");
  });

  test("an old feed address opens its panel on load", async () => {
    open("#sources/feeds/greenhouse");
    expect(await screen.findByRole("complementary", { name: "Greenhouse, its last night" })).toBeTruthy();
  });

  test("a job site row opens its searches; the switch turns it off and back, and a failure is said in place", async () => {
    const { container } = open("#admin/sources");
    fireEvent.click(await rowOf("Test Jobs"));
    expect(window.location.hash).toBe("#admin/sources/feeds/site-startupjobs");
    const panel = await screen.findByRole("complementary", { name: "Test Jobs, its searches" });
    expect(within(panel).getByText("the site did not answer")).toBeTruthy();
    const sw = within(panel).getByRole("switch", { name: "Search Test Jobs" });
    fireEvent.click(sw);
    await waitFor(() => expect(calls).toContain("POST /api/mcp/sites/startupjobs"));
    await waitFor(() => expect(within(panel).getByRole("switch").getAttribute("aria-checked")).toBe("false"));
    expect(within(await rowOf("Test Jobs")).getByText("switched off")).toBeTruthy();
    failing.add("/api/mcp/sites/startupjobs");
    fireEvent.click(within(panel).getByRole("switch"));
    expect((await within(panel).findByRole("alert")).textContent).toContain("was not switched on: boom");
    await audit(container);
  });

  test("a researcher that may not use the web is said above the table, with the rules to copy", async () => {
    MCP.researcher = "refused";
    open("#admin/sources");
    const note = await screen.findByText(/golem refused the researcher.s web tools, so no offices were read\./);
    expect(within(note.closest("p")!).getByRole("button", { name: "copy the rules" })).toBeTruthy();
  });

  test("a source with no row of its own says so, and the old tabs land on the table", async () => {
    open("#admin/sources/feeds/nothing");
    expect(await screen.findByText(/There is no source called/)).toBeTruthy();
    for (const old of ["#sources/overview", "#sources/sites", "#sources/postings?q=data"]) {
      window.location.hash = old;
      expect(await screen.findByRole("link", { name: "Greenhouse" })).toBeTruthy();
    }
  });

  test("the state is the grouping of Health: a source needs you exactly when a needs-you group names it", () => {
    const groups = groupProblems(RUN_STATE.stages as never);
    const items = sourceItems(FEEDS as never, MCP as never, groups, "02:00");
    const named = new Set(needsYou(groups).flatMap((g) => g.subjects));
    for (const i of items) expect(i.state === "needs", i.name).toBe(named.has(i.name));
    expect(items.map((i) => i.state)).toEqual(["fine", "retrying", "fine", "needs"]);
  });
});
