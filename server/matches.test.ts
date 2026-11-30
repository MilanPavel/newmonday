/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { adapterOf } from "./feeds/adapters.ts";
import { toPlainText } from "./feeds/text.ts";
import { upsertPosting } from "./feeds/store.ts";
import { resolveHome } from "./feeds/home.ts";
import { HttpError, type Http } from "./feeds/types.ts";
import type { GolemHub } from "./golem/hub.ts";
import { GolemUnavailable } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";

const fixtures = JSON.parse(readFileSync(new URL("./feeds/fixtures/descriptions.json", import.meta.url), "utf8")) as Record<string, any>;

const NOW = new Date("2026-12-01T09:00:00Z");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what = "the condition"): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A GolemRuns for `score_one`: it records what it was sent, can hold runs open, fail them and be cancelled. Never a model. */
class ScoreRuns implements GolemRuns {
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { id: string; input: any; user: string; name: WorkflowName }[] = [];
  active = 0;
  maxActive = 0;
  hold = false;
  startError: Error | null = null;
  failing = new Set<number>();
  garbage = new Set<number>();
  scores = new Map<number, number>();
  canceled: string[] = [];
  private waiters = new Map<string, () => void>();
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, input, user: who.user, name });
    return id;
  }
  private postingOf = (id: string): number => Number(this.started.find((s) => s.id === id)?.input.posting.id);
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    const posting = this.postingOf(id);
    if (this.garbage.has(posting)) return { nonsense: true };
    const score = this.scores.get(posting) ?? 80;
    return { score, reasons: ["Uses the tools you list", "  Same\n  field "], gaps: ["No streaming experience"], verdict: score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip" };
  }
  async *events(id: string): AsyncGenerator<RunEvent> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.hold) await new Promise<void>((r) => this.waiters.set(id, r));
      else await sleep(3);
      if (this.canceled.includes(id)) {
        yield { kind: "state", state: "canceled", error: null };
        return;
      }
      yield { kind: "step", key: "score", title: "Score the posting", status: "done" };
      if (this.failing.has(this.postingOf(id))) yield { kind: "state", state: "failed", error: "the model did not answer" };
      else yield { kind: "state", state: "completed", error: null };
    } finally {
      this.active--;
    }
  }
  release() {
    this.hold = false;
    for (const w of this.waiters.values()) w();
    this.waiters.clear();
  }
  async cancel(id: string) {
    this.canceled.push(id);
    this.waiters.get(id)?.();
    return true;
  }
  async answer() {}
}

/** Answers from fixtures by part of the address, 404 for the rest, and counts every ask. */
function fakeHttp(routes: Record<string, unknown>): Http & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async getJson(url) {
      seen.push(url);
      const hit = Object.keys(routes).find((k) => url.includes(k));
      if (hit === undefined) throw new HttpError(404, url);
      return { json: routes[hit] };
    },
  };
}

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });

type Seed = { feed?: string; feedId?: string; source?: string; title: string; company?: string; cls?: string; prescore?: number; text?: string; closed?: boolean; postedAt?: string | null; firstSeen?: string };
let counter = 0;
function seed(db: Database, o: Seed): number {
  counter++;
  const r = db
    .query(
      `INSERT INTO postings (feed, feed_id, source, company, title, url, posted_at, place_label, scope_class, prescore, text, first_seen, last_seen, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Brno', ?, ?, ?, ?, '2026-11-30T00:00:00Z', ?)`,
    )
    .run(o.feed ?? "remotive", o.feedId ?? `f${counter}`, o.source ?? "", o.company ?? `Co ${counter}`, o.title, `https://jobs.example.test/p/${counter}`, o.postedAt === undefined ? "2026-11-28" : o.postedAt, o.cls ?? "near", o.prescore ?? 88, o.text ?? "", o.firstSeen ?? "2026-11-20T00:00:00Z", o.closed ? "2026-11-30T00:00:00Z" : null);
  return Number(r.lastInsertRowid);
}

const PROFILE = { roles: ["data engineer"], skills: ["SQL", "Python"], years: 6, languages: ["English"], wishes: ["remote"], avoid: ["on-call"] };

function setup(o: { runs?: GolemRuns | null; http?: Http; confirm?: boolean | object } = {}) {
  const db = openDb(":memory:");
  const runs = o.runs === undefined ? new ScoreRuns() : o.runs;
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, ...(runs ? { golem: hubOf(runs) } : {}), ...(o.http ? { http: o.http } : {}) });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // an event stream
    }
    return { status: res.status, body: json, text };
  };
  const confirm = async (profile: object = PROFILE) => call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere", profile });
  const wait = async () => {
    await sleep(2);
    for (let i = 0; i < 400; i++) {
      const r = await call("GET", "/api/matches");
      if (!r.body.batch) return r;
      await sleep(5);
    }
    throw new Error("the batch did not end");
  };
  return { db, app, runs: runs as ScoreRuns, call, confirm, wait };
}

describe("posting text, as plain text", () => {
  test("strips tags and scripts, keeps the structure, decodes references", () => {
    const text = toPlainText('<div><h3>The job</h3><p>Own the platform &amp; its cost.</p><ul><li>Kafka</li><li>SQL&nbsp;tuning</li></ul><script>alert("x")</script><style>p{}</style><!-- hidden --></div>');
    expect(text).toBe("The job\n\nOwn the platform & its cost.\n\n- Kafka\n- SQL tuning");
    expect(text).not.toMatch(/[<>]|alert|hidden/);
  });

  test("HTML with escaped angle brackets (Greenhouse) is unescaped once, then stripped", () => {
    expect(toPlainText(fixtures["greenhouse-detail"].content)).toBe("You will build the nightly pipeline & keep it quiet.\n\n- SQL\n- Python");
  });

  test("text that is already plain stays; a mention of a tag in plain text is not markup", () => {
    expect(toPlainText("Use C++ & Rust.\n\nSalary 2 < 3 words")).toBe("Use C++ & Rust.\n\nSalary 2 < 3 words");
    expect(toPlainText("   ")).toBe("");
    expect(toPlainText(undefined)).toBe("");
  });

  test("never more than 8,000 characters, cut at a space", () => {
    const long = `<p>${"word ".repeat(5000)}</p>`;
    const text = toPlainText(long);
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text.endsWith("word")).toBe(true);
  });

  test("control and direction marks are dropped", () => {
    expect(toPlainText("a\u0000b‮c​d")).toBe("abcd");
  });
});

describe("which feeds give the text", () => {
  const co = { name: "Acme", slug: "acme" };
  test.each([
    ["lever", { "postings/acme": fixtures["lever-list"] }, co, "We move events from A to B.\n\nYou will\n- Run Airflow\n- Write SQL\n\nAcme is an equal opportunity employer."],
    ["ashby", { "job-board/acme": fixtures["ashby-list"] }, co, "Build the billing API."],
    ["remotive", { "remote-jobs": fixtures["remotive-list"] }, undefined, "The job\n\nOwn the platform & its cost.\n\n- Kafka"],
    ["remoteok", { "remoteok.com/api": fixtures["remoteok-list"] }, undefined, "Work on pipelines.\nFully remote."],
    ["arbeitnow", { "job-board-api": fixtures["arbeitnow-list"] }, undefined, "Pipelines in Berlin & remote."],
    ["himalayas", { "himalayas.app/jobs/api": fixtures["himalayas-list"] }, undefined, "Pipelines, warehouse and tests."],
  ] as const)("%s: the list call already carries it", async (feed, routes, company, expected) => {
    const r = await adapterOf(feed).fetch(company, fakeHttp(routes as Record<string, unknown>));
    expect(r.postings).toHaveLength(1);
    expect(r.postings[0]?.text).toBe(expected);
    expect(adapterOf(feed).detail).toBeUndefined();
  });

  test("greenhouse: a detail call", async () => {
    const http = fakeHttp({ "boards/acme/jobs/5001": fixtures["greenhouse-detail"] });
    const raw = await adapterOf("greenhouse").detail?.({ feedId: "5001", source: "acme", url: "u" }, http);
    expect(toPlainText(raw)).toContain("nightly pipeline & keep it quiet");
    expect(http.seen).toEqual(["https://boards-api.greenhouse.io/v1/boards/acme/jobs/5001"]);
  });

  test("smartrecruiters: a detail call, the sections joined", async () => {
    const http = fakeHttp({ "companies/acme/postings/7000001": fixtures["smartrecruiters-detail"] });
    const raw = await adapterOf("smartrecruiters").detail?.({ feedId: "7000001", source: "acme", url: "u" }, http);
    expect(toPlainText(raw)).toBe("Harbor Labs makes small boats.\n\nRun the build platform.\nKeep it fast.\n\n- Linux\n- Terraform");
  });

  test("workable: the widget call with details, the job found by its shortcode", async () => {
    const http = fakeHttp({ "widget/accounts/acme": fixtures["workable-details"] });
    const raw = await adapterOf("workable").detail?.({ feedId: "AB12CD", source: "acme", url: "u" }, http);
    expect(toPlainText(raw)).toBe("Model the sales data with dbt.\n\nTalk to the finance team.");
    expect(http.seen[0]).toContain("details=true");
    expect(await adapterOf("workable").detail?.({ feedId: "NOPE", source: "acme", url: "u" }, http)).toBe("");
  });

  test("a posting read from a list with text keeps it, and a later list without text does not erase it", () => {
    const db = openDb(":memory:");
    const person = resolveHome(db);
    const p = { feed: "remotive" as const, feedId: "1", company: "Acme", title: "Data Engineer", url: "https://x.test/1", postedAt: null, place: { text: "Europe", remote: true }, text: "The text." };
    expect(upsertPosting(db, p, "", 1, "2026-12-01T00:00:00Z", person)).toBe("added");
    const { text, ...bare } = p;
    void text;
    expect(upsertPosting(db, bare, "", 2, "2026-12-02T00:00:00Z", person)).toBe("seen");
    expect(db.query("SELECT text, text_from AS from_ FROM postings").get()).toEqual({ text: "The text.", from_: "list" });
  });
});

describe("what gets scored", () => {
  test("candidates are open, in scope, your kind and not scored yet, best title first", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    await call("PUT", "/api/profile", { scope: "country" });
    const a = seed(db, { title: "Data Platform Engineer", prescore: 92 });
    const b = seed(db, { title: "Data Engineer", prescore: 88 });
    const c = seed(db, { title: "Software Engineer", prescore: 62 });
    seed(db, { title: "Barista", prescore: 0 });
    seed(db, { title: "Data Engineer, closed", prescore: 90, closed: true });
    seed(db, { title: "Data Engineer, far", prescore: 95, cls: "world" });
    const d = seed(db, { title: "Data Engineer, tie", prescore: 88 });
    const list = await call("GET", "/api/matches");
    expect(list.body.candidates.map((x: any) => x.posting)).toEqual([a, d, b, c]);
    expect(list.body.counts.waiting).toBe(4);
    expect(list.body.candidates[0]).toMatchObject({ title: "Data Platform Engineer", prescore: 92, stale: false });
    // the scope is the person's: a wider one lets the far one in, and it comes first
    await call("PUT", "/api/profile", { scope: "anywhere" });
    const wide = (await call("GET", "/api/matches")).body.candidates;
    expect(wide).toHaveLength(5);
    expect(wide[0].title).toBe("Data Engineer, far");
    // a batch of two takes the two best, and what is scored is no candidate any more
    await call("POST", "/api/matches/score", { limit: 2 });
    await wait();
    expect(runs.started.map((s) => s.input.posting.title).sort()).toEqual(["Data Engineer, far", "Data Platform Engineer"]);
    expect((await call("GET", "/api/matches")).body.candidates.map((x: any) => x.posting)).toEqual([d, b, c]);
  });

  test("the batch is 10 by default, 30 at most, and never more than asked", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    for (let i = 0; i < 40; i++) seed(db, { title: `Data Engineer ${i}`, prescore: 88 });
    expect((await call("POST", "/api/matches/score", { limit: 31 })).status).toBe(400);
    expect((await call("POST", "/api/matches/score", { limit: 0 })).status).toBe(400);
    expect((await call("POST", "/api/matches/score", { limit: "ten" })).status).toBe(400);
    expect(runs.started).toHaveLength(0);
    const first = await call("POST", "/api/matches/score", {});
    expect(first.status).toBe(202);
    expect(first.body.batch.total).toBe(10);
    await wait();
    expect(runs.started).toHaveLength(10);
    await call("POST", "/api/matches/score", { limit: 30 });
    await wait();
    expect(runs.started).toHaveLength(40);
    expect((await call("GET", "/api/matches")).body.counts.waiting).toBe(0);
  });

  test("nothing happens until the profile is confirmed", async () => {
    const { db, call, runs } = setup();
    seed(db, { title: "Data Engineer" });
    const r = await call("POST", "/api/matches/score", {});
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("confirm your profile");
    expect(runs.started).toHaveLength(0);
    expect((await call("GET", "/api/matches")).body.confirmed).toBe(false);
  });

  test("an empty batch is a batch of nothing, not an error", async () => {
    const { call, confirm } = setup();
    await confirm();
    const r = await call("POST", "/api/matches/score", {});
    expect(r.status).toBe(202);
    expect(r.body.batch).toMatchObject({ total: 0, state: "done" });
  });
});

describe("scoring", () => {
  test("each run is a row of `runs`, the result a row of `matches`", async () => {
    const { db, call, confirm, wait } = setup();
    await confirm();
    const id = seed(db, { title: "Data Engineer", company: "Acme", text: "Build pipelines with SQL." });
    await call("POST", "/api/matches/score", {});
    await wait();
    const runRow = db.query("SELECT kind, status, person, error FROM runs").get() as any;
    expect(runRow).toEqual({ kind: "score_one", status: "completed", person: 1, error: null });
    const m = (await call("GET", `/api/matches/${id}`)).body.match;
    expect(m).toMatchObject({ posting: id, title: "Data Engineer", company: "Acme", hadText: true, stale: false, state: "new", cls: "near", ageDays: 3, url: expect.stringContaining("https://jobs.example.test/p/") });
    expect(m.score).toBe(80);
    expect(m.verdict).toBe("strong");
    expect(m.reasons).toEqual(["Uses the tools you list", "Same field"]);
    expect(m.gaps).toEqual(["No streaming experience"]);
    expect(m.text).toBe("Build pipelines with SQL.");
    const row = db.query("SELECT profile_version AS v, had_text AS t, scored_at AS at FROM matches").get() as any;
    expect(row).toEqual({ v: 1, t: 1, at: NOW.toISOString() });
  });

  test("two at a time", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    runs.hold = true;
    for (let i = 0; i < 5; i++) seed(db, { title: `Data Engineer ${i}`, text: "x" });
    const r = await call("POST", "/api/matches/score", { limit: 5 });
    expect(r.body.batch.total).toBe(5);
    await until(() => runs.started.length === 2, "two runs");
    await sleep(30);
    expect(runs.started).toHaveLength(2);
    expect(runs.active).toBe(2);
    runs.release();
    await wait();
    expect(runs.started).toHaveLength(5);
    expect(runs.maxActive).toBe(2);
  });

  test("a failed run says why and does not stop the batch", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    const a = seed(db, { title: "Data Engineer A", prescore: 90, text: "x" });
    const b = seed(db, { title: "Data Engineer B", prescore: 89, text: "x" });
    const c = seed(db, { title: "Data Engineer C", prescore: 88, text: "x" });
    runs.failing.add(b);
    runs.garbage.add(c);
    await call("POST", "/api/matches/score", { limit: 3 });
    await wait();
    const batch = (await call("GET", "/api/matches/score/events")).text;
    const last = JSON.parse(batch.trim().split("\n\n").at(-1)?.replace(/^data: /, "") ?? "{}").batch;
    expect(last).toMatchObject({ state: "done", total: 3, done: 1, failed: 2 });
    expect(last.items.find((i: any) => i.posting === b)).toMatchObject({ status: "failed", error: "the model did not answer" });
    expect(last.items.find((i: any) => i.posting === c)).toMatchObject({ status: "failed", error: "golem returned something that is not a score" });
    expect(last.items.find((i: any) => i.posting === a)).toMatchObject({ status: "done" });
    const list = await call("GET", "/api/matches");
    expect(list.body.matches.map((m: any) => m.posting)).toEqual([a]);
    // the failed ones are still candidates
    expect(list.body.candidates.map((x: any) => x.posting).sort()).toEqual([b, c].sort());
    expect(db.query("SELECT status, error FROM runs WHERE status = 'failed' ORDER BY error").all()).toEqual([
      { status: "failed", error: "golem returned something that is not a score" },
      { status: "failed", error: "the model did not answer" },
    ]);
  });

  test("stop cancels what is left, the runs under way and the ones waiting, and keeps the scores in", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    runs.hold = true;
    for (let i = 0; i < 6; i++) seed(db, { title: `Data Engineer ${i}`, text: "x" });
    await call("POST", "/api/matches/score", { limit: 6 });
    await until(() => runs.started.length === 2, "two runs");
    const stopped = await call("POST", "/api/matches/score/stop");
    expect(stopped.body.batch.state === "running" || stopped.body.batch.state === "stopped").toBe(true);
    await wait();
    expect(runs.canceled.sort()).toEqual(["run_1", "run_2"]);
    expect(runs.started).toHaveLength(2);
    const events = (await call("GET", "/api/matches/score/events")).text;
    const last = JSON.parse(events.trim().split("\n\n").at(-1)?.replace(/^data: /, "") ?? "{}").batch;
    expect(last).toMatchObject({ state: "stopped", total: 6, done: 0, canceled: 6 });
    expect((await call("GET", "/api/matches")).body.counts.waiting).toBe(6);
  });

  test("if golem does not take a run, the rest of the batch is not tried", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    for (let i = 0; i < 4; i++) seed(db, { title: `Data Engineer ${i}`, text: "x" });
    runs.startError = new GolemUnavailable("golem did not answer (start, 8 s)");
    await call("POST", "/api/matches/score", { limit: 4 });
    await wait();
    const events = (await call("GET", "/api/matches/score/events")).text;
    const last = JSON.parse(events.trim().split("\n\n").at(-1)?.replace(/^data: /, "") ?? "{}").batch;
    expect(last.state).toBe("aborted");
    expect(last.error).toContain("golem did not answer");
    expect(last.items.filter((i: any) => i.status === "failed").length).toBeGreaterThanOrEqual(1);
    expect(last.items.every((i: any) => i.status === "failed" || i.status === "canceled")).toBe(true);
  });

  test("one batch at a time", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    runs.hold = true;
    for (let i = 0; i < 3; i++) seed(db, { title: `Data Engineer ${i}`, text: "x" });
    await call("POST", "/api/matches/score", {});
    const again = await call("POST", "/api/matches/score", {});
    expect(again.status).toBe(409);
    runs.release();
    await wait();
  });

  test("the events are server-sent: a snapshot per change, ending with the batch", async () => {
    const { db, call, confirm, wait } = setup();
    await confirm();
    for (let i = 0; i < 3; i++) seed(db, { title: `Data Engineer ${i}`, text: "x" });
    await call("POST", "/api/matches/score", {});
    const live = call("GET", "/api/matches/score/events");
    await wait();
    const text = (await live).text;
    const snaps = text.trim().split("\n\n").map((b) => JSON.parse(b.replace(/^data: /, "")));
    expect(snaps.every((s) => s.kind === "batch")).toBe(true);
    expect(snaps.at(-1).batch).toMatchObject({ state: "done", done: 3 });
    expect(snaps.length).toBeGreaterThanOrEqual(1);
  });
});

describe("what golem is sent", () => {
  test("the confirmed profile with contact details taken out, and the posting; never the CV or the home", async () => {
    const { db, call, confirm, wait, runs } = setup();
    db.run("INSERT INTO people (id, name, cv, cv_name, home_place) VALUES (1, '', 'Jana Vzorova\nEmail: jana@example.org\nPhone +420 777 123 456\nSQL, Python', 'cv.txt', 'Brno, Czechia')");
    await confirm({ ...PROFILE, wishes: ["remote, write to jana@example.org or call +420 777 123 456"], skills: ["SQL", "see https://example.org/jana"] });
    seed(db, { title: "Data Engineer", company: "Acme", text: "Build pipelines." });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(runs.started).toHaveLength(1);
    const sent = runs.started[0]!;
    expect(sent.name).toBe("score_one");
    expect(sent.user).toBe("person-1");
    expect(Object.keys(sent.input).sort()).toEqual(["posting", "profile"]);
    expect(Object.keys(sent.input.profile).sort()).toEqual(["avoid", "below_level", "cv", "languages", "roles", "skills", "wishes"]);
    // skills are one list: a skill the profile names is a row of the CV evidence (depth basics until changed), and the plain list is the rows' names
    expect(sent.input.profile.cv.skills.map((r: { name: string }) => r.name)).toEqual(sent.input.profile.skills);
    expect(sent.input.posting).toMatchObject({ title: "Data Engineer", company: "Acme", place: "Brno", text: "Build pipelines." });
    const wire = JSON.stringify(sent.input);
    expect(wire).not.toMatch(/jana|example\.org|777|Vzorova|cv\.txt/i);
    expect(sent.input.profile.wishes[0]).toContain("[removed]");
  });
});

describe("the posting's text", () => {
  const detailRoutes = { "boards/acme/jobs/5001": fixtures["greenhouse-detail"] };

  test("a feed without text in its list is asked once, through the http layer; the text is kept and sent", async () => {
    const http = fakeHttp(detailRoutes);
    const { db, call, confirm, wait, runs } = setup({ http });
    await confirm();
    const id = seed(db, { feed: "greenhouse", feedId: "5001", source: "acme", title: "Data Engineer" });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(http.seen).toEqual(["https://boards-api.greenhouse.io/v1/boards/acme/jobs/5001"]);
    expect(runs.started[0]?.input.posting.text).toBe("You will build the nightly pipeline & keep it quiet.\n\n- SQL\n- Python");
    const m = (await call("GET", `/api/matches/${id}`)).body.match;
    expect(m.hadText).toBe(true);
    expect(m.text).toContain("nightly pipeline");
    expect(db.query("SELECT text_from AS f FROM postings WHERE id = ?").get(id)).toEqual({ f: "detail" });
  });

  test("ten postings of one company share one detail call where the call is the same (workable)", async () => {
    const http = fakeHttp({ "widget/accounts/acme": fixtures["workable-details"] });
    const { db, call, confirm, wait } = setup({ http });
    await confirm();
    seed(db, { feed: "workable", feedId: "AB12CD", source: "acme", title: "Analytics Engineer", prescore: 88 });
    seed(db, { feed: "workable", feedId: "ZZ99ZZ", source: "acme", title: "Office Manager Data Engineer", prescore: 80 });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(http.seen).toHaveLength(1);
  });

  test("text from the list call is used as it is: no detail call", async () => {
    const http = fakeHttp(detailRoutes);
    const { db, call, confirm, wait } = setup({ http });
    await confirm();
    seed(db, { feed: "greenhouse", feedId: "5001", source: "acme", title: "Data Engineer", text: "Already here." });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(http.seen).toEqual([]);
  });

  test("a detail call that fails: the posting is scored on title, company and place, and marked so", async () => {
    const http = fakeHttp({});
    const { db, call, confirm, wait, runs } = setup({ http });
    await confirm();
    const id = seed(db, { feed: "greenhouse", feedId: "5001", source: "acme", title: "Data Engineer", company: "Acme" });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(runs.started[0]?.input.posting).toEqual({ id: String(id), title: "Data Engineer", company: "Acme", place: "Brno", text: "" });
    const m = (await call("GET", `/api/matches/${id}`)).body.match;
    expect(m).toMatchObject({ hadText: false, text: "" });
    expect(db.query("SELECT text_from AS f FROM postings WHERE id = ?").get(id)).toEqual({ f: "none" });
  });

  test("a feed with no detail call and no text, or a server with no http, scores on the title", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    const id = seed(db, { feed: "greenhouse", feedId: "5001", source: "acme", title: "Data Engineer" });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(runs.started[0]?.input.posting.text).toBe("");
    expect((await call("GET", `/api/matches/${id}`)).body.match.hadText).toBe(false);
  });

  test("text is shown as text: what the page gets has no markup left", async () => {
    const { db, call, confirm, wait } = setup({ http: fakeHttp({ "boards/acme/jobs/5001": fixtures["greenhouse-detail"] }) });
    await confirm();
    const id = seed(db, { feed: "greenhouse", feedId: "5001", source: "acme", title: "Data Engineer" });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect((await call("GET", `/api/matches/${id}`)).body.match.text).not.toMatch(/<|script|alert/);
  });
});

describe("a changed profile", () => {
  test("old scores stay, marked stale, and can be scored again; a save with no change keeps them fresh", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    const id = seed(db, { title: "Data Engineer", text: "x" });
    await call("POST", "/api/matches/score", {});
    await wait();
    expect((await call("GET", "/api/matches")).body.matches[0]).toMatchObject({ posting: id, stale: false });
    await confirm();
    expect((await call("GET", "/api/matches")).body.matches[0].stale).toBe(false);
    expect((await call("GET", "/api/matches")).body.counts.waiting).toBe(0);

    await confirm({ ...PROFILE, skills: ["SQL", "Python", "Kafka"] });
    const list = await call("GET", "/api/matches");
    expect(list.body.matches[0]).toMatchObject({ posting: id, stale: true });
    expect(list.body.counts.stale).toBe(1);
    expect(list.body.candidates.map((c: any) => c.posting)).toEqual([id]);
    expect(list.body.candidates[0].stale).toBe(true);

    await call("POST", "/api/matches/score", {});
    await wait();
    expect(runs.started).toHaveLength(2);
    expect(runs.started[1]?.input.profile.skills).toEqual(["SQL", "Python", "Kafka"]);
    const again = await call("GET", "/api/matches");
    expect(again.body.matches[0].stale).toBe(false);
    expect(again.body.matches).toHaveLength(1);
  });

  test("one stale match can be scored again by its id, even out of the batch's top", async () => {
    const { db, call, confirm, wait, runs } = setup();
    await confirm();
    const low = seed(db, { title: "Software Engineer", prescore: 62, text: "x" });
    await call("POST", "/api/matches/score", { posting: low });
    await wait();
    await confirm({ ...PROFILE, years: 7 });
    for (let i = 0; i < 3; i++) seed(db, { title: `Data Engineer ${i}`, prescore: 90, text: "x" });
    await call("POST", "/api/matches/score", { posting: low });
    await wait();
    expect(runs.started.map((s) => Number(s.input.posting.id))).toEqual([low, low]);
  });
});

describe("the actions", () => {
  async function scored(n = 3, scores: number[] = []) {
    const s = setup();
    await s.confirm();
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(seed(s.db, { title: `Data Engineer ${i}`, prescore: 90 - i, text: "x" }));
      if (scores[i] !== undefined) s.runs.scores.set(ids[i]!, scores[i]!);
    }
    await s.call("POST", "/api/matches/score", { limit: n });
    await s.wait();
    return { ...s, ids };
  }

  test("the list is ordered by score and filters by verdict", async () => {
    const { call, ids } = await scored(3, [55, 85, 20]);
    const all = (await call("GET", "/api/matches")).body;
    const scores = all.matches.map((m: any) => m.score);
    expect(scores).toEqual([...scores].sort((a: number, b: number) => b - a));
    expect(all.counts.all).toBe(3);
    expect(scores).toEqual([85, 55, 20]);
    expect(all.counts).toMatchObject({ strong: 1, maybe: 1, skip: 1, dismissed: 0 });
    expect((await call("GET", "/api/matches?verdict=maybe")).body.matches.map((m: any) => m.posting)).toEqual([ids[0]]);
    expect((await call("GET", "/api/matches?verdict=skip")).body.matches.map((m: any) => m.posting)).toEqual([ids[2]]);
  });

  test("scope: a match outside the person's chosen scope is not in the list", async () => {
    const { db, call, ids } = await scored(2);
    db.query("UPDATE postings SET scope_class = 'world' WHERE id = ?").run(ids[0]!);
    expect((await call("GET", "/api/matches?scope=near")).body.matches.map((m: any) => m.posting)).toEqual([ids[1]]);
    expect((await call("GET", "/api/matches?scope=anywhere")).body.matches).toHaveLength(2);
  });

  test("To pipeline: a card at saved, the match leaves the list", async () => {
    const { call, ids } = await scored(2);
    const moved = await call("POST", `/api/matches/${ids[0]}/pipeline`);
    expect(moved.status).toBe(200);
    const board = (await call("GET", "/api/applications")).body;
    expect(board.applications).toHaveLength(1);
    expect(board.applications[0]).toMatchObject({ posting: ids[0], stage: "saved" });
    expect((await call("GET", "/api/matches")).body.matches.map((m: any) => m.posting)).toEqual([ids[1]]);
    // twice is not an error and not two cards
    expect((await call("POST", `/api/matches/${ids[0]}/pipeline`)).status).toBe(200);
    expect((await call("GET", "/api/applications")).body.applications).toHaveLength(1);
    expect((await call("POST", "/api/matches/999/pipeline")).status).toBe(404);
  });

  test("Not for me hides a match, the dismissed filter shows it, and it can be brought back", async () => {
    const { call, ids } = await scored(2);
    await call("POST", `/api/matches/${ids[0]}/dismiss`);
    const list = (await call("GET", "/api/matches")).body;
    expect(list.matches.map((m: any) => m.posting)).toEqual([ids[1]]);
    expect(list.counts.dismissed).toBe(1);
    const shown = (await call("GET", "/api/matches?show=dismissed")).body.matches;
    expect(shown.map((m: any) => m.posting)).toEqual([ids[0]]);
    await call("POST", `/api/matches/${ids[0]}/restore`);
    expect((await call("GET", "/api/matches")).body.matches).toHaveLength(2);
    expect((await call("POST", "/api/matches/999/dismiss")).status).toBe(404);
  });

  test("a dismissed posting is not scored again, a moved one neither", async () => {
    const { call, confirm, ids, runs, wait } = await scored(2);
    await call("POST", `/api/matches/${ids[0]}/dismiss`);
    await call("POST", `/api/matches/${ids[1]}/pipeline`);
    await confirm({ ...PROFILE, years: 9 });
    expect((await call("GET", "/api/matches")).body.counts.waiting).toBe(0);
    await call("POST", "/api/matches/score", {});
    await wait();
    expect(runs.started).toHaveLength(2);
  });

  test("NEEDS YOU does not count strong matches: an unopened one has a blue dot in the list instead", async () => {
    const { call } = await scored(3, [85, 75, 50]);
    expect((await call("GET", "/api/stats")).body.needsYou).toBe(0);
  });

  test("a score is unseen until the match is opened and marked; the list carries golem's first reason", async () => {
    const { call, ids: all, db } = await scored(2, [85, 75]);
    const ids = all as [number, number];
    const list = (await call("GET", "/api/matches")).body.matches;
    expect(list.map((m: any) => m.seen)).toEqual([false, false]);
    expect(list[0].firstReason).toBe("Uses the tools you list");
    // A read alone changes nothing; the page marks the match when the drawer opens.
    expect((await call("GET", `/api/matches/${ids[0]}`)).body.match.seen).toBe(false);
    expect((await call("POST", `/api/matches/${ids[0]}/seen`)).body).toEqual({ ok: true });
    const after = (await call("GET", "/api/matches")).body.matches;
    expect(after.find((m: any) => m.posting === ids[0]).seen).toBe(true);
    expect(after.find((m: any) => m.posting === ids[1]).seen).toBe(false);
    const first = db.query("SELECT seen_at FROM matches WHERE posting = ?").get(ids[0]) as { seen_at: string };
    await call("POST", `/api/matches/${ids[0]}/seen`);
    expect((db.query("SELECT seen_at FROM matches WHERE posting = ?").get(ids[0]) as { seen_at: string }).seen_at).toBe(first.seen_at);
    expect((await call("POST", "/api/matches/99999/seen")).status).toBe(404);
  });

  test("a match whose ad the feed closed still opens, marked adClosed", async () => {
    const { call, ids: all, db } = await scored(1, [85]);
    const ids = all as [number];
    expect((await call("GET", `/api/matches/${ids[0]}`)).body.match.adClosed).toBe(false);
    db.query("UPDATE postings SET closed_at = '2026-11-30T00:00:00Z' WHERE id = ?").run(ids[0]);
    expect((await call("GET", `/api/matches/${ids[0]}`)).body.match).toMatchObject({ adClosed: true, title: "Data Engineer 0" });
    expect((await call("GET", "/api/matches")).body.matches).toEqual([]);
  });
});

describe("without golem", () => {
  test("the list says so and still shows the candidates with their pre-score; scoring answers 503", async () => {
    const { db, call, confirm } = setup({ runs: null });
    await confirm();
    seed(db, { title: "Data Engineer", prescore: 88 });
    const list = await call("GET", "/api/matches");
    expect(list.status).toBe(200);
    expect(list.body.golem.available).toBe(false);
    expect(list.body.golem.reason).toContain("without golem");
    expect(list.body.candidates).toHaveLength(1);
    expect(list.body.candidates[0].prescore).toBe(88);
    const r = await call("POST", "/api/matches/score", {});
    expect(r.status).toBe(503);
    expect(r.body.golem).toBe(false);
    expect(r.body.error).toContain("without golem");
    expect((await call("GET", "/api/matches")).body.matches).toEqual([]);
  });

  test("a golem that is there is reported so", async () => {
    const { call } = setup();
    expect((await call("GET", "/api/matches")).body.golem).toEqual({ available: true, reason: null, researcher: "unknown" });
  });
});

describe("how fresh a match is", () => {
  const score = (db: Database, posting: number, n: number) =>
    db.query("INSERT INTO matches (person, posting, score, verdict, profile_version, scored_at) VALUES (1, ?, ?, 'strong', (SELECT profile_version FROM people WHERE id = 1), '2026-12-01T00:00:00Z')").run(posting, n);

  test("an ad first seen today is new today, and the list can be sorted by age", async () => {
    const s = setup();
    await s.confirm();
    const old = seed(s.db, { title: "Old", firstSeen: "2026-11-20T10:00:00Z" });
    const newer = seed(s.db, { title: "Newer", firstSeen: "2026-11-30T10:00:00Z" });
    const today = seed(s.db, { title: "Today", firstSeen: "2026-12-01T07:00:00Z" });
    score(s.db, old, 90);
    score(s.db, newer, 80);
    score(s.db, today, 70);
    const byScore = (await s.call("GET", "/api/matches")).body.matches;
    expect(byScore.map((m: any) => m.title)).toEqual(["Old", "Newer", "Today"]);
    expect(byScore.map((m: any) => m.newToday)).toEqual([false, false, true]);
    expect(byScore[2].firstSeen).toBe("2026-12-01T07:00:00Z");
    const byAge = (await s.call("GET", "/api/matches?sort=new")).body.matches;
    expect(byAge.map((m: any) => m.title)).toEqual(["Today", "Newer", "Old"]);
    expect((await s.call("GET", "/api/matches?sort=nonsense")).body.matches.map((m: any) => m.title)).toEqual(["Old", "Newer", "Today"]);
  });

  test("a closed ad leaves Matches and the night's candidates", async () => {
    const s = setup();
    await s.confirm();
    const open = seed(s.db, { title: "Open" });
    const gone = seed(s.db, { title: "Gone" });
    score(s.db, open, 80);
    score(s.db, gone, 85);
    expect((await s.call("GET", "/api/matches")).body.matches.map((m: any) => m.title)).toEqual(["Gone", "Open"]);
    s.db.query("UPDATE postings SET closed_at = '2026-12-01T00:00:00Z' WHERE id = ?").run(gone);
    const after = (await s.call("GET", "/api/matches")).body;
    expect(after.matches.map((m: any) => m.title)).toEqual(["Open"]);
    expect(after.counts.all).toBe(1);
  });
});
