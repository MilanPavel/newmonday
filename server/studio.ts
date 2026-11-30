import { MINE } from "./mcp.ts";
import type { Database } from "bun:sqlite";
import { create, Refused } from "./applications.ts";
import type { Http } from "./feeds/types.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { REMOVED, stripContacts } from "./golem/strip.ts";
import { ENDED, type GolemRuns, type RunState, type Verdict } from "./golem/types.ts";
import { ensurePerson, PERSON, readProfile, type Profile } from "./profile.ts";
import { noteResearcher, researcherOf, researcherState } from "./researcher.ts";
import { profilePayload } from "./scoring.ts";

/**
 * The application studio: golem's `prepare_application` for one posting. golem researches the
 * company and writes the CV changes, a letter and the answers, then waits for the person. The
 * person keeps, changes or drops the draft; nothing is sent anywhere by newmonday.
 *
 * What goes to golem has the contact details taken out. The person's own CV, with them, never
 * leaves this machine: the changed CV is put together here, from the stored text.
 */

export type PrepStatus = "running" | "waiting" | "kept" | "revised" | "dropped" | "failed" | "canceled";
export const OPEN: readonly PrepStatus[] = ["running", "waiting"];

export type CvChange = { section: string; before: string; after: string; reason: string };
export type Draft = { cvChanges: CvChange[]; letter: string; answers: { question: string; answer: string }[] };
export type Step = { key: string; title: string; status: string };

export type PrepView = {
  id: number;
  posting: number;
  title: string;
  company: string;
  status: PrepStatus;
  error: string | null;
  questions: string[];
  steps: Step[];
  research: string;
  /** "refused": golem's researcher may not use the web, so there is no research (the last run that used it said so). */
  researcher: "ok" | "refused";
  /** The addresses found in the research, `http:` and `https:` only. */
  links: string[];
  draft: Draft | null;
  /** The stored CV with the draft's changes applied and the contact details as the person wrote them. Only for a kept draft. */
  changedCv: { text: string; unplaced: number[] } | null;
  startedAt: string;
  finishedAt: string | null;
};

/** What the page hears from a preparation: its whole state after each change. */
export type PrepOut = { kind: "view"; view: PrepView } | { kind: "error"; message: string };

/** What one look at the ad's link found. Only "closed" has a notice: the person is told, and may still go on. */
export type AdCheck = { state: "open" | "closed" | "unknown"; notice: string | null };

/**
 * Is the ad still there? One polite request through the HTTP client, once, before a draft is asked for. It never
 * refuses and never throws: a feed that no longer lists the ad, a 404 or 410, or a redirect to an error page says
 * "closed"; anything else, or no answer, says "unknown" without a notice.
 */
export async function checkAd(db: Database, http: Http | undefined, posting: number): Promise<AdCheck> {
  const p = db.query(`SELECT url, feed, closed_at AS closedAt FROM postings WHERE id = ? AND ${MINE}`).get(posting) as { url: string; feed: string; closedAt: string | null } | null;
  if (!p || p.feed === "manual") return { state: "unknown", notice: null };
  if (p.closedAt) return { state: "closed", notice: "The feed no longer lists this ad. It may be closed. You can still prepare an application." };
  if (!http?.check || !/^https?:\/\/\S+$/.test(p.url)) return { state: "unknown", notice: null };
  try {
    const r = await http.check(p.url);
    if (r.status === 404 || r.status === 410 || /[?&]error=true\b/.test(r.url)) return { state: "closed", notice: "The ad's page says it is gone. It may be closed. You can still prepare an application." };
    if (r.status >= 200 && r.status < 300) return { state: "open", notice: null };
  } catch {
    // the page did not answer: say nothing
  }
  return { state: "unknown", notice: null };
}

export const MAX_QUESTIONS = 20;
const MAX_QUESTION = 500;
const MAX_POSTING_TEXT = 20_000;
const MAX_ASK = 2000;
const MAX_FIELD = 20_000;

const cap = (v: unknown, max = MAX_FIELD): string => (typeof v === "string" ? v.slice(0, max) : "");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** golem's draft as the app keeps it, or null when it is not one. Everything in it is text. */
export function readDraft(raw: unknown): Draft | null {
  if (!isObj(raw) || typeof raw["letter"] !== "string") return null;
  const changes = Array.isArray(raw["cv_changes"]) ? raw["cv_changes"] : [];
  const answers = Array.isArray(raw["answers"]) ? raw["answers"] : [];
  return {
    cvChanges: changes.filter(isObj).map((c) => ({ section: cap(c["section"], 200), before: cap(c["before"]), after: cap(c["after"]), reason: cap(c["reason"], 2000) })),
    letter: cap(raw["letter"]),
    answers: answers.filter(isObj).map((a) => ({ question: cap(a["question"], MAX_QUESTION), answer: cap(a["answer"]) })),
  };
}

/** The `http:` and `https:` addresses in a text, once each, without the punctuation that ends a sentence. */
export function linksIn(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`\])}]+/gi)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    try {
      const u = new URL(raw);
      if ((u.protocol === "http:" || u.protocol === "https:") && !found.includes(u.href)) found.push(u.href);
    } catch {
      // not an address
    }
    if (found.length >= 20) break;
  }
  return found;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Apply the draft's CV changes to the person's own CV text. golem saw the CV with `[removed]` where
 * contact details were; a `before` that holds the marker matches the real text there, and the real
 * text is put back into `after` at the marker. A change whose `before` is not found is not applied;
 * its index is listed so the page can say so.
 */
export function applyChanges(cv: string, changes: CvChange[]): { text: string; unplaced: number[] } {
  let text = cv;
  const unplaced: number[] = [];
  changes.forEach((c, i) => {
    const before = c.before.trim();
    const parts = before.split(REMOVED);
    if (!before || parts.length > 6) {
      unplaced.push(i);
      return;
    }
    const m = new RegExp(parts.map(escapeRe).join("([^\\n]*?)")).exec(text);
    if (!m) {
      unplaced.push(i);
      return;
    }
    let k = 1;
    const after = c.after
      .split(REMOVED)
      .map((piece, j, all) => piece + (j < all.length - 1 ? (m[k++] ?? REMOVED) : ""))
      .join("");
    text = text.slice(0, m.index) + after + text.slice(m.index + m[0].length);
  });
  return { text, unplaced };
}

type Row = {
  id: number;
  posting: number;
  title: string;
  company: string;
  run: string;
  questions: string;
  status: PrepStatus;
  error: string | null;
  interrupt: string | null;
  steps: string;
  research: string;
  draft: string | null;
  started_at: string;
  finished_at: string | null;
};

const SELECT = `SELECT q.id, q.posting, p.title, p.company, q.run, q.questions, q.status, q.error, q.interrupt, q.steps, q.research, q.draft, q.started_at, q.finished_at
  FROM preparations q JOIN postings p ON p.id = q.posting`;

const parse = <T>(json: string | null, fallback: T): T => {
  try {
    return json === null ? fallback : (JSON.parse(json) as T);
  } catch {
    return fallback;
  }
};

const rowOf = (db: Database, id: number): Row | null => db.query(`${SELECT} WHERE q.id = ?`).get(id) as Row | null;

function viewOf(db: Database, r: Row): PrepView {
  const draft = parse<Draft | null>(r.draft, null);
  let changedCv: PrepView["changedCv"] = null;
  if ((r.status === "kept" || r.status === "revised") && draft) {
    const cv = (db.query("SELECT cv FROM people WHERE id = ?").get(PERSON) as { cv: string } | null)?.cv ?? "";
    changedCv = applyChanges(cv, draft.cvChanges);
  }
  return {
    id: r.id,
    posting: r.posting,
    title: r.title,
    company: r.company,
    status: r.status,
    error: r.error,
    questions: parse<string[]>(r.questions, []),
    steps: parse<Step[]>(r.steps, []),
    research: r.research,
    researcher: r.research === "" && researcherState(db) === "refused" ? "refused" : "ok",
    links: linksIn(r.research),
    draft,
    changedCv,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export function preparation(db: Database, id: number): PrepView {
  const r = rowOf(db, id);
  if (!r) throw new Refused("no such preparation", 404);
  return viewOf(db, r);
}

export type Studio = {
  posting: { id: number; title: string; company: string; place: string; url: string | null; hasText: boolean; /** The feed no longer lists the ad. */ closed: boolean };
  /** A confirmed profile and a stored CV are what golem needs. */
  hasCv: boolean;
  confirmed: boolean;
  /** The latest preparation of this posting, if any. */
  preparation: PrepView | null;
};

/** What the studio screen of one posting needs, without asking golem. */
export function studioOf(db: Database, posting: number): Studio {
  const p = db.query(`SELECT id, title, company, place_label AS place, url, text, closed_at IS NOT NULL AND feed <> 'manual' AS closed FROM postings WHERE id = ? AND ${MINE}`).get(posting) as { id: number; title: string; company: string; place: string; url: string; text: string; closed: number } | null;
  if (!p) throw new Refused("no such posting", 404);
  const who = db.query("SELECT cv, confirmed_at AS confirmedAt FROM people WHERE id = ?").get(PERSON) as { cv: string; confirmedAt: string | null } | null;
  const last = db.query(`${SELECT} WHERE q.posting = ? ORDER BY q.id DESC LIMIT 1`).get(posting) as Row | null;
  return {
    posting: { id: p.id, title: p.title, company: p.company, place: p.place ?? "", url: /^https?:\/\/\S+$/.test(p.url) ? p.url : null, hasText: p.text !== "", closed: p.closed === 1 },
    hasCv: Boolean(who?.cv.trim()),
    confirmed: Boolean(who?.confirmedAt),
    preparation: last ? viewOf(db, last) : null,
  };
}

/** The form's questions, one per line (or a list): trimmed, no empty ones, with contact details taken out. */
function questionsOf(raw: unknown): string[] {
  const lines = raw === undefined || raw === null ? [] : typeof raw === "string" ? raw.split(/\r?\n/) : Array.isArray(raw) ? raw : null;
  if (lines === null || lines.some((l) => typeof l !== "string")) throw new Refused("the questions must be text, one per line");
  const out = (lines as string[]).map((l) => l.trim()).filter(Boolean);
  if (out.length > MAX_QUESTIONS) throw new Refused(`at most ${MAX_QUESTIONS} questions`);
  if (out.some((l) => l.length > MAX_QUESTION)) throw new Refused(`a question is longer than ${MAX_QUESTION} characters`);
  return out.map(stripContacts);
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const starting = new Set<number>();

/**
 * Start `prepare_application` for a posting. Needs a confirmed profile and a stored CV. One open
 * preparation per posting. The posting gets a pipeline card at "saved" if it has none. Throws
 * `Refused`, or `GolemUnavailable` (or golem's own error) when the run could not start; nothing is saved then.
 */
export async function startPreparation(db: Database, hub: GolemHub, posting: number, body: unknown, now: Date, http?: Http): Promise<PrepView & { adCheck: AdCheck }> {
  const b = isObj(body) ? body : {};
  const questions = questionsOf(b["questions"]);
  const p = db.query(`SELECT id, title, company, place_label AS place, text FROM postings WHERE id = ? AND ${MINE}`).get(posting) as { id: number; title: string; company: string; place: string; text: string } | null;
  if (!p) throw new Refused("no such posting", 404);
  ensurePerson(db);
  const who = db.query("SELECT cv, profile, confirmed_at AS confirmedAt FROM people WHERE id = ?").get(PERSON) as { cv: string; profile: string; confirmedAt: string | null };
  if (!who.cv.trim()) throw new Refused("no CV is stored: add yours on the profile screen first", 409);
  if (!who.confirmedAt) throw new Refused("confirm your profile first: golem writes the draft from it", 409);
  const open = (): number | undefined => (db.query("SELECT id FROM preparations WHERE posting = ? AND status IN ('running', 'waiting')").get(posting) as { id: number } | null)?.id;
  const busy = () => new Refused("a draft for this posting is already being prepared", 409);
  if (open() !== undefined || starting.has(posting)) throw busy();
  starting.add(posting);
  try {
    const adCheck = await checkAd(db, http, posting);
    let profile: Profile;
    try {
      profile = readProfile(JSON.parse(who.profile), false) ?? readProfile({}, false)!;
    } catch {
      profile = readProfile({}, false)!;
    }
    const runs = await hub.get();
    const run = await runs.start(
      "prepare_application",
      {
        profile: profilePayload(profile),
        cv: stripContacts(who.cv),
        posting: { id: String(p.id), title: p.title, company: p.company, place: p.place ?? "", text: p.text.slice(0, MAX_POSTING_TEXT) },
        questions,
      },
      { user: personUser(PERSON) },
    );
    const at = now.toISOString();
    let id: number;
    try {
      id = db.transaction(() => {
        db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'prepare_application', ?, 'submitted', ?)").run(run, PERSON, at);
        const made = Number(db.query("INSERT INTO preparations (person, posting, run, questions, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)").run(PERSON, posting, run, JSON.stringify(questions), at).lastInsertRowid);
        if (!db.query("SELECT 1 FROM applications WHERE person = ? AND posting = ?").get(PERSON, posting)) {
          create(db, { posting, stage: "saved" }, now);
          db.query("UPDATE matches SET state = 'moved' WHERE person = ? AND posting = ? AND state = 'new'").run(PERSON, posting);
        }
        return made;
      })();
    } catch (e) {
      await runs.cancel(run).catch(() => false);
      if (open() !== undefined) throw busy();
      throw e;
    }
    return { ...preparation(db, id), adCheck };
  } finally {
    starting.delete(posting);
  }
}

const set = (db: Database, id: number, fields: Record<string, string | null>): void => {
  const keys = Object.keys(fields);
  db.query(`UPDATE preparations SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), id);
};

const RUN_STATUS: Record<PrepStatus, string> = { running: "working", waiting: "input-required", kept: "completed", revised: "completed", dropped: "completed", failed: "failed", canceled: "canceled" };

/** Move a preparation to a status, keep the `runs` row alike, and stamp the end. */
function settle(db: Database, row: Row, status: PrepStatus, error: string | null, now: Date, more: Record<string, string | null> = {}): void {
  const ended = !OPEN.includes(status);
  set(db, row.id, { status, error, ...(ended ? { finished_at: now.toISOString(), interrupt: null } : {}), ...more });
  db.query("UPDATE runs SET status = ?, error = ?, finished_at = COALESCE(finished_at, ?) WHERE golem_run_id = ?").run(RUN_STATUS[status], error, ended ? now.toISOString() : null, row.run);
}

const OUTCOME = { approved: "kept", revised: "revised", rejected: "dropped" } as const;

/**
 * Follow one preparation and say what happens, until its run ends. Each change is saved first, then
 * sent as the whole state. When the run waits, the draft is taken from golem's status and kept, so a
 * reload finds it. An ended preparation is answered from the database without golem.
 */
export async function* relayPreparation(db: Database, hub: GolemHub, id: number, now: () => Date = () => new Date()): AsyncGenerator<PrepOut> {
  let row = rowOf(db, id);
  if (!row) throw new Refused("no such preparation", 404);
  if (!OPEN.includes(row.status)) {
    yield { kind: "view", view: viewOf(db, row) };
    return;
  }
  let runs: GolemRuns;
  try {
    runs = await hub.get();
  } catch (e) {
    yield { kind: "error", message: e instanceof GolemUnavailable ? e.message : `golem is not reachable: ${reason(e)}` };
    return;
  }
  const show = (): PrepOut => ({ kind: "view", view: viewOf(db, rowOf(db, id) ?? row!) });
  try {
    for await (const event of runs.events(row.run)) {
      row = rowOf(db, id) ?? row;
      if (event.kind === "step") {
        const steps = parse<Step[]>(row.steps, []);
        const next = { key: event.key, title: event.title, status: event.status };
        const at = steps.findIndex((s) => s.key === event.key);
        if (at < 0) steps.push(next);
        else steps[at] = next;
        set(db, id, { steps: JSON.stringify(steps) });
        yield show();
        continue;
      }
      const state: RunState = event.state;
      if (state === "input-required") {
        const review = (await runs.status(row.run)).reviews[0];
        if (review) {
          const raw = isObj(review.draft) ? review.draft : {};
          const said = researcherOf(raw);
          if (said) noteResearcher(db, said);
          settle(db, row, "waiting", null, now(), { interrupt: review.interrupt, draft: JSON.stringify(readDraft(raw)), research: cap(raw["research"]) || row.research });
        }
      } else if (state === "submitted" || state === "working") {
        if (row.status !== "running") settle(db, row, "running", null, now(), { interrupt: null });
      } else if (state === "completed") {
        const out: unknown = await runs.output(row.run);
        const status = isObj(out) && typeof out["status"] === "string" ? OUTCOME[out["status"] as keyof typeof OUTCOME] : undefined;
        const draft = isObj(out) ? readDraft(out["draft"]) : null;
        if (!status || (status !== "dropped" && !draft)) {
          settle(db, row, "failed", "golem finished, but what it returned is not an application draft", now());
        } else {
          const research = isObj(out) ? cap(out["research"]) : "";
          const said = researcherOf(out);
          if (said) noteResearcher(db, said);
          settle(db, row, status, null, now(), { research: research || row.research, draft: status === "dropped" ? null : JSON.stringify(draft) });
        }
      } else if (state === "canceled") {
        settle(db, row, "canceled", "the run was canceled", now());
      } else {
        settle(db, row, "failed", event.error ?? "golem gave no reason", now());
      }
      yield show();
      if (ENDED.includes(state)) return;
    }
  } catch (e) {
    yield { kind: "error", message: `lost contact with golem: ${reason(e)}` };
  }
}

const VERDICTS: Record<string, Verdict> = { approve: "approve", edit: "edit", reject: "reject" };

/** Answer the draft that waits: `approve` keeps it, `edit` asks for one revision with the person's words, `reject` drops it. */
export async function answerPreparation(db: Database, hub: GolemHub, id: number, body: unknown, now: Date): Promise<PrepView> {
  const row = rowOf(db, id);
  if (!row) throw new Refused("no such preparation", 404);
  const b = isObj(body) ? body : {};
  const verdict = typeof b["verdict"] === "string" ? VERDICTS[b["verdict"]] : undefined;
  if (!verdict) throw new Refused("the answer must be approve, edit or reject");
  let text: string | undefined;
  if (verdict === "edit") {
    if (typeof b["text"] !== "string" || !b["text"].trim()) throw new Refused("say what you want changed");
    if (b["text"].length > MAX_ASK) throw new Refused(`what you want changed is longer than ${MAX_ASK} characters`);
    text = stripContacts(b["text"].trim());
  }
  if (row.status !== "waiting" || !row.interrupt) throw new Refused("this draft is not waiting for you", 409);
  await (await hub.get()).answer(row.run, row.interrupt, verdict, text);
  settle(db, row, "running", null, now, { interrupt: null });
  return preparation(db, id);
}

/** Stop a preparation that runs or waits. False when it had ended already. */
export async function cancelPreparation(db: Database, hub: GolemHub, id: number, now: Date): Promise<boolean> {
  const row = rowOf(db, id);
  if (!row) throw new Refused("no such preparation", 404);
  if (!OPEN.includes(row.status)) return false;
  const stopped = await (await hub.get()).cancel(row.run);
  if (stopped) settle(db, row, "canceled", "the run was canceled", now);
  return stopped;
}

/** Preparations waiting for the person: part of NEEDS YOU. */
export const waitingCount = (db: Database): number => (db.query("SELECT COUNT(*) AS n FROM preparations WHERE status = 'waiting'").get() as { n: number }).n;
