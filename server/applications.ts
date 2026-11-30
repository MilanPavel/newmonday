import { MINE } from "./mcp.ts";
import type { Database } from "bun:sqlite";
import { DEFAULT_HOME } from "./feeds/home.ts";

export const STAGES = ["saved", "drafting", "applied", "interview", "offer", "closed"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (s: unknown): s is Stage => STAGES.includes(s as Stage);

export type Application = {
  id: number;
  posting: number;
  title: string;
  company: string;
  place: string;
  /** The link to the ad; null when the card was added by hand without one. */
  url: string | null;
  stage: Stage;
  position: number;
  note: string;
  nextStep: string;
  nextDate: string | null;
  stageSince: string;
  /** Whole days since the card entered its stage. */
  days: number;
  history: { from: Stage | null; to: Stage; at: string }[];
  /** The latest application draft golem prepared for this posting: null when none was asked for. */
  studio: { id: number; status: string } | null;
  /** The feed no longer lists the ad. The card stays. */
  adClosed: boolean;
};

export type Board = { today: string; stages: readonly Stage[]; applications: Application[] };

export class Refused extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** The local calendar day, as YYYY-MM-DD. */
export const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const validDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(new Date(`${s}T12:00:00`)) === s;

/** The one person's id; the row is made on first use, at the default home, so the foreign key holds before a profile exists. */
function personId(db: Database): number {
  const row = db.query("SELECT id FROM people ORDER BY id LIMIT 1").get() as { id: number } | null;
  if (row) return row.id;
  return Number(db.query("INSERT INTO people (name, home_place, scope) VALUES ('me', ?, ?)").run(DEFAULT_HOME.place, DEFAULT_HOME.scope).lastInsertRowid);
}

type Row = {
  id: number;
  posting: number;
  title: string;
  company: string;
  place: string;
  url: string;
  stage: string;
  position: number;
  note: string;
  next_step: string;
  next_date: string | null;
  stage_since: string;
  ad_closed: number;
};

const SELECT = `SELECT a.id, a.posting, p.title, p.company, p.place_label AS place, p.url, a.stage, a.position, a.note, a.next_step, a.next_date, a.stage_since,
  p.closed_at IS NOT NULL AND p.feed <> 'manual' AS ad_closed
  FROM applications a JOIN postings p ON p.id = a.posting`;

export function board(db: Database, now: Date = new Date()): Board {
  const rows = db.query(`${SELECT} ORDER BY a.stage, a.position, a.id`).all() as Row[];
  const history = new Map<number, Application["history"]>();
  for (const h of db.query("SELECT application, from_stage, to_stage, at FROM application_history ORDER BY id").all() as { application: number; from_stage: Stage | null; to_stage: Stage; at: string }[]) {
    const list = history.get(h.application) ?? [];
    list.push({ from: h.from_stage, to: h.to_stage, at: h.at });
    history.set(h.application, list);
  }
  const studio = new Map<number, { id: number; status: string }>();
  for (const q of db.query("SELECT posting, id, status FROM preparations WHERE id IN (SELECT MAX(id) FROM preparations GROUP BY posting)").all() as { posting: number; id: number; status: string }[]) studio.set(q.posting, { id: q.id, status: q.status });
  const lanes = new Map<Stage, Application[]>(STAGES.map((s) => [s, []]));
  for (const r of rows) {
    const stage = isStage(r.stage) ? r.stage : "saved";
    lanes.get(stage)?.push({
      id: r.id,
      posting: r.posting,
      title: r.title,
      company: r.company,
      place: r.place,
      url: /^https?:\/\//.test(r.url) ? r.url : null,
      stage,
      position: 0,
      note: r.note,
      nextStep: r.next_step,
      nextDate: r.next_date,
      stageSince: r.stage_since,
      days: Math.max(0, Math.floor((+now - Date.parse(r.stage_since)) / 86_400_000)),
      history: history.get(r.id) ?? [],
      studio: studio.get(r.posting) ?? null,
      adClosed: r.ad_closed === 1,
    });
  }
  // Positions are dense, 0..n-1 in each stage, whatever the file holds.
  const applications = STAGES.flatMap((s) => (lanes.get(s) ?? []).map((a, i) => ({ ...a, position: i })));
  return { today: dayOf(now), stages: STAGES, applications };
}

/** Cards whose next date is today or past, not counting the closed ones. */
export function dueCount(db: Database, now: Date = new Date()): number {
  return (db.query("SELECT COUNT(*) AS n FROM applications WHERE next_date IS NOT NULL AND next_date <= ? AND stage <> 'closed'").get(dayOf(now)) as { n: number }).n;
}

export type NewApplication = { posting?: unknown; title?: unknown; company?: unknown; url?: unknown; stage?: unknown };

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Add a card at the bottom of a stage, from a posting id or by hand. Returns the new id. */
export function create(db: Database, input: NewApplication, now: Date = new Date()): number {
  const stage = input.stage === undefined ? "saved" : input.stage;
  if (!isStage(stage)) throw new Refused("that stage does not exist");
  const at = now.toISOString();
  return db.transaction(() => {
    const person = personId(db);
    let posting: number;
    if (input.posting !== undefined) {
      posting = Number(input.posting);
      if (!Number.isInteger(posting) || !db.query(`SELECT 1 FROM postings WHERE id = ? AND ${MINE}`).get(posting)) throw new Refused("no such posting", 404);
    } else {
      const title = text(input.title, 200);
      const company = text(input.company, 120);
      const url = text(input.url, 500);
      if (!title || !company) throw new Refused("a title and a company are needed");
      if (url && !/^https?:\/\/\S+$/.test(url)) throw new Refused("the link must start with http:// or https://");
      // A card added by hand is a posting of its own, closed so the feeds' counts stay the feeds' counts.
      posting = Number(
        db
          .query("INSERT INTO postings (feed, company, title, url, first_seen, last_seen, closed_at) VALUES ('manual', ?, ?, ?, ?, ?, ?)")
          .run(company, title, url || `manual:${crypto.randomUUID()}`, at, at, at).lastInsertRowid,
      );
    }
    if (db.query("SELECT 1 FROM applications WHERE person = ? AND posting = ?").get(person, posting)) throw new Refused("that posting is already on the board", 409);
    const end = (db.query("SELECT COUNT(*) AS n FROM applications WHERE stage = ?").get(stage) as { n: number }).n;
    const id = Number(
      db.query("INSERT INTO applications (person, posting, stage, position, stage_since, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(person, posting, stage, end, at, at, at).lastInsertRowid,
    );
    db.query("INSERT INTO application_history (application, from_stage, to_stage, at) VALUES (?, NULL, ?, ?)").run(id, stage, at);
    return id;
  })();
}

const ids = (db: Database, stage: Stage): number[] => (db.query("SELECT id FROM applications WHERE stage = ? ORDER BY position, id").all(stage) as { id: number }[]).map((r) => r.id);

/** Move a card to a stage at an index (past the end means the bottom). Positions stay dense in both stages. */
export function move(db: Database, id: number, stage: unknown, index: unknown, now: Date = new Date()): void {
  if (!isStage(stage)) throw new Refused("that stage does not exist");
  const at = now.toISOString();
  db.transaction(() => {
    const card = db.query("SELECT stage FROM applications WHERE id = ?").get(id) as { stage: Stage } | null;
    if (!card) throw new Refused("no such application", 404);
    const target = ids(db, stage).filter((x) => x !== id);
    const raw = index === undefined || index === null ? target.length : Number(index);
    if (!Number.isInteger(raw)) throw new Refused("the index must be a whole number");
    target.splice(Math.min(Math.max(raw, 0), target.length), 0, id);
    const set = db.query("UPDATE applications SET stage = ?, position = ? WHERE id = ?");
    target.forEach((x, i) => set.run(stage, i, x));
    if (card.stage !== stage) {
      ids(db, card.stage).forEach((x, i) => set.run(card.stage, i, x));
      db.query("UPDATE applications SET stage_since = ?, updated_at = ? WHERE id = ?").run(at, at, id);
      db.query("INSERT INTO application_history (application, from_stage, to_stage, at) VALUES (?, ?, ?, ?)").run(id, card.stage, stage, at);
    }
  })();
}

export type Edit = { note?: unknown; nextStep?: unknown; nextDate?: unknown };

export function edit(db: Database, id: number, input: Edit, now: Date = new Date()): void {
  if (!db.query("SELECT 1 FROM applications WHERE id = ?").get(id)) throw new Refused("no such application", 404);
  const sets: string[] = [];
  const args: (string | null)[] = [];
  if (input.note !== undefined) {
    if (typeof input.note !== "string") throw new Refused("the note must be text");
    sets.push("note = ?");
    args.push(input.note.slice(0, 5000));
  }
  if (input.nextStep !== undefined) {
    if (typeof input.nextStep !== "string") throw new Refused("the next step must be text");
    sets.push("next_step = ?");
    args.push(input.nextStep.trim().slice(0, 200));
  }
  if (input.nextDate !== undefined) {
    if (input.nextDate !== null && input.nextDate !== "" && (typeof input.nextDate !== "string" || !validDate(input.nextDate))) throw new Refused("the date must look like 2026-12-01");
    sets.push("next_date = ?");
    args.push(input.nextDate === "" ? null : (input.nextDate as string | null));
  }
  if (!sets.length) return;
  db.query(`UPDATE applications SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now.toISOString(), id);
}

export function remove(db: Database, id: number): void {
  db.transaction(() => {
    const card = db.query("SELECT stage FROM applications WHERE id = ?").get(id) as { stage: Stage } | null;
    if (!card) throw new Refused("no such application", 404);
    db.query("DELETE FROM applications WHERE id = ?").run(id);
    const set = db.query("UPDATE applications SET position = ? WHERE id = ?");
    ids(db, card.stage).forEach((x, i) => set.run(i, x));
  })();
}
