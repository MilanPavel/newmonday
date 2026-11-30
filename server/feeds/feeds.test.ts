import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createApp } from "../app.ts";
import { openDb } from "../db.ts";
import { ADAPTERS, adapterOf, day } from "./adapters.ts";
import { DEFAULT_HOME, resolveHome, SCOPE_CLASSES, scopeSql } from "./home.ts";
import { createHttp, USER_AGENT } from "./http.ts";
import { follow, ingest } from "./ingest.ts";
import { kids, parseXml, textOf, XmlError } from "./xml.ts";
import { classify, readPlaces, remoteScope, type PlaceClass } from "./places.ts";
import { prescore } from "./prescore.ts";
import { dedupKey, markMissing, reclassifyAll, seedCompanies, syncHome, upsertPosting, validatorStore } from "./store.ts";
import { HttpError, type FeedId, type FeedPosting, type Http, type RequestOutcome } from "./types.ts";

const xmlFixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), "utf8");

/** An Http that answers text requests from XML by URL part, and 404s the rest. */
function fakeText(routes: Record<string, string>, seen: string[] = []): Http {
  return {
    async getJson(url) {
      throw new HttpError(404, url);
    },
    async getText(url) {
      seen.push(url);
      const hit = Object.keys(routes).find((k) => url.includes(k));
      if (hit === undefined) throw new HttpError(404, url);
      return { text: routes[hit] as string };
    },
  };
}

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

/** An Http that answers from fixtures by URL part, and 404s the rest. Never touches the network. */
function fake(routes: Record<string, unknown>, seen: string[] = []): Http {
  return {
    async getJson(url) {
      seen.push(url);
      const hit = Object.keys(routes).find((k) => url.includes(k));
      if (hit === undefined) throw new HttpError(404, url);
      return { json: routes[hit] };
    },
  };
}

const co = { name: "Acme", slug: "acme" };
const run = (feed: FeedId, routes: Record<string, unknown>, c: typeof co | undefined = co) => adapterOf(feed).fetch(c, fake(routes));
const home = { cc: DEFAULT_HOME.cc, lat: DEFAULT_HOME.lat, lon: DEFAULT_HOME.lon };
const classOf = (text: string, remote: boolean | null = null, extra: { scopeHint?: string[]; ccHint?: string | null } = {}) => {
  const { places } = readPlaces({ text, remote });
  return classify({ text, places, remote, scopeHint: extra.scopeHint ?? [], ccHint: extra.ccHint ?? null }, home);
};

describe("adapters, on fixtures", () => {
  test("greenhouse", async () => {
    const r = await run("greenhouse", { "boards/acme/jobs": fixture("greenhouse-wolt") });
    expect(r.postings).toHaveLength(3);
    expect(r.postings[0]).toMatchObject({ feed: "greenhouse", company: "Acme", place: { text: "Brno, Czechia; Prague, Czechia; Warsaw, Poland", remote: null } });
    expect(r.postings[0]?.url).toStartWith("https://job-boards.greenhouse.io/wolt/jobs/");
    expect(r.postings[0]?.postedAt).toMatch(/^\d{4}-\d\d-\d\d$/);
  });

  test("lever: workplace type, all locations, country", async () => {
    const r = await run("lever", { "postings/acme": fixture("lever-spotify") });
    expect(r.postings[0]?.place).toMatchObject({ text: "New York, NY; San Francisco, CA", remote: true, ccHint: "US" });
    expect(r.postings[1]?.place.remote).toBe(false);
    const p = await run("lever", { "postings/acme": fixture("lever-ataccama") });
    expect(p.postings.some((x) => x.place.text === "Prague, Czechia")).toBe(true);
  });

  test("lever answers 404 for an unknown company", async () => {
    await expect(run("lever", {})).rejects.toBeInstanceOf(HttpError);
  });

  test("ashby: unlisted postings are left out, secondary locations joined", async () => {
    const d = fixture("ashby-notion") as { jobs: { isListed: boolean; title: string }[] };
    const r = await run("ashby", { "job-board/acme": d });
    expect(r.postings.length).toBe(d.jobs.filter((j) => j.isListed !== false).length);
    expect(r.postings.find((p) => p.place.text.includes(";"))).toBeTruthy();
    expect(r.postings.find((p) => p.place.remote === true)?.place.ccHint).toBe("US");
  });

  test("smartrecruiters: pages of 100 until all are read, structured coordinates", async () => {
    const page = fixture("smartrecruiters-abbvie") as { content: unknown[]; totalFound: number };
    const urls: string[] = [];
    const big = { ...page, totalFound: 150 };
    const r = await adapterOf("smartrecruiters").fetch(co, fake({ "offset=0": big, "offset=100": { ...big, content: page.content.slice(0, 1) } }, urls));
    expect(urls.map((u) => u.split("?")[1])).toEqual(["limit=100&offset=0", "limit=100&offset=100"]);
    expect(r.postings).toHaveLength(4);
    expect(r.truncated).toBe(false);
    expect(r.postings[0]?.place.structured?.[0]).toMatchObject({ city: "Prague", cc: "CZ", lat: 50.0755381 });
    expect(r.postings[0]?.url).toBe("https://jobs.smartrecruiters.com/acme/3743990017120306");
  });

  test("smartrecruiters stops at its page cap and says so", async () => {
    const page = fixture("smartrecruiters-abbvie") as { totalFound: number };
    const r = await adapterOf("smartrecruiters").fetch(co, fake({ "limit=100": { ...page, totalFound: 900 } }), { maxPages: 2 });
    expect(r.truncated).toBe(true);
  });

  test("workable: structured locations, remote from telecommuting", async () => {
    const r = await run("workable", { "accounts/acme": fixture("workable-huggingface") });
    expect(r.postings[0]).toMatchObject({ company: "Hugging Face", place: { remote: true, structured: [{ city: "Paris", cc: "FR" }], hintText: expect.stringContaining("EMEA") } });
  });

  test("personio: office, text from the description sections, no second fetch", async () => {
    const seen: string[] = [];
    const r = await adapterOf("personio").fetch(co, fakeText({ "acme.jobs.personio.com/xml": xmlFixture("personio-personio") }, seen));
    expect(seen).toEqual(["https://acme.jobs.personio.com/xml"]);
    expect(r.postings.map((p) => p.feedId)).toEqual(["2908467", "2885178", "2884392"]);
    const [dev, bdr] = r.postings;
    expect(dev).toMatchObject({ feed: "personio", company: "Acme", title: "Software Developer", url: "https://acme.jobs.personio.com/job/2908467", postedAt: "2026-11-26", place: { text: "Munich; Berlin", remote: null } });
    expect(bdr?.place.text).toBe("Berlin");
    expect(bdr?.text).toContain("Department: Go to Market");
    expect(bdr?.text).toContain("Schedule: full-time");
    expect(bdr?.text).toContain("The Role: How you'll make an impact at Personio");
    expect(bdr?.text).toContain("- Experience in Salesforce is a plus");
    expect(bdr?.text).toContain("fluency in German & English");
    expect(bdr?.text).not.toMatch(/<|&amp;|CDATA/);
  });

  test("personio: an older account is on .de; a company on neither is the 404", async () => {
    const seen: string[] = [];
    const r = await adapterOf("personio").fetch(co, fakeText({ "acme.jobs.personio.de/xml": xmlFixture("personio-personio") }, seen));
    expect(seen).toEqual(["https://acme.jobs.personio.com/xml", "https://acme.jobs.personio.de/xml"]);
    expect(r.postings[0]?.url).toBe("https://acme.jobs.personio.de/job/2908467");
    await expect(adapterOf("personio").fetch(co, fakeText({}))).rejects.toMatchObject({ status: 404 });
  });

  test("personio: an empty feed, malformed XML and a feed that is not Personio's", async () => {
    const p = (xml: string) => adapterOf("personio").fetch(co, fakeText({ "personio.com": xml }));
    expect((await p('<?xml version="1.0"?>\n<workzag-jobs></workzag-jobs>')).postings).toEqual([]);
    expect((await p("<workzag-jobs/>")).postings).toEqual([]);
    await expect(p("<workzag-jobs><position><id>1</id>")).rejects.toBeInstanceOf(XmlError);
    await expect(p("<html><body>Sorry</body></html>")).rejects.toThrow("not a Personio feed");
    await expect(p("")).rejects.toBeInstanceOf(XmlError);
  });

  test("personio: a position with no id or no name is left out, a missing office and repeated ones are fine", async () => {
    const xml = `<workzag-jobs>
      <position><name>No id</name></position>
      <position><id>5</id></position>
      <position><id>6</id><name>Analyst</name><office>Brno</office><additionalOffices><office>Brno</office><office>Prague</office></additionalOffices>
        <jobDescriptions><jobDescription><name>A &amp; B</name><value>one &lt;b&gt;</value></jobDescription><jobDescription><name>Two</name><value><![CDATA[<p>two</p>]]></value></jobDescription></jobDescriptions></position>
      <position><id>7</id><name>Clerk</name></position>
    </workzag-jobs>`;
    const r = await adapterOf("personio").fetch(co, fakeText({ "personio.com": xml }));
    expect(r.postings.map((x) => x.feedId)).toEqual(["6", "7"]);
    expect(r.postings[0]?.place.text).toBe("Brno; Prague");
    expect(r.postings[0]?.text).toContain("A & B");
    expect(r.postings[1]?.place.text).toBe("");
    expect(r.postings[1]?.text).toBeUndefined();
  });

  test("personio: a 304 keeps what we hold", async () => {
    const http: Http = { getJson: async () => ({ notModified: true }), getText: async () => ({ notModified: true }) };
    expect(await adapterOf("personio").fetch(co, http)).toEqual({ postings: [], notModified: true });
  });

  test("personio: follow a company finds it, as XML", async () => {
    const db = openDb(":memory:");
    const r = await follow(db, fakeText({ "pure-storage.jobs.personio.com/xml": xmlFixture("personio-personio") }), "Pure Storage");
    expect(r.company).toMatchObject({ feed: "personio", slug: "pure-storage" });
    expect(r.steps[0]?.text).toContain("public XML feed");
    expect(count(db, "feed = 'personio'")).toBe(3);
  });

  test("remotive, remoteok (skips the legal notice)", async () => {
    const a = await run("remotive", { "remotive.com": fixture("remotive") }, undefined);
    expect(a.postings).toHaveLength(3);
    expect(a.postings.every((p) => p.place.remote === true)).toBe(true);
    const b = await run("remoteok", { "remoteok.com": fixture("remoteok") }, undefined);
    expect(b.postings).toHaveLength(3);
    expect(b.postings.every((p) => p.title && p.url.toLowerCase().startsWith("https://remoteok"))).toBe(true);
  });

  test("arbeitnow follows the next link", async () => {
    const urls: string[] = [];
    const r = await adapterOf("arbeitnow").fetch(undefined, fake({ "page=1": fixture("arbeitnow-1"), "page=2": fixture("arbeitnow-2") }, urls));
    expect(urls).toHaveLength(2);
    expect(r.postings).toHaveLength(4);
    expect(r.truncated).toBe(false);
    expect(r.postings.find((p) => p.place.remote)?.place.ccHint).toBeNull();
    expect(r.postings.find((p) => !p.place.remote)?.place.ccHint).toBe("DE");
  });

  test("himalayas pages by cursor, not offset", async () => {
    const urls: string[] = [];
    const r = await adapterOf("himalayas").fetch(undefined, fake({ "cursor=CUR1": fixture("himalayas-1"), "jobs/api": fixture("himalayas-0") }, urls));
    expect(urls[0]).not.toContain("cursor");
    expect(urls[1]).toContain("cursor=CUR1");
    expect(urls.some((u) => u.includes("offset"))).toBe(false);
    expect(r.postings).toHaveLength(4);
    expect(r.truncated).toBe(false);
  });

  test("himalayas stops at the page cap", async () => {
    const r = await adapterOf("himalayas").fetch(undefined, fake({ "jobs/api": fixture("himalayas-0") }), { maxPages: 2 });
    expect(r.truncated).toBe(true);
    expect(r.postings).toHaveLength(6);
  });

  test("a 304 is passed on, not read", async () => {
    const http: Http = { getJson: async () => ({ notModified: true }) };
    expect(await adapterOf("greenhouse").fetch(co, http)).toEqual({ postings: [], notModified: true });
  });

  test("dates", () => {
    expect(day(1792767640768)).toBe("2026-10-23");
    expect(day(1795946121)).toBe("2026-11-29");
    expect(day("2026-11-25T20:53:40.125+00:00")).toBe("2026-11-25");
    expect(day("soon")).toBeNull();
  });

  test("there is one adapter per feed", () => {
    expect(ADAPTERS.map((a) => a.feed).sort()).toEqual(["arbeitnow", "ashby", "greenhouse", "himalayas", "hn", "lever", "personio", "remoteok", "remotive", "smartrecruiters", "workable"]);
  });
});

describe("the small XML reader", () => {
  test("elements, text, CDATA, references, comments, prolog and attributes", () => {
    const root = parseXml('\ufeff<?xml version="1.0"?><!DOCTYPE a><!-- c --><a x="1 > 0"><b>x &amp; y &#233; &#x41; &lt;</b><c><![CDATA[<p>&amp;</p>]]></c><d/><b>second</b></a>');
    expect(root.name).toBe("a");
    expect(kids(root, "b").map((n) => n.text)).toEqual(["x & y é A <", "second"]);
    expect(textOf(root, "c")).toBe("<p>&amp;</p>");
    expect(textOf(root, "d")).toBe("");
    expect(textOf(root, "missing")).toBe("");
  });

  test("not well formed is an error", () => {
    for (const bad of ["", "text", "<a>", "<a></b>", "<a><b></a></b>", "<a/><b/>", "<a><!-- x </a>", "<a><![CDATA[x</a>", "<a", "</a>", "<a>< b></a>"]) {
      expect(() => parseXml(bad), bad).toThrow(XmlError);
    }
  });
});

describe("polite fetching", () => {
  const ok = () => Response.json({ ok: true });

  test("sends the generic User-Agent and no one else's details", async () => {
    let headers: Headers | undefined;
    const http = createHttp({ fetch: (async (_u, init) => ((headers = new Headers(init?.headers)), ok())) });
    await http.getJson("https://x.test/a");
    expect(headers?.get("user-agent")).toBe(USER_AGENT);
    expect(USER_AGENT).toBe("job-feed-check/0.1");
  });

  test("at most 4 requests at once", async () => {
    let now = 0;
    let peak = 0;
    const http = createHttp({
      fetch: (async () => {
        peak = Math.max(peak, ++now);
        await new Promise((r) => setTimeout(r, 5));
        now--;
        return ok();
      }),
    });
    await Promise.all(Array.from({ length: 12 }, (_, i) => http.getJson(`https://x.test/${i}`)));
    expect(peak).toBe(4);
  });

  test("backs off on 429 and honours Retry-After", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const http = createHttp({
      sleep: async (ms) => void sleeps.push(ms),
      fetch: (async () => (++calls <= 2 ? new Response("slow down", { status: 429, headers: calls === 1 ? { "retry-after": "7" } : {} }) : ok())),
    });
    expect(await http.getJson("https://x.test/a")).toEqual({ json: { ok: true } });
    expect(sleeps).toEqual([7000, 4000]);
  });

  test("gives up after its retries and says which status", async () => {
    const http = createHttp({ sleep: async () => undefined, retries: 1, fetch: (async () => new Response("", { status: 429 })) });
    await expect(http.getJson("https://x.test/a")).rejects.toMatchObject({ status: 429 });
  });

  test("reports how each request ended: the last status, the retries, the time, a 304, a failure", async () => {
    const db = openDb(":memory:");
    const seen: RequestOutcome[] = [];
    let calls = 0;
    const http = createHttp({
      validators: validatorStore(db),
      sleep: async () => undefined,
      retries: 2,
      fetch: (async (u) => {
        const url = String(u);
        if (url.endsWith("/gone")) return new Response("", { status: 404 });
        if (url.endsWith("/busy")) return new Response("", { status: 503 });
        return ++calls === 3 ? new Response(null, { status: 304 }) : calls === 1 ? new Response("", { status: 429 }) : Response.json({ ok: true }, { headers: { etag: '"a"' } });
      }),
    });
    const report = (o: RequestOutcome) => void seen.push(o);
    await http.getJson("https://x.test/a", { conditional: true, report });
    await http.getJson("https://x.test/a", { conditional: true, report });
    await expect(http.getJson("https://x.test/gone", { report })).rejects.toMatchObject({ status: 404 });
    await expect(http.getJson("https://x.test/busy", { report })).rejects.toMatchObject({ status: 503 });
    expect(seen.map((o) => [o.url.slice(14), o.status, o.retries, o.notModified])).toEqual([
      ["/a", 200, 1, false],
      ["/a", 304, 0, true],
      ["/gone", 404, 0, false],
      ["/busy", 503, 2, false],
    ]);
    expect(seen.every((o) => Number.isInteger(o.ms) && o.ms >= 0)).toBe(true);
  });

  test("a request that never got an answer is reported with status 0", async () => {
    const seen: RequestOutcome[] = [];
    const http = createHttp({ fetch: (async () => { throw new Error("offline"); }) });
    await expect(http.getJson("https://x.test/a", { report: (o) => void seen.push(o) })).rejects.toThrow("offline");
    expect(seen).toMatchObject([{ status: 0, retries: 0, notModified: false }]);
  });

  test("conditional requests: keeps the validators, sends them, hears 304", async () => {
    const db = openDb(":memory:");
    const sent: (string | null)[] = [];
    let calls = 0;
    const http = createHttp({
      validators: validatorStore(db),
      fetch: (async (_u, init) => {
        sent.push(new Headers(init?.headers).get("if-none-match"));
        return ++calls === 1 ? Response.json({ a: 1 }, { headers: { etag: 'W/"abc"' } }) : new Response(null, { status: 304 });
      }),
    });
    expect(await http.getJson("https://x.test/a", { conditional: true })).toEqual({ json: { a: 1 } });
    expect(await http.getJson("https://x.test/a", { conditional: true })).toEqual({ notModified: true });
    expect(sent).toEqual([null, 'W/"abc"']);
  });

  test("a text request is as polite: User-Agent, validators, 304, back-off", async () => {
    const db = openDb(":memory:");
    const sent: (string | null)[] = [];
    const sleeps: number[] = [];
    let calls = 0;
    let ua: string | null = null;
    const http = createHttp({
      validators: validatorStore(db),
      sleep: async (ms) => void sleeps.push(ms),
      fetch: (async (_u, init) => {
        const h = new Headers(init?.headers);
        ua = h.get("user-agent");
        sent.push(h.get("if-none-match"));
        if (++calls === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "3" } });
        return calls === 2 ? new Response("<a/>", { headers: { etag: '"x1"' } }) : new Response(null, { status: 304 });
      }),
    });
    expect(await http.getText?.("https://x.test/xml", { conditional: true })).toEqual({ text: "<a/>" });
    expect(await http.getText?.("https://x.test/xml", { conditional: true })).toEqual({ notModified: true });
    expect(sent).toEqual([null, null, '"x1"']);
    expect(sleeps).toEqual([3000]);
    expect(ua as string | null).toBe(USER_AGENT);
    expect(http.known?.("https://x.test/xml")).toBe(true);
  });

  test("a request that does not conditional never sends validators", async () => {
    let sent: string | null = "x";
    const http = createHttp({ validators: validatorStore(openDb(":memory:")), fetch: (async (_u, init) => ((sent = new Headers(init?.headers).get("if-none-match")), ok())) });
    await http.getJson("https://x.test/a");
    expect(sent).toBeNull();
  });
});

describe("places", () => {
  test("the feed's structured fields come first", () => {
    const sr = readPlaces({ text: "Nowhere, Atlantis", remote: false, structured: [{ city: "Brno", cc: "CZ", lat: 49.2, lon: 16.6 }] });
    expect(sr.places).toEqual([{ city: "Brno", cc: "CZ", lat: 49.2, lon: 16.6 }]);
    const wk = readPlaces({ text: "", remote: false, structured: [{ city: "Paris", cc: "FR" }] });
    expect(wk.places[0]).toMatchObject({ city: "Paris", cc: "FR" });
    expect(wk.places[0]?.lat).toBeCloseTo(48.85, 0);
  });

  test("the gazetteer reads a city, a Czech name and a city with a country", () => {
    expect(classOf("Prague, Czechia").cls).toBe("near");
    expect(classOf("Praha").cls).toBe("near");
    expect(classOf("Brno").label).toStartWith("Brno · ");
    expect(classOf("Brno").cls).toBe("cz");
    expect(classOf("Berlin, Germany").cls).toBe("eu");
    expect(classOf("Seattle, Washington, United States").cls).toBe("world");
  });

  test("several cities: the nearest decides", () => {
    expect(classOf("Brno, Czechia; Prague, Czechia; Warsaw, Poland")).toEqual({ cls: "near", label: expect.stringContaining("Prague") });
    expect(classOf("San Francisco, CA | New York City, NY | Seattle, WA").cls).toBe("world");
    expect(classOf("Cardiff, London or Remote (UK)").cls).toBe("eu");
  });

  test("region only: Europe is Europe, North America is elsewhere", () => {
    expect(classOf("Europe")).toEqual({ cls: "eu", label: "Europe" });
    expect(classOf("EMEA").cls).toBe("eu");
    expect(classOf("North America").cls).toBe("world");
    expect(readPlaces({ text: "Europe", remote: null }).unread).toEqual([]);
  });

  test("home based: remote wording, with the region read as who may apply", () => {
    expect(classOf("Home based - Worldwide")).toEqual({ cls: "rok", label: "Remote · worldwide" });
    expect(classOf("Home based - EMEA").cls).toBe("rok");
    expect(classOf("Home Based - Americas").cls).toBe("rno");
    expect(readPlaces({ text: "Home based - EMEA", remote: null }).unread).toEqual([]);
  });

  test("country-state-city codes, and Georgia the state and the country", () => {
    expect(readPlaces({ text: "US-WA-Bellevue", remote: null }).places[0]).toMatchObject({ city: "Bellevue", cc: "US" });
    expect(readPlaces({ text: "Atlanta, Georgia", remote: null }).places[0]).toMatchObject({ city: "Atlanta", cc: "US" });
    expect(readPlaces({ text: "Tbilisi, Georgia", remote: null }).places[0]).toMatchObject({ city: "Tbilisi", cc: "GE" });
  });

  test("how you work is not where: Hybrid is ignored, a place that cannot be read is kept as it is", () => {
    const a = readPlaces({ text: "Hybrid", remote: null });
    expect(a).toEqual({ places: [], unread: [] });
    expect(classOf("Hybrid").cls).toBe("unk");
    expect(readPlaces({ text: "Maslak; Hybrid", remote: null }).unread).toEqual(["Maslak"]);
    expect(classOf("Maslak").cls).toBe("unk");
  });

  test("accents, office and only suffixes, German country names, Washington D.C.", () => {
    expect(readPlaces({ text: "Zurich", remote: null }).places[0]).toMatchObject({ city: "Zürich", cc: "CH" });
    expect(readPlaces({ text: "Munich Office", remote: null }).places[0]).toMatchObject({ cc: "DE" });
    expect(readPlaces({ text: "München, Bavaria", remote: null }).places[0]).toMatchObject({ cc: "DE" });
    expect(readPlaces({ text: "Baden, Aargau, Schweiz", remote: null }).unread).toEqual([]);
    expect(readPlaces({ text: "Canada Only", remote: null }).places[0]).toMatchObject({ cc: "CA" });
    expect(readPlaces({ text: "Washington D.C.", remote: null }).places[0]).toMatchObject({ cc: "US" });
  });

  test("remote scope from the wording", () => {
    expect(remoteScope("Europe, EMEA, Germany, European timezones")).toEqual(expect.arrayContaining(["EU", "DE"]));
    expect(remoteScope("US Only")).toEqual(["US"]);
    expect(remoteScope("Worldwide")).toEqual(["WORLD"]);
  });
});

describe("classes", () => {
  test("near is within 30 km", () => {
    const p = (lat: number, lon: number) => classify({ text: "x", places: [{ city: "X", cc: "CZ", lat, lon }], remote: false, scopeHint: [], ccHint: null }, home).cls;
    expect(p(50.1, 14.5)).toBe("near");
    expect(p(49.7, 14.4)).toBe("cz"); // about 40 km south
  });

  test("the label of a remote posting names the limit, or says there is none or that it is not stated; never a bare only", () => {
    expect(classOf("Remote, Brazil", true).label).toBe("Remote · Brazil only");
    expect(classOf("Remote", true, { scopeHint: ["US"] }).label).toBe("Remote · US only");
    expect(classOf("Remote", true, { scopeHint: ["US", "BR"] }).label).toBe("Remote · Brazil/US only");
    expect(classOf("Remote", true, { scopeHint: ["XX"] }).label).toBe("Remote · another region only");
    expect(classOf("Remote", true, { scopeHint: ["GB", "US", "BR", "CA", "MX"] }).label).toBe("Remote · Brazil/Canada/Mexico +2 only");
    expect(classOf("Remote, worldwide", true)).toEqual({ cls: "rok", label: "Remote · worldwide" });
    expect(classOf("Remote", true)).toEqual({ cls: "run", label: "Remote · region not stated" });
    expect(classOf("Remote, Czechia", true)).toEqual({ cls: "rok", label: "Remote · Czech Republic only" });
    for (const t of ["Remote", "Remote, Brazil", "Remote, US", "Remote, LATAM"]) expect(classOf(t, true).label).not.toMatch(/·\s+only|who can apply|\?/);
  });

  test("remote: open to the home country (rok), who may apply unclear (run), not open (rno)", () => {
    expect(classOf("Remote", true, { scopeHint: ["WORLD"] }).cls).toBe("rok");
    expect(classOf("Remote, Czech Republic", true).cls).toBe("rok");
    expect(classOf("Remote", true).cls).toBe("run");
    expect(classOf("US Only", true).cls).toBe("rno");
    expect(classOf("", true, { ccHint: "CZ" }).cls).toBe("rok");
  });

  test("a feed that says remote beats the office address it lists", () => {
    expect(classOf("San Francisco, California", true, { scopeHint: ["WORLD"] }).cls).toBe("rok");
  });

  test("a country hint stands for a place the text does not give", () => {
    expect(classOf("", false, { ccHint: "DE" }).cls).toBe("eu");
    expect(classOf("", false, { ccHint: "CZ" }).cls).toBe("cz");
  });

  test("the classes are relative to the home", () => {
    const berlin = { cc: "DE", lat: 52.52, lon: 13.405 };
    const { places } = readPlaces({ text: "Prague, Czechia", remote: false });
    expect(classify({ text: "x", places, remote: false, scopeHint: [], ccHint: null }, berlin).cls).toBe("eu");
    const { places: de } = readPlaces({ text: "Munich, Germany", remote: false });
    expect(classify({ text: "x", places: de, remote: false, scopeHint: [], ccHint: null }, berlin).cls).toBe("cz");
    expect(classify({ text: "Remote, Germany", places: [], remote: true, scopeHint: [], ccHint: null }, berlin).cls).toBe("rok");
  });
});

describe("pre-score", () => {
  test("a title against the built-in kinds and the person's roles", () => {
    expect(prescore("Senior Data Platform Engineer")).toBe(97);
    expect(prescore("Junior Backend Developer")).toBe(42);
    expect(prescore("Sales Manager, Data Platform")).toBe(67);
    expect(prescore("Abuse Investigator")).toBe(0);
    expect(prescore("Nurse", ["nurse"])).toBe(88);
    expect(prescore("Senior Data Engineer", ["nurse"])).toBe(0);
  });
});

const posting = (o: Partial<FeedPosting> & { feedId: string }): FeedPosting => ({
  feed: "greenhouse", company: "Acme", title: "Data Engineer", url: `https://x.test/${o.feedId}`, postedAt: "2026-11-29", place: { text: "Prague, Czechia", remote: null }, ...o,
});
const person = () => ({ ...DEFAULT_HOME, roles: [], isDefault: true });
const count = (db: ReturnType<typeof openDb>, where = "1") => (db.query(`SELECT COUNT(*) AS n FROM postings WHERE ${where}`).get() as { n: number }).n;

describe("the table of postings", () => {
  test("de-duplicates by feed id, then by company, title and place across feeds", () => {
    const db = openDb(":memory:");
    const at = "2026-11-29T10:00:00Z";
    expect(upsertPosting(db, posting({ feedId: "1" }), "acme", 1, at, person())).toBe("added");
    expect(upsertPosting(db, posting({ feedId: "1", title: "Data Engineer (updated)" }), "acme", 2, at, person())).toBe("seen");
    expect(upsertPosting(db, posting({ feed: "himalayas", feedId: "h", url: "https://h.test/1", company: "ACME", title: "Data  engineer", place: { text: "prague czechia", remote: null } }), "", 2, at, person())).toBe("added");
    expect(count(db)).toBe(2);
    // The same job as the Greenhouse one, with the title as it first was: found by the key.
    upsertPosting(db, posting({ feedId: "1", title: "Data Engineer" }), "acme", 3, at, person());
    expect(upsertPosting(db, posting({ feed: "lever", feedId: "l", url: "https://l.test/1" }), "acme", 3, at, person())).toBe("duplicate");
    expect(count(db)).toBe(2);
    expect(dedupKey("Acme, Inc.", "Data Engineer", "Prague")).toBe("acme inc|data engineer|prague");
  });

  test("first_seen stays, last_seen moves", () => {
    const db = openDb(":memory:");
    upsertPosting(db, posting({ feedId: "1" }), "acme", 1, "2026-11-01T00:00:00Z", person());
    upsertPosting(db, posting({ feedId: "1" }), "acme", 2, "2026-11-02T00:00:00Z", person());
    expect(db.query("SELECT first_seen AS f, last_seen AS l FROM postings").get()).toEqual({ f: "2026-11-01T00:00:00Z", l: "2026-11-02T00:00:00Z" });
  });

  test("missing from two reads in a row closes a posting, never deletes it; seeing it again opens it", () => {
    const db = openDb(":memory:");
    upsertPosting(db, posting({ feedId: "1" }), "acme", 1, "t1", person());
    upsertPosting(db, posting({ feedId: "2" }), "acme", 1, "t1", person());
    upsertPosting(db, posting({ feedId: "2" }), "acme", 2, "t2", person());
    expect(markMissing(db, "greenhouse", "acme", 2, "t2")).toBe(0);
    upsertPosting(db, posting({ feedId: "2" }), "acme", 3, "t3", person());
    expect(markMissing(db, "greenhouse", "acme", 3, "t3")).toBe(1);
    expect(count(db)).toBe(2);
    expect(count(db, "closed_at IS NOT NULL")).toBe(1);
    upsertPosting(db, posting({ feedId: "1" }), "acme", 4, "t4", person());
    expect(count(db, "closed_at IS NOT NULL")).toBe(0);
    expect(db.query("SELECT missed, first_seen AS f FROM postings WHERE feed_id = '1'").get()).toEqual({ missed: 0, f: "t1" });
  });

  test("the scope filter: four fixed sets of classes", () => {
    expect(SCOPE_CLASSES.near).toEqual(["near", "rok"]);
    expect(SCOPE_CLASSES.country).toEqual(["near", "rok", "cz"]);
    expect(SCOPE_CLASSES.europe).toEqual(["near", "rok", "cz", "eu"]);
    const db = openDb(":memory:");
    const places: Record<string, string> = { prague: "Prague, Czechia", brno: "Brno, Czechia", berlin: "Berlin, Germany", sf: "San Francisco, CA", nowhere: "" };
    for (const [id, text] of Object.entries(places)) upsertPosting(db, posting({ feedId: id, title: id, place: { text, remote: false } }), "acme", 1, "t", person());
    upsertPosting(db, posting({ feedId: "rw", title: "rw", place: { text: "Worldwide", remote: true } }), "acme", 1, "t", person());
    upsertPosting(db, posting({ feedId: "ru", title: "ru", place: { text: "", remote: true } }), "acme", 1, "t", person());
    const titles = (scope: keyof typeof SCOPE_CLASSES) => (db.query(`SELECT title FROM postings WHERE ${scopeSql(scope)} ORDER BY title`).all() as { title: string }[]).map((r) => r.title);
    expect(titles("near")).toEqual(["prague", "rw"]);
    expect(titles("country")).toEqual(["brno", "prague", "rw"]);
    expect(titles("europe")).toEqual(["berlin", "brno", "prague", "rw"]);
    expect(titles("anywhere")).toHaveLength(7);
  });

  test("a posting with a place string that cannot be read keeps the string, and is counted", () => {
    const db = openDb(":memory:");
    upsertPosting(db, posting({ feedId: "1", place: { text: "Maslak", remote: null } }), "acme", 1, "t", person());
    const r = db.query("SELECT scope_class AS c, place_raw AS raw, unread FROM postings").get() as { c: string; raw: string; unread: string };
    expect(r).toEqual({ c: "unk", raw: "Maslak", unread: '["Maslak"]' });
  });

  test("a label made by the old wording is made again when the app starts (the label version is in the home signature)", () => {
    const db = openDb(":memory:");
    upsertPosting(db, posting({ feedId: "1", place: { text: "Remote", remote: true, scopeHint: ["US"] } }), "acme", 1, "t", person());
    syncHome(db, resolveHome(db));
    db.query("UPDATE postings SET place_label = 'Remote · only'").run();
    const sig = (db.query("SELECT value FROM meta WHERE key = 'home'").get() as { value: string }).value;
    db.query("UPDATE meta SET value = ? WHERE key = 'home'").run(sig.replace(/^L\d+\|/, ""));
    expect(syncHome(db, resolveHome(db))).toBe(true);
    expect((db.query("SELECT place_label AS l FROM postings").get() as { l: string }).l).toBe("Remote · US only");
  });

  test("home: the default is Prague, near; one row in people replaces it, and classes follow", () => {
    const db = openDb(":memory:");
    expect(resolveHome(db)).toMatchObject({ place: "Prague, Czechia", cc: "CZ", scope: "near", radiusKm: 30, isDefault: true });
    upsertPosting(db, posting({ feedId: "1", place: { text: "Brno, Czechia", remote: false } }), "acme", 1, "t", person());
    syncHome(db, resolveHome(db));
    expect(count(db, "scope_class = 'cz'")).toBe(1);
    db.query("INSERT INTO people (name, home_place, scope, profile) VALUES ('P', 'Brno, Czechia', 'country', '{\"roles\":[\"data engineer\"]}')").run();
    const p = resolveHome(db);
    expect(p).toMatchObject({ scope: "country", cc: "CZ", isDefault: false, roles: ["data engineer"] });
    expect(syncHome(db, p)).toBe(true);
    expect(syncHome(db, p)).toBe(false);
    expect(count(db, "scope_class = 'near'")).toBe(1);
    db.query("UPDATE people SET home_place = 'Nowhereville'").run();
    expect(resolveHome(db)).toMatchObject({ place: "Prague, Czechia", scope: "country", isDefault: true });
    expect(reclassifyAll(db, person())).toBe(1);
  });
});

describe("ingest", () => {
  const routes = {
    "boards/wolt/jobs": fixture("greenhouse-wolt"),
    "postings/ataccama": fixture("lever-ataccama"),
    "remotive.com": fixture("remotive"),
  };
  const adapters = ADAPTERS.filter((a) => ["greenhouse", "lever", "remotive", "remoteok"].includes(a.feed));

  test("reads the companies and the boards, one failing feed does not stop the others", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Wolt', 'greenhouse', 'wolt'), ('Ataccama', 'lever', 'ataccama'), ('Nobody', 'greenhouse', 'nobody')");
    // the seed only fills an empty table
    const res = await ingest(db, { http: fake(routes), adapters });
    const by = Object.fromEntries(res.feeds.map((f) => [f.feed, f]));
    expect(by["greenhouse"]).toMatchObject({ asked: 2, answered: 1, postings: 3, added: 3 });
    expect(by["greenhouse"]?.error).toContain("nobody");
    expect(by["lever"]).toMatchObject({ answered: 1, postings: 3 });
    expect(by["remotive"]).toMatchObject({ postings: 3 });
    expect(by["remoteok"]).toMatchObject({ answered: 0 });
    expect(by["remoteok"]?.error).toContain("remoteok.com");
    expect(count(db)).toBe(9);
    expect(db.query("SELECT last_error AS e FROM companies WHERE slug = 'nobody'").get()).toEqual({ e: expect.stringContaining("404") });
    expect(db.query("SELECT last_ok IS NOT NULL AS ok FROM companies WHERE slug = 'wolt'").get()).toEqual({ ok: 1 });
    expect(count(db, "scope_class = 'near'")).toBeGreaterThanOrEqual(2);
  });

  test("runs again: nothing is added twice, and a vanished posting closes after 2 reads in a row", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Wolt', 'greenhouse', 'wolt')");
    const only = ADAPTERS.filter((a) => a.feed === "greenhouse");
    const full = fixture("greenhouse-wolt") as { jobs: unknown[] };
    await ingest(db, { http: fake({ "boards/wolt": full }), adapters: only });
    const smaller = { jobs: full.jobs.slice(1) };
    for (let i = 0; i < 2; i++) {
      const r = await ingest(db, { http: fake({ "boards/wolt": smaller }), adapters: only });
      expect(r.feeds[0]?.added).toBe(0);
      expect(count(db, "closed_at IS NOT NULL")).toBe(i === 1 ? 1 : 0);
    }
    expect(count(db)).toBe(3);
  });

  test("a board read at its page cap closes nothing: ads past the pages read are not gone", async () => {
    const db = openDb(":memory:");
    const only = ADAPTERS.filter((a) => a.feed === "himalayas");
    const both = fake({ "cursor=CUR1": fixture("himalayas-1"), "jobs/api": fixture("himalayas-0") });
    await ingest(db, { http: both, adapters: only });
    expect(count(db, "closed_at IS NULL")).toBe(4);
    for (let i = 0; i < 5; i++) await ingest(db, { http: both, adapters: only, maxPages: 1 });
    expect(count(db, "closed_at IS NOT NULL")).toBe(0);
    expect(count(db, "missed > 0")).toBe(0);
    // The same board read in full, now without the ad on page two, counts a miss for it alone.
    const shorter = fake({ "cursor=CUR1": { jobs: [] }, "jobs/api": fixture("himalayas-0") });
    await ingest(db, { http: shorter, adapters: only });
    await ingest(db, { http: shorter, adapters: only });
    expect(count(db, "closed_at IS NOT NULL")).toBe(1);
  });

  test("a 304 keeps what we hold open", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Wolt', 'greenhouse', 'wolt')");
    const only = ADAPTERS.filter((a) => a.feed === "greenhouse");
    await ingest(db, { http: fake({ "boards/wolt": fixture("greenhouse-wolt") }), adapters: only });
    for (let i = 0; i < 4; i++) await ingest(db, { http: { getJson: async () => ({ notModified: true }) }, adapters: only });
    expect(count(db, "closed_at IS NULL")).toBe(3);
  });

  test("the first run seeds the followed companies; --companies spreads over the feeds", async () => {
    const db = openDb(":memory:");
    const seen: string[] = [];
    const res = await ingest(db, { http: fake({}, seen), maxCompanies: 10, only: ["greenhouse", "lever", "ashby"] });
    expect((db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBeGreaterThan(100);
    expect(res.feeds.map((f) => f.asked)).toEqual([3, 3, 4]);
    expect(seen).toHaveLength(10);
  });

  test("seeding never touches a list that exists", () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Mine', 'ashby', 'mine')");
    expect(seedCompanies(db)).toBe(0);
  });
});

describe("follow a company", () => {
  test("tries each feed for the name and keeps the one that answers", async () => {
    const db = openDb(":memory:");
    const seen: string[] = [];
    const r = await follow(db, fake({ "api.lever.co/v0/postings/pure-storage": fixture("lever-ataccama") }, seen), "Pure Storage");
    expect(r.found).toBe(true);
    expect(r.company).toMatchObject({ feed: "lever", slug: "pure-storage", name: "Pure Storage" });
    expect(seen[0]).toContain("greenhouse");
    expect(r.open).toBe(3);
    expect(r.steps.every((s) => s.ok)).toBe(true);
    expect(db.query("SELECT feed, slug FROM companies").all()).toEqual([{ feed: "lever", slug: "pure-storage" }]);
    expect(count(db)).toBe(3);
  });

  test("a name that answers nowhere is not kept", async () => {
    const db = openDb(":memory:");
    const r = await follow(db, fake({}), "No Such Co");
    expect(r.found).toBe(false);
    expect(r.steps.at(-2)?.ok).toBe(false);
    expect(count(db)).toBe(0);
    expect((db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBe(0);
  });
});

describe("the API", () => {
  const setup = async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Wolt', 'greenhouse', 'wolt')");
    const http = fake({ "boards/wolt": fixture("greenhouse-wolt"), "remotive.com": fixture("remotive"), "postings/pure-storage": fixture("lever-ataccama") });
    await ingest(db, { http, adapters: ADAPTERS.filter((a) => ["greenhouse", "remotive"].includes(a.feed)) });
    const app = createApp(db, "/nonexistent", { http });
    const get = async (path: string) => (await app(new Request(`http://x${path}`))).json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    return { db, app, get };
  };

  test("/api/sources: the funnel, a row per feed, the strings not read", async () => {
    const { get } = await setup();
    const s = await get("/api/sources");
    expect(s.home).toEqual({ place: "Prague, Czechia", cc: "CZ", scope: "near", radiusKm: 30, isDefault: true });
    expect(s.feeds).toHaveLength(11);
    const gh = s.feeds.find((f: { feed: string }) => f.feed === "greenhouse");
    expect(gh).toMatchObject({ read: 3, near: 1, companies: 1, followed: 1, lastRun: { asked: 1, answered: 1, postings: 3 } });
    expect(s.feeds.find((f: { feed: string }) => f.feed === "ashby").read).toBe(0);
    expect(s.funnel.read).toBe(6);
    expect(s.funnel.inScope).toBe(3);
    expect(s.funnel.yourKind).toBeLessThanOrEqual(s.funnel.inScope);
    expect((await get("/api/sources?scope=anywhere")).funnel.inScope).toBe(6);
    expect(s.unread).toHaveProperty("distinct");
  });

  test("/api/postings: search, scope, feed, and paging with after", async () => {
    const { get } = await setup();
    const all = await get("/api/postings?scope=anywhere");
    expect(all.total).toBe(6);
    const first = await get("/api/postings?scope=anywhere&limit=4");
    expect(first.postings).toHaveLength(4);
    expect(first.next).toBeTruthy();
    const rest = await get(`/api/postings?scope=anywhere&limit=4&after=${first.next}`);
    expect(rest.postings).toHaveLength(2);
    expect(rest.next).toBeNull();
    expect(new Set([...first.postings, ...rest.postings].map((p: { id: number }) => p.id)).size).toBe(6);
    const wolt = await get("/api/postings?scope=anywhere&feed=greenhouse&q=wolt");
    expect(wolt.postings.every((p: { feed: string; company: string }) => p.feed === "greenhouse" && p.company === "Wolt")).toBe(true);
    expect((await get("/api/postings?scope=anywhere&q=%25")).total).toBe(0);
    expect((await get("/api/postings")).total).toBe(3);
  });

  test("POST /api/companies follows a company; a missing name is a 400", async () => {
    const { app, get } = await setup();
    const res = await app(new Request("http://x/api/companies", { method: "POST", body: JSON.stringify({ name: "Pure Storage" }) }));
    const body = (await res.json()) as { found: boolean; company: { feed: string } };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ found: true, company: { feed: "lever" } });
    expect((await get("/api/companies")).companies.map((c: { name: string }) => c.name)).toContain("Pure Storage");
    expect((await app(new Request("http://x/api/companies", { method: "POST", body: "{}" }))).status).toBe(400);
  });

  test("/api/stats counts the real postings for the header", async () => {
    const { get } = await setup();
    const s = await get("/api/stats");
    expect(s).toMatchObject({ read: 6, inArea: 3, feeds: 2, scope: "near" });
    expect(s.yourKind).toBeLessThanOrEqual(3);
  });
});

test("every class is covered by a scope", () => {
  const all: PlaceClass[] = ["near", "rok", "cz", "eu", "run", "rno", "world", "unk"];
  expect([...SCOPE_CLASSES.anywhere].sort()).toEqual([...all].sort());
});
