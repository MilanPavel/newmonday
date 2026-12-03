/** The words of the Today page: dates, ages, scopes and the night's line. Kept apart from the components so a test can read them. */
import type { Night, NightStep } from "./api.ts";
import { REFUSED_TODO, REFUSED_WHAT } from "./researcher-words.ts";

export const fmt = (n: number): string => n.toLocaleString("en");
export const plural = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`;
export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const p2 = (n: number): string => String(n).padStart(2, "0");
export const hourText = (h: number): string => `${p2(h)}:00`;

/** The scope classes in the words of the page. */
export const CLASS_WORDS: Record<string, string> = {
  near: "near you",
  rok: "remote, open to you",
  run: "remote, check who may apply",
  cz: "in your country",
  eu: "in Europe",
  rno: "remote, not open to you",
  world: "far away",
  unk: "place not clear",
};

/** The same classes on a row: shorter, because a row is narrow and a remote place already says "remote". */
export const ROW_WORDS: Record<string, string> = {
  near: "near you",
  rok: "",
  run: "check who may apply",
  cz: "in your country",
  eu: "in Europe",
  rno: "not open to you",
  world: "far away",
  unk: "place not clear",
};

/** 0 as "today", 3 as "3 d", 20 as "2 w", 90 as "3 mo". */
export const ageWords = (days: number | null): string => (days === null ? "no date" : days === 0 ? "today" : days < 7 ? `${days} d` : days < 60 ? `${Math.floor(days / 7)} w` : `${Math.floor(days / 30)} mo`);

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Monday 30 November", in the reader's time. */
export const dateLine = (d: Date): string => `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;

const dayKey = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const clock = (d: Date): string => `${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** "30 Nov 02:00", in the reader's time. */
export const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : `${d.getDate()} ${MONTHS[d.getMonth()]!.slice(0, 3)} ${clock(d)}`;
};

/** "30 Nov", in the reader's time. */
export const dayWords = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : `${d.getDate()} ${MONTHS[d.getMonth()]!.slice(0, 3)}`;
};

/** What to call the time of a night: "last night 02:00" for a night of today or yesterday, else its date. */
export function nightWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return iso;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const k = dayKey(d);
  if (k === dayKey(now) || k === dayKey(yesterday)) return `${d.getHours() < 6 || d.getHours() >= 20 ? "last night" : k === dayKey(now) ? "earlier today" : "yesterday"} ${clock(d)}`;
  return when(iso);
}

/** When the data was last read, for the header: "today 12:52", "yesterday 12:52", else the date; "not read yet" when it never was. */
export function updatedWhen(iso: string | null, now: Date): string {
  if (!iso) return "not read yet";
  const d = new Date(iso);
  if (Number.isNaN(+d)) return "not read yet";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const k = dayKey(d);
  return k === dayKey(now) ? `today ${clock(d)}` : k === dayKey(yesterday) ? `yesterday ${clock(d)}` : when(iso);
}

/** The country of a home place ("Brno, Czechia" gives "Czechia"), else null. */
export const countryOf = (home: string): string | null => {
  const parts = home.split(",").map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : null;
};

const STEP_FAILED: Record<NightStep["key"], string> = { ingest: "reading the feeds failed", mcp: "searching the job sites failed", pick: "picking failed", scout: "scoring failed", places: "placing the postings failed" };

/** A step's note in a few words: the server's short form; for a note it did not shorten, the note itself. */
export const stepShort = (s: NightStep): string => s.short ?? s.note;

/** Why a night is red, in a few words: the failed step and what it said, else the night's own error. */
export function failure(n: Night, detail = true): string {
  const step = n.steps.find((s) => s.status === "failed");
  if (step) return detail && stepShort(step) ? `${STEP_FAILED[step.key]}: ${stepShort(step)}` : STEP_FAILED[step.key];
  return n.error ?? "the night failed";
}

/** The first step that was skipped with a reason (golem was not there, the profile was not confirmed), else null. */
export function skipped(n: Night): string | null {
  const step = n.steps.find((s) => s.status === "skipped" && (s.key === "scout" || s.key === "pick") && s.note);
  return step ? stepShort(step) : null;
}

/**
 * What a night did, in one line: "9 feeds read · 131 new · 12 of 12 scored". With `detail` (the default) the line also says why
 * it failed or what it skipped; the card's line leaves that out, because the problems under it say it once, in plain words.
 */
export function nightFacts(n: Night, detail = true): string[] {
  if (n.status === "running") return ["under way"];
  const parts = [`${plural(n.feeds, "feed")} read`, `${fmt(n.added)} new`];
  if (n.scored > 0 || (n.picked > 0 && n.status !== "failed")) parts.push(`${fmt(n.scored)} of ${fmt(n.picked)} scored`);
  if (n.officesLine && (detail || !/^offices not read/.test(n.officesLine))) parts.push(n.officesLine);
  if (n.unscoredLine) parts.push(n.unscoredLine);
  if (n.prep && n.prep.packs.length > 0) parts.push(`${plural(n.prep.packs.length, "prep pack")} refreshed`);
  else if (n.prep && /^the packs were not refreshed/.test(n.prep.note)) parts.push("prep packs not refreshed");
  if (n.cost !== null) parts.push(`cost ${n.cost.toFixed(2)}`);
  if (n.status === "failed") parts.push(failure(n, detail));
  else if (detail) {
    const s = skipped(n);
    if (s) parts.push(s);
  }
  return parts;
}

/** One thing that went wrong in a night: a plain sentence, what to do, and golem's own text for the "technical details". */
export type Problem = {
  key: string;
  kind: "failed" | "skipped";
  /** The sentence: what happened, in plain words. */
  what: string;
  /** What the person can do; "" when there is nothing to do. */
  todo: string;
  /** The server's text of the step, whole; "" when it adds nothing to the sentence. */
  raw: string;
  /** True when golem was not reachable: the page already says so in its own note. */
  golem: boolean;
  /** True when golem refused the researcher's web tools: the page shows the rules to add, with a control that copies them. */
  refused: boolean;
};

const sentence = (t: string): string => {
  const s = t.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
  return s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}.` : "";
};

/** Notes of a skipped step that are no problem: the night had nothing to do there. */
const BENIGN = /^(?:nothing to score|nothing new to score|not reached)$/i;

/** The plain words for the known cases; null for one the page has no words for. */
function known(s: NightStep): (Pick<Problem, "what" | "todo" | "golem"> & { refused?: true }) | null {
  const note = s.note;
  if (/golem is not reachable/i.test(note)) return { what: "Nothing was scored: golem was not reachable.", todo: "Start golem, then run the night again.", golem: true };
  if (/may not use the web/i.test(note)) return { what: REFUSED_WHAT, todo: REFUSED_TODO, golem: false, refused: true };
  if (s.key === "scout" && s.status === "failed") return { what: "Scoring failed, so nothing new was scored.", todo: "Run the night again.", golem: false };
  return null;
}

/**
 * The problems of a night, one per failed or skipped step: a plain sentence and what to do. A step the night had nothing to do
 * in is no problem, and two steps that say the same thing (scoring skipped twice) are one. An unknown case gives the reason itself.
 */
export function problems(n: Night): Problem[] {
  const out: Problem[] = [];
  const seen = new Set<string>();
  for (const s of n.steps) {
    if (s.status !== "failed" && s.status !== "skipped") continue;
    if (s.key === "mcp" && s.status === "skipped" && /cap of \d+ searches/i.test(s.note) && !/failed,/.test(s.note)) continue; // a reached cap is a note, not a problem
    if (s.status === "skipped" && (BENIGN.test(s.note.trim()) || s.note.trim() === "")) continue;
    const words = known(s);
    const why = stepShort(s);
    const what = words?.what ?? (s.status === "failed" ? sentence(`${STEP_FAILED[s.key]}${why ? `: ${why}` : ""}`) : sentence(why));
    if (seen.has(what)) continue;
    seen.add(what);
    // golem's text, whole, only when it says more than the sentence does.
    const full = s.note.replace(/\s+/g, " ").trim();
    const same = (t: string): boolean => t.toLowerCase().replace(/[.\s]+$/, "") === full.toLowerCase().replace(/[.\s]+$/, "");
    out.push({ key: s.key, kind: s.status === "failed" ? "failed" : "skipped", what, todo: words?.todo ?? "", raw: full && !same(what) && (words || !same(why)) ? s.note.trim() : "", golem: words?.golem ?? false, refused: words?.refused ?? false });
  }
  if (n.status === "failed" && out.every((p) => p.kind !== "failed")) {
    const e = n.error ?? "";
    out.push({ key: "night", kind: "failed", what: e ? `The night failed: ${firstShort(e)}` : "The night failed.", todo: "Run the night again.", raw: e.trim().length > 120 ? e.trim() : "", golem: false, refused: false });
  }
  return out;
}

const firstShort = (t: string): string => sentence(t.replace(/\s+/g, " ").trim().slice(0, 140));

/** The server's own problems of a run's stages (`stages[].problems`), as the page's problems, so Today and Sources, Run say the same; null when the run carries none. */
export function stageProblems(n: Night): Problem[] | null {
  const stages = (n as Night & { stages?: { key: string; problems?: { text: string; action: string; details: string }[] }[] }).stages;
  if (!Array.isArray(stages)) return null;
  const out: Problem[] = [];
  for (const st of stages) {
    for (const q of st.problems ?? []) {
      const what = sentence(q.text);
      const action = q.action ? sentence(q.action) : "";
      const refused = /may not use the web/i.test(`${q.text} ${q.details}`);
      const golem = /golem is not reachable/i.test(`${q.text} ${q.details}`);
      out.push({ key: st.key, kind: "failed", what, todo: action, raw: q.details && q.details.trim() !== q.text.trim() ? q.details.trim() : "", golem, refused });
    }
  }
  return out.length > 0 ? out : null;
}
