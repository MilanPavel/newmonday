/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { Activity } from "./activity.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { resolveHome } from "./feeds/home.ts";
import { upsertPosting } from "./feeds/store.ts";
import type { GeoHit, GeoQuery, Geocoder, PlaceCandidate } from "./geocode.ts";
import { GLOBAL_GAP_MS, PlacesBackground, SERVICE_GAP_MS, SUMMARY_EVERY, type Clock } from "./placeBackground.ts";
import { rankPairs, recordViews, spotOf } from "./placeRank.ts";
import { addressesInPage, contactLinks, fetchAres, fetchOverpass, fetchWikidata, isBusiness, matchOffice, overpassQuery, parseOverpass, parseRobots, readSite, robotsAllows, ServiceError, type Fetch } from "./placeSources.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import { saveMatch } from "./scoring.ts";

const NOW = new Date(2026, 11, 10, 12);
const DAY = 86_400_000;

function person(db: Database, scope = "anywhere"): void {
  ensurePerson(db);
  saveProfile(db, { home: "Prague, Czechia", scope, profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, NOW);
}

let counter = 0;
function job(db: Database, o: { company?: string; place?: string; remote?: boolean } = {}): number {
  const n = ++counter;
  upsertPosting(
    db,
    { feed: "greenhouse", feedId: `b${n}`, company: o.company ?? "Birchwood Labs", title: `Data Engineer ${n}`, url: `https://jobs.example.test/b${n}`, postedAt: "2026-12-09", place: { text: o.place ?? "Prague, Czechia", remote: o.remote ?? false } },
    "acme",
    1,
    NOW.toISOString(),
    resolveHome(db),
  );
  return (db.query("SELECT id FROM postings WHERE feed_id = ?").get(`b${n}`) as { id: number }).id;
}

/** A clock that never waits: a sleep moves the time on and answers at once. */
function fakeClock(): Clock & { t: number } {
  const c = { t: +NOW, now: () => c.t, sleep: (ms: number) => ((c.t += ms), Promise.resolve()) };
  return c;
}

/** The network: answers by address, and keeps when each request was made. */
class Net {
  readonly log: { url: string; at: number; body: string }[] = [];
  routes: { match: RegExp; answer: (url: string, body: string) => Response }[] = [];
  constructor(private readonly clock: { t: number }) {}
  on(match: RegExp, answer: (url: string, body: string) => Response): void {
    this.routes.unshift({ match, answer });
  }
  readonly fetch: Fetch = async (url, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    this.log.push({ url, at: this.clock.t, body });
    const r = this.routes.find((x) => x.match.test(url));
    return r ? r.answer(url, body) : new Response("nothing here", { status: 404 });
  };
  count(re: RegExp): number {
    return this.log.filter((l) => re.test(l.url)).length;
  }
}
const j = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const html = (s: string): Response => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });

class FakeGeo implements Geocoder {
  readonly name = "nominatim" as const;
  readonly streets: GeoQuery[] = [];
  readonly names: string[] = [];
  nameHits = new Map<string, PlaceCandidate[]>();
  streetHits: { word: string; hit: GeoHit }[] = [];
  async findPlace(name: string): Promise<PlaceCandidate[]> {
    this.names.push(name);
    return this.nameHits.get(name) ?? [];
  }
  async lookup(q: GeoQuery): Promise<GeoHit | null> {
    this.streets.push(q);
    return this.streetHits.find((s) => q.q.toLowerCase().includes(s.word))?.hit ?? null;
  }
}

const PRAGUE = { lat: 50.0755, lon: 14.4378 };
const overpassAnswer = (elements: unknown[]): Response => j({ version: 0.6, elements });
const office = (name: string, lat: number, lon: number, tags: Record<string, string> = {}) => ({ type: "node", id: Math.floor(Math.random() * 1e9), lat, lon, tags: { name, office: "company", ...tags } });

function rig(o: { geo?: FakeGeo; busy?: () => boolean } = {}) {
  const db = openDb(":memory:");
  person(db);
  const clock = fakeClock();
  const net = new Net(clock);
  const geo = o.geo ?? new FakeGeo();
  const activity = new Activity(db, () => new Date(clock.t));
  const bg = new PlacesBackground({ db, geocoder: () => geo, fetch: net.fetch, clock, activity, ...(o.busy ? { busy: o.busy } : {}) });
  bg.start(false);
  return { db, clock, net, geo, bg, activity };
}
const officeOf = (db: Database, company: string) => db.query("SELECT source, address, lat, lon FROM company_offices WHERE company = ?").all(company) as { source: string; address: string; lat: number; lon: number }[];

// ---- the order: what is asked first -------------------------------------------------------------------------------------------

describe("the priority of a pair", () => {
  test("place tier + best posting + postings there, exactly", () => {
    const db = openDb(":memory:");
    person(db);
    // Near home (Prague): 100. A strong match 40. Two postings: +2.
    const a = job(db, { company: "Near Co" });
    job(db, { company: "Near Co" });
    saveMatch(db, a, { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    // Home country (Brno): 70. A maybe 25. One posting: +1.
    const b = job(db, { company: "Country Co", place: "Brno, Czechia" });
    saveMatch(db, b, { score: 55, verdict: "maybe", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    // Europe (Berlin): 30. No match, estimate 60: 15. One posting: +1.
    const c = job(db, { company: "Europe Co", place: "Berlin, Germany" });
    db.query("UPDATE postings SET estimate = 60 WHERE id = ?").run(c);
    // The rest (New York): 10 + estimate 20 / 4 = 5 + 1.
    const d = job(db, { company: "Far Co", place: "New York, United States" });
    db.query("UPDATE postings SET estimate = 20 WHERE id = ?").run(d);
    const got = Object.fromEntries(rankPairs(db, NOW).map((p) => [p.company, [p.tier, p.priority]]));
    expect(got).toEqual({ "Near Co": [100, 142], "Country Co": [70, 96], "Europe Co": [30, 46], "Far Co": [10, 16] });
    expect(rankPairs(db, NOW).map((p) => p.company)).toEqual(["Near Co", "Country Co", "Europe Co", "Far Co"]);
  });

  test("ten or more postings add at most 10", () => {
    const db = openDb(":memory:");
    person(db);
    for (let i = 0; i < 14; i++) job(db, { company: "Many Co" });
    expect(rankPairs(db, NOW)[0]?.priority).toBe(100 + 10);
  });

  test("a city the owner looked at in the last 7 days is 60; a week later it is the rest again", () => {
    const db = openDb(":memory:");
    person(db);
    job(db, { company: "Rome Co", place: "Rome, Italy" });
    const before = rankPairs(db, NOW)[0] as any;
    expect(before.tier).toBe(30);
    const city = { lat: before.lat, lng: before.lon };
    // A small view with the city inside.
    recordViews(db, { west: city.lng - 0.5, east: city.lng + 0.5, south: city.lat - 0.5, north: city.lat + 0.5 }, [city], NOW);
    expect(rankPairs(db, NOW)[0]?.tier).toBe(60);
    expect(rankPairs(db, new Date(+NOW + 8 * DAY))[0]?.tier).toBe(30);
  });

  test("a view of a whole country is not a look at a city", () => {
    const db = openDb(":memory:");
    recordViews(db, { west: 5, east: 25, south: 40, north: 55 }, [{ lat: 41.9, lng: 12.5 }], NOW);
    expect((db.query("SELECT COUNT(*) AS n FROM map_views").get() as { n: number }).n).toBe(0);
    recordViews(db, { west: 12, east: 13, south: 41.5, north: 42.5 }, [{ lat: 41.9, lng: 12.5 }], NOW);
    expect(db.query("SELECT spot FROM map_views").all()).toEqual([{ spot: spotOf(41.9, 12.5) }]);
  });

  test("remote-only postings and pairs out of the owner's scope are skipped", () => {
    const db = openDb(":memory:");
    person(db, "near");
    job(db, { company: "Remote Co", remote: true });
    job(db, { company: "Far Co", place: "New York, United States" });
    job(db, { company: "Near Co" });
    expect(rankPairs(db, NOW).map((p) => p.company)).toEqual(["Near Co"]);
  });

  test("the map's area endpoint remembers the cities of a zoomed-in view", async () => {
    const db = openDb(":memory:");
    person(db);
    job(db, { company: "Rome Co", place: "Rome, Italy" });
    const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
    const res = await app(new Request("http://x/api/postings/area?west=12&south=41.5&east=13&north=42.5"));
    expect(res.status).toBe(200);
    expect((db.query("SELECT COUNT(*) AS n FROM map_views").get() as { n: number }).n).toBe(1);
  });
});

// ---- the parsers ---------------------------------------------------------------------------------------------------------------

describe("Overpass", () => {
  test("the query: a name and an office tag, in a box, with the fixed header", () => {
    const q = overpassQuery(50.0755, 14.4378);
    expect(q.startsWith("[out:json][timeout:25];")).toBe(true);
    expect(q).toContain('nwr["office"]["name"]');
    expect(q).toContain("out center tags;");
    const nums = [...q.matchAll(/\((-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+)\)/g)][0]!.slice(1).map(Number);
    // south, west, north, east: about 15 km each way.
    expect(nums[2]! - nums[0]!).toBeCloseTo(0.27, 1);
  });

  test("an answer: nodes and ways, the brand and operator count as names, a way's centre is its point", () => {
    const got = parseOverpass({ elements: [office("Birchwood Labs s.r.o.", 50.1, 14.4, { brand: "Birchwood", "addr:street": "Sample Road", "addr:housenumber": "12" }), { type: "way", id: 2, center: { lat: 50.2, lon: 14.5 }, tags: { name: "Tower", operator: "Alder Works GmbH", office: "it" } }, { type: "node", id: 3, lat: 1, lon: 1, tags: { office: "company" } }] });
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ address: "Sample Road 12", names: ["Birchwood Labs s.r.o.", "Birchwood"] });
    expect(got[1]).toMatchObject({ lat: 50.2, lon: 14.5, names: ["Tower", "Alder Works GmbH"] });
  });

  test("a server that ran out of time gave no full answer", () => {
    expect(() => parseOverpass({ elements: [], remark: "runtime error: Query timed out in \"query\" at line 3" })).toThrow(ServiceError);
    expect(() => parseOverpass({ nothing: 1 })).toThrow(ServiceError);
  });

  test("matching by name: legal forms, case and accents aside; one in the city only; the nearest", () => {
    const f = parseOverpass({ elements: [office("BIRCHWOOD LABS", 50.0, 14.3), office("Birchwood Labs", 50.07, 14.43), office("Birchwood Labs", 49.2, 16.6), office("Birchwood Foods", 50.07, 14.43)] });
    const m = matchOffice("Birchwood Labs, s.r.o.", f, PRAGUE);
    expect(m?.lat).toBe(50.07);
    expect(matchOffice("Birchwood", f, { lat: 49.2, lon: 16.6 })?.lat).toBe(49.2);
    expect(matchOffice("Alder Works", f, PRAGUE)).toBeUndefined();
    expect(matchOffice("Birchwood Labs", f, { lat: 48.2, lon: 16.4 })).toBeUndefined();
  });

  test("it sends a POST with the app's name as agent and the query, and nothing else", async () => {
    const sent: { url: string; init?: RequestInit }[] = [];
    const f: Fetch = async (url, init) => (sent.push({ url, ...(init ? { init } : {}) }), overpassAnswer([office("X Co", 50, 14)]));
    const got = await fetchOverpass(f, async () => undefined, 50.0755, 14.4378);
    expect(got).toHaveLength(1);
    expect(sent[0]?.init?.method).toBe("POST");
    expect((sent[0]?.init?.headers as Record<string, string>)["User-Agent"]).toBe("newmonday");
    expect(String(sent[0]?.init?.body)).toStartWith("data=");
  });

  test("429 and 504 are a service in trouble, with Retry-After kept", async () => {
    const f: Fetch = async () => new Response("busy", { status: 429, headers: { "retry-after": "90" } });
    const e = await fetchOverpass(f, async () => undefined, 50, 14).catch((x) => x);
    expect(e).toBeInstanceOf(ServiceError);
    expect(e.status).toBe(429);
    expect(e.retryAfterMs).toBe(90_000);
    expect(await fetchOverpass(async () => new Response("", { status: 504 }), async () => undefined, 50, 14).catch((x) => x.status)).toBe(504);
  });
});

describe("Wikidata", () => {
  test("a business is told from a person, a place and a name page", () => {
    expect(isBusiness("Czech software company", ["Q1058914"])).toBe(true);
    expect(isBusiness("", ["Q4830453"])).toBe(true);
    expect(isBusiness("American footballer", [])).toBe(false);
    expect(isBusiness("Czech software company", ["Q5"])).toBe(false);
    expect(isBusiness("Wikimedia disambiguation page", ["Q4167410"])).toBe(false);
    expect(isBusiness("village in Bavaria", ["Q486972"])).toBe(false);
  });

  const search = (items: unknown[]) => j({ searchinfo: { search: "x" }, search: items });
  const claim = (value: unknown, rank = "normal", qualifiers: unknown = {}) => ({ mainsnak: { datavalue: { value } }, rank, qualifiers });
  const entity = (claims: unknown) => j({ entities: { Q10: { claims } } });

  test("search, claims, then the headquarters place's point when the claim has none: website, logo, seat", async () => {
    const net = new Net({ t: 0 });
    net.on(/wbsearchentities/, () => search([{ id: "Q10", label: "Birchwood Labs", description: "Czech software company", match: { type: "label", text: "Birchwood Labs" } }]));
    net.on(/wbgetentities/, () =>
      entity({
        P31: [claim({ id: "Q1058914" })],
        P856: [claim("https://birchwood.example/de/"), claim("https://birchwood.example/", "preferred")],
        P154: [claim("Birchwood logo.svg", "preferred")],
        P159: [claim({ id: "Q1085" }, "preferred"), claim({ id: "Q99" }, "normal", { P582: [{}] })],
      }),
    );
    net.on(/wbgetclaims/, () => j({ claims: { P625: [claim({ latitude: 50.0875, longitude: 14.42 })] } }));
    const got = await fetchWikidata(net.fetch, async () => undefined, "Birchwood Labs s.r.o.");
    expect(got).toEqual({ id: "Q10", website: "https://birchwood.example/", logo: "Birchwood logo.svg", seats: [{ lat: 50.0875, lon: 14.42 }] });
    expect(net.log).toHaveLength(3);
  });

  test("a place qualifier's own point saves a request", async () => {
    const net = new Net({ t: 0 });
    net.on(/wbsearchentities/, () => search([{ id: "Q10", label: "Birchwood Labs", description: "software company", match: { type: "label", text: "Birchwood Labs" } }]));
    net.on(/wbgetentities/, () => entity({ P31: [claim({ id: "Q4830453" })], P159: [claim({ id: "Q1085" }, "normal", { P625: [{ datavalue: { value: { latitude: 49.2, longitude: 16.6 } } }] })] }));
    const got = await fetchWikidata(net.fetch, async () => undefined, "Birchwood Labs");
    expect(got?.seats).toEqual([{ lat: 49.2, lon: 16.6 }]);
    expect(net.log).toHaveLength(2);
  });

  test("a person with the company's name, a near name and a non-business are refused", async () => {
    const run = async (items: unknown[], claims: unknown) => {
      const net = new Net({ t: 0 });
      net.on(/wbsearchentities/, () => search(items));
      net.on(/wbgetentities/, () => entity(claims));
      return fetchWikidata(net.fetch, async () => undefined, "Birchwood Labs");
    };
    expect(await run([{ id: "Q10", label: "Birchwood Labs", description: "American footballer", match: { type: "label", text: "x" } }], {})).toBeNull();
    expect(await run([{ id: "Q10", label: "Birchwood Labs Holdings Fund", description: "company", match: { type: "label", text: "x" } }], {})).toBeNull();
    expect(await run([{ id: "Q10", label: "Birchwood Labs", description: "something", match: { type: "label", text: "x" } }], { P31: [claim({ id: "Q5" })] })).toBeNull();
    expect(await run([], {})).toBeNull();
  });
});

describe("ARES", () => {
  const body = (subjects: unknown[]) => j({ pocetCelkem: subjects.length, ekonomickeSubjekty: subjects });
  const subject = (name: string, address: string, city = "Praha", form = "112") => ({ obchodniJmeno: name, pravniForma: form, sidlo: { nazevObce: city, textovaAdresa: address } });
  const ask = (answer: Response, name = "Birchwood Labs s.r.o.") => fetchAres(async () => answer, async () => undefined, name);

  test("the seat of the one company with the same name; others with a longer name are not it", async () => {
    expect(await ask(body([subject("Birchwood Labs Distribution s.r.o.", "Other Road 1, Praha"), subject("Birchwood Labs s.r.o.", "Sample Road 12/3, Nusle, 14000 Praha 4")]))).toEqual({ name: "Birchwood Labs s.r.o.", city: "Praha", address: "Sample Road 12/3, Nusle, 14000 Praha 4" });
  });
  test("two companies of the name at two seats, a sole trader and no answer give nothing", async () => {
    expect(await ask(body([subject("Birchwood Labs s.r.o.", "A 1, Praha"), subject("Birchwood Labs s.r.o.", "B 2, Brno", "Brno")]))).toBeNull();
    expect(await ask(body([subject("Birchwood Labs", "Home Street 1, Praha", "Praha", "101")]))).toBeNull();
    expect(await ask(new Response("{}", { status: 404 }))).toBeNull();
  });
  test("the name is sent in a POST body, and nothing else", async () => {
    let sent = "";
    await fetchAres(async (_u, init) => ((sent = String(init?.body)), body([])), async () => undefined, "Birchwood Labs s.r.o.");
    expect(JSON.parse(sent)).toEqual({ obchodniJmeno: "Birchwood Labs s.r.o.", start: 0, pocet: 10 });
  });
});

describe("the company's own site", () => {
  const isCity = (n: string) => n.toLowerCase().startsWith("brno");

  test("robots.txt: the group for this agent, else for all; the longest rule wins, an allow wins a tie; wildcards", () => {
    const r = parseRobots("User-agent: *\nDisallow: /private/\nDisallow: */search/\nAllow: /private/open\n\nUser-agent: other\nDisallow: /\n");
    expect(robotsAllows(r, "/contact")).toBe(true);
    expect(robotsAllows(r, "/private/x")).toBe(false);
    expect(robotsAllows(r, "/private/open")).toBe(true);
    expect(robotsAllows(r, "/en/search/q")).toBe(false);
    expect(robotsAllows(parseRobots("User-agent: newmonday\nDisallow: /\nUser-agent: *\nAllow: /"), "/x")).toBe(false);
    expect(robotsAllows(parseRobots(""), "/x")).toBe(true);
  });

  test("links that say contact, about or imprint, on the same site, the text first", () => {
    const page = `<a href="/shop">Shop</a><a href="/about-us">About us</a><a href="https://other.example/contact">Contact</a><a href="/en/kontakt/">Our offices</a><a href="/impressum.html">Imprint</a>`;
    expect(contactLinks(page, "https://birchwood.example/", 2)).toEqual(["https://birchwood.example/impressum.html", "https://birchwood.example/en/kontakt/"]);
  });

  test("JSON-LD PostalAddress in the city, one elsewhere ignored", () => {
    const page = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","address":[{"@type":"PostalAddress","streetAddress":"Sample Road 12","addressLocality":"Brno","postalCode":"602 00"},{"@type":"PostalAddress","streetAddress":"Elm 4","addressLocality":"Prague"}]}]}</script>`;
    expect(addressesInPage(page, { isCity })).toEqual(["Sample Road 12"]);
  });
  test("microdata PostalAddress", () => {
    const page = `<div itemscope itemtype="https://schema.org/PostalAddress"><span itemprop="streetAddress">Sample Road 12</span>, <span itemprop="addressLocality">Brno</span></div>`;
    expect(addressesInPage(page, { isCity })).toEqual(["Sample Road 12"]);
  });
  test("a postal address block that names the city; a street without the city does not count", () => {
    expect(addressesInPage(`<footer><p>Birchwood Labs</p><p>Sample Road 12<br>602 00 Brno<br>Czechia</p></footer>`, { isCity })).toEqual(["Sample Road 12"]);
    expect(addressesInPage(`<p>Sample Road 12, 110 00 Prague</p>`, { isCity })).toEqual([]);
    expect(addressesInPage(`<p>We love Brno and Floor 3.</p>`, { isCity })).toEqual([]);
  });

  const site = (net: Net, extra = "") => {
    net.on(/robots\.txt/, () => new Response(`User-agent: *\nDisallow: /secret/\n${extra}`));
    net.on(/birchwood\.example\/$/, () => html(`<a href="/contact">Contact</a><a href="/about">About</a><a href="/secret/team">Contact the secret team</a><a href="/jobs">Careers</a>`));
    net.on(/\/contact$/, () => html(`<p>Sample Road 12, 602 00 Brno</p>`));
    net.on(/\/about$/, () => html(`<p>Nothing</p>`));
  };

  test("at most 3 pages: the home page, then contact and about; robots.txt is obeyed; the address comes back", async () => {
    const net = new Net({ t: 0 });
    site(net);
    let gates = 0;
    const read = await readSite(net.fetch, async () => void gates++, "https://birchwood.example/", { isCity });
    expect(read.addresses).toEqual(["Sample Road 12"]);
    expect(read.pages).toBe(3);
    expect(net.log.map((l) => l.url.replace("https://birchwood.example", ""))).toEqual(["/robots.txt", "/", "/contact", "/about"]);
    // Every request, robots.txt too, went through the pace.
    expect(gates).toBe(4);
  });

  test("a disallowed page is never fetched, and a robots.txt that cannot be read leaves the site alone", async () => {
    const net = new Net({ t: 0 });
    site(net, "Disallow: /contact\n");
    await readSite(net.fetch, async () => undefined, "https://birchwood.example/", { isCity });
    expect(net.count(/\/contact$/)).toBe(0);
    const down = new Net({ t: 0 });
    down.on(/./, () => html("<p>Sample Road 12, 602 00 Brno</p>"));
    down.on(/robots\.txt/, () => new Response("", { status: 503 }));
    const r = await readSite(down.fetch, async () => undefined, "https://birchwood.example/", { isCity });
    expect(r.addresses).toEqual([]);
    expect(down.log).toHaveLength(1);
  });

  test("only HTML, only this site, a page cap of 1 MB, and no private host", async () => {
    const net = new Net({ t: 0 });
    net.on(/robots\.txt/, () => new Response("", { status: 404 }));
    net.on(/birchwood\.example\/$/, () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }));
    expect((await readSite(net.fetch, async () => undefined, "https://birchwood.example/", { isCity })).addresses).toEqual([]);
    const big = new Net({ t: 0 });
    big.on(/robots\.txt/, () => new Response("", { status: 404 }));
    big.on(/birchwood\.example\/$/, () => html(`${"x".repeat(1_100_000)}<p>Sample Road 12, 602 00 Brno</p>`));
    expect((await readSite(big.fetch, async () => undefined, "https://birchwood.example/", { isCity })).addresses).toEqual([]);
    const none = new Net({ t: 0 });
    expect((await readSite(none.fetch, async () => undefined, "http://192.168.0.1/", { isCity })).pages).toBe(0);
    expect(none.log).toHaveLength(0);
  });
});

// ---- the worker ------------------------------------------------------------------------------------------------------------------

describe("the ladder", () => {
  test("Overpass answers for the whole city once; the company is matched locally; the next company in the city costs no request", async () => {
    const { db, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    job(db, { company: "Alder Works" });
    net.on(/overpass/, () => overpassAnswer([office("Birchwood Labs s.r.o.", 50.08, 14.44, { "addr:street": "Sample Road", "addr:housenumber": "12" }), office("Alder Works GmbH", 50.09, 14.45)]));
    expect(await bg.tick()).toBe("worked");
    expect(await bg.tick()).toBe("worked");
    expect(net.count(/overpass/)).toBe(1);
    expect(officeOf(db, "Birchwood Labs")).toEqual([{ source: "osm", address: "Sample Road 12", lat: 50.08, lon: 14.44 }]);
    expect(officeOf(db, "Alder Works")).toHaveLength(1);
    // The postings are placed after each hit.
    expect(db.query("SELECT place_source AS s, place_how AS h FROM postings WHERE company = 'Birchwood Labs'").get()).toEqual({ s: "osm", h: "office" });
    expect(db.query("SELECT step, result FROM place_steps ORDER BY company_key").all()).toEqual([{ step: "overpass", result: "hit" }, { step: "overpass", result: "hit" }]);
    expect(await bg.tick()).toBe("idle");
  });

  test("no hit goes down the ladder in order and stops at the first hit; Czech companies reach the register", async () => {
    const geo = new FakeGeo();
    const { db, net, bg } = rig({ geo });
    job(db, { company: "Birchwood Labs" });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/wbsearchentities/, () => j({ search: [{ id: "Q10", label: "Birchwood Labs", description: "software company", match: { type: "label", text: "Birchwood Labs" } }] }));
    net.on(/wbgetentities/, () => j({ entities: { Q10: { claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q4830453" } } } }], P856: [{ mainsnak: { datavalue: { value: "https://birchwood.example/" } } }] } } } }));
    net.on(/robots/, () => new Response("", { status: 404 }));
    net.on(/birchwood\.example\/$/, () => html("<p>Nothing</p>"));
    net.on(/ares\.gov\.cz/, () => j({ ekonomickeSubjekty: [{ obchodniJmeno: "Birchwood Labs s.r.o.", pravniForma: "112", sidlo: { nazevObce: "Praha", textovaAdresa: "Sample Road 12, 14000 Praha 4" } }] }));
    geo.streetHits = [{ word: "sample road", hit: { lat: 50.05, lon: 14.45, rank: 30, display: "Sample Road 12" } }];
    const steps: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await bg.tick();
      steps.push(`${r}:${(db.query("SELECT group_concat(step) AS s FROM (SELECT step FROM place_steps ORDER BY rowid)").get() as any).s ?? ""}:${geo.names.length}`);
      if (r !== "worked") break;
    }
    // overpass (none) -> nominatim by name (none) -> wikidata (none here: the city is Prague, the seat is not given) -> site (none) -> register (hit).
    expect(steps[0]).toStartWith("worked:overpass:0");
    expect(geo.names).toEqual(["Birchwood Labs"]);
    expect(db.query("SELECT step, result FROM place_steps ORDER BY rowid").all()).toEqual([{ step: "overpass", result: "none" }, { step: "wikidata", result: "none" }, { step: "site", result: "none" }, { step: "register", result: "hit" }]);
    expect(officeOf(db, "Birchwood Labs")).toEqual([{ source: "register", address: "Sample Road 12, 14000 Praha 4", lat: 50.05, lon: 14.45 }]);
    expect(db.query("SELECT website, wikidata_id AS id FROM company_facts").get()).toEqual({ website: "https://birchwood.example/", id: "Q10" });
    // A hit ends the ladder: the pair waits for nothing more.
    expect(await bg.tick()).toBe("idle");
  });

  test("the Wikidata headquarters is used only within 25 km of the posting's city", async () => {
    const { db, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    job(db, { company: "Alder Works", place: "Brno, Czechia" });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    net.on(/wbsearchentities/, (url) => j({ search: [{ id: "Q10", label: url.includes("Alder") ? "Alder Works" : "Birchwood Labs", description: "company", match: { type: "label", text: "x" } }] }));
    net.on(/wbgetentities/, () => j({ entities: { Q10: { claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q4830453" } } } }], P159: [{ mainsnak: { datavalue: { value: { id: "Q1085" } } }, qualifiers: { P625: [{ datavalue: { value: { latitude: 50.09, longitude: 14.42 } } }] } }] } } } }));
    for (let i = 0; i < 12; i++) if ((await bg.tick()) !== "worked") break;
    expect(officeOf(db, "Birchwood Labs").map((o) => o.source)).toEqual(["wikidata"]);
    // Brno is 180 km from that headquarters.
    expect(officeOf(db, "Alder Works").map((o) => o.source)).not.toContain("wikidata");
  });

  test("the ladder is asked at most once a pair: a 'not found' waits 30 days, then is asked again", async () => {
    const { db, clock, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/wbsearchentities/, () => j({ search: [] }));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    for (let i = 0; i < 12; i++) if ((await bg.tick()) !== "worked") break;
    const asked = net.log.length;
    expect(await bg.tick()).toBe("idle");
    expect(net.log.length).toBe(asked);
    clock.t += 31 * DAY;
    bg.refresh();
    expect(await bg.tick()).toBe("worked");
    expect(net.count(/overpass/)).toBe(2);
  });

  test("a pair that has an office in its city is not asked about at all", async () => {
    const { db, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES ('birchwood labs', 'Birchwood Labs', 'x', 'Sample Road 1', 'Prague', 'prague', 'Czechia', '', 50.08, 14.44, ?, 'hand')").run(NOW.toISOString());
    expect(await bg.tick()).toBe("idle");
    expect(net.log).toHaveLength(0);
  });
});

describe("the pace", () => {
  test("every outside request is 5 s after the one before, Overpass 10 s after Overpass, whatever the service", async () => {
    const { db, clock, net, bg } = rig();
    for (const [i, c] of ["Birchwood Labs", "Alder Works", "Cedar Co"].entries()) job(db, { company: c, place: ["Prague, Czechia", "Brno, Czechia", "Ostrava, Czechia"][i] as string });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/wbsearchentities/, () => j({ search: [] }));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    for (let i = 0; i < 14; i++) if ((await bg.tick()) !== "worked") break;
    expect(net.log.length).toBeGreaterThan(6);
    const gaps = net.log.slice(1).map((l, i) => l.at - (net.log[i] as { at: number }).at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(GLOBAL_GAP_MS);
    const ov = net.log.filter((l) => /overpass/.test(l.url));
    expect(ov.length).toBeGreaterThan(1);
    for (let i = 1; i < ov.length; i++) expect(ov[i]!.at - ov[i - 1]!.at).toBeGreaterThanOrEqual(SERVICE_GAP_MS.overpass);
    expect(clock.t).toBeGreaterThan(+NOW);
  });

  test("an error or a 429 puts the service to rest, and the rest doubles; others go on; a good answer ends the rest", async () => {
    const { db, clock, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    job(db, { company: "Alder Works", place: "Brno, Czechia" });
    let overpassUp = false;
    net.on(/overpass/, () => (overpassUp ? overpassAnswer([]) : new Response("slow down", { status: 429 })));
    net.on(/wbsearchentities/, () => j({ search: [] }));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    expect(await bg.tick()).toBe("worked");
    const first = bg.status().errors.find((e) => e.service === "overpass")!;
    expect(first.message).toBe("HTTP 429");
    expect(Date.parse(first.until!) - clock.t).toBe(60_000);
    // While it rests, Overpass is not asked; the other steps go on.
    const before = net.count(/overpass/);
    for (let i = 0; i < 3; i++) await bg.tick();
    expect(net.count(/overpass/)).toBe(before);
    expect(net.count(/wbsearchentities/) + net.count(/ares/)).toBeGreaterThan(0);
    // Past the rest, it fails again: twice as long.
    clock.t += 61_000;
    await bg.tick();
    const second = bg.status().errors.find((e) => e.service === "overpass")!;
    expect(Date.parse(second.until!) - clock.t).toBe(120_000);
    // A good answer ends it.
    overpassUp = true;
    clock.t += 121_000;
    await bg.tick();
    expect(bg.status().errors.find((e) => e.service === "overpass")?.until).toBeNull();
    // Nothing was recorded for a step that did not answer.
    expect(db.query("SELECT COUNT(*) AS n FROM place_steps WHERE step = 'overpass' AND result = 'none'").get()).toEqual({ n: 1 });
  });

  test("Retry-After longer than the back-off is kept; the back-off never passes an hour", async () => {
    const { db, clock, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    net.on(/overpass/, () => new Response("", { status: 429, headers: { "retry-after": "600" } }));
    net.on(/wbsearchentities/, () => new Response("", { status: 500 }));
    await bg.tick();
    expect(Date.parse(bg.status().errors[0]!.until!) - clock.t).toBe(600_000);
    for (let i = 0; i < 12; i++) {
      clock.t += 4_000_000;
      await bg.tick();
    }
    for (const e of bg.status().errors) expect(Date.parse(e.until!) - clock.t).toBeLessThanOrEqual(3_600_000);
  });

  test("a daily cap stops the requests; 0 turns the worker off; the next day starts again", async () => {
    const { db, clock, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/wbsearchentities/, () => j({ search: [] }));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
    const put = (b: unknown) => app(new Request("http://x/api/places/background", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }));
    expect((await put({ cap: 2 })).status).toBe(200);
    const results: string[] = [];
    for (let i = 0; i < 6; i++) results.push(await bg.tick());
    // Two requests: one to Overpass, one to Nominatim (the shared geocoder, not the fake network).
    expect(net.log.length).toBe(1);
    expect(results).toContain("capped");
    expect(bg.status()).toMatchObject({ state: "paused", today: { requests: 2 }, cap: 2 });
    clock.t += DAY;
    expect(await bg.tick()).toBe("worked");
    expect((await put({ cap: 0 })).status).toBe(200);
    expect(await bg.tick()).toBe("off");
    expect(bg.status().state).toBe("off");
    expect((await put({ cap: -1 })).status).toBe(400);
  });

  test("it waits while the owner's request runs, and while paused", async () => {
    let busy = true;
    const { db, net, bg } = rig({ busy: () => busy });
    job(db, { company: "Birchwood Labs" });
    net.on(/overpass/, () => overpassAnswer([]));
    expect(await bg.tick()).toBe("busy");
    expect(net.log).toHaveLength(0);
    expect(bg.status()).toMatchObject({ state: "paused", why: expect.stringContaining("your request") });
    busy = false;
    bg.setPaused(true);
    expect(await bg.tick()).toBe("paused");
    expect(bg.status()).toMatchObject({ state: "paused", paused: true });
    bg.setPaused(false);
    expect(await bg.tick()).toBe("worked");
  });

  test("a worker that was never started sends nothing; the map service off keeps it off", async () => {
    const db = openDb(":memory:");
    person(db);
    job(db);
    const net = new Net(fakeClock());
    const bg = new PlacesBackground({ db, geocoder: () => new FakeGeo(), fetch: net.fetch, clock: fakeClock() });
    expect(await bg.tick()).toBe("off");
    expect(bg.status().state).toBe("off");
    bg.start(false);
    db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('geocoder', 'off')").run();
    expect(await bg.tick()).toBe("off");
    expect(net.log).toHaveLength(0);
  });

  test("stop ends the loop at once and cancels a sleep", async () => {
    const db = openDb(":memory:");
    person(db);
    const bg = new PlacesBackground({ db, geocoder: () => new FakeGeo(), fetch: new Net(fakeClock()).fetch, startDelayMs: 60_000 });
    bg.start();
    const began = performance.now();
    await bg.stop();
    expect(performance.now() - began).toBeLessThan(1000);
    expect(bg.status().state).toBe("off");
  });
});

describe("what it shows", () => {
  test("the status: waiting pairs, today, hit rate per source, the pair being asked, the last errors", async () => {
    const { db, net, bg } = rig();
    job(db, { company: "Birchwood Labs" });
    job(db, { company: "Alder Works" });
    net.on(/overpass/, () => overpassAnswer([office("Birchwood Labs", 50.08, 14.44)]));
    let now: any = null;
    net.on(/wbsearchentities/, () => ((now = bg.status().current), j({ search: [] })));
    expect(bg.status()).toMatchObject({ state: "running", waiting: 2, today: { requests: 0, pairs: 0, hits: 0 }, cap: 1500, current: null });
    await bg.tick();
    for (let i = 0; i < 6; i++) await bg.tick();
    expect(now).toMatchObject({ company: "Alder Works", city: "Prague", step: "wikidata" });
    const s = bg.status();
    expect(s.today.hits).toBe(1);
    expect(s.today.pairs).toBeGreaterThanOrEqual(1);
    expect(s.rates.find((r) => r.step === "overpass")).toMatchObject({ tried: 2, hits: 1 });
    expect(s.rates.map((r) => r.step)).toEqual(["overpass", "osm", "wikidata", "site", "register"]);
  });

  test("the activity log gets a line every 50 pairs, not one for each", async () => {
    const { db, net, bg, activity } = rig();
    for (let i = 0; i < SUMMARY_EVERY + 5; i++) job(db, { company: `Company ${String.fromCharCode(65 + (i % 26))}${i}` });
    net.on(/overpass/, () => overpassAnswer([]));
    net.on(/wbsearchentities/, () => j({ search: [] }));
    net.on(/ares/, () => j({ ekonomickeSubjekty: [] }));
    for (let i = 0; i < 700 && (await bg.tick()) === "worked"; i++);
    const lines = activity.jobs().filter((x) => x.kind === "places");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.result).toMatch(/^50 companies looked up, 0 places found/);
  });

  test("GET and PUT /api/places/background", async () => {
    const { db, bg } = rig();
    job(db);
    const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
    const get = async () => (await app(new Request("http://x/api/places/background"))).json() as Promise<any>;
    const first = await get();
    expect(first).toMatchObject({ state: "off", paused: false, cap: 1500, waiting: 1, today: { requests: 0 } });
    expect(first.rates).toHaveLength(5);
    const put = (b: unknown) => app(new Request("http://x/api/places/background", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }));
    expect(((await (await put({ paused: true, cap: 300 })).json()) as any)).toMatchObject({ paused: true, cap: 300 });
    expect((await put({ paused: "yes" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    // The pause is kept in the database: another worker on it sees it.
    expect(bg.status().paused).toBe(true);
  });
});
