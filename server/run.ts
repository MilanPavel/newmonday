import type { Database } from "bun:sqlite";
import type { Activity, JobView, Now } from "./activity.ts";
import { Refused } from "./applications.ts";
import type { NightShift, NightView } from "./night.ts";
import { MAX_SEARCHES, capOf, MCP_SITES, searchesToday } from "./mcp.ts";
import { DEFAULT_CAPS, DEFAULT_OSM_CAP } from "./placesStep.ts";
import { MAX_BUDGET, DEFAULT_BUDGET, DEFAULT_HOUR, ensurePerson, PERSON } from "./profile.ts";
import { DEFAULT_SHARES, normaliseShares, type Shares } from "./pick.ts";
import { STAGES, type Stage } from "./stages.ts";

/** The most companies a run may read for offices (each one is a golem run with web reads). */
export const MAX_OFFICES = 10;
export const MAX_PLACES = 200;

export type RunSettings = {
  /** The hour the night starts, local time. */
  hour: number;
  /** Postings scored in a run. */
  budget: number;
  maxBudget: number;
  /** Searches a day on each job site. */
  searches: number;
  maxSearches: number;
  /** Companies read for offices in a run. */
  offices: number;
  maxOffices: number;
  /** Companies looked up in OpenStreetMap in a run (after the ones the person asked for). */
  places: number;
  maxPlaces: number;
  /** How the limit is shared between places; three whole numbers that sum to 100. */
  shares: Shares;
};

export function settingsOf(db: Database): RunSettings {
  const r = db.query("SELECT night_hour AS hour, night_budget AS budget, mcp_searches AS searches, offices_cap AS offices, places_cap AS places, pick_home AS home, pick_remote AS remote, pick_elsewhere AS elsewhere FROM people WHERE id = ?").get(PERSON) as { hour: number; budget: number; searches: number; offices: number; places: number; home: number; remote: number; elsewhere: number } | null;
  return { hour: r?.hour ?? DEFAULT_HOUR, budget: r?.budget ?? DEFAULT_BUDGET, maxBudget: MAX_BUDGET, searches: r?.searches ?? capOf(db), maxSearches: MAX_SEARCHES, offices: r?.offices ?? DEFAULT_CAPS.companies, maxOffices: MAX_OFFICES, places: r?.places ?? DEFAULT_OSM_CAP, maxPlaces: MAX_PLACES, shares: r ? { home: r.home, remote: r.remote, elsewhere: r.elsewhere } : DEFAULT_SHARES };
}

/** Change the hour and the limits of a run; a value left out stays. Plain words for a value that is not allowed. */
export function saveSettings(db: Database, raw: unknown): RunSettings & { note?: string } {
  const b = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!b) throw new Refused("a JSON object is needed");
  const sets: string[] = [];
  const args: number[] = [];
  const whole = (key: string, column: string, min: number, max: number, what: string): void => {
    if (b[key] === undefined) return;
    const n = b[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw new Refused(`${what} is a whole number from ${min} to ${max}`);
    sets.push(`${column} = ?`);
    args.push(n);
  };
  whole("hour", "night_hour", 0, 23, "the hour a run starts at");
  whole("budget", "night_budget", 0, MAX_BUDGET, "the postings scored in a run");
  whole("searches", "mcp_searches", 0, MAX_SEARCHES, "the searches a day on each job site");
  whole("offices", "offices_cap", 0, MAX_OFFICES, "the companies read for offices");
  whole("places", "places_cap", 0, MAX_PLACES, "the companies looked up in OpenStreetMap");
  ensurePerson(db);
  let note = "";
  if (b["shares"] !== undefined) {
    const v = b["shares"];
    const cur = settingsOf(db).shares;
    const o = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    if (!o) throw new Refused("the shares are three numbers: home, remote and elsewhere");
    const part = (k: keyof Shares): number => {
      const n = o[k] === undefined ? cur[k] : o[k];
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100) throw new Refused(`the ${k === "home" ? "near home and country" : k} share is a whole number from 0 to 100`);
      return n;
    };
    const fixed = normaliseShares({ home: part("home"), remote: part("remote"), elsewhere: part("elsewhere") });
    note = fixed.note;
    sets.push("pick_home = ?", "pick_remote = ?", "pick_elsewhere = ?");
    args.push(fixed.shares.home, fixed.shares.remote, fixed.shares.elsewhere);
  }
  if (sets.length) db.query(`UPDATE people SET ${sets.join(", ")} WHERE id = ?`).run(...args, PERSON);
  return { ...settingsOf(db), ...(note ? { note } : {}) };
}

/** A stage as the page shows it: the stage and the run it comes from. */
export type StageRow = Stage & { run: number | null };

export type RunState = {
  running: boolean;
  /** The run going, else the last one; null before the first. */
  run: NightView | null;
  /** The six stages: from the run going; a stage that run does not run (a run of one stage) and any stage not run yet show the last run that ran it. */
  stages: StageRow[];
  /** The next run at the person's hour. */
  next: { at: string; hour: number };
  /** The night the server missed, said on the page and never caught up silently. */
  missed: { at: string } | null;
  settings: RunSettings;
  /** Searches left today on each job site, for the limits. */
  searchesLeft: number;
  history: NightView[];
  /** The smaller jobs (score N from Today, search more sources, offices), newest first. */
  jobs: JobView[];
  /** What runs now, a run or a smaller job; null when idle. */
  now: Now | null;
};

/** What the Run tab shows: the run, its stages (with the last results of the ones this run did not run), the next run, the settings and the earlier runs. */
export function runState(night: NightShift, db: Database, now: Date, activity: Activity, history = 10): RunState {
  const run = night.current(true);
  const past = night.recent(30);
  const stages: StageRow[] = STAGES.map((def) => {
    const mine = run?.stages.find((s) => s.key === def.key);
    if (run && mine && mine.status !== "idle") return { ...mine, run: run.id };
    const earlier = past.find((n) => n.id !== run?.id && n.stages.some((s) => s.key === def.key && s.status !== "idle" && s.status !== "waiting"));
    const found = earlier?.stages.find((s) => s.key === def.key);
    return earlier && found ? { ...found, run: earlier.id } : { ...(mine ?? { key: def.key, title: def.title, status: "idle", startedAt: null, finishedAt: null, counts: {}, detail: {}, note: "", problems: [], notes: [], golemRuns: [], calls: null, cost: null, model: null }), run: null };
  });
  const cap = capOf(db);
  return {
    running: night.running(),
    run,
    stages,
    next: { at: night.nextAt().toISOString(), hour: night.hour() },
    missed: night.missed(),
    settings: settingsOf(db),
    searchesLeft: MCP_SITES.reduce((n, s) => n + Math.max(0, cap - searchesToday(db, s.id, now)), 0),
    history: past.slice(0, history),
    jobs: activity.jobs(15),
    now: night.nowRunning(),
  };
}
