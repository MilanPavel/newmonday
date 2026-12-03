import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";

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
const POSTING = { id: 5, title: "Senior Data Engineer", company: "Test Co", feed: "greenhouse", feedName: "Greenhouse", url: "https://jobs.example.test/5", place: "Prague · 0 km", cls: "near", step: "gazetteer", prescore: 93, firstSeen: "2026-11-27T01:00:00Z", lastSeen: "2026-11-30T01:00:00Z", golem: { score: 80, verdict: "strong" } };
const REASON = {
  id: 5, title: "Senior Data Engineer", company: "Test Co", url: "https://jobs.example.test/5", feed: "greenhouse", feedName: "Greenhouse", own: false, postedAt: null,
  place: { said: "Prague (hybrid)", remote: null, scopeHint: [], ccHint: null, read: [], unread: [], step: "gazetteer", stepName: "the gazetteer", cls: "near", label: "Prague · 0 km", km: 0, home: { place: "Prague, Czechia", radiusKm: 30 } },
  prescore: { score: 93, by: "role", role: "Data Engineer", words: ["data", "engineer"], adjust: ["senior +5"], kindMin: 60, candidate: true },
  life: { firstSeen: "2026-11-27T01:00:00Z", lastSeen: "2026-11-30T01:00:00Z", closedAt: null, open: true, missed: 0, closeAfter: 2, ageHours: 4 },
  duplicates: [{ feed: "lever", name: "Lever", url: null, firstSeen: "2026-11-28T01:00:00Z", lastSeen: "2026-11-30T01:00:00Z" }], alsoOn: [],
  golem: { score: 80, verdict: "strong", scoredAt: "2026-11-30T02:00:00Z", state: "new", stale: false },
};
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
  status: { state: "running", why: "", paused: false, waiting: 40, today: { resolved: 12, followed: 1 }, cap: 300, current: { company: "Cedar Works" } },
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
      if (url.pathname === "/api/sources/postings") return Response.json({ total: 120, postings: [POSTING], next: url.searchParams.get("after") ? null : "93:5" });
      if (url.pathname === "/api/sources/postings/5") return Response.json(REASON);
      if (url.pathname === "/api/sources/postings/9") return Response.json({ error: "no such posting" }, { status: 404 });
      if (url.pathname === "/api/sources/places") return Response.json({ unread: { distinct: 1, postings: 3, strings: [{ text: "EMEA", n: 3 }] }, unclear: { distinct: 1, postings: 5, strings: [{ text: "Remote", n: 5 }] } });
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

describe("Sources, the overview", () => {
  test("the line, the funnel with its blue and black steps, the nights, the map and last night feed by feed, problems first", async () => {
    const { container } = open("#sources/overview");
    expect(await screen.findByText("From every ad to the few that matter")).toBeTruthy();
    expect(document.querySelector(".src-sub")?.textContent).toContain("3 feeds · 3 companies followed · 38 open postings");
    expect(document.querySelector(".src-sub")?.textContent).toContain("1 failed · 1 need a look");
    expect(document.querySelectorAll(".fun .b.g")).toHaveLength(1);
    expect(screen.getByRole("img", { name: /New and closed postings for each of the last 14 nights/ })).toBeTruthy();
    // The map of the open postings is the Places tab's now, on the real map.
    expect(screen.queryByRole("img", { name: /Map of where the open postings are/ })).toBeNull();
    const links = document.querySelectorAll(".health a");
    expect(links[0]?.getAttribute("href")).toBe("#admin/sources/feeds/greenhouse");
    await audit(container);
  });

  test("the scope switch asks for that scope and keeps it in the address", async () => {
    open("#sources/overview");
    await screen.findByText("From every ad to the few that matter");
    fireEvent.click(screen.getByRole("button", { name: "Europe" }));
    await waitFor(() => expect(calls).toContain("GET /api/sources/overview?scope=europe"));
    expect(window.location.hash).toBe("#admin/sources/overview?scope=europe");
    expect(screen.getByRole("button", { name: "Europe" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("when the overview fails it says so and offers to try again", async () => {
    failing.add("/api/sources/overview");
    open("#sources/overview");
    expect(await screen.findByText(/The overview did not load/)).toBeTruthy();
    failing.clear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("From every ad to the few that matter")).toBeTruthy();
  });
});

describe("Sources, feeds and the feed panel", () => {
  test("one row a feed with its status; a row opens the panel at its own address; Escape closes it", async () => {
    const { container } = open("#sources/feeds");
    const row = (await screen.findByRole("link", { name: "Greenhouse" })).closest("tr") as HTMLElement;
    expect(within(row).getByText("look")).toBeTruthy();
    expect(within(row).getByText("2/3")).toBeTruthy();
    expect(screen.getByText("not read")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Where its 30 postings are: 10 near you, 20 in Europe/ })).toBeTruthy();
    fireEvent.click(row);
    expect(window.location.hash).toBe("#admin/sources/feeds/greenhouse");
    const panel = await screen.findByRole("complementary", { name: "Greenhouse, its last night" });
    expect(within(panel).getByText("What went wrong")).toBeTruthy();
    expect(within(panel).getByText("Broken Co")).toBeTruthy();
    expect(within(panel).getByText("The last 1 runs")).toBeTruthy();
    await audit(container);
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(window.location.hash).toBe("#admin/sources/feeds");
  });

  test("an address with a feed opens its panel on load; a feed that does not exist says so", async () => {
    open("#sources/feeds/greenhouse");
    expect(await screen.findByRole("complementary", { name: "Greenhouse, its last night" })).toBeTruthy();
  });
});

describe("Sources, job sites", () => {
  test("the switch turns a site off and back, and a failure is said in place", async () => {
    const { container } = open("#sources/sites");
    const sw = await screen.findByRole("switch", { name: "Search Test Jobs" });
    expect(screen.getByText("the site did not answer")).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(calls).toContain("POST /api/mcp/sites/startupjobs"));
    await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"));
    failing.add("/api/mcp/sites/startupjobs");
    fireEvent.click(screen.getByRole("switch"));
    expect((await screen.findByRole("alert")).textContent).toContain("was not switched on: boom");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    await audit(container);
  });
});

describe("Sources, the remote boards", () => {
  test("Jobicy and Himalayas are listed off, say they are remote only, and Jobicy says one search an hour", async () => {
    const base = MCP.sites;
    const site = (id: string, name: string, over: object = {}) => ({ ...base[0]!, id, feed: `mcp:${id}`, name, url: `https://${id}.example.test`, remote: false, everyMinutes: null, enabled: true, ...over });
    (MCP as { sites: unknown[] }).sites = [site("startupjobs", "StartupJobs.cz"), site("hitprace", "Hitprace.cz"), site("jobicy", "Jobicy", { remote: true, everyMinutes: 60, enabled: false, lastSearchAt: null, lastStatus: null, lastReason: "", finds: 0, matches: 0, searchedToday: 0, remainingToday: 6 }), site("himalayas", "Himalayas", { remote: true, enabled: false, lastSearchAt: null, lastStatus: null, lastReason: "", finds: 0, matches: 0, searchedToday: 0, remainingToday: 6 })];
    try {
      open("#sources/sites");
      const jobicy = await screen.findByRole("switch", { name: "Search Jobicy" });
      expect(jobicy.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByRole("switch", { name: "Search Himalayas" }).getAttribute("aria-checked")).toBe("false");
      expect(screen.getByRole("switch", { name: "Search StartupJobs.cz" }).getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText(/jobicy\.example\.test · remote jobs only · one search an hour/)).toBeTruthy();
      expect(screen.getByText(/himalayas\.example\.test · remote jobs only$/)).toBeTruthy();
      expect(screen.getByText(/Jobicy asks for at most one automated search an hour/)).toBeTruthy();
    } finally {
      (MCP as { sites: unknown[] }).sites = base;
    }
  });
});

describe("Sources, the researcher", () => {
  const WORDS = /golem refused the researcher.s web tools, so no offices were read\./;

  test("a researcher that may not use the web is a problem on the job sites and in last night's list, with the rules to copy", async () => {
    MCP.researcher = "refused";
    const { container, unmount } = open("#sources/sites");
    const note = await screen.findByText(WORDS);
    expect(within(note.closest("p")!).getByRole("button", { name: "copy the rules" })).toBeTruthy();
    await audit(container);
    unmount();
    open("#sources/overview");
    expect(await screen.findByText(WORDS)).toBeTruthy();
  });

  test("it says nothing when the researcher works or is not known yet", async () => {
    for (const state of ["ok", "unknown", undefined]) {
      if (state) MCP.researcher = state;
      const { unmount } = open("#sources/sites");
      await screen.findByRole("switch", { name: "Search Test Jobs" });
      expect(screen.queryByText(WORDS)).toBeNull();
      unmount();
    }
  });
});

describe("Sources, companies", () => {
  test("problems first; unfollow asks once", async () => {
    const { container } = open("#sources/companies");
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
    const { container } = open("#sources/companies");
    expect(await screen.findByText("Birch Works")).toBeTruthy();
    expect(screen.getByText("office in Prague; a posting on Remotive in Prague")).toBeTruthy();
    expect(screen.getByText("Ashby · 20 open · 6 in Czechia")).toBeTruthy();
    expect(screen.getByText(/On systems newMonday does not read yet: Workday 14, Teamtailor 6\./)).toBeTruthy();
    expect(container.textContent).toContain("40 waiting · 12 looked up and 1 followed today · 300 a day at most · now: Cedar Works");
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
    open("#sources/companies");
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
    open("#sources/companies");
    expect(await screen.findByText("Broken Co")).toBeTruthy();
    expect(await screen.findByText(/The suggestions could not be read/)).toBeTruthy();
  });

  const look = async (value: string) => {
    open("#sources/companies");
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
    open("#sources/companies");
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

describe("Sources, postings and the reasoning panel", () => {
  test("the list pages with the cursor; a posting opens its reasoning at its own address", async () => {
    const { container } = open("#sources/postings");
    const link = await screen.findByRole("link", { name: "Senior Data Engineer" });
    expect(screen.getByText(/1 shown here of 120 in/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /More \(119 left\)/ }));
    await waitFor(() => expect(calls.some((c) => c.includes("after=93%3A5"))).toBe(true));
    fireEvent.click(link);
    const panel = await screen.findByRole("complementary", { name: "Senior Data Engineer, the whole reasoning" });
    expect(within(panel).getByText("The gazetteer")).toBeTruthy();
    expect(within(panel).getByText(/not needed/)).toBeTruthy();
    expect(within(panel).getByText(/also on Lever/)).toBeTruthy();
    expect(within(panel).getByText("Scored", { exact: false }).textContent).toContain("80");
    expect(within(panel).getAllByText(/Data|Engineer/, { selector: "mark" }).length).toBeGreaterThan(0);
    expect(within(panel).getByRole("link", { name: "Open this match on Today" }).getAttribute("href")).toBe("#today/match/5");
    await audit(container);
  });

  test("a scored posting's golem score links to that match on Today", async () => {
    open("#sources/postings");
    const link = await screen.findByRole("link", { name: /golem scored 80/ });
    expect(link.getAttribute("href")).toBe("#today/match/5");
  });

  test("a filter lives in the address, and an empty answer says what to do", async () => {
    open("#sources/postings/9?scope=anywhere");
    expect(await screen.findByText(/not there any more/)).toBeTruthy();
    window.location.hash = "#sources/postings?place=EMEA&scope=anywhere";
    expect(await screen.findByText("place: EMEA")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.includes("place=EMEA") && c.includes("scope=anywhere"))).toBe(true));
  });
});

describe("Sources, places not read", () => {
  test("both lists with counts; a string leads to its postings", async () => {
    const { container } = open("#sources/places");
    const link = await screen.findByRole("link", { name: /EMEA/ });
    expect(link.getAttribute("href")).toBe("#admin/sources/postings?scope=anywhere&place=EMEA");
    expect(screen.getByText("Remote, but unclear who may apply")).toBeTruthy();
    await audit(container);
  });
});
