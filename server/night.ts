import type { Database } from "bun:sqlite";
import { Activity, saySites, type Level, type LogLine, type Now, type Say } from "./activity.ts";
import { Refused } from "./applications.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import { ingest } from "./feeds/ingest.ts";
import type { Adapter, Http } from "./feeds/types.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { ENDED, type GolemRuns } from "./golem/types.ts";
import { candidates, personScope, type Pick } from "./matches.ts";
import { haveLine, pickByPlace, takenLine } from "./pick.ts";
import { settingsOf } from "./run.ts";
import type { NightPrep, PrepBuilder } from "./prep.ts";
import { correctRefusedRuns, purgeFinds, type SiteRun } from "./mcp.ts";
import { McpScout, scoutLine } from "./scout.ts";
import { capNote, cleanHeadline, officesLine, plainFailure, NOT_CONNECTED, plainReason, scoutReason, shortNote, siteTrouble, causeOf, tagged, stripSkippedSites, unscoredLine } from "./notes.ts";
import type { FeedProgress } from "./feeds/ingest.ts";
import type { SearchRow } from "./scout.ts";
import { emptyStage, funnel, isOnly, newStages, ONLY, readStages, STAGES, type Problem, type Stage, type StageKey, type StageStatus } from "./stages.ts";
import { feedName, searchesToday, capOf, mcpView, MCP_SITES } from "./mcp.ts";
import { activeGeocoder, type Geocoder } from "./geocode.ts";
import { DEFAULT_CAPS, DEFAULT_OSM_CAP, placesStep, type OfficesTally, type PlacesCaps } from "./placesStep.ts";
import { PlacesQueue, type QueueProgress } from "./placesQueue.ts";
import { DEFAULT_BUDGET, DEFAULT_HOUR, MAX_BUDGET, ensurePerson, PERSON, readProfile, type Profile } from "./profile.ts";
import { scoringProfile } from "./judging.ts";
import { finishRun, memo, postingText, readScore, saveMatch, type Score } from "./scoring.ts";

/** How many postings the brief is about. */
export const TOP = 3;
/** The timer does not start a night this soon after another one. */
export const TOO_SOON_MS = 4 * 3600_000;
/** When the timer finds a batch running, it asks again after this long. */
export const RETRY_MS = 15 * 60_000;
const MAX_BRIEF = 4000;

export type StepKey = "ingest" | "mcp" | "pick" | "scout" | "places";
export type StepStatus = "waiting" | "running" | "done" | "failed" | "skipped";
/** `note` is the full text; `short` is the first sentence (at most 160 characters), made when the night is read, so older nights have it too. */
export type NightStep = { key: StepKey; title: string; status: StepStatus; note: string; short: string; /** Only the places step: what its offices reading did. */ offices?: OfficesTally; /** Only the scout step: how many picked postings got no score. */ unscored?: number };
/** `catch-up` is only in old rows: a server start never starts a run any more. */
export type Trigger = "timer" | "manual" | "catch-up";
/** Who started a run: the person (a button), the night (the timer at the person's hour) or the first start (saving the profile for the first time). */
export type StartedBy = "person" | "night" | "first";
/** What the person asked to stop: "after" the step that runs, or "now". "" when nothing. */
export type StopMode = "" | "after" | "now";
export type NightState = "running" | "done" | "failed";

export type NightView = {
  id: number;
  trigger: Trigger;
  status: NightState;
  startedAt: string;
  finishedAt: string | null;
  steps: NightStep[];
  /** Feeds that answered, postings new to the database, postings picked for scoring, scores saved. */
  feeds: number;
  added: number;
  picked: number;
  scored: number;
  /** Null: golem does not say what a run cost. */
  cost: number | null;
  /** golem's one-line headline when it gave a fit one (at most 60 characters), else "": the page makes one then. */
  headline: string;
  brief: string;
  top: number[];
  /** What each job site did in the night's search (the `mcp` step): searched, skipped or failed, and why. It costs no model call. */
  mcp: SiteRun[];
  /** What the offices reading of the night adds to its one-line summary ("2 offices found", "offices not read: …"); "" when there is nothing to say. */
  officesLine: string;
  /** "2 postings could not be scored"; "" when every picked posting was scored. Those are picked again the next night. */
  unscoredLine: string;
  /** The packs refreshed before the interview day, with their own cap (the person's `prep_cap`). It never fails the night. */
  prep: NightPrep | null;
  error: string | null;
  /** The six stages of the run, in order (see `stages.ts`). */
  stages: Stage[];
  startedBy: StartedBy;
  /** The one stage a run was asked for ("feeds", "sites", "score", "places", "brief"), else null for a whole run. */
  only: string | null;
  /** True when a stop cut the run short: what it finished is kept. */
  stopped: boolean;
  /** What the person asked, while the run goes. */
  stop: StopMode;
  /** Model calls golem reported over the run's stages; null when it reports none. `cost` is the same for dollars. */
  calls: number | null;
  /** The plain lines of the run as they happened (at most 300, kept after it ends). Only on a run read by itself (`find`, the current one), else empty. */
  log: LogLine[];
  /** Where the run is now (step N of M, the current line, progress); null when it is not running. */
  now: Now | null;
};

/** What the night shift needs of time: the clock and a timer. Tests pass their own, so no test waits for real time. */
export type Timer = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

/** The real timer. It never keeps the process alive. */
export const REAL_TIMER: Timer = {
  set(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** The next time the clock shows `hour`:00, local time, after `now`. */
export function nextRunAt(now: Date, hour: number): Date {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (+next <= +now) next.setDate(next.getDate() + 1);
  return next;
}

export type NightDeps = {
  db: Database;
  hub: GolemHub;
  http: Http | undefined;
  now: () => Date;
  /** The Matches batch: a night does not start while it runs. */
  batchRunning: () => boolean;
  timer?: Timer;
  /** The feed adapters `ingest` reads; all of them by default. */
  adapters?: Adapter[];
  /** True while the hourly read runs: a night does not start then. */
  readRunning?: () => boolean;
  /** The search of the job sites over MCP; one is made from `hub` and `now` when absent. */
  mcp?: McpScout;
  /** The geocoder the places step uses (Nominatim); without one nothing is looked up. The setting "off" turns it off too. */
  geocoder?: Geocoder;
  /** What the places step may spend in a night: companies read for offices and geocoder requests. */
  placesCaps?: PlacesCaps;
  /** The queue of OpenStreetMap lookups, shared with the places API so the person's requests and the night never ask twice; one is made when absent. */
  places?: PlacesQueue;
  /** Prep packs: refreshed before the interview day. Without it the night leaves them alone. */
  prep?: PrepBuilder;
  /** The log of what happens and the smaller jobs; the app shares one with the Matches batch. One is made when absent. */
  activity?: Activity;
};

type Row = {
  id: number;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  steps: string;
  feeds: number;
  added: number;
  picked: number;
  scored: number;
  cost: number | null;
  brief: string;
  headline: string;
  top: string;
  mcp: string;
  prep: string;
  error: string | null;
  stages: string;
  started_by: string;
  only_stage: string | null;
  stopped: number;
  calls: number | null;
};

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const json = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

const STEPS: { key: StepKey; title: string }[] = [
  { key: "ingest", title: "Read the feeds" },
  { key: "mcp", title: "Search the job sites" },
  { key: "pick", title: "Pick what to score" },
  { key: "scout", title: "golem scores and writes the brief" },
  { key: "places", title: "Find offices and place the jobs" },
];

/** The steps with their short notes made from the full ones. */
const withShort = (steps: (Omit<NightStep, "short"> & { short?: string })[], sites: SiteRun[]): NightStep[] => steps.map((s) => ({ ...s, short: shortNote(s.key, s.note, sites) }));

const SHORTS: Record<StageKey, string> = { feeds: "reading feeds", sites: "searching sites", pick: "picking", score: "scoring", places: "places", brief: "brief" };

const KEY_OF: Record<StepKey, StageKey> = { ingest: "feeds", mcp: "sites", pick: "pick", scout: "score", places: "places" };

/** The stages of a row. An old row (a night before stages) has them made from its steps, so history shows something for it too. */
function stagesOf(r: Row, steps: NightStep[]): Stage[] {
  const stored = json<unknown[]>(r.stages ?? "[]", []);
  if (stored.length > 0) return readStages(stored);
  return STAGES.map((def) => {
    const st = steps.find((s) => KEY_OF[s.key] === def.key);
    if (!st) return emptyStage(def.key, "idle");
    const bad = st.status === "failed";
    return { ...emptyStage(def.key, st.status), note: st.short, problems: bad ? [{ text: plainFailure(st.note), action: "", details: st.note }] : [] };
  });
}

function view(r: Row): NightView {
  const mcp = json<SiteRun[]>(r.mcp, []);
  const steps = withShort(json<NightStep[]>(r.steps, []), mcp);
  return {
    id: r.id,
    trigger: r.trigger as Trigger,
    status: r.status as NightState,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    steps,
    feeds: r.feeds,
    added: r.added,
    picked: r.picked,
    scored: r.scored,
    cost: r.cost,
    headline: r.headline ?? "",
    brief: stripSkippedSites(r.brief),
    top: json<number[]>(r.top, []),
    mcp,
    officesLine: officesLine(steps.find((s) => s.key === "places")?.offices),
    unscoredLine: unscoredLine(steps.find((s) => s.key === "scout")?.unscored),
    prep: ((p) => (p && "packs" in p ? p : null))(json<NightPrep | null>(r.prep, null)),
    error: r.error,
    stages: stagesOf(r, steps),
    startedBy: ((b) => (b === "person" || b === "night" || b === "first" ? b : r.trigger === "timer" || r.trigger === "catch-up" ? "night" : "person"))(r.started_by),
    only: r.only_stage ?? null,
    stopped: r.stopped === 1,
    stop: "",
    calls: r.calls ?? null,
    log: [],
    now: null,
  };
}

/** One live night: its view, the ones waiting for it to change, and what a "Stop now" cancels. */
type Live = { night: NightView; cursor: { line: string; done: number | null; total: number | null }; rev: number; waiters: Set<() => void>; closed: boolean; cancels: Set<() => void>; nowSignal: Promise<void>; fireNow: () => void };

const sum = (xs: (number | null)[]): number | null => {
  const known = xs.filter((x): x is number => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/** What a person reads when the scoring cannot start; the raw reason goes to the problem's details. */
type Why = { text: string; action: string; cause: string };

/**
 * The night shift: a run of six stages (read the feeds, search the job sites, pick, golem scores, offices and places, brief and
 * prep packs), watched, stopped and run one stage at a time. It runs by a timer at the person's hour, or when the person asks
 * (a button, or the first start after the profile is saved); a server start never starts one. Never two at once, and not while a
 * Matches batch runs.
 */
export class NightShift {
  private live: Live | null = null;
  private handle: unknown = null;
  private stopped = true;
  private job: Promise<void> = Promise.resolve();
  /** A stage that "Stop now" cut but that cannot be canceled (a feed read in hand) and is still ending. */
  private dangling: Promise<void> | null = null;
  private readonly timer: Timer;
  /** The search of the job sites: the night's step and the "Search more sources" button share it. */
  readonly mcp: McpScout;
  /** The log and the smaller jobs. */
  readonly activity: Activity;

  constructor(private readonly d: NightDeps) {
    this.timer = d.timer ?? REAL_TIMER;
    this.activity = d.activity ?? new Activity(d.db, d.now);
    this.mcp = d.mcp ?? new McpScout(d.db, d.hub, d.now);
  }

  running(): boolean {
    return this.live?.night.status === "running";
  }

  /** Why a night cannot start now, or null. */
  blocked(): string | null {
    if (this.running()) return "a night is already running";
    if (this.dangling) return "the run you stopped is still ending its last request; try again in a moment";
    if (this.d.readRunning?.()) return "the hourly read of the feeds is running; the night shift waits until it ends";
    if (this.d.batchRunning()) return "postings are being scored; the night shift waits until that ends";
    return null;
  }

  /** The night under way, else the last one. */
  current(withLog = false): NightView | null {
    const l = this.live;
    const one = l ? { ...l.night, steps: withShort(l.night.steps, l.night.mcp), stages: l.night.stages.map((s) => ({ ...s })), now: this.nowOf(l) } : (this.recent(1)[0] ?? null);
    return one && withLog ? { ...one, log: this.activity.lines({ run: one.id }) } : one;
  }

  /** Where the live run is: the step it is at (among the steps this run runs), its latest line, its progress. */
  private nowOf(l: Live): Now | null {
    if (l.closed || l.night.status !== "running") return null;
    const mine = l.night.stages.filter((s) => s.status !== "idle");
    const at = Math.max(0, mine.findIndex((s) => s.status === "running"));
    const cur = mine[at];
    if (!cur) return null;
    return { kind: "run", id: l.night.id, short: SHORTS[cur.key], step: at + 1, of: mine.length, title: cur.title, line: l.cursor.line || cur.title, done: l.cursor.done, total: l.cursor.total };
  }

  /** What runs now, a run or a smaller job; null when nothing does. */
  nowRunning(): Now | null {
    return (this.live ? this.nowOf(this.live) : null) ?? this.activity.nowJob();
  }

  /** The last nights, newest first. */
  recent(n: number): NightView[] {
    return (this.d.db.query("SELECT * FROM nights WHERE person = ? ORDER BY id DESC LIMIT ?").all(PERSON, n) as Row[]).map(view);
  }

  /** One run by its id, with its stages as they ended (the live one as it is now). */
  find(id: number): NightView | null {
    if (this.live?.night.id === id) return this.current(true);
    const row = this.d.db.query("SELECT * FROM nights WHERE id = ? AND person = ?").get(id, PERSON) as Row | null;
    return row ? { ...view(row), log: this.activity.lines({ run: row.id }) } : null;
  }

  /** Resolves when the night under way (if any) is over. For tests and for a clean stop. */
  async idle(): Promise<void> {
    await this.job;
    await this.dangling;
  }

  /** The hour the person set, local time. */
  hour(): number {
    const row = this.d.db.query("SELECT night_hour AS h FROM people WHERE id = ?").get(PERSON) as { h: number } | null;
    return row?.h ?? DEFAULT_HOUR;
  }

  nextAt(): Date {
    return nextRunAt(this.d.now(), this.hour());
  }

  /**
   * The night the server missed, if any: the last time the hour passed with a confirmed profile and no run since. It is only said
   * on the page, never caught up: the next run is the next one at the hour, or the person's button.
   */
  missed(): { at: string } | null {
    const row = this.d.db.query("SELECT confirmed_at AS c FROM people WHERE id = ?").get(PERSON) as { c: string | null } | null;
    if (!row?.c) return null;
    const now = this.d.now();
    const prev = new Date(this.nextAt());
    prev.setDate(prev.getDate() - 1);
    // A little grace after the hour: the timer fires on the hour, and a run takes a moment to be recorded.
    if (+now - +prev < 10 * 60_000 || +prev <= Date.parse(row.c)) return null;
    const last = this.lastStart();
    return last !== null && last >= +prev ? null : { at: prev.toISOString() };
  }

  /** Begin the timer. Never starts a run: a night the server missed is said on the page, not caught up. */
  start(): void {
    this.stopped = false;
    // A night that was running when the process stopped will never finish.
    this.d.db.query("UPDATE nights SET status = 'failed', error = 'the server stopped during this night', finished_at = ? WHERE status = 'running'").run(this.d.now().toISOString());
    // Today's searches that golem refused were counted against the cap (B.101): they count nothing.
    correctRefusedRuns(this.d.db, this.d.now());
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.handle !== null) this.timer.clear(this.handle);
    this.handle = null;
  }

  /** Set the timer again, after the hour changed. */
  rearm(): void {
    if (!this.stopped) this.arm();
  }

  private lastStart(): number | null {
    const row = this.d.db.query("SELECT MAX(started_at) AS t FROM nights WHERE person = ?").get(PERSON) as { t: string | null };
    return row.t ? Date.parse(row.t) : null;
  }

  /** True before the first run of all: what "start the first search" may do, once. */
  neverRan(): boolean {
    return this.lastStart() === null;
  }

  private arm(): void {
    if (this.handle !== null) this.timer.clear(this.handle);
    this.handle = this.timer.set(() => this.fire(), Math.max(0, +this.nextAt() - +this.d.now()));
  }

  private fire(): void {
    this.handle = null;
    if (this.stopped) return;
    if (this.blocked()) {
      this.handle = this.timer.set(() => this.fire(), RETRY_MS);
      return;
    }
    const last = this.lastStart();
    if (last === null || +this.d.now() - last >= TOO_SOON_MS) void this.begin("night").catch(() => undefined);
    this.arm();
  }

  /** The person's button ("run now"), or the first start (`by` "first"). Throws `Refused` when a run or a batch is going. */
  async runNow(by: StartedBy = "person"): Promise<NightView> {
    return this.begin(by);
  }

  /** One stage alone ("feeds", "sites", "score", "places", "brief"), with the same rules and caps as in a whole run. */
  async runStage(stage: string): Promise<NightView> {
    if (!isOnly(stage)) throw new Refused(`a stage is one of ${Object.keys(ONLY).join(", ")}`, 404);
    return this.begin("person", stage);
  }

  /**
   * "after": the step that runs ends, the rest are not run. "now": the golem runs in hand are canceled and the run ends at once.
   * What the run finished stays. Says so (ok false) when nothing is going.
   */
  stopRun(mode: unknown): { ok: boolean; note: string; night: NightView | null } {
    if (mode !== "after" && mode !== "now") throw new Refused('stop is "after" (after this step) or "now"');
    const l = this.live;
    if (!l || l.night.status !== "running") return { ok: false, note: "no run is going now, so there is nothing to stop", night: this.current() };
    if (mode === "after" && l.night.stop === "now") return { ok: true, note: "the run is already stopping", night: this.current() };
    l.night.stop = mode;
    this.save(l, {});
    if (mode === "now") {
      for (const cancel of l.cancels) cancel();
      this.mcp.stop();
      l.fireNow();
    }
    return { ok: true, note: mode === "now" ? "stopping the run now" : "the run stops after this step", night: this.current() };
  }

  private async begin(by: StartedBy, only: string | null = null): Promise<NightView> {
    const blocked = this.blocked();
    if (blocked) throw new Refused(blocked, 409);
    ensurePerson(this.d.db);
    const steps: NightStep[] = STEPS.map((s) => ({ ...s, status: "waiting", note: "", short: "" }));
    const trigger: Trigger = by === "night" ? "timer" : "manual";
    const id = Number(
      this.d.db
        .query("INSERT INTO nights (person, trigger, status, started_at, steps, stages, started_by, only_stage) VALUES (?, ?, 'running', ?, ?, ?, ?, ?)")
        .run(PERSON, trigger, this.d.now().toISOString(), JSON.stringify(steps), JSON.stringify(newStages(only)), by, only).lastInsertRowid,
    );
    const night = this.read(id);
    let fireNow = (): void => undefined;
    const nowSignal = new Promise<void>((resolve) => (fireNow = resolve));
    this.live = { night, cursor: { line: "", done: null, total: null }, rev: 0, waiters: new Set(), closed: false, cancels: new Set(), nowSignal, fireNow };
    this.job = this.drive(this.live).catch(() => undefined);
    return this.current() as NightView;
  }

  private read(id: number): NightView {
    return view(this.d.db.query("SELECT * FROM nights WHERE id = ?").get(id) as Row);
  }

  /** Write what changed in the night, tell the watchers. After the run is closed nothing more is written (a stage that was cut ends alone). */
  private save(l: Live, patch: Partial<Omit<NightView, "id" | "trigger" | "startedAt">>, final = false): void {
    if (l.closed && !final) return;
    const n = Object.assign(l.night, patch);
    this.d.db
      .query("UPDATE nights SET status = ?, finished_at = ?, steps = ?, feeds = ?, added = ?, picked = ?, scored = ?, cost = ?, headline = ?, brief = ?, top = ?, mcp = ?, prep = ?, error = ?, stages = ?, stopped = ?, calls = ? WHERE id = ?")
      .run(n.status, n.finishedAt, JSON.stringify(n.steps), n.feeds, n.added, n.picked, n.scored, n.cost, n.headline, n.brief, JSON.stringify(n.top), JSON.stringify(n.mcp), JSON.stringify(n.prep), n.error, JSON.stringify(n.stages), n.stopped ? 1 : 0, n.calls, n.id);
    l.rev++;
    const waiting = [...l.waiters];
    l.waiters.clear();
    for (const w of waiting) w();
  }

  private step(l: Live, key: StepKey, status: StepStatus, note = "", offices?: OfficesTally, unscored?: number): void {
    if (l.closed) return;
    this.save(l, { steps: l.night.steps.map((s) => (s.key === key ? { ...s, status, note, ...(offices ? { offices } : {}), ...(unscored ? { unscored } : {}) } : s)) });
    if (offices) l.night.officesLine = officesLine(offices);
    if (unscored) l.night.unscoredLine = unscoredLine(unscored);
  }

  /** Change one stage and tell the watchers: its counts as they change, its status, its problems. A stage that was stopped stays so. */
  private stage(l: Live, key: StageKey, patch: Partial<Stage>): void {
    const cur = l.night.stages.find((s) => s.key === key);
    if (l.closed || !cur || cur.status === "stopped") return;
    l.night.stages = l.night.stages.map((s) => (s.key === key ? { ...s, ...patch } : s));
    this.save(l, { calls: sum(l.night.stages.map((s) => s.calls)), cost: sum(l.night.stages.map((s) => s.cost)) ?? l.night.cost });
  }

  private stageOf(l: Live, key: StageKey): Stage | undefined {
    return l.night.stages.find((s) => s.key === key);
  }

  /** The `say` of one stage of the run: a plain line in the log, the live line, and the progress when the stage knows its total. */
  private said(l: Live, key: StageKey): Say {
    return (text, how = {}) => {
      if (l.closed) return;
      this.activity.log({ run: l.night.id }, key, text, how.level ?? "");
      l.cursor = { line: text, done: how.done ?? l.cursor.done, total: how.total ?? l.cursor.total };
      this.poke(l);
    };
  }

  /** Tell the watchers something changed that is not saved in the run's row (a line, a progress). */
  private poke(l: Live): void {
    l.rev++;
    const waiting = [...l.waiters];
    l.waiters.clear();
    for (const w of waiting) w();
  }

  private open(l: Live, key: StageKey): void {
    this.stage(l, key, { status: "running", startedAt: this.d.now().toISOString() });
    l.cursor = { line: "", done: null, total: null };
    this.said(l, key)(`${STAGES.find((s) => s.key === key)!.title}: started`);
  }

  private close(l: Live, key: StageKey, status: StageStatus, patch: Partial<Stage> = {}): void {
    const say = this.said(l, key);
    for (const p of patch.problems ?? []) say(p.text, { level: "bad" });
    const note = patch.note ?? this.stageOf(l, key)?.note ?? "";
    const level: Level = status === "failed" ? "bad" : status === "done" ? "good" : "";
    say(`${status === "done" ? "done" : status}${note ? `: ${note}` : ""}`, { level });
    l.cursor = { line: l.cursor.line, done: null, total: null };
    this.stage(l, key, { status, finishedAt: this.d.now().toISOString(), ...patch });
  }

  /** Model calls and cost of some golem runs, where golem reports them (the sum of those that do). */
  private async usage(ids: string[]): Promise<{ calls: number | null; cost: number | null; model: string | null }> {
    const none = { calls: null, cost: null, model: null };
    if (ids.length === 0) return none;
    try {
      const runs = await this.d.hub.get();
      if (!runs.usage) return none;
      const all = await Promise.all(ids.map((id) => runs.usage!(id).catch(() => ({ calls: null, costUsd: null, model: null }))));
      return { calls: sum(all.map((u) => u.calls)), cost: sum(all.map((u) => u.costUsd)), model: all.find((u) => u.model)?.model ?? null };
    } catch {
      return none;
    }
  }

  /** The night as it changes: a snapshot now, one after each change, ending with the night. Nothing when there was none. */
  async *watch(): AsyncGenerator<NightView> {
    const l = this.live;
    if (!l) return;
    for (;;) {
      const rev = l.rev;
      const snapshot = this.current(true) as NightView;
      yield snapshot;
      if (snapshot.status !== "running") return;
      if (l.rev === rev) await new Promise<void>((resolve) => l.waiters.add(resolve));
    }
  }

  private async drive(l: Live): Promise<void> {
    const plan: StageKey[] = l.night.only ? ONLY[l.night.only]! : STAGES.map((s) => s.key);
    let picked: Awaited<ReturnType<NightShift["pickStep"]>> = null;
    const stageFn = (key: StageKey): Promise<void> => {
      if (key === "feeds") return this.ingestStep(l);
      if (key === "sites") return this.mcpStep(l);
      if (key === "pick") return this.pickStep(l).then((p) => void (picked = p));
      if (key === "score") return picked ? this.scoutStep(l, picked) : Promise.resolve();
      if (key === "places") return this.placesStep(l);
      return this.briefStep(l);
    };
    try {
      for (const [i, key] of plan.entries()) {
        if (l.night.stop !== "") {
          this.cut(l, plan.slice(i), "you stopped the run before this step");
          break;
        }
        const work = stageFn(key);
        const outcome = await Promise.race([work.then(() => "done" as const), l.nowSignal.then(() => "stop" as const)]);
        if (outcome === "stop") {
          // The stage in hand cannot be taken back: it ends alone, and a new run waits for it.
          this.close(l, key, "stopped", { note: "you stopped it; what it finished is kept" });
          this.cut(l, plan.slice(i + 1), "you stopped the run before this step");
          const ending = work.catch(() => undefined).finally(() => void (this.dangling === ending && (this.dangling = null)));
          this.dangling = ending;
          break;
        }
      }
    } catch (e) {
      l.night.error = `the run stopped: ${reason(e)}`;
    } finally {
      // Scores are in: a find that is not a match goes now.
      try {
        purgeFinds(this.d.db, this.d.now());
      } catch {
        // retention is tried again at the next search
      }
      const failed = l.night.steps.some((s) => s.status === "failed") || l.night.stages.some((s) => s.status === "failed") || l.night.error !== null;
      // A step that never got its turn is not left looking as if it were about to run.
      const steps = l.night.steps.map((s) => (s.status === "waiting" || s.status === "running" ? { ...s, status: "skipped" as const, note: s.note || "not reached" } : s));
      const stages = l.night.stages.map((s) => {
        if (s.status === "waiting") return { ...s, status: "skipped" as const, note: s.note || "not reached" };
        if (s.status === "running") return { ...s, status: "failed" as const, finishedAt: this.d.now().toISOString(), note: "the run ended before this step did", problems: [{ text: "this step did not finish", action: "run it again", details: l.night.error ?? "" }] };
        return s;
      });
      this.save(l, { steps, stages, status: failed ? "failed" : "done", finishedAt: this.d.now().toISOString(), stop: "" }, true);
      l.closed = true;
    }
  }

  /** Stages the run did not reach because of a stop: said so, and the run is marked as stopped. */
  private cut(l: Live, keys: StageKey[], note: string): void {
    if (keys.length === 0) return;
    for (const key of keys) this.stage(l, key, { status: "skipped", note });
    this.save(l, { stopped: true });
  }

  private async ingestStep(l: Live): Promise<void> {
    this.open(l, "feeds");
    this.step(l, "ingest", "running");
    if (!this.d.http) {
      this.step(l, "ingest", "failed", "this server has no network access to the feeds");
      this.close(l, "feeds", "failed", { note: "this server has no network access to the feeds", problems: [{ text: "this server has no network access to the feeds", action: "check the network of this computer, then read the feeds again", details: "", ...tagged("feeds", "no-network") }] });
      return;
    }
    try {
      const say = this.said(l, "feeds");
      const told = new Set<string>();
      let began = false;
      const res = await ingest(this.d.db, {
        http: this.d.http,
        adapters: this.d.adapters ?? ADAPTERS,
        now: this.d.now,
        onProgress: (rows) => {
          this.stage(l, "feeds", feedsView(rows));
          if (!began && rows.length > 0) {
            began = true;
            say(`reading ${rows.length} ${rows.length === 1 ? "feed" : "feeds"}`, { done: 0, total: rows.length });
          }
          for (const r of rows) {
            if (told.has(r.feed) || r.ended < r.planned) continue;
            told.add(r.feed);
            const name = feedName(r.feed);
            if (r.answered === 0) say(`${name}: ${r.error ? plainFailure(r.error).replace("something went wrong", "it did not answer") : "it did not answer"}`, { level: "bad", done: told.size, total: rows.length });
            else say(`${name}: ${r.postings} open, ${r.added} new`, { done: told.size, total: rows.length });
          }
        },
      });
      const asked = res.feeds.filter((f) => f.asked > 0);
      const answered = asked.filter((f) => f.answered > 0).length;
      const added = res.feeds.reduce((n, f) => n + f.added, 0);
      this.save(l, { feeds: answered, added });
      const firstError = res.feeds.find((f) => f.error)?.error ?? null;
      if (asked.length > 0 && answered === 0) this.step(l, "ingest", "failed", `no feed answered${firstError ? `: ${firstError}` : ""}`);
      else this.step(l, "ingest", "done", `${answered} of ${asked.length} feeds answered, ${added} postings new${firstError ? `; first error: ${firstError}` : ""}`);
      const problems: Problem[] = asked
        .filter((f) => f.error)
        .map((f) => ({ text: `${feedName(f.feed)}: ${plainFailure(f.error ?? "")}.`.replace("something went wrong.", "it did not answer."), action: "It is tried again next run; or read the feeds again now", details: f.error ?? "", ...tagged("feeds", causeOf(f.error ?? ""), feedName(f.feed)) }));
      const failedAll = asked.length > 0 && answered === 0;
      this.close(l, "feeds", failedAll ? "failed" : "done", {
        ...feedsView(res.feeds.filter((f) => f.asked > 0).map((f) => ({ feed: f.feed, planned: f.asked, started: f.asked, ended: f.asked, answered: f.answered, postings: f.postings, added: f.added, closed: f.closed, error: f.error }))),
        note: failedAll ? "no feed answered" : `${answered} of ${asked.length} feeds read, ${added} postings new`,
        problems,
      });
    } catch (e) {
      this.step(l, "ingest", "failed", reason(e));
      this.close(l, "feeds", "failed", { note: plainFailure(reason(e)), problems: [{ text: `The feeds could not be read: ${plainFailure(reason(e))}.`, action: "read the feeds again", details: reason(e), ...tagged("feeds", causeOf(reason(e))) }] });
    }
  }

  /**
   * The brief and the prep packs. The brief text came out of golem's scoring run (one run writes both), so this stage puts it
   * in place; a run of this stage alone takes the brief of the last run that had one. Then the packs of the interviews on the day the
   * run leads into are refreshed, at most the person's cap of them. golem is asked for each pack, so it counts apart from the scoring
   * budget. Whatever happens, the run goes on and is not failed.
   */
  private async briefStep(l: Live): Promise<void> {
    this.open(l, "brief");
    if (l.night.only === "brief" && l.night.brief === "") {
      const last = this.recent(20).find((n) => n.id !== l.night.id && n.brief !== "");
      if (last) this.save(l, { brief: last.brief, headline: last.headline, top: last.top });
    }
    const written = l.night.brief !== "";
    let prep: NightPrep | null = null;
    if (this.d.prep) {
      try {
        prep = await this.d.prep.night();
      } catch (e) {
        prep = { day: null, cap: 0, packs: [], note: `the packs were not refreshed: ${reason(e)}` };
      }
      this.save(l, { prep });
    }
    const ready = prep?.packs.filter((p) => p.status === "ready").length ?? 0;
    const problems: Problem[] = [];
    if (prep && prep.packs.length > ready) problems.push({ text: `${prep.packs.length - ready} of ${prep.packs.length} prep packs are not ready.`, action: "open the pack to see why", details: prep.note });
    if (prep?.note.startsWith("the packs were not refreshed")) problems.push({ text: "the prep packs could not be refreshed", action: "run this step again", details: prep.note });
    const bits = [written ? "brief written" : "no brief", prep ? (prep.packs.length ? `${ready} of ${prep.packs.length} packs refreshed` : prep.note || "no packs to refresh") : "packs left alone"];
    this.close(l, "brief", written || prep ? "done" : "skipped", {
      counts: { brief: written ? 1 : 0, packs: prep?.packs.length ?? 0, packsReady: ready, top: l.night.top.length },
      detail: { packs: prep?.packs ?? [], day: prep?.day ?? null, headline: l.night.headline },
      note: bits.join(", "),
      problems,
    });
  }

  /**
   * Search the job sites over MCP, after the feeds and before the pick. It calls no model, so it costs no part of the
   * night's budget; what it finds is scored later like any posting. A site that fails never stops the night.
   */
  private async mcpStep(l: Live): Promise<void> {
    this.open(l, "sites");
    this.step(l, "mcp", "running");
    const cap = capOf(this.d.db);
    const tally = (sites: SiteRun[]): Record<string, number> => ({
      sites: sites.filter((s) => s.status === "done" || s.status === "failed" || s.status === "running").length,
      searches: sites.reduce((n, s) => n + s.searches, 0),
      found: sites.reduce((n, s) => n + s.found, 0),
      read: sites.reduce((n, s) => n + s.read, 0),
      new: sites.reduce((n, s) => n + s.added, 0),
      searchesLeft: MCP_SITES.reduce((n, s) => n + Math.max(0, cap - searchesToday(this.d.db, s.id, this.d.now())), 0),
    });
    try {
      this.mcp.start("night");
      const say = this.said(l, "sites");
      const told = new Map<string, string>();
      for await (const v of this.mcp.watch()) {
        this.stage(l, "sites", { counts: tally(v.sites), detail: { sites: this.siteRows(v.sites) }, golemRuns: [...this.mcp.runIds] });
        saySites(told, v.sites, say);
      }
      const view = await this.mcp.done();
      this.save(l, { mcp: view.sites });
      const tried = view.sites.filter((s) => s.status === "done" || s.status === "failed");
      const note = scoutLine(view.sites);
      const status: StageStatus = sitesStatus(view.sites);
      const notes = siteNotes(view.sites, cap);
      this.step(l, "mcp", status as StepStatus, note);
      const counts = tally(view.sites);
      const usage = await this.usage(this.mcp.runIds);
      this.close(l, "sites", status, {
        counts,
        detail: { sites: this.siteRows(view.sites) },
        golemRuns: [...this.mcp.runIds],
        notes,
        note: tried.length === 0 ? (notes.length ? notes.join(" ") : "no site was searched") : `${counts["searches"]} searches, ${counts["found"]} found, ${counts["new"]} new to you`,
        problems: siteProblems(view.sites),
        calls: usage.calls,
        cost: usage.cost,
        model: usage.model,
      });
    } catch (e) {
      // Another search holds the sites (the button), or something broke: the night goes on.
      this.step(l, "mcp", "skipped", reason(e));
      this.close(l, "sites", "skipped", { note: e instanceof Refused ? "another search of the job sites is running" : plainFailure(reason(e)), problems: [{ text: e instanceof Refused ? "another search of the job sites is running" : "the job sites could not be searched", action: "run this step again when it ends", details: reason(e), ...tagged("sites", e instanceof Refused ? "busy" : causeOf(reason(e))) }] });
    }
  }

  /** The sites' rows with the searches each made (words, place, hits, new in the run). */
  private siteRows(sites: SiteRun[]): (SiteRun & { queries: SearchRow[] })[] {
    const view = mcpView(this.d.db, this.d.now());
    return sites.map((s) => {
      const v = view.sites.find((x) => x.id === s.site);
      // What the server already knows: the last search that was tried says whether golem had the site's tools.
      const connection = !v?.lastStatus ? "unknown" : v.lastStatus === "failed" && NOT_CONNECTED.test(v.lastReason) ? "not connected" : "connected";
      return { ...s, queries: this.mcp.searchRows[s.site] ?? [], used: v?.searchedToday ?? 0, cap: view.cap, connection, last: v?.lastStatus ?? null, lastReason: v?.lastStatus === "failed" ? plainReason(v.lastReason) : "" };
    });
  }

  /** Choose and read the candidates. Null when nothing is to be scored: the stages say why. */
  private async pickStep(l: Live): Promise<{ runs: GolemRuns; rows: Pick[]; profile: Profile; version: number } | null> {
    const db = this.d.db;
    this.open(l, "pick");
    this.step(l, "pick", "running");
    const row = db.query("SELECT profile, confirmed_at AS confirmedAt, profile_version AS version, night_budget AS budget FROM people WHERE id = ?").get(PERSON) as { profile: string; confirmedAt: string | null; version: number; budget: number };
    const shares = settingsOf(db).shares;
    const skip = (why: string, plain: Why): null => {
      this.step(l, "pick", "skipped", `scoring skipped: ${why}`);
      this.step(l, "scout", "skipped", `scoring skipped: ${why}`);
      const problems: Problem[] = [{ text: `${plain.text}.`, action: plain.action, details: why, ...tagged("score", plain.cause) }];
      this.close(l, "pick", "skipped", { note: plain.text, problems });
      this.stage(l, "score", { status: "skipped", note: plain.text, problems });
      return null;
    };
    const say = this.said(l, "pick");
    if (!row.confirmedAt) return skip("there is no confirmed profile yet, and nothing is scored without one", { text: "Nothing is scored without a confirmed profile", action: "save your profile first", cause: "no-profile" });
    const budget = Math.min(Math.max(row.budget ?? DEFAULT_BUDGET, 0), MAX_BUDGET);
    const f = funnel(db, budget);
    say(`${f.counts["new"]} postings have no score yet; ${f.counts["inScope"]} are in your scope, ${f.counts["yourKind"]} fit your kind of role`);
    if (budget === 0) return skip("the night's budget is 0", { text: "The limit of postings to score is 0", action: "raise the limit on this page", cause: "budget-zero" });
    let runs: GolemRuns;
    try {
      runs = await this.d.hub.get();
    } catch (e) {
      return skip(`golem is not reachable (${reason(e)})`, { text: "golem could not be reached", action: "start golem, then run this step again", cause: "golem-down" });
    }
    const by = pickByPlace(db, budget, shares);
    const rows = by.byPlace ? candidates(db, { scope: personScope(db), limit: budget, ids: by.ids }) : candidates(db, { scope: personScope(db), limit: budget });
    const places: Record<string, number> = by.byPlace ? { near: by.have.near, country: by.have.country, remote: by.have.remote, elsewhere: by.have.elsewhere, pickedNear: by.taken.near, pickedCountry: by.taken.country, pickedRemote: by.taken.remote, pickedElsewhere: by.taken.elsewhere } : {};
    if (by.byPlace) {
      say(haveLine(by.have, by.country));
      say(takenLine(by.taken, by.country));
    }
    if (rows.length === 0) {
      this.step(l, "pick", "done", "nothing new to score");
      this.step(l, "scout", "skipped", "nothing to score");
      this.close(l, "pick", "done", { counts: { ...f.counts, ...places }, detail: { notPicked: f.notPicked, ...(by.byPlace ? { country: by.country } : {}) }, note: "nothing new to score" });
      this.stage(l, "score", { status: "skipped", note: "nothing to score" });
      return null;
    }
    const http = memo(this.d.http);
    const texts = await Promise.all(rows.map((r) => postingText(db, http, r)));
    rows.forEach((r, i) => (r.text = texts[i] ?? ""));
    this.save(l, { picked: rows.length });
    say(`picked ${rows.length} of at most ${budget}; reading their text`);
    this.step(l, "pick", "done", `${rows.length} picked of at most ${budget}, ${texts.filter(Boolean).length} with their text`);
    this.close(l, "pick", "done", {
      counts: { ...f.counts, ...places, picked: rows.length, waiting: Math.max(0, f.counts["yourKind"]! - rows.length), withText: texts.filter(Boolean).length },
      detail: { notPicked: f.notPicked, ...(by.byPlace ? { country: by.country } : {}) },
      note: `${rows.length} picked of ${f.counts["yourKind"]} postings of your kind`,
    });
    const profile = readProfile(json<unknown>(row.profile, {}), false) ?? readProfile({}, false)!;
    return { runs, rows, profile, version: row.version };
  }

  /** The caps of the offices step: the person's number of companies (the setting), unless the app was given its own. */
  private caps(): PlacesCaps {
    if (this.d.placesCaps) return this.d.placesCaps;
    const r = this.d.db.query("SELECT offices_cap AS n, places_cap AS osm FROM people WHERE id = ?").get(PERSON) as { n: number; osm: number } | null;
    return { ...DEFAULT_CAPS, companies: r?.n ?? DEFAULT_CAPS.companies, osm: r?.osm ?? DEFAULT_OSM_CAP };
  }

  /** After scoring: offices of a few companies, a few addresses looked up, every posting placed. It never fails the night: a problem is a line in the note. */
  private async placesStep(l: Live): Promise<void> {
    this.open(l, "places");
    this.step(l, "places", "running");
    try {
      const caps = this.caps();
      const say = this.said(l, "places");
      const told = new Set<string>();
      const queue = this.d.places ?? new PlacesQueue({ db: this.d.db, hub: this.d.hub, geocoder: () => activeGeocoder(this.d.db, this.d.geocoder), now: this.d.now });
      const queueStage = (p: QueueProgress): void => {
        if (p.current && !told.has(`osm|${p.done}`)) {
          told.add(`osm|${p.done}`);
          say(`OpenStreetMap: ${p.current.company}${p.current.city ? ` in ${p.current.city}` : ""}`, { done: p.done, total: p.total });
        }
        const cur = this.stageOf(l, "places");
        this.stage(l, "places", { counts: { ...cur?.counts, osmTotal: p.total, osmDone: p.done, osmFound: p.found, osmNotFound: p.notFound }, detail: { ...cur?.detail, queue: { phase: p.phase, total: p.total, done: p.done, found: p.found, notFound: p.notFound, waiting: p.waiting, pending: p.pending, current: p.current, error: p.error } } });
      };
      const res = await placesStep({
        db: this.d.db,
        hub: this.d.hub,
        geocoder: activeGeocoder(this.d.db, this.d.geocoder),
        now: this.d.now,
        caps,
        queue,
        onQueue: queueStage,
        onCompanies: (rows) => {
          const read = rows.filter((r) => r.status === "read").length;
          for (const r of rows) {
            const key = `${r.company}|${r.status}`;
            if (told.has(key) || r.status === "waiting" || r.status === "reading" || r.status === "skipped") continue;
            told.add(key);
            const total = rows.length;
            if (r.status === "read") say(`${r.company}: ${r.offices} ${r.offices === 1 ? "office" : "offices"} found`, { done: read, total });
            else say(`${r.company}: offices not read${r.reason ? `, ${plainFailure(r.reason).replace("something went wrong", "it could not be read")}` : ""}`, { level: "bad", done: read, total });
          }
          const cur = this.stageOf(l, "places");
          this.stage(l, "places", { counts: { ...cur?.counts, companies: caps.companies, read: rows.filter((r) => r.status === "read").length, offices: rows.reduce((n, r) => n + r.offices, 0) }, detail: { ...cur?.detail, companies: companyRows(rows) } });
        },
      });
      this.step(l, "places", res.status, res.note, res.offices);
      const problems: Problem[] = res.problems.map((raw) => {
        const at = raw.indexOf(": ");
        const company = at > 0 && !raw.startsWith("golem is not") ? raw.slice(0, at) : "";
        const why = plainFailure(at > 0 ? raw.slice(at + 2) : raw);
        return { text: company ? `The offices of ${company} were not read: ${why}.` : `Offices were not read: ${why}.`, action: "It is tried again next run; or run this step again", details: raw, ...tagged("places", causeOf(raw), company || undefined, true) };
      });
      if (res.offices.refused) problems.unshift({ text: "golem's researcher may not use the web, so no offices were read.", action: "allow web use for the researcher in golem, then run this step again", details: res.note, ...tagged("places", "web-refused") });
      const usage = await this.usage(res.runs);
      this.close(l, "places", res.status, {
        counts: { companies: caps.companies, read: res.counts.read, offices: res.counts.found, looked: res.counts.asked, waiting: res.counts.waiting, placed: res.counts.pointed, osmDone: res.counts.osm.done, osmFound: res.counts.osm.found, osmNotFound: res.counts.osm.notFound, osmWaiting: res.counts.osm.waiting },
        golemRuns: res.runs,
        detail: { companies: this.stageOf(l, "places")?.detail["companies"] ?? [], queue: { ...(this.stageOf(l, "places")?.detail["queue"] as object | undefined), current: null } },
        note: `${res.counts.osm.done ? `${res.counts.osm.found} of ${res.counts.osm.done} companies found in OpenStreetMap, ` : ""}${res.counts.read} companies read for offices, ${res.counts.found} offices found, ${res.counts.pointed} postings with a point`,
        problems,
        calls: usage.calls,
        cost: usage.cost,
        model: usage.model,
      });
    } catch (e) {
      this.step(l, "places", "skipped", `places not done: ${reason(e)}`);
      this.close(l, "places", "skipped", { note: "places were not done", problems: [{ text: `Places were not done: ${plainFailure(reason(e))}.`, action: "run this step again", details: reason(e), ...tagged("places", causeOf(reason(e))) }] });
    }
  }

  private async scoutStep(l: Live, p: { runs: GolemRuns; rows: Pick[]; profile: Profile; version: number }): Promise<void> {
    const db = this.d.db;
    this.open(l, "score");
    this.step(l, "scout", "running");
    const sent = new Map(p.rows.map((r) => [String(r.id), r]));
    const named = (r: Pick): { id: number; title: string; company: string } => ({ id: r.id, title: r.title, company: r.company });
    this.stage(l, "score", { counts: { total: p.rows.length, scored: 0 }, detail: { inWork: p.rows.map(named) } });
    const say = this.said(l, "score");
    say(`sending ${p.rows.length} ${p.rows.length === 1 ? "posting" : "postings"} to golem`, { done: 0, total: p.rows.length });
    let id: string;
    try {
      id = await p.runs.start(
        "nightly_scout",
        { profile: scoringProfile(db), postings: p.rows.map((r) => ({ id: String(r.id), title: r.title, company: r.company, place: r.place, text: r.text })), top: TOP },
        { user: personUser(PERSON) },
      );
    } catch (e) {
      this.step(l, "scout", "failed", `golem did not start the run: ${reason(e)}`);
      this.close(l, "score", "failed", { note: "golem could not be reached", problems: [{ text: "Scoring did not start: golem could not be reached.", action: "start golem, then run this step again", details: reason(e), ...tagged("score", "golem-down") }], detail: { inWork: [] } });
      return;
    }
    db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'nightly_scout', ?, 'submitted', ?)").run(id, PERSON, this.d.now().toISOString());
    db.query("UPDATE nights SET run = ? WHERE id = ?").run(id, l.night.id);
    this.stage(l, "score", { golemRuns: [id] });
    const cancel = (): void => void p.runs.cancel(id).catch(() => false);
    l.cancels.add(cancel);
    const fail = (raw: string) => {
      const why = scoutReason(raw);
      finishRun(db, id, "failed", why, null, this.d.now());
      this.step(l, "scout", "failed", why);
      this.close(l, "score", "failed", { note: plainFailure(raw), problems: [{ text: `Scoring failed: ${plainFailure(raw)}.`, action: "run this step again", details: raw, ...tagged("score", causeOf(raw)) }], detail: { inWork: [] } });
    };
    try {
      let end: { state: string; error: string | null } | null = null;
      for await (const ev of p.runs.events(id)) {
        if (ev.kind === "step") {
          this.stage(l, "score", { detail: { inWork: p.rows.map(named), golemStep: ev.title } });
          say(`golem: ${ev.title}`);
        }
        if (ev.kind === "state" && ENDED.includes(ev.state)) {
          end = ev;
          break;
        }
      }
      if (!end) return fail("golem stopped sending events before the run ended");
      if (end.state === "canceled") return fail("the run was canceled");
      if (end.state === "failed") return fail(end.error ?? "golem gave no reason");
      const out = (await p.runs.output(id)) as { scores?: unknown; top?: unknown; headline?: unknown; brief?: unknown } | null;
      const saved: { posting: number; score: Score }[] = [];
      for (const item of Array.isArray(out?.scores) ? (out.scores as unknown[]) : []) {
        const key = typeof item === "object" && item !== null ? String((item as { id?: unknown }).id) : "";
        const row = sent.get(key);
        const score = readScore(item);
        if (row && score && !saved.some((s) => s.posting === row.id)) saved.push({ posting: row.id, score });
      }
      if (saved.length === 0) return fail("golem returned no usable score");
      const hadText = new Map(p.rows.map((r) => [r.id, r.text !== ""]));
      db.transaction(() => {
        for (const s of saved) saveMatch(db, s.posting, s.score, p.version, hadText.get(s.posting) ?? false, id, this.d.now());
      })();
      const ids = new Set(saved.map((s) => s.posting));
      saved.forEach((s, i) => {
        const r = sent.get(String(s.posting));
        say(`${i + 1} of ${p.rows.length} · ${r?.title ?? "posting"}, ${r?.company ?? ""} → ${s.score.score} ${s.score.verdict}`, { done: i + 1, total: p.rows.length });
      });
      const named3 = (Array.isArray(out?.top) ? (out.top as unknown[]) : []).map((t) => Number(t)).filter((n, i, all) => ids.has(n) && all.indexOf(n) === i);
      const top = (named3.length ? named3 : [...saved].sort((a, b) => b.score.score - a.score.score).map((s) => s.posting)).slice(0, TOP);
      const brief = typeof out?.brief === "string" ? out.brief.trim().slice(0, MAX_BRIEF) : "";
      finishRun(db, id, "completed", null, { scores: saved.length }, this.d.now());
      this.save(l, { scored: saved.length, top, brief, headline: brief ? cleanHeadline(out?.headline) : "" });
      const unscored = p.rows.length - saved.length;
      this.step(l, "scout", "done", `${saved.length} of ${p.rows.length} scored${brief ? ", brief written" : ", golem wrote no brief"}${unscored > 0 ? `, ${unscoredLine(unscored)}` : ""}`, undefined, unscored);
      const count = (v: string): number => saved.filter((s) => s.score.verdict === v).length;
      const usage = await this.usage([id]);
      this.close(l, "score", "done", {
        counts: { total: p.rows.length, scored: saved.length, strong: count("strong"), maybe: count("maybe"), skip: count("skip"), couldNot: unscored },
        detail: { inWork: [], unscored: p.rows.filter((r) => !ids.has(r.id)).map(named) },
        note: `${saved.length} of ${p.rows.length} scored${unscored > 0 ? `, ${unscoredLine(unscored)}` : ""}`,
        problems: unscored > 0 ? [{ text: `${unscoredLine(unscored)}.`, action: "they are picked again in the next run", details: "", ...tagged("score", "unscored") }] : [],
        calls: usage.calls,
        cost: usage.cost,
        model: usage.model,
      });
    } catch (e) {
      fail(reason(e));
    } finally {
      l.cancels.delete(cancel);
    }
  }
}

/** The notes of the job sites' search: a site whose daily searches are used, or that waits for its own rule, is told neutrally, never as a problem. */
export function siteNotes(sites: SiteRun[], cap: number): string[] {
  return sites.filter((s) => s.status === "skipped" && (s.capped || s.paused)).map((s) => (s.capped ? capNote(s.name, cap) : `${s.name}: ${s.reason}`));
}

/**
 * How the job sites' search ended: failed only when every site that was not switched off failed; skipped when none was
 * searched (a cap alone included); else done, the failed ones listed as problems.
 */
export function sitesStatus(sites: SiteRun[]): "done" | "failed" | "skipped" {
  const tried = sites.filter((s) => s.status === "done" || s.status === "failed");
  if (tried.length === 0) return "skipped";
  const enabled = sites.filter((s) => !(s.status === "skipped" && /switched off/.test(s.reason)));
  return enabled.every((s) => s.status === "failed") ? "failed" : "done";
}

/** What the job sites' search says to a person as a problem: a site that failed or could not be reached; a site switched off or at its cap is no trouble. */
export function siteProblems(sites: SiteRun[]): Problem[] {
  const out: Problem[] = [];
  for (const s of sites) {
    if (s.status === "failed") out.push(siteTrouble(s));
    else if (s.status === "skipped" && (s.capped || s.paused)) continue; // a reached cap or a site's own wait is a note (`siteNotes`), not a problem
    else if (s.status === "skipped" && s.reason && !/switched off|stopped/.test(s.reason)) {
      const profile = /no confirmed profile|names no role/.test(s.reason);
      out.push({ text: `${s.name}: ${profile ? "it needs a confirmed profile with the roles you want" : plainFailure(s.reason)}.`, action: profile ? "save your profile first" : "start golem, then search again", details: s.reason, ...tagged("sites", profile ? "no-profile" : causeOf(s.reason), s.name) });
    }
  }
  return out;
}

/** Counts and rows of the feeds stage from what each feed has done so far: waiting, reading, read or failed (with a plain reason). */
export function feedsView(rows: FeedProgress[]): { counts: Record<string, number>; detail: Record<string, unknown> } {
  const feeds = rows.map((r) => {
    const finished = r.ended >= r.planned;
    const status = r.started === 0 ? "waiting" : !finished ? "reading" : r.answered > 0 ? "read" : "failed";
    const reason = r.error ? `${plainFailure(r.error).replace("something went wrong", "it did not answer")}` : status === "failed" ? "it did not answer" : "";
    return { feed: r.feed, name: feedName(r.feed), status, tasks: r.planned, done: r.ended, postings: r.postings, new: r.added, closed: r.closed, reason: status === "failed" || (r.error && finished) ? reason : "", details: r.error ?? "" };
  });
  const n = (f: (r: (typeof feeds)[number]) => boolean): number => feeds.filter(f).length;
  return {
    counts: { feeds: rows.length, read: n((f) => f.status === "read"), failed: n((f) => f.status === "failed"), seen: rows.reduce((a, r) => a + r.postings, 0), new: rows.reduce((a, r) => a + r.added, 0), closed: rows.reduce((a, r) => a + r.closed, 0) },
    detail: { feeds },
  };
}

/** The companies read for offices, as the page shows them: a plain reason apart from the raw one. */
export function companyRows(rows: { company: string; status: string; offices: number; reason: string }[]): unknown[] {
  return rows.map((r) => ({ name: r.company, status: r.status, offices: r.offices, reason: r.reason ? plainFailure(r.reason).replace("something went wrong", "it could not be read") : "", details: r.reason }));
}
