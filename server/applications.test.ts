/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createApp, stats } from "./app.ts";
import { openDb } from "./db.ts";
import { MIGRATIONS, migrate } from "./migrations.ts";

const NOW = new Date(2026, 10, 29, 12, 0, 0);
const at = (days: number) => new Date(+NOW + days * 86_400_000);

function setup() {
  const db = openDb(":memory:");
  let clock = NOW;
  const app = createApp(db, "/nonexistent-web-dir", { now: () => clock });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) }));
    return { status: res.status, body: (await res.json()) as any };
  };
  const add = async (title: string, stage?: string) => (await call("POST", "/api/applications", { title, company: "Acme", ...(stage ? { stage } : {}) })).body;
  const lane = (board: any, stage: string): string[] => board.applications.filter((a: any) => a.stage === stage).map((a: any) => a.title);
  return { db, call, add, lane, tick: (d: Date) => (clock = d) };
}

describe("migration 3", () => {
  test("keeps the rows of the old table, renames draft to drafting and numbers each stage", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((m) => m.id < 3)) {
      db.run(m.sql);
      db.query("INSERT INTO schema_migrations (id, applied_at) VALUES (?, 'x')").run(m.id);
    }
    db.run("INSERT INTO people (id, name) VALUES (1, 'me')");
    for (const n of [1, 2, 3]) db.run(`INSERT INTO postings (id, feed, company, title, url, first_seen, last_seen) VALUES (${n}, 'f', 'c', 't${n}', 'u${n}', 'x', 'x')`);
    db.run("INSERT INTO applications (person, posting, stage, updated_at) VALUES (1, 1, 'draft', '2026-11-01T00:00:00Z'), (1, 2, 'draft', '2026-11-02T00:00:00Z'), (1, 3, 'applied', '2026-11-03T00:00:00Z')");
    // Later migrations (16 and on) are not this test's business.
    expect(migrate(db).filter((id) => id <= 15)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    const rows = db.query("SELECT posting, stage, position, stage_since FROM applications ORDER BY posting").all();
    expect(rows).toEqual([
      { posting: 1, stage: "drafting", position: 0, stage_since: "2026-11-01T00:00:00Z" },
      { posting: 2, stage: "drafting", position: 1, stage_since: "2026-11-02T00:00:00Z" },
      { posting: 3, stage: "applied", position: 0, stage_since: "2026-11-03T00:00:00Z" },
    ]);
  });
});

describe("the applications api", () => {
  test("an empty board lists the six stages and nothing else", async () => {
    const { call } = setup();
    const { status, body } = await call("GET", "/api/applications");
    expect(status).toBe(200);
    expect(body).toEqual({ today: "2026-11-29", stages: ["saved", "drafting", "applied", "interview", "offer", "closed"], applications: [] });
  });

  test("adds a card by hand at the bottom of saved, with a link kept only when it is one", async () => {
    const { call } = setup();
    const a = await call("POST", "/api/applications", { title: "Data Engineer", company: "Wolt", url: "https://wolt.test/1" });
    expect(a.status).toBe(201);
    const b = await call("POST", "/api/applications", { title: "Analytics Engineer", company: "Rohlik" });
    expect(b.body.applications.map((x: any) => [x.title, x.stage, x.position, x.url, x.days])).toEqual([
      ["Data Engineer", "saved", 0, "https://wolt.test/1", 0],
      ["Analytics Engineer", "saved", 1, null, 0],
    ]);
    expect(b.body.applications[0].history).toEqual([{ from: null, to: "saved", at: NOW.toISOString() }]);
  });

  test("refuses a card with no title, a bad link or a bad stage", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/applications", { company: "x" })).status).toBe(400);
    expect((await call("POST", "/api/applications", { title: "t", company: "c", url: "javascript:alert(1)" })).status).toBe(400);
    expect((await call("POST", "/api/applications", { title: "t", company: "c", stage: "won" })).status).toBe(400);
    expect((await call("POST", "/api/applications", "nope")).status).toBe(400);
  });

  test("adds a card from a posting id, once", async () => {
    const { db, call } = setup();
    db.run("INSERT INTO postings (id, feed, company, title, url, place_label, first_seen, last_seen) VALUES (7, 'greenhouse', 'Stripe', 'Backend', 'https://s.test/7', 'Prague', 'x', 'x')");
    const a = await call("POST", "/api/applications", { posting: 7, stage: "drafting" });
    expect(a.body.applications[0]).toMatchObject({ posting: 7, title: "Backend", company: "Stripe", place: "Prague", stage: "drafting", url: "https://s.test/7" });
    expect((await call("POST", "/api/applications", { posting: 7 })).status).toBe(409);
    expect((await call("POST", "/api/applications", { posting: 99 })).status).toBe(404);
  });

  test("a hand-made card does not count as a read posting", async () => {
    const { db, add } = setup();
    await add("One");
    expect(stats(db).read).toBe(0);
    expect(stats(db).feeds).toBe(0);
  });

  test("moving within a column reorders and keeps the positions dense", async () => {
    const { call, add, lane } = setup();
    for (const t of ["A", "B", "C", "D"]) await add(t);
    let b = (await call("GET", "/api/applications")).body;
    const id = (t: string) => b.applications.find((a: any) => a.title === t).id;
    b = (await call("POST", `/api/applications/${id("D")}/move`, { stage: "saved", index: 0 })).body;
    expect(lane(b, "saved")).toEqual(["D", "A", "B", "C"]);
    b = (await call("POST", `/api/applications/${id("D")}/move`, { stage: "saved", index: 2 })).body;
    expect(lane(b, "saved")).toEqual(["A", "B", "D", "C"]);
    b = (await call("POST", `/api/applications/${id("A")}/move`, { stage: "saved", index: 99 })).body;
    expect(lane(b, "saved")).toEqual(["B", "D", "C", "A"]);
    expect(b.applications.map((a: any) => a.position)).toEqual([0, 1, 2, 3]);
    // staying in the stage writes no history
    expect(b.applications.every((a: any) => a.history.length === 1)).toBe(true);
  });

  test("moving between columns closes the gap, inserts at the index and writes history and days in stage", async () => {
    const { call, add, lane, tick } = setup();
    for (const t of ["A", "B", "C"]) await add(t);
    await add("X", "applied");
    await add("Y", "applied");
    let b = (await call("GET", "/api/applications")).body;
    const id = (t: string) => b.applications.find((a: any) => a.title === t).id;
    tick(at(3));
    b = (await call("POST", `/api/applications/${id("A")}/move`, { stage: "applied", index: 1 })).body;
    expect(lane(b, "saved")).toEqual(["B", "C"]);
    expect(lane(b, "applied")).toEqual(["X", "A", "Y"]);
    const per = (s: string) => b.applications.filter((a: any) => a.stage === s).map((a: any) => a.position);
    expect(per("saved")).toEqual([0, 1]);
    expect(per("applied")).toEqual([0, 1, 2]);
    const moved = b.applications.find((a: any) => a.title === "A");
    expect(moved.history.map((h: any) => [h.from, h.to])).toEqual([[null, "saved"], ["saved", "applied"]]);
    expect(moved.days).toBe(0);
    expect(b.applications.find((a: any) => a.title === "B").days).toBe(3);
    b = (await call("POST", `/api/applications/${id("B")}/move`, { stage: "offer" })).body;
    expect(lane(b, "offer")).toEqual(["B"]);
    expect(lane(b, "saved")).toEqual(["C"]);
  });

  test("refuses a move to a stage that does not exist or of a card that does not", async () => {
    const { call, add } = setup();
    const id = (await add("A")).applications[0].id;
    expect((await call("POST", `/api/applications/${id}/move`, { stage: "won" })).status).toBe(400);
    expect((await call("POST", `/api/applications/${id}/move`, { stage: "saved", index: "x" })).status).toBe(400);
    expect((await call("POST", "/api/applications/999/move", { stage: "saved" })).status).toBe(404);
  });

  test("edits the note, the next step and the next date, and clears the date", async () => {
    const { call, add } = setup();
    const id = (await add("A")).applications[0].id;
    let b = (await call("PATCH", `/api/applications/${id}`, { note: "Ask Jana for an intro", nextStep: "Send CV", nextDate: "2026-12-01" })).body;
    expect(b.applications[0]).toMatchObject({ note: "Ask Jana for an intro", nextStep: "Send CV", nextDate: "2026-12-01" });
    b = (await call("PATCH", `/api/applications/${id}`, { nextDate: "" })).body;
    expect(b.applications[0]).toMatchObject({ note: "Ask Jana for an intro", nextDate: null });
    expect((await call("PATCH", `/api/applications/${id}`, { nextDate: "2026-02-31" })).status).toBe(400);
    expect((await call("PATCH", `/api/applications/${id}`, { nextDate: "tomorrow" })).status).toBe(400);
    expect((await call("PATCH", "/api/applications/999", { note: "x" })).status).toBe(404);
  });

  test("deleting a card closes the gap and its history goes with it", async () => {
    const { db, call, add, lane } = setup();
    for (const t of ["A", "B", "C"]) await add(t);
    let b = (await call("GET", "/api/applications")).body;
    b = (await call("DELETE", `/api/applications/${b.applications[0].id}`)).body;
    expect(lane(b, "saved")).toEqual(["B", "C"]);
    expect(b.applications.map((a: any) => a.position)).toEqual([0, 1]);
    expect((db.query("SELECT COUNT(*) AS n FROM application_history").get() as { n: number }).n).toBe(2);
    expect((await call("DELETE", "/api/applications/999")).status).toBe(404);
  });

  test("NEEDS YOU counts the cards whose next date is today or past, not the closed ones", async () => {
    const { db, call, add, tick } = setup();
    for (const t of ["past", "today", "later", "closed"]) await add(t);
    const b = (await call("GET", "/api/applications")).body;
    const id = (t: string) => b.applications.find((a: any) => a.title === t).id;
    await call("PATCH", `/api/applications/${id("past")}`, { nextDate: "2026-11-20" });
    await call("PATCH", `/api/applications/${id("today")}`, { nextDate: "2026-11-29" });
    await call("PATCH", `/api/applications/${id("later")}`, { nextDate: "2026-12-05" });
    await call("PATCH", `/api/applications/${id("closed")}`, { nextDate: "2026-11-01" });
    await call("POST", `/api/applications/${id("closed")}/move`, { stage: "closed" });
    expect(stats(db, NOW).needsYou).toBe(2);
    expect((await call("GET", "/api/stats")).body.needsYou).toBe(2);
    tick(at(7));
    expect((await call("GET", "/api/stats")).body.needsYou).toBe(3);
  });
});

describe("an ad that closed", () => {
  test("the card stays and says so; a card added by hand never does", async () => {
    const { db, call, add } = setup();
    await add("By hand");
    db.query("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen) VALUES ('remotive', 'a', 'Acme', 'From a feed', 'https://jobs.example.test/a', 't', 't')").run();
    const posting = (db.query("SELECT id FROM postings WHERE feed = 'remotive'").get() as { id: number }).id;
    await call("POST", "/api/applications", { posting });
    const flags = async () => ((await call("GET", "/api/applications")).body.applications as any[]).map((a) => [a.title, a.adClosed]);
    expect(await flags()).toEqual([["By hand", false], ["From a feed", false]]);
    db.query("UPDATE postings SET closed_at = 't2' WHERE id = ?").run(posting);
    expect(await flags()).toEqual([["By hand", false], ["From a feed", true]]);
    // It opens again when the feed lists it.
    db.query("UPDATE postings SET closed_at = NULL WHERE id = ?").run(posting);
    expect(await flags()).toEqual([["By hand", false], ["From a feed", false]]);
  });
});
