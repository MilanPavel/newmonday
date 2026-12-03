import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { HttpError, type Http } from "./feeds/types.ts";
import { asLink, careersLinks, createResolver, GAP_MS, MAX_HOPS, plausible, spot, spotInPage, variants, type Found, type NotFound } from "./resolver.ts";
import type { Fetch } from "./placeSources.ts";
import { siteOf } from "./pace.ts";

// Made-up companies only. Nothing here touches the network: every request goes to `net`.

type Route = [RegExp, () => Response];
const jsonOf = (v: unknown): Response => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
const page = (html: string): Response => new Response(html, { headers: { "content-type": "text/html" } });

function net(routes: Route[]) {
  const seen: string[] = [];
  const fetch: Fetch = async (url) => {
    seen.push(url);
    const hit = routes.find(([re]) => re.test(url));
    return hit ? (hit[1]() as Response) : new Response("not found", { status: 404 });
  };
  return { fetch, seen };
}

/** A clock that only moves when the resolver sleeps: it records each outside request's time. */
function clockAt() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

const ghJobs = (...locs: string[]): Response => jsonOf({ jobs: locs.map((l, i) => ({ id: i + 1, title: `Role ${i + 1}`, absolute_url: `https://boards.greenhouse.io/x/jobs/${i + 1}`, location: { name: l } })) });
const ashbyJobs = (text: string, ...locs: string[]): Response =>
  jsonOf({ jobs: locs.map((l, i) => ({ id: `a${i}`, title: `Role ${i}`, jobUrl: `https://jobs.ashbyhq.com/x/a${i}`, location: l, descriptionPlain: text, isListed: true })) });

const setup = (routes: Route[], website = "", key = "acme widgets") => {
  const db = openDb(":memory:");
  if (website) db.query("INSERT INTO company_facts (company_key, website, fetched_at) VALUES (?, ?, '2026-11-30')").run(key, website);
  const n = net(routes);
  const clock = clockAt();
  const times: number[] = [];
  const hits: { url: string; t: number }[] = [];
  const fetch: Fetch = async (url, init) => (times.push(clock.now()), hits.push({ url, t: clock.now() }), n.fetch(url, init));
  const resolve = createResolver({ db, fetch, clock, now: () => new Date("2026-11-30T10:00:00Z") });
  return { db, resolve, seen: n.seen, times, hits, clock };
};

describe("addresses", () => {
  test("every hiring-system address form gives its board", () => {
    const ok = (u: string) => spot(u);
    expect(ok("https://boards.greenhouse.io/madeup")).toEqual({ kind: "readable", feed: "greenhouse", slug: "madeup" });
    expect(ok("https://job-boards.greenhouse.io/madeup/jobs/12")).toMatchObject({ feed: "greenhouse", slug: "madeup" });
    expect(ok("https://boards.greenhouse.io/embed/job_board?for=madeup")).toMatchObject({ feed: "greenhouse", slug: "madeup" });
    expect(ok("https://jobs.ashbyhq.com/example.test")).toMatchObject({ feed: "ashby", slug: "example.test" });
    expect(ok("https://jobs.lever.co/madeup/abc")).toMatchObject({ feed: "lever", slug: "madeup" });
    expect(ok("https://jobs.smartrecruiters.com/MadeUp")).toMatchObject({ feed: "smartrecruiters", slug: "MadeUp" });
    expect(ok("https://careers.smartrecruiters.com/MadeUp")).toMatchObject({ feed: "smartrecruiters", slug: "MadeUp" });
    expect(ok("https://apply.workable.com/madeup/")).toMatchObject({ feed: "workable", slug: "madeup" });
    expect(ok("https://madeup.jobs.personio.de/")).toMatchObject({ feed: "personio", slug: "madeup" });
    expect(ok("https://example.test/careers?gh_jid=1")).toBeNull();
  });

  test("systems the app cannot read are recognised, not read", () => {
    const sys = (u: string) => (spot(u) as { system: string } | null)?.system;
    expect(sys("https://madeup.wd3.myworkdayjobs.com/en-US/Careers")).toBe("workday");
    expect(sys("https://madeup.eightfold.ai/careers")).toBe("eightfold");
    expect(sys("https://career5.successfactors.eu/career?company=madeup")).toBe("successfactors");
    expect(sys("https://madeup.taleo.net/careersection")).toBe("taleo");
    expect(sys("https://abc.fa.us2.oraclecloud.com/hcmUI/CandidateExperience")).toBe("oracle");
    expect(sys("https://careers-madeup.icims.com/jobs")).toBe("icims");
    expect(sys("https://madeup.teamtailor.com/jobs")).toBe("teamtailor");
    expect(sys("https://madeup.recruitee.com/")).toBe("recruitee");
    expect(sys("https://madeup.bamboohr.com/careers")).toBe("bamboohr");
  });

  test("a page names its systems in script, iframe and anchor, readable first", () => {
    const html = `<a href="https://madeup.wd1.myworkdayjobs.com/x">old</a><script src="https://boards.greenhouse.io/embed/job_board/js?for=madeup"></script><iframe src="https:\\/\\/jobs.lever.co\\/madeup"></iframe>`;
    const got = spotInPage(html);
    expect(got.map((s) => (s.kind === "readable" ? `${s.feed}/${s.slug}` : s.system))).toEqual(["greenhouse/madeup", "lever/madeup", "workday"]);
  });

  test("a name field that holds an address is a link", () => {
    expect(asLink("example.test/careers")).toBe("https://example.test/careers");
    expect(asLink("https://example.test")).toBe("https://example.test/");
    expect(asLink("Acme Widgets")).toBe("");
    expect(asLink("Acme Widgets GmbH")).toBe("");
    expect(asLink("http://localhost:3000/x")).toBe("");
  });
});

describe("careers links", () => {
  const html = `<nav>
    <a href="/about">About</a>
    <a href="/cz/careers/team">Our team</a>
    <a href="https://www.linkedin.com/company/brandx/jobs">Jobs on LinkedIn</a>
    <a href="https://www.indeed.com/cmp/brandx">Careers</a>
    <a href="https://jobs.lever.co/brandx">Open roles</a>
    <a href="https://parent.test/careers/open-roles?brand=brandx#top">See open roles</a>
    <a href="/kariera">Kariéra</a>
    <a href="/volna-mista/">Volná místa</a>
    <a href="/brochure-jobs.pdf">Jobs brochure</a>
    <a href="mailto:jobs@brand.test">Jobs</a>
    <a href="https://shop.example.test/cart">Shop</a>
    <a href="/cz/careers">This page</a>
    <a href='/join-us'>Join us</a>
  </nav>`;
  test("careers-looking links, the same site first, none from aggregators, hiring systems, files or the page itself", () => {
    const got = careersLinks(html, "https://www.brand.test/cz/careers");
    expect(got).toEqual([
      "https://www.brand.test/kariera",
      "https://www.brand.test/volna-mista/",
      "https://www.brand.test/join-us",
      "https://www.brand.test/cz/careers/team",
      "https://parent.test/careers/open-roles?brand=brandx",
    ]);
  });
  test("at most the number asked for", () => {
    expect(careersLinks(html, "https://www.brand.test/", 2)).toHaveLength(2);
  });
});

describe("a company with several boards", () => {
  // A made-up parent company: one careers page, four boards on Ashby, one of them named like a domain.
  const parentPage = `<html><body><h1>Careers at Parent Group</h1>
    <a href="https://jobs.ashbyhq.com/parent-group">Parent Group</a>
    <a href="https://jobs.ashbyhq.com/brandx">Brand X</a>
    <a href="https://jobs.ashbyhq.com/brandy">Brand Y</a>
    <a href="https://jobs.ashbyhq.com/brandz.test">Brand Z</a></body></html>`;
  const board = (n: number) => (): Response => ashbyJobs("", ...Array.from({ length: n }, () => "Prague, Czechia"));
  const four: Route[] = [
    [/robots\.txt/, () => new Response("", { status: 404 })],
    [/parent\.test\/careers$/, () => page(parentPage)],
    [/job-board\/parent-group$/, board(3)],
    [/job-board\/brandx$/, board(5)],
    [/job-board\/brandy$/, board(1)],
    [/job-board\/brandz\.test$/, board(2)],
  ];

  test("every board of the page is offered; the one with most jobs at home speaks for the company; the words say what was done", async () => {
    const t = setup(four);
    const r = (await t.resolve({ name: "Parent Group", link: "https://parent.test/careers" })) as Found;
    expect(r.boards?.map((b) => b.slug)).toEqual(["parent-group", "brandx", "brandy", "brandz.test"]);
    expect(r).toMatchObject({ feed: "ashby", slug: "brandx", open: 5, how: "its careers page" });
    expect(r.did).toBe("read 1 page, found 4 boards");
    expect(r.boards?.reduce((n, b) => n + b.open, 0)).toBe(11);
  });

  test("an old caller that reads only the first fields still gets a whole answer", async () => {
    const t = setup(four);
    const r = (await t.resolve({ name: "Parent Group", link: "https://parent.test/careers" })) as Found;
    expect(r).toMatchObject({ feed: "ashby", boardName: "", inCountry: 5, how: "its careers page" });
  });

  test("following all boards gives each its own row under the company, and reads each", async () => {
    const db = openDb(":memory:");
    const n = net(four);
    const http: Http = {
      async getJson(url) {
        const res = (await n.fetch(url)) as Response;
        if (!res.ok) throw new HttpError(res.status, url);
        return { json: await res.json() };
      },
    };
    const app = createApp(db, "/nonexistent", { http, resolveFetch: n.fetch, resolveClock: clockAt() });
    const post = (path: string, body: unknown) => app(new Request(`http://x${path}`, { method: "POST", body: JSON.stringify(body) }));
    const res = await post("/api/companies/resolve", { name: "Parent Group", link: "https://parent.test/careers" });
    const got = (await res.json()) as Found;
    expect(got.boards).toHaveLength(4);
    const follow = await post("/api/companies", { name: "Parent Group", boards: got.boards?.map((b) => ({ feed: b.feed, slug: b.slug })) });
    const body = (await follow.json()) as { companies: { slug: string }[]; note: string };
    expect(body.companies).toHaveLength(4);
    expect(body.note).toContain("4 boards");
    await app.reading();
    expect(db.query("SELECT name, slug FROM companies WHERE name = 'Parent Group' ORDER BY slug").all()).toEqual([
      { name: "Parent Group", slug: "brandx" },
      { name: "Parent Group", slug: "brandy" },
      { name: "Parent Group", slug: "brandz.test" },
      { name: "Parent Group", slug: "parent-group" },
    ]);
    expect((await post("/api/companies", { name: "Parent Group", boards: [{ feed: "ashby", slug: "ok" }, { feed: "nowhere", slug: "x" }] })).status).toBe(400);
  });

  test("a brand's page names no board: its link to the parent company's page, one hop away on another domain, is followed", async () => {
    const t = setup([
      ...four,
      [/brand\.test\/cz\/careers$/, () => page(`<a href="/cz/about">About</a><a href="https://www.linkedin.com/company/x/jobs">LinkedIn jobs</a><a href="https://parent.test/careers/open-roles?brand=brandx">Open roles</a>`)],
      [/parent\.test\/careers\/open-roles/, () => page(parentPage)],
    ]);
    const r = (await t.resolve({ name: "Brand X", link: "https://brand.test/cz/careers" })) as Found;
    expect(r.boards).toHaveLength(4);
    expect(r.did).toBe("read 2 pages, found 4 boards");
    expect(r.boards?.[0]?.how).toContain("linked from brand.test");
    expect(t.seen.some((u) => /linkedin/.test(u))).toBe(false);
  });

  test("the deeper step is a few pages at most, and never deeper than one link", async () => {
    const links = Array.from({ length: 8 }, (_, i) => `<a href="/careers/p${i}">Jobs ${i}</a>`).join("");
    const t = setup([
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/deep\.test\/careers$/, () => page(links)],
      [/deep\.test\/careers\/p\d$/, () => page(`<a href="/careers/deeper">More jobs</a>`)],
    ]);
    const r = (await t.resolve({ name: "Deep Co", link: "https://deep.test/careers" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(t.seen.filter((u) => /\/careers\/p\d$/.test(u))).toHaveLength(MAX_HOPS);
    expect(t.seen.some((u) => /deeper/.test(u))).toBe(false);
    expect(r.did).toBe(`read ${1 + MAX_HOPS} pages, found no board on its sites or by its name`);
  });

  test("a linked page that robots.txt forbids is left unread", async () => {
    const t = setup([
      [/robots\.txt/, () => new Response("User-agent: *\nDisallow: /careers/open-roles")],
      [/brand\.test\/cz\/careers$/, () => page(`<a href="/careers/open-roles">Open roles</a>`)],
      [/open-roles/, () => page(parentPage)],
    ]);
    const r = (await t.resolve({ name: "Brand X", link: "https://brand.test/cz/careers" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried.join("|")).toContain("robots.txt asks not to be read");
    expect(t.seen.some((u) => /open-roles$/.test(u))).toBe(false);
  });

  test("a page read before is not fetched again within 30 days, and a stored page without links is read again for them", async () => {
    const t = setup([...four]);
    await t.resolve({ name: "Parent Group", link: "https://parent.test/careers" });
    const first = t.seen.length;
    t.db.query("DELETE FROM company_resolutions").run();
    await t.resolve({ name: "Parent Group", link: "https://parent.test/careers" });
    expect(t.seen.length).toBe(first);
    // A row as the app kept them before links were read: systems only, none named.
    t.db.query("UPDATE careers_pages SET systems = '[]'").run();
    t.db.query("DELETE FROM company_resolutions").run();
    await t.resolve({ name: "Parent Group", link: "https://parent.test/careers" });
    expect(t.seen.filter((u) => /parent\.test\/careers$/.test(u))).toHaveLength(2);
  });
});

describe("a name alone", () => {
  const wiki = (label: string, site: string): Route[] => [
    [/wbsearchentities/, () => jsonOf({ search: [{ id: "Q10", label, description: "software company", match: { type: "label", text: label } }] })],
    [/wbgetentities/, () => jsonOf({ entities: { Q10: { claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q4830453" } } } }], P856: [{ mainsnak: { datavalue: { value: site } } }] } } } })],
  ];
  const careers = `<a href="https://jobs.ashbyhq.com/brandx.test">Open roles</a><a href="https://jobs.ashbyhq.com/other">Other</a>`;

  test("the shipped directory gives the site; its careers page is read before any slug is guessed", async () => {
    const t = setup([
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/brandx\.test\/careers$/, () => page(careers)],
      [/job-board\/brandx\.test$/, () => ashbyJobs("", "Prague, Czechia", "Remote")],
      [/job-board\/other$/, () => ashbyJobs("", "Berlin, Germany")],
    ]);
    t.db.query("INSERT INTO company_directory (company_key, id, name, site) VALUES ('brand x', 'brand-x', 'Brand X', 'brandx.test')").run();
    const r = (await t.resolve({ name: "Brand X" })) as Found;
    expect(r.boards?.map((b) => b.slug)).toEqual(["brandx.test", "other"]);
    expect(r.did).toBe("its site is brandx.test, read 1 page, found 2 boards");
    // No guessed slug was asked, and Wikidata was not.
    expect(t.seen.some((u) => /job-board\/brandx$|wikidata/.test(u))).toBe(false);
  });

  test("Wikidata gives the site when nothing else knows it", async () => {
    const t = setup([
      ...wiki("Brand X", "https://www.brandx.test/"),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/brandx\.test\/careers$/, () => page(careers)],
      [/job-board\/brandx\.test$/, () => ashbyJobs("", "Prague, Czechia")],
      [/job-board\/other$/, () => ashbyJobs("", "Prague, Czechia")],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as Found;
    expect(r.slug).toBe("brandx.test");
    expect(r.did).toContain("Wikidata gave 1 site (brandx.test)");
    expect(r.did).toContain("found 2 boards");
  });

  const many = (...e: [id: string, site: string, links: number][]): Route[] => [
    [/wbsearchentities/, () => jsonOf({ search: e.map(([id]) => ({ id, label: "Brand X", description: "company", match: { type: "label", text: "Brand X" } })) })],
    [/wbgetentities/, () =>
      jsonOf({ entities: Object.fromEntries(e.map(([id, site, links]) => [id, { sitelinks: Object.fromEntries(Array.from({ length: links }, (_, i) => [`l${i}wiki`, {}])), claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q4830453" } } } }], P856: [{ mainsnak: { datavalue: { value: site } } }] } }])) })],
  ];
  const own = `<a href="https://jobs.ashbyhq.com/brandx.test">Open roles</a>`;

  test("two companies with the name: the better known is read first, not the first hit", async () => {
    const t = setup([
      ...many(["Q1", "https://wrong.test/", 2], ["Q2", "https://brandx.test/", 30]),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/brandx\.test\/careers$/, () => page(own)],
      [/job-board\/brandx\.test$/, () => ashbyJobs("", "Prague, Czechia")],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as Found;
    expect(r.slug).toBe("brandx.test");
    expect(r.did).toBe("Wikidata gave 2 sites (brandx.test, wrong.test), read 1 page, found 1 board");
    expect(t.seen.some((u) => /wrong\.test\/careers/.test(u))).toBe(false);
  });

  test("the best known site names no board: the next candidate's careers page is read, and a site with no board is simply not it", async () => {
    const t = setup([
      ...many(["Q1", "https://big-wrong.test/", 50], ["Q2", "https://brandx.test/", 5]),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/big-wrong\.test\/careers$/, () => page("<p>No jobs here.</p>")],
      [/brandx\.test\/careers$/, () => page(own)],
      [/job-board\/brandx\.test$/, () => ashbyJobs("", "Prague, Czechia")],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as Found;
    expect(r.slug).toBe("brandx.test");
    expect(r.did).toBe("Wikidata gave 2 sites (big-wrong.test, brandx.test), read 2 pages, found 1 board");
  });

  test("the site route finds nothing: the name's own domain is guessed on Ashby, and says so", async () => {
    const t = setup([
      ...many(["Q1", "https://wrong.test/", 9]),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/wrong\.test\/careers$/, () => page("<p>Nothing.</p>")],
      [/job-board\/brandx\.com$/, () => ashbyJobs("Brand X builds things.", "Prague, Czechia")],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as Found;
    expect(r).toMatchObject({ feed: "ashby", slug: "brandx.com", how: "the name on Ashby" });
    expect(r.did).toBe("Wikidata gave 1 site (wrong.test), read 1 page, found no board on its sites, found a board by its name");
  });

  test("the guessed name.com board must still be this company's", async () => {
    const t = setup([[/job-board\/brandx\.com$/, () => ashbyJobs("We are a bakery.", "Prague, Czechia")]]);
    const r = (await t.resolve({ name: "Brand X" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried.join("|")).toContain('Ashby "brandx.com" belongs to another company');
  });

  test("several candidates and no board anywhere: not found, with a clear account", async () => {
    const t = setup([
      ...many(["Q1", "https://one.test/", 9], ["Q2", "https://two.test/", 3]),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/(one|two)\.test\/careers$/, () => page("<p>Nothing.</p>")],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.did).toBe("Wikidata gave 2 sites (one.test, two.test), read 2 pages, found no board on its sites or by its name");
  });

  test("guard: a board that names itself as another company is not taken from a site found by name", async () => {
    const t = setup([
      ...wiki("Brand X", "https://www.brandx.test/"),
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/brandx\.test\/careers$/, () => page(`<a href="https://boards.greenhouse.io/elsewhere">Careers</a>`)],
      [/boards\/elsewhere\/jobs/, () => ghJobs("Prague, Czechia")],
      [/boards\/elsewhere$/, () => jsonOf({ name: "Totally Unrelated Ltd" })],
    ]);
    const r = (await t.resolve({ name: "Brand X" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried.join("|")).toContain('belongs to "Totally Unrelated Ltd", which is not Brand X');
  });

  test("a site that was given (not guessed) is trusted: its board counts under any name", async () => {
    const t = setup([
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/brandx\.test\/careers$/, () => page(`<a href="https://boards.greenhouse.io/elsewhere">Careers</a>`)],
      [/boards\/elsewhere\/jobs/, () => ghJobs("Prague, Czechia")],
      [/boards\/elsewhere$/, () => jsonOf({ name: "Totally Unrelated Ltd" })],
    ], "https://brandx.test", "brand x");
    expect(((await t.resolve({ name: "Brand X" })) as Found).slug).toBe("elsewhere");
  });

  test("Wikidata not answering leaves the ask open to try again, and a name that has no site still guesses slugs", async () => {
    const db = openDb(":memory:");
    const fetch: Fetch = async (url) => (/wikidata/.test(url) ? new Response("busy", { status: 503 }) : new Response("no", { status: 404 }));
    const resolve = createResolver({ db, fetch, clock: clockAt(), now: () => new Date("2026-11-30T10:00:00Z") });
    const r = (await resolve({ name: "Zeta" })) as NotFound;
    expect(r).toMatchObject({ notFound: true, incomplete: true });
    expect(r.tried).toContain("Wikidata did not answer (HTTP 503)");
    expect(r.tried).toContain('Greenhouse "zeta"');
  });

  test("plausible: the board's own name must not be clearly another company", () => {
    expect(plausible("Brand X", "", "x", "")).toBe(true);
    expect(plausible("Brand X", "BRAND X Inc.", "x", "")).toBe(true);
    expect(plausible("Brand X Group", "Brand X Czechia", "x", "")).toBe(true);
    expect(plausible("Parent Group", "Brandx", "brandx", "brandx.test")).toBe(true);
    expect(plausible("Brand X", "Totally Unrelated Ltd", "elsewhere", "brandx.test")).toBe(false);
  });
});

describe("name variants", () => {
  test("short, legal forms dropped, the domain used, never more than eight", () => {
    const v = variants("ashby", "Acme Widgets s.r.o.", "acme-widgets.test");
    expect(v).toContain("acmewidgets");
    expect(v).toContain("acme-widgets");
    expect(v).toContain("acme-widgets.test");
    expect(v.length).toBeLessThanOrEqual(8);
    expect(variants("greenhouse", "Acme Widgets s.r.o.", "acme-widgets.test")).not.toContain("acme-widgets.test");
    expect(variants("smartrecruiters", "Acme Widgets", "")).toContain("AcmeWidgets");
    expect(variants("lever", "Acme Labs GmbH")).toContain("acme");
    expect(variants("lever", "")).toEqual([]);
  });
});

describe("the ladder", () => {
  test("the board counts the home-country jobs whose title fits the owner's roles", async () => {
    const jobs = [["Data Engineer", "Prague, Czechia"], ["Office Manager", "Brno, Czechia"], ["Data Engineer", "Berlin, Germany"]].map(([title, loc], i) => ({ id: i + 1, title, absolute_url: `https://boards.greenhouse.io/x/jobs/${i + 1}`, location: { name: loc } }));
    const t = setup([
      [/boards-api\.greenhouse\.io\/v1\/boards\/madeup\/jobs/, () => jsonOf({ jobs })],
      [/boards-api\.greenhouse\.io\/v1\/boards\/madeup$/, () => jsonOf({ name: "Madeup Ltd" })],
    ]);
    const r = (await t.resolve({ name: "Anything Else", link: "https://boards.greenhouse.io/madeup" })) as Found;
    expect(r).toMatchObject({ open: 3, inCountry: 2, fit: 1 });
  });

  test("a board of a made-up company: an extra location at home and remote jobs open to home count; a job for another country only does not", async () => {
    const job = (id: string, title: string, o: Record<string, unknown>) => ({ id, title, jobUrl: `https://jobs.ashbyhq.com/madeup/${id}`, isListed: true, descriptionPlain: "Madeup builds things.", ...o });
    const jobs = [
      job("a1", "Data Engineer", { location: "Berlin, Germany", secondaryLocations: [{ location: "Prague, Czechia" }], workplaceType: "OnSite" }),
      job("a2", "Data Engineer", { location: "Austin, United States", secondaryLocations: [{ location: "Brno, Czechia" }], workplaceType: "Remote", isRemote: true }),
      job("a3", "Data Engineer", { location: "Remote", workplaceType: "Remote", isRemote: true, descriptionPlain: "Madeup hires worldwide." }),
      job("a4", "Data Engineer", { location: "Remote (US only)", workplaceType: "Remote", isRemote: true }),
      job("a5", "Data Engineer", { location: "Berlin, Germany", workplaceType: "OnSite" }),
    ];
    const t = setup([[/api\.ashbyhq\.com\/posting-api\/job-board\/madeup$/, () => jsonOf({ jobs })]]);
    const r = (await t.resolve({ name: "Madeup", link: "https://jobs.ashbyhq.com/madeup" })) as Found;
    expect(r).toMatchObject({ open: 5, inCountry: 3, fit: 3 });
  });

  test("(a) a hiring-system link gives that board, with its open and home-country jobs", async () => {
    const t = setup([
      [/boards-api\.greenhouse\.io\/v1\/boards\/madeup\/jobs/, () => ghJobs("Prague, Czechia", "Brno, Czechia", "Berlin, Germany")],
      [/boards-api\.greenhouse\.io\/v1\/boards\/madeup$/, () => jsonOf({ name: "Madeup Ltd" })],
    ]);
    const r = (await t.resolve({ name: "Anything Else", link: "https://boards.greenhouse.io/madeup" })) as Found;
    expect(r).toMatchObject({ feed: "greenhouse", slug: "madeup", boardName: "Madeup Ltd", open: 3, inCountry: 2, how: "its link" });
  });

  test("(a) an embedded form with gh_jid and for= is read the same way", async () => {
    const t = setup([
      [/boards\/madeup\/jobs/, () => ghJobs("Prague, Czechia")],
      [/boards\/madeup$/, () => jsonOf({ name: "Madeup" })],
    ]);
    const r = (await t.resolve({ name: "Madeup", link: "https://boards.greenhouse.io/embed/job_board?for=madeup&gh_jid=7" })) as Found;
    expect(r.slug).toBe("madeup");
    expect(r.how).toBe("its link");
  });

  test("(a) a link to a system the app cannot read ends the ladder with its name", async () => {
    const t = setup([]);
    const r = (await t.resolve({ name: "Madeup", link: "https://madeup.wd3.myworkdayjobs.com/Careers" })) as NotFound;
    expect(r).toMatchObject({ notFound: true, system: "workday" });
    expect(r.url).toContain("myworkdayjobs.com");
    expect(t.seen).toEqual([]);
  });

  test("(b) the company's domain is the board id on Ashby, and the name's own board is found", async () => {
    const t = setup(
      [[/api\.ashbyhq\.com\/posting-api\/job-board\/acme-widgets\.test$/, () => ashbyJobs("About Acme Widgets.", "Prague, Czechia", "Remote")]],
      "https://www.acme-widgets.test/",
    );
    const r = (await t.resolve({ name: "Acme Widgets s.r.o." })) as Found;
    expect(r).toMatchObject({ feed: "ashby", slug: "acme-widgets.test", open: 2, how: "the company's domain on Ashby" });
  });

  test("(b) a board by name counts when its own name matches, legal forms and case aside", async () => {
    const t = setup([
      [/boards\/acmewidgets\/jobs/, () => ghJobs("Prague, Czechia")],
      [/boards\/acmewidgets$/, () => jsonOf({ name: "ACME WIDGETS Inc." })],
    ]);
    const r = (await t.resolve({ name: "Acme Widgets" })) as Found;
    expect(r).toMatchObject({ feed: "greenhouse", slug: "acmewidgets", how: "the name on Greenhouse" });
  });

  test("(b) guard: a slug that answers with another company's board is rejected", async () => {
    const t = setup([
      [/boards\/acmewidgets\/jobs/, () => ghJobs("Prague, Czechia")],
      [/boards\/acmewidgets$/, () => jsonOf({ name: "Acme Rocket Club" })],
      // A system that names nobody: its job texts must mention the company.
      [/api\.lever\.co\/v0\/postings\/acmewidgets/, () => jsonOf([{ id: "l1", text: "Cook", hostedUrl: "https://jobs.lever.co/acmewidgets/l1", descriptionPlain: "We are a bakery.", categories: { location: "Prague" } }])],
    ]);
    const r = (await t.resolve({ name: "Acme Widgets" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried.join("|")).toContain('belongs to "Acme Rocket Club"');
    expect(r.tried.join("|")).toContain("another company");
  });

  test("(b) a nameless board is accepted when its texts name the company", async () => {
    const t = setup([[/api\.lever\.co\/v0\/postings\/acmewidgets/, () => jsonOf([{ id: "l1", text: "Cook", hostedUrl: "https://jobs.lever.co/acmewidgets/l1", descriptionPlain: "Join Acme Widgets today.", categories: { location: "Prague" } }])]]);
    const r = (await t.resolve({ name: "Acme Widgets" })) as Found;
    expect(r).toMatchObject({ feed: "lever", slug: "acmewidgets", boardName: "" });
  });

  test("(c) the careers page: an embedded system is found and read", async () => {
    const t = setup(
      [
        [/example\.test\/robots\.txt/, () => new Response("User-agent: *\nDisallow: /private/")],
        [/example\.test\/careers$/, () => page(`<html><script src="https://boards.greenhouse.io/embed/job_board/js?for=zzbeta"></script></html>`)],
        [/boards\/zzbeta\/jobs/, () => ghJobs("Prague, Czechia")],
        [/boards\/zzbeta$/, () => jsonOf({ name: "Totally Different Name" })],
      ],
      "https://example.test",
      "zeta corp",
    );
    // The page's own board counts even though its name differs: it was reached from the company's page.
    const r = (await t.resolve({ name: "Zeta Corp" })) as Found;
    expect(r).toMatchObject({ feed: "greenhouse", slug: "zzbeta", how: "its careers page" });
  });

  test("(c) a link to the careers page itself is the page read, once", async () => {
    const t = setup([
      [/robots\.txt/, () => new Response("", { status: 404 })],
      [/jobs-page$/, () => page(`<a href="https://jobs.lever.co/zzbeta">Jobs</a>`)],
      [/postings\/zzbeta/, () => jsonOf([{ id: "1", text: "Cook", hostedUrl: "https://jobs.lever.co/zzbeta/1", categories: { location: "Prague" } }])],
    ]);
    const r = (await t.resolve({ name: "Zeta", link: "https://example.test/jobs-page" })) as Found;
    expect(r).toMatchObject({ feed: "lever", slug: "zzbeta", how: "its careers page" });
    expect(t.seen.filter((u) => u.endsWith("/jobs-page"))).toHaveLength(1);
  });

  test("(c) a careers page that uses Workday is recognised, with its address", async () => {
    const t = setup(
      [
        [/robots\.txt/, () => new Response("", { status: 404 })],
        [/example\.test\/careers$/, () => page(`<a href="https://zeta.wd5.myworkdayjobs.com/External">Apply</a>`)],
      ],
      "https://example.test",
      "zeta corp",
    );
    const r = (await t.resolve({ name: "Zeta Corp" })) as NotFound;
    expect(r).toMatchObject({ notFound: true, system: "workday", url: "https://zeta.wd5.myworkdayjobs.com/External" });
  });

  test("(c) robots.txt that forbids the page keeps it unread, and says so", async () => {
    const t = setup(
      [
        [/robots\.txt/, () => new Response("User-agent: *\nDisallow: /")],
        [/example\.test\/(careers|jobs)/, () => page(`<a href="https://jobs.lever.co/zzbeta">Jobs</a>`)],
      ],
      "https://example.test",
      "zeta corp",
    );
    const r = (await t.resolve({ name: "Zeta Corp" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried.join("|")).toContain("robots.txt asks not to be read");
    expect(t.seen.some((u) => /example\.test\/careers$/.test(u))).toBe(false);
  });

  test("nothing found lists what was tried", async () => {
    const t = setup([]);
    const r = (await t.resolve({ name: "Zeta Corp" })) as NotFound;
    expect(r.notFound).toBe(true);
    expect(r.tried).toContain('Greenhouse "zetacorp"'.replace("zetacorp", "zeta"));
  });
});

describe("what is kept and the pace", () => {
  test("a second ask within 30 days sends nothing; after 30 days it asks again", async () => {
    const db = openDb(":memory:");
    const n = net([[/api\.lever\.co\/v0\/postings\/zeta$/, () => jsonOf([{ id: "1", text: "Zeta engineer", hostedUrl: "https://jobs.lever.co/zeta/1", descriptionPlain: "Zeta builds things", categories: { location: "Prague" } }])]]);
    let day = new Date("2026-11-30T10:00:00Z");
    const resolve = createResolver({ db, fetch: n.fetch, clock: clockAt(), now: () => day });
    const first = await resolve({ name: "Zeta" });
    const asked = n.seen.length;
    expect(asked).toBeGreaterThan(0);
    expect(await resolve({ name: "Zeta" })).toEqual(first);
    expect(n.seen.length).toBe(asked);
    // The board's answer is kept per (system, slug), for another company that tries the same slug.
    expect((db.query("SELECT COUNT(*) AS n FROM board_probes").get() as { n: number }).n).toBeGreaterThan(0);
    expect((db.query("SELECT COUNT(*) AS n FROM company_resolutions").get() as { n: number }).n).toBe(1);
    day = new Date("2026-12-31T10:00:00Z");
    await resolve({ name: "Zeta" });
    expect(n.seen.length).toBeGreaterThan(asked);
  });

  test("a not-found answer is kept too, but an unanswered service is not", async () => {
    const db = openDb(":memory:");
    let broken = true;
    const seen: string[] = [];
    const fetch: Fetch = async (url) => (seen.push(url), broken && /ashbyhq/.test(url) ? new Response("busy", { status: 503 }) : new Response("no", { status: 404 }));
    const resolve = createResolver({ db, fetch, clock: clockAt(), now: () => new Date("2026-11-30T10:00:00Z") });
    const r = (await resolve({ name: "Zeta" })) as NotFound;
    expect(r.incomplete).toBe(true);
    expect((db.query("SELECT COUNT(*) AS n FROM company_resolutions").get() as { n: number }).n).toBe(0);
    broken = false;
    const again = (await resolve({ name: "Zeta" })) as NotFound;
    expect(again.incomplete).toBeUndefined();
    expect((db.query("SELECT COUNT(*) AS n FROM company_resolutions").get() as { n: number }).n).toBe(1);
  });

  test("at most one outside request every two seconds to one site, other sites side by side", async () => {
    const t = setup([], "https://example.test", "zeta corp");
    await t.resolve({ name: "Zeta Corp" });
    expect(t.times.length).toBeGreaterThan(10);
    const last = new Map<string, number>();
    for (const h of t.hits) {
      const site = siteOf(h.url);
      if (last.has(site)) expect(h.t - (last.get(site) as number)).toBeGreaterThanOrEqual(GAP_MS);
      last.set(site, h.t);
    }
    // Six hiring systems were asked, and a round of guesses went out together (the site is looked for first, so the round is not the first request).
    expect(new Set(t.hits.map((h) => siteOf(h.url))).size).toBeGreaterThanOrEqual(5);
    const together = new Map<number, number>();
    for (const h of t.hits) together.set(h.t, (together.get(h.t) ?? 0) + 1);
    expect(Math.max(...together.values())).toBeGreaterThanOrEqual(5);
  });
});

describe("the API", () => {
  const apiSetup = () => {
    const db = openDb(":memory:");
    const n = net([
      [/boards\/madeup\/jobs/, () => ghJobs("Prague, Czechia", "Brno, Czechia")],
      [/boards\/madeup$/, () => jsonOf({ name: "Madeup" })],
    ]);
    const http: Http = {
      async getJson(url) {
        const r = n.fetch(url) as Promise<Response>;
        const res = await r;
        if (!res.ok) throw new HttpError(res.status, url);
        return { json: await res.json() };
      },
    };
    const app = createApp(db, "/nonexistent", { http, resolveFetch: n.fetch, resolveClock: clockAt() });
    const post = (path: string, body: unknown) => app(new Request(`http://x${path}`, { method: "POST", body: JSON.stringify(body) }));
    return { db, app, post, seen: n.seen };
  };

  test("resolve returns the result and follows nothing", async () => {
    const { db, post } = apiSetup();
    const before = (db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n;
    const res = await post("/api/companies/resolve", { name: "Madeup", link: "https://boards.greenhouse.io/madeup" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ feed: "greenhouse", slug: "madeup", open: 2, inCountry: 2 });
    expect((db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBe(before);
  });

  test("an address in the name field is taken as the link; an empty ask is a 400", async () => {
    const { post } = apiSetup();
    const res = await post("/api/companies/resolve", { name: "https://boards.greenhouse.io/madeup" });
    expect(await res.json()).toMatchObject({ slug: "madeup", how: "its link" });
    expect((await post("/api/companies/resolve", { name: " " })).status).toBe(400);
  });

  test("without a network the resolver says so", async () => {
    const app = createApp(openDb(":memory:"), "/nonexistent", {});
    const res = await app(new Request("http://x/api/companies/resolve", { method: "POST", body: JSON.stringify({ name: "Madeup" }) }));
    expect(res.status).toBe(503);
  });

  test("following a result is one call, and the board is read in the background", async () => {
    const { db, app, post } = apiSetup();
    const res = await post("/api/companies", { name: "Madeup", feed: "greenhouse", slug: "madeup" });
    const body = (await res.json()) as { found: boolean; reading: boolean; note: string };
    expect(body).toMatchObject({ found: true, reading: true });
    expect(body.note).toContain("read now");
    await app.reading();
    const c = db.query("SELECT last_ok FROM companies WHERE slug = 'madeup'").get() as { last_ok: string | null };
    expect(c.last_ok).not.toBeNull();
    expect((db.query("SELECT COUNT(*) AS n FROM postings WHERE source = 'madeup'").get() as { n: number }).n).toBe(2);
    expect((await post("/api/companies", { name: "Madeup", feed: "nowhere", slug: "x" })).status).toBe(400);
  });
});
