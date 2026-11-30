/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { ENDED, type GolemRuns, type Review, type RunEvent, type RunState, type Verdict, type WorkflowName } from "./golem/types.ts";
import type { Http } from "./feeds/types.ts";
import { applyChanges, linksIn, readDraft, relayPreparation, type PrepOut, type PrepView } from "./studio.ts";

const NOW = new Date("2026-12-01T09:00:00Z");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what = "the condition"): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const EMAIL = "alex.sample@example.test";
const PHONE = "+420 601 234 567";
const STREET = "Hlavní 12";
const CV = `Alex Sample | ${EMAIL} | ${PHONE}
${STREET}, 602 00 Brno
https://github.com/alexsample

Summary
Data engineer with six years of SQL and Python.

Experience
Built nightly pipelines at Foo Corp.
`;
const PROFILE = { roles: ["data engineer"], skills: ["SQL", "Python"], years: 6, languages: ["English"], wishes: ["remote"], avoid: ["on-call"] };

const DRAFT = {
  cv_changes: [
    { section: "Header", before: "Alex Sample | [removed] | [removed]", after: "Alex Sample, data engineer | [removed] | [removed]", reason: "Says the role first" },
    { section: "Experience", before: "Built nightly pipelines at Foo Corp.", after: "Built and ran nightly pipelines at Foo Corp, in SQL.", reason: "The posting asks for SQL" },
  ],
  letter: "Dear Acme team,\n\nI build quiet pipelines.",
  answers: [{ question: "Why Acme?", answer: "Because of the anvils." }],
};
const RESEARCH = "Acme makes anvils. See https://acme.example.test/about and <script>alert(1)</script> javascript:alert(2).";
const REVIEW: Review = { interrupt: "review", ask: "Keep this draft of your application to Acme?", draft: { ...DRAFT, research: RESEARCH } };

/** A GolemRuns for `prepare_application`: a test moves the run by hand with `emit`. Never a model. */
class PrepRuns implements GolemRuns {
  chat(): AsyncIterable<string> {
    throw new Error("this fake does not chat");
  }
  started: { id: string; name: WorkflowName; input: any; user: string }[] = [];
  answers: { id: string; interrupt: string; verdict: Verdict; text?: string | undefined }[] = [];
  canceled: string[] = [];
  state: RunState = "working";
  error: string | null = null;
  reviews: Review[] = [];
  out: unknown = null;
  startError: Error | null = null;
  get listening(): number {
    return this.queues.size;
  }
  private queues = new Set<{ items: RunEvent[]; wake?: () => void }>();
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    if (this.startError) throw this.startError;
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, name, input, user: who.user });
    return id;
  }
  async status(id: string) {
    return { id, state: this.state, error: this.error, reviews: this.reviews };
  }
  async output() {
    if (this.state !== "completed") throw new Error("no output");
    return this.out;
  }
  emit(event: RunEvent) {
    if (event.kind === "state") {
      this.state = event.state;
      this.error = event.error;
    }
    for (const q of this.queues) {
      q.items.push(event);
      q.wake?.();
    }
  }
  /** Wait at the review: the run says so and holds the draft. */
  wait(review: Review = REVIEW) {
    this.reviews = [review];
    this.emit({ kind: "state", state: "input-required", error: null });
  }
  async *events(): AsyncGenerator<RunEvent> {
    const q: { items: RunEvent[]; wake?: () => void } = { items: [{ kind: "state", state: this.state, error: this.error }] };
    this.queues.add(q);
    try {
      for (;;) {
        const e = q.items.shift();
        if (!e) {
          await new Promise<void>((r) => (q.wake = r));
          continue;
        }
        yield e;
        if (e.kind === "state" && ENDED.includes(e.state)) return;
      }
    } finally {
      this.queues.delete(q);
    }
  }
  async cancel(id: string) {
    if (ENDED.includes(this.state)) return false;
    this.canceled.push(id);
    this.emit({ kind: "state", state: "canceled", error: null });
    return true;
  }
  async answer(id: string, interrupt: string, verdict: Verdict, text?: string) {
    this.answers.push({ id, interrupt, verdict, text });
    this.reviews = [];
    this.emit({ kind: "state", state: "working", error: null });
  }
}

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });
const NO_GOLEM: GolemHub = { get: () => Promise.reject(new GolemUnavailable("this server was started without golem")) };

let counter = 0;
function seed(db: Database, o: { title?: string; company?: string; text?: string } = {}): number {
  counter++;
  return Number(
    db
      .query(
        `INSERT INTO postings (feed, feed_id, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen)
         VALUES ('remotive', ?, ?, ?, ?, 'Brno', 'near', 88, ?, '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z')`,
      )
      .run(`f${counter}`, o.company ?? "Acme", o.title ?? "Senior Data Engineer", `https://jobs.example.test/p/${counter}`, o.text ?? "Build the nightly pipeline.\n\n- SQL\n- Python")
      .lastInsertRowid,
  );
}

function setup(o: { hub?: GolemHub; db?: Database; cv?: string | null; confirm?: boolean; http?: Http } = {}) {
  const db = o.db ?? openDb(":memory:");
  const runs = new PrepRuns();
  const hub = o.hub ?? hubOf(runs);
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, golem: hub, ...(o.http ? { http: o.http } : {}) });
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
  const ready = async () => {
    db.query("INSERT OR IGNORE INTO people (id, name) VALUES (1, '')").run();
    if (o.confirm !== false) await call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere", profile: PROFILE });
    if (o.cv !== null) db.query("UPDATE people SET cv = ?, cv_name = 'cv.txt' WHERE id = 1").run(o.cv ?? CV);
  };
  const posting = seed(db);
  const prepare = (questions?: unknown, id = posting) => call("POST", `/api/studio/${id}/prepare`, questions === undefined ? {} : { questions });
  /** Follow the preparation as the page does; `outs` fills as the run moves. */
  const follow = (id: number) => {
    const outs: PrepOut[] = [];
    const done = (async () => {
      for await (const out of relayPreparation(db, hub, id, () => NOW)) outs.push(out);
    })();
    const last = (): PrepView | undefined => [...outs].reverse().map((x) => (x.kind === "view" ? x.view : undefined)).find(Boolean);
    return { outs, done, last };
  };
  return { db, runs, hub, app, call, ready, posting, prepare, follow };
}

describe("the draft and the research as text", () => {
  test("a draft keeps only text, and a draft without a letter is not one", () => {
    expect(readDraft({ cv_changes: [{ section: "A", before: "b", after: "c", reason: "d" }, 5, null], letter: "L", answers: [{ question: "q", answer: "a" }, "x"] })).toEqual({
      cvChanges: [{ section: "A", before: "b", after: "c", reason: "d" }],
      letter: "L",
      answers: [{ question: "q", answer: "a" }],
    });
    expect(readDraft({ cv_changes: [] })).toBeNull();
    expect(readDraft("nonsense")).toBeNull();
    expect(readDraft({ letter: "L", cv_changes: [{ section: 1, before: {}, after: [], reason: null }] })?.cvChanges).toEqual([{ section: "", before: "", after: "", reason: "" }]);
  });

  test("links are http and https only, once each, without the full stop after them", () => {
    const text = "See https://acme.example.test/about. Also http://acme.example.test/news, javascript:alert(1), ftp://x.test/f, data:text/html,<b>, https://acme.example.test/about and (https://b.example.test/x).";
    expect(linksIn(text)).toEqual(["https://acme.example.test/about", "http://acme.example.test/news", "https://b.example.test/x"]);
    expect(linksIn("no addresses here")).toEqual([]);
  });

  test("a change is placed in the person's own CV and the contact details come back from it", () => {
    const stripped = DRAFT.cv_changes;
    const { text, unplaced } = applyChanges(CV, stripped);
    expect(unplaced).toEqual([]);
    expect(text).toContain(`Alex Sample, data engineer | ${EMAIL} | ${PHONE}`);
    expect(text).toContain("Built and ran nightly pipelines at Foo Corp, in SQL.");
    expect(text).not.toContain("[removed]");
    expect(text).toContain(STREET);
  });

  test("a change that is not found is left out and listed", () => {
    const { text, unplaced } = applyChanges(CV, [
      { section: "x", before: "A line that is not in the CV", after: "y", reason: "" },
      { section: "x", before: "", after: "y", reason: "" },
      { section: "x", before: "Summary", after: "Profile", reason: "" },
    ]);
    expect(unplaced).toEqual([0, 1]);
    expect(text).toContain("Profile\nData engineer");
  });
});

describe("start", () => {
  test("sends the confirmed profile, the CV without contact details and the posting with its text", async () => {
    const s = setup();
    await s.ready();
    const r = await s.prepare("Why do you want this job?\n\n  Salary expectation?  \n");
    expect(r.status).toBe(201);
    expect(r.body.preparation).toMatchObject({ posting: s.posting, status: "running", questions: ["Why do you want this job?", "Salary expectation?"] });
    const [run] = s.runs.started;
    expect(run?.name).toBe("prepare_application");
    expect(run?.user).toBe("person-1");
    // The years of work stay with the person (22.25.1).
    expect(run?.input.profile).toEqual({ roles: PROFILE.roles, skills: PROFILE.skills, languages: PROFILE.languages, wishes: PROFILE.wishes, avoid: PROFILE.avoid });
    expect(run?.input.cv).toContain("Built nightly pipelines at Foo Corp.");
    expect(run?.input.posting).toEqual({ id: String(s.posting), title: "Senior Data Engineer", company: "Acme", place: (s.db.query("SELECT place_label AS p FROM postings WHERE id = ?").get(s.posting) as { p: string }).p, text: "Build the nightly pipeline.\n\n- SQL\n- Python" });
    expect(run?.input.questions).toEqual(["Why do you want this job?", "Salary expectation?"]);
    const row = s.db.query("SELECT kind, status FROM runs WHERE golem_run_id = 'run_1'").get();
    expect(row).toEqual({ kind: "prepare_application", status: "submitted" });
  });

  test("no contact detail of the person goes to golem, and the saved CV has them back", async () => {
    const s = setup();
    await s.ready();
    const r = await s.prepare([`Can we call ${PHONE}?`, `Reply to ${EMAIL}`]);
    expect(r.status).toBe(201);
    const sent = JSON.stringify(s.runs.started[0]?.input);
    for (const secret of [EMAIL, PHONE, STREET, "602 00", "github.com/alexsample"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("[removed]");
    // The run finishes; the CV the page gets back is made here, from the stored text, with the details in it.
    const f = s.follow(r.body.preparation.id);
    s.runs.wait();
    await until(() => f.last()?.status === "waiting");
    await s.call("POST", `/api/preparations/${r.body.preparation.id}/answer`, { verdict: "approve" });
    s.runs.out = { status: "approved", research: RESEARCH, draft: DRAFT };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await f.done;
    const got = await s.call("GET", `/api/preparations/${r.body.preparation.id}`);
    expect(got.body.preparation.status).toBe("kept");
    expect(got.body.preparation.changedCv.text).toContain(EMAIL);
    expect(got.body.preparation.changedCv.text).toContain(PHONE);
    expect(got.body.preparation.changedCv.text).toContain("Alex Sample, data engineer");
    // What golem was told to revise with is cleaned too.
    expect(JSON.stringify(s.runs.answers)).not.toContain(EMAIL);
  });

  test("a note to golem for a change has contact details taken out", async () => {
    const s = setup();
    await s.ready();
    const r = await s.prepare();
    const f = s.follow(r.body.preparation.id);
    s.runs.wait();
    await until(() => f.last()?.status === "waiting");
    await s.call("POST", `/api/preparations/${r.body.preparation.id}/answer`, { verdict: "edit", text: `Shorter, and sign with ${EMAIL}` });
    expect(s.runs.answers[0]?.text).not.toContain(EMAIL);
    expect(s.runs.answers[0]?.text).toContain("Shorter");
    s.runs.emit({ kind: "state", state: "canceled", error: null });
    await f.done;
  });

  test("the posting gets a pipeline card at saved, and the match leaves the list", async () => {
    const s = setup();
    await s.ready();
    s.db.query("INSERT INTO matches (person, posting, score, verdict, profile_version, scored_at) VALUES (1, ?, 90, 'strong', 1, 'x')").run(s.posting);
    await s.prepare();
    const board = (await s.call("GET", "/api/applications")).body;
    expect(board.applications).toHaveLength(1);
    expect(board.applications[0]).toMatchObject({ posting: s.posting, stage: "saved", studio: { id: 1, status: "running" } });
    expect(s.db.query("SELECT state FROM matches WHERE posting = ?").get(s.posting)).toEqual({ state: "moved" });
  });

  test("a posting that has a card keeps it where it is", async () => {
    const s = setup();
    await s.ready();
    await s.call("POST", "/api/applications", { posting: s.posting, stage: "interview" });
    await s.prepare();
    const board = (await s.call("GET", "/api/applications")).body;
    expect(board.applications).toHaveLength(1);
    expect(board.applications[0].stage).toBe("interview");
  });

  test("one open preparation per posting, another one when the first has ended", async () => {
    const s = setup();
    await s.ready();
    expect((await s.prepare()).status).toBe(201);
    const second = await s.prepare();
    expect(second.status).toBe(409);
    expect(second.body.error).toContain("already being prepared");
    expect(s.runs.started).toHaveLength(1);
    const other = seed(s.db, { title: "Platform Engineer" });
    expect((await s.prepare(undefined, other)).status).toBe(201);
    s.runs.emit({ kind: "state", state: "failed", error: "boom" });
    await s.call("POST", "/api/preparations/1/cancel");
    s.db.query("UPDATE preparations SET status = 'dropped' WHERE id = 1").run();
    expect((await s.prepare()).status).toBe(201);
  });

  test("two starts at once make one run", async () => {
    const s = setup();
    await s.ready();
    const [a, b] = await Promise.all([s.prepare(), s.prepare()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(s.runs.started).toHaveLength(1);
  });

  test("without a stored CV it says so and starts nothing", async () => {
    const s = setup({ cv: null });
    await s.ready();
    const r = await s.prepare();
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("no CV is stored");
    expect(s.runs.started).toHaveLength(0);
    const screen = await s.call("GET", `/api/studio/${s.posting}`);
    expect(screen.body).toMatchObject({ hasCv: false, confirmed: true, preparation: null });
    expect((await s.call("GET", "/api/applications")).body.applications).toHaveLength(0);
  });

  test("without a confirmed profile it says so", async () => {
    const s = setup({ confirm: false });
    await s.ready();
    const r = await s.prepare();
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("confirm your profile");
  });

  test("bad input is refused: no such posting, questions that are not text, too many", async () => {
    const s = setup();
    await s.ready();
    expect((await s.prepare(undefined, 9999)).status).toBe(404);
    expect((await s.prepare(42)).status).toBe(400);
    expect((await s.prepare(Array.from({ length: 21 }, (_, i) => `q${i}`))).status).toBe(400);
    expect((await s.prepare("x".repeat(501))).status).toBe(400);
    expect(s.runs.started).toHaveLength(0);
  });
});

describe("the wait and the three answers", () => {
  async function waiting(s: ReturnType<typeof setup>, questions?: unknown, review?: Review) {
    await s.ready();
    const r = await s.prepare(questions);
    const id = r.body.preparation.id as number;
    const f = s.follow(id);
    await until(() => s.runs.listening > 0, "the follower");
    s.runs.emit({ kind: "step", key: "research", title: "Research the company", status: "running" });
    s.runs.emit({ kind: "step", key: "research", title: "Research the company", status: "done" });
    s.runs.emit({ kind: "step", key: "draft", title: "Write the draft", status: "done" });
    s.runs.wait(review);
    await until(() => f.last()?.status === "waiting", "the review");
    return { id, f };
  }

  test("the run waits: the draft, the research and its links are kept, and NEEDS YOU counts it", async () => {
    const s = setup();
    const { id, f } = await waiting(s);
    const view = f.last()!;
    expect(view.steps.map((x) => `${x.key}:${x.status}`)).toEqual(["research:done", "draft:done"]);
    expect(view.draft?.letter).toContain("quiet pipelines");
    expect(view.draft?.cvChanges).toHaveLength(2);
    expect(view.draft?.answers).toEqual([{ question: "Why Acme?", answer: "Because of the anvils." }]);
    expect(view.research).toBe(RESEARCH);
    expect(view.links).toEqual(["https://acme.example.test/about"]);
    expect(view.changedCv).toBeNull();
    expect((await s.call("GET", "/api/stats")).body.needsYou).toBe(1);
    expect((await s.call("GET", `/api/studio/${s.posting}`)).body.preparation.status).toBe("waiting");
    s.runs.emit({ kind: "state", state: "canceled", error: null });
    await f.done;
    expect(id).toBe(1);
  });

  test("a draft written without research because the researcher may not use the web says so, in place of the research", async () => {
    const s = setup();
    const { f } = await waiting(s, undefined, { ...REVIEW, draft: { ...DRAFT, research: "", researcher: "refused" } });
    expect(f.last()).toMatchObject({ status: "waiting", research: "", researcher: "refused" });
    expect((await s.call("GET", "/api/health")).body.researcher).toBe("refused");
    expect((await s.call("GET", `/api/studio/${s.posting}`)).body.preparation.researcher).toBe("refused");
    // A draft with research is "ok" whatever the last run said.
    const ok = setup();
    const w = await waiting(ok);
    expect(w.f.last()).toMatchObject({ research: RESEARCH, researcher: "ok" });
  });

  test("Keep it: golem is told approve, and the kept draft is stored with the research", async () => {
    const s = setup();
    const { id, f } = await waiting(s);
    const answered = await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "approve" });
    expect(answered.status).toBe(200);
    expect(answered.body.preparation.status).toBe("running");
    expect(s.runs.answers).toEqual([{ id: "run_1", interrupt: "review", verdict: "approve", text: undefined }]);
    s.runs.out = { status: "approved", research: RESEARCH, draft: DRAFT };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await f.done;
    const v = f.last()!;
    expect(v).toMatchObject({ status: "kept", error: null, finishedAt: NOW.toISOString() });
    expect(v.draft?.letter).toContain("Dear Acme");
    expect(v.changedCv?.unplaced).toEqual([]);
    expect((await s.call("GET", "/api/stats")).body.needsYou).toBe(0);
    expect((await s.call("GET", "/api/applications")).body.applications[0].studio).toEqual({ id, status: "kept" });
    expect(s.db.query("SELECT status FROM runs WHERE golem_run_id = 'run_1'").get()).toEqual({ status: "completed" });
  });

  test("Change it: the person's words go to golem, the run revises once, the revised draft is the result", async () => {
    const s = setup();
    const { id, f } = await waiting(s);
    const bad = await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "edit", text: "   " });
    expect(bad.status).toBe(400);
    expect(s.runs.answers).toHaveLength(0);
    await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "edit", text: "Make the letter shorter" });
    expect(s.runs.answers).toEqual([{ id: "run_1", interrupt: "review", verdict: "edit", text: "Make the letter shorter" }]);
    const revised = { ...DRAFT, letter: "Dear Acme, short." };
    s.runs.out = { status: "revised", research: RESEARCH, draft: revised };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await f.done;
    expect(f.last()).toMatchObject({ status: "revised" });
    expect(f.last()?.draft?.letter).toBe("Dear Acme, short.");
  });

  test("Drop it: golem is told reject, the draft is gone, the research stays", async () => {
    const s = setup();
    const { id, f } = await waiting(s);
    await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "reject" });
    expect(s.runs.answers[0]?.verdict).toBe("reject");
    s.runs.out = { status: "rejected", research: RESEARCH, draft: null };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await f.done;
    expect(f.last()).toMatchObject({ status: "dropped", draft: null, research: RESEARCH, changedCv: null });
  });

  test("an answer is refused when nothing waits or the word is not one of the three", async () => {
    const s = setup();
    await s.ready();
    const r = await s.prepare();
    const id = r.body.preparation.id;
    expect((await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "approve" })).status).toBe(409);
    expect((await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "send" })).status).toBe(400);
    expect((await s.call("POST", "/api/preparations/99/answer", { verdict: "approve" })).status).toBe(404);
    expect(s.runs.answers).toHaveLength(0);
  });

  test("what golem finishes with that is not a draft makes a failed preparation", async () => {
    const s = setup();
    const { id, f } = await waiting(s);
    await s.call("POST", `/api/preparations/${id}/answer`, { verdict: "approve" });
    s.runs.out = { status: "approved", research: "x", draft: { nonsense: true } };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await f.done;
    expect(f.last()).toMatchObject({ status: "failed", error: "golem finished, but what it returned is not an application draft" });
  });
});

describe("cancel, failure, no golem and reload", () => {
  test("cancel while it waits: golem stops the run and the posting is free again", async () => {
    const s = setup();
    await s.ready();
    const r = await s.prepare();
    const id = r.body.preparation.id;
    const f = s.follow(id);
    s.runs.wait();
    await until(() => f.last()?.status === "waiting");
    const c = await s.call("POST", `/api/preparations/${id}/cancel`);
    expect(c.body).toEqual({ canceled: true });
    expect(s.runs.canceled).toEqual(["run_1"]);
    await f.done;
    expect(f.last()).toMatchObject({ status: "canceled", error: "the run was canceled" });
    expect((await s.call("GET", "/api/stats")).body.needsYou).toBe(0);
    expect((await s.call("POST", `/api/preparations/${id}/cancel`)).body).toEqual({ canceled: false });
    expect((await s.prepare()).status).toBe(201);
  });

  test("cancel while it runs", async () => {
    const s = setup();
    await s.ready();
    const id = (await s.prepare()).body.preparation.id;
    expect((await s.call("POST", `/api/preparations/${id}/cancel`)).body).toEqual({ canceled: true });
    expect((await s.call("GET", `/api/preparations/${id}`)).body.preparation.status).toBe("canceled");
  });

  test("a failed run says why", async () => {
    const s = setup();
    await s.ready();
    const id = (await s.prepare()).body.preparation.id;
    const f = s.follow(id);
    s.runs.emit({ kind: "state", state: "failed", error: "the model did not answer" });
    await f.done;
    expect(f.last()).toMatchObject({ status: "failed", error: "the model did not answer", draft: null });
    expect(s.db.query("SELECT status, error FROM runs WHERE golem_run_id = 'run_1'").get()).toEqual({ status: "failed", error: "the model did not answer" });
  });

  test("golem refuses to start: nothing is saved, no card, the answer says golem is the problem", async () => {
    const s = setup();
    await s.ready();
    s.runs.startError = new Error("daemon refused");
    const r = await s.prepare();
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ golem: false });
    expect(r.body.error).toContain("daemon refused");
    expect(s.db.query("SELECT COUNT(*) AS n FROM preparations").get()).toEqual({ n: 0 });
    expect((await s.call("GET", "/api/applications")).body.applications).toHaveLength(0);
  });

  test("without golem: the screen loads and says so, a start is refused with the reason, a kept draft still opens", async () => {
    const s = setup({ hub: NO_GOLEM });
    await s.ready();
    const screen = await s.call("GET", `/api/studio/${s.posting}`);
    expect(screen.body.golem).toEqual({ available: false, reason: "this server was started without golem", researcher: "unknown" });
    expect(screen.body).toMatchObject({ hasCv: true, confirmed: true });
    const r = await s.prepare();
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ golem: false, error: "this server was started without golem" });
    expect(s.db.query("SELECT COUNT(*) AS n FROM preparations").get()).toEqual({ n: 0 });
    // A draft kept earlier can be read and copied with golem away.
    s.db.query("INSERT INTO runs (golem_run_id, kind, person, status, started_at) VALUES ('old', 'prepare_application', 1, 'completed', 'x')").run();
    s.db
      .query("INSERT INTO preparations (person, posting, run, status, research, draft, started_at, finished_at) VALUES (1, ?, 'old', 'kept', ?, ?, 'x', 'y')")
      .run(s.posting, RESEARCH, JSON.stringify(readDraft(DRAFT)));
    const kept = await s.call("GET", `/api/studio/${s.posting}`);
    expect(kept.body.preparation.status).toBe("kept");
    expect(kept.body.preparation.changedCv.text).toContain(EMAIL);
    const events = await s.call("GET", "/api/preparations/1/events");
    expect(events.text).toContain('"status":"kept"');
  });

  test("without golem a running preparation says why its events stop, and an answer or cancel fails plainly", async () => {
    const s = setup();
    await s.ready();
    const id = (await s.prepare()).body.preparation.id;
    const down = setup({ hub: NO_GOLEM, db: s.db });
    const events = await down.call("GET", `/api/preparations/${id}/events`);
    expect(events.text).toContain("this server was started without golem");
    expect(events.text).toContain('"kind":"error"');
    s.db.query("UPDATE preparations SET status = 'waiting', interrupt = 'review' WHERE id = ?").run(id);
    const a = await down.call("POST", `/api/preparations/${id}/answer`, { verdict: "approve" });
    expect(a.status).toBe(503);
    expect(a.body.error).toContain("without golem");
    expect((await down.call("POST", `/api/preparations/${id}/cancel`)).status).toBe(503);
    // Nothing changed meanwhile: the draft still waits for the person.
    expect(s.db.query("SELECT status FROM preparations WHERE id = ?").get(id)).toEqual({ status: "waiting" });
  });

  test("reload mid-run: the state is in the database, a new follower picks the run up where it stands", async () => {
    const s = setup();
    await s.ready();
    const id = (await s.prepare()).body.preparation.id;
    const first = s.follow(id);
    await until(() => s.runs.listening > 0, "the follower");
    s.runs.emit({ kind: "step", key: "research", title: "Research the company", status: "done" });
    await until(() => first.last()?.steps.length === 1);
    // The page goes away, in the middle of the run.
    const mid = await s.call("GET", `/api/studio/${s.posting}`);
    expect(mid.body.preparation).toMatchObject({ status: "running", steps: [{ key: "research", status: "done" }] });
    s.runs.wait();
    await until(() => first.last()?.status === "waiting");
    // A new server on the same file, a new page, the same run.
    const again = setup({ db: s.db, hub: hubOf(s.runs) });
    const back = await again.call("GET", `/api/studio/${s.posting}`);
    expect(back.body.preparation).toMatchObject({ id, status: "waiting" });
    expect(back.body.preparation.draft.letter).toContain("quiet pipelines");
    const second = again.follow(id);
    await until(() => second.last()?.status === "waiting");
    await again.call("POST", `/api/preparations/${id}/answer`, { verdict: "approve" });
    s.runs.out = { status: "approved", research: RESEARCH, draft: DRAFT };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    await second.done;
    expect(second.last()?.status).toBe("kept");
  });

  test("the events come over the API as server-sent events", async () => {
    const s = setup();
    await s.ready();
    const id = (await s.prepare()).body.preparation.id;
    s.runs.out = { status: "approved", research: RESEARCH, draft: DRAFT };
    s.runs.emit({ kind: "state", state: "completed", error: null });
    const events = await s.call("GET", `/api/preparations/${id}/events`);
    expect(events.text.startsWith("data: ")).toBe(true);
    expect(events.text).toContain('"status":"kept"');
    expect((await s.call("GET", "/api/preparations/99/events")).status).toBe(404);
  });
});

describe("before the draft: is the ad still there", () => {
  const web = (status: number, seen: string[] = []): Http => ({
    getJson: async () => ({ notModified: true }),
    check: async (url) => {
      seen.push(url);
      return { status, url };
    },
  });

  test("a closed ad gives a notice, and the draft is prepared all the same", async () => {
    const seen: string[] = [];
    const s = setup({ http: web(404, seen) });
    await s.ready();
    const res = await s.prepare();
    expect(res.status).toBe(201);
    expect(res.body.preparation).toMatchObject({ status: "running" });
    expect(res.body.preparation.adCheck.state).toBe("closed");
    expect(res.body.preparation.adCheck.notice).toContain("still prepare");
    expect(s.runs.started).toHaveLength(1);
    expect(seen).toHaveLength(1);
  });

  test("an open ad gives no notice; a page that does not answer does not stop anything", async () => {
    const open = setup({ http: web(200) });
    await open.ready();
    expect((await open.prepare()).body.preparation.adCheck).toEqual({ state: "open", notice: null });
    const failing = setup({ http: { getJson: async () => ({ notModified: true }), check: async () => Promise.reject(new Error("no route")) } });
    await failing.ready();
    const res = await failing.prepare();
    expect(res.status).toBe(201);
    expect(res.body.preparation.adCheck).toEqual({ state: "unknown", notice: null });
  });

  test("no request is made when the draft is refused first", async () => {
    const seen: string[] = [];
    const s = setup({ http: web(404, seen), cv: null });
    await s.ready();
    expect((await s.prepare()).status).toBe(409);
    expect(seen).toEqual([]);
  });

  test("the studio screen says when the feed no longer lists the ad", async () => {
    const s = setup();
    expect((await s.call("GET", `/api/studio/${s.posting}`)).body.posting.closed).toBe(false);
    s.db.query("UPDATE postings SET closed_at = 't' WHERE id = ?").run(s.posting);
    expect((await s.call("GET", `/api/studio/${s.posting}`)).body.posting.closed).toBe(true);
  });
});

describe("migration 6", () => {
  test("a database from before has no preparations and gets the table", () => {
    const db = openDb(":memory:");
    expect(db.query("SELECT COUNT(*) AS n FROM preparations").get()).toEqual({ n: 0 });
  });
});
