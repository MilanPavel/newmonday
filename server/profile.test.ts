import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { resolveHome } from "./feeds/home.ts";
import { searchPlaces, readText } from "./feeds/places.ts";
import { GolemUnavailable, lazyHub, withLimits, type GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";

/** A GolemRuns that starts nothing real: it records what it was sent and plays a script of events. */
class FakeRuns implements GolemRuns {
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { name: WorkflowName; input: Record<string, unknown>; user: string }[] = [];
  script: RunEvent[] = [{ kind: "state", state: "working", error: null }, { kind: "step", key: "profile", title: "Write the profile", status: "done" }, { kind: "state", state: "completed", error: null }];
  result: unknown = { profile: { roles: ["Data Engineer", "data engineer"], skills: ["SQL", "Python"], years: 9, languages: ["English"], home_place: "Brno, Czechia", wishes: ["remote"], avoid: ["on-call"] } };
  startError: Error | null = null;
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    this.started.push({ name, input, user: who.user });
    return "run_1";
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output() {
    return this.result;
  }
  async *events() {
    yield* this.script;
  }
  async cancel() {
    return true;
  }
  async answer() {}
}

const NOW = new Date("2026-12-01T09:00:00Z");
const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });

function setup(runs: GolemRuns | null = new FakeRuns()) {
  const db = openDb(":memory:");
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, ...(runs ? { golem: hubOf(runs) } : {}) });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
    return res;
  };
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test replies are read loosely
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const events = async (id: string) => {
    const res = await call("GET", `/api/runs/${id}/events`);
    const text = await res.text();
    return text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)) as Record<string, unknown>);
  };
  return { db, call, json, events };
}

const CV = "Dana Example\ndana@example.test\n+420 601 234 567\nHlavní 12, 602 00 Brno\nhttps://www.linkedin.com/in/dana-example\nData engineer, 9 years: SQL, Python, Kafka.";

describe("the first run", () => {
  test("home, CV in, steps live, profile out, nothing saved until confirmed", async () => {
    const runs = new FakeRuns();
    const { db, json, events } = setup(runs);
    expect((await json("GET", "/api/profile")).body["onboarded"]).toBe(false);
    expect((await json("PUT", "/api/profile", { home: "Brno, Czechia", scope: "country" })).body["home"]).toMatchObject({ place: "Brno, Czechia", scope: "country", readable: true });

    const started = await json("POST", "/api/intake", { cv: CV, cvName: "cv.txt", wishes: "remote, mail me at dana@example.test" });
    expect(started.status).toBe(201);
    expect(started.body["run"]).toBe("run_1");
    expect(runs.started[0]).toMatchObject({ name: "intake", user: "person-1" });

    const seen = await events("run_1");
    expect(seen.map((e) => e["kind"])).toEqual(["state", "step", "state", "result"]);
    expect(seen[1]).toMatchObject({ title: "Write the profile" });
    expect(seen[3]?.["profile"]).toEqual({ roles: ["Data Engineer"], skills: ["SQL", "Python"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call"], next: "", levels: [], belowLevel: true });
    expect(seen[3]?.["homePlace"]).toBe("Brno, Czechia");

    // The proposal is not the profile yet.
    const before = (await json("GET", "/api/profile")).body;
    expect(before["onboarded"]).toBe(false);
    expect(before["profile"]["roles"]).toEqual([]);
    expect(before["cv"]).toMatchObject({ name: "cv.txt", chars: CV.length });

    // Confirming saves it.
    const confirmed = await json("PUT", "/api/profile", { profile: { ...(seen[3]?.["profile"] as object), roles: ["Data Engineer", "Analytics Engineer"] } });
    expect(confirmed.body["onboarded"]).toBe(true);
    expect(confirmed.body["profile"]["roles"]).toEqual(["Data Engineer", "Analytics Engineer"]);
    expect(resolveHome(db).roles).toEqual(["Data Engineer", "Analytics Engineer"]);

    const row = db.query("SELECT kind, status, person, finished_at AS fin, cost FROM runs WHERE golem_run_id = 'run_1'").get() as Record<string, unknown>;
    expect(row).toEqual({ kind: "intake", status: "completed", person: 1, fin: NOW.toISOString(), cost: null });
  });

  test("no contact detail goes to golem; the original stays in the database", async () => {
    const runs = new FakeRuns();
    const { db, json } = setup(runs);
    await json("POST", "/api/intake", { cv: CV, wishes: "write to dana@example.test or +420 601 234 567" });
    const sent = JSON.stringify(runs.started[0]?.input);
    for (const secret of ["dana@example.test", "601 234 567", "linkedin", "Hlavní 12", "602 00"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("[removed]");
    expect(sent).toContain("Data engineer, 9 years");
    expect((db.query("SELECT cv FROM people WHERE id = 1").get() as { cv: string }).cv).toBe(CV);
  });

  test("read my CV again uses the stored CV", async () => {
    const runs = new FakeRuns();
    const { json } = setup(runs);
    expect((await json("POST", "/api/intake", {})).status).toBe(400);
    await json("POST", "/api/intake", { cv: CV });
    expect((await json("POST", "/api/intake", {})).status).toBe(201);
    expect(runs.started).toHaveLength(2);
    expect((runs.started[1]?.input as { cv: string }).cv).toContain("Data engineer, 9 years");
  });

  test("a failed run says why and saves nothing", async () => {
    const runs = new FakeRuns();
    runs.script = [{ kind: "state", state: "working", error: null }, { kind: "state", state: "failed", error: "the model refused" }];
    const { db, json, events } = setup(runs);
    await json("POST", "/api/intake", { cv: CV });
    const seen = await events("run_1");
    expect(seen.at(-1)).toEqual({ kind: "error", message: "the model refused" });
    expect(seen.some((e) => e["kind"] === "result")).toBe(false);
    expect(db.query("SELECT status, error FROM runs").get()).toEqual({ status: "failed", error: "the model refused" });
    expect((await json("GET", "/api/profile")).body["onboarded"]).toBe(false);
    // The form is kept: the CV is stored for the next try.
    expect((await json("GET", "/api/profile")).body["cv"]).not.toBeNull();
  });

  test("something that is not a profile is an error, not a profile", async () => {
    const runs = new FakeRuns();
    runs.result = { nope: true };
    const { json, events } = setup(runs);
    await json("POST", "/api/intake", { cv: CV });
    expect((await events("run_1")).at(-1)).toMatchObject({ kind: "error", message: expect.stringContaining("not a profile") });
  });

  test("a finished run is answered from the database, without golem", async () => {
    const runs = new FakeRuns();
    const first = setup(runs);
    await first.json("POST", "/api/intake", { cv: CV });
    await first.events("run_1");
    const again = createApp(first.db, "/x", { now: () => NOW });
    const res = await again(new Request("http://x/api/runs/run_1/events"));
    expect((await res.text()).includes('"kind":"result"')).toBe(true);
    const got = await (await again(new Request("http://x/api/runs/run_1"))).json();
    expect(got).toMatchObject({ status: "completed", result: { homePlace: "Brno, Czechia" } });
  });

  test("a golem that drops mid-run ends the stream with an error", async () => {
    const runs = new FakeRuns();
    runs.events = async function* () {
      yield { kind: "state", state: "working", error: null } satisfies RunEvent;
      throw new Error("socket closed");
    };
    const { json, events } = setup(runs);
    await json("POST", "/api/intake", { cv: CV });
    expect((await events("run_1")).at(-1)).toEqual({ kind: "error", message: "lost contact with golem: socket closed" });
  });
});

describe("without golem", () => {
  test("a run cannot start and says so; the CV is kept and the profile can be typed", async () => {
    const { json } = setup(null);
    const res = await json("POST", "/api/intake", { cv: CV, wishes: "remote" });
    expect(res.status).toBe(503);
    expect(res.body["error"]).toContain("without golem");
    expect(res.body["golem"]).toBe(false);
    expect((await json("GET", "/api/profile")).body["cv"]).toMatchObject({ chars: CV.length });
    const typed = await json("PUT", "/api/profile", { home: "Prague, Czechia", profile: { roles: ["Backend Engineer"], skills: [], years: 4, languages: [], wishes: [], avoid: [] } });
    expect(typed.status).toBe(200);
    expect(typed.body["onboarded"]).toBe(true);
  });

  test("a start that golem refuses is a 503 with golem's words", async () => {
    const runs = new FakeRuns();
    runs.startError = new Error("golem does not list the workflow intake");
    const { json } = setup(runs);
    const res = await json("POST", "/api/intake", { cv: CV });
    expect(res.status).toBe(503);
    expect(res.body["error"]).toContain("golem does not list the workflow intake");
  });

  test("the hub connects on first use and says why it could not", async () => {
    let tries = 0;
    const hub = lazyHub(() => {
      tries++;
      throw new Error("GOLEM_URL is set, so GOLEM_KEY must be set too");
    });
    await expect(hub.get()).rejects.toBeInstanceOf(GolemUnavailable);
    await expect(hub.get()).rejects.toThrow(/GOLEM_KEY/);
    expect(tries).toBe(2);
    const never = lazyHub(() => ({ runs: { ...new FakeRuns(), start: () => new Promise<string>(() => undefined) } as unknown as GolemRuns, close() {} }), 30);
    await expect((await never.get()).start("intake", {}, { user: "person-1" })).rejects.toThrow(/did not answer/);
  });

  test("withLimits lets events through and gives up on a first event that never comes", async () => {
    const runs = new FakeRuns();
    const got: RunEvent[] = [];
    for await (const e of withLimits(runs, 100).events("run_1")) got.push(e);
    expect(got.at(-1)).toEqual({ kind: "state", state: "completed", error: null });
    runs.events = async function* () {
      await new Promise(() => undefined);
    };
    await expect(withLimits(runs, 30).events("run_1")[Symbol.asyncIterator]().next()).rejects.toThrow(/did not answer/);
  });
});

describe("the profile, the home and the postings", () => {
  const post = (db: ReturnType<typeof openDb>, title: string, place: string, lat: number, lon: number, cc: string, city: string) =>
    db
      .query(
        `INSERT INTO postings (feed, company, title, url, first_seen, last_seen, place_raw, places, remote, scope_hint, feed_id)
         VALUES ('greenhouse', 'Acme', ?, ?, 'x', 'x', ?, ?, 0, '[]', ?)`,
      )
      .run(title, `https://example.test/${title}`, place, JSON.stringify([{ city, cc, lat, lon }]), title);
  const klass = (db: ReturnType<typeof openDb>, title: string) => db.query("SELECT scope_class AS c, prescore AS p FROM postings WHERE title = ?").get(title) as { c: string; p: number };

  test("changing the home classifies the postings again", async () => {
    const { db, json } = setup();
    post(db, "Data Engineer", "Brno", 49.195, 16.608, "CZ", "Brno");
    post(db, "Cook", "Berlin", 52.52, 13.405, "DE", "Berlin");
    const first = await json("PUT", "/api/profile", { home: "Brno, Czechia", scope: "near" });
    expect(first.body["reclassified"]).toBe(true);
    expect(klass(db, "Data Engineer").c).toBe("near");
    expect(klass(db, "Cook").c).toBe("eu");
    const moved = await json("PUT", "/api/profile", { home: "Berlin, Germany" });
    expect(moved.body["reclassified"]).toBe(true);
    expect(klass(db, "Data Engineer").c).toBe("eu");
    expect(klass(db, "Cook").c).toBe("near");
    expect((await json("PUT", "/api/profile", { scope: "europe" })).body["reclassified"]).toBe(false);
  });

  test("the radius is a setting", async () => {
    const { db, json } = setup();
    post(db, "Data Engineer", "Brno", 49.195, 16.608, "CZ", "Brno");
    await json("PUT", "/api/profile", { home: "Prague, Czechia" });
    expect(klass(db, "Data Engineer").c).toBe("cz");
    await json("PUT", "/api/profile", { radiusKm: 300 });
    expect(klass(db, "Data Engineer").c).toBe("near");
    expect((await json("GET", "/api/sources")).body["home"]).toMatchObject({ radiusKm: 300 });
    expect((await json("PUT", "/api/profile", { radiusKm: 0 })).status).toBe(400);
    expect((await json("PUT", "/api/profile", { radiusKm: 12.5 })).status).toBe(400);
  });

  test("wanted roles feed the title pre-score", async () => {
    const { db, json } = setup();
    post(db, "Pastry Chef", "Brno", 49.195, 16.608, "CZ", "Brno");
    expect(klass(db, "Pastry Chef").p).toBe(0);
    const res = await json("PUT", "/api/profile", { profile: { roles: ["pastry chef"], skills: [], years: 2, languages: [], wishes: [], avoid: [] } });
    expect(res.body["reclassified"]).toBe(true);
    expect(klass(db, "Pastry Chef").p).toBeGreaterThanOrEqual(60);
  });

  test("an edit by hand is validated and replaces the profile", async () => {
    const { json } = setup();
    const ok = { roles: [" Data  Engineer "], skills: ["SQL"], years: 3.4, languages: [], wishes: [], avoid: [] };
    expect((await json("PUT", "/api/profile", { profile: ok })).body["profile"]).toMatchObject({ roles: ["Data Engineer"], years: 3 });
    for (const bad of [{ ...ok, roles: "x" }, { ...ok, skills: [1] }, { ...ok, years: "9" }, "text", { roles: [] }]) expect((await json("PUT", "/api/profile", { profile: bad })).status).toBe(400);
    expect((await json("PUT", "/api/profile", { scope: "moon" })).status).toBe(400);
    expect((await json("PUT", "/api/profile", [])).status).toBe(400);
    expect((await json("GET", "/api/profile")).body["profile"]["skills"]).toEqual(["SQL"]);
  });

  test("a home the gazetteer cannot read is kept and flagged", async () => {
    const { json } = setup();
    const res = await json("PUT", "/api/profile", { home: "Nowhereville" });
    expect(res.body["home"]).toMatchObject({ place: "Nowhereville", readable: false });
  });

  test("the place search finds cities and returns a string the app reads back", async () => {
    const { json } = setup();
    const { body } = await json("GET", "/api/places?q=brn");
    expect(body["places"][0]).toMatchObject({ city: "Brno", cc: "CZ", place: "Brno, Czechia" });
    for (const hit of searchPlaces("ber", undefined, 20)) expect(readText(hit.place).places.some((p) => p.cc === hit.cc)).toBe(true);
    expect((await json("GET", "/api/places?q=b")).body["places"]).toEqual([]);
  });

  test("the header's home is the person's, not the default", async () => {
    const { json } = setup();
    expect((await json("GET", "/api/stats")).body["home"]).toBe("");
    await json("PUT", "/api/profile", { home: "Brno, Czechia" });
    expect((await json("GET", "/api/stats")).body["home"]).toBe("Brno, Czechia");
  });

  test("an unknown run is 404", async () => {
    const { json } = setup();
    expect((await json("GET", "/api/runs/nope")).status).toBe(404);
    expect((await json("GET", "/api/runs/nope/events")).status).toBe(404);
  });
});
