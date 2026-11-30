import type { Database } from "bun:sqlite";
import { dayOf } from "./applications.ts";
import { freshLine } from "./feeds/fresh.ts";
import type { NightShift, NightView } from "./night.ts";
import { madeHeadline } from "./notes.ts";
import { PERSON } from "./profile.ts";

export type TodayMatch = { posting: number; title: string; company: string; place: string; score: number; verdict: string; state: string };
export type DraftWaiting = { id: number; posting: number; title: string; company: string };
export type CardDue = { id: number; posting: number; title: string; company: string; stage: string; nextStep: string; nextDate: string };

export type Today = {
  confirmed: boolean;
  /** Postings golem may score a night; 0 is off. */
  budget: number;
  hour: number;
  /** The next time the timer starts a night. */
  nextAt: string;
  /** The night under way or the last one; null before the first. */
  night: NightView | null;
  /** One line on how old the feed data is. */
  fresh: string;
  /** The newest brief: its headline (golem's, else made from the night's best matches), its text (plain text), its night's start. */
  brief: { headline: string; text: string; at: string; night: number } | null;
  top: TodayMatch[];
  needs: { drafts: DraftWaiting[]; due: CardDue[] };
  log: NightView[];
};

const MATCH = `SELECT m.posting, p.title, p.company, p.place_label AS place, m.score, m.verdict, m.state
  FROM matches m JOIN postings p ON p.id = m.posting WHERE m.person = ? AND p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = m.person)`;

/** What the Today page shows: the brief and the top of the last good night (the brief links to them), what needs the person, the last nights. */
export function today(db: Database, night: NightShift, now: Date): Today {
  const person = db.query("SELECT confirmed_at AS c, night_budget AS budget FROM people WHERE id = ?").get(PERSON) as { c: string | null; budget: number } | null;
  const log = night.recent(7);
  const withBrief = log.find((n) => n.brief !== "") ?? null;
  const top = withBrief
    ? withBrief.top.flatMap((id) => (db.query(`${MATCH} AND m.posting = ? AND m.state <> 'dismissed'`).get(PERSON, id) as TodayMatch | null) ?? [])
    : [];
  const drafts = db.query("SELECT q.id, q.posting, p.title, p.company FROM preparations q JOIN postings p ON p.id = q.posting WHERE q.status = 'waiting' ORDER BY q.id DESC LIMIT 10").all() as DraftWaiting[];
  const due = db
    .query(
      `SELECT a.id, a.posting, p.title, p.company, a.stage, a.next_step AS nextStep, a.next_date AS nextDate
       FROM applications a JOIN postings p ON p.id = a.posting
       WHERE a.next_date IS NOT NULL AND a.next_date <= ? AND a.stage <> 'closed' ORDER BY a.next_date, a.id LIMIT 10`,
    )
    .all(dayOf(now)) as CardDue[];
  return {
    confirmed: Boolean(person?.c),
    budget: person?.budget ?? 20,
    hour: night.hour(),
    nextAt: night.nextAt().toISOString(),
    night: night.current(),
    fresh: freshLine(db, now),
    brief: withBrief ? { headline: withBrief.headline || madeHeadline(top.filter((m) => m.verdict === "strong").length), text: withBrief.brief, at: withBrief.startedAt, night: withBrief.id } : null,
    top,
    needs: { drafts, due },
    log,
  };
}
