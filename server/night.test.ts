/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { CATCH_UP_MS, NightShift, nextRunAt, REAL_TIMER, RETRY_MS, TOO_SOON_MS, type Timer } from "./night.ts";
import type { Adapter, FeedPosting, Http } from "./feeds/types.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { Scorer } from "./scoring.ts";
import { saveProfile } from "./profile.ts";

/** Local time, so the tests mean the same in every time zone. */
const at = (day: number, h: number, min = 0) => new Date(2026, 11, day, h, min, 0, 0);

/** A clock a test moves by hand. */
class Clock {
  constructor(public t: Date) {}
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t = new Date(+this.t + ms);
  }
}

/** A timer that never waits: it keeps the callback and the delay, and a test fires it. */
class FakeTimer implements Timer {
  pending: { fn: () => void; ms: number; id: number }[] = [];
  private n = 0;
  set(fn: () => void, ms: number) {
    const id = ++this.n;
    this.pending.push({ fn, ms, id });
    return id;
  }
  clear(h: unknown) {
    this.pending = this.pending.filter((p) => p.id !== h);
  }
  fire() {
    const p = this.pending.shift();
    if (!p) throw new Error("no timer is set");
    p.fn();
  }
}

/** A GolemRuns for `nightly_scout`: it records what it was sent. Never a model. */
class ScoutRuns implements GolemRuns {
  readonly canChat = false;
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { id: string; name: WorkflowName; input: any; user: string }[] = [];
  state: "completed" | "failed" | "canceled" = "completed";
  error = "the model did not answer";
  garbage = false;
  startError: Error | null = null;
  brief = "Two roles stand out: the platform one for its SQL work, the analytics one for the team.";
  scores = new Map<string, number>();
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, name, input, user: who.user });
    return id;
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    const sent = this.started.find((s) => s.id === id)?.input.postings as { id: string }[];
    if (this.garbage) return { nonsense: true };
    const scores = sent.map((p, i) => {
      const score = this.scores.get(p.id) ?? 90 - i * 10;
      return { id: p.id, score, reasons: ["Uses the tools you list", "  Same\n  field "], gaps: ["No streaming experience"], verdict: score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip" };
    });
    const top = [...scores].sort((a, b) => b.score - a.score).slice(0, 3).map((s) => s.id);
    return { scores, top, brief: this.brief };
  }
  async *events(id: string): AsyncGenerator<RunEvent> {
    yield { kind: "step", key: "score", title: "Score", status: "done" };
    if (this.state === "completed") yield { kind: "state", state: "completed", error: null };
    else yield { kind: "state", state: this.state, error: this.state === "failed" ? this.error : null };
    void id;
  }
  async cancel() {
    return true;
  }
  async answer() {}
}

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });
const NO_GOLEM: GolemHub = { get: () => Promise.reject(new GolemUnavailable("golem is not running here")) };

/** A board feed with invented postings, so a night reads "the feeds" without a network. */
function board(n: number, o: { fail?: boolean } = {}): Adapter {
  return {
    feed: "remotive",
    name: "Test board",
    group: "remote",
    async fetch() {
      if (o.fail) throw new Error("the board did not answer");
      const postings: FeedPosting[] = Array.from({ length: n }, (_, i) => ({
        feed: "remotive",
        feedId: `t${i + 1}`,
        company: `Acme ${i + 1}`,
        title: `Data Engineer ${i + 1}`,
        url: `https://jobs.example.test/${i + 1}`,
        postedAt: "2026-11-30",
        place: { text: "Prague, Czechia", remote: false },
        text: `Build pipelines in SQL, number ${i + 1}.`,
      }));
      return { postings };
    },
  };
}

const NO_HTTP: Http = { getJson: async () => ({ notModified: true }) };

const PROFILE = { roles: ["data engineer"], skills: ["SQL"], years: 6, languages: ["English"], wishes: ["remote, or write to anna@example.test"], avoid: [] };

function setup(o: { confirm?: boolean; budget?: number; runs?: GolemRuns | null; hub?: GolemHub; adapters?: Adapter[]; http?: Http | undefined; batch?: () => boolean; start?: Date } = {}) {
  const db = openDb(":memory:");
  const clock = new Clock(o.start ?? at(1, 9));
  const timer = new FakeTimer();
  const runs = o.runs === undefined ? new ScoutRuns() : o.runs;
  if (o.confirm !== false) saveProfile(db, { home: "Prague, Czechia", profile: PROFILE, ...(o.budget === undefined ? {} : { nightBudget: o.budget }) }, clock.now());
  else if (o.budget !== undefined) saveProfile(db, { nightBudget: o.budget }, clock.now());
  const shift = new NightShift({
    db,
    hub: o.hub ?? (runs ? hubOf(runs) : NO_GOLEM),
    http: "http" in o ? o.http : NO_HTTP,
    now: clock.now,
    batchRunning: o.batch ?? (() => false),
    timer,
    adapters: o.adapters ?? [board(5)],
  });
  return { db, clock, timer, runs: runs as ScoutRuns, shift };
}

const count = (db: Database, sql: string): number => (db.query(sql).get() as { n: number }).n;

describe("a night", () => {
  test("has three recorded steps: feeds read, candidates picked, golem scores and writes the brief", async () => {
    const { db, shift, runs } = setup();
    const started = await shift.runNow();
    expect(started.status).toBe("running");
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps.map((s) => [s.key, s.status])).toEqual([["ingest", "done"], ["pick", "done"], ["scout", "done"]]);
    expect(n.steps[0]!.note).toBe("1 of 1 feeds answered, 5 postings new");
    expect(n.feeds).toBe(1);
    expect(n.added).toBe(5);
    expect(n.picked).toBe(5);
    expect(n.scored).toBe(5);
    expect(n.cost).toBeNull();
    expect(n.brief).toContain("Two roles stand out");
    expect(n.top).toHaveLength(3);
    expect(runs.started).toHaveLength(1);
    expect(runs.started[0]!.name).toBe("nightly_scout");
    expect(runs.started[0]!.user).toBe("person-1");
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM runs WHERE kind = 'nightly_scout' AND status = 'completed'")).toBe(1);
    // The night is in the database, with its steps.
    const row = db.query("SELECT status, run, brief FROM nights").get() as any;
    expect(row).toEqual({ status: "done", run: "run_1", brief: runs.brief });
  });

  test("saves the scores exactly as a Matches batch saves them", async () => {
    const { db, shift, clock, runs } = setup({ adapters: [board(2)] });
    await shift.runNow();
    await shift.idle();
    const nightly = db.query("SELECT person, posting, score, verdict, reasons, gaps, profile_version, had_text, run, scored_at, state FROM matches ORDER BY posting").all() as any[];
    expect(nightly).toHaveLength(2);
    expect(nightly[0]).toMatchObject({ person: 1, score: 80, verdict: "strong", reasons: JSON.stringify(["Uses the tools you list", "Same field"]), gaps: JSON.stringify(["No streaming experience"]), had_text: 1, run: "run_1", scored_at: clock.now().toISOString(), state: "new" });
    expect(nightly[1]).toMatchObject({ score: 90, verdict: "strong" });
    expect(nightly[0].profile_version).toBe(1);

    // The same postings scored by a batch land in the same columns with the same cleaning.
    const other = setup({ adapters: [board(2)] });
    await other.shift.runNow();
    await other.shift.idle();
    other.db.run("DELETE FROM matches");
    const scorer = new Scorer(other.db, hubOf(new BatchRuns()), undefined, other.clock.now);
    await scorer.start({ limit: 2 });
    while (scorer.running()) await new Promise((r) => setTimeout(r, 2));
    const batch = other.db.query("SELECT person, posting, score, verdict, reasons, gaps, profile_version, had_text, state FROM matches ORDER BY posting").all() as any[];
    const strip = (r: any) => ({ person: r.person, verdict: r.verdict, reasons: r.reasons, gaps: r.gaps, profile_version: r.profile_version, had_text: r.had_text, state: r.state });
    expect(strip(batch[0])).toEqual(strip(nightly[0]));
    void runs;
  });

  test("a posting scored against the current profile is not picked again; a stale one is", async () => {
    const { db, shift, clock } = setup({ adapters: [board(3)] });
    await shift.runNow();
    await shift.idle();
    const again = await shift.runNow();
    await shift.idle();
    expect(again.id).toBe(2);
    expect(shift.current()!.picked).toBe(0);
    expect(shift.current()!.steps.map((s) => s.status)).toEqual(["done", "done", "skipped"]);
    saveProfile(db, { profile: { ...PROFILE, skills: ["SQL", "Python"] } }, clock.now());
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.picked).toBe(3);
  });

  test("sends golem the profile without contact details, and the postings with their text", async () => {
    const { shift, runs } = setup({ adapters: [board(1)] });
    await shift.runNow();
    await shift.idle();
    const input = runs.started[0]!.input;
    expect(JSON.stringify(input)).not.toContain("anna@example.test");
    expect(input.profile.wishes[0]).toContain("[removed]");
    expect(Object.keys(input.profile).sort()).toEqual(["avoid", "languages", "roles", "skills", "wishes", "years"]);
    expect(input.postings).toHaveLength(1);
    expect(Object.keys(input.postings[0]).sort()).toEqual(["company", "id", "place", "text", "title"]);
    expect(input.postings[0].text).toContain("Build pipelines in SQL");
    expect(input.top).toBe(3);
  });
});

describe("the budget", () => {
  test("at most N postings a night, the best first", async () => {
    const { shift, runs } = setup({ budget: 3, adapters: [board(8)] });
    await shift.runNow();
    await shift.idle();
    expect(runs.started[0]!.input.postings).toHaveLength(3);
    expect(shift.current()!.picked).toBe(3);
    expect(shift.current()!.steps[1]!.note).toContain("3 picked of at most 3");
  });

  test("the default is 20", async () => {
    const { shift, runs } = setup({ adapters: [board(25)] });
    await shift.runNow();
    await shift.idle();
    expect(runs.started[0]!.input.postings).toHaveLength(20);
  });

  test("0 turns scoring off: the feeds are read and golem is not asked", async () => {
    const { db, shift, runs } = setup({ budget: 0 });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(runs.started).toHaveLength(0);
    expect(n.status).toBe("done");
    expect(n.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped"]);
    expect(n.steps[2]!.note).toContain("the night's budget is 0");
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("nothing is scored without a confirmed profile", async () => {
    const { db, shift, runs } = setup({ confirm: false });
    await shift.runNow();
    await shift.idle();
    expect(runs.started).toHaveLength(0);
    expect(shift.current()!.steps[2]!.note).toContain("no confirmed profile");
    expect(shift.current()!.status).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("the profile refuses a budget over 60 or below 0, and an hour that is not one", () => {
    const db = openDb(":memory:");
    const now = at(1, 9);
    expect(() => saveProfile(db, { nightBudget: 61 }, now)).toThrow();
    expect(() => saveProfile(db, { nightBudget: -1 }, now)).toThrow();
    expect(() => saveProfile(db, { nightBudget: 2.5 }, now)).toThrow();
    expect(() => saveProfile(db, { nightHour: 24 }, now)).toThrow();
    expect(saveProfile(db, { nightBudget: 60, nightHour: 23 }, now).night).toEqual({ budget: 60, hour: 23 });
    expect(saveProfile(db, { nightBudget: 0 }, now).night).toEqual({ budget: 0, hour: 23 });
  });
});

describe("without golem", () => {
  test("the night still reads the feeds and says that scoring was skipped, and why", async () => {
    const { db, shift } = setup({ runs: null });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped"]);
    expect(n.steps[2]!.note).toBe("scoring skipped: golem is not reachable (golem is not running here)");
    expect(n.added).toBe(5);
    expect(n.scored).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
  });

  test("the next night with golem scores what the night without it left", async () => {
    let up = false;
    const runs = new ScoutRuns();
    const { shift } = setup({ hub: { get: async () => (up ? runs : Promise.reject(new GolemUnavailable("golem is not running here"))) } });
    await shift.runNow();
    await shift.idle();
    up = true;
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.scored).toBe(5);
  });
});

describe("a failure", () => {
  test("of nightly_scout is recorded with its reason, scores stay unsaved, and the next night tries again", async () => {
    const { db, shift, runs } = setup();
    runs.state = "failed";
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("failed");
    expect(n.steps.map((s) => s.status)).toEqual(["done", "done", "failed"]);
    expect(n.steps[2]!.note).toBe("the model did not answer");
    expect(n.brief).toBe("");
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
    expect(db.query("SELECT status, error FROM runs WHERE kind = 'nightly_scout'").get()).toEqual({ status: "failed", error: "the model did not answer" });

    runs.state = "completed";
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.status).toBe("done");
    expect(shift.current()!.scored).toBe(5);
  });

  test("of a run that returns nothing usable", async () => {
    const { shift, runs, db } = setup();
    runs.garbage = true;
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[2]).toMatchObject({ status: "failed", note: "golem returned no usable score" });
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("of golem refusing to start the run", async () => {
    const { shift, runs } = setup();
    runs.startError = new Error("the daemon said no");
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[2]).toMatchObject({ status: "failed", note: "golem did not start the run: the daemon said no" });
  });

  test("of the feeds is recorded, and the night goes on with what it holds", async () => {
    const { shift, runs, db } = setup({ adapters: [board(2, { fail: true })] });
    db.run("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen, scope_class, prescore, text) VALUES ('remotive', 'old1', 'Acme', 'Data Engineer', 'https://jobs.example.test/old', 'x', 'x', 'near', 90, 'Some text')");
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.steps[0]).toMatchObject({ status: "failed" });
    expect(n.steps[0]!.note).toContain("no feed answered: the board did not answer");
    expect(n.steps[2]!.status).toBe("done");
    expect(n.status).toBe("failed");
    expect(runs.started).toHaveLength(1);
  });

  test("of a server without network access to the feeds", async () => {
    const { shift } = setup({ http: undefined });
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[0]).toMatchObject({ status: "failed", note: "this server has no network access to the feeds" });
  });
});

describe("never two at once", () => {
  test("a second night is refused while one runs", async () => {
    const { shift } = setup();
    await shift.runNow();
    await expect(shift.runNow()).rejects.toMatchObject({ status: 409, message: "a night is already running" });
    await shift.idle();
    await shift.runNow();
    await shift.idle();
    expect(shift.recent(5)).toHaveLength(2);
  });

  test("no night starts while a Matches batch runs", async () => {
    let batch = true;
    const { shift } = setup({ batch: () => batch });
    await expect(shift.runNow()).rejects.toMatchObject({ status: 409 });
    expect(shift.recent(5)).toHaveLength(0);
    batch = false;
    await shift.runNow();
    await shift.idle();
  });

  test("and no batch starts while a night runs", async () => {
    const db = openDb(":memory:");
    const runs = new ScoutRuns();
    const hold = new Promise<void>(() => undefined);
    const slow: GolemHub = { get: async () => (await hold, runs) };
    const app = createApp(db, "/nonexistent", { now: () => at(1, 9), golem: slow, http: NO_HTTP, adapters: [board(2)], timer: new FakeTimer() });
    saveProfile(db, { profile: PROFILE }, at(1, 9));
    const res = await app(new Request("http://x/api/night/run", { method: "POST" }));
    expect(res.status).toBe(202);
    const batch = await app(new Request("http://x/api/matches/score", { method: "POST", body: "{}" }));
    expect(batch.status).toBe(409);
    expect(((await batch.json()) as any).error).toContain("night shift is running");
    const again = await app(new Request("http://x/api/night/run", { method: "POST" }));
    expect(again.status).toBe(409);
  });

  test("the timer asks again later when a batch is running", () => {
    let batch = true;
    const { shift, timer } = setup({ batch: () => batch });
    shift.start();
    timer.fire();
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(RETRY_MS);
    expect(shift.recent(5)).toHaveLength(0);
    batch = false;
    shift.stop();
  });
});

describe("the timer", () => {
  test("is set for the next hour the person chose, local time", () => {
    const { shift, timer, db, clock } = setup({ start: at(1, 9) });
    shift.start();
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(+at(2, 2) - +clock.t);
    saveProfile(db, { nightHour: 23 }, clock.now());
    shift.rearm();
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(+at(1, 23) - +clock.t);
    expect(+nextRunAt(at(1, 23), 23)).toBe(+at(2, 23));
    shift.stop();
    expect(timer.pending).toHaveLength(0);
  });

  test("starts a night at the hour, and sets itself for the next day", async () => {
    const { shift, timer, clock, runs } = setup({ start: at(1, 9) });
    shift.start();
    // The last start was never: no catch-up before the first night has a reason to run, so confirm that first.
    await shift.idle();
    clock.t = at(2, 2);
    timer.fire();
    await shift.idle();
    expect(shift.recent(9).some((n) => n.trigger === "timer")).toBe(true);
    expect(shift.recent(9)).toHaveLength(2);
    void runs;
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(24 * 3600_000);
    shift.stop();
  });

  test("does not start a night right after another one", async () => {
    const { shift, timer, clock } = setup({ start: at(1, 9) });
    await shift.runNow();
    await shift.idle();
    shift.start();
    clock.advance(TOO_SOON_MS - 60_000);
    timer.fire();
    await shift.idle();
    expect(shift.recent(5)).toHaveLength(1);
    expect(timer.pending).toHaveLength(1);
    shift.stop();
  });

  test("never keeps the process alive, and stops cleanly", () => {
    const handle = REAL_TIMER.set(() => undefined, 60_000) as { hasRef(): boolean };
    expect(handle.hasRef()).toBe(false);
    REAL_TIMER.clear(handle);
  });

  test("createApp starts no timer by itself", () => {
    const timer = new FakeTimer();
    const app = createApp(openDb(":memory:"), "/nonexistent", { timer });
    expect(timer.pending).toHaveLength(0);
    app.night.start();
    expect(timer.pending).toHaveLength(1);
    app.night.stop();
    expect(timer.pending).toHaveLength(0);
  });
});

describe("the catch-up at start", () => {
  test("runs one night when the last is older than 20 hours", async () => {
    const { shift, clock } = setup({ start: at(1, 9) });
    await shift.runNow();
    await shift.idle();
    clock.advance(CATCH_UP_MS + 60_000);
    shift.start();
    await shift.idle();
    expect(shift.recent(5).map((n) => n.trigger)).toEqual(["catch-up", "manual"]);
    shift.stop();
  });

  test("does nothing when the last night is newer than that", async () => {
    const { shift, clock } = setup({ start: at(1, 9) });
    await shift.runNow();
    await shift.idle();
    clock.advance(CATCH_UP_MS - 60_000);
    shift.start();
    await shift.idle();
    expect(shift.recent(5)).toHaveLength(1);
    shift.stop();
  });

  test("on the very first start waits for a confirmed profile", async () => {
    const a = setup({ confirm: false });
    a.shift.start();
    await a.shift.idle();
    expect(a.shift.recent(5)).toHaveLength(0);
    a.shift.stop();
    const b = setup();
    b.shift.start();
    await b.shift.idle();
    expect(b.shift.recent(5).map((n) => n.trigger)).toEqual(["catch-up"]);
    b.shift.stop();
  });

  test("a night the server stopped in the middle of is marked failed, not left running", () => {
    const { db, shift } = setup();
    db.run("INSERT INTO people (id, name) VALUES (1, '') ON CONFLICT DO NOTHING");
    db.run("INSERT INTO nights (person, trigger, status, started_at) VALUES (1, 'timer', 'running', '2026-11-30T02:00:00.000Z')");
    shift.start();
    expect(shift.recent(5).find((n) => n.trigger === "timer")).toMatchObject({ status: "failed", error: "the server stopped during this night" });
    shift.stop();
  });
});

describe("the API", () => {
  const make = (runs: GolemRuns | null = new ScoutRuns()) => {
    const db = openDb(":memory:");
    const clock = new Clock(at(1, 9));
    const app = createApp(db, "/nonexistent", { now: clock.now, ...(runs ? { golem: hubOf(runs) } : {}), http: NO_HTTP, adapters: [board(4)], timer: new FakeTimer() });
    saveProfile(db, { home: "Prague, Czechia", profile: PROFILE }, clock.now());
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return { status: res.status, body: (await res.json()) as any };
    };
    return { db, app, call, clock };
  };

  test("today is empty before the first night and shows the next one", async () => {
    const { call, clock } = make();
    const { status, body } = await call("GET", "/api/today");
    expect(status).toBe(200);
    expect(body).toMatchObject({ confirmed: true, budget: 20, hour: 2, night: null, brief: null, top: [], log: [], needs: { strong: [], drafts: [], due: [] }, golem: { available: true } });
    expect(body.nextAt).toBe(at(2, 2).toISOString());
    expect(+new Date(body.nextAt)).toBeGreaterThan(+clock.t);
  });

  test("run now starts a night; today then holds its brief, the top matches and what needs you", async () => {
    const { call, app } = make();
    const run = await call("POST", "/api/night/run");
    expect(run.status).toBe(202);
    expect(run.body.night.status).toBe("running");
    await app.night.idle();
    const t = (await call("GET", "/api/today")).body;
    expect(t.night.status).toBe("done");
    expect(t.brief.text).toContain("Two roles stand out");
    expect(t.top).toHaveLength(3);
    expect(t.top[0]).toMatchObject({ score: 90, verdict: "strong" });
    expect(t.needs.strong.length).toBe(3);
    expect(t.log).toHaveLength(1);
    const header = (await call("GET", "/api/stats")).body;
    expect(header.nightHour).toBe(2);
    expect(header.needsYou).toBe(3);
    expect(header.nextNight).toBe(at(2, 2).toISOString());
  });

  test("a second run now is refused, and the events end with the night", async () => {
    const { call, app } = make();
    await call("POST", "/api/night/run");
    expect((await call("POST", "/api/night/run")).status).toBe(409);
    const res = await app(new Request("http://x/api/night/events"));
    const text = await res.text();
    const last = text.trim().split("\n\n").pop()!;
    expect(JSON.parse(last.slice(5)).night.status).toBe("done");
  });

  test("the profile screen sets the budget and the hour", async () => {
    const { call } = make();
    const saved = await call("PUT", "/api/profile", { nightBudget: 7, nightHour: 5 });
    expect(saved.body.night).toEqual({ budget: 7, hour: 5 });
    expect((await call("PUT", "/api/profile", { nightBudget: 61 })).status).toBe(400);
    expect((await call("GET", "/api/today")).body).toMatchObject({ budget: 7, hour: 5 });
  });

  test("without golem today says so, and run now still reads the feeds", async () => {
    const { call, app } = make(null);
    expect((await call("GET", "/api/today")).body.golem.available).toBe(false);
    await call("POST", "/api/night/run");
    await app.night.idle();
    const n = (await call("GET", "/api/today")).body.night;
    expect(n.status).toBe("done");
    expect(n.steps[2].status).toBe("skipped");
    expect(n.added).toBe(4);
  });

  test("cards due and drafts waiting are listed", async () => {
    const { db, call, clock } = make();
    db.run("INSERT INTO postings (id, feed, company, title, url, first_seen, last_seen) VALUES (1, 'remotive', 'Birch', 'Data Analyst', 'https://jobs.example.test/b', 'x', 'x')");
    db.run("INSERT INTO applications (person, posting, stage, next_step, next_date, stage_since, created_at, updated_at) VALUES (1, 1, 'applied', 'Ask for news', '2026-12-01', 'x', 'x', 'x')");
    db.run("INSERT INTO preparations (person, posting, run, status, started_at) VALUES (1, 1, 'prep_1', 'waiting', 'x')");
    const t = (await call("GET", "/api/today")).body;
    expect(t.needs.due).toEqual([{ id: 1, posting: 1, title: "Data Analyst", company: "Birch", stage: "applied", nextStep: "Ask for news", nextDate: "2026-12-01" }]);
    expect(t.needs.drafts).toEqual([{ id: 1, posting: 1, title: "Data Analyst", company: "Birch" }]);
    clock.advance(-2 * 86_400_000);
    expect((await call("GET", "/api/today")).body.needs.due).toEqual([]);
  });
});

/** The score_one runs a batch makes, for the comparison with the night. */
class BatchRuns implements GolemRuns {
  readonly canChat = false;
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  n = 0;
  private by = new Map<string, number>();
  async start(_name: WorkflowName, input: Record<string, unknown>) {
    const id = `b${++this.n}`;
    this.by.set(id, Number((input["posting"] as { id: string }).id));
    return id;
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output() {
    return { score: 90, reasons: ["Uses the tools you list", "  Same\n  field "], gaps: ["No streaming experience"], verdict: "strong" };
  }
  async *events(): AsyncGenerator<RunEvent> {
    yield { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}
