/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { adapterOf } from "./feeds/adapters.ts";
import { resolveHome } from "./feeds/home.ts";
import { upsertPosting } from "./feeds/store.ts";
import type { FeedPosting } from "./feeds/types.ts";
import { activeGeocoder, cacheKey, geocode, GeoError, geocoderSetting, MIN_RANK, nominatim, NOMINATIM_GAP_MS, OFF, RETRY_NEGATIVE_MS, setGeocoder, spacer, type GeoHit, type GeoQuery, type Geocoder } from "./geocode.ts";
import type { GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { NightShift } from "./night.ts";
import { attachStoredOffices, companyCities, dueCompanies, findOffices, listOffices, readOffices, requestOffices, storeOffices, REREAD_MS } from "./offices.ts";
import { addressQuery, cityKey, placePostings, postingQuery, streetAddressIn } from "./placing.ts";
import { placesStep, DEFAULT_CAPS } from "./placesStep.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import { saveMatch } from "./scoring.ts";

const NOW = new Date(2026, 11, 10, 12);
const DAY = 86_400_000;
const later = (days: number) => new Date(+NOW + days * DAY);

const house = JSON.parse(readFileSync(new URL("./fixtures/nominatim_house.json", import.meta.url), "utf8")) as unknown;

/** A person whose home, name and wishes must never reach a geocoder or golem. */
const SECRET_HOME = "Ostrava, Czechia";
const SECRET_NAME = "Quillon Hartwell";
const SECRET_WISH = "zebrafinch-wish";

function person(db: Database): void {
  ensurePerson(db);
  saveProfile(db, { home: SECRET_HOME, scope: "anywhere", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [SECRET_WISH], avoid: [] } }, NOW);
  db.query("UPDATE people SET name = ?").run(SECRET_NAME);
}

let counter = 0;
function job(db: Database, o: { company?: string; place?: string; address?: string; remote?: boolean | null; title?: string; structured?: { city?: string; cc?: string; lat?: number; lon?: number }[] } = {}): number {
  const n = ++counter;
  const p: FeedPosting = {
    feed: "greenhouse",
    feedId: `t${n}`,
    company: o.company ?? "Acme",
    title: o.title ?? `Data Engineer ${n}`,
    url: `https://jobs.example.test/${n}`,
    postedAt: "2026-12-09",
    place: { text: o.place ?? "Prague, Czechia", remote: o.remote ?? false, ...(o.address ? { address: o.address } : {}), ...(o.structured ? { structured: o.structured } : {}) },
  };
  upsertPosting(db, p, "acme", 1, NOW.toISOString(), resolveHome(db));
  return (db.query("SELECT id FROM postings WHERE feed_id = ?").get(`t${n}`) as { id: number }).id;
}

const row = (db: Database, id: number) => db.query("SELECT lat, lon, place_how AS how, office_id AS office, place_address AS address FROM postings WHERE id = ?").get(id) as { lat: number | null; lon: number | null; how: string; office: number | null; address: string };

/** A geocoder that answers from a table of address words, and records every query it was sent. Never the network. */
class FakeGeo implements Geocoder {
  readonly name = "nominatim" as const;
  readonly asked: GeoQuery[] = [];
  answers = new Map<string, GeoHit | null>();
  failWith: Error | null = null;
  async lookup(q: GeoQuery): Promise<GeoHit | null> {
    this.asked.push(q);
    if (this.failWith) throw this.failWith;
    for (const [word, hit] of this.answers) if (q.q.toLowerCase().includes(word)) return hit;
    return null;
  }
}
const at = (lat: number, lon: number, rank = 30): GeoHit => ({ lat, lon, rank, display: "x" });

describe("migration 12", () => {
  test("adds the posting's place and the tables of offices and the geocode cache", () => {
    const db = openDb(":memory:");
    const cols = (t: string) => (db.query(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("postings")).toEqual(expect.arrayContaining(["lat", "lon", "place_how", "place_address", "office_id", "place_step"]));
    expect(cols("company_offices")).toEqual(expect.arrayContaining(["company_key", "label", "address", "city_key", "lat", "lon", "source_url"]));
    expect(cols("geocode_cache")).toEqual(expect.arrayContaining(["query", "found", "lat", "lon", "fetched_at"]));
  });
});

describe("an address in a place string", () => {
  test("is found next to a city, and only when one place holds it", () => {
    expect(streetAddressIn("Šumavská 15, Brno")).toBe("Šumavská 15, Brno");
    expect(streetAddressIn("Hlavní 12/3, Ostrava, Czechia")).toBe("Hlavní 12/3, Ostrava, Czechia");
    expect(streetAddressIn("221 Baker Street, London")).toBe("221 Baker Street, London");
    expect(streetAddressIn("Brno; Karlovo náměstí 5, Prague")).toBe("Karlovo náměstí 5, Prague");
  });
  test("is not found in a city, a mode or two offices", () => {
    for (const t of ["Prague", "Prague 5", "Praha 4 - Pankrác", "Brno, Czechia", "Remote - Timezone UTC+2", "Hybrid (2 days)", "Floor 3, Brno", "Šumavská 15, Brno; Hlavní 2, Prague", ""]) expect(streetAddressIn(t), t).toBe("");
  });
});

describe("feeds that give an address", () => {
  test("Ashby's street line and SmartRecruiters' address ride on the place", async () => {
    const ashby = await adapterOf("ashby").fetch(
      { name: "Acme", slug: "acme" },
      { getJson: async () => ({ json: { jobs: [{ id: "a1", title: "Engineer", jobUrl: "https://x.example.test/a1", location: "Prague", address: { postalAddress: { streetAddress: "Example Street 12", addressCountry: "Czechia" } } }] } }) },
    );
    expect(ashby.postings[0]?.place.address).toBe("Example Street 12");
    const sr = await adapterOf("smartrecruiters").fetch(
      { name: "Acme", slug: "acme" },
      { getJson: async () => ({ json: { totalFound: 1, content: [{ id: "s1", name: "Engineer", location: { city: "Brno", country: "cz", address: "Sample Road 3" } }] } }) },
    );
    expect(sr.postings[0]?.place.address).toBe("Sample Road 3");
  });

  test("a posting keeps the feed's address, or the one in its place text, in place_address", () => {
    const db = openDb(":memory:");
    expect(row(db, job(db, { address: "Example Street 12" })).address).toBe("Example Street 12");
    expect(row(db, job(db, { place: "Šumavská 15, Brno" })).address).toBe("Šumavská 15, Brno");
    expect(row(db, job(db, { place: "Brno" })).address).toBe("");
  });
});

describe("the Nominatim geocoder", () => {
  function service(answer: () => Response | Promise<Response> = () => Response.json(house)) {
    const seen: { url: URL; headers: Headers; at: number }[] = [];
    const clock = { t: 1_000_000 };
    const slept: number[] = [];
    const fetched = async (url: string, init?: RequestInit) => {
      seen.push({ url: new URL(url), headers: new Headers(init?.headers), at: clock.t });
      return answer();
    };
    const sleep = async (ms: number) => {
      slept.push(ms);
      clock.t += ms;
    };
    return { seen, clock, slept, geo: nominatim({ fetch: fetched, sleep, now: () => clock.t }) };
  }

  test("reads the recorded answer: a point, its rank and its name", async () => {
    const s = service();
    const hit = await s.geo.lookup({ q: "Staroměstské náměstí 1, Praha, Czechia", cc: "CZ" });
    expect(hit).toEqual({ lat: 50.086913, lon: 14.420361, rank: 30, display: expect.stringContaining("Staroměstské náměstí") });
  });

  test("sends the address and the country, a generic agent that names no one, and nothing else", async () => {
    const s = service();
    await s.geo.lookup({ q: "Staroměstské náměstí 1, Praha", cc: "CZ" });
    const [one] = s.seen;
    expect(one!.url.origin + one!.url.pathname).toBe("https://nominatim.openstreetmap.org/search");
    expect(Object.fromEntries(one?.url.searchParams ?? [])).toEqual({ q: "Staroměstské náměstí 1, Praha", format: "jsonv2", limit: "1", addressdetails: "0", countrycodes: "cz" });
    expect(one?.headers.get("user-agent")).toBe("job-feed-check/0.1");
    expect(one?.headers.get("cookie")).toBeNull();
    expect(one?.headers.get("authorization")).toBeNull();
  });

  test("an empty answer is no hit, an answer that is not a list is an error", async () => {
    expect(await service(() => Response.json([])).geo.lookup({ q: "Nowhere 1" })).toBeNull();
    await expect(service(() => Response.json({ error: "x" })).geo.lookup({ q: "x 1" })).rejects.toBeInstanceOf(GeoError);
    await expect(service(() => Response.json([{ lat: "abc", lon: "1" }])).geo.lookup({ q: "x 1" })).rejects.toBeInstanceOf(GeoError);
  });

  test("asks one at a time, a gap apart, however the calls are made (the gap is shortened here, the policy's 1000 ms is in the limiter test)", async () => {
    const times: number[] = [];
    const geo = nominatim({ gapMs: 40, fetch: async () => (times.push(performance.now()), Response.json(house)) });
    await Promise.all([1, 2, 3, 4].map((n) => geo.lookup({ q: `Example Street ${n}` })));
    await geo.lookup({ q: "Example Street 5" });
    expect(times).toHaveLength(5);
    for (let i = 1; i < times.length; i++) expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(35);
    expect(NOMINATIM_GAP_MS).toBe(1000);
  });

  test("the limiter hands out turns in order and waits only for what is missing", async () => {
    let t = 0;
    const waited: number[] = [];
    const turn = spacer(1000, () => t, async (ms) => {
      waited.push(ms);
      t += ms;
    });
    await turn();
    t += 400;
    await turn();
    await turn();
    expect(waited).toEqual([600, 1000]);
  });

  test("backs off on 429 and gives up with a GeoError after its tries", async () => {
    let calls = 0;
    const s = service(() => {
      calls++;
      return calls < 3 ? new Response("slow down", { status: 429 }) : Response.json(house);
    });
    expect((await s.geo.lookup({ q: "Staroměstské náměstí 1" }))?.rank).toBe(30);
    expect(s.slept.some((ms) => ms >= 2000)).toBe(true);
    await expect(service(() => new Response("no", { status: 429 })).geo.lookup({ q: "x 1" })).rejects.toThrow("Nominatim did not answer");
  });
});

describe("the geocode cache", () => {
  const q: GeoQuery = { q: "Example Street 12, Prague, Czechia", cc: "CZ" };
  const prague = { lat: 50.0755, lon: 14.4378 };

  test("keeps a point for good: the second ask is free, and a different spelling of the same query is the same ask", async () => {
    const db = openDb(":memory:");
    const geo = new FakeGeo();
    geo.answers.set("example street", at(50.08, 14.43));
    const first = await geocode(db, geo, q, prague, NOW);
    expect(first).toEqual({ result: { found: true, lat: 50.08, lon: 14.43, display: "x" }, asked: true });
    expect((await geocode(db, geo, { q: "example  STREET 12, prague, czechia", cc: "cz" }, prague, later(900))).asked).toBe(false);
    expect(geo.asked).toHaveLength(1);
    expect(cacheKey({ q: "Šumavská 15", cc: "CZ" })).toBe("sumavska 15|cz");
  });

  test("keeps a negative answer too, and asks again only after the retry age", async () => {
    const db = openDb(":memory:");
    const geo = new FakeGeo();
    expect((await geocode(db, geo, q, null, NOW)).result).toEqual({ found: false });
    expect((await geocode(db, geo, q, null, later(10))).asked).toBe(false);
    geo.answers.set("example street", at(50.08, 14.43));
    expect((await geocode(db, geo, q, null, new Date(+NOW + RETRY_NEGATIVE_MS + 1))).result.found).toBe(true);
    expect(geo.asked).toHaveLength(2);
  });

  test("a hit coarser than a street, or far from its city, is kept as not found", async () => {
    const db = openDb(":memory:");
    const geo = new FakeGeo();
    geo.answers.set("coarse", at(50.08, 14.43, MIN_RANK - 1));
    geo.answers.set("far", at(49.2, 16.6));
    expect((await geocode(db, geo, { q: "Coarse Road 1" }, null, NOW)).result.found).toBe(false);
    expect((await geocode(db, geo, { q: "Far Road 1" }, prague, NOW)).result.found).toBe(false);
    expect((await geocode(db, geo, { q: "Far Road 1" }, null, NOW)).asked).toBe(false);
  });

  test("a service that does not answer keeps nothing", async () => {
    const db = openDb(":memory:");
    const geo = new FakeGeo();
    geo.failWith = new GeoError("Nominatim did not answer: down");
    await expect(geocode(db, geo, q, null, NOW)).rejects.toBeInstanceOf(GeoError);
    expect((db.query("SELECT COUNT(*) AS n FROM geocode_cache").get() as { n: number }).n).toBe(0);
  });

  test("the setting is on by default, and off means no geocoder", () => {
    const db = openDb(":memory:");
    const geo = new FakeGeo();
    expect(geocoderSetting(db)).toBe("nominatim");
    expect(activeGeocoder(db, geo)).toBe(geo);
    expect(activeGeocoder(db, undefined)).toBe(OFF);
    setGeocoder(db, "off");
    expect(activeGeocoder(db, geo)).toBe(OFF);
    expect(() => setGeocoder(db, "google")).toThrow();
  });
});

describe("the query a geocoder is sent", () => {
  test("names the city and the country once, and the country code only when it is one country", () => {
    expect(addressQuery("Example Street 12", "Prague", "Czechia", "CZ")).toEqual({ q: "Example Street 12, Prague, Czechia", cc: "CZ" });
    expect(addressQuery("Šumavská 15, Brno", "Brno", "Czechia", "CZ").q).toBe("Šumavská 15, Brno, Czechia");
    expect(addressQuery("Example Street 12", null, null, "EU").cc).toBeNull();
  });
  test("a posting's query holds its address, its city and country: never the person's", () => {
    const db = openDb(":memory:");
    person(db);
    const id = job(db, { place: "Prague, Czechia", address: "Example Street 12" });
    const r = db.query("SELECT places, cc_hint FROM postings WHERE id = ?").get(id) as { places: string; cc_hint: string | null };
    const { query, near } = postingQuery("Example Street 12", { places: JSON.parse(r.places), ccHint: r.cc_hint });
    expect(query).toEqual({ q: "Example Street 12, Prague, Czechia", cc: "CZ" });
    expect(near).not.toBeNull();
  });
  test("a city is one key whatever its spelling", () => {
    expect(cityKey("Praha", "Czechia")).toBe(cityKey("Prague", "Czech Republic"));
    expect(cityKey("Brno", "Czechia")).not.toBe(cityKey("Prague", "Czechia"));
  });
});

const office = (o: Partial<{ label: string; address: string; city: string; country: string; sourceUrl: string }> = {}) => ({ label: "Prague", address: "Example Street 12", city: "Prague", country: "Czechia", sourceUrl: "https://acme.example.test/contact", ...o });
function withOffice(db: Database, company: string, o: ReturnType<typeof office>, pt: [number, number] | null = [50.1, 14.45]): number {
  storeOffices(db, company, [...listOffices(db, company).map((x) => ({ label: x.label, address: x.address, city: x.city, country: x.country, sourceUrl: x.sourceUrl })), o], NOW);
  const id = (listOffices(db, company).find((x) => x.address === o.address && x.city === o.city) as { id: number }).id;
  if (pt) db.query("UPDATE company_offices SET lat = ?, lon = ? WHERE id = ?").run(pt[0], pt[1], id);
  return id;
}

describe("placing a posting", () => {
  test("an address in the posting comes first, then the company's office, then only the city", () => {
    const db = openDb(":memory:");
    const a = job(db, { address: "Example Street 12" });
    const b = job(db, {});
    const c = job(db, { company: "Elsewhere Ltd" });
    withOffice(db, "Acme", office(), [50.1, 14.45]);
    const { query } = postingQuery("Example Street 12", { places: JSON.parse((db.query("SELECT places FROM postings WHERE id = ?").get(a) as { places: string }).places), ccHint: null });
    db.query("INSERT INTO geocode_cache (query, found, lat, lon, place_rank, display, fetched_at) VALUES (?, 1, 50.09, 14.41, 30, 'x', ?)").run(cacheKey(query), NOW.toISOString());
    expect(placePostings(db, NOW)).toBe(2);
    expect(row(db, a)).toMatchObject({ how: "address", lat: 50.09, lon: 14.41, office: null });
    expect(row(db, b)).toMatchObject({ how: "office", lat: 50.1, lon: 14.45 });
    expect(row(db, b).office).not.toBeNull();
    expect(row(db, c)).toMatchObject({ how: "city", lat: null, lon: null, office: null });
  });

  test("a company with offices in two cities puts each job in its own city, never in the other", () => {
    const db = openDb(":memory:");
    const prague = job(db, { place: "Prague, Czechia" });
    const brno = job(db, { place: "Brno, Czechia" });
    const vienna = job(db, { place: "Vienna, Austria" });
    withOffice(db, "Acme", office({ label: "Prague", city: "Prague" }), [50.1, 14.45]);
    withOffice(db, "Acme", office({ label: "Brno", address: "Sample Road 3", city: "Brno" }), [49.2, 16.6]);
    placePostings(db, NOW);
    expect(row(db, prague)).toMatchObject({ how: "office", lat: 50.1, lon: 14.45 });
    expect(row(db, brno)).toMatchObject({ how: "office", lat: 49.2, lon: 16.6 });
    expect(row(db, vienna)).toMatchObject({ how: "city", lat: null });
  });

  test("a posting that names two cities takes the office in the one nearest home, else the first listed with an office; a city with two offices takes the one nearer the centre", () => {
    const db = openDb(":memory:");
    const both = job(db, { place: "Prague, Czechia; Brno, Czechia" });
    const twin = job(db, { place: "Brno, Czechia" });
    withOffice(db, "Acme", office({ label: "Prague", city: "Prague" }), [50.1, 14.45]);
    withOffice(db, "Acme", office({ label: "Brno A", address: "Sample Road 3", city: "Brno" }), [49.2, 16.6]);
    withOffice(db, "Acme", office({ label: "Brno B", address: "Other Road 9", city: "Brno" }), [49.21, 16.61]);
    placePostings(db, NOW);
    expect(row(db, both)).toMatchObject({ how: "office", lat: 50.1, lon: 14.45 });
    expect(row(db, twin)).toMatchObject({ how: "office", lat: 49.2, lon: 16.6 });
  });

  test("an office that has no point yet places nothing, and a remote job has no place", () => {
    const db = openDb(":memory:");
    const a = job(db, {});
    const r = job(db, { place: "Remote - Czechia", remote: true });
    withOffice(db, "Acme", office(), null);
    placePostings(db, NOW);
    expect(row(db, a).how).toBe("city");
    expect(row(db, r)).toMatchObject({ how: "", lat: null });
  });

  test("placing again after an office is dropped takes the point back", () => {
    const db = openDb(":memory:");
    const a = job(db, {});
    withOffice(db, "Acme", office(), [50.1, 14.45]);
    placePostings(db, NOW);
    expect(row(db, a).how).toBe("office");
    storeOffices(db, "Acme", [office({ label: "Brno", address: "Sample Road 3", city: "Brno" })], later(1));
    placePostings(db, later(1));
    expect(row(db, a)).toMatchObject({ how: "city", lat: null, office: null });
  });
});

/** golem's side: find_offices only, never a model. */
class OfficeRuns implements GolemRuns {
  started: { name: WorkflowName; input: any; user: string }[] = [];
  offices = new Map<string, any[]>();
  fail: string | null = null;
  startError: Error | null = null;
  chat(): AsyncIterable<string> {
    throw new Error("no chat");
  }
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    this.started.push({ name, input, user: who.user });
    return `off_${this.started.length}`;
  }
  async status(id: string) {
    return { id, state: "completed" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    const s = this.started[Number(id.slice(4)) - 1] as { input: { company: string } };
    return { offices: this.offices.get(s.input.company) ?? [], note: "" };
  }
  async *events(): AsyncGenerator<RunEvent> {
    yield this.fail ? { kind: "state", state: "failed", error: this.fail } : { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}
const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });
const raw = (o: Partial<{ label: string; address: string; city: string; country: string; source_url: string }> = {}) => ({ label: "Prague", address: "Example Street 12", city: "Prague", country: "Czechia", source_url: "https://acme.example.test/contact", ...o });

describe("the offices of a company", () => {
  test("golem's answer is checked again: rows without a street or a city, bad links and a long list are dropped", () => {
    const read = readOffices({ offices: [raw(), raw({ address: "" }), raw({ city: "" }), raw({ address: "Sample Road 3", source_url: "javascript:alert(1)" }), "x", null, ...Array.from({ length: 20 }, (_, i) => raw({ address: `Street ${i}` }))] });
    expect(read).toHaveLength(10);
    expect(read[1]).toMatchObject({ address: "Sample Road 3", sourceUrl: "" });
    expect(readOffices({ nonsense: true })).toEqual([]);
  });

  test("find_offices is asked once for a company: the company's name goes, nothing else", async () => {
    const db = openDb(":memory:");
    person(db);
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    const runs = new OfficeRuns();
    runs.offices.set("Acme", [raw(), raw({ label: "Brno", address: "Sample Road 3", city: "Brno" })]);
    expect(dueCompanies(db, NOW, 5)).toEqual(["Acme"]);
    const res = await findOffices(db, runs, "Acme", () => NOW);
    expect(res).toEqual({ company: "Acme", offices: 2, error: null });
    expect(runs.started).toEqual([{ name: "find_offices", input: { company: "Acme", website: "", cities: [] }, user: "person-1" }]);
    expect(JSON.stringify(runs.started)).not.toContain(SECRET_NAME);
    expect(JSON.stringify(runs.started)).not.toContain("Ostrava");
    expect(listOffices(db, "ACME").map((o) => o.city)).toEqual(["Prague", "Brno"]);
    expect(dueCompanies(db, later(30), 5)).toEqual([]);
    expect(dueCompanies(db, new Date(+NOW + REREAD_MS + 1), 5)).toEqual(["Acme"]);
  });

  test("the person's request makes a company due again, and a failed read is tried again in a week", async () => {
    const db = openDb(":memory:");
    person(db);
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    const runs = new OfficeRuns();
    runs.fail = "the model did not answer";
    expect((await findOffices(db, runs, "Acme", () => NOW)).error).toBe("the model did not answer");
    expect(dueCompanies(db, later(3), 5)).toEqual([]);
    expect(dueCompanies(db, later(8), 5)).toEqual(["Acme"]);
    runs.fail = null;
    await findOffices(db, runs, "Acme", () => NOW);
    expect(dueCompanies(db, later(1), 5)).toEqual([]);
    requestOffices(db, " acme ", later(1));
    expect(dueCompanies(db, later(1), 5)).toEqual(["Acme"]);
  });

  test("golem that cannot be started records nothing: the company is still due", async () => {
    const db = openDb(":memory:");
    person(db);
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    const runs = new OfficeRuns();
    runs.startError = new Error("golem is not running");
    expect((await findOffices(db, runs, "Acme", () => NOW)).error).toContain("golem is not running");
    expect(dueCompanies(db, NOW, 5)).toEqual(["Acme"]);
  });

  test("near the person comes first: a maybe in the home's own city is read before a strong one far away", () => {
    const db = openDb(":memory:");
    person(db);
    const far = job(db, { company: "Far Strong", place: "Berlin, Germany" });
    const nearMaybe = job(db, { company: "Near Maybe", place: "Ostrava, Czechia" });
    const nearStrong = job(db, { company: "Near Strong", place: "Ostrava, Czechia" });
    const remote = job(db, { company: "Remote Only", place: "Remote", remote: true });
    saveMatch(db, far, { score: 95, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    saveMatch(db, nearMaybe, { score: 55, verdict: "maybe", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    saveMatch(db, nearStrong, { score: 80, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    saveMatch(db, remote, { score: 99, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    expect(dueCompanies(db, NOW, 10)).toEqual(["Near Strong", "Near Maybe", "Far Strong"]);
  });

  test("a read that finds nothing keeps what an earlier read found", async () => {
    const db = openDb(":memory:");
    storeOffices(db, "Acme", [office()], NOW);
    storeOffices(db, "Acme", [], later(100));
    expect(listOffices(db, "Acme")).toHaveLength(1);
  });

  test("the companies are the asked-for, then matches near the person (strong, then maybe), then farther ones, then the followed, the cap applied", () => {
    const db = openDb(":memory:");
    person(db);
    for (const n of ["Zeta", "Alpha", "Mid"]) db.run(`INSERT INTO companies (name, feed, slug) VALUES ('${n}', 'greenhouse', '${n.toLowerCase()}')`);
    const strong = job(db, { company: "Strong Co" });
    const weak = job(db, { company: "Weak Co" });
    saveMatch(db, strong, { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    saveMatch(db, weak, { score: 50, verdict: "maybe", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    requestOffices(db, "Asked Ltd", NOW);
    expect(dueCompanies(db, NOW, 10)).toEqual(["Asked Ltd", "Strong Co", "Weak Co", "Alpha", "Mid", "Zeta"]);
    expect(dueCompanies(db, NOW, 2)).toEqual(["Asked Ltd", "Strong Co"]);
  });
});

describe("the night's places step", () => {
  function world(o: { runs?: OfficeRuns | null; geo?: Geocoder } = {}) {
    const db = openDb(":memory:");
    person(db);
    const runs = o.runs === undefined ? new OfficeRuns() : o.runs;
    const geo = (o.geo ?? new FakeGeo()) as FakeGeo;
    const hub: GolemHub = runs ? hubOf(runs) : { get: () => Promise.reject(new Error("golem is not running here")) };
    return { db, runs: runs as OfficeRuns, geo, step: (caps = DEFAULT_CAPS, now = NOW) => placesStep({ db, hub, geocoder: geo, now: () => now, caps }) };
  }

  test("reads the offices of a followed company, geocodes them once, and places its jobs at the office", async () => {
    const w = world();
    w.db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    const a = job(w.db, {});
    const b = job(w.db, { place: "Brno, Czechia" });
    saveMatch(w.db, a, { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    w.runs.offices.set("Acme", [raw(), raw({ label: "Brno", address: "Sample Road 3", city: "Brno" })]);
    w.geo.answers.set("example street", at(50.1, 14.45));
    w.geo.answers.set("sample road", at(49.2, 16.6));
    const first = await w.step();
    expect(first.status).toBe("done");
    expect(first.note).toBe("1 company read for offices, 2 places looked up (cap 30), 2 postings with a point");
    expect(row(w.db, a)).toMatchObject({ how: "office", lat: 50.1, lon: 14.45 });
    expect(row(w.db, b)).toMatchObject({ how: "office", lat: 49.2, lon: 16.6 });
    // The next night asks nobody: the company is read, the points are kept.
    const again = await w.step(DEFAULT_CAPS, later(1));
    expect(again.note).toStartWith("0 companies read for offices, 0 places looked up");
    expect(w.runs.started).toHaveLength(1);
    expect(w.geo.asked).toHaveLength(2);
  });

  test("looks up the addresses in postings that are in scope, the strong matches first, within the cap", async () => {
    const w = world();
    const ids = Array.from({ length: 6 }, (_, i) => job(w.db, { company: `Co ${i}`, address: `Example Street ${i + 1}` }));
    for (let i = 0; i < 6; i++) w.geo.answers.set(`example street ${i + 1},`, at(50 + i / 100, 14.4));
    saveMatch(w.db, ids[5] as number, { score: 95, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    const res = await w.step({ companies: 5, geocodes: 3 });
    expect(w.geo.asked).toHaveLength(3);
    expect(w.geo.asked[0]?.q).toStartWith("Example Street 6,");
    expect(res.note).toContain("3 places wait for another night (cap of 3)");
    expect(row(w.db, ids[5] as number)).toMatchObject({ how: "address", lat: 50.05 });
    // The next night takes the next three; the three before are in the cache and cost nothing.
    await w.step({ companies: 5, geocodes: 3 }, later(1));
    expect(w.geo.asked).toHaveLength(6);
    expect(new Set(w.geo.asked.map((q) => q.q)).size).toBe(6);
  });

  test("reads at most the cap of companies a night, and a posting outside the person's scope is not looked up", async () => {
    const w = world();
    for (let i = 0; i < 8; i++) saveMatch(w.db, job(w.db, { company: `Co ${i}` }), { score: 90 - i, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    const res = await w.step({ companies: 5, geocodes: 30 });
    expect(w.runs.started).toHaveLength(5);
    expect(res.note).toStartWith("5 companies read for offices");
    saveProfile(w.db, { scope: "near" }, NOW);
    job(w.db, { place: "Sydney, Australia", address: "Example Street 9" });
    await w.step();
    expect(w.geo.asked).toHaveLength(0);
  });

  test("a failure is a line in the note and never an error: golem down, the geocoder down, a run that fails", async () => {
    const down = world({ runs: null });
    down.db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    const a = job(down.db, { address: "Example Street 1" });
    saveMatch(down.db, job(down.db, {}), { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    down.geo.answers.set("example street", at(50.1, 14.4));
    const r1 = await down.step();
    expect(r1.status).toBe("done");
    expect(r1.note).toContain("offices not read, golem is not reachable (golem is not running here)");
    expect(row(down.db, a).how).toBe("address");

    const broken = world();
    broken.db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    job(broken.db, { address: "Example Street 1" });
    saveMatch(broken.db, job(broken.db, {}), { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    broken.runs.fail = "the model did not answer";
    broken.geo.failWith = new GeoError("Nominatim did not answer: 503");
    const r2 = await broken.step();
    expect(r2.status).toBe("done");
    expect(r2.note).toContain("offices not read for Acme (the model did not answer)");
    expect(r2.note).toContain("geocoding stopped: Nominatim did not answer: 503");
    expect(broken.geo.asked).toHaveLength(1);
  });

  test("with the geocoder off nothing is asked, and what the cache knows is still used", async () => {
    const w = world({ geo: OFF as unknown as FakeGeo });
    const a = job(w.db, { address: "Example Street 12" });
    const res = await w.step();
    expect(res.note).toContain("geocoding is off");
    expect(row(w.db, a).how).toBe("city");
  });

  test("the home place, the name and the wishes never reach the geocoder or golem", async () => {
    const db = openDb(":memory:");
    person(db);
    const requests: string[] = [];
    const geo = nominatim({
      fetch: async (url, init) => {
        requests.push(decodeURIComponent(url) + JSON.stringify(Object.fromEntries(new Headers(init?.headers))));
        return Response.json(house);
      },
      sleep: async () => undefined,
      now: () => 0,
    });
    const runs = new OfficeRuns();
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme')");
    runs.offices.set("Acme", [raw()]);
    job(db, { address: "Example Street 12" });
    job(db, { place: "Šumavská 15, Brno" });
    saveMatch(db, job(db, { company: "Strong Co" }), { score: 90, verdict: "strong", reasons: [], gaps: [] }, 1, true, "run_1", NOW);
    const res = await placesStep({ db, hub: hubOf(runs), geocoder: geo, now: () => NOW });
    expect(requests.length).toBeGreaterThan(0);
    const everything = (requests.join("\n") + JSON.stringify(runs.started)).toLowerCase();
    for (const secret of ["ostrava", SECRET_NAME.toLowerCase(), "hartwell", SECRET_WISH, "data engineer"]) expect(everything, secret).not.toContain(secret);
    expect(res.status).toBe("done");
  });
});

describe("the night shift", () => {
  test("ends with a places step that never fails the night, even when the geocoder is down", async () => {
    const db = openDb(":memory:");
    person(db);
    job(db, { address: "Example Street 12" });
    const geo = new FakeGeo();
    geo.failWith = new GeoError("Nominatim did not answer: down");
    const runs = new OfficeRuns();
    const shift = new NightShift({ db, hub: hubOf(runs), http: { getJson: async () => ({ notModified: true }) }, now: () => NOW, batchRunning: () => false, adapters: [], geocoder: geo, placesCaps: { companies: 5, geocodes: 30 }, timer: { set: () => 0, clear: () => undefined } });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    const places = n.steps.find((s) => s.key === "places")!;
    expect(places.status).toBe("done");
    expect(places.note).toContain("geocoding stopped: Nominatim did not answer: down");
    expect(n.steps.at(-1)?.key).toBe("places");
    // (The scoring step fails here: this fake golem only knows find_offices. The places step is not the one that fails.)
    expect(n.error).toBeNull();
  });

  test("a server given no geocoder looks nothing up", async () => {
    const db = openDb(":memory:");
    person(db);
    job(db, { address: "Example Street 12" });
    const shift = new NightShift({ db, hub: hubOf(new OfficeRuns()), http: { getJson: async () => ({ notModified: true }) }, now: () => NOW, batchRunning: () => false, adapters: [], timer: { set: () => 0, clear: () => undefined } });
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps.find((s) => s.key === "places")?.note).toContain("geocoding is off");
  });
});

describe("the API", () => {
  function app() {
    const db = openDb(":memory:");
    person(db);
    const handler = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
    const get = async (path: string) => (await handler(new Request(`http://x${path}`))).json() as Promise<any>;
    const send = (path: string, body: unknown, method = "POST") => handler(new Request(`http://x${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { db, get, send };
  }

  test("matches, a match and the postings of Sources carry the place: a point, how it was placed, the office and the city's point", async () => {
    const { db, get } = app();
    const a = job(db, {});
    const b = job(db, { company: "Elsewhere Ltd" });
    const c = job(db, { place: "Remote - Czechia", remote: true, company: "Remote Ltd" });
    withOffice(db, "Acme", office({ label: "Karlín" }), [50.094, 14.45]);
    for (const id of [a, b, c]) saveMatch(db, id, { score: 80, verdict: "strong", reasons: ["r"], gaps: [] }, 1, true, "run_1", NOW);
    placePostings(db, NOW);
    const list = await get("/api/matches?scope=anywhere");
    const byId = new Map<number, any>(list.matches.map((m: any) => [m.posting, m]));
    expect(byId.get(a)).toMatchObject({ lat: 50.094, lon: 14.45, placeHow: "office", office: "Karlín" });
    expect(byId.get(a).cityLat).toBeCloseTo(50.0875, 1);
    expect(byId.get(b)).toMatchObject({ lat: null, lon: null, placeHow: "city", office: null });
    expect(byId.get(b).cityLat).toBeCloseTo(50.0875, 1);
    expect(byId.get(c)).toMatchObject({ lat: null, placeHow: "", office: null });
    expect(byId.get(a).placesJson).toBeUndefined();
    const one = await get(`/api/matches/${a}`);
    expect(one.match).toMatchObject({ lat: 50.094, placeHow: "office", office: "Karlín", reasons: ["r"] });
    const sources = await get("/api/sources/postings?scope=anywhere");
    expect(sources.postings.find((p: any) => p.id === b)).toMatchObject({ placeHow: "city", lat: null });
    expect(sources.postings.find((p: any) => p.id === a)).toMatchObject({ placeHow: "office", office: "Karlín" });
  });

  test("lists a company's offices and takes a request to read them again", async () => {
    const { db, get, send } = app();
    storeOffices(db, "Acme", [office(), office({ label: "Brno", address: "Sample Road 3", city: "Brno" })], NOW);
    storeOffices(db, "Other Ltd", [office({ address: "Other Road 9" })], NOW);
    const all = await get("/api/offices");
    expect(all.offices).toHaveLength(3);
    const one = await get("/api/offices?company=acme");
    expect(one.offices.map((o: any) => o.city)).toEqual(["Prague", "Brno"]);
    expect(one.offices[0]).toMatchObject({ company: "Acme", label: "Prague", address: "Example Street 12", country: "Czechia", sourceUrl: "https://acme.example.test/contact", lat: null, lon: null });
    expect(one.state).toBeNull();
    expect((await send("/api/offices/request", { company: "Acme" })).status).toBe(202);
    expect((await get("/api/offices?company=Acme")).state).toMatchObject({ requested: true });
    expect((await send("/api/offices/request", { company: "" })).status).toBe(400);
  });

  test("the geocoder setting is shown and changed", async () => {
    const { get, send } = app();
    expect(await get("/api/geocoder")).toEqual({ geocoder: "nominatim", options: ["nominatim", "off"] });
    expect((await (await send("/api/geocoder", { geocoder: "off" })).json()) as any).toMatchObject({ geocoder: "off" });
    expect((await get("/api/geocoder")).geocoder).toBe("off");
    expect((await send("/api/geocoder", { geocoder: "google" })).status).toBe(400);
  });
});

describe("an office is attached by place, not by the model's city text (B.107)", () => {
  const put = (db: Database, company: string, o: ReturnType<typeof office>, pt: [number, number]) => withOffice(db, company, o, pt);

  test("the real city forms with postcode and district attach to the posting in that city", () => {
    const db = openDb(":memory:");
    person(db);
    const prague = job(db, { company: "Quillbrook Labs", place: "Prague, Czechia" });
    const brno = job(db, { company: "Wrenfield Works", place: "Brno, Czechia" });
    const eight = job(db, { company: "Larkmoor Systems", place: "Prague, Czechia" });
    put(db, "Quillbrook Labs", office({ label: "HQ", address: "Example Street 1", city: "110 00 Prague 1" }), [50.0863, 14.4264]);
    put(db, "Wrenfield Works", office({ label: "Studio", address: "Sample Road 2", city: "602 00 Brno-Veveri" }), [49.2105, 16.5937]);
    put(db, "Larkmoor Systems", office({ label: "Karlin", address: "Other Street 3", city: "186 00 Prague 8" }), [50.0959, 14.4574]);
    placePostings(db, NOW);
    expect(row(db, prague)).toMatchObject({ how: "office", lat: 50.0863, lon: 14.4264 });
    expect(row(db, brno)).toMatchObject({ how: "office", lat: 49.2105, lon: 16.5937 });
    expect(row(db, eight)).toMatchObject({ how: "office", lat: 50.0959, lon: 14.4574 });
    expect(cityKey("110 00 Prague 1", "Czechia")).toBe("prague");
    expect(cityKey("602 00 Brno-Veveri", null)).toBe("brno");
  });

  test("an office whose city text is a suburb attaches by its point, within 25 km of the posting's city", () => {
    const db = openDb(":memory:");
    person(db);
    const near = job(db, { company: "Quillbrook Labs", place: "Prague, Czechia" });
    put(db, "Quillbrook Labs", office({ label: "Hub", address: "Example Street 5", city: "Zlicin" }), [50.05, 14.29]);
    placePostings(db, NOW);
    expect(row(db, near)).toMatchObject({ how: "office", lat: 50.05, lon: 14.29 });
    const far = job(db, { company: "Wrenfield Works", place: "Prague, Czechia" });
    put(db, "Wrenfield Works", office({ label: "Far", address: "Example Street 7", city: "Pilsen" }), [49.7475, 13.3776]);
    placePostings(db, NOW);
    expect(row(db, far)).toMatchObject({ how: "city", lat: null });
  });

  test("the one-time pass keys old offices again, places the postings, and a second run changes nothing", () => {
    const db = openDb(":memory:");
    person(db);
    const a = job(db, { company: "Quillbrook Labs", place: "Prague, Czechia" });
    put(db, "Quillbrook Labs", office({ label: "HQ", address: "Example Street 1", city: "110 00 Prague 1" }), [50.0863, 14.4264]);
    // Stored the old way: the key was the text itself.
    db.run("UPDATE company_offices SET city_key = '110 00 prague 1'");
    expect(attachStoredOffices(db, NOW)).toBe(1);
    expect(row(db, a)).toMatchObject({ how: "office", lat: 50.0863 });
    expect((db.query("SELECT city_key AS k FROM company_offices").get() as { k: string }).k).toBe("prague");
    expect(attachStoredOffices(db, NOW)).toBe(0);
    expect(row(db, a)).toMatchObject({ how: "office", lat: 50.0863 });
  });

  test("find_offices is told the cities of the company's jobs, and the wanted city survives the cap of ten", async () => {
    const db = openDb(":memory:");
    person(db);
    const p1 = job(db, { company: "Acme", place: "Prague, Czechia" });
    job(db, { company: "Acme", place: "Prague, Czechia" });
    job(db, { company: "Acme", place: "Brno, Czechia" });
    job(db, { company: "Other", place: "Vienna, Austria" });
    expect(companyCities(db, "Acme")).toEqual(["Prague", "Brno"]);
    const runs = new OfficeRuns();
    const cities = ["Amsterdam", "Berlin", "Dublin", "Lisbon", "Madrid", "Oslo", "Paris", "Rome", "Stockholm", "Tokyo"];
    const list = Array.from({ length: 29 }, (_, i) => raw({ label: `Office ${i}`, address: `Street ${i}`, city: i < 10 ? (cities[i] as string) : i === 20 ? "186 00 Prague 8" : `Town ${i}`, country: "" }));
    runs.offices.set("Acme", list);
    const res = await findOffices(db, runs, "Acme", () => NOW);
    expect(runs.started[0]?.input).toEqual({ company: "Acme", website: "", cities: ["Prague", "Brno"] });
    expect(res.offices).toBe(10);
    const kept = listOffices(db, "Acme");
    expect(kept).toHaveLength(10);
    expect(kept[0]).toMatchObject({ city: "186 00 Prague 8" });
    expect(readOffices({ offices: list }, ["Prague"])[0]?.city).toBe("186 00 Prague 8");
    expect(readOffices({ offices: list })[0]?.city).toBe("Amsterdam");
    expect(p1).toBeGreaterThan(0);
  });

  test("a company read places all its postings again from the new offices", async () => {
    const db = openDb(":memory:");
    person(db);
    const a = job(db, { company: "Acme", place: "Prague, Czechia" });
    const runs = new OfficeRuns();
    runs.offices.set("Acme", [raw({ city: "110 00 Prague 1" })]);
    await findOffices(db, runs, "Acme", () => NOW);
    db.run("UPDATE company_offices SET lat = 50.0863, lon = 14.4264");
    placePostings(db, NOW);
    expect(row(db, a).how).toBe("office");
  });
});
