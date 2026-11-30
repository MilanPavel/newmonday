import type { Database } from "bun:sqlite";
import { dayOf, edit, Refused } from "./applications.ts";
import { awaitRun } from "./golem/await.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { companyKey } from "./prep.ts";
import { profileFor, scrub, scrubAll, secretsOf } from "./privacy.ts";
import { PERSON } from "./profile.ts";
import { finishRun } from "./scoring.ts";

/**
 * A debrief: what the person wrote after an interview and the questions they were asked. It feeds the next
 * round's pack (prep.ts reads the company's earlier debriefs) and builds the company's question bank. golem's
 * `thank_you` drafts a thank-you note from it; the note is a draft for the person to send themselves. The app
 * never sends anything, and a debrief is saved before golem is asked and whether or not golem answers.
 */

export type ThankYouStatus = "none" | "waiting" | "writing" | "ready" | "failed";
export type DebriefView = {
  id: number;
  application: number | null;
  company: string;
  title: string;
  round: number;
  kind: string;
  heldOn: string | null;
  body: string;
  questions: string[];
  thankYou: { status: ThankYouStatus; subject: string; body: string; error: string | null };
  createdAt: string;
};

const MAX_BODY = 20_000;
const MAX_QUESTIONS = 40;
const MAX_QUESTION = 500;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Row = { id: number; application: number | null; company: string; title: string; round: number; kind: string; held_on: string | null; body: string; thank_you_status: ThankYouStatus; thank_you_subject: string; thank_you: string; thank_you_error: string | null; created_at: string };

export function debrief(db: Database, id: number): DebriefView {
  const r = db.query("SELECT * FROM debriefs WHERE id = ? AND person = ?").get(id, PERSON) as Row | null;
  if (!r) throw new Refused("no such debrief", 404);
  const questions = (db.query("SELECT text FROM debrief_questions WHERE debrief = ? ORDER BY position").all(id) as { text: string }[]).map((q) => q.text);
  return {
    id,
    application: r.application,
    company: r.company,
    title: r.title,
    round: r.round,
    kind: r.kind,
    heldOn: r.held_on,
    body: r.body,
    questions,
    thankYou: { status: r.thank_you_status, subject: r.thank_you_subject, body: r.thank_you, error: r.thank_you_error },
    createdAt: r.created_at,
  };
}

export function debriefsOf(db: Database, application: number): DebriefView[] {
  return (db.query("SELECT id FROM debriefs WHERE person = ? AND application = ? ORDER BY round, id").all(PERSON, application) as { id: number }[]).map((r) => debrief(db, r.id));
}

function questionsIn(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const lines = typeof raw === "string" ? raw.split(/\r?\n/) : Array.isArray(raw) ? raw : null;
  if (lines === null || lines.some((l) => typeof l !== "string")) throw new Refused("the questions must be text, one per line");
  const out = (lines as string[]).map((l) => l.trim().replace(/^(?:[-*]|\d+[.)])\s+/, "")).filter(Boolean);
  if (out.length > MAX_QUESTIONS) throw new Refused(`at most ${MAX_QUESTIONS} questions`);
  if (out.some((l) => l.length > MAX_QUESTION)) throw new Refused(`a question is longer than ${MAX_QUESTION} characters`);
  return out;
}

export type ThankYouJob = { started: Promise<void>; done: Promise<void> };

export class Debriefs {
  private readonly jobs = new Map<number, ThankYouJob>();
  constructor(
    private readonly db: Database,
    private readonly hub: GolemHub,
    private readonly now: () => Date,
  ) {
    // A thank-you that was being written when the server stopped is asked for again on request.
    db.query("UPDATE debriefs SET thank_you_status = 'waiting', thank_you_error = 'the server stopped while this was written' WHERE thank_you_status = 'writing'").run();
  }

  async idle(): Promise<void> {
    while (this.jobs.size) await Promise.allSettled([...this.jobs.values()].map((j) => j.done));
  }

  /**
   * Save a debrief of a card (`application`), with the questions they asked, optionally the card's next step and date, and
   * ask golem for the thank-you draft. The debrief is saved first; golem being away only leaves the draft "waiting".
   */
  create(body: unknown): { debrief: DebriefView; thankYou: ThankYouJob } {
    const b = isObj(body) ? body : {};
    const application = b["application"];
    if (typeof application !== "number" || !Number.isInteger(application)) throw new Refused("say which card the debrief is of");
    const card = this.db.query("SELECT a.id, p.company, p.title, a.interview_round AS round, a.interview_kind AS kind, a.interview_date AS date FROM applications a JOIN postings p ON p.id = a.posting WHERE a.id = ?").get(application) as { id: number; company: string; title: string; round: number | null; kind: string; date: string | null } | null;
    if (!card) throw new Refused("no such application", 404);
    if (b["body"] !== undefined && typeof b["body"] !== "string") throw new Refused("the debrief must be text");
    const text = ((b["body"] as string | undefined) ?? "").trim();
    if (text.length > MAX_BODY) throw new Refused(`the debrief is longer than ${MAX_BODY} characters`);
    const questions = questionsIn(b["questions"]);
    if (!text && questions.length === 0) throw new Refused("write what happened or what they asked");
    const round = b["round"] === undefined ? (card.round ?? 1) : b["round"];
    if (typeof round !== "number" || !Number.isInteger(round) || round < 1 || round > 20) throw new Refused("the round must be a whole number from 1 to 20");
    const heldOn = b["heldOn"] === undefined || b["heldOn"] === null ? (card.date ?? dayOf(this.now())) : b["heldOn"];
    if (typeof heldOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(heldOn)) throw new Refused("heldOn must look like 2026-12-01");
    const at = this.now().toISOString();
    const id = this.db.transaction(() => {
      const made = Number(
        this.db
          .query("INSERT INTO debriefs (person, application, company_key, company, title, round, kind, held_on, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(PERSON, application, companyKey(card.company), card.company, card.title, round, card.kind, heldOn, text, at, at).lastInsertRowid,
      );
      questions.forEach((q, i) => this.db.query("INSERT INTO debrief_questions (debrief, position, text) VALUES (?, ?, ?)").run(made, i, q));
      // The card's next step and date are the person's to say; the same checks as an edit of the card.
      edit(this.db, application, { ...(b["nextStep"] !== undefined ? { nextStep: b["nextStep"] } : {}), ...(b["nextDate"] !== undefined ? { nextDate: b["nextDate"] } : {}) }, this.now());
      return made;
    })();
    const job = this.draftThankYou(id);
    return { debrief: debrief(this.db, id), thankYou: job };
  }

  /** Change what was written, the questions, or the thank-you draft the person edited. The draft is not asked for again. */
  update(id: number, body: unknown): DebriefView {
    debrief(this.db, id);
    const b = isObj(body) ? body : {};
    const sets: string[] = [];
    const args: string[] = [];
    if (b["body"] !== undefined) {
      if (typeof b["body"] !== "string" || b["body"].length > MAX_BODY) throw new Refused(`the debrief must be text of at most ${MAX_BODY} characters`);
      sets.push("body = ?");
      args.push(b["body"].trim());
    }
    for (const [key, column] of [["thankYouSubject", "thank_you_subject"], ["thankYou", "thank_you"]] as const) {
      if (b[key] === undefined) continue;
      if (typeof b[key] !== "string" || (b[key] as string).length > 5000) throw new Refused(`${key} must be text of at most 5000 characters`);
      sets.push(`${column} = ?`);
      args.push(b[key] as string);
    }
    const questions = b["questions"] === undefined ? null : questionsIn(b["questions"]);
    this.db.transaction(() => {
      if (sets.length) this.db.query(`UPDATE debriefs SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, this.now().toISOString(), id);
      if (questions) {
        this.db.query("DELETE FROM debrief_questions WHERE debrief = ?").run(id);
        questions.forEach((q, i) => this.db.query("INSERT INTO debrief_questions (debrief, position, text) VALUES (?, ?, ?)").run(id, i, q));
      }
    })();
    return debrief(this.db, id);
  }

  remove(id: number): void {
    debrief(this.db, id);
    this.db.query("DELETE FROM debriefs WHERE id = ?").run(id);
  }

  /** Ask golem for the thank-you draft again (or the first time, when golem was away). One at a time for a debrief. */
  draftThankYou(id: number): ThankYouJob {
    const held = this.jobs.get(id);
    if (held) return held;
    const d = debrief(this.db, id);
    this.db.query("UPDATE debriefs SET thank_you_status = 'writing', thank_you_error = NULL WHERE id = ?").run(id);
    let open!: () => void;
    const started = new Promise<void>((resolve) => (open = resolve));
    const job: ThankYouJob = { started, done: Promise.resolve() };
    this.jobs.set(id, job);
    job.done = this.write(id, d, open)
      .catch((e: unknown) => {
        this.db.query("UPDATE debriefs SET thank_you_status = 'failed', thank_you_error = ? WHERE id = ?").run(reason(e), id);
      })
      .finally(() => {
        open();
        this.jobs.delete(id);
      });
    return job;
  }

  private async write(id: number, d: DebriefView, open: () => void): Promise<void> {
    const set = (status: ThankYouStatus, error: string | null, subject?: string, body?: string): void => {
      this.db.query("UPDATE debriefs SET thank_you_status = ?, thank_you_error = ?, thank_you_subject = COALESCE(?, thank_you_subject), thank_you = COALESCE(?, thank_you), updated_at = ? WHERE id = ?").run(status, error, subject ?? null, body ?? null, this.now().toISOString(), id);
    };
    let runs;
    try {
      runs = await this.hub.get();
      await runs.check?.();
    } catch (e) {
      set("waiting", reason(e));
      open();
      return;
    }
    const secrets = secretsOf(this.db);
    let run: string;
    try {
      run = await runs.start(
        "thank_you",
        { company: d.company, title: d.title, round: d.round, kind: d.kind, debrief: scrub(d.body || "(nothing written; the questions below are what they asked)", secrets), questions: scrubAll(d.questions, secrets), profile: profileFor(this.db, secrets) },
        { user: personUser(PERSON) },
      );
    } catch (e) {
      set("failed", `golem did not start the run: ${reason(e)}`);
      open();
      return;
    }
    this.db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'thank_you', ?, 'submitted', ?)").run(run, PERSON, this.now().toISOString());
    this.db.query("UPDATE debriefs SET thank_you_run = ? WHERE id = ?").run(run, id);
    open();
    const settled = await awaitRun(runs, run);
    if (!settled.ok) {
      finishRun(this.db, run, settled.canceled ? "canceled" : "failed", settled.error, null, this.now());
      set("failed", settled.error);
      return;
    }
    const out = isObj(settled.output) ? settled.output : {};
    const body = typeof out["body"] === "string" ? out["body"].trim().slice(0, 5000) : "";
    if (!body) {
      finishRun(this.db, run, "failed", "golem wrote no note", null, this.now());
      set("failed", "golem wrote no note");
      return;
    }
    finishRun(this.db, run, "completed", null, null, this.now());
    set("ready", null, typeof out["subject"] === "string" ? out["subject"].trim().slice(0, 200) : "", body);
  }
}

export type BankQuestion = { text: string; times: number; lastRound: number; lastHeldOn: string | null };

/** The questions a company asked in the debriefs, the same question once with how many times it came up. */
export function companyBank(db: Database, company: string): BankQuestion[] {
  const rows = db
    .query(
      `SELECT q.text, d.round, d.held_on AS heldOn FROM debrief_questions q JOIN debriefs d ON d.id = q.debrief
       WHERE d.person = ? AND d.company_key = ? ORDER BY d.held_on, d.id, q.position`,
    )
    .all(PERSON, companyKey(company)) as { text: string; round: number; heldOn: string | null }[];
  const by = new Map<string, BankQuestion>();
  for (const r of rows) {
    const key = r.text.toLowerCase().replace(/\s+/g, " ").trim();
    const had = by.get(key);
    by.set(key, { text: had?.text ?? r.text, times: (had?.times ?? 0) + 1, lastRound: r.round, lastHeldOn: r.heldOn });
  }
  return [...by.values()].reverse();
}
