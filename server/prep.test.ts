/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { NightShift } from "./night.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { ENDED, type GolemRuns, type RunEvent, type RunState, type WorkflowName } from "./golem/types.ts";
import { floorForms, scrub } from "./privacy.ts";
import { PrepBuilder, readContent, readyOf } from "./prep.ts";
import type { Adapter, Http } from "./feeds/types.ts";

/** Local time, so the tests mean the same in every time zone. */
const at = (day: number, h = 9) => new Date(2026, 11, day, h, 0, 0, 0);

const EMAIL = "alex.sample@example.test";
const PHONE = "+420 601 234 567";
const HOME = "Exampleton";
const FLOOR = 87431;
const PLACE = "Zámecká 12, Sampleburg";
const CV = `Alex Sample | ${EMAIL} | ${PHONE}
Hlavní 12, 602 00 ${HOME}
Summary
Data engineer with six years of SQL and Python. Lives in ${HOME}; wants ${FLOOR} a month at least.
Built nightly pipelines at Foo Corp and moved 40 jobs off cron.
`;
const PROFILE = { roles: ["data engineer"], skills: ["SQL", "Python"], years: 6, languages: ["English"], wishes: [`remote, not ${HOME}`], avoid: ["on-call"] };

const FINDINGS = "[1] https://birchfield.example/about - About (2026-09-14): booking software.\n[2] https://birchfield.example/hiring - How we hire: a live SQL round.";
const WRITTEN = {
  status: "complete",
  missing: [],
  research: FINDINGS,
  facts: [{ text: "Booking software, about 60 people.", sources: [1] }],
  sources: [
    { n: 1, url: "https://birchfield.example/about", title: "About", date: "2026-09-14" },
    { n: 2, url: "https://birchfield.example/hiring", title: "How we hire", date: "" },
    { n: 3, url: "javascript:alert(1)", title: "Bad", date: "" },
  ],
  process: [
    { name: "Technical", detail: "A live SQL round.", origin: "their page", sources: [2] },
    { name: "Recruiter call", detail: "Friendly.", origin: "your notes", sources: [] },
  ],
  questions: [
    { text: "Write a query for late bookings.", rank: 1, why: [{ kind: "posting", text: "SQL every day", sources: [] }] },
    { text: "Design the pipeline from events to tables.", rank: 2, why: [{ kind: "gap", text: "streaming", sources: [] }, { kind: "blog", text: "their Airflow post", sources: [1] }] },
    { text: "Tell us about a pipeline you made boring.", rank: 3, why: [{ kind: "values", text: "boring is a feature", sources: [1] }] },
  ],
  gaps: [{ gap: "Streaming is a plus", say: "I have not run Kafka.", study: ["Kafka intro"], ask_back: "Why streaming now?" }],
  ask_them: ["Does the team grow with the new market?"],
  money: [{ kind: "posting", text: "CZK 110,000-140,000 a month", source: null }, { kind: "public", text: "CZK 95,000-135,000", source: 1 }],
};
const STORIES_OUT = {
  stories: [{ ref: "n1", title: "The Airflow move", situation: "Jobs failed weekly.", task: "Make them dependable.", action: "Moved them to Airflow.", result: "Failures became rare.", number: "40 jobs" }],
  asks: [
    { ask: "owning a pipeline", story: "n1", note: "" },
    { ask: "streaming", story: null, note: "nothing in the CV" },
  ],
};
const THANKS = { subject: "Thank you", body: "Thank you for the SQL round." };

/** A GolemRuns for the prep workflows: every run ends at once with what the test scripted, or waits for `release`. Never a model. */
class PrepRuns implements GolemRuns {
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { id: string; name: WorkflowName; input: any; user: string }[] = [];
  outputs: Record<string, unknown | ((input: any) => unknown)> = { prep_pack: WRITTEN, draft_stories: STORIES_OUT, thank_you: THANKS };
  failing = new Map<string, string>();
  startError: Error | null = null;
  hold = false;
  canceled: string[] = [];
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;
  private states = new Map<string, RunState>();
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, name, input, user: who.user });
    this.states.set(id, "working");
    if (this.hold && !this.gate) this.gate = new Promise((r) => (this.open = r));
    return id;
  }
  release() {
    this.hold = false;
    this.open?.();
    this.gate = null;
  }
  of(name: WorkflowName) {
    return this.started.filter((s) => s.name === name);
  }
  async status(id: string) {
    return { id, state: this.states.get(id) ?? "working", error: null, reviews: [] };
  }
  async output(id: string) {
    const run = this.started.find((s) => s.id === id)!;
    const out = this.outputs[run.name];
    return typeof out === "function" ? out(run.input) : out;
  }
  async *events(id: string): AsyncGenerator<RunEvent> {
    const run = this.started.find((s) => s.id === id)!;
    yield { kind: "step", key: "write", title: "Write the pack", status: "done" };
    if (this.gate) await this.gate;
    if (this.canceled.includes(id)) {
      yield { kind: "state", state: "canceled", error: null };
      return;
    }
    const failure = this.failing.get(run.name);
    yield failure ? { kind: "state", state: "failed", error: failure } : { kind: "state", state: "completed", error: null };
  }
  async cancel(id: string) {
    this.canceled.push(id);
    this.release();
    return true;
  }
  async answer() {}
}
void ENDED;

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });
const AWAY: GolemHub = { get: () => Promise.reject(new GolemUnavailable("golem is not running here")) };

function setup(o: { hub?: GolemHub; start?: Date } = {}) {
  const db = openDb(":memory:");
  const clock = { t: o.start ?? at(1) };
  const runs = new PrepRuns();
  const app = createApp(db, "/nonexistent-web-dir", { now: () => new Date(clock.t), golem: o.hub ?? hubOf(runs) });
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
  db.query("INSERT INTO people (id, name, home_place, cv, profile, confirmed_at, salary_floor) VALUES (1, '', ?, ?, ?, '2026-11-01T00:00:00Z', ?)").run(`${HOME}, Czechia`, CV, JSON.stringify(PROFILE), FLOOR);
  let n = 0;
  const card = async (o2: { company?: string; stage?: string; gaps?: string[] } = {}) => {
    n++;
    const posting = Number(
      db
        .query(`INSERT INTO postings (feed, feed_id, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen) VALUES ('remotive', ?, ?, 'Senior Data Engineer', ?, 'Brno', 'near', 88, 'Own the nightly pipeline. SQL every day. Streaming is a plus.', '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z')`)
        .run(`f${n}`, o2.company ?? "Birchfield", `https://jobs.example.test/p/${n}`).lastInsertRowid,
    );
    db.query("INSERT INTO matches (person, posting, score, verdict, reasons, gaps, profile_version, scored_at) VALUES (1, ?, 82, 'strong', ?, ?, 1, '2026-11-30T00:00:00Z')").run(posting, JSON.stringify(["Uses SQL and Python"]), JSON.stringify(o2.gaps ?? ["Streaming (Kafka) is a plus"]));
    const made = await call("POST", "/api/applications", { posting, stage: o2.stage ?? "applied" });
    const id = (made.body.applications.find((a: any) => a.posting === posting) as any).id as number;
    return { posting, id };
  };
  const interview = (id: number, extra: Record<string, unknown> = {}) =>
    call("PATCH", `/api/applications/${id}`, { interviewDate: "2026-12-03", interviewTime: "10:00", interviewMinutes: 60, interviewRound: 2, interviewRounds: 3, interviewKind: "technical", interviewPlace: PLACE, ...extra });
  const settle = async () => {
    await app.prep.idle();
    await app.debriefs.idle();
    await app.drafter.idle();
  };
  return { db, clock, runs, app, call, card, interview, settle };
}

const allInputs = (runs: PrepRuns): string[] => runs.started.map((s) => JSON.stringify(s.input));

describe("the card's interview", () => {
  test("holds the date, time, length, round, kind and place, and refuses nonsense", async () => {
    const { call, card, interview, runs } = setup();
    runs.hold = true;
    const { id } = await card();
    expect((await call("GET", "/api/applications")).body.applications[0].interview).toBeNull();
    const set = await interview(id);
    expect(set.status).toBe(200);
    expect(set.body.applications[0].interview).toEqual({ date: "2026-12-03", time: "10:00", minutes: 60, round: 2, rounds: 3, kind: "technical", place: PLACE });
    for (const bad of [{ interviewDate: "3 Dec" }, { interviewTime: "25:00" }, { interviewMinutes: 2 }, { interviewRound: 0 }, { interviewRound: 4 }, { interviewKind: 5 }]) {
      expect((await interview(id, bad)).status).toBe(400);
    }
    const cleared = await call("PATCH", `/api/applications/${id}`, { interviewDate: "", interviewTime: null, interviewMinutes: null, interviewRound: null, interviewRounds: null, interviewKind: "", interviewPlace: "" });
    expect(cleared.body.applications[0].interview).toBeNull();
  });
});

describe("a date starts the pack", () => {
  test("setting the date starts prep_pack at once without waiting for golem, and the board shows the pack", async () => {
    const { call, card, interview, runs, settle } = setup();
    runs.hold = true;
    const { id } = await card();
    const set = await interview(id);
    expect(set.status).toBe(200);
    const pack = set.body.applications[0].pack;
    expect(pack.status).toBe("building");
    await Bun.sleep(10);
    expect(runs.of("prep_pack")).toHaveLength(1);
    const input = runs.of("prep_pack")[0]!.input;
    expect(input.mode).toBe("posting");
    expect(input.posting).toMatchObject({ title: "Senior Data Engineer", company: "Birchfield" });
    expect(input.match).toEqual({ reasons: ["Uses SQL and Python"], gaps: ["Streaming (Kafka) is a plus"] });
    expect(input.round).toEqual({ number: 2, total: 3, kind: "technical", minutes: 60 });
    expect(input.research).toBe("");
    expect(runs.of("prep_pack")[0]!.user).toBe("person-1");
    runs.release();
    await settle();
    const view = (await call("GET", `/api/prep/packs/${pack.id}`)).body.pack;
    expect(view.status).toBe("ready");
    expect(view.title).toBe("Senior Data Engineer");
    expect(view.round).toBe(2);
    expect(view.daysTo).toBe(2);
    expect(view.facts).toEqual([{ text: "Booking software, about 60 people.", sources: [1] }]);
    expect(view.sources.map((s: any) => s.n)).toEqual([1, 2]); // the javascript: address is not kept
    expect(view.questions.map((q: any) => [q.rank, q.practised, q.state])).toEqual([[1, 0, "new"], [2, 0, "new"], [3, 0, "new"]]);
    expect(view.gaps).toEqual([{ gap: "Streaming is a plus", say: "I have not run Kafka.", study: ["Kafka intro"], askBack: "Why streaming now?", done: false }]);
    expect(view.askThem).toEqual(["Does the team grow with the new market?"]);
    expect(view.money.lines.map((l: any) => l.kind)).toEqual(["posting", "public"]);
    expect(view.steps.map((s: any) => s.key)).toContain("stories");
  });

  test("the same date again does not build again; a new date refreshes with the earlier research; a new round makes a second pack", async () => {
    const { call, card, interview, runs, settle } = setup();
    const { id } = await card();
    await interview(id);
    await settle();
    await interview(id, { interviewTime: "11:00" });
    await settle();
    expect(runs.of("prep_pack")).toHaveLength(1);
    await interview(id, { interviewDate: "2026-12-04" });
    await settle();
    expect(runs.of("prep_pack")).toHaveLength(2);
    expect(runs.of("prep_pack")[1]!.input.research).toBe(FINDINGS);
    await interview(id, { interviewRound: 3 });
    await settle();
    expect(runs.of("prep_pack")).toHaveLength(3);
    expect(runs.of("prep_pack")[2]!.input.round.number).toBe(3);
    const list = (await call("GET", "/api/prep")).body;
    expect(list.upcoming).toHaveLength(1);
    expect(list.upcoming[0].pack.status).toBe("ready");
    expect((await call("GET", "/api/applications")).body.applications[0].pack.id).not.toBe(1);
  });

  test("with golem away the edit still works and the pack waits, then is built on request", async () => {
    const away = setup({ hub: AWAY });
    const { id } = await away.card();
    const set = await away.interview(id);
    expect(set.status).toBe(200);
    await away.settle();
    const pack = (await away.call("GET", `/api/prep/packs/${set.body.applications[0].pack.id}`)).body.pack;
    expect(pack.status).toBe("waiting");
    expect(pack.error).toBe("golem is not running here");
    const asked = await away.call("POST", "/api/prep/packs", { application: id });
    expect(asked.status).toBe(200);
    expect(asked.body.pack.status).toBe("waiting");
    expect(asked.body.golem).toEqual({ available: false, reason: "golem is not running here", researcher: "unknown" });
    // golem comes back
    const back = setup();
    const c = await back.card();
    await back.interview(c.id, { interviewDate: "" });
    const made = await back.call("POST", "/api/prep/packs", { application: c.id });
    expect([200, 202]).toContain(made.status);
    await back.settle();
    expect((await back.call("GET", `/api/prep/packs/${made.body.pack.id}`)).body.pack.status).toBe("ready");
  });

  test("a failed run keeps the earlier pack and says why; a run golem will not start is a failure, not a wait", async () => {
    const { call, card, interview, runs, settle } = setup();
    const { id } = await card();
    const made = (await interview(id)).body.applications[0].pack.id;
    await settle();
    runs.failing.set("prep_pack", "the writer's pack does not fit the schema");
    const again = await call("POST", `/api/prep/packs/${made}/refresh`, {});
    await settle();
    expect(again.status).toBe(202);
    const pack = (await call("GET", `/api/prep/packs/${made}`)).body.pack;
    expect(pack.status).toBe("failed");
    expect(pack.error).toBe("the writer's pack does not fit the schema");
    expect(pack.facts).toHaveLength(1); // the earlier pack is still there
    runs.failing.clear();
    runs.startError = new Error("the daemon said no");
    await call("POST", `/api/prep/packs/${made}/refresh`, {});
    await settle();
    expect((await call("GET", `/api/prep/packs/${made}`)).body.pack.error).toBe("golem did not start the run: the daemon said no");
  });

  test("a pack can be canceled while it builds", async () => {
    const { call, card, interview, runs, settle } = setup();
    runs.hold = true;
    const { id } = await card();
    const made = (await interview(id)).body.applications[0].pack.id;
    await Bun.sleep(10);
    expect((await call("POST", `/api/prep/packs/${made}/cancel`)).body).toEqual({ canceled: true });
    await settle();
    expect((await call("GET", `/api/prep/packs/${made}`)).body.pack.status).toBe("canceled");
    expect((await call("POST", `/api/prep/packs/${made}/cancel`)).body).toEqual({ canceled: false });
  });
});

describe("privacy", () => {
  test("the floor, the home town, the contact details and the interview's place are in no input to golem", async () => {
    const { call, card, interview, runs, settle, db } = setup();
    const { id, posting } = await card();
    await call("PATCH", `/api/applications/${id}`, { note: "x" });
    db.query("UPDATE matches SET reasons = ?, gaps = ? WHERE posting = ?").run(JSON.stringify([`Close to ${HOME}`]), JSON.stringify([`Wants ${FLOOR} but the pay is lower, write to ${EMAIL}`]), posting);
    await interview(id);
    await settle();
    const pack = (await call("GET", "/api/applications")).body.applications[0].pack.id;
    await call("PATCH", `/api/prep/packs/${pack}`, { notes: `A friend says ${FLOOR} is fair; call ${PHONE}; the office is in ${HOME}. Mail ${EMAIL}` });
    await call("POST", "/api/stories", { title: `The ${HOME} move`, result: `Saved ${FLOOR} hours`, number: "40" });
    await call("POST", "/api/prep/debriefs", { application: id, body: `They paid ${FLOOR}? I live in ${HOME}. Reach me at ${EMAIL}`, questions: [`Do you live in ${HOME}?`] });
    await call("POST", `/api/prep/packs/${pack}/refresh`, {});
    await call("POST", "/api/stories/draft");
    await call("POST", "/api/prep/packs", { usual: true });
    await settle();
    const names = new Set(runs.started.map((s) => s.name));
    expect([...names].sort()).toEqual(["draft_stories", "prep_pack", "thank_you"]);
    expect(runs.started.length).toBeGreaterThanOrEqual(6);
    const sent = allInputs(runs).join("\n");
    for (const form of floorForms(FLOOR)) expect(sent).not.toContain(form);
    for (const secret of [HOME, EMAIL, PHONE, "601 234", "Hlavní", PLACE, "Zámecká", "Sampleburg", "602 00", "alex.sample"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("[removed]");
    // and nothing else of the person's table: no key named like the floor or the place
    expect(sent).not.toMatch(/salary|floor|home_place|"place"/i);
  });

  test("scrub takes out the floor in the ways it is written, the town alone and as typed, and keeps other numbers", () => {
    const s = { home: "Brno, Czechia", floor: 90000 };
    expect(scrub("90000, 90,000, 90 000, 90.000 and 90k a month in Brno, Czechia and brno", s)).toBe("[removed], [removed], [removed], [removed] and [removed] a month in [removed] and [removed]");
    expect(scrub("900000 and 9000 and Brnoslav", s)).toBe("900000 and 9000 and Brnoslav");
    expect(floorForms(500)).toEqual([]);
    expect(scrub("nothing to hide", { home: "", floor: null })).toBe("nothing to hide");
  });

  test("the floor is the person's: it is set with a setting, never part of a pack, a print or the list of cards", async () => {
    const { call, card, interview, settle } = setup();
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    expect((await call("PUT", "/api/prep/settings", { floor: "lots" })).status).toBe(400);
    expect((await call("PUT", "/api/prep/settings", { cap: 11 })).status).toBe(400);
    expect((await call("PUT", "/api/prep/settings", { floor: 91000, cap: 3 })).body.settings).toEqual({ floor: 91000, floorSet: true, cap: 3 });
    const everything = [(await call("GET", `/api/prep/packs/${pack}`)).text, (await call("GET", `/api/prep/packs/${pack}/print`)).text, (await call("GET", "/api/applications")).text].join("\n");
    expect(everything).not.toContain("91000");
    expect((await call("PUT", "/api/prep/settings", { floor: null })).body.settings.floorSet).toBe(false);
  });
});

describe("the pack's parts and the Ready bar", () => {
  test("a pack that is just built is ready where golem filled it, and the bar counts what the person does", async () => {
    const { call, card, interview, settle, db } = setup();
    db.query("UPDATE people SET salary_floor = NULL WHERE id = 1").run();
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    let view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    const bar = () => Object.fromEntries(view.ready.items.map((i: any) => [i.key, [i.state, i.label]]));
    expect(bar()).toEqual({
      company: ["ok", "company read"],
      process: ["ok", "the process"],
      questions: ["no", "0 of 3 questions practised"],
      stories: ["half", "stories cover 1 of 2 asks"],
      gaps: ["no", "0 of 1 gaps prepared"],
      ask: ["ok", "questions for them"],
      money: ["no", "your number"],
    });
    const first = view.questions[0].id;
    view = (await call("POST", `/api/prep/questions/${first}/practise`, { state: "strong" })).body.pack;
    expect(view.questions[0]).toMatchObject({ practised: 1, state: "strong" });
    view = (await call("POST", `/api/prep/questions/${view.questions[1].id}/practise`, {})).body.pack;
    expect(view.questions[1]).toMatchObject({ practised: 1, state: "thin" });
    expect(bar()["questions"]).toEqual(["half", "2 of 3 questions practised"]);
    view = (await call("PATCH", `/api/prep/questions/${view.questions[2].id}`, { practised: 2, state: "ok" })).body.pack;
    expect(bar()["questions"]).toEqual(["ok", "3 of 3 questions practised"]);
    expect((await call("PATCH", `/api/prep/questions/${first}`, { state: "great" })).status).toBe(400);
    expect((await call("PATCH", `/api/prep/questions/${first}`, { practised: -1 })).status).toBe(400);
    view = (await call("PATCH", `/api/prep/packs/${pack}`, { gapsDone: ["Streaming is a plus"] })).body.pack;
    expect(bar()["gaps"]).toEqual(["ok", "1 of 1 gaps prepared"]);
    expect((await call("PATCH", `/api/prep/packs/${pack}`, { gapsDone: ["something else"] })).status).toBe(400);
    await call("PUT", "/api/prep/settings", { floor: 90000 });
    view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(bar()["money"]).toEqual(["ok", "your number"]);
    expect(view.ready.items.every((i: any) => i.state !== "no")).toBe(true);
    expect(view.ready.percent).toBe(Math.round((100 * 6.5) / 7));
  });

  test("the person's own questions, notes and ticks survive a refresh, and practice stays with a question of the same text", async () => {
    const { call, card, interview, runs, settle } = setup();
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    let view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    await call("POST", `/api/prep/questions/${view.questions[0].id}/practise`, { state: "strong" });
    await call("PATCH", `/api/prep/packs/${pack}`, { notes: "A friend: SQL on a shared doc.", gapsDone: ["Streaming is a plus"] });
    expect((await call("POST", `/api/prep/packs/${pack}/questions`, { text: "What would you do on day one?" })).status).toBe(201);
    expect((await call("POST", `/api/prep/packs/${pack}/questions`, { text: " " })).status).toBe(400);
    runs.outputs["prep_pack"] = {
      ...WRITTEN,
      questions: [
        { text: "A brand new question", rank: 1, why: [{ kind: "posting", text: "x", sources: [] }] },
        { text: "write a query for LATE bookings.", rank: 2, why: [{ kind: "posting", text: "x", sources: [] }] },
      ],
    };
    const refreshed = await call("POST", `/api/prep/packs/${pack}/refresh`, { reuseResearch: true });
    await settle();
    expect(refreshed.status).toBe(202);
    expect(runs.of("prep_pack").at(-1)!.input.research).toBe(FINDINGS);
    expect(runs.of("prep_pack").at(-1)!.input.notes).toBe("A friend: SQL on a shared doc.");
    view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.questions.map((q: any) => [q.text, q.addedBy, q.practised, q.state])).toEqual([
      ["A brand new question", "golem", 0, "new"],
      ["write a query for LATE bookings.", "golem", 1, "strong"],
      ["What would you do on day one?", "you", 0, "new"],
    ]);
    expect(view.notes).toBe("A friend: SQL on a shared doc.");
    expect(view.gaps[0].done).toBe(true);
    // practice goes with the same text (case and spaces aside)
    runs.outputs["prep_pack"] = { ...WRITTEN, questions: [{ text: "Write a query for  late bookings.", rank: 1, why: [{ kind: "posting", text: "x", sources: [] }] }] };
    await call("POST", `/api/prep/questions/${view.questions[1].id}/practise`, { state: "ok" });
    await call("POST", `/api/prep/packs/${pack}/refresh`, {});
    await settle();
    view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.questions[0]).toMatchObject({ practised: 2, state: "ok" });
    // golem's questions cannot be deleted, the person's can
    expect((await call("DELETE", `/api/prep/questions/${view.questions[0].id}`)).status).toBe(409);
    expect((await call("DELETE", `/api/prep/questions/${view.questions[1].id}`)).body.pack.questions).toHaveLength(1);
  });

  test("a pack missing its research says so, and the bar says the company is not read", async () => {
    const { call, card, interview, runs, settle } = setup();
    runs.outputs["prep_pack"] = { ...WRITTEN, status: "partial", missing: [{ part: "research", reason: "the search tool is down" }], research: "", facts: [], sources: [], process: [WRITTEN.process[1]], money: [WRITTEN.money[0]], questions: [WRITTEN.questions[0]] };
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    const view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.status).toBe("ready");
    expect(view.missing).toEqual([{ part: "research", reason: "the search tool is down", kind: "failed" }]);
    expect(view.ready.items.find((i: any) => i.key === "company")).toMatchObject({ state: "no", label: "company not read" });
  });

  test("a pack whose research golem's researcher was refused says why in plain words, and the golem state remembers it", async () => {
    const { call, card, interview, runs, settle } = setup();
    runs.outputs["prep_pack"] = { ...WRITTEN, status: "partial", missing: [{ part: "research", reason: "a helper cannot ask for approval: this call needs it", kind: "refused" }], research: "", facts: [], sources: [], process: [WRITTEN.process[1]], money: [WRITTEN.money[0]], questions: [WRITTEN.questions[0]] };
    const { id } = await card();
    expect((await call("GET", "/api/health")).body).toEqual({ ok: true, researcher: "unknown" });
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    const got = await call("GET", `/api/prep/packs/${pack}`);
    expect(got.body.pack.missing).toEqual([{ part: "research", reason: "golem's researcher may not use the web: allow web_search and web_fetch in golem", kind: "refused" }]);
    expect((await call("GET", "/api/prep")).body.golem.researcher).toBe("refused");
    expect((await call("GET", "/api/health")).body).toEqual({ ok: true, researcher: "refused" });
    // A pack the researcher did read says "ok" again.
    runs.outputs["prep_pack"] = WRITTEN;
    await call("POST", `/api/prep/packs/${pack}/refresh`, {});
    await settle();
    expect((await call("GET", "/api/health")).body.researcher).toBe("ok");
  });

  test("readContent keeps text and numbers only and drops what a source list cannot back", () => {
    expect(readContent("nonsense")).toBeNull();
    const c = readContent({ ...WRITTEN, facts: [{ text: "x", sources: [1, 9] }, { text: "", sources: [1] }], money: [{ kind: "public", text: "a figure", source: 9 }, { kind: "posting", text: "a range", source: null }] })!;
    expect(c.facts).toEqual([{ text: "x", sources: [1] }]);
    expect(c.money).toEqual([{ kind: "posting", text: "a range", source: null }]);
    expect(readyOf("posting", c, [], [], 0, false, []).items.find((i) => i.key === "gaps")!.label).toBe("0 of 1 gaps prepared");
  });
});

describe("stories", () => {
  test("the bank is the person's: add, edit, delete, and golem drafts into it without repeating a title", async () => {
    const { call, runs, settle } = setup();
    expect((await call("POST", "/api/stories", { situation: "x" })).status).toBe(400);
    const own = (await call("POST", "/api/stories", { title: "Two juniors", situation: "s", task: "t", action: "a", result: "r", number: "2" })).body.story;
    expect(own).toMatchObject({ title: "Two juniors", draftedBy: "you" });
    const drafting = await call("POST", "/api/stories/draft");
    expect(drafting.status).toBe(202);
    await settle();
    const bank = (await call("GET", "/api/stories")).body;
    expect(bank.draft).toMatchObject({ state: "done", added: 1 });
    expect(bank.stories.map((s: any) => [s.title, s.draftedBy])).toEqual([["Two juniors", "you"], ["The Airflow move", "golem"]]);
    const input = runs.of("draft_stories")[0]!.input;
    expect(input.draft).toBe(true);
    expect(input.stories).toEqual([{ ref: `s${own.id}`, title: "Two juniors", situation: "s", task: "t", action: "a", result: "r", number: "2" }]);
    expect(input.cv).not.toContain(EMAIL);
    expect(input.posting).toBeUndefined();
    await call("POST", "/api/stories/draft");
    await settle();
    expect((await call("GET", "/api/stories")).body.stories).toHaveLength(2); // the same title is not added twice
    const edited = (await call("PATCH", `/api/stories/${bank.stories[1].id}`, { result: "Failures went from weekly to rare." })).body.story;
    expect(edited).toMatchObject({ result: "Failures went from weekly to rare.", draftedBy: "you" });
    expect((await call("PATCH", `/api/stories/${edited.id}`, { title: "" })).status).toBe(400);
    expect((await call("DELETE", `/api/stories/${own.id}`)).body.stories).toHaveLength(1);
    expect((await call("GET", `/api/stories/${own.id}`)).status).toBe(404);
  });

  test("a failed draft says why and leaves the stories alone; no CV is said plainly", async () => {
    const { call, runs, settle, db } = setup();
    await call("POST", "/api/stories", { title: "Mine" });
    runs.failing.set("draft_stories", "the stories do not fit the schema");
    await call("POST", "/api/stories/draft");
    await settle();
    expect((await call("GET", "/api/stories")).body).toMatchObject({ draft: { state: "failed", error: "the stories do not fit the schema" }, stories: [{ title: "Mine" }] });
    runs.failing.clear();
    db.query("UPDATE people SET cv = '' WHERE id = 1").run();
    await call("POST", "/api/stories/draft");
    await settle();
    expect((await call("GET", "/api/stories")).body.draft.error).toContain("no CV is stored");
  });

  test("a pack maps what the posting asks for to stories, the person can choose another, and a deleted story is no story", async () => {
    const { call, card, interview, runs, settle } = setup();
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    const sent = runs.of("draft_stories")[0]!.input;
    expect(sent.draft).toBe(true); // the bank was empty
    expect(sent.posting).toMatchObject({ title: "Senior Data Engineer", company: "Birchfield" });
    let view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.stories).toEqual([
      { ask: "owning a pipeline", story: { id: 1, title: "The Airflow move", number: "40 jobs" }, note: "", by: "golem" },
      { ask: "streaming", story: null, note: "nothing in the CV", by: "golem" },
    ]);
    const two = (await call("POST", "/api/stories", { title: "Streaming at a hackathon", number: "1" })).body.story;
    view = (await call("PATCH", `/api/prep/packs/${pack}`, { storyMap: [{ ask: "streaming", story: two.id }] })).body.pack;
    expect(view.stories[1]).toMatchObject({ story: { id: two.id }, by: "you" });
    expect((await call("PATCH", `/api/prep/packs/${pack}`, { storyMap: [{ ask: "nothing like it", story: null }] })).status).toBe(400);
    expect((await call("PATCH", `/api/prep/packs/${pack}`, { storyMap: [{ ask: "streaming", story: 99 }] })).status).toBe(404);
    // a refresh maps again but keeps what the person chose; the bank has stories now, so none is drafted
    await call("POST", `/api/prep/packs/${pack}/refresh`, {});
    await settle();
    expect(runs.of("draft_stories").at(-1)!.input.draft).toBe(false);
    view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.stories[1]).toMatchObject({ story: { id: two.id }, by: "you" });
    await call("DELETE", `/api/stories/${two.id}`);
    view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.stories[1]).toMatchObject({ story: null, note: "the story was deleted" });
  });

  test("when the mapping fails the pack is ready but partial, and says the stories are missing", async () => {
    const { call, card, interview, runs, settle } = setup();
    runs.failing.set("draft_stories", "the model did not answer");
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    const view = (await call("GET", `/api/prep/packs/${pack}`)).body.pack;
    expect(view.status).toBe("ready");
    expect(view.missing).toEqual([{ part: "stories", reason: "the model did not answer" }]);
    expect(view.steps.find((s: any) => s.key === "stories").status).toBe("failed");
    expect(view.ready.items.find((i: any) => i.key === "stories").state).toBe("no");
  });
});

describe("debriefs", () => {
  test("are saved first, draft a thank-you for the person to send, set the card's next date, and feed the next round and the question bank", async () => {
    const { call, card, interview, runs, settle } = setup();
    const { id } = await card();
    await interview(id, { interviewRound: 1, interviewKind: "recruiter screen" });
    await settle();
    const made = await call("POST", "/api/prep/debriefs", { application: id, body: "Friendly. Asked about my notice period.", questions: ["- What is your notice period?", "2. Why do you want to leave?", ""], nextStep: "Technical round", nextDate: "2026-12-03" });
    expect(made.status).toBe(201);
    expect(made.body.debrief).toMatchObject({ company: "Birchfield", round: 1, kind: "recruiter screen", heldOn: "2026-12-03", questions: ["What is your notice period?", "Why do you want to leave?"] });
    await settle();
    const saved = (await call("GET", `/api/prep/debriefs/${made.body.debrief.id}`)).body.debrief;
    expect(saved.thankYou).toEqual({ status: "ready", subject: "Thank you", body: "Thank you for the SQL round.", error: null });
    const thanks = runs.of("thank_you")[0]!.input;
    expect(thanks).toMatchObject({ company: "Birchfield", round: 1, kind: "recruiter screen", questions: ["What is your notice period?", "Why do you want to leave?"] });
    const board = (await call("GET", "/api/applications")).body.applications[0];
    expect(board).toMatchObject({ nextStep: "Technical round", nextDate: "2026-12-03" });
    // the person edits the draft; golem is not asked again
    const edited = (await call("PATCH", `/api/prep/debriefs/${saved.id}`, { thankYou: "My own words." })).body.debrief;
    expect(edited.thankYou.body).toBe("My own words.");
    expect(runs.of("thank_you")).toHaveLength(1);
    // round 2 of this company (a second card too) gets round 1's debrief
    const second = await card();
    await interview(second.id, { interviewRound: 2, interviewDate: "2026-12-10" });
    await settle();
    const input = runs.of("prep_pack").at(-1)!.input;
    expect(input.debriefs).toEqual([{ round: 1, kind: "recruiter screen", notes: "Friendly. Asked about my notice period.", questions: ["What is your notice period?", "Why do you want to leave?"] }]);
    const bank = (await call("GET", `/api/prep/bank?application=${second.id}`)).body;
    expect(bank.questions.map((q: any) => [q.text, q.times])).toEqual([["What is your notice period?", 1], ["Why do you want to leave?", 1]].reverse());
    await call("POST", "/api/prep/debriefs", { application: second.id, body: "x", questions: ["what is your NOTICE period?"] });
    await settle();
    expect((await call("GET", "/api/prep/bank?company=birchfield")).body.questions.find((q: any) => q.text === "What is your notice period?").times).toBe(2);
    expect((await call("GET", `/api/prep/debriefs?application=${id}`)).body.debriefs).toHaveLength(1);
  });

  test("with golem away the debrief is saved and the thank-you waits, then is asked for; a bad debrief is refused", async () => {
    const away = setup({ hub: AWAY });
    const { id } = await away.card();
    expect((await away.call("POST", "/api/prep/debriefs", { application: id })).status).toBe(400);
    expect((await away.call("POST", "/api/prep/debriefs", { application: 999, body: "x" })).status).toBe(404);
    expect((await away.call("POST", "/api/prep/debriefs", { application: id, body: "x", nextDate: "soon" })).status).toBe(400);
    expect((await away.call("GET", `/api/prep/debriefs?application=${id}`)).body.debriefs).toEqual([]); // the refused one left nothing behind
    const made = await away.call("POST", "/api/prep/debriefs", { application: id, body: "They asked about windows." });
    expect(made.status).toBe(201);
    expect(made.body.debrief.thankYou).toMatchObject({ status: "waiting", error: "golem is not running here" });
    expect(made.body.golem.available).toBe(false);
  });

  test("a thank-you that fails says why and can be asked for again", async () => {
    const { call, card, runs, settle } = setup();
    const { id } = await card();
    runs.failing.set("thank_you", "the model did not answer");
    const made = (await call("POST", "/api/prep/debriefs", { application: id, body: "Good." })).body.debrief;
    await settle();
    expect((await call("GET", `/api/prep/debriefs/${made.id}`)).body.debrief.thankYou).toMatchObject({ status: "failed", error: "the model did not answer" });
    runs.failing.clear();
    expect((await call("POST", `/api/prep/debriefs/${made.id}/thank-you`)).status).toBe(202);
    await settle();
    expect((await call("GET", `/api/prep/debriefs/${made.id}`)).body.debrief.thankYou.status).toBe("ready");
  });
});

describe("without a posting, the list and the one-pager", () => {
  test("the usual questions are a pack of their own, built from the profile and the stories", async () => {
    const { call, runs, settle } = setup();
    runs.outputs["prep_pack"] = { ...WRITTEN, facts: [], sources: [], process: [], gaps: [], money: [], research: "", questions: [{ text: "Tell me about yourself.", rank: 1, why: [{ kind: "usual", text: "every interview", sources: [] }] }] };
    const made = await call("POST", "/api/prep/packs", { usual: true });
    await settle();
    const same = await call("POST", "/api/prep/packs", { usual: true });
    expect(same.body.pack.id).toBe(made.body.pack.id);
    await settle();
    const input = runs.of("prep_pack")[0]!.input;
    expect(input.mode).toBe("usual");
    expect(input.posting).toBeUndefined();
    const view = (await call("GET", `/api/prep/packs/${made.body.pack.id}`)).body.pack;
    expect(view).toMatchObject({ kind: "usual", status: "ready", title: "The usual questions", application: null });
    expect(view.ready.items.map((i: any) => i.key)).toEqual(["questions"]);
    expect(runs.of("draft_stories")).toHaveLength(0);
    expect((await call("GET", "/api/prep")).body.usual.id).toBe(view.id);
  });

  test("the list has what is coming up soonest first, what has no date yet and the golem state; a bad request is plain", async () => {
    const { call, card, interview, settle } = setup({ start: at(1) });
    const a = await card();
    const b = await card({ company: "Cedar" });
    await card({ company: "Birch", stage: "applied" });
    await card({ company: "Maple", stage: "saved" });
    await interview(a.id, { interviewDate: "2026-12-07", interviewTime: "14:30" });
    await interview(b.id, { interviewDate: "2026-12-03" });
    await interview((await card({ company: "Old" })).id, { interviewDate: "2026-11-20" });
    await settle();
    const list = (await call("GET", "/api/prep")).body;
    expect(list.upcoming.map((u: any) => [u.company, u.daysTo])).toEqual([["Cedar", 2], ["Birchfield", 6]]);
    expect(list.undated.map((u: any) => u.company).sort()).toEqual(["Birch"]);
    expect(list.golem).toEqual({ available: true, reason: null, researcher: "ok" });
    expect(list.upcoming[0].pack).toMatchObject({ status: "ready" });
    expect((await call("POST", "/api/prep/packs", {})).status).toBe(400);
    expect((await call("POST", "/api/prep/packs", { application: 999 })).status).toBe(404);
    expect((await call("GET", "/api/prep/packs/999")).status).toBe(404);
    expect((await call("GET", "/api/prep/nothing")).status).toBe(404);
  });

  test("the one-pager is the pack in a compact form, with no floor, and the pack's events end with it", async () => {
    const { call, card, interview, settle } = setup();
    const { id } = await card();
    const pack = (await interview(id)).body.applications[0].pack.id;
    await settle();
    const print = (await call("GET", `/api/prep/packs/${pack}/print`)).body.print;
    expect(print).toMatchObject({ title: "Senior Data Engineer", company: "Birchfield", round: 2, partial: [] });
    expect(print.questions[0]).toEqual({ text: "Write a query for late bookings.", why: "SQL every day" });
    expect(print.stories).toEqual([{ ask: "owning a pipeline", story: "The Airflow move, 40 jobs" }, { ask: "streaming", story: null }]);
    expect(print.gaps).toEqual([{ gap: "Streaming is a plus", say: "I have not run Kafka.", askBack: "Why streaming now?" }]);
    expect(print.money).toEqual(["CZK 110,000-140,000 a month", "CZK 95,000-135,000"]);
    expect(print.sources).toHaveLength(2);
    const events = await call("GET", `/api/prep/packs/${pack}/events`);
    expect(events.status).toBe(200);
    expect(events.text).toContain('"kind":"pack"');
  });
});

describe("the night before", () => {
  const nightSetup = (start: Date) => {
    const s = setup({ start });
    return s;
  };

  test("a night before noon refreshes the packs of today, one after the other up to the cap, once for each day", async () => {
    const s = nightSetup(at(3, 2));
    const cards = [await s.card({ company: "A" }), await s.card({ company: "B" }), await s.card({ company: "C" }), await s.card({ company: "D" })];
    const dates = ["2026-12-03", "2026-12-03", "2026-12-03", "2026-12-04"];
    for (const [i, c] of cards.entries()) await s.interview(c.id, { interviewDate: dates[i], interviewTime: `1${i}:00` });
    await s.settle();
    const before = s.runs.of("prep_pack").length;
    expect(before).toBe(4);
    const first = await s.app.prep.night();
    expect(first.day).toBe("2026-12-03");
    expect(first.cap).toBe(2);
    expect(first.packs.map((p) => p.title)).toHaveLength(2);
    expect(s.runs.of("prep_pack").length).toBe(before + 2);
    expect(first.note).toBe("2 of 2 packs refreshed for 2026-12-03");
    expect(s.runs.of("prep_pack").slice(before).map((r) => r.input.posting.company)).toEqual(["A", "B"]); // by time
    const second = await s.app.prep.night();
    expect(second.packs).toHaveLength(1); // C, the last of the day
    const third = await s.app.prep.night();
    expect(third.packs).toEqual([]);
    expect(third.note).toBe("every pack for that day is fresh already");
  });

  test("a night after noon leads into tomorrow, a cap of 0 is off, and a night with no interview says so", async () => {
    const s = nightSetup(at(2, 22));
    const { id } = await s.card();
    await s.interview(id, { interviewDate: "2026-12-03" });
    await s.settle();
    await s.call("PUT", "/api/prep/settings", { cap: 0 });
    expect((await s.app.prep.night()).note).toBe("the night's packs are off (0)");
    await s.call("PUT", "/api/prep/settings", { cap: 1 });
    const out = await s.app.prep.night();
    expect(out.day).toBe("2026-12-03");
    expect(out.packs).toHaveLength(1);
    s.clock.t = at(5, 2);
    expect((await s.app.prep.night()).note).toBe("no interview that day");
  });

  test("a pack waiting for golem is tried again at night and stays waiting when golem is away; the night never fails for it", async () => {
    const away = setup({ start: at(3, 2) });
    const c = await away.card();
    const db: Database = away.db;
    const hub = AWAY;
    const builder = new PrepBuilder(db, hub, () => new Date(away.clock.t));
    await away.interview(c.id);
    await away.settle();
    const out = await builder.night();
    expect(out.packs).toHaveLength(1);
    expect(out.packs[0]!.status).toBe("waiting");
    // inside the night shift: a builder that throws is swallowed into the night's note, and the night is not failed by it
    const none: Adapter[] = [];
    const NO_HTTP: Http = { getJson: async () => ({ notModified: true }) };
    const broken = { night: async () => { throw new Error("boom"); } } as unknown as PrepBuilder;
    const shift = new NightShift({ db, hub: AWAY, http: NO_HTTP, now: () => new Date(away.clock.t), batchRunning: () => false, adapters: none, prep: broken });
    await shift.runNow();
    await shift.idle();
    const night = shift.current()!;
    expect(night.prep).toMatchObject({ note: "the packs were not refreshed: boom" });
    expect(night.error).toBeNull();
    const working = new NightShift({ db, hub: AWAY, http: NO_HTTP, now: () => new Date(away.clock.t), batchRunning: () => false, adapters: none, prep: builder });
    away.clock.t = at(4, 2);
    await working.runNow();
    await working.idle();
    expect(working.current()!.prep).toMatchObject({ cap: 2 });
    expect(working.current()!.prep!.day).toBe("2026-12-04");
  });
});

describe("restarts", () => {
  test("a pack that was building when the server stopped waits again", async () => {
    const s = setup();
    s.runs.hold = true;
    const { id } = await s.card();
    const pack = (await s.interview(id)).body.applications[0].pack.id;
    await Bun.sleep(10);
    expect(s.db.query("SELECT status FROM prep_packs WHERE id = ?").get(pack)).toEqual({ status: "building" });
    new PrepBuilder(s.db, hubOf(s.runs), () => at(1));
    expect(s.db.query("SELECT status, error FROM prep_packs WHERE id = ?").get(pack)).toEqual({ status: "waiting", error: "the server stopped while this was being built" });
    s.runs.release();
    await s.settle();
  });
});
