/** The words of the Today page: dates, ages, scopes and the night's line. Kept apart from the components so a test can read them. */
import type { Night, NightStep } from "./api.ts";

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

/** What a night did, in one line: "9 feeds read · 131 new · 12 of 12 scored", then why it failed or what it skipped. */
export function nightFacts(n: Night, detail = true): string[] {
  if (n.status === "running") return ["under way"];
  const parts = [`${plural(n.feeds, "feed")} read`, `${fmt(n.added)} new`];
  if (n.scored > 0 || (n.picked > 0 && n.status !== "failed")) parts.push(`${fmt(n.scored)} of ${fmt(n.picked)} scored`);
  if (n.officesLine) parts.push(n.officesLine);
  if (n.unscoredLine) parts.push(n.unscoredLine);
  if (n.cost !== null) parts.push(`cost ${n.cost.toFixed(2)}`);
  if (n.status === "failed") parts.push(failure(n, detail));
  else {
    const s = skipped(n);
    if (s) parts.push(s);
  }
  return parts;
}
