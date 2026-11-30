import type { Database } from "bun:sqlite";
import { dayOf, interviewOf, Refused, type Interview } from "./applications.ts";
import { awaitRun } from "./golem/await.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { noteResearcher, REFUSED_WORDS } from "./researcher.ts";
import { profileFor, scrub, scrubAll, secretsOf, type Secrets } from "./privacy.ts";
import { ensurePerson, PERSON } from "./profile.ts";
import { finishRun } from "./scoring.ts";
import { listStories, runDraftStories, type StoryAsk } from "./stories.ts";

/**
 * Interview prep packs: one for each card and round, and one without a posting ("the usual questions").
 * golem's `prep_pack` researches the company and writes the pack; `draft_stories` maps what the posting asks
 * for to the person's stories. The pack keeps what golem wrote (`content`), and what is the person's apart
 * from it: their notes, the gaps they ticked, how far each question is practised, the questions they added.
 *
 * A pack is built when a card gets an interview date, on request, and by the night shift before the day. golem
 * being away never blocks anything: the pack waits ("waiting for golem") and is built on request. What goes to
 * golem passes `privacy.ts`; the salary floor and the interview's place are never sent.
 */

export type PackStatus = "waiting" | "building" | "ready" | "failed" | "canceled";
export type PackKind = "posting" | "usual";
export const QSTATES = ["new", "thin", "ok", "strong"] as const;
export type QState = (typeof QSTATES)[number];
export const DEFAULT_CAP = 2;
export const MAX_CAP = 10;
const MAX_NOTES = 20_000;
const MAX_QUESTION = 500;
const MAX_QUESTIONS = 60;

export type Source = { n: number; url: string; title: string; date: string };
export type Why = { kind: string; text: string; sources: number[] };
export type Content = {
  facts: { text: string; sources: number[] }[];
  sources: Source[];
  process: { name: string; detail: string; origin: "their page" | "your notes"; sources: number[] }[];
  questions: { text: string; rank: number; why: Why[] }[];
  gaps: { gap: string; say: string; study: string[]; askBack: string }[];
  askThem: string[];
  money: { kind: "posting" | "public" | "say"; text: string; source: number | null }[];
};
/** `kind: "refused"`: golem's researcher may not use the web (the pack is not at fault). */
export type Missing = { part: "research" | "stories"; reason: string; kind?: "failed" | "refused" };
export type Step = { key: string; title: string; status: string };

export type QuestionView = { id: number; text: string; rank: number; why: Why[]; addedBy: "golem" | "you"; practised: number; state: QState; lastPractised: string | null };
export type ReadyItem = { key: "company" | "process" | "questions" | "stories" | "gaps" | "ask" | "money"; state: "ok" | "half" | "no"; label: string; done: number; total: number };
export type Ready = { items: ReadyItem[]; percent: number };

export type PackView = {
  id: number;
  kind: PackKind;
  status: PackStatus;
  /** Why it is waiting or failed. */
  error: string | null;
  application: number | null;
  posting: number | null;
  title: string;
  company: string;
  round: number;
  interview: Interview | null;
  /** Whole days from today to the interview; negative when it was. Null without a date. */
  daysTo: number | null;
  steps: Step[];
  builtAt: string | null;
  /** The parts golem could not make: the pack is partial. */
  missing: Missing[];
  sources: Source[];
  facts: Content["facts"];
  process: Content["process"];
  questions: QuestionView[];
  gaps: (Content["gaps"][number] & { done: boolean })[];
  /** What the posting asks for and the story that answers it, null for "no story". */
  stories: { ask: string; story: { id: number; title: string; number: string } | null; note: string; by: "golem" | "you" }[];
  askThem: string[];
  money: { lines: Content["money"]; floorSet: boolean };
  notes: string;
  debriefs: { id: number; round: number; heldOn: string | null }[];
  ready: Ready;
};

type PackRow = {
  id: number;
  application: number | null;
  kind: PackKind;
  round: number;
  status: PackStatus;
  error: string | null;
  run: string | null;
  steps: string;
  content: string | null;
  research: string;
  missing: string;
  story_map: string;
  gaps_done: string;
  notes: string;
  day_refreshed: string | null;
  built_at: string | null;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 2000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && (n as number) > 0).slice(0, 20) : []);
const list = (v: unknown, max = 20, len = 500): string[] => (Array.isArray(v) ? v.map((x) => text(x, len)).filter(Boolean).slice(0, max) : []);
const parse = <T>(json: string | null, fallback: T): T => {
  try {
    return json === null ? fallback : (JSON.parse(json) as T);
  } catch {
    return fallback;
  }
};
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
export const companyKey = (company: string): string => norm(company);

/** golem's pack as the app keeps it, or null when it is not one. Everything in it is text or a number; addresses are http(s) only. */
export function readContent(raw: unknown): Content | null {
  if (!isObj(raw) || !Array.isArray(raw["questions"])) return null;
  const arr = (k: string): Record<string, unknown>[] => (Array.isArray(raw[k]) ? (raw[k] as unknown[]).filter(isObj) : []);
  const sources: Source[] = arr("sources")
    .map((s) => ({ n: Number(s["n"]), url: text(s["url"], 500), title: text(s["title"], 300), date: text(s["date"], 40) }))
    .filter((s) => Number.isInteger(s.n) && s.n > 0 && /^https?:\/\/\S+$/.test(s.url));
  const known = new Set(sources.map((s) => s.n));
  const only = (xs: number[]): number[] => xs.filter((n) => known.has(n));
  return {
    sources,
    facts: arr("facts").map((f) => ({ text: text(f["text"]), sources: only(nums(f["sources"])) })).filter((f) => f.text),
    process: arr("process")
      .map((s) => ({ name: text(s["name"], 200), detail: text(s["detail"]), origin: s["origin"] === "your notes" ? ("your notes" as const) : ("their page" as const), sources: only(nums(s["sources"])) }))
      .filter((s) => s.name),
    questions: arr("questions")
      .map((q, i) => ({
        text: text(q["text"], MAX_QUESTION),
        rank: Number.isInteger(q["rank"]) ? Number(q["rank"]) : i + 1,
        why: (Array.isArray(q["why"]) ? (q["why"] as unknown[]).filter(isObj) : []).map((w) => ({ kind: text(w["kind"], 20), text: text(w["text"], 300), sources: only(nums(w["sources"])) })),
      }))
      .filter((q) => q.text)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_QUESTIONS),
    gaps: arr("gaps").map((g) => ({ gap: text(g["gap"], 300), say: text(g["say"]), study: list(g["study"], 5, 300), askBack: text(g["ask_back"], 300) })).filter((g) => g.gap),
    askThem: list(raw["ask_them"], 12, 400),
    money: arr("money")
      .map((m) => ({ kind: m["kind"] === "public" ? ("public" as const) : m["kind"] === "say" ? ("say" as const) : ("posting" as const), text: text(m["text"], 400), source: Number.isInteger(m["source"]) && known.has(Number(m["source"])) ? Number(m["source"]) : null }))
      .filter((m) => m.text && (m.kind !== "public" || m.source !== null)),
  };
}

const EMPTY: Content = { facts: [], sources: [], process: [], questions: [], gaps: [], askThem: [], money: [] };

// ----- reading -----

const packRow = (db: Database, id: number): PackRow | null => db.query("SELECT * FROM prep_packs WHERE id = ? AND person = ?").get(id, PERSON) as PackRow | null;

function mustPack(db: Database, id: number): PackRow {
  const r = packRow(db, id);
  if (!r) throw new Refused("no such prep pack", 404);
  return r;
}

type CardRow = { id: number; posting: number; title: string; company: string; text: string; stage: string; interview_date: string | null; interview_time: string | null; interview_minutes: number | null; interview_round: number | null; interview_rounds: number | null; interview_kind: string; interview_place: string };
const CARD = `SELECT a.id, a.posting, p.title, p.company, p.text, a.stage, a.interview_date, a.interview_time, a.interview_minutes, a.interview_round, a.interview_rounds, a.interview_kind, a.interview_place
  FROM applications a JOIN postings p ON p.id = a.posting`;
const cardOf = (db: Database, id: number): CardRow | null => db.query(`${CARD} WHERE a.id = ?`).get(id) as CardRow | null;

const days = (from: string, to: string): number => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

export function questionsOf(db: Database, pack: number): QuestionView[] {
  return (db.query("SELECT id, rank, text, why, added_by AS addedBy, practised, state, last_practised AS lastPractised FROM prep_questions WHERE pack = ? ORDER BY rank, id").all(pack) as (Omit<QuestionView, "why"> & { why: string })[]).map((q) => ({ ...q, why: parse<Why[]>(q.why, []) }));
}

/** What the Ready bar says, from what the pack and the person hold. Computed here, never stored. */
export function readyOf(kind: PackKind, c: Content, questions: QuestionView[], map: { story: unknown }[], gapsDone: number, floorSet: boolean, missing: Missing[]): Ready {
  const items: ReadyItem[] = [];
  const grade = (done: number, total: number): ReadyItem["state"] => (total > 0 && done === total ? "ok" : done > 0 ? "half" : "no");
  const practised = questions.filter((q) => q.practised > 0).length;
  const q: ReadyItem = { key: "questions", state: grade(practised, questions.length), label: `${practised} of ${questions.length} questions practised`, done: practised, total: questions.length };
  if (kind === "usual") return finish([q]);
  const research = missing.find((m) => m.part === "research");
  items.push({ key: "company", state: c.facts.length > 0 ? "ok" : "no", label: research ? "company not read" : "company read", done: c.facts.length, total: c.facts.length });
  items.push({ key: "process", state: c.process.length > 0 ? "ok" : "no", label: "the process", done: c.process.length, total: c.process.length });
  items.push(q);
  const covered = map.filter((m) => m.story !== null).length;
  items.push({ key: "stories", state: grade(covered, map.length), label: map.length ? `stories cover ${covered} of ${map.length} asks` : "stories not mapped", done: covered, total: map.length });
  items.push({ key: "gaps", state: c.gaps.length === 0 ? "ok" : grade(gapsDone, c.gaps.length), label: c.gaps.length ? `${gapsDone} of ${c.gaps.length} gaps prepared` : "no gap to prepare", done: gapsDone, total: c.gaps.length });
  items.push({ key: "ask", state: c.askThem.length > 0 ? "ok" : "no", label: "questions for them", done: c.askThem.length, total: c.askThem.length });
  items.push({ key: "money", state: floorSet ? "ok" : "no", label: "your number", done: floorSet ? 1 : 0, total: 1 });
  return finish(items);

  function finish(all: ReadyItem[]): Ready {
    const score = all.reduce((n, i) => n + (i.state === "ok" ? 1 : i.state === "half" ? 0.5 : 0), 0);
    return { items: all, percent: Math.round((100 * score) / all.length) };
  }
}

export function packView(db: Database, id: number, now: Date): PackView {
  const r = mustPack(db, id);
  const card = r.application === null ? null : cardOf(db, r.application);
  const c = parse<Content | null>(r.content, null) ?? EMPTY;
  const interview = card ? interviewOf(card) : null;
  const map = parse<(StoryAsk & { by?: "golem" | "you" })[]>(r.story_map, []);
  const bank = new Map(listStories(db).map((s) => [s.id, s]));
  const done = new Set(parse<string[]>(r.gaps_done, []));
  const gaps = c.gaps.map((g) => ({ ...g, done: done.has(g.gap) }));
  const missing = parse<Missing[]>(r.missing, []);
  const questions = questionsOf(db, id);
  const floorSet = secretsOf(db).floor !== null;
  const stories = map.map((m) => {
    const s = m.story === null ? undefined : bank.get(m.story);
    return { ask: m.ask, story: s ? { id: s.id, title: s.title, number: s.number } : null, note: m.note, by: m.by ?? "golem" };
  });
  return {
    id,
    kind: r.kind,
    status: r.status,
    error: r.error,
    application: r.application,
    posting: card?.posting ?? null,
    title: card?.title ?? "The usual questions",
    company: card?.company ?? "",
    round: r.round,
    interview,
    daysTo: interview?.date ? days(dayOf(now), interview.date) : null,
    steps: parse<Step[]>(r.steps, []),
    builtAt: r.built_at,
    missing,
    sources: c.sources,
    facts: c.facts,
    process: c.process,
    questions,
    gaps,
    stories,
    askThem: c.askThem,
    money: { lines: c.money, floorSet },
    notes: r.notes,
    debriefs: (db.query("SELECT id, round, held_on AS heldOn FROM debriefs WHERE application = ? ORDER BY round, id").all(r.application) as { id: number; round: number; heldOn: string | null }[]),
    ready: readyOf(r.kind, c, questions, stories, gaps.filter((g) => g.done).length, floorSet, missing),
  };
}

export type PackSummary = { id: number; status: PackStatus; percent: number; builtAt: string | null; missing: number };
const summary = (v: PackView): PackSummary => ({ id: v.id, status: v.status, percent: v.ready.percent, builtAt: v.builtAt, missing: v.missing.length });

export type PrepList = {
  today: string;
  /** Cards with an interview date from today on, soonest first. */
  upcoming: { application: number; posting: number; title: string; company: string; stage: string; interview: Interview; daysTo: number; pack: PackSummary | null }[];
  /** Cards that were applied to and have no interview date yet. */
  undated: { application: number; posting: number; title: string; company: string; stage: string; since: string }[];
  /** The pack without a posting, once made. */
  usual: PackSummary | null;
  stories: number;
  settings: Settings;
};
export type Settings = { floor: number | null; floorSet: boolean; cap: number };

export function settingsOf(db: Database): Settings {
  const r = db.query("SELECT salary_floor AS floor, prep_cap AS cap FROM people WHERE id = ?").get(PERSON) as { floor: number | null; cap: number } | null;
  return { floor: r?.floor ?? null, floorSet: r?.floor != null, cap: r?.cap ?? DEFAULT_CAP };
}

/** The floor and the night's cap of packs. The floor stays on this machine: no workflow takes it. */
export function saveSettings(db: Database, body: unknown): Settings {
  const b = isObj(body) ? body : {};
  ensurePerson(db);
  if (b["floor"] !== undefined) {
    const f = b["floor"];
    if (f !== null && (typeof f !== "number" || !Number.isInteger(f) || f < 1 || f > 100_000_000)) throw new Refused("the floor is a whole number, or null to clear it");
    db.query("UPDATE people SET salary_floor = ? WHERE id = ?").run(f, PERSON);
  }
  if (b["cap"] !== undefined) {
    const n = b["cap"];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_CAP) throw new Refused(`the night's packs are a whole number from 0 to ${MAX_CAP}`);
    db.query("UPDATE people SET prep_cap = ? WHERE id = ?").run(n, PERSON);
  }
  return settingsOf(db);
}

export function prepList(db: Database, now: Date): PrepList {
  const today = dayOf(now);
  const cards = db.query(`${CARD} WHERE a.interview_date IS NOT NULL AND a.interview_date >= ? ORDER BY a.interview_date, COALESCE(a.interview_time, '99'), a.id`).all(today) as CardRow[];
  const packFor = (card: CardRow): PackSummary | null => {
    const k = db.query("SELECT id FROM prep_packs WHERE application = ? AND round = ?").get(card.id, card.interview_round ?? 1) as { id: number } | null;
    return k ? summary(packView(db, k.id, now)) : null;
  };
  const undated = db.query(`${CARD} WHERE a.interview_date IS NULL AND a.stage IN ('applied', 'interview') ORDER BY a.stage_since DESC, a.id`).all() as (CardRow & { stage_since?: string })[];
  const since = new Map((db.query("SELECT id, stage_since AS s FROM applications").all() as { id: number; s: string }[]).map((r) => [r.id, r.s]));
  const usual = db.query("SELECT id FROM prep_packs WHERE kind = 'usual' AND person = ?").get(PERSON) as { id: number } | null;
  return {
    today,
    upcoming: cards.map((c) => ({ application: c.id, posting: c.posting, title: c.title, company: c.company, stage: c.stage, interview: interviewOf(c)!, daysTo: days(today, c.interview_date!), pack: packFor(c) })),
    undated: undated.map((c) => ({ application: c.id, posting: c.posting, title: c.title, company: c.company, stage: c.stage, since: since.get(c.id) ?? "" })),
    usual: usual ? summary(packView(db, usual.id, now)) : null,
    stories: listStories(db).length,
    settings: settingsOf(db),
  };
}

// ----- the person's side of a pack -----

/** The pack of a card for its current round, made when missing. A new pack waits until it is built. */
export function ensurePack(db: Database, application: number, now: Date): number {
  const card = cardOf(db, application);
  if (!card) throw new Refused("no such application", 404);
  ensurePerson(db);
  const round = card.interview_round ?? 1;
  const found = db.query("SELECT id FROM prep_packs WHERE application = ? AND round = ?").get(application, round) as { id: number } | null;
  if (found) return found.id;
  const at = now.toISOString();
  return Number(db.query("INSERT INTO prep_packs (person, application, kind, round, created_at, updated_at) VALUES (?, ?, 'posting', ?, ?, ?)").run(PERSON, application, round, at, at).lastInsertRowid);
}

/** The pack without a posting, made when missing. */
export function ensureUsual(db: Database, now: Date): number {
  ensurePerson(db);
  const found = db.query("SELECT id FROM prep_packs WHERE kind = 'usual' AND person = ?").get(PERSON) as { id: number } | null;
  if (found) return found.id;
  const at = now.toISOString();
  return Number(db.query("INSERT INTO prep_packs (person, application, kind, round, created_at, updated_at) VALUES (?, NULL, 'usual', 1, ?, ?)").run(PERSON, at, at).lastInsertRowid);
}

export type PackPatch = { notes?: unknown; gapsDone?: unknown; storyMap?: unknown };

/** The person's own parts: the notes, the gaps ticked, and which story answers an ask. */
export function patchPack(db: Database, id: number, body: unknown, now: Date): PackView {
  const r = mustPack(db, id);
  const b = isObj(body) ? (body as PackPatch) : {};
  const sets: string[] = [];
  const args: string[] = [];
  if (b.notes !== undefined) {
    if (typeof b.notes !== "string") throw new Refused("the notes must be text");
    if (b.notes.length > MAX_NOTES) throw new Refused(`the notes are longer than ${MAX_NOTES} characters`);
    sets.push("notes = ?");
    args.push(b.notes);
  }
  if (b.gapsDone !== undefined) {
    if (!Array.isArray(b.gapsDone) || b.gapsDone.some((g) => typeof g !== "string")) throw new Refused("gapsDone must be a list of the gaps ticked, as written in the pack");
    const gaps = new Set((parse<Content | null>(r.content, null) ?? EMPTY).gaps.map((g) => g.gap));
    const unknown = (b.gapsDone as string[]).find((g) => !gaps.has(g));
    if (unknown !== undefined) throw new Refused("a gap that is not in this pack cannot be ticked");
    sets.push("gaps_done = ?");
    args.push(JSON.stringify([...new Set(b.gapsDone as string[])]));
  }
  if (b.storyMap !== undefined) {
    if (!Array.isArray(b.storyMap)) throw new Refused("storyMap must be a list of {ask, story}");
    const map = parse<(StoryAsk & { by?: string })[]>(r.story_map, []);
    for (const e of b.storyMap) {
      if (!isObj(e) || typeof e["ask"] !== "string" || !(e["story"] === null || Number.isInteger(e["story"]))) throw new Refused("each entry of storyMap needs an ask and a story id, or null for no story");
      const at = map.find((m) => m.ask === e["ask"]);
      if (!at) throw new Refused("this pack does not ask for that");
      if (e["story"] !== null && !db.query("SELECT 1 FROM stories WHERE id = ? AND person = ?").get(e["story"] as number, PERSON)) throw new Refused("no such story", 404);
      at.story = e["story"] as number | null;
      at.by = "you";
      at.note = at.story === null ? "no story, as you chose" : "";
    }
    sets.push("story_map = ?");
    args.push(JSON.stringify(map));
  }
  if (sets.length) db.query(`UPDATE prep_packs SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now.toISOString(), id);
  return packView(db, id, now);
}

const question = (db: Database, id: number): { id: number; pack: number; added_by: string } => {
  const q = db.query("SELECT id, pack, added_by FROM prep_questions WHERE id = ?").get(id) as { id: number; pack: number; added_by: string } | null;
  if (!q) throw new Refused("no such question", 404);
  return q;
};

/** The person adds a question of their own; a refresh keeps it. */
export function addQuestion(db: Database, pack: number, body: unknown, now: Date): PackView {
  mustPack(db, pack);
  const t = isObj(body) ? text(body["text"], MAX_QUESTION) : "";
  if (!t) throw new Refused("write the question");
  if ((db.query("SELECT COUNT(*) AS n FROM prep_questions WHERE pack = ?").get(pack) as { n: number }).n >= MAX_QUESTIONS) throw new Refused(`a pack holds at most ${MAX_QUESTIONS} questions`, 409);
  const rank = ((db.query("SELECT MAX(rank) AS m FROM prep_questions WHERE pack = ?").get(pack) as { m: number | null }).m ?? 0) + 1;
  db.query("INSERT INTO prep_questions (pack, rank, text, why, added_by) VALUES (?, ?, ?, ?, 'you')").run(pack, rank, t, JSON.stringify([{ kind: "notes", text: "you added it", sources: [] }]));
  return packView(db, pack, now);
}

const isState = (v: unknown): v is QState => QSTATES.includes(v as QState);

/**
 * How far a question is practised: `practised` sets the count, `state` the short state (new, thin, ok, strong).
 * Rating an answer is the drill's job (`server/drill.ts`, which calls this with `again` and the state its rule gives); this only keeps what it tells. `again` adds one practice, now.
 */
export function updateQuestion(db: Database, id: number, body: unknown, now: Date, again = false): PackView {
  const q = question(db, id);
  const b = isObj(body) ? body : {};
  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (b["practised"] !== undefined) {
    if (typeof b["practised"] !== "number" || !Number.isInteger(b["practised"]) || b["practised"] < 0 || b["practised"] > 999) throw new Refused("practised is a whole number from 0 to 999");
    sets.push("practised = ?");
    args.push(b["practised"]);
  }
  if (b["state"] !== undefined) {
    if (!isState(b["state"])) throw new Refused(`the state is one of ${QSTATES.join(", ")}`);
    sets.push("state = ?");
    args.push(b["state"]);
  }
  if (again) {
    if (sets[0] === "practised = ?") throw new Refused("say either the count or one more practice");
    sets.push("practised = practised + 1", "last_practised = ?");
    args.push(now.toISOString());
    if (b["state"] === undefined) sets.push("state = CASE WHEN state = 'new' THEN 'thin' ELSE state END");
  }
  if (sets.length) db.query(`UPDATE prep_questions SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  return packView(db, q.pack, now);
}

export function removeQuestion(db: Database, id: number, now: Date): PackView {
  const q = question(db, id);
  if (q.added_by !== "you") throw new Refused("golem's questions come back with a refresh; practise it or leave it", 409);
  db.query("DELETE FROM prep_questions WHERE id = ?").run(id);
  return packView(db, q.pack, now);
}

/** The one-pager: the pack in a compact form, for printing. The floor is not in it. */
export function printable(db: Database, id: number, now: Date) {
  const v = packView(db, id, now);
  return {
    title: v.title,
    company: v.company,
    round: v.round,
    interview: v.interview,
    partial: v.missing.map((m) => `${m.part}: ${m.reason}`),
    facts: v.facts.slice(0, 6).map((f) => ({ text: f.text, sources: f.sources })),
    process: v.process.map((p) => ({ name: p.name, detail: p.detail })),
    questions: v.questions.slice(0, 10).map((q) => ({ text: q.text, why: q.why[0]?.text ?? "" })),
    stories: v.stories.map((s) => ({ ask: s.ask, story: s.story ? `${s.story.title}${s.story.number ? `, ${s.story.number}` : ""}` : null })),
    gaps: v.gaps.map((g) => ({ gap: g.gap, say: g.say, askBack: g.askBack })),
    askThem: v.askThem,
    money: v.money.lines.map((l) => l.text),
    sources: v.sources.map((s) => ({ n: s.n, title: s.title, url: s.url })),
  };
}

// ----- building -----

type Live = { started: Promise<void>; done: Promise<void>; run: string | null; canceling: boolean };

/** What the night shift does to a pack and reports. */
export type NightPrep = { day: string | null; cap: number; packs: { id: number; title: string; status: PackStatus }[]; note: string };

export class PrepBuilder {
  private readonly live = new Map<number, Live>();
  private readonly waiters = new Set<() => void>();
  private rev = 0;

  constructor(
    private readonly db: Database,
    private readonly hub: GolemHub,
    private readonly now: () => Date,
  ) {
    // A build that was under way when the server stopped will never finish: it waits again, to be built on request.
    db.query("UPDATE prep_packs SET status = 'waiting', error = 'the server stopped while this was being built' WHERE status = 'building'").run();
  }

  building(id: number): boolean {
    return this.live.has(id);
  }

  /** Resolves when no build is under way. For tests and a clean stop. */
  async idle(): Promise<void> {
    while (this.live.size) await Promise.allSettled([...this.live.values()].map((l) => l.done));
  }

  private set(id: number, fields: Record<string, string | null>): void {
    const keys = Object.keys(fields);
    this.db.query(`UPDATE prep_packs SET ${[...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ")} WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), this.now().toISOString(), id);
    this.rev++;
    const w = [...this.waiters];
    this.waiters.clear();
    for (const f of w) f();
  }

  /** A pack as it changes: one snapshot now, one after each change, ending when it is not being built. */
  async *watch(id: number): AsyncGenerator<PackView> {
    for (;;) {
      const rev = this.rev;
      const v = packView(this.db, id, this.now());
      yield v;
      if (v.status !== "building") return;
      if (this.rev === rev) await new Promise<void>((resolve) => this.waiters.add(resolve));
    }
  }

  /** A card got a date (or a new round): make its pack and build it. Never throws and never waits for golem. */
  onCard(application: number): { pack: number } {
    const pack = ensurePack(this.db, application, this.now());
    const r = packRow(this.db, pack)!;
    void this.build(pack, { reuseResearch: r.status === "ready" && r.research !== "" }).done.catch(() => undefined);
    return { pack };
  }

  /**
   * Build or refresh a pack. `reuseResearch` keeps the earlier findings and asks golem only to write (the person's new notes
   * are read that way). `started` resolves once golem has accepted the run, or the pack waits or failed; `done` when the build ends.
   * A pack under way is not built twice.
   */
  build(id: number, opts: { reuseResearch?: boolean } = {}): { started: Promise<void>; done: Promise<void> } {
    const r = mustPack(this.db, id);
    const held = this.live.get(id);
    if (held) return held;
    let open!: () => void;
    const started = new Promise<void>((resolve) => (open = resolve));
    const live: Live = { started, done: Promise.resolve(), run: null, canceling: false };
    this.live.set(id, live);
    this.set(id, { status: "building", error: null, steps: "[]" });
    live.done = this.drive(id, r, opts.reuseResearch === true, live, open)
      .catch((e: unknown) => this.set(id, { status: "failed", error: reason(e) }))
      .finally(() => {
        open();
        this.live.delete(id);
        this.set(id, {});
      });
    return live;
  }

  async cancel(id: number): Promise<boolean> {
    const live = this.live.get(id);
    if (!live) return false;
    live.canceling = true;
    if (live.run !== null) {
      try {
        await (await this.hub.get()).cancel(live.run);
      } catch {
        // the run ends by itself; the pack is marked canceled when it does
      }
    }
    return true;
  }

  private async drive(id: number, r: PackRow, reuse: boolean, live: Live, open: () => void): Promise<void> {
    const steps: Step[] = [];
    const step = (key: string, title: string, status: string): void => {
      const at = steps.findIndex((s) => s.key === key);
      if (at < 0) steps.push({ key, title, status });
      else steps[at] = { key, title, status };
      this.set(id, { steps: JSON.stringify(steps) });
    };
    let runs;
    try {
      runs = await this.hub.get();
      await runs.check?.();
    } catch (e) {
      // Not an error of the pack: golem is away. It can be built on request.
      this.set(id, { status: "waiting", error: e instanceof GolemUnavailable ? e.message : `golem is not reachable: ${reason(e)}` });
      open();
      return;
    }
    const input = this.inputFor(r, reuse);
    let run: string;
    try {
      run = await runs.start("prep_pack", input, { user: personUser(PERSON) });
    } catch (e) {
      this.set(id, { status: "failed", error: `golem did not start the run: ${reason(e)}` });
      open();
      return;
    }
    live.run = run;
    this.db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'prep_pack', ?, 'submitted', ?)").run(run, PERSON, this.now().toISOString());
    this.set(id, { run });
    open();
    if (live.canceling) await runs.cancel(run).catch(() => false);
    const settled = await awaitRun(runs, run, step);
    if (!settled.ok) {
      finishRun(this.db, run, settled.canceled ? "canceled" : "failed", settled.error, null, this.now());
      this.set(id, { status: settled.canceled ? "canceled" : "failed", error: settled.error });
      return;
    }
    const content = readContent(settled.output);
    const raw = isObj(settled.output) ? settled.output : {};
    if (!content) {
      finishRun(this.db, run, "failed", "golem finished, but what it returned is not a prep pack", null, this.now());
      this.set(id, { status: "failed", error: "golem finished, but what it returned is not a prep pack" });
      return;
    }
    const missing: Missing[] = (Array.isArray(raw["missing"]) ? raw["missing"] : []).filter(isObj).map((m): Missing => (m["kind"] === "refused" ? { part: "research", reason: REFUSED_WORDS, kind: "refused" } : { part: "research", reason: text(m["reason"], 300) || "the research failed", kind: "failed" }));
    // What the run says of the researcher is remembered (a usual pack researches nothing and says nothing).
    if (r.kind === "posting") {
      if (missing.some((m) => m.kind === "refused")) noteResearcher(this.db, "refused");
      else if (!missing.some((m) => m.part === "research")) noteResearcher(this.db, "ok");
    }
    const research = text(raw["research"], 8000);
    this.save(id, content, research, missing);
    finishRun(this.db, run, "completed", null, { questions: content.questions.length }, this.now());
    if (r.kind === "posting") await this.mapStories(id, r, step);
    this.set(id, { status: "ready", error: null });
  }

  /** Keep golem's pack; what is the person's stays: practice on a question with the same text, ticked gaps with the same words. */
  private save(id: number, c: Content, research: string, missing: Missing[]): void {
    const db = this.db;
    db.transaction(() => {
      const before = questionsOf(db, id);
      const mine = before.filter((q) => q.addedBy === "you");
      const practice = new Map(before.map((q) => [norm(q.text), q]));
      db.query("DELETE FROM prep_questions WHERE pack = ? AND added_by = 'golem'").run(id);
      const insert = db.query("INSERT INTO prep_questions (pack, rank, text, why, added_by, practised, state, last_practised) VALUES (?, ?, ?, ?, 'golem', ?, ?, ?)");
      const own = new Set(mine.map((q) => norm(q.text)));
      let rank = 0;
      for (const q of c.questions) {
        if (own.has(norm(q.text))) continue;
        const had = practice.get(norm(q.text));
        insert.run(id, ++rank, q.text, JSON.stringify(q.why), had?.practised ?? 0, had?.state ?? "new", had?.lastPractised ?? null);
      }
      for (const q of mine) db.query("UPDATE prep_questions SET rank = ? WHERE id = ?").run(++rank, q.id);
      const done = parse<string[]>((packRow(db, id) as PackRow).gaps_done, []).filter((g) => c.gaps.some((x) => x.gap === g));
      db.query("UPDATE prep_packs SET content = ?, research = ?, missing = ?, gaps_done = ?, built_at = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(c), research, JSON.stringify(missing), JSON.stringify(done), this.now().toISOString(), this.now().toISOString(), id);
    })();
    this.rev++;
  }

  /** What the posting asks for, and the story that answers each: `draft_stories`. A failure leaves the pack partial, not failed. */
  private async mapStories(id: number, r: PackRow, step: (key: string, title: string, status: string) => void): Promise<void> {
    const card = r.application === null ? null : cardOf(this.db, r.application);
    if (!card) return;
    step("stories", "Map your stories to the posting", "running");
    const missing = parse<Missing[]>((packRow(this.db, id) as PackRow).missing, []);
    try {
      const keep = parse<(StoryAsk & { by?: string })[]>(r.story_map, []).filter((m) => m.by === "you");
      const drafted = await runDraftStories(this.db, this.hub, { posting: { title: card.title, company: card.company, text: card.text }, draft: listStories(this.db).length === 0 }, this.now());
      const map = drafted.asks.map((a) => keep.find((k) => k.ask === a.ask) ?? { ...a, by: "golem" });
      this.set(id, { story_map: JSON.stringify(map) });
      step("stories", "Map your stories to the posting", "done");
    } catch (e) {
      missing.push({ part: "stories", reason: reason(e) });
      this.set(id, { missing: JSON.stringify(missing) });
      step("stories", "Map your stories to the posting", "failed");
    }
  }

  /** What `prep_pack` gets. The person's own texts are scrubbed; the posting's are the company's. The place and the floor are not in it. */
  inputFor(r: PackRow, reuse: boolean): Record<string, unknown> {
    const db = this.db;
    const secrets: Secrets = secretsOf(db);
    const stories = listStories(db).map((s) => ({ title: scrub(s.title, secrets), situation: scrub(s.situation, secrets), task: scrub(s.task, secrets), action: scrub(s.action, secrets), result: scrub(s.result, secrets), number: scrub(s.number, secrets) }));
    const base = { profile: profileFor(db, secrets), stories, notes: scrub(r.notes, secrets).slice(0, 6000) };
    if (r.kind === "usual") return { mode: "usual", ...base };
    const card = cardOf(db, r.application!)!;
    const match = db.query("SELECT reasons, gaps FROM matches WHERE person = ? AND posting = ?").get(PERSON, card.posting) as { reasons: string; gaps: string } | null;
    const earlier = db
      .query("SELECT id, round, kind, body FROM debriefs WHERE person = ? AND company_key = ? ORDER BY id DESC LIMIT 5")
      .all(PERSON, companyKey(card.company)) as { id: number; round: number; kind: string; body: string }[];
    const asked = db.query("SELECT text FROM debrief_questions WHERE debrief = ? ORDER BY position");
    return {
      mode: "posting",
      posting: { title: card.title, company: card.company, text: card.text.slice(0, 12_000) },
      match: { reasons: scrubAll(parse<string[]>(match?.reasons ?? "[]", []), secrets), gaps: scrubAll(parse<string[]>(match?.gaps ?? "[]", []), secrets) },
      ...base,
      debriefs: earlier.reverse().map((d) => ({ round: d.round, kind: d.kind, notes: scrub(d.body, secrets).slice(0, 3000), questions: scrubAll((asked.all(d.id) as { text: string }[]).map((x) => x.text), secrets) })),
      round: { number: r.round, ...(card.interview_rounds !== null ? { total: card.interview_rounds } : {}), kind: card.interview_kind, ...(card.interview_minutes !== null ? { minutes: card.interview_minutes } : {}) },
      research: reuse ? r.research : "",
    };
  }

  // ----- the night -----

  /**
   * Before the interview day: refresh the packs of the cards whose interview is on the day this night leads into (a night that
   * starts before noon leads into today, a later one into tomorrow), the soonest first, at most `prep_cap` of them. A pack is
   * refreshed once for its day. Never throws: whatever goes wrong is in the note.
   */
  async night(): Promise<NightPrep> {
    const now = this.now();
    const cap = settingsOf(this.db).cap;
    const day = (() => {
      const d = new Date(now);
      if (d.getHours() >= 12) d.setDate(d.getDate() + 1);
      return dayOf(d);
    })();
    const out: NightPrep = { day, cap, packs: [], note: "" };
    try {
      if (cap === 0) return { ...out, note: "the night's packs are off (0)" };
      const cards = this.db.query("SELECT id FROM applications WHERE interview_date = ? ORDER BY COALESCE(interview_time, '99'), id").all(day) as { id: number }[];
      for (const c of cards) ensurePack(this.db, c.id, now);
      const due = this.db
        .query(
          `SELECT k.id, p.title FROM prep_packs k JOIN applications a ON a.id = k.application JOIN postings p ON p.id = a.posting
           WHERE a.interview_date = ? AND k.round = COALESCE(a.interview_round, 1) AND k.status <> 'building' AND (k.day_refreshed IS NULL OR k.day_refreshed <> ?)
           ORDER BY COALESCE(a.interview_time, '99'), k.id LIMIT ?`,
        )
        .all(day, day, cap) as { id: number; title: string }[];
      if (due.length === 0) return { ...out, note: cards.length ? "every pack for that day is fresh already" : "no interview that day" };
      for (const d of due) {
        await this.build(d.id, { reuseResearch: false }).done;
        this.db.query("UPDATE prep_packs SET day_refreshed = ? WHERE id = ?").run(day, d.id);
        out.packs.push({ id: d.id, title: d.title, status: packRow(this.db, d.id)!.status });
      }
      const ok = out.packs.filter((p) => p.status === "ready").length;
      out.note = `${ok} of ${out.packs.length} packs refreshed for ${day}${ok < out.packs.length ? "; the rest wait or failed, see the pack" : ""}`;
    } catch (e) {
      out.note = `the packs were not refreshed: ${reason(e)}`;
    }
    return out;
  }
}
