/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { NightShift, nextRunAt, siteNotes, siteProblems, REAL_TIMER, RETRY_MS, TOO_SOON_MS, type Timer } from "./night.ts";
import type { Adapter, FeedPosting, Http } from "./feeds/types.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { Scorer } from "./scoring.ts";
import { saveProfile } from "./profile.ts";
import { absorbFinds, mcpView, siteOfId, purgeFinds, setSiteEnabled, storeFinds, type Found } from "./mcp.ts";
import { McpScout } from "./scout.ts";
import { upsertPosting } from "./feeds/store.ts";
import { resolveHome } from "./feeds/home.ts";
import { saveMatch } from "./scoring.ts";
import recorded from "./fixtures/mcp_scout.json";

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
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { id: string; name: WorkflowName; input: any; user: string }[] = [];
  /** The `mcp_scout` runs (the job sites' search): kept apart, they are not the scoring runs these tests count. */
  searched: { id: string; input: any; user: string }[] = [];
  /** What each `mcp_scout` run returns: by site id; a site that is not here finds nothing. */
  sites = new Map<string, { postings: any[]; found?: number | Record<string, number>; errors?: string[]; searches?: any[] }>();
  /** Sites whose run never ends, and a reason golem gives for not starting an `mcp_scout` run. */
  hang = new Set<string>();
  mcpStartError: Error | null = null;
  /** The `find_offices` runs (the places step): kept apart too. What each company's run returns is in `offices`; a company that is not there has none. */
  officed: { id: string; input: any; user: string }[] = [];
  offices = new Map<string, { offices: any[]; note?: string }>();
  state: "completed" | "failed" | "canceled" = "completed";
  error = "the model did not answer";
  garbage = false;
  startError: Error | null = null;
  headline: unknown = "Two roles stand out.";
  brief = "Two roles stand out: the platform one for its SQL work, the analytics one for the team.";
  scores = new Map<string, number>();
  /** How many of the sent postings (from the end) the workflow could not score: it leaves them out and lists their ids. */
  unscored = 0;
  /** Answer as the judging workflow does: the five judgments with each score. */
  judged = false;
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError && name !== "mcp_scout" && name !== "find_offices") throw this.startError;
    if (name === "find_offices") {
      const oid = `off_${this.officed.length + 1}`;
      this.officed.push({ id: oid, input, user: who.user });
      return oid;
    }
    if (name === "mcp_scout") {
      if (this.mcpStartError) throw this.mcpStartError;
      const mid = `mcp_${this.searched.length + 1}`;
      this.searched.push({ id: mid, input, user: who.user });
      return mid;
    }
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, name, input, user: who.user });
    return id;
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    const officed = this.officed.find((o) => o.id === id);
    if (officed) return { note: "", ...(this.offices.get(officed.input.company) ?? { offices: [] }) };
    const searched = this.searched.find((s) => s.id === id);
    if (searched) {
      const site = searched.input.sites[0] as string;
      const got = this.sites.get(site) ?? { postings: [] };
      return { postings: got.postings, found: typeof got.found === "object" ? got.found : { [`mcp:${site}`]: got.found ?? got.postings.length }, errors: got.errors ?? [], searches: got.searches ?? [] };
    }
    const sent = this.started.find((s) => s.id === id)?.input.postings as { id: string }[];
    if (this.garbage) return { nonsense: true };
    const left = this.unscored > 0 ? sent.slice(-this.unscored) : [];
    const scores = sent.slice(0, sent.length - left.length).map((p, i) => {
      const score = this.scores.get(p.id) ?? 90 - i * 10;
      const judgments = this.judged ? { requirements: [{ text: "SQL", must: true, status: "met", basis: "profile", evidence: "skills: sql", last_year: null, value: 1, old: false }], judgments: Object.fromEntries(["must_haves", "kind_of_work", "level", "place_mode", "wishes"].map((k) => [k, { fit: "yes", note: "A sentence.", evidence: "", value: 1, weight: 20 }])), notes: ["A note."] } : {};
      return { id: p.id, score, reasons: ["Uses the tools you list", "  Same\n  field "], gaps: ["No streaming experience"], verdict: score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip", ...judgments };
    });
    const top = [...scores].sort((a, b) => b.score - a.score).slice(0, 3).map((s) => s.id);
    return { scores, top, headline: this.headline, brief: this.brief, unscored: left.map((p) => p.id) };
  }
  /** The scoring run never ends until it is canceled; `canceled` lists the runs canceled. `report` makes golem say what a run used. */
  hangScout = false;
  /** While set, a `find_offices` run does not end until the promise does. */
  holdOffices: Promise<void> | null = null;
  canceled: string[] = [];
  report = false;
  private release = new Map<string, () => void>();
  async usage(id: string) {
    void id;
    return this.report ? { calls: 4, costUsd: 0.01, model: "anthropic/claude-haiku-5-5" } : { calls: null, costUsd: null, model: null };
  }
  async *events(id: string): AsyncGenerator<RunEvent> {
    if (this.hangScout && id.startsWith("run_")) {
      await new Promise<void>((resolve) => this.release.set(id, resolve));
      yield { kind: "state", state: "canceled", error: null };
      return;
    }
    if (this.holdOffices && id.startsWith("off_")) await this.holdOffices;
    const site = this.searched.find((s) => s.id === id)?.input.sites[0] as string | undefined;
    if (site && this.hang.has(site)) await new Promise(() => undefined);
    yield { kind: "step", key: "score", title: "Score", status: "done" };
    if (this.state === "completed" || id.startsWith("mcp_") || id.startsWith("off_")) yield { kind: "state", state: "completed", error: null };
    else yield { kind: "state", state: this.state, error: this.state === "failed" ? this.error : null };
    void id;
  }
  async cancel(id: string) {
    this.canceled.push(id);
    this.release.get(id)?.();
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

function setup(o: { mcpTimeout?: number; confirm?: boolean; budget?: number; runs?: GolemRuns | null; hub?: GolemHub; adapters?: Adapter[]; http?: Http | undefined; batch?: () => boolean; start?: Date } = {}) {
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
    ...(o.mcpTimeout ? { mcp: new McpScout(db, o.hub ?? (runs ? hubOf(runs) : NO_GOLEM), clock.now, o.mcpTimeout) } : {}),
  });
  return { db, clock, timer, runs: runs as ScoutRuns, shift };
}

const count = (db: Database, sql: string): number => (db.query(sql).get() as { n: number }).n;

describe("a night", () => {
  test("keeps golem's headline when it is short and has no score numbers", async () => {
    const { db, shift } = setup();
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.headline).toBe("Two roles stand out.");
    expect(db.query("SELECT headline FROM nights").get()).toEqual({ headline: "Two roles stand out." });
    expect(shift.recent(1)[0]!.headline).toBe("Two roles stand out.");
  });

  test("drops a headline that is missing, too long, several lines or has a score", async () => {
    for (const bad of [undefined, "", "x".repeat(61), "One\ntwo", "Role one scores 85 of 100.", 7]) {
      const { shift, runs } = setup();
      runs.headline = bad;
      await shift.runNow();
      await shift.idle();
      expect(shift.current()!.headline, String(bad)).toBe("");
      expect(shift.current()!.brief).toContain("Two roles stand out");
    }
  });

  test("a step's short note is its first sentence, at most 160 characters, for new and old nights", async () => {
    const { db, shift } = setup();
    await shift.runNow();
    await shift.idle();
    for (const s of shift.current()!.steps) expect(s.short.length).toBeLessThanOrEqual(160);
    // an older night: steps stored without `short`
    db.query("UPDATE nights SET steps = ?").run(JSON.stringify([{ key: "ingest", title: "Read the feeds", status: "failed", note: `${"word ".repeat(80)}end. Second sentence.` }]));
    const old = shift.recent(1)[0]!.steps[0]!;
    expect(old.short.length).toBeLessThanOrEqual(160);
    expect(old.short.endsWith("…")).toBe(true);
    expect(old.note).toContain("Second sentence.");
  });

  test("has five recorded steps: feeds read, job sites searched, candidates picked, golem scores and writes the brief, places", async () => {
    const { db, shift, runs } = setup();
    const started = await shift.runNow();
    expect(started.status).toBe("running");
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps.map((s) => [s.key, s.status])).toEqual([["ingest", "done"], ["mcp", "done"], ["pick", "done"], ["scout", "done"], ["places", "done"]]);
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
    expect(shift.current()!.steps.map((s) => s.status)).toEqual(["done", "done", "done", "skipped", "done"]);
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
    expect(Object.keys(input.profile).sort()).toEqual(["avoid", "below_level", "languages", "roles", "skills", "wishes"]);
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
    expect(shift.current()!.steps[2]!.note).toContain("3 picked of at most 3");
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
    expect(n.steps.map((s) => s.status)).toEqual(["done", "done", "skipped", "skipped", "done"]);
    expect(n.steps[3]!.note).toContain("the night's budget is 0");
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("nothing is scored without a confirmed profile", async () => {
    const { db, shift, runs } = setup({ confirm: false });
    await shift.runNow();
    await shift.idle();
    expect(runs.started).toHaveLength(0);
    expect(shift.current()!.steps[3]!.note).toContain("no confirmed profile");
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
    expect(saveProfile(db, { nightBudget: 60, nightHour: 23 }, now).night).toEqual({ budget: 60, hour: 23, mcpSearches: 6 });
    expect(saveProfile(db, { nightBudget: 0 }, now).night).toEqual({ budget: 0, hour: 23, mcpSearches: 6 });
  });
});

describe("without golem", () => {
  test("the night still reads the feeds and says that scoring was skipped, and why", async () => {
    const { db, shift } = setup({ runs: null });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped", "skipped", "done"]);
    expect(n.steps[3]!.note).toBe("scoring skipped: golem is not reachable (golem is not running here)");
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

describe("a night that judges", () => {
  test("the judgments are stored with each match, marked new; an answer without them is stored as old", async () => {
    const { db, shift, runs } = setup();
    runs.judged = true;
    await shift.runNow();
    await shift.idle();
    expect(count(db, "SELECT COUNT(*) AS n FROM matches WHERE scoring = 'new' AND judged LIKE '%kind_of_work%'")).toBe(5);
    runs.judged = false;
    db.run("DELETE FROM matches");
    await shift.runNow();
    await shift.idle();
    expect(count(db, "SELECT COUNT(*) AS n FROM matches WHERE scoring = 'old' AND judged = ''")).toBe(5);
  });
});

describe("postings golem could not score", () => {
  test("the scored matches are stored, the night line says so in plain words, and the rest are picked again", async () => {
    const { db, shift, runs } = setup();
    runs.unscored = 2;
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.picked).toBe(5);
    expect(n.scored).toBe(3);
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(3);
    expect(n.unscoredLine).toBe("2 postings could not be scored");
    expect(n.steps[3]).toMatchObject({ status: "done", unscored: 2 });
    expect(n.steps[3]!.short).toBe("3 of 5 scored, brief written, 2 postings could not be scored");
    expect(n.brief).toContain("Two roles stand out");

    runs.unscored = 0;
    await shift.runNow();
    await shift.idle();
    expect(runs.started[1]!.input.postings).toHaveLength(2);
    expect(shift.current()!.scored).toBe(2);
    expect(shift.current()!.unscoredLine).toBe("");
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(5);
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
    expect(n.steps.map((s) => s.status)).toEqual(["done", "done", "done", "failed", "done"]);
    expect(n.steps[3]!.note).toBe("the model did not answer");
    expect(n.brief).toBe("");
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
    expect(db.query("SELECT status, error FROM runs WHERE kind = 'nightly_scout'").get()).toEqual({ status: "failed", error: "the model did not answer" });

    runs.state = "completed";
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.status).toBe("done");
    expect(shift.current()!.scored).toBe(5);
  });

  test("of a run whose model answers did not fit the schema says it in plain words, never the raw text", async () => {
    const { shift, runs, db } = setup();
    runs.state = "failed";
    runs.error = "run.llm: the answer does not fit the schema (1 validation error for Score\nverdict\n  Field required [type=missing])";
    await shift.runNow();
    await shift.idle();
    const step = shift.current()!.steps[3]!;
    expect(step).toMatchObject({ status: "failed", note: "the model's answers could not be used" });
    expect(step.short).not.toContain("validation");
    expect(db.query("SELECT error FROM runs WHERE kind = 'nightly_scout'").get()).toEqual({ error: "the model's answers could not be used" });
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("of a run where no posting could be scored for another reason shows that reason", async () => {
    const { shift, runs } = setup();
    runs.state = "failed";
    runs.error = "No posting could be scored: the model is unreachable";
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[3]).toMatchObject({ status: "failed", note: "No posting could be scored: the model is unreachable" });
  });

  test("of a run that returns nothing usable", async () => {
    const { shift, runs, db } = setup();
    runs.garbage = true;
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[3]).toMatchObject({ status: "failed", note: "golem returned no usable score" });
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
  });

  test("of golem refusing to start the run", async () => {
    const { shift, runs } = setup();
    runs.startError = new Error("the daemon said no");
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[3]).toMatchObject({ status: "failed", note: "golem did not start the run: the daemon said no" });
  });

  test("of the feeds is recorded, and the night goes on with what it holds", async () => {
    const { shift, runs, db } = setup({ adapters: [board(2, { fail: true })] });
    db.run("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen, scope_class, prescore, text) VALUES ('remotive', 'old1', 'Acme', 'Data Engineer', 'https://jobs.example.test/old', 'x', 'x', 'near', 90, 'Some text')");
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.steps[0]).toMatchObject({ status: "failed" });
    expect(n.steps[0]!.note).toContain("no feed answered: the board did not answer");
    expect(n.steps[3]!.status).toBe("done");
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
    expect(shift.recent(9).map((n) => [n.trigger, n.startedBy])).toEqual([["timer", "night"]]);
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

describe("a server start", () => {
  test("never starts a run, however old the last one is, and says the missed night", async () => {
    const { shift, clock, timer } = setup({ start: at(1, 9) });
    await shift.runNow();
    await shift.idle();
    expect(shift.missed()).toBeNull();
    clock.t = at(3, 9);
    shift.start();
    await shift.idle();
    expect(shift.recent(5)).toHaveLength(1);
    // The hour of day 3 (02:00) passed with no run after the one of day 1: the page says so.
    expect(shift.missed()).toEqual({ at: at(3, 2).toISOString() });
    // The timer is set for the next hour all the same; nothing is caught up.
    expect(timer.pending).toHaveLength(1);
    shift.stop();
  });

  test("does not say a night is missed for a run since, for a night that is not due yet, or without a confirmed profile", async () => {
    const a = setup({ start: at(1, 9) });
    expect(a.shift.missed()).toBeNull();
    a.clock.t = at(1, 11);
    expect(a.shift.missed()).toBeNull();
    const b = setup({ confirm: false, start: at(3, 9) });
    expect(b.shift.missed()).toBeNull();
  });

  test("on the very first start, with a confirmed profile or without, starts nothing", async () => {
    for (const confirm of [false, true]) {
      const a = setup({ confirm });
      a.shift.start();
      await a.shift.idle();
      expect(a.shift.recent(5)).toHaveLength(0);
      a.shift.stop();
    }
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

describe("a stored brief", () => {
  test("loses the old appended paragraph of job sites not searched when it is read", () => {
    const { db, shift } = setup();
    db.run("INSERT INTO people (id, name) VALUES (1, '') ON CONFLICT DO NOTHING");
    const stored = `Harbor Labs fits best.\n\nJob sites not searched tonight: Hitprace.cz (unknown tool "x"; the tools are read_file, list_dir).`;
    db.query("INSERT INTO nights (person, trigger, status, started_at, finished_at, brief) VALUES (1, 'timer', 'done', '2026-11-29T02:00:00.000Z', '2026-11-29T02:05:00.000Z', ?)").run(stored);
    expect(shift.recent(5)[0]!.brief).toBe("Harbor Labs fits best.");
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
    expect(body).toMatchObject({ confirmed: true, budget: 20, hour: 2, night: null, brief: null, top: [], log: [], needs: { drafts: [], due: [] }, golem: { available: true } });
    expect(body.nextAt).toBe(at(2, 2).toISOString());
    expect(+new Date(body.nextAt)).toBeGreaterThan(+clock.t);
  });

  test("a night without a headline gets one made from its strong matches, never the paragraph", async () => {
    const { call, app, db } = make();
    await call("POST", "/api/night/run");
    await app.night.idle();
    // scores are 90, 80, 70 for the three best: all strong
    db.query("UPDATE nights SET headline = ''").run();
    expect((await call("GET", "/api/today")).body.brief.headline).toBe("Three roles stand out.");
    db.query("UPDATE matches SET verdict = 'maybe' WHERE score < 90").run();
    expect((await call("GET", "/api/today")).body.brief.headline).toBe("One role stands out.");
    db.query("UPDATE matches SET verdict = 'maybe'").run();
    expect((await call("GET", "/api/today")).body.brief.headline).toBe("Nothing stood out last night.");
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
    expect(t.brief.headline).toBe("Two roles stand out.");
    expect(t.top).toHaveLength(3);
    expect(t.top[0]).toMatchObject({ score: 90, verdict: "strong" });
    expect(t.needs.strong).toBeUndefined();
    expect(t.log).toHaveLength(1);
    const header = (await call("GET", "/api/stats")).body;
    expect(header.nightHour).toBe(2);
    expect(header.needsYou).toBe(0);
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
    expect(saved.body.night).toEqual({ budget: 7, hour: 5, mcpSearches: 6 });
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
    expect(n.steps[3].status).toBe("skipped");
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

/** What the two sites returned in the recorded try (invented companies, no personal data). */
const SJ = recorded.startupjobs;
const HP = recorded.hitprace;
const rows = (db: Database, where = "owner IS NOT NULL") => db.query(`SELECT id, feed, feed_id AS feedId, owner, title, company, text, url, last_seen AS lastSeen, closed_at AS closedAt FROM postings WHERE ${where} ORDER BY id`).all() as any[];
const find = (over: Partial<Found> = {}): Found => ({ id: "startupjobs:900", title: "Data Engineer", company: "Late Co", link: "https://www.startupjobs.cz/nabidka/900/x", place: "Praha", text: "SQL all day.", source: "mcp:startupjobs", posted: "2026-11-25", ...over });
const home = (db: Database) => resolveHome(db);

describe("the job sites in a night", () => {
  test("finds are kept for the person with their source, contacts taken out, and go through the normal scoring", async () => {
    const { db, shift, runs } = setup();
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", HP);
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps[1]).toMatchObject({ key: "mcp", status: "done" });
    expect(n.steps[1]!.note).toBe("StartupJobs.cz: 2 searches, 1 new find, 1 already known; Hitprace.cz: 2 searches, 1 new find, 1 already known; Jobicy: skipped, switched off on Sources; Himalayas: skipped, switched off on Sources");
    // One run of mcp_scout a site, with the person's roles and home, no model.
    expect(runs.searched.map((s) => s.input)).toEqual([
      { roles: ["data engineer"], place: "Prague", remote: true, searches: 2, reads: 5, country: "CZ", sites: ["startupjobs"] },
      { roles: ["data engineer"], place: "Prague", remote: true, searches: 2, reads: 5, country: "CZ", sites: ["hitprace"] },
    ]);
    expect(runs.searched[0]!.user).toBe("person-1");
    // Kept: the ad in the person's area whose title is their kind. Left out: Berlin, and an office manager.
    const finds = rows(db);
    expect(finds.map((r) => [r.feed, r.feedId, r.owner])).toEqual([["mcp:startupjobs", "startupjobs:101", 1], ["mcp:hitprace", "hitprace:a8b2d41f", 1]]);
    expect(finds[0].text).toContain("Build the pipelines");
    expect(finds[0].text).not.toContain("novalabs");
    expect(finds[0].text).not.toContain("601");
    expect(finds[1].text).not.toContain("602");
    // The scoring after it saw the finds, with no contact in what golem is sent.
    const sent = runs.started[0]!.input.postings as { id: string; text: string }[];
    expect(sent.map((p) => p.id)).toContain(String(finds[0].id));
    expect(JSON.stringify(sent)).not.toContain("novalabs.example");
    expect(n.mcp.slice(0, 2).map((s) => [s.site, s.status, s.added, s.duplicates, s.dropped])).toEqual([["startupjobs", "done", 1, 1, 2], ["hitprace", "done", 1, 1, 0]]);
    expect(n.cost).toBeNull();
    expect(runs.started.every((r) => r.name === "nightly_scout")).toBe(true);
  });

  test("the step does not take from the night's budget: the finds are picked like any posting, best first", async () => {
    const { shift, runs, db } = setup({ budget: 3 });
    runs.sites.set("startupjobs", SJ);
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.picked).toBe(3);
    expect(runs.started).toHaveLength(1);
    expect(runs.started[0]!.input.postings).toHaveLength(3);
    expect(rows(db)).toHaveLength(1);
  });

  test("an ad a feed lists is not stored twice: the feed keeps its row and the second source is recorded", async () => {
    const { db, shift, runs } = setup();
    runs.sites.set("startupjobs", SJ);
    await shift.runNow();
    await shift.idle();
    // "Acme 1 / Data Engineer 1" came from the board and from the site; the site's spelling of the place differs.
    expect(rows(db, "title = 'Data Engineer 1'")).toHaveLength(1);
    expect(rows(db, "title = 'Data Engineer 1'")[0].feed).toBe("remotive");
    const feedRow = rows(db, "title = 'Data Engineer 1'")[0].id;
    expect(db.query("SELECT person, source FROM posting_sources WHERE posting = ?").all(feedRow)).toEqual([{ person: 1, source: "mcp:startupjobs" }]);
    // The feed row is shared, so the second source is the person's own note, kept apart.
    expect(rows(db, "owner IS NULL")).toHaveLength(5);
  });

  test("the same link counts as the same ad, with or without tracking", () => {
    const { db } = setup();
    db.run("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen, scope_class, prescore, dedup_key) VALUES ('remotive', 'r1', 'Other Name', 'Another Title', 'https://jobs.example.test/77', 'x', 'x', 'near', 88, 'a|b|c')");
    const res = storeFinds(db, 1, home(db), [find({ company: "", link: "https://jobs.example.test/77?utm_source=x", id: "startupjobs:901" })], new Date());
    expect(res).toMatchObject({ added: 0, duplicates: 1 });
    expect(rows(db)).toHaveLength(0);
  });

  test("a second site's find of an ad the first site gave is one row with two sources", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [find()], now);
    const res = storeFinds(db, 1, home(db), [find({ id: "hitprace:5", source: "mcp:hitprace", link: "https://www.hitprace.cz/x/5", place: "Prague" })], now);
    expect(res.duplicates).toBe(1);
    expect(rows(db)).toHaveLength(1);
    expect(db.query("SELECT source FROM posting_sources").all()).toEqual([{ source: "mcp:hitprace" }]);
  });

  test("an ad seen again is refreshed, not stored again, and a feed's closing logic never touches it", async () => {
    const { db, shift, runs, clock } = setup();
    runs.sites.set("startupjobs", SJ);
    await shift.runNow();
    await shift.idle();
    const first = rows(db)[0];
    clock.advance(3600_000 * 24);
    await shift.runNow();
    await shift.idle();
    expect(rows(db).map((r) => r.id)).toEqual([first.id]);
    expect(rows(db)[0].lastSeen > first.lastSeen).toBe(true);
    // The site stops returning it: two more nights, and it is still open, because a search is not a full list.
    runs.sites.clear();
    for (let night = 0; night < 3; night++) {
      clock.advance(3600_000 * 24);
      await shift.runNow();
      await shift.idle();
    }
    expect(rows(db)[0].closedAt).toBeNull();
    expect(db.query("SELECT missed FROM postings WHERE id = ?").get(first.id)).toEqual({ missed: 0 });
  });
});

describe("what happens to a find after scoring", () => {
  const scored = (db: Database, posting: number, score: number, state = "new") => {
    saveMatch(db, posting, { score, verdict: score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip", reasons: [], gaps: [] }, 1, true, "r", new Date());
    if (state !== "new") db.query("UPDATE matches SET state = ? WHERE posting = ?").run(state, posting);
  };

  test("a find that is not a match is deleted with its score; a match and an unscored find stay", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [find({ id: "startupjobs:1", link: "https://s.test/1", company: "A" }), find({ id: "startupjobs:2", link: "https://s.test/2", company: "B" }), find({ id: "startupjobs:3", link: "https://s.test/3", company: "C" }), find({ id: "startupjobs:4", link: "https://s.test/4", company: "D" })], now);
    const id = (n: number) => rows(db).find((r) => r.feedId === `startupjobs:${n}`)?.id as number;
    scored(db, id(1), 20);
    scored(db, id(2), 55);
    scored(db, id(3), 85, "dismissed");
    expect(purgeFinds(db, now)).toEqual({ notMatch: 1, old: 0 });
    expect(rows(db).map((r) => r.feedId)).toEqual(["startupjobs:2", "startupjobs:3", "startupjobs:4"]);
    expect(db.query("SELECT COUNT(*) AS n FROM matches WHERE posting = ?").get(id(1) ?? 0)).toEqual({ n: 0 });
    // What stays keeps what scoring needs and nothing that says who to write to.
    expect(rows(db)[0]).toMatchObject({ title: "Data Engineer", company: "B", url: "https://s.test/2", text: "SQL all day." });
  });

  test("a find the person moved to the board stays whatever its score", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [find()], now);
    const id = rows(db)[0].id as number;
    scored(db, id, 10, "moved");
    purgeFinds(db, now);
    expect(rows(db)).toHaveLength(1);
  });

  test("a night deletes the finds that score skip and keeps the rest", async () => {
    const { db, shift, runs } = setup();
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", HP);
    runs.scores.set("6", 20);
    runs.scores.set("7", 55);
    await shift.runNow();
    await shift.idle();
    expect(rows(db).map((r) => r.feedId)).toEqual(["hitprace:a8b2d41f"]);
    expect(db.query("SELECT COUNT(*) AS n FROM matches WHERE posting = 6").get()).toEqual({ n: 0 });
  });

  test("a find the site has not returned for 30 days is deleted; younger ones stay", () => {
    const { db } = setup();
    const t = new Date(2026, 10, 1);
    storeFinds(db, 1, home(db), [find()], t);
    expect(purgeFinds(db, new Date(+t + 29 * 86_400_000))).toEqual({ notMatch: 0, old: 0 });
    expect(purgeFinds(db, new Date(+t + 31 * 86_400_000))).toEqual({ notMatch: 0, old: 1 });
    expect(rows(db)).toHaveLength(0);
  });

  test("a feed that lists a find's ad later takes it over: the find goes, a score moves to the feed's row", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [find()], now);
    const id = rows(db)[0].id as number;
    scored(db, id, 75);
    upsertPosting(db, { feed: "remotive", feedId: "late", company: "Late Co", title: "Data Engineer", url: "https://jobs.example.test/late", postedAt: null, place: { text: "Prague, Czechia", remote: false } }, "", 1, now.toISOString(), home(db));
    expect(absorbFinds(db, now, home(db))).toBe(1);
    expect(rows(db)).toHaveLength(0);
    const feedRow = rows(db, "feed = 'remotive'")[0].id;
    expect(db.query("SELECT posting, score FROM matches").all()).toEqual([{ posting: feedRow, score: 75 }]);
    expect(db.query("SELECT posting, source FROM posting_sources").all()).toEqual([{ posting: feedRow, source: "mcp:startupjobs" }]);
  });
});

describe("a site that fails, is slow or is off", () => {
  test("a failing site is named in the night and the brief; the other site and the scoring go on", async () => {
    const { db, shift, runs } = setup();
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", { postings: [], found: 0, errors: ["hp search 1: 503 from the site"] });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.status).toBe("done");
    expect(n.steps[1]!.status).toBe("done");
    expect(n.mcp.slice(0, 2).map((s) => [s.site, s.status])).toEqual([["startupjobs", "done"], ["hitprace", "failed"]]);
    expect(n.mcp[1]!.reason).toBe("hp search 1: 503 from the site");
    expect(n.steps[1]!.note).toContain("Hitprace.cz: failed, hp search 1: 503 from the site");
    // the step line names the site; the brief never carries the "not searched" paragraph
    expect(n.brief).not.toContain("not searched tonight");
    expect(n.scored).toBeGreaterThan(0);
    expect(rows(db)).toHaveLength(1);
    // A failed search still counts against the day's cap: the calls were made.
    expect(mcpView(db, at(1, 9)).sites[1]!.searchedToday).toBe(2);
  });

  test("a failing site has a short reason in plain words and golem's raw text kept whole", async () => {
    const { shift, runs } = setup();
    const raw = `unknown tool "search_offers"; available tools: ${Array.from({ length: 20 }, (_, i) => `tool_${i}`).join(", ")}`;
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", { postings: [], found: 0, errors: [raw] });
    await shift.runNow();
    await shift.idle();
    const step = shift.current()!.steps[1]!;
    expect(step.short).toContain("Hitprace.cz: golem is not connected to this site's server");
    expect(step.short).not.toContain("tool_7");
    expect(step.note).toContain("tool_19");
    expect(shift.current()!.brief).not.toContain("Hitprace");
    expect(shift.current()!.brief).not.toContain("tool_7");
  });

  test("a site that does not answer in time is given up on and the night goes on", async () => {
    const { db, shift, runs } = setup({ mcpTimeout: 20 });
    runs.sites.set("startupjobs", SJ);
    runs.hang.add("hitprace");
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.mcp.slice(0, 2).map((s) => s.status)).toEqual(["done", "failed"]);
    expect(n.mcp[1]!.reason).toBe("Hitprace.cz did not answer within 1 seconds");
    expect(n.brief).not.toContain("Hitprace");
    expect(n.scored).toBeGreaterThan(0);
    expect(rows(db)).toHaveLength(1);
  });

  test("when golem takes no run for the sites, the step fails, says why, and the feeds are still scored", async () => {
    const { shift, runs } = setup();
    runs.mcpStartError = new Error("the daemon said no");
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.steps[1]).toMatchObject({ status: "failed" });
    expect(n.mcp.slice(0, 2).map((s) => s.reason)).toEqual(["golem did not start the run: the daemon said no", "golem did not start the run: the daemon said no"]);
    expect(n.mcp.slice(0, 2).map((s) => s.searches)).toEqual([0, 0]);
    expect(n.scored).toBe(5);
  });

  test("without golem the step is skipped with the reason, and nothing is searched", async () => {
    const { shift, db } = setup({ runs: null });
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.steps[1]).toMatchObject({ status: "skipped" });
    expect(n.steps[1]!.note).toContain("golem is not reachable (golem is not running here)");
    expect(rows(db)).toHaveLength(0);
  });

  test("without a confirmed profile or roles nothing is searched, and the step says so", async () => {
    const a = setup({ confirm: false });
    await a.shift.runNow();
    await a.shift.idle();
    expect(a.shift.current()!.steps[1]!.note).toContain("no confirmed profile");
    expect(a.runs.searched).toHaveLength(0);
    const b = setup();
    saveProfile(b.db, { profile: { ...PROFILE, roles: [] } }, b.clock.now());
    await b.shift.runNow();
    await b.shift.idle();
    expect(b.shift.current()!.steps[1]!.note).toContain("names no role");
  });

  test("a site that is switched off is not searched; the other site is, and nothing else is blocked", async () => {
    const { db, shift, runs } = setup();
    setSiteEnabled(db, "hitprace", false);
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", HP);
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(runs.searched.map((s) => s.input.sites)).toEqual([["startupjobs"]]);
    expect(n.mcp.slice(0, 2).map((s) => [s.site, s.status, s.reason])).toEqual([["startupjobs", "done", ""], ["hitprace", "skipped", "switched off on Sources"]]);
    expect(n.steps.map((s) => s.status)).toEqual(["done", "done", "done", "done", "done"]);
    // Switched off is the person's choice, so the brief does not list it as trouble.
    expect(n.brief).not.toContain("not searched");
    expect(rows(db).map((r) => r.feed)).toEqual(["mcp:startupjobs"]);
    setSiteEnabled(db, "hitprace", true);
    expect(mcpView(db, new Date()).sites.map((s) => s.enabled)).toEqual([true, true, false, false]);
    expect(() => setSiteEnabled(db, "nowhere", true)).toThrow("no such site");
    expect(() => setSiteEnabled(db, "hitprace", "yes")).toThrow("true or false");
  });
});

describe("the searches cap", () => {
  const after = async (shift: NightShift) => {
    shift.mcp.start("manual");
    return shift.mcp.done();
  };

  test("a night and the button share the day's cap per site, and the button says when it is reached", async () => {
    const { db, shift, runs, clock } = setup();
    saveProfile(db, { mcpSearches: 3 }, clock.now());
    runs.sites.set("startupjobs", SJ);
    await shift.runNow();
    await shift.idle();
    // The night asked for 2 searches a site (one role, place and remote).
    expect(runs.searched.map((s) => s.input.searches)).toEqual([2, 2]);
    const more = await after(shift);
    expect(runs.searched.slice(2).map((s) => s.input.searches)).toEqual([1, 1]);
    expect(more.sites.slice(0, 2).map((s) => s.status)).toEqual(["done", "done"]);
    const third = await after(shift);
    expect(third.sites.slice(0, 2).map((s) => [s.status, s.capped])).toEqual([["skipped", true], ["skipped", true]]);
    expect(third.sites[0]!.reason).toBe(`today's cap of 3 searches on this site is reached; nights and "Search more sources" share it, and it starts again tomorrow; you can raise today's limit in Profile → Night shift`);
    expect(runs.searched).toHaveLength(4);
    expect(mcpView(db, clock.now()).sites.slice(0, 2).map((s) => [s.searchedToday, s.remainingToday])).toEqual([[3, 0], [3, 0]]);
    // The next day it starts again.
    clock.advance(24 * 3600_000);
    const next = await after(shift);
    expect(next.sites.slice(0, 2).map((s) => s.status)).toEqual(["done", "done"]);
  });

  test("the default is 6 a site, the setting takes 0 to 6, and 0 turns the search off without an error", async () => {
    const { db, shift, clock } = setup();
    expect(mcpView(db, clock.now()).cap).toBe(6);
    expect(() => saveProfile(db, { mcpSearches: 7 }, clock.now())).toThrow("from 0 to 6");
    expect(() => saveProfile(db, { mcpSearches: 1.5 }, clock.now())).toThrow();
    saveProfile(db, { mcpSearches: 0 }, clock.now());
    const view = await after(shift);
    expect(view.sites.filter((s) => siteOfId(s.site)!.defaultOn).every((s) => s.status === "skipped" && s.capped)).toBe(true);
    expect(shift.recent(1)).toHaveLength(0);
  });

  test("a night whose sites are all at the cap is skipped with neutral notes and no problem", async () => {
    const { db, shift, clock } = setup();
    saveProfile(db, { mcpSearches: 0 }, clock.now());
    await shift.runNow();
    await shift.idle();
    const sites = shift.current()!.stages.find((x) => x.key === "sites")!;
    expect(sites.status).toBe("skipped");
    expect(sites.problems).toEqual([]);
    expect(sites.notes).toEqual(["StartupJobs.cz: today's 0 searches are used; the next ones run tomorrow. The limit is in the settings below.", "Hitprace.cz: today's 0 searches are used; the next ones run tomorrow. The limit is in the settings below."]);
    expect(sites.note).toBe(sites.notes.join(" "));
  });

  test("a site golem has no tools for is said as not connected; the other site makes the stage done", async () => {
    const { shift, runs } = setup();
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", { postings: [], found: 0, errors: ["hp search 1: unknown tool 'mcp__hitprace__search_offers'; the tools are read_file, list_dir"] });
    await shift.runNow();
    await shift.idle();
    const sites = shift.current()!.stages.find((x) => x.key === "sites")!;
    expect(sites.status).toBe("done");
    expect(sites.problems).toHaveLength(1);
    expect(sites.problems[0]).toMatchObject({ text: "Hitprace.cz: golem is not connected to this site's server right now.", action: "golem reconnects by itself; search again in a minute. If it stays, open golem → Settings → MCP servers and check 'hitprace'" });
    expect(sites.problems[0]!.details).toContain("unknown tool");
    const row = (sites.detail["sites"] as { site: string; connection: string; used: number; cap: number }[]).find((r) => r.site === "hitprace")!;
    expect(row).toMatchObject({ connection: "not connected", cap: 6 });
  });

  test("a second search while one runs is the only refusal", async () => {
    const { shift, runs } = setup();
    runs.hang.add("startupjobs");
    shift.mcp.start("manual");
    expect(() => shift.mcp.start("manual")).toThrow("already running");
    // A night that meets the running search skips the step and says why; it is not stopped.
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.steps[1]).toMatchObject({ status: "skipped", note: "a search of the job sites is already running" });
    expect(shift.current()!.status).toBe("done");
  });
});

describe("a find belongs to one person", () => {
  test("another person's finds are in none of this person's lists, counts or pages", async () => {
    const { db, runs } = setup();
    db.run("INSERT INTO people (id, name) VALUES (2, '')");
    const other = { ...home(db) };
    storeFinds(db, 2, other, [find({ id: "startupjobs:555", company: "Other Co", link: "https://s.test/555" })], new Date());
    const theirs = rows(db)[0].id as number;
    saveMatch(db, theirs, { score: 95, verdict: "strong", reasons: [], gaps: [] }, 1, true, "r", new Date());
    db.query("UPDATE matches SET person = 2 WHERE posting = ?").run(theirs);
    runs.sites.set("startupjobs", SJ);
    const app = createApp(db, "/nonexistent", { now: () => at(1, 9), golem: hubOf(runs), http: NO_HTTP, adapters: [board(2)], timer: new FakeTimer() });
    const call = async (path: string) => {
      const res = await app(new Request(`http://x${path}`));
      return { status: res.status, body: (await res.json()) as any };
    };
    await app.night.runNow();
    await app.night.idle();
    const matches = (await call("/api/matches?scope=anywhere")).body;
    expect(JSON.stringify(matches)).not.toContain("Other Co");
    expect(matches.counts.strong).toBe(matches.matches.filter((m: any) => m.verdict === "strong").length);
    expect((await call("/api/postings?scope=anywhere")).body.postings.every((p: any) => p.feed === "remotive")).toBe(true);
    expect((await call("/api/sources")).body.funnel.read).toBe(2);
    expect((await call("/api/stats")).body.read).toBe(2);
    expect((await call(`/api/matches/${theirs}`)).status).toBe(404);
    // Nor did the other person's find count as the first person's site count or become one of their candidates.
    expect(mcpView(db, new Date()).sites[0]!.finds).toBe(1);
    expect(JSON.stringify(matches.candidates)).not.toContain("Other Co");
    // The same ad from the same site for a second person is left alone, not an error.
    expect(storeFinds(db, 1, home(db), [find({ id: "startupjobs:555", company: "Other Co", link: "https://s.test/555" })], new Date())).toMatchObject({ added: 0, dropped: 1 });
  });
});

describe("the job sites over the API", () => {
  const make = (runs = new ScoutRuns()) => {
    const db = openDb(":memory:");
    const clock = new Clock(at(1, 9));
    const app = createApp(db, "/nonexistent", { now: clock.now, golem: hubOf(runs), http: NO_HTTP, adapters: [board(3)], timer: new FakeTimer() });
    saveProfile(db, { home: "Prague, Czechia", profile: PROFILE }, clock.now());
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return { status: res.status, body: (await res.json()) as any };
    };
    return { db, app, call, runs, clock };
  };

  test("Search more sources runs mcp_scout now; the Sources screen lists the sites, their last search, finds and switch", async () => {
    const { app, call, runs, db } = make();
    runs.sites.set("startupjobs", SJ);
    const before = (await call("GET", "/api/sources")).body.mcp;
    expect(before.cap).toBe(6);
    expect(before.sites.map((s: any) => [s.id, s.name, s.enabled, s.lastSearchAt, s.finds])).toEqual([["startupjobs", "StartupJobs.cz", true, null, 0], ["hitprace", "Hitprace.cz", true, null, 0], ["jobicy", "Jobicy", false, null, 0], ["himalayas", "Himalayas", false, null, 0]]);
    const started = await call("POST", "/api/mcp/search");
    expect(started.status).toBe(202);
    expect(started.body.search.state).toBe("running");
    expect((await call("POST", "/api/mcp/search")).status).toBe(409);
    const res = await app(new Request("http://x/api/mcp/events"));
    const last = (await res.text()).trim().split("\n\n").pop()!;
    const end = JSON.parse(last.slice(5));
    expect(end.kind).toBe("search");
    expect(end.search.state).toBe("done");
    expect(end.search.sites.slice(0, 2).map((s: any) => [s.status, s.added])).toEqual([["done", 2], ["done", 0]]);
    const after = (await call("GET", "/api/sources")).body.mcp;
    expect(after.sites[0]).toMatchObject({ finds: 2, matches: 0, searchedToday: 2, remainingToday: 4, lastStatus: "done" });
    expect(after.sites[0].lastSearchAt).toBe(at(1, 9).toISOString());
    expect((await call("GET", "/api/mcp/search")).body.search.state).toBe("done");
    // The new find waits to be scored with the others, and shows its source.
    const list = (await call("GET", "/api/matches?scope=anywhere")).body;
    expect(list.candidates.find((c: any) => c.source === "mcp:startupjobs")).toMatchObject({ sourceName: "StartupJobs.cz", alsoOn: [] });
    expect(db.query("SELECT COUNT(*) AS n FROM runs WHERE kind = 'mcp_scout'").get()).toEqual({ n: 2 });
  });

  test("the switch turns one site off and on, and refuses what is not a site or a switch", async () => {
    const { call } = make();
    const off = await call("POST", "/api/mcp/sites/hitprace", { enabled: false });
    expect(off.body.mcp.sites.map((s: any) => s.enabled)).toEqual([true, false, false, false]);
    expect((await call("GET", "/api/mcp")).body.mcp.sites.map((s: any) => s.enabled)).toEqual([true, false, false, false]);
    expect((await call("POST", "/api/mcp/sites/hitprace", { enabled: true })).body.mcp.sites.map((s: any) => s.enabled)).toEqual([true, true, false, false]);
    expect((await call("POST", "/api/mcp/sites/nowhere", { enabled: true })).status).toBe(404);
    expect((await call("POST", "/api/mcp/sites/hitprace", { enabled: "no" })).status).toBe(400);
  });

  test("a match tells where it came from, and the other source when the ad was found twice", async () => {
    const { app, call, runs, db } = make();
    runs.sites.set("startupjobs", SJ);
    runs.sites.set("hitprace", HP);
    await call("POST", "/api/night/run");
    await app.night.idle();
    const list = (await call("GET", "/api/matches?scope=anywhere")).body.matches as any[];
    const one = list.find((m) => m.source === "mcp:startupjobs");
    expect(one).toMatchObject({ sourceName: "StartupJobs.cz", alsoOn: [{ feed: "mcp:hitprace", name: "Hitprace.cz" }], company: "Nova Labs" });
    expect(list.find((m) => m.source === "remotive")).toMatchObject({ sourceName: "Remotive" });
    expect((await call("GET", `/api/matches/${one.posting}`)).body.match).toMatchObject({ source: "mcp:startupjobs", sourceName: "StartupJobs.cz" });
    expect(db.query("SELECT COUNT(*) AS n FROM nights WHERE mcp <> '[]'").get()).toEqual({ n: 1 });
    expect((await call("GET", "/api/today")).body.night.mcp).toHaveLength(4);
  });
});

describe("duplicates only among what the person can see", () => {
  const feedRow = (db: Database, o: { id: string; place: string; url: string }) =>
    upsertPosting(db, { feed: "remotive", feedId: o.id, company: "Late Co", title: "Data Engineer", url: o.url, postedAt: null, place: { text: o.place, remote: false } }, "", 1, new Date().toISOString(), home(db));

  test("the same title in a city outside the scope is not the find's twin: the find is kept as its own row", () => {
    const { db } = setup();
    feedRow(db, { id: "b", place: "Berlin, Germany", url: "https://jobs.example.test/berlin" });
    expect(storeFinds(db, 1, home(db), [find()], new Date())).toMatchObject({ added: 1, duplicates: 0 });
    expect(rows(db)).toHaveLength(1);
  });

  test("the same title in the person's scope merges, and the same link merges whatever the place", () => {
    const { db } = setup();
    feedRow(db, { id: "p", place: "Prague, Czechia", url: "https://jobs.example.test/prague" });
    expect(storeFinds(db, 1, home(db), [find()], new Date())).toMatchObject({ added: 0, duplicates: 1 });
    feedRow(db, { id: "b", place: "Berlin, Germany", url: "https://jobs.example.test/berlin?ref=1" });
    const res = storeFinds(db, 1, home(db), [find({ id: "startupjobs:902", company: "", link: "https://jobs.example.test/berlin" })], new Date());
    expect(res).toMatchObject({ added: 0, duplicates: 1 });
  });

  test("a feed row in another city does not absorb a find later either", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [find()], now);
    feedRow(db, { id: "b", place: "Berlin, Germany", url: "https://jobs.example.test/berlin" });
    expect(absorbFinds(db, now, home(db))).toBe(0);
    expect(rows(db)).toHaveLength(1);
  });
});

describe("a posting of another owner is a missing one", () => {
  test("matches, studio and the board answer 404 for another person's find, and work for one's own", async () => {
    const { db, runs } = setup();
    db.run("INSERT INTO people (id, name) VALUES (2, '')");
    storeFinds(db, 2, home(db), [find({ id: "startupjobs:777", link: "https://s.test/777" })], new Date());
    storeFinds(db, 1, home(db), [find({ id: "startupjobs:778", company: "Mine Co", link: "https://s.test/778" })], new Date());
    const theirs = rows(db).find((r) => r.owner === 2).id as number;
    const mine = rows(db).find((r) => r.owner === 1).id as number;
    saveMatch(db, theirs, { score: 80, verdict: "strong", reasons: [], gaps: [] }, 1, true, "r", new Date());
    const app = createApp(db, "/nonexistent", { now: () => at(1, 9), golem: hubOf(runs), http: NO_HTTP, adapters: [board(1)], timer: new FakeTimer() });
    const call = async (method: string, path: string, body?: unknown) => (await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))).status;
    expect(await call("GET", `/api/matches/${theirs}`)).toBe(404);
    expect(await call("GET", `/api/studio/${theirs}`)).toBe(404);
    expect(await call("POST", `/api/studio/${theirs}/prepare`, {})).toBe(404);
    expect(await call("POST", "/api/applications", { posting: theirs, stage: "saved" })).toBe(404);
    expect(await call("GET", `/api/studio/${mine}`)).toBe(200);
    expect(await call("POST", "/api/applications", { posting: mine, stage: "saved" })).toBe(201);
  });
});

describe("remote searches", () => {
  test("remote is searched when the scope lets remote work through, and the cap goes twice as far without it", async () => {
    const on = setup();
    await on.shift.runNow();
    await on.shift.idle();
    expect(on.runs.searched.map((s) => [s.input.remote, s.input.searches])).toEqual([[true, 2], [true, 2]]);
    const off = setup();
    saveProfile(off.db, { profile: { ...PROFILE, avoid: ["remote only roles"] } }, off.clock.now());
    await off.shift.runNow();
    await off.shift.idle();
    expect(off.runs.searched.map((s) => [s.input.remote, s.input.searches])).toEqual([[false, 1], [false, 1]]);
    // With one search a night a cap of 2 allows two nights, not one.
    saveProfile(off.db, { mcpSearches: 2 }, off.clock.now());
    expect(mcpView(off.db, off.clock.now()).sites[0]!.remainingToday).toBe(1);
  });
});

describe("a run as six stages", () => {
  const keys = ["feeds", "sites", "pick", "score", "places", "brief"];

  test("stores each stage with its status, times, counts, golem's runs and what golem reports of calls and cost", async () => {
    const { shift, runs } = setup({ budget: 3, adapters: [board(5)] });
    runs.report = true;
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    expect(n.startedBy).toBe("person");
    expect(n.only).toBeNull();
    expect(n.stopped).toBe(false);
    expect(n.stages.map((s) => s.key as string)).toEqual(keys);
    expect(n.stages.map((s) => s.status)).toEqual(["done", "done", "done", "done", "done", "done"]);
    for (const s of n.stages.filter((x) => x.status === "done")) {
      expect(s.startedAt).not.toBeNull();
      expect(s.finishedAt).not.toBeNull();
      expect(s.note).not.toBe("");
    }
    const [feeds, , pick, score, , brief] = n.stages;
    expect(feeds!.counts).toMatchObject({ feeds: 1, read: 1, failed: 0, seen: 5, new: 5, closed: 0 });
    expect(pick!.counts).toMatchObject({ new: 5, inScope: 5, yourKind: 5, picked: 3, waiting: 2, limit: 3 });
    expect(pick!.detail["notPicked"]).toEqual([{ key: "limit", text: "over the limit, they wait for another run", count: 2 }]);
    expect(score!.counts).toMatchObject({ total: 3, scored: 3, strong: 3, maybe: 0, skip: 0, couldNot: 0 });
    expect(score!.golemRuns).toEqual(["run_1"]);
    expect(score!.calls).toBe(4);
    expect(score!.cost).toBe(0.01);
    // Every stage that started golem runs reports its own: the job sites' runs, the scoring run, the offices.
    expect(n.calls).toBe(n.stages.reduce((a, s) => a + (s.calls ?? 0), 0));
    expect(n.calls).toBeGreaterThanOrEqual(4);
    expect(n.cost).toBeGreaterThanOrEqual(0.01);
    expect(brief!.counts).toMatchObject({ brief: 1, top: 3 });
    // The stages are stored: a new reader of the row sees them as they ended.
    expect(shift.recent(1)[0]!.stages).toEqual(n.stages);
  });

  test("the picking stage says what was left out and why, biggest reason first", async () => {
    const { db, shift } = setup({ budget: 2, adapters: [board(4)] });
    await shift.runStage("feeds");
    await shift.idle();
    db.run("UPDATE postings SET scope_class = 'world' WHERE feed_id IN ('t1', 't2', 't3')");
    await shift.runStage("score");
    await shift.idle();
    const pick = shift.current()!.stages.find((s) => s.key === "pick")!;
    expect(pick.counts).toMatchObject({ new: 4, inScope: 1, yourKind: 1, picked: 1, waiting: 0 });
    expect(pick.detail["notPicked"]).toEqual([{ key: "scope", text: "outside your scope", count: 3 }]);
  });

  test("the picking stage says how many postings are in each place and how many it picked from each", async () => {
    const { db, shift } = setup({ budget: 2, adapters: [board(4)] });
    await shift.runStage("feeds");
    await shift.idle();
    db.run("UPDATE postings SET scope_class = 'near' WHERE feed_id = 't1'");
    db.run("UPDATE postings SET scope_class = 'rok' WHERE feed_id = 't2'");
    db.run("UPDATE postings SET scope_class = 'world' WHERE feed_id IN ('t3', 't4')");
    db.run("UPDATE people SET scope = 'anywhere'");
    await shift.runStage("score");
    await shift.idle();
    const pick = shift.current()!.stages.find((s) => s.key === "pick")!;
    expect(pick.counts).toMatchObject({ near: 1, country: 0, remote: 1, elsewhere: 2, pickedNear: 1, pickedCountry: 0, pickedRemote: 0, pickedElsewhere: 1, picked: 2 });
    const lines = (db.query("SELECT text FROM activity_log WHERE stage = 'pick' ORDER BY id").all() as { text: string }[]).map((r) => r.text);
    expect(lines).toContain("1 near home, 0 in Czechia, 1 remote, 2 elsewhere");
    expect(lines).toContain("picked 1 near home, 1 elsewhere");
  });

  test("a stage that fails says it in plain words with what to do, and keeps the raw text apart", async () => {
    const { shift, runs } = setup();
    runs.state = "failed";
    runs.error = "1 validation error for Output: field required [type=missing]";
    await shift.runNow();
    await shift.idle();
    const n = shift.current()!;
    const score = n.stages.find((s) => s.key === "score")!;
    expect(score.status).toBe("failed");
    expect(n.status).toBe("failed");
    expect(score.problems).toHaveLength(1);
    expect(score.problems[0]!.text).toBe("Scoring failed: the model's answers could not be used.");
    expect(score.problems[0]!.action).toBe("run this step again");
    expect(score.problems[0]!.details).toContain("validation error");
    expect(JSON.stringify([score.note, score.problems[0]!.text])).not.toContain("validation");
    // The stages after it still ran.
    expect(n.stages.find((s) => s.key === "places")!.status).toBe("done");
  });

  test("a feed that does not answer is a problem of the feeds stage in plain words", async () => {
    const { shift } = setup({ adapters: [board(2, { fail: true })] });
    await shift.runNow();
    await shift.idle();
    const feeds = shift.current()!.stages[0]!;
    expect(feeds.status).toBe("failed");
    expect(feeds.problems[0]!.text).not.toContain("the board did not answer");
    expect(feeds.problems[0]!.details).toContain("the board did not answer");
  });

  test("the scoring stage shows the postings in work while golem works, and its counts as they change", async () => {
    const { shift, runs } = setup({ budget: 2 });
    runs.hangScout = true;
    await shift.runNow();
    const seen: { inWork: number; status: string }[] = [];
    for await (const n of shift.watch()) {
      const score = n.stages.find((s) => s.key === "score")!;
      if (score.status === "running" && score.golemRuns.length) {
        seen.push({ inWork: (score.detail["inWork"] as unknown[]).length, status: score.status });
        expect(score.counts).toMatchObject({ total: 2, scored: 0 });
        shift.stopRun("now");
        break;
      }
    }
    expect(seen).toEqual([{ inWork: 2, status: "running" }]);
    await shift.idle();
  });

  test("a job-site search is counted live and its golem runs are kept", async () => {
    const { shift, runs } = setup();
    runs.sites.set("startupjobs", { postings: [], found: 0 });
    await shift.runNow();
    await shift.idle();
    const sites = shift.current()!.stages[1]!;
    expect(sites.golemRuns.length).toBe(runs.searched.length);
    expect(sites.golemRuns.length).toBeGreaterThan(0);
    expect(sites.counts).toMatchObject({ searches: expect.any(Number), searchesLeft: expect.any(Number) });
    expect((sites.detail["sites"] as unknown[]).length).toBe(4);
  });
});

describe("stopping a run", () => {
  test("stop after this step ends the step in hand, skips the rest and keeps what was finished", async () => {
    const { db, shift, runs } = setup();
    await shift.runNow();
    expect(shift.stopRun("after")).toMatchObject({ ok: true, note: "the run stops after this step" });
    await shift.idle();
    const n = shift.current()!;
    expect(n.stopped).toBe(true);
    expect(n.status).toBe("done");
    expect(n.stages.map((s) => s.status)).toEqual(["done", "skipped", "skipped", "skipped", "skipped", "skipped"]);
    expect(n.stages[1]!.note).toBe("you stopped the run before this step");
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
    expect(runs.started).toHaveLength(0);
  });

  test("stop now cancels golem's run at once; what the run finished stays", async () => {
    const { db, shift, runs } = setup();
    runs.hangScout = true;
    await shift.runNow();
    for await (const n of shift.watch()) if (n.stages[3]!.golemRuns.length) break;
    const out = shift.stopRun("now");
    expect(out).toMatchObject({ ok: true, note: "stopping the run now" });
    await shift.idle();
    expect(runs.canceled).toEqual(["run_1"]);
    const n = shift.current()!;
    expect(n.stopped).toBe(true);
    expect(n.stages.map((s) => s.status)).toEqual(["done", "done", "done", "stopped", "skipped", "skipped"]);
    expect(count(db, "SELECT COUNT(*) AS n FROM postings")).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM matches")).toBe(0);
    // A new run may start once the stopped one has ended.
    runs.hangScout = false;
    await shift.runNow();
    await shift.idle();
    expect(shift.current()!.status).toBe("done");
  });

  test("with no run going a stop says so and changes nothing; a stop that is not one is refused in words", () => {
    const { shift } = setup();
    expect(shift.stopRun("now")).toMatchObject({ ok: false, note: "no run is going now, so there is nothing to stop" });
    expect(() => shift.stopRun("later")).toThrow('stop is "after" (after this step) or "now"');
  });
});

describe("one stage alone", () => {
  test("feeds alone reads the feeds and nothing else; the other stages are idle", async () => {
    const { shift, runs } = setup();
    await shift.runStage("feeds");
    await shift.idle();
    const n = shift.current()!;
    expect(n.only).toBe("feeds");
    expect(n.startedBy).toBe("person");
    expect(n.stages.map((s) => s.status)).toEqual(["done", "idle", "idle", "idle", "idle", "idle"]);
    expect(runs.started).toHaveLength(0);
    expect(runs.searched).toHaveLength(0);
  });

  test("scoring alone picks and scores within the same limit as a whole run", async () => {
    const { shift, runs } = setup({ budget: 2 });
    await shift.runStage("feeds");
    await shift.idle();
    await shift.runStage("score");
    await shift.idle();
    const n = shift.current()!;
    expect(n.stages.map((s) => s.status)).toEqual(["idle", "idle", "done", "done", "idle", "idle"]);
    expect(runs.started).toHaveLength(1);
    expect(runs.started[0]!.input.postings).toHaveLength(2);
    expect(n.scored).toBe(2);
  });

  test("job sites alone, offices alone and the brief alone each run only themselves, with the caps", async () => {
    const { shift, runs, db } = setup({ budget: 2 });
    await shift.runStage("sites");
    await shift.idle();
    expect(shift.current()!.stages.map((s) => s.status)).toEqual(["idle", "done", "idle", "idle", "idle", "idle"]);
    await shift.runNow();
    await shift.idle();
    const whole = runs.officed.length;
    db.run("DELETE FROM company_offices");
    // golem reads only the companies of strong matches that have no address yet.
    db.run("UPDATE matches SET verdict = 'strong' WHERE verdict <> 'strong'");
    db.run("UPDATE postings SET place_how = 'city'");
    db.run("DELETE FROM company_office_runs");
    await shift.runStage("places");
    await shift.idle();
    expect(shift.current()!.stages.map((s) => s.status)).toEqual(["idle", "idle", "idle", "idle", "done", "idle"]);
    const first = runs.officed.length;
    expect(first - whole).toBeGreaterThan(1);
    expect(first - whole).toBeLessThanOrEqual(5);
    db.run("UPDATE people SET offices_cap = 1");
    db.run("DELETE FROM company_offices");
    db.run("DELETE FROM company_office_runs");
    db.run("UPDATE postings SET place_how = 'city'");
    await shift.runStage("places");
    await shift.idle();
    expect(runs.officed.length - first).toBe(1);
    expect(shift.current()!.stages[4]!.counts["companies"]).toBe(1);
    // The brief alone takes the brief of the last run that had one.
    await shift.runStage("brief");
    await shift.idle();
    const b = shift.current()!;
    expect(b.stages.map((s) => s.status)).toEqual(["idle", "idle", "idle", "idle", "idle", "done"]);
    expect(b.brief).toContain("Two roles stand out");
    expect(b.top).toHaveLength(2);
  });

  test("a stage that is none is refused in words; one alone is refused while a run goes", async () => {
    const { shift, runs } = setup();
    await expect(shift.runStage("pick")).rejects.toMatchObject({ status: 404 });
    runs.hangScout = true;
    await shift.runStage("score");
    await expect(shift.runStage("feeds")).rejects.toMatchObject({ status: 409, message: "a night is already running" });
    shift.stopRun("now");
    await shift.idle();
  });
});

describe("who started a run and when", () => {
  test("the timer's run is the night's, a button's is the person's, the first start's is the first", async () => {
    const { shift, timer, clock } = setup({ start: at(1, 9) });
    shift.start();
    clock.t = at(2, 2);
    timer.fire();
    await shift.idle();
    clock.advance(5 * 3600_000);
    await shift.runNow();
    await shift.idle();
    clock.advance(5 * 3600_000);
    await shift.runNow("first");
    await shift.idle();
    expect(shift.recent(5).map((n) => n.startedBy)).toEqual(["first", "person", "night"]);
    shift.stop();
  });

  test("a run of an old night (no stages stored) shows its stages made from its steps, started by the night", async () => {
    const { db, shift } = setup();
    await shift.runNow();
    await shift.idle();
    db.run("UPDATE nights SET stages = '[]', started_by = '', trigger = 'catch-up'");
    const n = shift.recent(1)[0]!;
    expect(n.startedBy).toBe("night");
    expect(n.stages.map((s) => s.status)).toEqual(["done", "done", "done", "done", "done", "idle"]);
  });
});

describe("the run API", () => {
  function make(o: { adapters?: Adapter[] } = {}) {
    const db = openDb(":memory:");
    const clock = new Clock(at(1, 9));
    const runs = new ScoutRuns();
    const app = createApp(db, "/nonexistent", { now: clock.now, golem: hubOf(runs), http: NO_HTTP, adapters: o.adapters ?? [board(3)], timer: new FakeTimer() });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return { status: res.status, body: (await res.json()) as any };
    };
    return { db, clock, runs, app, call };
  }

  test("GET /api/run: before the first run nothing has run, and says when the next one is", async () => {
    const { call } = make();
    const r = await call("GET", "/api/run");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ running: false, run: null, missed: null, next: { hour: 2 }, history: [] });
    expect(r.body.stages.map((s: any) => [s.key, s.status, s.run])).toEqual(["feeds", "sites", "pick", "score", "places", "brief"].map((k) => [k, "idle", null]));
    expect(r.body.settings).toEqual({ hour: 2, budget: 20, maxBudget: 60, searches: 6, maxSearches: 6, offices: 5, maxOffices: 10, places: 40, maxPlaces: 200, shares: { home: 50, remote: 25, elsewhere: 25 } });
  });

  test("POST /api/run starts a run by the person; GET shows its stages; a stage alone shows the last results of the others", async () => {
    const { call, app } = make();
    await call("PUT", "/api/profile", { home: "Prague, Czechia", profile: PROFILE });
    const start = await call("POST", "/api/run");
    expect(start.status).toBe(202);
    expect(start.body.run).toMatchObject({ status: "running", startedBy: "person" });
    expect((await call("POST", "/api/run")).status).toBe(409);
    await app.night.idle();
    const alone = await call("POST", "/api/run/stage/feeds");
    expect(alone.status).toBe(202);
    await app.night.idle();
    const state = (await call("GET", "/api/run")).body;
    expect(state.run.only).toBe("feeds");
    // Feeds come from the run alone, the rest from the whole run before it.
    expect(state.stages.map((s: any) => [s.key, s.run])).toEqual([["feeds", 2], ["sites", 1], ["pick", 1], ["score", 1], ["places", 1], ["brief", 1]]);
    expect(state.history.map((n: any) => n.id)).toEqual([2, 1]);
    expect((await call("GET", "/api/run/1")).body.run.stages).toHaveLength(6);
    expect((await call("GET", "/api/run/99")).status).toBe(404);
    expect((await call("GET", "/api/run/history?limit=1")).body.history).toHaveLength(1);
    expect((await call("POST", "/api/run/stage/nonsense")).status).toBe(404);
  });

  test("POST /api/run/stop, with nothing going, says so with 200; with a bad mode, 400", async () => {
    const { call } = make();
    expect((await call("POST", "/api/run/stop", { mode: "now" })).body).toMatchObject({ ok: false });
    expect((await call("POST", "/api/run/stop", { mode: "x" })).status).toBe(400);
  });

  test("the progress stream sends the stages as they change, ending with the run", async () => {
    const { call, app } = make();
    await call("PUT", "/api/profile", { home: "Prague, Czechia", profile: PROFILE });
    await call("POST", "/api/run");
    const res = await app(new Request("http://x/api/run/events"));
    const text = await res.text();
    const events = text.split("\n\n").filter((e) => e.startsWith("data: ")).map((e) => JSON.parse(e.slice(6)));
    expect(events.length).toBeGreaterThan(2);
    expect(events.every((e) => e.kind === "night" && e.night.stages.length === 6)).toBe(true);
    expect(events.at(-1).night.status).toBe("done");
    // The old stream is the same stream.
    const old = await (await app(new Request("http://x/api/night/events"))).text();
    expect(old).toContain('"stages"');
  });

  test("the hour and the limits are changed here, each checked in words", async () => {
    const { call, db } = make();
    const ok = await call("PUT", "/api/run/settings", { hour: 5, budget: 30, searches: 3, offices: 2 });
    expect(ok.body.settings).toMatchObject({ hour: 5, budget: 30, searches: 3, offices: 2 });
    expect(db.query("SELECT night_hour AS h, night_budget AS b, mcp_searches AS s, offices_cap AS o FROM people").get()).toEqual({ h: 5, b: 30, s: 3, o: 2 });
    expect((await call("GET", "/api/run")).body.next.hour).toBe(5);
    const bad = await call("PUT", "/api/run/settings", { offices: 11 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("the companies read for offices is a whole number from 0 to 10");
    expect((await call("PUT", "/api/run/settings", { hour: 24 })).status).toBe(400);
  });

  test("saving the profile for the first time with the flag starts the first run, once", async () => {
    const { call, app } = make();
    const none = await call("PUT", "/api/profile", { home: "Prague, Czechia", profile: PROFILE });
    expect(none.body.firstRun).toBeUndefined();
    expect((await call("GET", "/api/run")).body.run).toBeNull();
    const first = await call("PUT", "/api/profile", { profile: PROFILE, startFirstRun: true });
    expect(first.body.firstRun).toMatchObject({ started: true });
    expect(first.body.firstRun.run.startedBy).toBe("first");
    await app.night.idle();
    const again = await call("PUT", "/api/profile", { profile: PROFILE, startFirstRun: true });
    expect(again.body.firstRun).toEqual({ started: false, why: "a search was started before, so the first one is not started again" });
    expect((await call("GET", "/api/run")).body.history).toHaveLength(1);
  });

  test("the flag with no confirmed profile starts nothing and says why", async () => {
    const { call } = make();
    const r = await call("PUT", "/api/profile", { home: "Prague, Czechia", startFirstRun: true });
    expect(r.body.firstRun).toEqual({ started: false, why: "the profile is not confirmed yet, so no search was started" });
  });

  test("a server start starts no run even with a confirmed profile and a stale last run", async () => {
    const { call, app, db, clock } = make();
    await call("PUT", "/api/profile", { home: "Prague, Czechia", profile: PROFILE });
    app.night.start();
    await app.night.idle();
    expect((await call("GET", "/api/run")).body.run).toBeNull();
    expect(count(db, "SELECT COUNT(*) AS n FROM nights")).toBe(0);
    // Days pass: the page says the night was missed, and nothing runs for it.
    clock.t = at(5, 9);
    expect((await call("GET", "/api/run")).body.missed).toEqual({ at: at(5, 2).toISOString() });
    expect(count(db, "SELECT COUNT(*) AS n FROM nights")).toBe(0);
    app.night.stop();
  });
});

describe("what a run shows while it goes", () => {
  const gate = () => {
    let open = (): void => undefined;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
  };

  test("the feeds stage counts feed by feed as each ends: waiting, reading, read, failed with a plain reason", async () => {
    const hold = gate();
    const slow: Adapter = { ...board(3), feed: "remoteok" as Adapter["feed"], name: "Slow board", fetch: async () => (await hold.wait, { postings: [] }) };
    const broken: Adapter = { ...board(2, { fail: true }), feed: "himalayas" as Adapter["feed"], name: "Broken board" };
    const { shift } = setup({ adapters: [board(4), slow, broken] });
    await shift.runNow();
    let sawMid = false;
    for await (const n of shift.watch()) {
      const feeds = n.stages[0]!;
      const rows = (feeds.detail["feeds"] ?? []) as { feed: string; status: string; reason: string; details: string }[];
      const by = Object.fromEntries(rows.map((r) => [r.feed, r]));
      if (by["remotive"]?.status === "read" && by["himalayas"]?.status === "failed" && by["remoteok"]?.status === "reading") {
        sawMid = true;
        expect(feeds.status).toBe("running");
        expect(feeds.counts).toMatchObject({ feeds: 3, read: 1, failed: 1, seen: 4, new: 4 });
        expect(by["himalayas"]!.reason).toBe("it did not answer");
        expect(by["himalayas"]!.details).toContain("the board did not answer");
        hold.open();
      }
    }
    expect(sawMid).toBe(true);
    const done = shift.current()!.stages[0]!;
    expect(done.counts).toMatchObject({ feeds: 3, read: 2, failed: 1 });
    expect((done.detail["feeds"] as any[]).map((r) => r.status).sort()).toEqual(["failed", "read", "read"]);
  });

  test("the offices stage lists each company with its status and offices as they are read", async () => {
    const hold = gate();
    const { shift, runs } = setup({ adapters: [board(3)] });
    runs.holdOffices = hold.wait;
    runs.offices.set("Acme 1", { offices: [{ label: "HQ", address: "Main 1", city: "Prague", country: "Czechia", source_url: "https://acme.example/contact" }] });
    await shift.runNow();
    let mid = false;
    for await (const n of shift.watch()) {
      const rows = (n.stages[4]!.detail["companies"] ?? []) as { name: string; status: string }[];
      if (!mid && rows.some((r) => r.status === "reading")) {
        mid = true;
        expect(rows.map((r) => r.status)).toEqual(["reading", ...rows.slice(1).map(() => "waiting")]);
        expect(n.stages[4]!.status).toBe("running");
        hold.open();
      }
    }
    expect(mid).toBe(true);
    const rows = shift.current()!.stages[4]!.detail["companies"] as { name: string; status: string; offices: number }[];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.status === "read")).toBe(true);
    expect(rows.reduce((a, r) => a + r.offices, 0)).toBe(shift.current()!.stages[4]!.counts["offices"]!);
  });

  test("each job site lists its searches: words, place, hits and the ones new in the run", async () => {
    const { shift, runs } = setup();
    runs.sites.set("startupjobs", {
      postings: [],
      found: 3,
      searches: [
        { site: "mcp:startupjobs", query: "data engineer", place: "Prague", remote: false, found: 2, fresh: 2 },
        { site: "mcp:startupjobs", query: "data engineer", place: "", remote: true, found: 2, fresh: 1 },
        { site: "mcp:hitprace", query: "other site", place: "", remote: false, found: 9, fresh: 9 },
      ],
    });
    await shift.runNow();
    await shift.idle();
    const sites = shift.current()!.stages[1]!.detail["sites"] as { site: string; queries: any[] }[];
    expect(sites.find((s) => s.site === "startupjobs")!.queries).toEqual([
      { query: "data engineer", place: "Prague", remote: false, found: 2, fresh: 2 },
      { query: "data engineer", place: "", remote: true, found: 2, fresh: 1 },
    ]);
    expect(sites.find((s) => s.site === "hitprace")!.queries).toEqual([]);
  });

  test("the scoring and offices stages carry the model golem named; a golem that names none leaves it null", async () => {
    const a = setup();
    a.runs.report = true;
    await a.shift.runNow();
    await a.shift.idle();
    const withModel = a.shift.current()!.stages;
    expect(withModel[3]!.model).toBe("anthropic/claude-haiku-5-5");
    expect(withModel[3]!.calls).toBe(4);
    const b = setup();
    await b.shift.runNow();
    await b.shift.idle();
    expect(b.shift.current()!.stages.map((s) => s.model)).toEqual([null, null, null, null, null, null]);
    expect(b.shift.current()!.calls).toBeNull();
  });
});

describe("what is happening (22.26.5)", () => {
  test("a run keeps a plain line for each thing that happens, and the lines stay after it ends", async () => {
    const { shift } = setup({ adapters: [board(5)] });
    await shift.runNow();
    await shift.idle();
    const id = shift.current()!.id;
    const log = shift.find(id)!.log;
    const texts = log.map((l) => l.text);
    expect(texts.some((t) => /Test board|remotive/i.test(t) && /5 open, 5 new/.test(t))).toBe(true);
    expect(texts.some((t) => /picked 5 of at most 20/.test(t))).toBe(true);
    expect(texts.some((t) => /1 of 5 · Data Engineer \d, Acme \d → \d+ strong/.test(t))).toBe(true);
    expect(log.map((l) => l.stage)).toContain("score");
    expect(texts.filter((t) => /^reading \d+ feeds?$/.test(t))).toHaveLength(1);
    // read again later, from the database
    expect(shift.recent(1)[0]!.log).toEqual([]);
    expect(shift.find(id)!.log.length).toBe(log.length);
    // a finished run has no "now"
    expect(shift.find(id)!.now).toBeNull();
    expect(shift.nowRunning()).toBeNull();
  });

  test("a failure is said in plain words, as a bad line", async () => {
    const { shift } = setup({ adapters: [board(1, { fail: true })] });
    await shift.runNow();
    await shift.idle();
    const bad = shift.find(shift.current()!.id)!.log.filter((l) => l.level === "bad");
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.some((l) => /did not answer/.test(l.text))).toBe(true);
  });

  test("the now line says the step, the latest line and the progress while the run goes", async () => {
    const { shift, runs } = setup({ adapters: [board(3)] });
    runs.hangScout = true;
    await shift.runNow();
    const seen: string[] = [];
    for (let i = 0; i < 200 && !runs.started.length; i++) await new Promise((r) => setTimeout(r, 5));
    const now = shift.nowRunning()!;
    seen.push(now.title);
    expect(now.kind).toBe("run");
    expect(now.step).toBe(4);
    expect(now.of).toBe(6);
    expect(now.short).toBe("scoring");
    expect(now.total).toBe(3);
    expect(now.line).toMatch(/golem|sending/);
    expect(shift.current(true)!.log.length).toBeGreaterThan(3);
    shift.stopRun("now");
    await shift.idle();
  });

  test("lines are capped per run, the oldest go first", async () => {
    const { db, shift } = setup();
    for (let i = 0; i < 320; i++) shift.activity.log({ run: 9 }, "feeds", `line ${i}`);
    const lines = shift.activity.lines({ run: 9 });
    expect(lines).toHaveLength(300);
    expect(lines[0]!.text).toBe("line 20");
    expect(lines.at(-1)!.text).toBe("line 319");
    expect(count(db, "SELECT COUNT(*) AS n FROM activity_log")).toBe(300);
  });
});

describe("smaller jobs (22.26.5)", () => {
  test("a batch from Today is recorded as a job with a line for each posting and a result", async () => {
    const { db, shift, clock } = setup({ adapters: [board(3)] });
    await shift.runNow();
    await shift.idle();
    db.run("DELETE FROM matches");
    const scorer = new Scorer(db, hubOf(new BatchRuns()), undefined, clock.now);
    scorer.activity = shift.activity;
    await scorer.start({ limit: 3 });
    expect(shift.nowRunning()!.kind).toBe("job");
    expect(shift.nowRunning()!.short).toBe("scoring");
    while (scorer.running()) await new Promise((r) => setTimeout(r, 2));
    const job = shift.activity.jobs()[0]!;
    expect(job).toMatchObject({ kind: "score", title: "Score the best 3", status: "done", result: "3 scored · 3 strong, 0 maybe" });
    const lines = shift.activity.lines({ job: job.id }).map((l) => l.text);
    expect(lines.some((t) => /^1 of 3 · .* → 90 strong$/.test(t))).toBe(true);
    expect(shift.nowRunning()).toBeNull();
  });

  test("a batch with nothing to score is listed too, with its result", async () => {
    const { db, shift, clock } = setup();
    const scorer = new Scorer(db, hubOf(new BatchRuns()), undefined, clock.now);
    scorer.activity = shift.activity;
    await scorer.start({ limit: 3 });
    expect(shift.activity.jobs()[0]).toMatchObject({ kind: "score", status: "done", result: "nothing to score" });
    expect(shift.nowRunning()).toBeNull();
  });

  test("a job that was running when the server stopped is ended as failed", async () => {
    const { db, shift, clock } = setup();
    const id = shift.activity.startJob("search", "Search more sources");
    const { Activity } = await import("./activity.ts");
    new Activity(db, clock.now);
    expect(shift.activity.job(id)).toMatchObject({ status: "failed", result: "the server stopped during this job" });
  });

  test("the app lists the jobs in /api/run and answers /api/run/now and a job's lines", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, "/nonexistent-web-dir", { now: () => at(1, 9) });
    const id = app.night.activity.startJob("offices", "Offices of Acme");
    app.night.activity.jobSay(id)("looking", { done: 1, total: 4 });
    let state = (await (await app(new Request("http://x/api/run"))).json()) as any;
    expect(state.now).toMatchObject({ kind: "job", short: "offices", line: "looking", done: 1, total: 4 });
    expect((await (await app(new Request("http://x/api/run/now"))).json()) as any).toMatchObject({ now: { kind: "job" } });
    app.night.activity.finishJob(id, "done", "2 found");
    state = (await (await app(new Request("http://x/api/run"))).json()) as any;
    expect(state.now).toBeNull();
    expect(state.jobs[0]).toMatchObject({ title: "Offices of Acme", status: "done", result: "2 found" });
    const one = (await (await app(new Request(`http://x/api/run/job/${id}`))).json()) as any;
    expect(one.lines.map((l: any) => l.text)).toContain("looking");
    expect((await app(new Request("http://x/api/run/job/999"))).status).toBe(404);
  });

  test("an offices request is listed as a job", async () => {
    const db = openDb(":memory:");
    const app = createApp(db, "/nonexistent-web-dir", { now: () => at(1, 9) });
    const res = await app(new Request("http://x/api/offices/request", { method: "POST", body: JSON.stringify({ company: "Harbor Labs" }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(202);
    expect(app.night.activity.jobs()[0]).toMatchObject({ kind: "offices", title: "Offices of Harbor Labs", status: "done" });
  });

  test("the events stream ends with the run and carries its log", async () => {
    const db = openDb(":memory:");
    saveProfile(db, { home: "Prague, Czechia", profile: PROFILE }, at(1, 9));
    const runs = new ScoutRuns();
    const app = createApp(db, "/nonexistent-web-dir", { now: () => at(1, 9), golem: hubOf(runs), adapters: [board(2)], http: NO_HTTP });
    await app.night.runNow();
    const res = await app(new Request("http://x/api/run/events"));
    const text = await res.text();
    const last = text.trim().split("\n\n").filter((b) => b.startsWith("data:")).map((b) => JSON.parse(b.slice(5)))
      .filter((o) => o.kind === "night").at(-1);
    expect(last.night.status).toBe("done");
    expect(last.night.log.length).toBeGreaterThan(5);
  });
});

// ---- Jobicy and Himalayas (22.27) ---------------------------------------------------------------------------------

const himalayasFind = (over: Partial<Found> = {}): Found => ({
  id: "himalayas:alguna/data-engineer-first-data-hire",
  title: "Data Engineer",
  company: "Alguna",
  link: "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire",
  place: "Austria, Czechia, Germany; Remote",
  text: "Build the data stack.",
  source: "mcp:himalayas",
  posted: "2026-10-24",
  ...over,
});
const jobicyFind = (over: Partial<Found> = {}): Found => ({ id: "jobicy:165015", title: "Data Engineer", company: "Qualified Digital", link: "https://jobicy.com/jobs/165015-data-engineer", place: "Poland; Remote", text: "Pipelines.", source: "mcp:jobicy", posted: "2026-11-30", ...over });

describe("Jobicy and Himalayas", () => {
  test("both are off until the owner turns them on, and the two Czech sites stay on", async () => {
    const { db, shift, runs, clock } = setup();
    expect(mcpView(db, clock.now()).sites.map((s) => [s.id, s.name, s.enabled])).toEqual([["startupjobs", "StartupJobs.cz", true], ["hitprace", "Hitprace.cz", true], ["jobicy", "Jobicy", false], ["himalayas", "Himalayas", false]]);
    await shift.runNow();
    await shift.idle();
    expect(runs.searched.map((s) => s.input.sites)).toEqual([["startupjobs"], ["hitprace"]]);
    expect(shift.current()!.mcp.slice(2).map((s) => [s.site, s.status, s.reason])).toEqual([["jobicy", "skipped", "switched off on Sources"], ["himalayas", "skipped", "switched off on Sources"]]);
    setSiteEnabled(db, "jobicy", true);
    expect(mcpView(db, clock.now()).sites.map((s) => s.enabled)).toEqual([true, true, true, false]);
  });

  test("a remote board gets one search a role and the home country, and the daily cap applies to it", async () => {
    const { db, shift, runs, clock } = setup();
    for (const id of ["startupjobs", "hitprace", "himalayas"]) setSiteEnabled(db, id, id === "himalayas");
    saveProfile(db, { mcpSearches: 1 }, clock.now());
    const view = await (async () => (shift.mcp.start("manual"), shift.mcp.done()))();
    expect(runs.searched.map((s) => s.input)).toEqual([{ roles: ["data engineer"], place: "Prague", remote: true, searches: 1, reads: 5, country: "CZ", sites: ["himalayas"] }]);
    expect(view.sites.find((s) => s.site === "himalayas")).toMatchObject({ status: "done", searches: 1 });
    shift.mcp.start("manual");
    const second = (await shift.mcp.done()).sites.find((s) => s.site === "himalayas")!;
    expect(second).toMatchObject({ status: "skipped", capped: true });
    expect(runs.searched).toHaveLength(1);
  });

  test("a find is stored as a remote ad whose place text says who may apply", () => {
    const { db } = setup();
    const res = storeFinds(db, 1, home(db), [jobicyFind(), jobicyFind({ id: "jobicy:2", link: "https://jobicy.com/jobs/2-x", company: "B", place: "Anywhere; Remote" }), himalayasFind({ company: "C", link: "https://himalayas.app/companies/c/jobs/x", id: "himalayas:c/x" })], new Date());
    expect(res).toMatchObject({ added: 2, dropped: 1 });
    const by = db.query("SELECT feed, company, scope_class AS cls, remote, url FROM postings WHERE owner IS NOT NULL ORDER BY id").all() as any[];
    // Poland only is closed to a person in Czechia, so it is left out; Anywhere, and a list with Czechia in it, are open.
    expect(by.map((r) => [r.feed, r.company, r.cls, r.remote])).toEqual([["mcp:jobicy", "B", "rok", 1], ["mcp:himalayas", "C", "rok", 1]]);
    expect(by[0].url).toBe("https://jobicy.com/jobs/2-x");
  });

  test("the source of a find reads Jobicy or Himalayas", async () => {
    const { feedName } = await import("./mcp.ts");
    expect(feedName("mcp:jobicy")).toBe("Jobicy");
    expect(feedName("mcp:himalayas")).toBe("Himalayas");
    expect(feedName("himalayas")).toBe("Himalayas");
  });

  test("Himalayas: a find of an ad the feed holds is that row with a second source, not a second row", () => {
    const { db } = setup();
    const now = new Date();
    upsertPosting(db, { feed: "himalayas", feedId: "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire", company: "Alguna", title: "Data Engineer", url: "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire", postedAt: "2026-10-24", place: { text: "Austria, Czechia, Germany", remote: true, scopeHint: [] } }, "", 1, now.toISOString(), home(db));
    // The site's own link carries a tracking query; the title is spelled as the card gives it.
    const res = storeFinds(db, 1, home(db), [himalayasFind({ link: "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire?utm_source=mcp&utm_medium=api", title: "Data Engineer" })], now);
    expect(res).toMatchObject({ added: 0, duplicates: 1 });
    expect(rows(db)).toHaveLength(0);
    expect(db.query("SELECT COUNT(*) AS n FROM postings WHERE feed LIKE '%himalayas'").get()).toEqual({ n: 1 });
    const feedRow = (db.query("SELECT id FROM postings WHERE feed = 'himalayas'").get() as { id: number }).id;
    expect(db.query("SELECT person, posting, source FROM posting_sources").all()).toEqual([{ person: 1, posting: feedRow, source: "mcp:himalayas" }]);
  });

  test("Himalayas: the same company and title under another link is also the same ad", () => {
    const { db } = setup();
    const now = new Date();
    upsertPosting(db, { feed: "himalayas", feedId: "g1", company: "Alguna", title: "Data  Engineer", url: "https://himalayas.app/companies/alguna/jobs/old-slug", postedAt: null, place: { text: "Czechia", remote: true } }, "", 1, now.toISOString(), home(db));
    expect(storeFinds(db, 1, home(db), [himalayasFind()], now)).toMatchObject({ added: 0, duplicates: 1 });
  });

  test("Himalayas: a find kept first is merged into the feed's row when the feed lists the ad later", () => {
    const { db } = setup();
    const now = new Date();
    storeFinds(db, 1, home(db), [himalayasFind()], now);
    expect(rows(db)).toHaveLength(1);
    const id = rows(db)[0].id as number;
    saveMatch(db, id, { score: 80, verdict: "strong", reasons: [], gaps: [] }, 1, true, "r", now);
    upsertPosting(db, { feed: "himalayas", feedId: "g1", company: "Alguna", title: "Data Engineer", url: "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire", postedAt: null, place: { text: "Czechia", remote: true } }, "", 1, now.toISOString(), home(db));
    expect(absorbFinds(db, now, home(db))).toBe(1);
    expect(rows(db)).toHaveLength(0);
    const feedRow = (db.query("SELECT id FROM postings WHERE feed = 'himalayas'").get() as { id: number }).id;
    expect(db.query("SELECT posting, source FROM posting_sources").all()).toEqual([{ posting: feedRow, source: "mcp:himalayas" }]);
    expect(db.query("SELECT posting, score FROM matches").all()).toEqual([{ posting: feedRow, score: 80 }]);
  });

  describe("the hourly rule of Jobicy", () => {
    const only = (db: Database, id: string) => {
      for (const s of ["startupjobs", "hitprace", "jobicy", "himalayas"]) setSiteEnabled(db, s, s === id);
    };
    const go = async (shift: NightShift) => (shift.mcp.start("manual"), shift.mcp.done());

    test("a second search within the hour is skipped with a plain note, not a failure; after the hour it runs", async () => {
      const { db, shift, runs, clock } = setup();
      only(db, "jobicy");
      runs.sites.set("jobicy", { postings: [], found: { "mcp:jobicy": 3 } });
      const first = (await go(shift)).sites.find((s) => s.site === "jobicy")!;
      expect(first).toMatchObject({ status: "done" });
      clock.advance(25 * 60_000);
      const second = (await go(shift)).sites.find((s) => s.site === "jobicy")!;
      expect(second).toMatchObject({ status: "skipped", paused: true, capped: false, searches: 0 });
      expect(second.reason).toBe("the site asks for one search an hour; the next one can run in 35 minutes.");
      expect(runs.searched).toHaveLength(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM mcp_runs WHERE site = 'jobicy'")).toBe(1);
      // A note, never a problem; the day's cap is untouched.
      expect(siteNotes([second], 6)).toEqual(["Jobicy: the site asks for one search an hour; the next one can run in 35 minutes."]);
      expect(siteProblems([second])).toEqual([]);
      expect(mcpView(db, clock.now()).sites.find((s) => s.id === "jobicy")).toMatchObject({ searchedToday: 1, everyMinutes: 60 });
      clock.advance(36 * 60_000);
      expect((await go(shift)).sites.find((s) => s.site === "jobicy")).toMatchObject({ status: "done" });
      expect(runs.searched).toHaveLength(2);
    });

    test("a night says it in its step note and does not list it as trouble", async () => {
      const { db, shift, runs, clock } = setup();
      only(db, "jobicy");
      runs.sites.set("jobicy", { postings: [], found: { "mcp:jobicy": 1 } });
      await go(shift);
      clock.advance(10 * 60_000);
      await shift.runNow();
      await shift.idle();
      const n = shift.current()!;
      expect(n.steps[1]!.note).toContain("Jobicy: skipped, the site asks for one search an hour");
      expect(n.stages[1]!.problems).toEqual([]);
      expect(n.stages[1]!.notes).toEqual(["Jobicy: the site asks for one search an hour; the next one can run in 50 minutes."]);
    });

    test("a run golem did not start does not start the hour, and the other sites have no such rule", async () => {
      const { db, shift, runs, clock } = setup();
      only(db, "jobicy");
      runs.mcpStartError = new Error("the daemon said no");
      const refused = (await go(shift)).sites.find((s) => s.site === "jobicy")!;
      expect(refused.status).toBe("failed");
      expect(count(db, "SELECT COUNT(*) AS n FROM mcp_runs WHERE site = 'jobicy' AND searches > 0")).toBe(0);
      runs.mcpStartError = null;
      runs.sites.set("jobicy", { postings: [], found: { "mcp:jobicy": 1 } });
      expect((await go(shift)).sites.find((s) => s.site === "jobicy")).toMatchObject({ status: "done" });
      only(db, "himalayas");
      runs.sites.set("himalayas", { postings: [], found: { "mcp:himalayas": 2 } });
      await go(shift);
      clock.advance(60_000);
      expect((await go(shift)).sites.find((s) => s.site === "himalayas")).toMatchObject({ status: "done" });
    });
  });
});
