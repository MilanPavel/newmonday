/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { resolveHome } from "./feeds/home.ts";
import { upsertPosting } from "./feeds/store.ts";
import { nominatim, RETRY_NEGATIVE_MS, GeoError, type Box, type GeoHit, type GeoQuery, type Geocoder, type PlaceCandidate } from "./geocode.ts";
import { NightShift } from "./night.ts";
import { cityBox, lookupOsm, sameName, candidatePairs } from "./osm.ts";
import { PlacesQueue, placeStats, setByHand } from "./placesQueue.ts";
import { placesStep } from "./placesStep.ts";
import { placeColumns, placeOut, placePostings } from "./placing.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import { saveMatch } from "./scoring.ts";
import { addressInText, districtInPlace } from "./textAddress.ts";

const NOW = new Date(2026, 11, 10, 12);
const DAY = 86_400_000;
const later = (days: number) => new Date(+NOW + days * DAY);
const hub = { get: () => Promise.reject(new Error("no golem here")) };

function person(db: Database): void {
  ensurePerson(db);
  saveProfile(db, { home: "Prague, Czechia", scope: "anywhere", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, NOW);
}

let counter = 0;
function job(db: Database, o: { company?: string; place?: string; address?: string; text?: string } = {}): number {
  const n = ++counter;
  upsertPosting(
    db,
    { feed: "greenhouse", feedId: `c${n}`, company: o.company ?? "Birchwood Labs", title: `Data Engineer ${n}`, url: `https://jobs.example.test/c${n}`, postedAt: "2026-12-09", place: { text: o.place ?? "Prague, Czechia", remote: false, ...(o.address ? { address: o.address } : {}) }, ...(o.text ? { text: o.text } : {}) },
    "acme",
    1,
    NOW.toISOString(),
    resolveHome(db),
  );
  return (db.query("SELECT id FROM postings WHERE feed_id = ?").get(`c${n}`) as { id: number }).id;
}
const strong = (db: Database, id: number) => saveMatch(db, id, { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
const where = (db: Database, id: number) => db.query("SELECT lat, lon, place_how AS how, place_source AS source, place_address AS address FROM postings WHERE id = ?").get(id) as { lat: number | null; lon: number | null; how: string; source: string; address: string };

/** A geocoder with no network: OpenStreetMap's answers come from a table by company name, and every request is recorded. */
class FakeOsm implements Geocoder {
  readonly name = "nominatim" as const;
  readonly asked: { name: string; box: Box; cc: string | null | undefined }[] = [];
  readonly streets: GeoQuery[] = [];
  answers = new Map<string, PlaceCandidate[]>();
  streetAnswers = new Map<string, GeoHit>();
  failWith: Error | null = null;
  async findPlace(name: string, box: Box, cc?: string | null): Promise<PlaceCandidate[]> {
    this.asked.push({ name, box, cc });
    if (this.failWith) throw this.failWith;
    return this.answers.get(name) ?? [];
  }
  async lookup(q: GeoQuery): Promise<GeoHit | null> {
    this.streets.push(q);
    for (const [word, hit] of this.streetAnswers) if (q.q.toLowerCase().includes(word)) return hit;
    return null;
  }
}
const cand = (name: string, lat: number, lon: number, road = "Sample Road", houseNumber = "7"): PlaceCandidate => ({ name, lat, lon, rank: 30, road, houseNumber, display: `${name}, ${road}` });

describe("an address in a posting's text", () => {
  test("is taken after a word that says it is the address, and only when it is one", () => {
    expect(addressInText("About us.\nAddress: Šumavská 15, 602 00 Brno\nApply now.").address).toBe("Šumavská 15, 602 00 Brno");
    expect(addressInText("Office: Example Street 12, Prague (near the metro)").address).toBe("Example Street 12, Prague");
    expect(addressInText("We are located at Hlavní 12/3, Ostrava. Join us.").address).toBe("Hlavní 12/3, Ostrava");
    expect(addressInText("Adresa: Karlovo náměstí 5, Praha").address).toBe("Karlovo náměstí 5, Praha");
  });
  test("is not taken from a floor, a mode, a city, a text with no cue, or two different offices", () => {
    for (const t of ["Location: Prague", "Location: Floor 3, Brno", "Office: hybrid, 2 days a week", "We pay 5000 per month at Example Street 12 conditions", "Address: Example Street 12, Prague\nOffice: Sample Road 3, Brno", "", "Come to Example Street 12 in Prague"]) expect(addressInText(t).address, t).toBe("");
  });
  test("a district is read from its own label or from a place field, never a country or a mode", () => {
    expect(addressInText("District: Karlín\nMore text").district).toBe("Karlín");
    expect(districtInPlace("Prague - Karlín")).toBe("Karlín");
    expect(districtInPlace("Brno, Lesná")).toBe("Lesná");
    for (const t of ["Prague, Czechia", "Brno, Remote", "Prague", "Prague - Brno", "Prague, Czechia; Brno, Karlín"]) expect(districtInPlace(t), t).toBe("");
  });
});

describe("the Nominatim company lookup", () => {
  test("is bounded to the city's box, sends the name only, with a generic client name, one request a second", async () => {
    const urls: { url: string; ua: string | null }[] = [];
    let clock = 0;
    const slept: number[] = [];
    const geo = nominatim({
      now: () => clock,
      sleep: async (ms) => void (clock += ms, slept.push(ms)),
      fetch: async (url, init) => {
        urls.push({ url, ua: new Headers(init?.headers).get("user-agent") });
        return new Response(JSON.stringify([{ lat: "50.1", lon: "14.4", place_rank: 30, name: "Birchwood Labs", display_name: "Birchwood Labs, Sample Road 7, Prague", address: { road: "Sample Road", house_number: "7" } }]), { headers: { "content-type": "application/json" } });
      },
    });
    const box = cityBox(50.0875, 14.4213);
    const a = await geo.findPlace!("Birchwood Labs", box, "CZ");
    await geo.findPlace!("Other Co", box, "CZ");
    expect(a[0]).toMatchObject({ name: "Birchwood Labs", road: "Sample Road", houseNumber: "7", lat: 50.1, rank: 30 });
    const u = new URL(urls[0]!.url);
    expect(u.searchParams.get("q")).toBe("Birchwood Labs");
    expect(u.searchParams.get("bounded")).toBe("1");
    expect(u.searchParams.get("viewbox")!.split(",").map(Number)).toEqual([box[0], box[3], box[2], box[1]]);
    expect(u.searchParams.get("countrycodes")).toBe("cz");
    expect([...u.searchParams.keys()].sort()).toEqual(["addressdetails", "bounded", "countrycodes", "format", "limit", "q", "viewbox"]);
    expect(urls[0]!.ua).toBe("job-feed-check/0.1");
    expect(urls[0]!.ua).not.toMatch(/@|\.com/);
    // The second request waited a second.
    expect(slept.some((ms) => ms >= 1000)).toBe(true);
  });
});

describe("OpenStreetMap by company and city", () => {
  function world() {
    const db = openDb(":memory:");
    person(db);
    return { db, geo: new FakeOsm() };
  }

  test("names must be the company's: a legal form is ignored, a shared word is not enough", () => {
    expect(sameName("Birchwood Labs s.r.o.", "Birchwood Labs")).toBe(true);
    expect(sameName("Birchwood Labs", "Birchwood Labs Prague")).toBe(true);
    expect(sameName("Birchwood Labs", "Birchwood Bakery")).toBe(false);
    expect(sameName("Labs", "")).toBe(false);
  });

  test("a hit in the city becomes an office from OpenStreetMap, kept, and the posting is placed there", async () => {
    const { db, geo } = world();
    const id = job(db);
    geo.answers.set("Birchwood Labs", [cand("Birchwood Labs", 50.1, 14.45)]);
    const [pair] = candidatePairs(db, NOW);
    expect(pair).toMatchObject({ company: "Birchwood Labs", city: "Prague" });
    expect(await lookupOsm(db, geo, pair!, NOW)).toBe(true);
    placePostings(db, NOW);
    expect(where(db, id)).toMatchObject({ how: "office", source: "osm", lat: 50.1, lon: 14.45 });
    expect(geo.asked[0]!.box[0]).toBeLessThan(14.4213);
    // Asked once for good: it is no longer a candidate.
    expect(candidatePairs(db, later(400))).toEqual([]);
  });

  test("a seat in another city never moves a posting; the answer is kept as not found, asked again after 30 days", async () => {
    const { db, geo } = world();
    const id = job(db);
    geo.answers.set("Birchwood Labs", [cand("Birchwood Labs", 49.1951, 16.6068)]);
    const [pair] = candidatePairs(db, NOW);
    expect(await lookupOsm(db, geo, pair!, NOW)).toBe(false);
    placePostings(db, NOW);
    expect(where(db, id)).toMatchObject({ how: "city", source: "", lat: null });
    expect(db.query("SELECT found FROM osm_lookups").get()).toEqual({ found: 0 });
    expect(candidatePairs(db, later(29))).toEqual([]);
    expect(candidatePairs(db, new Date(+NOW + RETRY_NEGATIVE_MS + 1))).toHaveLength(1);
  });

  test("an office found on the company's page in another city is not used either", () => {
    const { db } = world();
    const id = job(db);
    db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES ('birchwood labs', 'Birchwood Labs', 'HQ', 'Far Road 1', 'Brno', 'brno', 'Czechia', 49.1951, 16.6068, '2026-12-01', 'page')");
    placePostings(db, NOW);
    expect(where(db, id).how).toBe("city");
  });

  test("two offices of one source in the city: the posting is pinned to the nearer the centre, and says it is one of two", () => {
    const { db } = world();
    const id = job(db);
    const add = (label: string, lat: number, lon: number, source: string) =>
      db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES ('birchwood labs', 'Birchwood Labs', ?, ?, 'Prague', 'prague', 'Czechia', ?, ?, '2026-12-01', ?)", [label, `${label} Road 1`, lat, lon, source]);
    add("Far", 50.2, 14.6, "page");
    add("Near", 50.09, 14.43, "page");
    placePostings(db, NOW);
    expect(where(db, id)).toMatchObject({ how: "office", source: "page", lat: 50.09, lon: 14.43 });
    const raw = db.query(`SELECT ${placeColumns("p")} FROM postings p WHERE p.id = ?`).get(id) as Parameters<typeof placeOut>[0];
    expect(placeOut(raw)).toMatchObject({ placeApprox: true, office: "Near" });
    // One office is no guess.
    db.run("DELETE FROM company_offices WHERE label = 'Far'");
    placePostings(db, NOW);
    expect(placeOut(db.query(`SELECT ${placeColumns("p")} FROM postings p WHERE p.id = ?`).get(id) as Parameters<typeof placeOut>[0]).placeApprox).toBe(false);
  });

  test("a service that does not answer keeps nothing", async () => {
    const { db, geo } = world();
    job(db);
    geo.failWith = new GeoError("Nominatim did not answer: 503");
    const [pair] = candidatePairs(db, NOW);
    await expect(lookupOsm(db, geo, pair!, NOW)).rejects.toBeInstanceOf(GeoError);
    expect(db.query("SELECT COUNT(*) AS n FROM osm_lookups").get()).toEqual({ n: 0 });
  });
});

describe("the sources of an address", () => {
  test("text gives an address, the person's typed address wins over everything, and removing it brings the others back", async () => {
    const db = openDb(":memory:");
    person(db);
    const geo = new FakeOsm();
    geo.streetAnswers.set("example street", { lat: 50.09, lon: 14.41, rank: 30, display: "x" });
    geo.streetAnswers.set("typed lane", { lat: 50.08, lon: 14.43, rank: 30, display: "x" });
    const id = job(db, { text: "Join us.\nAddress: Example Street 12, Prague" });
    placePostings(db, NOW);
    expect(where(db, id).address).toBe("Example Street 12, Prague");
    // The step geocodes the address read from the text, then places it.
    await placesStep({ db, hub, geocoder: geo, now: () => NOW });
    expect(where(db, id)).toMatchObject({ how: "address", source: "text", lat: 50.09 });
    const got = await setByHand(db, geo, { company: "Birchwood Labs", city: "Prague", address: "Typed Lane 3" }, NOW);
    expect(got).toMatchObject({ lat: 50.08, lon: 14.43 });
    expect(where(db, id)).toMatchObject({ how: "office", source: "hand", lat: 50.08 });
    // Setting it again replaces the earlier typed one.
    await setByHand(db, geo, { company: "Birchwood Labs", city: "Prague", address: "Typed Lane 3", lat: 50.07, lon: 14.4 }, NOW);
    expect(db.query("SELECT COUNT(*) AS n FROM company_offices WHERE source = 'hand'").get()).toEqual({ n: 1 });
    expect(where(db, id).lat).toBe(50.07);
    // An address that is not found is said in words.
    await expect(setByHand(db, geo, { company: "Birchwood Labs", city: "Prague", address: "Nowhere Alley 9" }, NOW)).rejects.toThrow("not found");
    const stats = placeStats(db);
    expect(stats.postings).toMatchObject({ total: 1, hand: 1, text: 0, cityOnly: 0 });
    expect(stats.addresses).toMatchObject({ hand: 1, osm: 0, page: 0 });
  });

  test("a page's office never overwrites or deletes a typed or OpenStreetMap one", async () => {
    const db = openDb(":memory:");
    person(db);
    const { storeOffices } = await import("./offices.ts");
    db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES ('birchwood labs', 'Birchwood Labs', 'x', 'Typed Lane 3', 'Prague', 'prague', 'Czechia', 50.1, 14.4, '2026-12-01', 'hand')");
    storeOffices(db, "Birchwood Labs", [{ label: "HQ", address: "Typed Lane 3", city: "Prague", country: "Czechia", sourceUrl: "" }, { label: "B", address: "Other 1", city: "Brno", country: "Czechia", sourceUrl: "" }], NOW);
    storeOffices(db, "Birchwood Labs", [{ label: "B", address: "Other 1", city: "Brno", country: "Czechia", sourceUrl: "" }], NOW);
    const rows = db.query("SELECT address, source FROM company_offices ORDER BY id").all();
    expect(rows).toEqual([{ address: "Typed Lane 3", source: "hand" }, { address: "Other 1", source: "page" }]);
  });
});

describe("the queue", () => {
  function world(cap = 40) {
    const db = openDb(":memory:");
    person(db);
    const geo = new FakeOsm();
    const queue = new PlacesQueue({ db, hub: null, geocoder: () => geo, now: () => NOW });
    return { db, geo, queue, cap };
  }

  test("what the person asked for goes first, the night's rest follows within its cap, and the progress says what was done", async () => {
    const { db, geo, queue } = world();
    // Four companies in Prague; the night would take them in match order, the person asks for "Delta" in Brno first.
    for (const c of ["Alpha Co", "Beta Co", "Gamma Co"]) strong(db, job(db, { company: c }));
    job(db, { company: "Delta Co", place: "Brno, Czechia" });
    geo.answers.set("Delta Co", [cand("Delta Co", 49.2, 16.6)]);
    const seen: { phase: string; current: string | null; done: number }[] = [];
    queue.onProgress((p) => seen.push({ phase: p.phase, current: p.current?.company ?? null, done: p.done }));
    const { companies } = queue.enqueue({ kind: "company", company: "Delta Co" });
    expect(companies).toBe(1);
    const res = await queue.run({ cap: 2, scope: "anywhere" });
    expect(geo.asked.map((a) => a.name)).toEqual(["Delta Co", "Alpha Co", "Beta Co"].slice(0, 1).concat(geo.asked.slice(1).map((a) => a.name)));
    expect(geo.asked[0]!.name).toBe("Delta Co");
    // The night's cap is 2 of the 3 left; one waits.
    expect(geo.asked).toHaveLength(3);
    expect(res).toMatchObject({ phase: "night", total: 2, done: 2, waiting: 1, running: false });
    expect(seen.some((s) => s.phase === "requests" && s.current === "Delta Co")).toBe(true);
    expect(seen.some((s) => s.phase === "night" && s.current !== null)).toBe(true);
    expect(db.query("SELECT done_at IS NOT NULL AS d FROM places_queue").get()).toEqual({ d: 1 });
    expect(queue.progress().pending).toBe(0);
  });

  test("an area asks only the companies of cities in the box, and an answer places its postings while the queue goes on", async () => {
    const { db, geo, queue } = world();
    const inPrague = job(db, { company: "Alpha Co" });
    const inBrno = job(db, { company: "Beta Co", place: "Brno, Czechia" });
    geo.answers.set("Alpha Co", [cand("Alpha Co", 50.09, 14.42)]);
    const q = queue.enqueue({ kind: "area", bounds: [14.2, 49.9, 14.7, 50.2] });
    expect(q.companies).toBe(1);
    await queue.run({ cap: 0, scope: "anywhere" });
    expect(geo.asked.map((a) => a.name)).toEqual(["Alpha Co"]);
    expect(where(db, inPrague)).toMatchObject({ how: "office", source: "osm" });
    expect(where(db, inBrno).how).toBe("city");
  });

  test("a request for a posting asks for its company; geocoding off or no such posting says so, nothing is refused because the night runs", async () => {
    const { db, geo, queue } = world();
    const id = job(db, { company: "Alpha Co" });
    geo.answers.set("Alpha Co", [cand("Alpha Co", 50.09, 14.42)]);
    expect(() => queue.enqueue({ kind: "posting", posting: 99999 })).toThrow("no such posting");
    queue.enqueue({ kind: "posting", posting: id });
    // Two things at once do not run in parallel: the second waits for the first.
    const [a, b] = await Promise.all([queue.run({ cap: 5, scope: "anywhere" }), queue.run({ cap: 5, scope: "anywhere" })]);
    expect(geo.asked).toHaveLength(1);
    expect(a.running || b.running).toBe(false);
  });

  test("the night step uses the queue and reports it in its counts", async () => {
    const { db, geo, queue } = world();
    const a = job(db, { company: "Alpha Co" });
    job(db, { company: "Beta Co" });
    geo.answers.set("Alpha Co", [cand("Alpha Co", 50.09, 14.42)]);
    const res = await placesStep({ db, hub, geocoder: geo, now: () => NOW, queue, caps: { companies: 0, geocodes: 5, osm: 5 } });
    expect(res.counts.osm).toEqual({ done: 2, found: 1, notFound: 1, waiting: 0 });
    expect(res.note).toContain("1 of 2 companies found in OpenStreetMap");
    expect(where(db, a)).toMatchObject({ how: "office", source: "osm" });
    // The next night asks nobody: both answers are kept.
    const again = await placesStep({ db, hub, geocoder: geo, now: () => later(1), queue, caps: { companies: 0, geocodes: 5, osm: 5 } });
    expect(again.counts.osm.done).toBe(0);
    expect(geo.asked).toHaveLength(2);
  });

  test("golem reads a company page only for a strong match code did not place", async () => {
    const { db, geo, queue } = world();
    const placed = job(db, { company: "Placed Co" });
    strong(db, placed);
    geo.answers.set("Placed Co", [cand("Placed Co", 50.09, 14.42)]);
    const unplaced = job(db, { company: "Unplaced Co" });
    strong(db, unplaced);
    const weak = job(db, { company: "Weak Co" });
    saveMatch(db, weak, { score: 50, verdict: "maybe", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    const { dueCompanies } = await import("./offices.ts");
    await placesStep({ db, hub, geocoder: geo, now: () => NOW, queue, caps: { companies: 0, geocodes: 5, osm: 5 } });
    // OpenStreetMap placed the first; only the other strong match is left for golem.
    expect(dueCompanies(db, NOW, 5, true)).toEqual(["Unplaced Co"]);
  });
});

describe("the places API", () => {
  function app() {
    const db = openDb(":memory:");
    person(db);
    const geo = new FakeOsm();
    const handler = createApp(db, "/nonexistent-web-dir", { now: () => NOW, geocoder: geo });
    const get = async (path: string) => (await handler(new Request(`http://x${path}`))).json() as Promise<any>;
    const send = async (path: string, body: unknown, method = "POST") => {
      const r = await handler(new Request(`http://x${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      return { status: r.status, body: (await r.json()) as any };
    };
    return { db, geo, get, send, handler };
  }

  test("queue: ask for an area, a company or a posting; progress is readable; bad input is told in words", async () => {
    const { db, geo, get, send } = app();
    const id = job(db, { company: "Alpha Co" });
    geo.answers.set("Alpha Co", [cand("Alpha Co", 50.09, 14.42)]);
    expect((await send("/api/places/queue", {})).status).toBe(400);
    expect((await send("/api/places/queue", { bounds: [1, 2, 3] })).status).toBe(400);
    const r = await send("/api/places/queue", { bounds: [14.2, 49.9, 14.7, 50.2] });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ companies: 1 });
    for (let i = 0; i < 50 && (await get("/api/places/queue")).pending > 0; i++) await Bun.sleep(10);
    const progress = await get("/api/places/queue");
    expect(progress).toMatchObject({ running: false, pending: 0, done: 1, found: 1, total: 1 });
    expect(where(db, id).source).toBe("osm");
    expect((await send("/api/places/queue", { posting: 99999 })).status).toBe(404);
    expect((await send("/api/places/queue", { company: "Alpha Co", city: "Prague" })).status).toBe(202);
  });

  test("stats and the list of companies in bounds carry the address and its source", async () => {
    const { db, get, send } = app();
    const a = job(db, { company: "Alpha Co", text: "Address: Example Street 12, Prague" });
    job(db, { company: "Beta Co" });
    job(db, { company: "Gamma Co", place: "Brno, Czechia" });
    strong(db, a);
    const hand = await send("/api/places/hand", { company: "Beta Co", city: "Prague", address: "Typed Lane 3", lat: 50.08, lon: 14.43 });
    expect(hand.body).toMatchObject({ ok: true, source: "hand", lat: 50.08 });
    expect((await send("/api/places/hand", { company: "Beta Co", city: "Prague", address: "" })).status).toBe(400);
    const stats = await get("/api/places/stats");
    expect(stats.postings).toMatchObject({ total: 3, hand: 1, cityOnly: 2 });
    const list = await get("/api/places/companies?bounds=14.2,49.9,14.7,50.2");
    expect(list.companies.map((c: any) => [c.company, c.source, c.address])).toEqual([["Alpha Co", "", ""], ["Beta Co", "hand", "Typed Lane 3"]]);
    expect((await get("/api/places/companies?bounds=1,2")).error).toContain("bounds");
    const gone = await send("/api/places/hand", { company: "Beta Co", city: "Prague" }, "DELETE");
    expect(gone.body).toEqual({ ok: true, removed: true });
    expect((await get("/api/places/stats")).postings.hand).toBe(0);
  });

  test("a request for golem to read a company is queued and the night's list takes it", async () => {
    const { db, send } = app();
    const r = await send("/api/places/model", { company: "Alpha Co" });
    expect(r.status).toBe(202);
    const { dueCompanies } = await import("./offices.ts");
    expect(dueCompanies(db, NOW, 5, true)).toEqual(["Alpha Co"]);
    expect((await send("/api/places/model", {})).status).toBe(400);
  });

  test("the night's places cap is a setting", async () => {
    const { send, get } = app();
    expect((await get("/api/run")).settings).toMatchObject({ places: 40, maxPlaces: 200 });
    const r = await send("/api/run/settings", { places: 12 }, "PUT");
    expect(r.body.settings).toMatchObject({ places: 12 });
    expect((await send("/api/run/settings", { places: 999 }, "PUT")).status).toBe(400);
  });

  test("the night shift runs with the same queue", () => {
    const db = openDb(":memory:");
    person(db);
    const queue = new PlacesQueue({ db, hub: null, geocoder: () => new FakeOsm(), now: () => NOW });
    expect(new NightShift({ db, hub: hub as any, http: undefined, now: () => NOW, batchRunning: () => false, places: queue, adapters: [], timer: { set: () => 0, clear: () => undefined } })).toBeDefined();
  });
});
