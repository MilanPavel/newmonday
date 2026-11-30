import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { awaitRun } from "./golem/await.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { profileFor, scrub, secretsOf } from "./privacy.ts";
import { ensurePerson, PERSON } from "./profile.ts";
import { finishRun } from "./scoring.ts";

/**
 * The story bank: a person's stories (Situation, Task, Action, Result and one number), used by every
 * prep pack. golem's `draft_stories` drafts them from the CV (contact details, the home town and the
 * salary floor taken out); the stories are the person's from then on and can be edited or deleted.
 * A pack maps what its posting asks for to a story, or to none; the mapping is kept on the pack.
 */

export type Story = { id: number; title: string; situation: string; task: string; action: string; result: string; number: string; draftedBy: "golem" | "you"; createdAt: string; updatedAt: string };
export type StoryAsk = { ask: string; story: number | null; note: string };

const MAX_STORIES = 60;
const FIELD = 1500;
const MAX_CV = 30_000;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const cap = (v: unknown, max = FIELD): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

type Row = { id: number; title: string; situation: string; task: string; action: string; result: string; number: string; drafted_by: "golem" | "you"; created_at: string; updated_at: string };
const view = (r: Row): Story => ({ id: r.id, title: r.title, situation: r.situation, task: r.task, action: r.action, result: r.result, number: r.number, draftedBy: r.drafted_by, createdAt: r.created_at, updatedAt: r.updated_at });

export const listStories = (db: Database): Story[] => (db.query("SELECT * FROM stories WHERE person = ? ORDER BY id").all(PERSON) as Row[]).map(view);

export function story(db: Database, id: number): Story {
  const r = db.query("SELECT * FROM stories WHERE id = ? AND person = ?").get(id, PERSON) as Row | null;
  if (!r) throw new Refused("no such story", 404);
  return view(r);
}

const FIELDS = ["title", "situation", "task", "action", "result", "number"] as const;

export function createStory(db: Database, body: unknown, now: Date, draftedBy: "golem" | "you" = "you"): Story {
  const b = isObj(body) ? body : {};
  const title = cap(b["title"], 200);
  if (!title) throw new Refused("a story needs a title");
  if ((db.query("SELECT COUNT(*) AS n FROM stories WHERE person = ?").get(PERSON) as { n: number }).n >= MAX_STORIES) throw new Refused(`the story bank holds at most ${MAX_STORIES} stories`, 409);
  for (const f of FIELDS) if (b[f] !== undefined && typeof b[f] !== "string") throw new Refused(`${f} must be text`);
  ensurePerson(db);
  const at = now.toISOString();
  const id = Number(
    db
      .query("INSERT INTO stories (person, title, situation, task, action, result, number, drafted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(PERSON, title, cap(b["situation"]), cap(b["task"]), cap(b["action"]), cap(b["result"]), cap(b["number"], 80), draftedBy, at, at).lastInsertRowid,
  );
  return story(db, id);
}

/** The person edits a story. Whoever drafted it, it is theirs from then on. */
export function updateStory(db: Database, id: number, body: unknown, now: Date): Story {
  story(db, id);
  const b = isObj(body) ? body : {};
  const sets: string[] = [];
  const args: string[] = [];
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (typeof b[f] !== "string") throw new Refused(`${f} must be text`);
    const v = cap(b[f], f === "title" ? 200 : f === "number" ? 80 : FIELD);
    if (f === "title" && !v) throw new Refused("a story needs a title");
    sets.push(`${f} = ?`);
    args.push(v);
  }
  if (sets.length) db.query(`UPDATE stories SET ${sets.join(", ")}, drafted_by = 'you', updated_at = ? WHERE id = ?`).run(...args, now.toISOString(), id);
  return story(db, id);
}

/** Delete a story; packs that mapped an ask to it say "no story" for that ask. */
export function deleteStory(db: Database, id: number): void {
  story(db, id);
  db.transaction(() => {
    db.query("DELETE FROM stories WHERE id = ?").run(id);
    for (const p of db.query("SELECT id, story_map AS map FROM prep_packs WHERE story_map <> '[]'").all() as { id: number; map: string }[]) {
      const map = (JSON.parse(p.map) as (StoryAsk & { by?: string })[]).map((a) => (a.story === id ? { ...a, story: null, note: "the story was deleted" } : a));
      db.query("UPDATE prep_packs SET story_map = ? WHERE id = ?").run(JSON.stringify(map), p.id);
    }
  })();
}

/** The bank as the workflow gets it: a ref (`s<id>`) for each story, the person's town and floor out of the text. */
export function knownStories(db: Database): Record<string, string>[] {
  const secrets = secretsOf(db);
  return listStories(db).map((s) => ({ ref: `s${s.id}`, title: scrub(s.title, secrets), situation: scrub(s.situation, secrets), task: scrub(s.task, secrets), action: scrub(s.action, secrets), result: scrub(s.result, secrets), number: scrub(s.number, secrets) }));
}

export type Drafted = { added: number; asks: StoryAsk[] };

/**
 * Run `draft_stories`: new stories from the CV when `draft`, and with a `posting` the mapping of its asks. New stories
 * go into the bank (a title the bank has already is not added twice). Throws with the reason when golem or the run fails.
 */
export async function runDraftStories(db: Database, hub: GolemHub, opts: { posting?: { title: string; company: string; text: string }; draft: boolean }, now: Date): Promise<Drafted> {
  ensurePerson(db);
  const who = db.query("SELECT cv FROM people WHERE id = ?").get(PERSON) as { cv: string };
  if (!who.cv.trim()) throw new Refused("no CV is stored: add yours on the profile screen first", 409);
  const secrets = secretsOf(db);
  const runs = await hub.get();
  const id = await runs.start(
    "draft_stories",
    {
      profile: profileFor(db, secrets),
      cv: scrub(who.cv, secrets).slice(0, MAX_CV),
      stories: knownStories(db),
      draft: opts.draft,
      ...(opts.posting ? { posting: { title: opts.posting.title, company: opts.posting.company, text: opts.posting.text.slice(0, 12_000) } } : {}),
    },
    { user: personUser(PERSON) },
  );
  db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'draft_stories', ?, 'submitted', ?)").run(id, PERSON, now.toISOString());
  const settled = await awaitRun(runs, id);
  if (!settled.ok) {
    finishRun(db, id, settled.canceled ? "canceled" : "failed", settled.error, null, now);
    throw new Error(settled.error);
  }
  const out = isObj(settled.output) ? settled.output : {};
  const refs = new Map<string, number>();
  for (const s of listStories(db)) refs.set(`s${s.id}`, s.id);
  let added = 0;
  db.transaction(() => {
    for (const raw of Array.isArray(out["stories"]) ? out["stories"] : []) {
      if (!isObj(raw) || typeof raw["ref"] !== "string" || !cap(raw["title"])) continue;
      const same = listStories(db).find((s) => s.title.toLowerCase() === cap(raw["title"], 200).toLowerCase());
      if (same) {
        refs.set(raw["ref"], same.id);
        continue;
      }
      try {
        refs.set(raw["ref"], createStory(db, raw, now, "golem").id);
        added++;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
      }
    }
  })();
  const asks: StoryAsk[] = [];
  for (const raw of Array.isArray(out["asks"]) ? out["asks"] : []) {
    if (!isObj(raw) || !cap(raw["ask"], 300)) continue;
    const ref = typeof raw["story"] === "string" ? raw["story"] : null;
    asks.push({ ask: cap(raw["ask"], 300), story: ref !== null ? (refs.get(ref) ?? null) : null, note: cap(raw["note"], 300) });
  }
  finishRun(db, id, "completed", null, { stories: added, asks: asks.length }, now);
  return { added, asks };
}

export type DraftView = { state: "idle" | "running" | "done" | "failed"; error: string | null; added: number; startedAt: string | null };

/** "Draft my stories from my CV": one at a time; the screen asks for its state. A failure never touches the stories the person has. */
export class StoryDrafter {
  private v: DraftView = { state: "idle", error: null, added: 0, startedAt: null };
  private job: Promise<void> = Promise.resolve();
  constructor(
    private readonly db: Database,
    private readonly hub: GolemHub,
    private readonly now: () => Date,
  ) {}

  view(): DraftView {
    return { ...this.v };
  }

  idle(): Promise<void> {
    return this.job;
  }

  start(): DraftView {
    if (this.v.state === "running") throw new Refused("golem is drafting your stories already", 409);
    this.v = { state: "running", error: null, added: 0, startedAt: this.now().toISOString() };
    this.job = runDraftStories(this.db, this.hub, { draft: true }, this.now()).then(
      (d) => void (this.v = { ...this.v, state: "done", added: d.added }),
      (e: unknown) => void (this.v = { ...this.v, state: "failed", error: e instanceof Error ? e.message : String(e) }),
    );
    return this.view();
  }
}
