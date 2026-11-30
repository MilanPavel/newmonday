/* eslint-disable @typescript-eslint/no-explicit-any -- the rows are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDb } from "./db.ts";
import { resolveHome } from "./feeds/home.ts";
import { upsertPosting } from "./feeds/store.ts";
import type { Box, GeoHit, GeoQuery, Geocoder, PlaceCandidate } from "./geocode.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { attachStoredOffices, listOffices, storeOffices } from "./offices.ts";
import { lookupOsm, candidatePairs } from "./osm.ts";
import { companiesIn, PlacesQueue } from "./placesQueue.ts";
import { mergeOffices, placePostings } from "./placing.ts";
import { ensurePerson, saveProfile } from "./profile.ts";

// Made-up companies only. Acme is shaped like what was seen: one company, offices from the page and OpenStreetMap, postings in one and in several cities.
const NOW = new Date(2026, 11, 10, 12);
const WORLD: Box = [-180, -85, 180, 85];

function world(home = "Prague, Czechia"): Database {
  const db = openDb(":memory:");
  ensurePerson(db);
  saveProfile(db, { home, scope: "anywhere", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, NOW);
  return db;
}

let counter = 0;
function job(db: Database, o: { company?: string; place?: string } = {}): number {
  const n = ++counter;
  upsertPosting(db, { feed: "greenhouse", feedId: `r${n}`, company: o.company ?? "Acme", title: `Data Engineer ${n}`, url: `https://jobs.example.test/r${n}`, postedAt: "2026-12-09", place: { text: o.place ?? "Prague, Czechia", remote: false } }, "acme", 1, NOW.toISOString(), resolveHome(db));
  return (db.query("SELECT id FROM postings WHERE feed_id = ?").get(`r${n}`) as { id: number }).id;
}
const where = (db: Database, id: number) => db.query("SELECT lat, lon, place_how AS how, place_source AS source, office_id AS office FROM postings WHERE id = ?").get(id) as { lat: number | null; lon: number | null; how: string; source: string; office: number | null };
const offices = (db: Database, company = "Acme") => listOffices(db, company);
const osmOffice = (db: Database, address: string, city: string, lat: number, lon: number, company = "Acme") =>
  db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES (?, ?, ?, ?, ?, ?, 'Czechia', '', ?, ?, ?, 'osm')").run(company.toLowerCase(), company, company, address, city, city.toLowerCase(), lat, lon, NOW.toISOString());
const page = (address: string, city: string) => ({ label: city, address, city, country: "Czechia", sourceUrl: "" });

describe("a posting that lists several cities", () => {
  test("takes the company's office in the city nearest home, else the first listed city that has one, and never an office elsewhere", () => {
    const db = world("Brno, Czechia");
    const both = job(db, { place: "Prague, Czechia; Brno, Czechia" });
    const three = job(db, { place: "Prague, Czechia; Brno, Czechia; Ostrava, Czechia" });
    // The first entry names no city, only a country: it is not a city.
    db.query("UPDATE postings SET places = ? WHERE id = ?").run(JSON.stringify([{ city: null, cc: "CZ", lat: null, lon: null }, ...JSON.parse((db.query("SELECT places FROM postings WHERE id = ?").get(three) as any).places)]), three);
    osmOffice(db, "Example Street 1", "Prague", 50.1, 14.45);
    placePostings(db, NOW);
    // Only Prague has an office: the first listed city with one.
    expect(where(db, both)).toMatchObject({ how: "office", lat: 50.1, source: "osm" });
    expect(where(db, three)).toMatchObject({ how: "office", lat: 50.1 });
    // Now Brno has one too, and Brno is the home city.
    osmOffice(db, "Sample Road 3", "Brno", 49.2, 16.6);
    placePostings(db, NOW);
    expect(where(db, both)).toMatchObject({ how: "office", lat: 49.2, lon: 16.6 });
    expect(where(db, three)).toMatchObject({ how: "office", lat: 49.2 });
  });

  test("an office in a city the posting does not list is not used", () => {
    const db = world();
    const id = job(db, { place: "Prague, Czechia; Brno, Czechia" });
    osmOffice(db, "Sample Road 3", "Ostrava", 49.83, 18.28);
    placePostings(db, NOW);
    expect(where(db, id)).toMatchObject({ how: "city", lat: null, office: null });
  });

  test("OpenStreetMap is asked about the city nearest home for such a posting", () => {
    const db = world();
    job(db, { place: "Prague, Czechia; Brno, Czechia" });
    expect(candidatePairs(db, NOW).map((p) => [p.company, p.cityKey])).toEqual([["Acme", "prague"]]);
  });
});

describe("the Companies table", () => {
  function acme(): Database {
    const db = world();
    for (let i = 0; i < 2; i++) job(db, { place: "Prague, Czechia" });
    for (let i = 0; i < 2; i++) job(db, { place: "Prague, Czechia; Brno, Czechia" });
    // The page's office, spelled with no diacritics and never geocoded; Brno's too; OpenStreetMap's, with a point.
    storeOffices(db, "Acme", [page("Na Prikope 959/27", "Prague"), page("Sample Road 3", "Brno")], NOW);
    osmOffice(db, "Na Příkopě 959/27", "Prague", 50.083, 14.43);
    db.query("INSERT INTO osm_lookups (company_key, city_key, company, city, found, address, lat, lon, fetched_at) VALUES ('acme', 'prague', 'Acme', 'Prague', 1, 'x', 50.083, 14.43, ?)").run(NOW.toISOString());
    mergeOffices(db);
    placePostings(db, NOW);
    return db;
  }

  test("one row per company and city shows the office whatever the postings' state, and agrees with the lookup line", () => {
    const db = acme();
    const rows = companiesIn(db, WORLD).filter((r) => r.company === "Acme");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ city: "Prague", postings: 4, address: "Na Příkopě 959/27", source: "osm", notFound: false, unmapped: "" });
    // Even a posting that was left city-only does not turn the row back to "not looked up".
    db.query("UPDATE postings SET place_how = 'city', office_id = NULL, lat = NULL, lon = NULL, place_source = ''").run();
    expect(companiesIn(db, WORLD)[0]).toMatchObject({ postings: 4, address: "Na Příkopě 959/27", source: "osm" });
  });

  test("not looked up only when nothing was asked and no office exists; not found when asked and nothing came back; the page's address that is not on the map is said", () => {
    const db = world();
    job(db, { company: "Birch Ltd" });
    job(db, { company: "Cedar Ltd" });
    job(db, { company: "Dune Ltd" });
    db.query("INSERT INTO osm_lookups (company_key, city_key, company, city, found, address, lat, lon, fetched_at) VALUES ('cedar ltd', 'prague', 'Cedar Ltd', 'Prague', 0, '', NULL, NULL, ?)").run(NOW.toISOString());
    storeOffices(db, "Dune Ltd", [page("Sample Road 9", "Prague")], NOW);
    placePostings(db, NOW);
    const by = Object.fromEntries(companiesIn(db, WORLD).map((r) => [r.company, r]));
    expect(by["Birch Ltd"]).toMatchObject({ address: "", notFound: false, lookedUp: false, unmapped: "" });
    expect(by["Cedar Ltd"]).toMatchObject({ address: "", notFound: true, lookedUp: true });
    expect(by["Dune Ltd"]).toMatchObject({ address: "", notFound: false, unmapped: "Sample Road 9" });
  });

  test("a company in two cities is two rows; a multi-city posting counts in the city it is placed in", () => {
    const db = world();
    job(db, { place: "Brno, Czechia" });
    job(db, { place: "Prague, Czechia; Brno, Czechia" });
    osmOffice(db, "Sample Road 3", "Brno", 49.2, 16.6);
    placePostings(db, NOW);
    const rows = companiesIn(db, WORLD);
    // The posting listing Prague and Brno is placed at the Brno office (the only one), so it counts in Brno.
    expect(rows.map((r) => [r.city, r.postings, r.address])).toEqual([["Brno", 2, "Sample Road 3"]]);
    job(db, { place: "Prague, Czechia" });
    placePostings(db, NOW);
    expect(companiesIn(db, WORLD).map((r) => [r.city, r.postings]).sort()).toEqual([["Brno", 2], ["Prague", 1]]);
  });
});

describe("the same address from two sources", () => {
  test("is one office: the one with the point stays, and a page read does not bring the copy back", () => {
    const db = world();
    job(db);
    storeOffices(db, "Acme", [page("Na Prikope 959/27", "Prague")], NOW);
    osmOffice(db, "Na Příkopě 959/27", "Prague", 50.083, 14.43);
    expect(offices(db)).toHaveLength(2);
    expect(mergeOffices(db)).toBe(1);
    expect(offices(db).map((o) => [o.source, o.address, o.lat])).toEqual([["osm", "Na Příkopě 959/27", 50.083]]);
    storeOffices(db, "Acme", [page("na  PRIKOPE 959/27", "Prague")], NOW);
    expect(offices(db)).toHaveLength(1);
    placePostings(db, NOW);
    expect(db.query("SELECT COUNT(*) AS n FROM postings WHERE place_how = 'office'").get()).toEqual({ n: 1 });
  });

  test("the typed address wins over the other sources of the same address", () => {
    const db = world();
    storeOffices(db, "Acme", [page("Na Prikope 959/27", "Prague")], NOW);
    db.query("UPDATE company_offices SET lat = 50.0, lon = 14.0").run();
    osmOffice(db, "Na Příkopě 959/27", "Prague", 50.083, 14.43);
    db.query("UPDATE company_offices SET source = 'hand' WHERE source = 'osm'").run();
    mergeOffices(db);
    expect(offices(db).map((o) => o.source)).toEqual(["hand"]);
  });

  test("an OpenStreetMap hit at the page's address replaces the page's copy; the start repairs what was stored twice", async () => {
    const db = world();
    job(db);
    storeOffices(db, "Acme", [page("Na Prikope 959/27", "Prague")], NOW);
    const geo: Geocoder = { name: "nominatim", lookup: async () => null, findPlace: async (): Promise<PlaceCandidate[]> => [{ name: "Acme", lat: 50.083, lon: 14.43, rank: 30, road: "Na Příkopě", houseNumber: "959/27", display: "Acme" }] };
    const pair = { companyKey: "acme", company: "Acme", cityKey: "prague", city: "Prague", cc: "CZ", lat: 50.0755, lon: 14.4378, strong: false };
    expect(await lookupOsm(db, geo, pair, NOW)).toBe(true);
    expect(offices(db).map((o) => [o.source, o.address])).toEqual([["osm", "Na Příkopě 959/27"]]);
    // Stored twice by an older version: one start puts it right.
    storeOffices(db, "Acme", [page("Example Street 5", "Prague")], NOW);
    db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, found_at, source) VALUES ('acme', 'Acme', 'x', 'EXAMPLE street  5', 'Prague', 'prague', 'Czechia', '', ?, 'page')").run(NOW.toISOString());
    expect(offices(db)).toHaveLength(3);
    attachStoredOffices(db, NOW);
    expect(offices(db)).toHaveLength(2);
  });
});

/** golem's side for find_offices only: answers from a table, never a model. */
class OfficeRuns implements GolemRuns {
  answer_ = new Map<string, unknown[]>();
  chat(): AsyncIterable<string> {
    throw new Error("no chat");
  }
  async start(_name: WorkflowName, input: Record<string, unknown>) {
    return `off_${String(input["company"])}`;
  }
  async status(id: string) {
    return { id, state: "completed" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    return { offices: this.answer_.get(id.slice(4)) ?? [], note: "" };
  }
  async *events(): AsyncGenerator<RunEvent> {
    yield { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}
class StreetGeo implements Geocoder {
  readonly name = "nominatim" as const;
  readonly asked: GeoQuery[] = [];
  answers = new Map<string, GeoHit>();
  async lookup(q: GeoQuery): Promise<GeoHit | null> {
    this.asked.push(q);
    for (const [word, hit] of this.answers) if (q.q.toLowerCase().includes(word)) return hit;
    return null;
  }
}

describe("golem's page read, asked for by the person", () => {
  test("the offices it returned are put on the map at once, the postings placed, and an address that is not found is said in its row", async () => {
    const db = world();
    const prague = job(db, { place: "Prague, Czechia; Brno, Czechia" });
    const brno = job(db, { place: "Brno, Czechia" });
    const runs = new OfficeRuns();
    runs.answer_.set("Acme", [
      { label: "Prague", address: "Na Prikope 959/27", city: "Prague", country: "Czechia", source_url: "" },
      { label: "Brno", address: "Nowhere Lane 1", city: "Brno", country: "Czechia", source_url: "" },
    ]);
    const geo = new StreetGeo();
    geo.answers.set("prikope", { lat: 50.083, lon: 14.43, rank: 30, display: "x" });
    const queue = new PlacesQueue({ db, hub: { get: async () => runs }, geocoder: () => geo, now: () => NOW });
    const { id } = queue.enqueue({ kind: "model", company: "Acme" });
    for (let i = 0; i < 100 && queue.progress().pending > 0; i++) await Bun.sleep(10);
    expect(geo.asked).toHaveLength(2);
    expect(offices(db).map((o) => [o.address, o.lat !== null])).toEqual([["Na Prikope 959/27", true], ["Nowhere Lane 1", false]]);
    expect(where(db, prague)).toMatchObject({ how: "office", lat: 50.083, source: "page" });
    expect(where(db, brno)).toMatchObject({ how: "city", lat: null });
    expect(db.query("SELECT note FROM places_queue WHERE id = ?").get(id)).toEqual({ note: "2 offices found, 1 of 2 new addresses on the map" });
    const rows = companiesIn(db, WORLD);
    expect(rows.find((r) => r.city === "Prague")).toMatchObject({ address: "Na Prikope 959/27", source: "page", postings: 1 });
    expect(rows.find((r) => r.city === "Brno")).toMatchObject({ address: "", unmapped: "Nowhere Lane 1", notFound: false, lookedUp: false });
    // Asked again: nothing is sent to the geocoder for what it already said no to.
    queue.enqueue({ kind: "model", company: "Acme" });
    for (let i = 0; i < 100 && queue.progress().pending > 0; i++) await Bun.sleep(10);
    expect(geo.asked).toHaveLength(2);
  });

  test("with the map service off the addresses are kept without a point and the progress says so", async () => {
    const db = world();
    job(db);
    const runs = new OfficeRuns();
    runs.answer_.set("Acme", [{ label: "Prague", address: "Na Prikope 959/27", city: "Prague", country: "Czechia", source_url: "" }]);
    const queue = new PlacesQueue({ db, hub: { get: async () => runs }, geocoder: () => ({ name: "off", lookup: async () => null }), now: () => NOW });
    queue.enqueue({ kind: "model", company: "Acme" });
    for (let i = 0; i < 100 && queue.progress().pending > 0; i++) await Bun.sleep(10);
    expect(queue.progress().error).toContain("not on the map");
    expect(companiesIn(db, WORLD)[0]).toMatchObject({ unmapped: "Na Prikope 959/27" });
  });
});
