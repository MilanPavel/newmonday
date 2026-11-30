import type { Interview } from "./api.ts";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** A day as 2026-12-03 names it, as a date at noon UTC, so no zone moves it. */
const at = (day: string): { y: number; m: number; d: number; wd: number } => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay() };
};

/** "Thu 3 Dec". */
export const shortDay = (day: string): string => {
  const { m, d, wd } = at(day);
  return `${DAYS[wd]} ${d} ${MONTHS[m - 1]}`;
};
/** "Thursday 3 December". */
export const longDay = (day: string): string => {
  const { m, d, wd } = at(day);
  return `${LONG_DAYS[wd]} ${d} ${LONG_MONTHS[m - 1]}`;
};
/** "3 Dec". */
export const dayMonth = (day: string): string => {
  const { m, d } = at(day);
  return `${d} ${MONTHS[m - 1]}`;
};
/** "Thursday", for "After Thursday". */
export const weekday = (day: string): string => LONG_DAYS[at(day).wd] ?? "";

/** "in 3 days", "tomorrow", "today", "yesterday", "4 days ago". */
export function inDays(n: number): string {
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

const p2 = (n: number): string => String(n).padStart(2, "0");

/** "10:00–11:00" from a start and a length; just the start without a length, nothing without a start. */
export function timeRange(time: string | null, minutes: number | null): string {
  if (!time) return "";
  if (!minutes) return time;
  const [h, m] = time.split(":").map(Number) as [number, number];
  const end = (h * 60 + m + minutes) % (24 * 60);
  return `${time}–${p2(Math.floor(end / 60))}:${p2(end % 60)}`;
}

/** "Round 2 of 3: technical, 60 min". */
export function roundLine(i: Interview | null, round: number): string {
  const kind = i?.kind.trim() ?? "";
  const rounds = i?.rounds ?? null;
  const parts = [`Round ${round}${rounds ? ` of ${rounds}` : ""}${kind ? `: ${kind}` : ""}`];
  if (i?.minutes) parts[0] += `, ${i.minutes} min`;
  return parts[0] ?? "";
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "7 Nov 2026" as it was written: the first ten characters of an ISO time. */
export const isoDay = (iso: string): string => iso.slice(0, 10);

/** Why a question is likely, in the words of the design: the posting, your gap, their value, their blog, your notes. */
export const WHY_WORDS: Record<string, string> = { posting: "posting", gap: "your gap", values: "their value", blog: "their blog", notes: "from your notes", usual: "asked in most interviews" };

export const GLYPH = { ok: "✓", half: "◐", no: "○" } as const;
