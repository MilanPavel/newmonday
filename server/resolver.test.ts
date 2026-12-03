import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { HttpError, type Http } from "./feeds/types.ts";
import { asLink, createResolver, GAP_MS, spot, spotInPage, variants, type Found, type NotFound } from "./resolver.ts";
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
    // Six hiring systems were asked, and the first round of guesses went out together.
    expect(new Set(t.hits.map((h) => siteOf(h.url))).size).toBeGreaterThanOrEqual(5);
    expect(t.hits.filter((h) => h.t === t.hits[0]?.t).length).toBeGreaterThanOrEqual(5);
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
