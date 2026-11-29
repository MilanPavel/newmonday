/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { FakeServe, KEY } from "./golem/http.fake.ts";
import { httpRuns } from "./golem/http.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { socketRuns } from "./golem/socket.ts";
import type { ChatMessage, GolemRuns } from "./golem/types.ts";
import { END_PROMPT, historyFor, KEEP_CHARS, KEEP_MESSAGES, OPENING, rehearsal } from "./rehearsal.ts";

const NOW = new Date("2026-12-01T09:00:00Z");
const EMAIL = "kim.sample@example.test";
const PHONE = "+420 601 234 567";
const STREET = "Hlavní 12";
const LINK = "https://www.linkedin.com/in/kimsample";
const PROFILE = { roles: ["data engineer"], skills: ["SQL", "Python"], years: 6, languages: ["English"], wishes: [`remote, write to ${EMAIL}`], avoid: ["on-call"] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what = "the condition"): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A GolemRuns that only chats: it records each call and answers from `scripts`. Never a model. */
class ChatRuns implements GolemRuns {
  calls: { agent: string; messages: ChatMessage[]; user: string }[] = [];
  /** The pieces of each answer, in order; an empty queue answers "Next question?". */
  scripts: string[][] = [];
  /** Stay open after the pieces until the call is aborted. */
  hold = false;
  /** Throw after the pieces. */
  fail: string | null = null;
  async *chat(agent: string, messages: ChatMessage[], who: { user: string }, signal?: AbortSignal): AsyncGenerator<string> {
    this.calls.push({ agent, messages: structuredClone(messages), user: who.user });
    for (const piece of this.scripts.shift() ?? ["Next question?"]) yield piece;
    if (this.fail !== null) throw new Error(this.fail);
    if (this.hold) await new Promise<void>((resolve) => (signal?.aborted ? resolve() : signal?.addEventListener("abort", () => resolve())));
  }
  start(): never {
    throw new Error("not a workflow test");
  }
  status(): never {
    throw new Error("not a workflow test");
  }
  output(): never {
    throw new Error("not a workflow test");
  }
  events(): never {
    throw new Error("not a workflow test");
  }
  cancel(): never {
    throw new Error("not a workflow test");
  }
  answer(): never {
    throw new Error("not a workflow test");
  }
}

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });
const NO_GOLEM: GolemHub = { get: () => Promise.reject(new GolemUnavailable("this server was started without golem")) };

let counter = 0;
function seedPosting(db: Database, o: { title?: string; company?: string; text?: string } = {}): number {
  counter++;
  return Number(
    db
      .query(
        `INSERT INTO postings (feed, feed_id, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen)
         VALUES ('remotive', ?, ?, ?, ?, 'Brno', 'near', 88, ?, '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z')`,
      )
      .run(`r${counter}`, o.company ?? "Acme", o.title ?? "Senior Data Engineer", `https://jobs.example.test/r/${counter}`, o.text ?? `Build the nightly pipeline. Send your CV to jobs@acme.example.test or call ${PHONE}.`)
      .lastInsertRowid,
  );
}

function setup(o: { hub?: GolemHub; runs?: ChatRuns } = {}) {
  const db = openDb(":memory:");
  const runs = o.runs ?? new ChatRuns();
  const hub = o.hub ?? hubOf(runs);
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, golem: hub });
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
  /** The `data:` lines of an event stream, as objects. */
  const outs = (text: string): any[] =>
    text
      .split("\n\n")
      .map((b) => b.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n"))
      .filter(Boolean)
      .map((d) => JSON.parse(d));
  db.query("INSERT OR IGNORE INTO people (id, name) VALUES (1, '')").run();
  const posting = seedPosting(db);
  const card = async (stage = "applied", id = posting) => call("POST", "/api/applications", { posting: id, stage });
  const start = async (id = posting) => (await call("POST", "/api/rehearsals", { posting: id })).body?.rehearsal as any;
  const say = async (id: number, text?: string) => {
    const r = await call("POST", `/api/rehearsals/${id}/turn`, text === undefined ? {} : { text });
    return { ...r, outs: r.status === 200 ? outs(r.text) : [] };
  };
  const end = async (id: number) => {
    const r = await call("POST", `/api/rehearsals/${id}/end`, {});
    return { ...r, outs: r.status === 200 ? outs(r.text) : [] };
  };
  return { db, runs, hub, app, call, outs, posting, card, start, say, end };
}

/** A confirmed profile, research and a kept draft for the posting, all with contact details in them. */
async function fill(s: ReturnType<typeof setup>): Promise<void> {
  await s.call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere", profile: PROFILE });
  const draft = { cvChanges: [], letter: `Dear Acme team, I am at ${EMAIL} or ${PHONE}. I build quiet pipelines.`, answers: [{ question: "Why Acme?", answer: `Because of the anvils. Find me at ${LINK}.` }] };
  s.db
    .query("INSERT INTO preparations (person, posting, run, status, research, draft, started_at) VALUES (1, ?, 'run_1', 'kept', ?, ?, '2026-11-30T00:00:00Z')")
    .run(s.posting, `Acme makes anvils. Visit us at ${STREET}, 602 00 Brno. Press: press@acme.example.test`, JSON.stringify(draft));
}

describe("the cards", () => {
  test("those from applied on, and every card on request, with their rehearsals counted", async () => {
    const s = setup();
    const other = seedPosting(s.db, { title: "Analyst", company: "Beta" });
    await s.card("applied");
    await s.card("saved", other);
    const first = (await s.call("GET", "/api/rehearsals")).body;
    expect(first.cards.map((c: any) => [c.title, c.stage, c.rehearsals])).toEqual([["Senior Data Engineer", "applied", 0]]);
    expect((await s.call("GET", "/api/rehearsals?all=1")).body.cards.map((c: any) => c.stage).sort()).toEqual(["applied", "saved"]);
    await s.start();
    expect((await s.call("GET", "/api/rehearsals")).body.cards[0]).toMatchObject({ rehearsals: 1, open: 1 });
    const of = (await s.call("GET", `/api/rehearsals/card/${s.posting}`)).body;
    expect(of.card.title).toBe("Senior Data Engineer");
    expect(of.rehearsals).toMatchObject([{ id: 1, status: "open", answers: 0, hasSummary: false }]);
    expect((await s.call("GET", "/api/rehearsals/card/9999")).status).toBe(404);
  });

  test("a posting without a card cannot be rehearsed", async () => {
    const s = setup();
    expect((await s.call("POST", "/api/rehearsals", { posting: s.posting })).status).toBe(404);
    expect((await s.call("POST", "/api/rehearsals", {})).status).toBe(400);
  });
});

describe("the briefing", () => {
  test("is the first message: the posting, the research, the kept draft and the profile, with no contact detail", async () => {
    const s = setup();
    await fill(s);
    await s.card();
    const r = await s.start();
    expect(r.status).toBe("open");
    await s.say(r.id);
    const sent = s.runs.calls[0]!;
    expect(sent.agent).toBe("interviewer");
    expect(sent.user).toBe("person-1");
    const [system, ...rest] = sent.messages;
    expect(system!.role).toBe("system");
    expect(rest).toEqual([{ role: "user", content: OPENING }]);
    const brief = system!.content;
    for (const wanted of ["Senior Data Engineer at Acme", "Build the nightly pipeline", "Acme makes anvils", "I build quiet pipelines", "Because of the anvils", "roles: data engineer", "skills: SQL, Python", "years: 6", "on-call"]) {
      expect(brief).toContain(wanted);
    }
    for (const secret of [EMAIL, PHONE, STREET, "602 00", "jobs@acme.example.test", "press@acme.example.test", "linkedin.com", "kimsample"]) {
      expect(JSON.stringify(sent.messages)).not.toContain(secret);
    }
    expect(brief).toContain("[removed]");
    // The stored briefing is the one that was sent.
    expect((s.db.query("SELECT briefing FROM rehearsals WHERE id = ?").get(r.id) as any).briefing).toBe(brief.split("\n\n(The earlier")[0]!);
  });

  test("works with no research, no draft and no profile", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    const brief = s.runs.calls[0]!.messages[0]!.content;
    expect(brief).toContain("Senior Data Engineer at Acme");
    expect(brief).toContain("has not filled in a profile");
    expect(brief).not.toContain("What is known about the company");
  });
});

describe("a turn", () => {
  test("the opening question streams, is kept, and the answer goes back with the history", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    s.runs.scripts = [["Tell me about ", "a pipeline you built."], ["Strong: clear. ", "Thin: no numbers. Next: why Acme?"]];
    const first = await s.say(r.id);
    expect(first.outs.map((o) => o.kind)).toEqual(["delta", "delta", "done"]);
    expect(first.outs.filter((o) => o.kind === "delta").map((o) => o.text).join("")).toBe("Tell me about a pipeline you built.");
    expect(first.outs[2].message).toMatchObject({ role: "assistant", content: "Tell me about a pipeline you built.", stopped: false });

    const mine = `I built a nightly job at Foo Corp. Reach me at ${EMAIL} or ${PHONE}.`;
    const second = await s.say(r.id, mine);
    expect(second.outs.at(-1)).toMatchObject({ kind: "done" });
    const sent = s.runs.calls[1]!.messages;
    expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(sent[1]!.content).toBe(OPENING);
    expect(sent[2]!.content).toBe("Tell me about a pipeline you built.");
    // The person's answer goes to golem without contact details...
    expect(sent[3]!.content).toBe("I built a nightly job at Foo Corp. Reach me at [removed] or [removed].");
    expect(JSON.stringify(sent)).not.toContain(EMAIL);
    expect(JSON.stringify(sent)).not.toContain("601 234 567");
    // ...and stays as they wrote it on their own screen.
    const view = (await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal;
    expect(view.messages.map((m: any) => [m.role, m.content])).toEqual([
      ["assistant", "Tell me about a pipeline you built."],
      ["user", mine],
      ["assistant", "Strong: clear. Thin: no numbers. Next: why Acme?"],
    ]);
    expect(view.answers).toBe(1);
  });

  test("the answer reaches the page as it comes, before the turn ends", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    s.runs.hold = true;
    s.runs.scripts = [["Tell me ", "about yourself."]];
    const res = await s.app(new Request(`http://x/api/rehearsals/${r.id}/turn`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let got = "";
    while (!got.includes("about yourself")) got += new TextDecoder().decode((await reader.read()).value);
    // Two pieces came and the turn still runs: a second turn is refused, and nothing is kept yet.
    expect(got).toContain('"kind":"delta"');
    expect((await s.say(r.id, "hello")).status).toBe(409);
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal).toMatchObject({ running: true, messages: [] });
    // The page goes away: the turn is canceled and the lock is free again.
    await reader.cancel();
    await until(() => !rehearsal(s.db, r.id).running, "the turn to end");
  });

  test("one turn at a time for a rehearsal, and another rehearsal is not held up", async () => {
    const s = setup();
    const other = seedPosting(s.db, { title: "Analyst", company: "Beta" });
    await s.card("applied");
    await s.card("interview", other);
    const a = await s.start();
    const b = await s.start(other);
    s.runs.hold = true;
    const held = s.app(new Request(`http://x/api/rehearsals/${a.id}/turn`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    const res = await held;
    await until(() => s.runs.calls.length === 1, "the first call");
    const again = await s.say(a.id);
    expect(again.status).toBe(409);
    expect(again.body.error).toContain("still answering");
    expect((await s.end(a.id)).status).toBe(409);
    expect(s.runs.calls).toHaveLength(1);
    // The other rehearsal runs at once.
    s.runs.hold = false;
    expect((await s.say(b.id)).status).toBe(200);
    expect((await s.call("POST", `/api/rehearsals/${a.id}/stop`)).body).toEqual({ stopped: true });
    await res.text();
    expect((await s.call("POST", `/api/rehearsals/${a.id}/stop`)).body).toEqual({ stopped: false });
  });

  test("stop keeps what was said, marked as stopped, and the next answer carries on", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    s.runs.hold = true;
    s.runs.scripts = [["Strong: ", "a clear start. Thin:"]];
    const res = await s.app(new Request(`http://x/api/rehearsals/${r.id}/turn`, { method: "POST", body: JSON.stringify({ text: "My answer." }), headers: { "content-type": "application/json" } }));
    const reader = res.body!.getReader();
    let got = "";
    while (!got.includes("a clear start")) got += new TextDecoder().decode((await reader.read()).value);
    expect((await s.call("POST", `/api/rehearsals/${r.id}/stop`)).body).toEqual({ stopped: true });
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      got += new TextDecoder().decode(chunk.value);
    }
    const last = s.outs(got).at(-1);
    expect(last).toMatchObject({ kind: "stopped", restore: null, message: { content: "Strong: a clear start. Thin:", stopped: true } });
    const view = (await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal;
    expect(view.messages.map((m: any) => [m.role, m.stopped])).toEqual([["assistant", false], ["user", false], ["assistant", true]]);
    s.runs.hold = false;
    expect((await s.say(r.id, "Another try.")).status).toBe(200);
  });

  test("stop before any text takes the answer back, so it can be sent again", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    s.runs.hold = true;
    s.runs.scripts = [[]];
    const done = s.say(r.id, "My answer.");
    await until(() => s.runs.calls.length === 2, "the call");
    await s.call("POST", `/api/rehearsals/${r.id}/stop`);
    const res = await done;
    expect(res.outs.at(-1)).toMatchObject({ kind: "stopped", message: null, restore: "My answer." });
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal.messages).toHaveLength(1);
  });

  test("an error mid-answer keeps what came and says why; before any text it gives the answer back", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    s.runs.scripts = [["Strong: a start."]];
    s.runs.fail = "golem went away";
    const half = await s.say(r.id, "First answer.");
    expect(half.outs.at(-1)).toMatchObject({ kind: "error", message: "golem went away", kept: { content: "Strong: a start.", stopped: true }, restore: null });
    s.runs.scripts = [[]];
    const none = await s.say(r.id, "Second answer.");
    expect(none.outs.at(-1)).toMatchObject({ kind: "error", kept: null, restore: "Second answer." });
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal.messages.map((m: any) => m.role)).toEqual(["assistant", "user", "assistant"]);
  });

  test("an answer that is empty, too long or out of turn is refused and saves nothing", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    expect((await s.say(r.id, "too early")).status).toBe(400);
    await s.say(r.id);
    expect((await s.say(r.id)).body.error).toContain("write your answer");
    expect((await s.say(r.id, "   ")).status).toBe(400);
    expect((await s.say(r.id, "x".repeat(4001))).status).toBe(400);
    expect((await s.call("POST", `/api/rehearsals/${r.id}/turn`, { text: 5 })).status).toBe(400);
    expect((await s.call("POST", "/api/rehearsals/99/turn", {})).status).toBe(404);
    expect(s.runs.calls).toHaveLength(1);
  });

  test("one open rehearsal per card", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    expect((await s.call("POST", "/api/rehearsals", { posting: s.posting })).status).toBe(409);
    await s.end(r.id);
    expect((await s.call("POST", "/api/rehearsals", { posting: s.posting })).status).toBe(201);
  });
});

describe("the history", () => {
  const long = (n: number): { role: "assistant" | "user"; content: string }[] =>
    Array.from({ length: n }, (_, i) => ({ role: i % 2 === 0 ? ("assistant" as const) : ("user" as const), content: `message ${i}` }));

  test("a short rehearsal is sent whole, after the briefing and the opening", () => {
    const sent = historyFor("BRIEF", long(4), "last answer");
    expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user", "user"]);
    expect(sent[0]!.content).toBe("BRIEF");
  });

  test("a long one keeps the briefing and the last turns, and says what was left out", () => {
    const sent = historyFor("BRIEF", long(60), "the newest answer");
    expect(sent).toHaveLength(1 + KEEP_MESSAGES);
    expect(sent[0]).toMatchObject({ role: "system" });
    expect(sent[0]!.content.startsWith("BRIEF")).toBe(true);
    expect(sent[0]!.content).toContain("left out");
    expect(sent.at(-1)).toEqual({ role: "user", content: "the newest answer" });
    expect(sent[1]!.content).toBe("message 45");
  });

  test("and keeps to a size when the answers are long", () => {
    const fat = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 === 0 ? ("assistant" as const) : ("user" as const), content: "w".repeat(3000) }));
    const sent = historyFor("BRIEF", fat, "short");
    const size = sent.slice(1).reduce((n, m) => n + m.content.length, 0);
    expect(size).toBeLessThanOrEqual(KEEP_CHARS + 3000);
    expect(sent.length).toBeLessThan(10);
    expect(sent.at(-1)!.content).toBe("short");
  });

  test("the cap holds through the app: the briefing stays first and the last answer last", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    for (let i = 1; i <= 14; i++) await s.say(r.id, `answer number ${i}`);
    const sent = s.runs.calls.at(-1)!.messages;
    expect(sent).toHaveLength(1 + KEEP_MESSAGES);
    expect(sent[0]!.role).toBe("system");
    expect(sent[0]!.content).toContain("Senior Data Engineer");
    expect(sent.at(-1)!.content).toBe("answer number 14");
    // Everything is still kept on this side.
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal.messages).toHaveLength(29);
  });
});

describe("end and sum up", () => {
  test("asks for the summary, streams it, keeps it and closes the rehearsal", async () => {
    const s = setup();
    await fill(s);
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    await s.say(r.id, "I ran the nightly pipelines at Foo Corp.");
    s.runs.scripts = [["What to keep\nClear examples.\n", "What to work on\nNumbers.\nQuestions to ask them\nHow is on-call shared?"]];
    const res = await s.end(r.id);
    expect(res.outs.map((o) => o.kind)).toEqual(["delta", "delta", "summary"]);
    expect(res.outs.at(-1).view).toMatchObject({ status: "done", summary: "What to keep\nClear examples.\nWhat to work on\nNumbers.\nQuestions to ask them\nHow is on-call shared?" });
    const sent = s.runs.calls.at(-1)!.messages;
    expect(sent.at(-1)).toEqual({ role: "user", content: END_PROMPT });
    expect(JSON.stringify(sent)).not.toContain(EMAIL);
    // The summary is not a chat message, and the rehearsal takes no more turns.
    const view = (await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal;
    expect(view.messages).toHaveLength(3);
    expect(view.endedAt).toBe(NOW.toISOString());
    expect((await s.say(r.id, "more")).status).toBe(409);
    expect((await s.end(r.id)).status).toBe(409);
    expect((await s.call("GET", `/api/rehearsals/card/${s.posting}`)).body.rehearsals[0]).toMatchObject({ status: "done", answers: 1, hasSummary: true });
  });

  test("stopped or failed, the rehearsal stays open and no summary is kept", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    await s.say(r.id, "An answer.");
    s.runs.scripts = [["What to keep"]];
    s.runs.fail = "golem went away";
    const failed = await s.end(r.id);
    expect(failed.outs.at(-1)).toMatchObject({ kind: "error", message: "golem went away", kept: null });
    s.runs.fail = null;
    s.runs.hold = true;
    s.runs.scripts = [["What to keep"]];
    const held = s.end(r.id);
    await until(() => s.runs.calls.length === 4, "the call");
    await sleep(20);
    await s.call("POST", `/api/rehearsals/${r.id}/stop`);
    expect((await held).outs.at(-1)).toMatchObject({ kind: "stopped", message: null });
    const view = (await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal;
    expect(view).toMatchObject({ status: "open", summary: null });
    expect(view.messages).toHaveLength(3);
    s.runs.hold = false;
    expect((await s.end(r.id)).outs.at(-1)).toMatchObject({ kind: "summary" });
  });

  test("with no answers given there is nothing to sum up: it closes without asking golem", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    const res = await s.end(r.id);
    expect(res.outs).toMatchObject([{ kind: "summary", view: { status: "done", summary: null } }]);
    expect(s.runs.calls).toHaveLength(0);
  });
});

describe("without golem", () => {
  test("the screen says so, the cards and earlier rehearsals still open, nothing can start", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    await s.say(r.id, "My answer.");
    await s.end(r.id);

    // The same database, now with no golem behind it.
    const app = createApp(s.db, "/nonexistent-web-dir", { now: () => NOW, golem: NO_GOLEM });
    const get = async (path: string, init?: RequestInit) => app(new Request(`http://x${path}`, init));
    const home = (await (await get("/api/rehearsals")).json()) as any;
    expect(home.golem).toEqual({ available: false, reason: "this server was started without golem" });
    expect(home.cards).toHaveLength(1);
    expect(((await (await get(`/api/rehearsals/card/${s.posting}`)).json()) as any).rehearsals).toHaveLength(1);
    const earlier = ((await (await get(`/api/rehearsals/${r.id}`)).json()) as any).rehearsal;
    expect(earlier.status).toBe("done");
    expect(earlier.messages.map((m: any) => m.role)).toEqual(["assistant", "user", "assistant"]);

    const fresh = await get("/api/rehearsals", { method: "POST", body: JSON.stringify({ posting: s.posting }), headers: { "content-type": "application/json" } });
    expect(fresh.status).toBe(503);
    expect(await fresh.json()).toMatchObject({ golem: false, error: "this server was started without golem" });
  });

  test("a turn of an open rehearsal says so too, and keeps the answer unsent", async () => {
    const s = setup();
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    const app = createApp(s.db, "/nonexistent-web-dir", { now: () => NOW, golem: NO_GOLEM });
    const res = await app(new Request(`http://x/api/rehearsals/${r.id}/turn`, { method: "POST", body: JSON.stringify({ text: "My answer." }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ golem: false });
    expect((s.db.query("SELECT COUNT(*) AS n FROM rehearsal_messages WHERE role = 'user'").get() as any).n).toBe(0);
  });
});

/** golem's socket as the app sees it: it lists `rehearse_turn`, runs it on request and answers from `replies`. Never a daemon or a model. */
class FakeSocket {
  readonly ready = Promise.resolve();
  listed = true;
  started: { workflow: string; inputs: any }[] = [];
  cancelled: string[] = [];
  /** The message each run answers with, in order; "hold" leaves the run working until it is canceled; "fail:x" fails with x. */
  replies: string[] = [];
  private runs = new Map<string, { status: string; result?: unknown; error?: string }>();
  private listeners = new Set<(n: any) => void>();
  async listWorkflows(folders: string[]) {
    return { workflows: this.listed ? [{ id: "wf_turn", name: "rehearse_turn", project: folders[0], state: "ok" }] : [] };
  }
  async startWorkflow(workflow: string, inputs: unknown) {
    this.started.push({ workflow, inputs });
    const id = `wr_${this.started.length}`;
    const reply = this.replies.shift() ?? "Next question?";
    if (reply === "hold") this.runs.set(id, { status: "running" });
    else if (reply.startsWith("fail:")) this.runs.set(id, { status: "failed", error: reply.slice(5) });
    else this.runs.set(id, { status: "done", result: { message: reply } });
    return { workflow_run_id: id };
  }
  async workflowStatus(id: string) {
    return { run: { workflow_run_id: id, ...this.runs.get(id) }, reviews: [] };
  }
  async cancelWorkflow(id: string) {
    this.cancelled.push(id);
    this.runs.set(id, { status: "cancelled" });
    for (const l of this.listeners) l({ kind: "run", params: { workflow_run_id: id, status: "cancelled" } });
    return { cancelled: true };
  }
  async answerWorkflowReview() {
    throw new Error("no reviews here");
  }
  onWorkflowEvent(l: (n: any) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

describe("over golem's socket, through the workflow rehearse_turn", () => {
  const over = (socket: FakeSocket) => socketRuns(socket as never, "/app/golem");

  test("a turn is one run: the briefing and the whole history in, the answer in one piece, the summary at the end", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await fill(s);
    await s.card();
    const r = await s.start();
    socket.replies = ["Tell me about a pipeline you built."];
    const first = await s.say(r.id);
    expect(first.outs.map((o) => o.kind)).toEqual(["delta", "done"]);
    expect(first.outs[0].text).toBe("Tell me about a pipeline you built.");
    socket.replies = ["Strong: concrete. Thin: no numbers. What did it cost?"];
    await s.say(r.id, "I moved a nightly job to streaming.");
    socket.replies = ["What to keep\nClear.\nWhat to work on\nNumbers.\nQuestions to ask them\nWho is on call?"];
    const last = await s.end(r.id);
    expect(last.outs.at(-1)).toMatchObject({ kind: "summary", view: { status: "done" } });
    expect(last.outs.at(-1).view.summary).toContain("What to work on");
    expect(socket.started.map((c) => c.workflow)).toEqual(["wf_turn", "wf_turn", "wf_turn"]);
    const second = socket.started[1]!.inputs;
    expect(second.briefing).toContain("Senior Data Engineer at Acme");
    expect(second.messages.map((m: any) => [m.role, m.content])).toEqual([
      ["user", OPENING],
      ["assistant", "Tell me about a pipeline you built."],
      ["user", "I moved a nightly job to streaming."],
    ]);
    expect(socket.started[2]!.inputs.messages.at(-1)).toEqual({ role: "user", content: END_PROMPT });
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal).toMatchObject({ status: "done" });
  });

  test("no contact detail is sent to golem, in the briefing or in an answer", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await fill(s);
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    await s.say(r.id, `Write to me at ${EMAIL} or call ${PHONE}, I live at ${STREET}.`);
    const sent = JSON.stringify(socket.started);
    for (const secret of [EMAIL, PHONE, STREET, LINK, "jobs@acme.example.test", "press@acme.example.test"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("Acme makes anvils");
  });

  test("stop cancels the run, keeps the rehearsal open and gives the answer back", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    socket.replies = ["hold"];
    const held = s.say(r.id, "My answer.");
    await until(() => socket.started.length === 2, "the run to start");
    await sleep(20);
    expect((await s.call("POST", `/api/rehearsals/${r.id}/stop`)).body).toEqual({ stopped: true });
    expect((await held).outs.at(-1)).toMatchObject({ kind: "stopped", message: null, restore: "My answer." });
    expect(socket.cancelled).toEqual(["wr_2"]);
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal).toMatchObject({ status: "open", answers: 0, running: false });
  });

  test("a failed run is said with golem's reason and loses nothing", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await s.card();
    const r = await s.start();
    await s.say(r.id);
    await s.say(r.id, "A first answer.");
    socket.replies = ["fail:the model fell over"];
    const failed = await s.say(r.id, "My answer.");
    expect(failed.outs.at(-1)).toMatchObject({ kind: "error", message: "the model fell over", restore: "My answer." });
    socket.replies = ["fail:the model fell over"];
    expect((await s.end(r.id)).outs.at(-1)).toMatchObject({ kind: "error", message: "the model fell over" });
    expect((await s.call("GET", `/api/rehearsals/${r.id}`)).body.rehearsal).toMatchObject({ status: "open", summary: null, running: false });
  });

  test("one turn at a time", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await s.card();
    const r = await s.start();
    socket.replies = ["hold"];
    const held = s.say(r.id);
    await until(() => socket.started.length === 1, "the run to start");
    expect((await s.say(r.id)).status).toBe(409);
    expect((await s.end(r.id)).status).toBe(409);
    await s.call("POST", `/api/rehearsals/${r.id}/stop`);
    await held;
    expect(socket.started).toHaveLength(1);
  });

  test("Start works on the socket, and says so when golem cannot run the workflow", async () => {
    const socket = new FakeSocket();
    const s = setup({ hub: hubOf(over(socket)) });
    await s.card();
    const home = (await s.call("GET", "/api/rehearsals")).body;
    expect(home).toEqual({ cards: expect.any(Array), golem: { available: true, reason: null } });
    socket.listed = false;
    const refused = await s.call("POST", "/api/rehearsals", { posting: s.posting });
    expect(refused.status).toBe(503);
    expect(refused.body.error).toContain("trust the folder");
    expect(s.db.query("SELECT COUNT(*) AS n FROM rehearsals").get()).toEqual({ n: 0 });
    socket.listed = true;
    expect((await s.call("POST", "/api/rehearsals", { posting: s.posting })).status).toBe(201);
  });
});

describe("over HTTP, against the fake golem serve", () => {
  test("a whole rehearsal: the request golem gets, the streamed answer, the summary", async () => {
    const fake = new FakeServe();
    try {
      const runs = httpRuns({ url: fake.url, key: KEY, user: "person-1", sleep: async () => undefined });
      const s = setup({ hub: hubOf(runs) });
      await fill(s);
      await s.card();
      const r = await s.start();
      fake.chat.pieces = ["Tell me about ", "a pipeline you built."];
      const first = await s.say(r.id);
      expect(first.outs.map((o) => o.kind)).toEqual(["delta", "delta", "done"]);

      fake.chat.pieces = (messages) => [`I heard ${messages.length} messages.`];
      const mine = `I built one. Mail me at ${EMAIL}.`;
      await s.say(r.id, mine);
      fake.chat.pieces = ["What to keep\nA clear story.\nWhat to work on\nNumbers.\nQuestions to ask them\nWho is on call?"];
      const done = await s.end(r.id);
      expect(done.outs.at(-1)).toMatchObject({ kind: "summary", view: { status: "done" } });

      const posts = fake.calls("POST", /chat\/completions/);
      expect(posts).toHaveLength(3);
      const body = posts[1]!.body as any;
      expect(posts[1]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect(body).toMatchObject({ model: "interviewer", stream: true, user: "person-1" });
      expect(body.messages.map((m: any) => m.role)).toEqual(["system", "user", "assistant", "user"]);
      expect(body.messages[3].content).toBe("I built one. Mail me at [removed].");
      // Nothing with a contact detail reached golem, in any of the three calls.
      for (const post of posts) for (const secret of [EMAIL, PHONE, STREET, "jobs@acme", "press@acme", "kimsample"]) expect(JSON.stringify(post.body)).not.toContain(secret);
      expect((posts[2]!.body as any).messages.at(-1)).toEqual({ role: "user", content: END_PROMPT });
    } finally {
      fake.stop();
    }
  });

  test("a stop reaches golem as a closed connection, and the turn is over", async () => {
    const fake = new FakeServe();
    try {
      const runs = httpRuns({ url: fake.url, key: KEY, user: "person-1", sleep: async () => undefined });
      const s = setup({ hub: hubOf(runs) });
      await s.card();
      const r = await s.start();
      fake.chat.pieces = ["Tell me about ", "yourself."];
      fake.chat.hang = true;
      const res = await s.app(new Request(`http://x/api/rehearsals/${r.id}/turn`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
      const reader = res.body!.getReader();
      let got = "";
      while (!got.includes("yourself")) got += new TextDecoder().decode((await reader.read()).value);
      expect((await s.call("POST", `/api/rehearsals/${r.id}/stop`)).body).toEqual({ stopped: true });
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        got += new TextDecoder().decode(chunk.value);
      }
      expect(s.outs(got).at(-1)).toMatchObject({ kind: "stopped", message: { content: "Tell me about yourself.", stopped: true } });
      await until(() => fake.chat.cancelled === 1, "golem to see the stream closed");
    } finally {
      fake.stop();
    }
  });

  test("golem refusing the call is said in its words", async () => {
    const fake = new FakeServe();
    try {
      fake.chat.agents = [];
      const runs = httpRuns({ url: fake.url, key: KEY, user: "person-1", sleep: async () => undefined });
      const s = setup({ hub: hubOf(runs) });
      await s.card();
      const r = await s.start();
      const res = await s.say(r.id);
      expect(res.outs.at(-1)).toMatchObject({ kind: "error", restore: null });
      expect(res.outs.at(-1).message).toContain("no agent named interviewer");
    } finally {
      fake.stop();
    }
  });
});
