/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { AWAY_CAP, estimate, estimateKit, postingsInArea, refreshEstimates, remoteAway } from "./area.ts";
import { openDb } from "./db.ts";
import type { GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { classifyVia, titleScope, type StoredPlace } from "./feeds/places.ts";
import { dismissedPostings } from "./area.ts";
import { saveMatch } from "./scoring.ts";
import { candidates, pool } from "./matches.ts";
import { EMPTY_PROFILE } from "./profile.ts";

const NOW = new Date("2026-12-01T09:00:00Z");
const PROFILE = { roles: ["data engineer"], skills: ["SQL", "Python", "Kafka"], years: 6, languages: ["English"], wishes: ["remote"], avoid: ["on-call"] };

class Runs implements GolemRuns {
  started: { id: string; input: any }[] = [];
  chat(): AsyncIterable<string> {
    throw new Error("no chat");
  }
  async start(_n: WorkflowName, input: Record<string, unknown>) {
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, input });
    return id;
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output() {
    return { score: 80, reasons: ["fits"], gaps: [], verdict: "strong" };
  }
  async *events(): AsyncGenerator<RunEvent> {
    yield { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}

let n = 0;
type Seed = { title: string; text?: string; remote?: boolean; cls?: string; lat?: number; lon?: number; how?: string; city?: string; cityLat?: number; cityLon?: number; closed?: boolean; src?: string };
function seed(db: Database, o: Seed): number {
  n++;
  const places = o.city ? [{ city: o.city, cc: "CZ", lat: o.cityLat ?? null, lon: o.cityLon ?? null }] : [];
  const r = db
    .query(`INSERT INTO postings (feed, feed_id, source, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen, closed_at, remote, lat, lon, place_how, places, place_source)
      VALUES ('remotive', ?, '', ?, ?, ?, ?, ?, 88, ?, '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z', ?, ?, ?, ?, ?, ?, ?)`)
    .run(`f${n}`, `Co ${n}`, o.title, `https://jobs.example.test/${n}`, o.city ?? "", o.cls ?? "near", o.text ?? "", o.closed ? "2026-11-30T00:00:00Z" : null, o.remote ? 1 : 0, o.lat ?? null, o.lon ?? null, o.how ?? "", JSON.stringify(places), o.src ?? "");
  return Number(r.lastInsertRowid);
}

function setup() {
  const db = openDb(":memory:");
  const runs = new Runs();
  const hub: GolemHub = { get: async () => runs };
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, golem: hub });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: json };
  };
  const confirm = () => call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere", profile: PROFILE });
  const score = (id: number, s: number) => db.query("INSERT INTO matches (person, posting, score, verdict, reasons, gaps, profile_version, had_text, scored_at) VALUES (1, ?, ?, ?, '[]', '[]', (SELECT profile_version FROM people WHERE id = 1), 1, ?)").run(id, s, s >= 70 ? "strong" : s >= 40 ? "maybe" : "skip", NOW.toISOString());
  return { db, runs, call, confirm, score };
}

// Prague and Brno, public city points.
const PRAGUE = { lat: 50.0755, lon: 14.4378 };
const BRNO = { lat: 49.1951, lon: 16.6068 };
const BOX_PRAGUE = "west=14&south=49.8&east=15&north=50.3";

describe("the quick estimate", () => {
  const kit = (p: Partial<typeof EMPTY_PROFILE> = {}) => estimateKit({ ...EMPTY_PROFILE, ...PROFILE, ...p }, PROFILE.roles);
  test("the wanted role and the skills raise it; skills only in the text count less", () => {
    const plain = estimate("Data Engineer", "", kit({ skills: [] }));
    expect(plain).toBe(88);
    expect(estimate("Data Engineer", "", kit())).toBe(88);
    const inText = estimate("Data Engineer", "We use Python and SQL daily.", kit({ skills: ["Python", "SQL"] }));
    expect(inText).toBe(92);
    expect(estimate("Data Engineer (Kafka)", "", kit())).toBe(94);
    expect(estimate("Barista", "Python SQL", kit())).toBeLessThanOrEqual(35);
  });
  test("a skill is a whole word", () => {
    expect(estimate("Data Engineer", "Cloud work", kit({ skills: ["C"] }))).toBe(88);
    expect(estimate("Data Engineer", "C and C++", kit({ skills: ["C++"] }))).toBe(90);
  });
  test("the never-list lowers it, more in the title than in the text", () => {
    expect(estimate("Data Engineer", "includes on-call duty", kit())).toBe(73);
    expect(estimate("Data Engineer on-call", "", kit())).toBe(48);
  });
  test("levels: a title above or below them is lower; manager wanted lifts the manager penalty", () => {
    expect(estimate("Data Engineer", "", kit({ levels: ["hands-on senior"] }))).toBe(88);
    expect(estimate("Junior Data Engineer", "", kit({ levels: ["hands-on senior"] }))).toBe(58);
    expect(estimate("Junior Data Engineer", "", kit({ levels: ["hands-on senior"], belowLevel: false }))).toBe(38);
    expect(estimate("Data Engineering Manager", "", kit({ levels: ["hands-on senior"] }))).toBeLessThan(estimate("Data Engineering Manager", "", kit({ levels: ["manager"] })));
  });
  test("what I want next adds a little", () => {
    expect(estimate("Data Platform Engineer", "", kit({ next: "more platform work" }))).toBe(estimate("Data Platform Engineer", "", kit()) + 4);
  });
});

describe("a remote job closed to the person's country", () => {
  const kit = estimateKit({ ...EMPTY_PROFILE, ...PROFILE }, PROFILE.roles);
  test("remoteAway: a scope that leaves the home out, or a title that names another place", () => {
    expect(remoteAway("Data Engineer", "rno", "CZ")).toBe(true);
    expect(remoteAway("Data Engineer", "rok", "CZ")).toBe(false);
    expect(remoteAway("Data Engineer", "run", "CZ")).toBe(false);
    expect(remoteAway("Data Engineer - Brazil/Remote", "run", "CZ")).toBe(true);
    expect(remoteAway("Data Engineer (US only)", "rok", "CZ")).toBe(true);
    expect(remoteAway("Data Engineer, Remote Europe", "rok", "CZ")).toBe(false);
    expect(remoteAway("Data Engineer, Remote Europe", "rok", "US")).toBe(true);
    expect(remoteAway("Data Engineer - Czechia or Brazil", "run", "CZ")).toBe(false);
    expect(remoteAway("Data Engineer, worldwide", "run", "CZ")).toBe(false);
  });
  test("the estimate is held at unlikely", () => {
    expect(estimate("Data Engineer - Brazil/Remote", "", kit)).toBeGreaterThan(AWAY_CAP);
    expect(estimate("Data Engineer - Brazil/Remote", "", kit, true)).toBe(AWAY_CAP);
    expect(estimate("Barista", "", kit, true)).toBeLessThanOrEqual(AWAY_CAP);
  });
  test("the area ranks them after the open unscored ones, and says so", async () => {
    const w = setup();
    await w.confirm();
    const brazil = seed(w.db, { title: "Data Engineer - Brazil/Remote", remote: true, cls: "rno", how: "" });
    const open = seed(w.db, { title: "Data Engineer", remote: true, cls: "rok" });
    const scored = seed(w.db, { title: "Barista", remote: true, cls: "rno" });
    w.score(scored, 60);
    const r = (await w.call("GET", "/api/postings/area?remote=1")).body;
    expect(r.remote.map((p: any) => p.id)).toEqual([scored, open, brazil]);
    const away = r.remote.find((p: any) => p.id === brazil);
    expect(away).toMatchObject({ away: true, estimate: AWAY_CAP });
    expect(r.remote.find((p: any) => p.id === open)).toMatchObject({ away: false, estimate: 88 });
  });
  test("a new rule version works every estimate out again", async () => {
    const w = setup();
    await w.confirm();
    const id = seed(w.db, { title: "Data Engineer", remote: true, cls: "rno" });
    refreshEstimates(w.db);
    // an estimate made before the rule: 88, and a profile signature without a rule version
    w.db.query("UPDATE postings SET estimate = 88 WHERE id = ?").run(id);
    const old = JSON.parse((w.db.query("SELECT value FROM meta WHERE key = 'estimate'").get() as { value: string }).value) as Record<string, unknown>;
    delete old["rules"];
    w.db.query("UPDATE meta SET value = ? WHERE key = 'estimate'").run(JSON.stringify(old));
    refreshEstimates(w.db);
    expect((w.db.query("SELECT estimate FROM postings WHERE id = ?").get(id) as { estimate: number }).estimate).toBe(AWAY_CAP);
  });
});

describe("GET /api/postings/:id", () => {
  test("the posting as the feed gave it, with or without a score; none for a missing one", async () => {
    const w = setup();
    await w.confirm();
    const id = seed(w.db, { title: "Data Engineer", text: "Plain text <b>kept as text</b>" });
    const r = await w.call("GET", `/api/postings/${id}`);
    expect(r.status).toBe(200);
    expect(r.body.posting).toMatchObject({ id, title: "Data Engineer", text: "Plain text <b>kept as text</b>", url: `https://jobs.example.test/${n}`, scored: false, sourceName: expect.any(String) });
    w.score(id, 70);
    expect((await w.call("GET", `/api/postings/${id}`)).body.posting.scored).toBe(true);
    expect((await w.call("GET", "/api/postings/99999")).status).toBe(404);
  });
});

describe("refreshing the estimates", () => {
  test("new postings get one; a changed profile works all of them again", async () => {
    const { db, call, confirm } = setup();
    await confirm();
    const a = seed(db, { title: "Data Engineer" });
    seed(db, { title: "Gardener", closed: true });
    expect(refreshEstimates(db)).toBe(1);
    expect(refreshEstimates(db)).toBe(0);
    const get = (id: number) => (db.query("SELECT estimate FROM postings WHERE id = ?").get(id) as { estimate: number | null }).estimate;
    expect(get(a)).toBe(88);
    const b = seed(db, { title: "Data Engineer Kafka" });
    expect(refreshEstimates(db)).toBe(1);
    expect(get(b)).toBe(94);
    // saving a profile works them out at once, no read needed
    await call("PUT", "/api/profile", { profile: { ...PROFILE, skills: ["SQL"] } });
    expect(get(b)).toBe(88);
  });
  test("is fast for 25,000 postings", () => {
    const { db } = setup();
    const ins = db.query("INSERT INTO postings (feed, feed_id, source, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen) VALUES ('remotive', ?, '', 'Co', ?, 'https://x.test/' || ?, 'Brno', 'near', 50, ?, 'a', 'b')");
    const text = "We build data pipelines with Python and SQL. ".repeat(60);
    db.transaction(() => {
      for (let i = 0; i < 25_000; i++) ins.run(`g${i}`, i % 3 ? `Backend Developer ${i}` : `Data Engineer ${i}`, `g${i}`, text);
    })();
    const t = performance.now();
    expect(refreshEstimates(db)).toBe(25_000);
    expect(performance.now() - t).toBeLessThan(5000);
    // and a read of the area over all of them (cities only, so every row's places are read) stays quick
    db.query("UPDATE postings SET places = ?, place_how = 'city'").run(JSON.stringify([{ city: "Prague", cc: "CZ", lat: 50.0755, lon: 14.4378 }]));
    const t2 = performance.now();
    const all = postingsInArea(db, { bounds: { west: 14, south: 49.8, east: 15, north: 50.3 }, show: "all", remote: false, limit: 100 });
    expect(all.counts.total).toBe(25_000);
    expect(all.postings).toHaveLength(100);
    expect(performance.now() - t2).toBeLessThan(2000);
  });
});

describe("GET /api/postings/area", () => {
  function world() {
    const w = setup();
    const { db, score } = w;
    const pin = seed(db, { title: "Data Engineer", how: "address", lat: 50.08, lon: 14.43, city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const cityOnly = seed(db, { title: "Software Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const best = seed(db, { title: "Data Platform Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const brno = seed(db, { title: "Data Engineer", how: "address", lat: 49.2, lon: 16.6, city: "Brno", cityLat: BRNO.lat, cityLon: BRNO.lon });
    const remote = seed(db, { title: "Data Engineer", remote: true });
    seed(db, { title: "Data Engineer", closed: true, how: "address", lat: 50.08, lon: 14.43, city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const nowhere = seed(db, { title: "Data Engineer" });
    return { ...w, pin, cityOnly, best, brno, remote, nowhere, score };
  }

  test("returns the postings in the bounds: scored first, then by estimate, with counts and a city summary", async () => {
    const w = world();
    await w.confirm();
    w.score(w.cityOnly, 55);
    const r = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}`)).body;
    expect(r.mode).toBe("area");
    expect(r.postings.map((p: any) => p.id)).toEqual([w.cityOnly, w.best, w.pin]);
    expect(r.counts).toMatchObject({ total: 3, scored: 1, notScored: 2, withoutAddress: 2, remote: 1, shown: 3 });
    expect(r.postings[0]).toMatchObject({ title: "Software Engineer", city: "Prague", hasAddress: false, placeHow: "city", score: 55, verdict: "maybe", lat: PRAGUE.lat, lng: PRAGUE.lon, remote: false });
    expect(r.postings[2]).toMatchObject({ hasAddress: true, placeHow: "address", score: null, verdict: null, lat: 50.08, estimate: 88 });
    expect(r.postings[1].estimate).toBeGreaterThanOrEqual(r.postings[2].estimate);
    expect(r.postings[2].distanceKm).toBeGreaterThan(150);
    expect(r.cities).toEqual([{ city: "Prague", lat: PRAGUE.lat, lng: PRAGUE.lon, count: 3, scored: 1, good: 1, bestScore: 55, bestEstimate: 88 }]);
    expect(r.remote).toEqual([]);
  });

  test("a job placed at its company's office or seat, or at a district, is approximate; an address or a typed office is not", async () => {
    const w = world();
    const at = { lat: 50.08, lon: 14.43, city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon };
    const office = seed(w.db, { title: "Data Engineer", how: "office", src: "page", ...at });
    const seat = seed(w.db, { title: "Data Engineer", how: "office", src: "wikidata", ...at });
    const typed = seed(w.db, { title: "Data Engineer", how: "office", src: "hand", ...at });
    const district = seed(w.db, { title: "Data Engineer", how: "district", src: "text", ...at });
    const r = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&limit=100`)).body;
    const by = (id: number) => r.postings.find((p: any) => p.id === id);
    expect([office, seat, typed, district, w.pin, w.cityOnly].map((id) => by(id).approx)).toEqual([true, true, false, true, false, false]);
  });

  test("dots: every posting with a point, only with bounds and when asked, best first", async () => {
    const w = world();
    await w.confirm();
    w.score(w.cityOnly, 55);
    const plain = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&limit=1`)).body;
    expect(plain.dots).toEqual([]);
    const r = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&limit=1&dots=1`)).body;
    expect(r.postings).toHaveLength(1);
    expect(r.dots.map((p: any) => p.id)).toEqual([w.cityOnly, w.best, w.pin]);
    // with no bounds the answer holds no dots: far out the page draws counts, not jobs
    expect((await w.call("GET", "/api/postings/area?dots=1")).body.dots).toEqual([]);
  });

  test("show=scored and show=good filter the list, not the counts; remote=1 adds the remote postings", async () => {
    const w = world();
    await w.confirm();
    w.score(w.cityOnly, 55);
    w.score(w.pin, 20);
    expect((await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&show=scored`)).body.postings.map((p: any) => p.id)).toEqual([w.cityOnly, w.pin]);
    const good = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&show=good&remote=1`)).body;
    expect(good.postings.map((p: any) => p.id)).toEqual([w.cityOnly]);
    expect(good.counts).toMatchObject({ total: 3, shown: 1 });
    expect(good.remote).toEqual([]);
    const all = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&remote=1`)).body;
    expect(all.remote.map((p: any) => p.id)).toEqual([w.remote]);
    expect(all.remote[0]).toMatchObject({ remote: true, lat: null });
  });

  test("a posting sent away is not listed; limit cuts the list but not the counts", async () => {
    const w = world();
    await w.confirm();
    w.score(w.cityOnly, 55);
    w.db.query("UPDATE matches SET state = 'dismissed' WHERE posting = ?").run(w.cityOnly);
    const r = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&limit=1`)).body;
    expect(r.counts.total).toBe(2);
    expect(r.postings).toHaveLength(1);
  });

  test("without bounds: the best anywhere, with a bubble per city", async () => {
    const w = world();
    await w.confirm();
    w.score(w.brno, 90);
    const r = (await w.call("GET", "/api/postings/area")).body;
    expect(r.mode).toBe("anywhere");
    expect(r.bounds).toBeNull();
    expect(r.postings[0].id).toBe(w.brno);
    expect(r.postings.map((p: any) => p.id)).toContain(w.nowhere);
    expect(r.cities.map((c: any) => [c.city, c.count, c.bestScore])).toEqual([["Prague", 3, null], ["Brno", 1, 90]]);
  });

  test("bounds across the 180th meridian, and bad parameters", async () => {
    const w = world();
    await w.confirm();
    expect((await w.call("GET", "/api/postings/area?west=170&south=-10&east=-170&north=10")).body.counts.total).toBe(0);
    expect((await w.call("GET", "/api/postings/area?west=14&south=49")).status).toBe(400);
    expect((await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&show=bad`)).status).toBe(400);
    expect((await w.call("GET", `/api/postings/area?${BOX_PRAGUE}&limit=0`)).status).toBe(400);
    expect((await w.call("GET", "/api/postings/area?west=a&south=1&east=2&north=3")).status).toBe(400);
  });
});

describe("POST /api/postings/area/score", () => {
  test("scores the best unscored postings in the area, by estimate, through the usual batch", async () => {
    const w = setup();
    await w.confirm();
    const low = seed(w.db, { title: "Software Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const high = seed(w.db, { title: "Data Platform Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const done = seed(w.db, { title: "Data Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    seed(w.db, { title: "Data Engineer", how: "city", city: "Brno", cityLat: BRNO.lat, cityLon: BRNO.lon });
    w.score(done, 70);
    const bounds = { west: 14, south: 49.8, east: 15, north: 50.3 };
    const res = await w.call("POST", "/api/postings/area/score", { bounds, limit: 1 });
    expect(res.status).toBe(202);
    expect(res.body.batch.items.map((i: any) => i.posting)).toEqual([high]);
    for (let i = 0; i < 200 && w.runs.started.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 30));
    const area = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}`)).body;
    expect(area.counts).toMatchObject({ total: 3, scored: 2 });
    const second = await w.call("POST", "/api/postings/area/score", { bounds });
    expect(second.body.batch.items.map((i: any) => i.posting)).toEqual([low]);
  });

  test("one posting by id, and a bad box is refused", async () => {
    const w = setup();
    await w.confirm();
    const id = seed(w.db, { title: "Barista", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const one = await w.call("POST", "/api/postings/area/score", { posting: id });
    expect(one.status).toBe(202);
    expect(one.body.batch.items.map((i: any) => i.posting)).toEqual([id]);
    await new Promise((r) => setTimeout(r, 30));
    expect((await w.call("POST", "/api/postings/area/score", { bounds: { west: 1 } })).status).toBe(400);
  });
});

describe("an unscored posting: Not for me and To pipeline (B.114)", () => {
  test("Not for me hides it from the area and the pick, the dismissed list shows it, Bring it back undoes it", async () => {
    const w = setup();
    await w.confirm();
    const id = seed(w.db, { title: "Data Engineer", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    const other = seed(w.db, { title: "Data Analyst", how: "city", city: "Prague", cityLat: PRAGUE.lat, cityLon: PRAGUE.lon });
    expect((await w.call("POST", `/api/matches/${id}/dismiss`)).status).toBe(200);
    const area = (await w.call("GET", `/api/postings/area?${BOX_PRAGUE}`)).body;
    expect(area.postings.map((p: any) => p.id)).toEqual([other]);
    expect(area.counts.total).toBe(1);
    expect(area.cities[0].count).toBe(1);
    const gone = (await w.call("GET", "/api/postings/dismissed")).body.postings;
    expect(gone).toMatchObject([{ id, score: null }]);
    expect(dismissedPostings(w.db).map((p) => p.id)).toEqual([id]);
    expect((await w.call("GET", `/api/postings/${id}`)).body.posting).toMatchObject({ dismissed: true, scored: false });
    // the night does not pick it, and a person's "score the best here" does not either
    expect(candidates(w.db, { scope: "anywhere", limit: 10 }).map((c) => c.id)).toEqual([other]);
    expect(pool(w.db, "anywhere").map((c) => c.id)).toEqual([other]);
    expect(candidates(w.db, { scope: "anywhere", limit: 10, only: id }).map((c) => c.id)).toEqual([id]);
    // undo
    await w.call("POST", `/api/matches/${id}/restore`);
    expect((await w.call("GET", "/api/postings/dismissed")).body.postings).toEqual([]);
    expect((await w.call("GET", `/api/postings/area?${BOX_PRAGUE}`)).body.postings.length).toBe(2);
    expect(candidates(w.db, { scope: "anywhere", limit: 10 }).length).toBe(2);
    expect((await w.call("POST", "/api/matches/99999/dismiss")).status).toBe(404);
  });

  test("a dismissed posting that is scored anyway stays dismissed until it is brought back", async () => {
    const w = setup();
    await w.confirm();
    const id = seed(w.db, { title: "Data Engineer" });
    await w.call("POST", `/api/matches/${id}/dismiss`);
    saveMatch(w.db, id, { score: 80, verdict: "strong", reasons: [], gaps: [] } as never, 0, true, "r", NOW);
    expect((w.db.query("SELECT state FROM matches WHERE posting = ?").get(id) as { state: string }).state).toBe("dismissed");
    expect(dismissedPostings(w.db)).toEqual([]);
    await w.call("POST", `/api/matches/${id}/restore`);
    expect((w.db.query("SELECT state FROM matches WHERE posting = ?").get(id) as { state: string }).state).toBe("new");
    expect(w.db.query("SELECT 1 FROM posting_dismissals").get()).toBeNull();
  });

  test("To pipeline puts it on the board without a score; it can be scored later and keeps its place", async () => {
    const w = setup();
    await w.confirm();
    const a = seed(w.db, { title: "Data Engineer" });
    const b = seed(w.db, { title: "Data Analyst" });
    expect((await w.call("POST", `/api/matches/${a}/pipeline`)).status).toBe(200);
    expect((await w.call("POST", `/api/matches/${b}/pipeline`)).status).toBe(200);
    expect((await w.call("POST", `/api/matches/${a}/pipeline`)).status).toBe(200);
    expect((await w.call("POST", "/api/matches/99999/pipeline")).status).toBe(404);
    const board = (await w.call("GET", "/api/applications")).body.applications;
    expect(board.map((c: any) => [c.posting, c.stage, c.score, c.verdict])).toEqual([[a, "saved", null, null], [b, "saved", null, null]]);
    // the night leaves a card on the board alone, "score this posting" may take it
    expect(candidates(w.db, { scope: "anywhere", limit: 10 })).toEqual([]);
    expect(candidates(w.db, { scope: "anywhere", limit: 10, only: a }).map((c) => c.id)).toEqual([a]);
    saveMatch(w.db, a, { score: 75, verdict: "strong", reasons: [], gaps: [] } as never, 0, true, "r", NOW);
    expect((w.db.query("SELECT state FROM matches WHERE posting = ?").get(a) as { state: string }).state).toBe("moved");
    const after = (await w.call("GET", "/api/applications")).body.applications;
    expect(after.map((c: any) => [c.posting, c.position, c.score])).toEqual([[a, 0, 75], [b, 1, null]]);
  });
});

describe("the remote label reads the title (B.114)", () => {
  const sp = (title: string): StoredPlace => ({ text: "Remote", places: [], remote: true, scopeHint: [], ccHint: null, title });
  const home = { lat: 49.2, lon: 16.6, cc: "CZ", roles: [], radiusKm: null } as never;
  test("titleScope: only a place next to remote or only counts", () => {
    expect(titleScope("Data Engineer - Brazil/Remote")).toEqual(["BR"]);
    expect(titleScope("Data Engineer (US only)")).toEqual(["US"]);
    expect(titleScope("Data Engineer, Remote Europe")).toEqual(["EU"]);
    expect(titleScope("Data Engineer (Remote - Canada)")).toEqual(["CA"]);
    expect(titleScope("Berlin Wall Designer")).toEqual([]);
    expect(titleScope("Brazil Market Analyst")).toEqual([]);
    expect(titleScope("Remote support for us")).toEqual([]);
    expect(titleScope("Data Engineer")).toEqual([]);
  });
  test("the label says Brazil only; a title without a limit still says region not stated", () => {
    expect(classifyVia(sp("Data Engineer - Brazil/Remote"), home)).toMatchObject({ cls: "rno", label: "Remote · Brazil only" });
    expect(classifyVia(sp("Data Engineer"), home)).toMatchObject({ cls: "run", label: "Remote · region not stated" });
    expect(classifyVia(sp("Berlin Wall Designer"), home).label).toBe("Remote · region not stated");
  });
});
