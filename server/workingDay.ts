/** The person's working day: the hours a remote team's day is measured against. */
import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { resolveHome } from "./feeds/home.ts";
import { isZone, zoneOfHome } from "./zones.ts";

export const DEFAULT_START = 9 * 60;
export const DEFAULT_END = 17 * 60 + 30;

export type WorkingDay = { start: number; end: number; zone: string; /** True when the zone is the home's, not one the person chose. */ zoneIsDefault: boolean };

const clock = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** The person's working day: minutes from midnight and a zone; 9:00-17:30 in the home place's zone until the person sets their own. */
export function workingDay(db: Database): WorkingDay {
  const row = db.query("SELECT work_start AS start, work_end AS end, work_zone AS zone FROM people ORDER BY id LIMIT 1").get() as { start: number; end: number; zone: string } | null;
  const home = resolveHome(db);
  const zone = row?.zone && isZone(row.zone) ? row.zone : zoneOfHome(home.cc, home.lon);
  return { start: row?.start ?? DEFAULT_START, end: row?.end ?? DEFAULT_END, zone, zoneIsDefault: !(row?.zone && isZone(row.zone)) };
}

/** The working day as the profile API says it: times as "09:00", and the zone the day is read in. */
export const workingDayView = (db: Database): { start: string; end: string; timeZone: string; timeZoneIsDefault: boolean } => {
  const w = workingDay(db);
  return { start: clock(w.start), end: clock(w.end), timeZone: w.zone, timeZoneIsDefault: w.zoneIsDefault };
};

/** "9:00", "09:30" or "17:30" as minutes from midnight. */
function readClock(v: unknown, what: string): number {
  const m = typeof v === "string" ? /^(\d{1,2}):(\d{2})$/.exec(v.trim()) : null;
  const h = Number(m?.[1]);
  const mi = Number(m?.[2]);
  if (!m || h > 23 || mi > 59) throw new Refused(`${what} must be a time like 09:00`);
  return h * 60 + mi;
}

/**
 * The SQL a saved working day adds to the profile's update: start, end and zone are checked here, and the day must end after it starts
 * (against what is stored for the part the body leaves out). Nothing is written. Empty when the body has none.
 */
export function workingDaySets(db: Database, body: unknown): { sets: string[]; args: (string | number)[] } {
  if (body === undefined) return { sets: [], args: [] };
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Refused("workingDay must be an object with start, end and timeZone");
  const b = body as Record<string, unknown>;
  const sets: string[] = [];
  const args: (string | number)[] = [];
  const now = workingDay(db);
  let start = now.start;
  let end = now.end;
  if (b["start"] !== undefined) {
    start = readClock(b["start"], "the start of your day");
    sets.push("work_start = ?");
    args.push(start);
  }
  if (b["end"] !== undefined) {
    end = readClock(b["end"], "the end of your day");
    sets.push("work_end = ?");
    args.push(end);
  }
  if (end <= start) throw new Refused("your day must end after it starts");
  if (b["timeZone"] !== undefined) {
    const z = b["timeZone"];
    // An empty zone goes back to the home's.
    if (typeof z !== "string" || (z !== "" && !isZone(z))) throw new Refused("timeZone must be a time zone name such as Europe/Prague, or empty for the zone of your home");
    sets.push("work_zone = ?");
    args.push(z);
  }
  return { sets, args };
}
