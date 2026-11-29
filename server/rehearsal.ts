import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { stripContacts } from "./golem/strip.ts";
import type { ChatMessage, GolemRuns } from "./golem/types.ts";
import { ensurePerson, PERSON, readProfile, type Profile } from "./profile.ts";
import { profilePayload } from "./scoring.ts";

/**
 * Interview rehearsal: a chat with golem's `interviewer` agent about one posting. golem's chat is
 * stateless, so newmonday keeps the conversation (`rehearsals`, `rehearsal_messages`) and sends the
 * history every turn: the briefing first, then the last turns, capped.
 *
 * What goes to golem has the contact details taken out, the briefing and the person's answers
 * alike. The person's own words stay as typed in the database and on the screen.
 */

export const AGENT = "interviewer";
export const MAX_ANSWER = 4000;
/** Of the conversation, the last messages sent each turn, and at most this many characters of them. */
export const KEEP_MESSAGES = 16;
export const KEEP_CHARS = 12_000;

const MAX_POSTING_TEXT = 12_000;
const MAX_RESEARCH = 6000;
const MAX_DRAFT = 3000;

/** What the person "says" to get the first question; the app never shows it. */
export const OPENING = "I am ready. Ask me the first question.";
/** What the app says to get the summary. The agent's instructions name the three headings. */
export const END_PROMPT = "That is the end of the rehearsal. Do not ask another question. Write the summary now, with the three headings from your instructions.";

/** The stages a card is rehearsed from, without asking. */
export const REHEARSE_FROM: readonly string[] = ["applied", "interview", "offer"];

export type Msg = { id: number; role: "assistant" | "user"; content: string; stopped: boolean; at: string };
export type RehearsalView = {
  id: number;
  posting: number;
  title: string;
  company: string;
  status: "open" | "done";
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  messages: Msg[];
  /** How many answers the person gave. */
  answers: number;
  /** A turn runs now (golem is writing). */
  running: boolean;
};
export type RehearsalRow = { id: number; status: "open" | "done"; startedAt: string; endedAt: string | null; answers: number; hasSummary: boolean };
export type CardRow = { application: number; posting: number; title: string; company: string; stage: string; rehearsals: number; last: string | null; open: number | null };

/** What the page hears from a turn: pieces of the answer, then how it ended. */
export type TurnOut =
  | { kind: "delta"; text: string }
  | { kind: "done"; message: Msg }
  | { kind: "summary"; view: RehearsalView }
  | { kind: "stopped"; message: Msg | null; restore: string | null }
  | { kind: "error"; message: string; kept: Msg | null; restore: string | null };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const cap = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

type Row = { id: number; posting: number; title: string; company: string; status: "open" | "done"; briefing: string; summary: string | null; started_at: string; ended_at: string | null };
const SELECT = "SELECT r.id, r.posting, p.title, p.company, r.status, r.briefing, r.summary, r.started_at, r.ended_at FROM rehearsals r JOIN postings p ON p.id = r.posting";
const rowOf = (db: Database, id: number): Row | null => db.query(`${SELECT} WHERE r.id = ?`).get(id) as Row | null;

/** The turns that run now, by rehearsal: one at a time for each. */
const running = new Map<number, AbortController>();

const messagesOf = (db: Database, id: number): Msg[] =>
  (db.query("SELECT id, role, content, stopped, at FROM rehearsal_messages WHERE rehearsal = ? ORDER BY id").all(id) as { id: number; role: "assistant" | "user"; content: string; stopped: number; at: string }[]).map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    stopped: m.stopped === 1,
    at: m.at,
  }));

function viewOf(db: Database, r: Row): RehearsalView {
  const messages = messagesOf(db, r.id);
  return {
    id: r.id,
    posting: r.posting,
    title: r.title,
    company: r.company,
    status: r.status,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    summary: r.summary,
    messages,
    answers: messages.filter((m) => m.role === "user").length,
    running: running.has(r.id),
  };
}

export function rehearsal(db: Database, id: number): RehearsalView {
  const r = rowOf(db, id);
  if (!r) throw new Refused("no such rehearsal", 404);
  return viewOf(db, r);
}

/** The cards to rehearse: those from "applied" on, or every card when `all`. Rehearsals counted by posting. */
export function rehearsalCards(db: Database, all: boolean): CardRow[] {
  const stages = all ? "" : `WHERE a.stage IN (${REHEARSE_FROM.map((s) => `'${s}'`).join(", ")})`;
  return db
    .query(
      `SELECT a.id AS application, a.posting, p.title, p.company, a.stage,
         (SELECT COUNT(*) FROM rehearsals r WHERE r.posting = a.posting) AS rehearsals,
         (SELECT MAX(r.started_at) FROM rehearsals r WHERE r.posting = a.posting) AS last,
         (SELECT r.id FROM rehearsals r WHERE r.posting = a.posting AND r.status = 'open' ORDER BY r.id DESC LIMIT 1) AS open
       FROM applications a JOIN postings p ON p.id = a.posting ${stages}
       ORDER BY CASE a.stage WHEN 'interview' THEN 0 WHEN 'applied' THEN 1 WHEN 'offer' THEN 2 ELSE 3 END, a.position, a.id`,
    )
    .all() as CardRow[];
}

/** One card's earlier rehearsals, newest first, with the card's header. */
export function rehearsalsOfCard(db: Database, posting: number): { card: CardRow; rehearsals: RehearsalRow[] } {
  const card = rehearsalCards(db, true).find((c) => c.posting === posting);
  if (!card) throw new Refused("this posting has no card on the pipeline", 404);
  const rows = db
    .query(
      `SELECT r.id, r.status, r.started_at AS startedAt, r.ended_at AS endedAt, r.summary IS NOT NULL AND r.summary <> '' AS hasSummary,
         (SELECT COUNT(*) FROM rehearsal_messages m WHERE m.rehearsal = r.id AND m.role = 'user') AS answers
       FROM rehearsals r WHERE r.posting = ? ORDER BY r.id DESC`,
    )
    .all(posting) as { id: number; status: "open" | "done"; startedAt: string; endedAt: string | null; hasSummary: number; answers: number }[];
  return { card, rehearsals: rows.map((r) => ({ ...r, hasSummary: r.hasSummary === 1 })) };
}

/** Can golem chat now? The screen shows the reason when not. */
export async function chatState(hub: GolemHub): Promise<{ golem: { available: boolean; reason: string | null }; chat: { supported: boolean; reason: string | null } }> {
  try {
    const runs = await hub.get();
    return { golem: { available: true, reason: null }, chat: runs.canChat ? { supported: true, reason: null } : { supported: false, reason: SOCKET_REASON } };
  } catch (e) {
    return { golem: { available: false, reason: reason(e) }, chat: { supported: false, reason: null } };
  }
}

export const SOCKET_REASON = "newmonday reaches golem over its socket, and the socket cannot chat with an agent. Start newmonday against golem serve (GOLEM_URL and GOLEM_KEY) to rehearse.";

/** The first message of every turn: who is being interviewed for what, with what golem already knows. Contact details are out. */
export function buildBriefing(db: Database, posting: number): string {
  const p = db.query("SELECT title, company, place_label AS place, text FROM postings WHERE id = ?").get(posting) as { title: string; company: string; place: string; text: string } | null;
  if (!p) throw new Refused("no such posting", 404);
  ensurePerson(db);
  const who = db.query("SELECT profile FROM people WHERE id = ?").get(PERSON) as { profile: string };
  let profile: Profile;
  try {
    profile = readProfile(JSON.parse(who.profile), false) ?? readProfile({}, false)!;
  } catch {
    profile = readProfile({}, false)!;
  }
  const prep = db
    .query("SELECT research, draft FROM preparations WHERE posting = ? AND (research <> '' OR draft IS NOT NULL) ORDER BY (status IN ('kept', 'revised')) DESC, id DESC LIMIT 1")
    .get(posting) as { research: string; draft: string | null } | null;
  let draft: Record<string, unknown> = {};
  try {
    const parsed: unknown = prep?.draft ? JSON.parse(prep.draft) : null;
    if (isObj(parsed)) draft = parsed;
  } catch {
    // an unreadable draft is left out
  }
  const lines: string[] = [
    `You are interviewing a job seeker for this posting. Ask one question at a time, as the company would.`,
    ``,
    `Posting: ${p.title} at ${p.company}${p.place && p.place !== "?" ? ` (${p.place})` : ""}`,
    p.text.trim() ? `The posting says:\n${cap(p.text.trim(), MAX_POSTING_TEXT)}` : `The posting has no text; work from the title and the company.`,
  ];
  if (prep?.research.trim()) lines.push(``, `What is known about the company:\n${cap(prep.research.trim(), MAX_RESEARCH)}`);
  if (typeof draft["letter"] === "string" && draft["letter"].trim()) lines.push(``, `The person's application letter, as they kept it:\n${cap(draft["letter"].trim(), MAX_DRAFT)}`);
  if (Array.isArray(draft["answers"]) && draft["answers"].length) {
    const qa = draft["answers"].filter(isObj).map((a) => `- ${String(a["question"] ?? "")}: ${String(a["answer"] ?? "")}`);
    if (qa.length) lines.push(``, `Answers they gave in the application form:\n${cap(qa.join("\n"), MAX_DRAFT)}`);
  }
  const profileLines = Object.entries(profilePayload(profile))
    .filter(([, v]) => (Array.isArray(v) ? v.length > 0 : typeof v === "number" ? v > 0 : Boolean(v)))
    .map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
  lines.push(``, profileLines.length ? `About the person:\n${profileLines.join("\n")}` : `The person has not filled in a profile; do not assume anything about them.`);
  return stripContacts(lines.join("\n"));
}

/**
 * What goes to golem for the next call: the briefing as one `system` message, then the opening, then
 * the conversation, of which only the last `KEEP_MESSAGES` and `KEEP_CHARS` are kept. The person's
 * answers have their contact details taken out. `last` is the person's final message of the call.
 */
export function historyFor(briefing: string, messages: Pick<Msg, "role" | "content">[], last: string): ChatMessage[] {
  const all: ChatMessage[] = [{ role: "user", content: OPENING }, ...messages.map((m): ChatMessage => ({ role: m.role, content: m.role === "user" ? stripContacts(m.content) : m.content }))];
  if (last !== "") all.push({ role: "user", content: stripContacts(last) });
  let from = all.length;
  let chars = 0;
  while (from > 0 && all.length - from < KEEP_MESSAGES) {
    const size = all[from - 1]!.content.length;
    if (chars + size > KEEP_CHARS && from < all.length) break;
    chars += size;
    from--;
  }
  const kept = all.slice(from);
  const note = from > 0 ? "\n\n(The earlier turns of this rehearsal are left out to keep it short. Go on from the turns below.)" : "";
  return [{ role: "system", content: briefing + note }, ...kept];
}

/** Start a rehearsal of a card. One open rehearsal per card: ask again and it is a 409. Needs golem's chat. */
export async function startRehearsal(db: Database, hub: GolemHub, posting: number, now: Date): Promise<RehearsalView> {
  const find = () => rehearsalCards(db, true).find((c) => c.posting === posting);
  if (!find()) throw new Refused("this posting has no card on the pipeline", 404);
  const state = await chatState(hub);
  if (!state.golem.available) throw new GolemUnavailable(state.golem.reason ?? "golem is not available");
  if (!state.chat.supported) throw new Refused(state.chat.reason ?? "golem cannot chat", 503);
  // Checked after the await and followed by no other one, so two starts cannot both pass.
  if (find()?.open !== null) throw new Refused("a rehearsal of this card is open: go on with it or end it first", 409);
  const briefing = buildBriefing(db, posting);
  const id = Number(db.query("INSERT INTO rehearsals (person, posting, briefing, started_at) VALUES (?, ?, ?, ?)").run(PERSON, posting, briefing, now.toISOString()).lastInsertRowid);
  return rehearsal(db, id);
}

/** A turn that is allowed to start: it holds the rehearsal's lock until `events()` ends. */
export type Turn = { events: () => AsyncGenerator<TurnOut>; stop: () => void };

function release(id: number, ctl: AbortController): void {
  if (running.get(id) === ctl) running.delete(id);
}

/**
 * One turn: the person's answer (empty for the opening question), or `end` for the summary. Checks
 * everything that makes a turn refused, takes the lock and saves the answer. Throws `Refused` (404, 409, 400),
 * `GolemUnavailable`, or golem's own error. Nothing was saved then.
 */
export async function beginTurn(db: Database, hub: GolemHub, id: number, body: unknown, end: boolean, now: () => Date = () => new Date()): Promise<Turn> {
  const row = rowOf(db, id);
  if (!row) throw new Refused("no such rehearsal", 404);
  if (row.status !== "open") throw new Refused("this rehearsal has ended", 409);
  if (running.has(id)) throw new Refused("golem is still answering: wait for it or stop it first", 409);
  const b = isObj(body) ? body : {};
  const text = end ? "" : typeof b["text"] === "string" ? b["text"].trim() : "";
  if (!end && typeof b["text"] !== "undefined" && typeof b["text"] !== "string") throw new Refused("the answer must be text");
  if (text.length > MAX_ANSWER) throw new Refused(`an answer is longer than ${MAX_ANSWER} characters`);
  const before = messagesOf(db, id);
  if (!end && text === "" && before.length > 0) throw new Refused("write your answer first");
  if (!end && text !== "" && before.length === 0) throw new Refused("the interviewer asks the first question; ask for it first");
  if (!end && text !== "" && before.at(-1)?.role === "user") throw new Refused("the interviewer has not answered your last answer yet", 409);
  if (!end && text !== "" && before.at(-1)?.role !== "assistant") throw new Refused("wait for the interviewer's question", 409);
  const ctl = new AbortController();
  running.set(id, ctl);
  let runs: GolemRuns;
  try {
    // End with nothing said: no call to golem, just close it.
    if (end && before.every((m) => m.role !== "user")) {
      release(id, ctl);
      return {
        stop: () => undefined,
        async *events() {
          db.query("UPDATE rehearsals SET status = 'done', ended_at = ?, summary = NULL WHERE id = ?").run(now().toISOString(), id);
          yield { kind: "summary", view: rehearsal(db, id) };
        },
      };
    }
    runs = await hub.get();
    if (!runs.canChat) throw new Refused(SOCKET_REASON, 503);
  } catch (e) {
    release(id, ctl);
    throw e;
  }
  let userId: number | null = null;
  if (text !== "") userId = Number(db.query("INSERT INTO rehearsal_messages (rehearsal, role, content, at) VALUES (?, 'user', ?, ?)").run(id, text, now().toISOString()).lastInsertRowid);
  const sent = historyFor(row.briefing, before, end ? END_PROMPT : text);
  return {
    stop: () => ctl.abort(),
    async *events(): AsyncGenerator<TurnOut> {
      let said = "";
      const ended = (kind: "stopped" | "error", message: string): TurnOut => {
        // A summary that was cut short is not kept: the person can ask for it again.
        const kept = end ? null : saveAnswer(db, id, said, true, now());
        // No text came: the person's answer was not heard, so take it back and give it to them to send again.
        let restore: string | null = null;
        if (kept === null && userId !== null && !end) {
          db.query("DELETE FROM rehearsal_messages WHERE id = ?").run(userId);
          restore = text;
        }
        return kind === "stopped" ? { kind, message: kept, restore } : { kind, message, kept, restore };
      };
      try {
        for await (const piece of runs.chat(AGENT, sent, { user: personUser(PERSON) }, ctl.signal)) {
          if (ctl.signal.aborted) break;
          said += piece;
          yield { kind: "delta", text: piece };
        }
        if (ctl.signal.aborted) {
          yield ended("stopped", "");
        } else if (said.trim() === "") {
          yield ended("error", "golem sent an empty answer");
        } else if (end) {
          db.query("UPDATE rehearsals SET status = 'done', ended_at = ?, summary = ? WHERE id = ?").run(now().toISOString(), said.trim(), id);
          yield { kind: "summary", view: rehearsal(db, id) };
        } else {
          yield { kind: "done", message: saveAnswer(db, id, said, false, now())! };
        }
      } catch (e) {
        if (ctl.signal.aborted) yield ended("stopped", "");
        else yield ended("error", reason(e));
      } finally {
        release(id, ctl);
      }
    },
  };
}

/** Keep what the interviewer said (the whole answer, or what came before a stop). Not for the summary. */
function saveAnswer(db: Database, id: number, text: string, stopped: boolean, now: Date): Msg | null {
  const said = text.trim();
  if (said === "") return null;
  const at = now.toISOString();
  const made = Number(db.query("INSERT INTO rehearsal_messages (rehearsal, role, content, stopped, at) VALUES (?, 'assistant', ?, ?, ?)").run(id, said, stopped ? 1 : 0, at).lastInsertRowid);
  return { id: made, role: "assistant", content: said, stopped, at };
}

/** Stop the turn that runs for a rehearsal. False when none runs. */
export function stopTurn(id: number): boolean {
  const ctl = running.get(id);
  if (!ctl) return false;
  ctl.abort();
  return true;
}
