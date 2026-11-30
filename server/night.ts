import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import { ingest } from "./feeds/ingest.ts";
import type { Adapter, Http } from "./feeds/types.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { ENDED, type GolemRuns } from "./golem/types.ts";
import { candidates, personScope, type Pick } from "./matches.ts";
import type { NightPrep, PrepBuilder } from "./prep.ts";
import { correctRefusedRuns, purgeFinds, type SiteRun } from "./mcp.ts";
import { McpScout, scoutLine } from "./scout.ts";
import { cleanHeadline, officesLine, scoutReason, shortNote, stripSkippedSites, unscoredLine } from "./notes.ts";
import { activeGeocoder, type Geocoder } from "./geocode.ts";
import { placesStep, type OfficesTally, type PlacesCaps } from "./placesStep.ts";
import { DEFAULT_BUDGET, DEFAULT_HOUR, MAX_BUDGET, ensurePerson, PERSON, readProfile, type Profile } from "./profile.ts";
import { finishRun, memo, postingText, profilePayload, readScore, saveMatch, type Score } from "./scoring.ts";

/** How many postings the brief is about. */
export const TOP = 3;
/** A start that finds the last night older than this runs one at once. */
export const CATCH_UP_MS = 20 * 3600_000;
/** The timer does not start a night this soon after another one. */
export const TOO_SOON_MS = 4 * 3600_000;
/** When the timer finds a batch running, it asks again after this long. */
export const RETRY_MS = 15 * 60_000;
const MAX_BRIEF = 4000;

export type StepKey = "ingest" | "mcp" | "pick" | "scout" | "places";
export type StepStatus = "waiting" | "running" | "done" | "failed" | "skipped";
/** `note` is the full text; `short` is the first sentence (at most 160 characters), made when the night is read, so older nights have it too. */
export type NightStep = { key: StepKey; title: string; status: StepStatus; note: string; short: string; /** Only the places step: what its offices reading did. */ offices?: OfficesTally; /** Only the scout step: how many picked postings got no score. */ unscored?: number };
export type Trigger = "timer" | "manual" | "catch-up";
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
  /** Prep packs: refreshed before the interview day. Without it the night leaves them alone. */
  prep?: PrepBuilder;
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
  };
}

/** One live night: its view and the ones waiting for it to change. */
type Live = { night: NightView; rev: number; waiters: Set<() => void> };

/**
 * The night shift: read the feeds, pick the candidates, have golem's `nightly_scout` score them and write the
 * brief. One job with three recorded steps. It runs by a timer at the person's hour, once at the start when the
 * last night is old, or when the person asks. Never two at once, and not while a Matches batch runs.
 */
export class NightShift {
  private live: Live | null = null;
  private handle: unknown = null;
  private stopped = true;
  private job: Promise<void> = Promise.resolve();
  private readonly timer: Timer;
  /** The search of the job sites: the night's step and the "Search more sources" button share it. */
  readonly mcp: McpScout;

  constructor(private readonly d: NightDeps) {
    this.timer = d.timer ?? REAL_TIMER;
    this.mcp = d.mcp ?? new McpScout(d.db, d.hub, d.now);
  }

  running(): boolean {
    return this.live?.night.status === "running";
  }

  /** Why a night cannot start now, or null. */
  blocked(): string | null {
    if (this.running()) return "a night is already running";
    if (this.d.readRunning?.()) return "the hourly read of the feeds is running; the night shift waits until it ends";
    if (this.d.batchRunning()) return "postings are being scored; the night shift waits until that ends";
    return null;
  }

  /** The night under way, else the last one. */
  current(): NightView | null {
    if (this.live) return { ...this.live.night, steps: withShort(this.live.night.steps, this.live.night.mcp) };
    return this.recent(1)[0] ?? null;
  }

  /** The last nights, newest first. */
  recent(n: number): NightView[] {
    return (this.d.db.query("SELECT * FROM nights WHERE person = ? ORDER BY id DESC LIMIT ?").all(PERSON, n) as Row[]).map(view);
  }

  /** Resolves when the night under way (if any) is over. For tests and for a clean stop. */
  idle(): Promise<void> {
    return this.job;
  }

  /** The hour the person set, local time. */
  hour(): number {
    const row = this.d.db.query("SELECT night_hour AS h FROM people WHERE id = ?").get(PERSON) as { h: number } | null;
    return row?.h ?? DEFAULT_HOUR;
  }

  nextAt(): Date {
    return nextRunAt(this.d.now(), this.hour());
  }

  /** Begin the timer. A night the server missed runs at once when the last one is older than 20 hours. */
  start(): void {
    this.stopped = false;
    // A night that was running when the process stopped will never finish.
    this.d.db.query("UPDATE nights SET status = 'failed', error = 'the server stopped during this night', finished_at = ? WHERE status = 'running'").run(this.d.now().toISOString());
    // Today's searches that golem refused were counted against the cap (B.101): they count nothing.
    correctRefusedRuns(this.d.db, this.d.now());
    if (this.catchUp()) void this.begin("catch-up").catch(() => undefined);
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

  private catchUp(): boolean {
    const last = this.lastStart();
    if (last === null) {
      // The very first start: there is nothing to catch up on until the person has a confirmed profile.
      const row = this.d.db.query("SELECT confirmed_at AS c FROM people WHERE id = ?").get(PERSON) as { c: string | null } | null;
      return Boolean(row?.c);
    }
    return +this.d.now() - last > CATCH_UP_MS;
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
    if (last === null || +this.d.now() - last >= TOO_SOON_MS) void this.begin("timer").catch(() => undefined);
    this.arm();
  }

  /** The person's button. Throws `Refused` when a night or a batch is running. */
  async runNow(): Promise<NightView> {
    return this.begin("manual");
  }

  private async begin(trigger: Trigger): Promise<NightView> {
    const blocked = this.blocked();
    if (blocked) throw new Refused(blocked, 409);
    ensurePerson(this.d.db);
    const steps: NightStep[] = STEPS.map((s) => ({ ...s, status: "waiting", note: "", short: "" }));
    const id = Number(this.d.db.query("INSERT INTO nights (person, trigger, status, started_at, steps) VALUES (?, ?, 'running', ?, ?)").run(PERSON, trigger, this.d.now().toISOString(), JSON.stringify(steps)).lastInsertRowid);
    const night = this.read(id);
    this.live = { night, rev: 0, waiters: new Set() };
    this.job = this.drive(this.live).catch(() => undefined);
    return this.current() as NightView;
  }

  private read(id: number): NightView {
    return view(this.d.db.query("SELECT * FROM nights WHERE id = ?").get(id) as Row);
  }

  /** Write what changed in the night, tell the watchers. */
  private save(l: Live, patch: Partial<Omit<NightView, "id" | "trigger" | "startedAt">>): void {
    const n = Object.assign(l.night, patch);
    this.d.db
      .query("UPDATE nights SET status = ?, finished_at = ?, steps = ?, feeds = ?, added = ?, picked = ?, scored = ?, cost = ?, headline = ?, brief = ?, top = ?, mcp = ?, prep = ?, error = ? WHERE id = ?")
      .run(n.status, n.finishedAt, JSON.stringify(n.steps), n.feeds, n.added, n.picked, n.scored, n.cost, n.headline, n.brief, JSON.stringify(n.top), JSON.stringify(n.mcp), JSON.stringify(n.prep), n.error, n.id);
    l.rev++;
    const waiting = [...l.waiters];
    l.waiters.clear();
    for (const w of waiting) w();
  }

  private step(l: Live, key: StepKey, status: StepStatus, note = "", offices?: OfficesTally, unscored?: number): void {
    this.save(l, { steps: l.night.steps.map((s) => (s.key === key ? { ...s, status, note, ...(offices ? { offices } : {}), ...(unscored ? { unscored } : {}) } : s)) });
    if (offices) l.night.officesLine = officesLine(offices);
    if (unscored) l.night.unscoredLine = unscoredLine(unscored);
  }

  /** The night as it changes: a snapshot now, one after each change, ending with the night. Nothing when there was none. */
  async *watch(): AsyncGenerator<NightView> {
    const l = this.live;
    if (!l) return;
    for (;;) {
      const rev = l.rev;
      const snapshot = this.current() as NightView;
      yield snapshot;
      if (snapshot.status !== "running") return;
      if (l.rev === rev) await new Promise<void>((resolve) => l.waiters.add(resolve));
    }
  }

  private async drive(l: Live): Promise<void> {
    try {
      await this.ingestStep(l);
      await this.mcpStep(l);
      const picked = await this.pickStep(l);
      if (picked) await this.scoutStep(l, picked);
      await this.placesStep(l);
      await this.prepStep(l);
    } catch (e) {
      l.night.error = `the night stopped: ${reason(e)}`;
    } finally {
      // Scores are in: a find that is not a match goes now.
      try {
        purgeFinds(this.d.db, this.d.now());
      } catch {
        // retention is tried again at the next search
      }
      const failed = l.night.steps.some((s) => s.status === "failed") || l.night.error !== null;
      // A step that never got its turn is not left looking as if it were about to run.
      const steps = l.night.steps.map((s) => (s.status === "waiting" || s.status === "running" ? { ...s, status: "skipped" as const, note: s.note || "not reached" } : s));
      this.save(l, { steps, status: failed ? "failed" : "done", finishedAt: this.d.now().toISOString() });
    }
  }

  private async ingestStep(l: Live): Promise<void> {
    this.step(l, "ingest", "running");
    if (!this.d.http) {
      this.step(l, "ingest", "failed", "this server has no network access to the feeds");
      return;
    }
    try {
      const res = await ingest(this.d.db, { http: this.d.http, adapters: this.d.adapters ?? ADAPTERS, now: this.d.now });
      const asked = res.feeds.filter((f) => f.asked > 0);
      const answered = asked.filter((f) => f.answered > 0).length;
      const added = res.feeds.reduce((n, f) => n + f.added, 0);
      this.save(l, { feeds: answered, added });
      const firstError = res.feeds.find((f) => f.error)?.error ?? null;
      if (asked.length > 0 && answered === 0) this.step(l, "ingest", "failed", `no feed answered${firstError ? `: ${firstError}` : ""}`);
      else this.step(l, "ingest", "done", `${answered} of ${asked.length} feeds answered, ${added} postings new${firstError ? `; first error: ${firstError}` : ""}`);
    } catch (e) {
      this.step(l, "ingest", "failed", reason(e));
    }
  }

  /**
   * Refresh the prep packs of the interviews on the day this night leads into, at most the person's cap of them. golem is
   * asked for each pack, so it counts apart from the scoring budget. Whatever happens, the night goes on and is not failed.
   */
  private async prepStep(l: Live): Promise<void> {
    if (!this.d.prep) return;
    try {
      this.save(l, { prep: await this.d.prep.night() });
    } catch (e) {
      this.save(l, { prep: { day: null, cap: 0, packs: [], note: `the packs were not refreshed: ${reason(e)}` } });
    }
  }

  /**
   * Search the job sites over MCP, after the feeds and before the pre-score. It calls no model, so it costs no part of the
   * night's budget; what it finds is scored later like any posting. A site that fails never stops the night.
   */
  private async mcpStep(l: Live): Promise<void> {
    this.step(l, "mcp", "running");
    try {
      const view = await this.mcp.run("night");
      this.save(l, { mcp: view.sites });
      const tried = view.sites.filter((s) => s.status === "done" || s.status === "failed");
      const note = scoutLine(view.sites);
      if (tried.length === 0) this.step(l, "mcp", "skipped", note);
      else if (tried.every((s) => s.status === "failed")) this.step(l, "mcp", "failed", note);
      else this.step(l, "mcp", "done", note);
    } catch (e) {
      // Another search holds the sites (the button), or something broke: the night goes on.
      this.step(l, "mcp", "skipped", reason(e));
    }
  }

  /** Choose and read the candidates. Null when nothing is to be scored: the steps say why. */
  private async pickStep(l: Live): Promise<{ runs: GolemRuns; rows: Pick[]; profile: Profile; version: number } | null> {
    const db = this.d.db;
    this.step(l, "pick", "running");
    const row = db.query("SELECT profile, confirmed_at AS confirmedAt, profile_version AS version, night_budget AS budget FROM people WHERE id = ?").get(PERSON) as { profile: string; confirmedAt: string | null; version: number; budget: number };
    const skip = (why: string): null => {
      this.step(l, "pick", "skipped", `scoring skipped: ${why}`);
      this.step(l, "scout", "skipped", `scoring skipped: ${why}`);
      return null;
    };
    if (!row.confirmedAt) return skip("there is no confirmed profile yet, and nothing is scored without one");
    const budget = Math.min(Math.max(row.budget ?? DEFAULT_BUDGET, 0), MAX_BUDGET);
    if (budget === 0) return skip("the night's budget is 0");
    let runs: GolemRuns;
    try {
      runs = await this.d.hub.get();
    } catch (e) {
      return skip(`golem is not reachable (${reason(e)})`);
    }
    const rows = candidates(db, { scope: personScope(db), limit: budget });
    if (rows.length === 0) {
      this.step(l, "pick", "done", "nothing new to score");
      this.step(l, "scout", "skipped", "nothing to score");
      return null;
    }
    const http = memo(this.d.http);
    const texts = await Promise.all(rows.map((r) => postingText(db, http, r)));
    rows.forEach((r, i) => (r.text = texts[i] ?? ""));
    this.save(l, { picked: rows.length });
    this.step(l, "pick", "done", `${rows.length} picked of at most ${budget}, ${texts.filter(Boolean).length} with their text`);
    const profile = readProfile(json<unknown>(row.profile, {}), false) ?? readProfile({}, false)!;
    return { runs, rows, profile, version: row.version };
  }

  /** After scoring: offices of a few companies, a few addresses looked up, every posting placed. It never fails the night: a problem is a line in the note. */
  private async placesStep(l: Live): Promise<void> {
    this.step(l, "places", "running");
    try {
      const res = await placesStep({ db: this.d.db, hub: this.d.hub, geocoder: activeGeocoder(this.d.db, this.d.geocoder), now: this.d.now, ...(this.d.placesCaps ? { caps: this.d.placesCaps } : {}) });
      this.step(l, "places", res.status, res.note, res.offices);
    } catch (e) {
      this.step(l, "places", "skipped", `places not done: ${reason(e)}`);
    }
  }

  private async scoutStep(l: Live, p: { runs: GolemRuns; rows: Pick[]; profile: Profile; version: number }): Promise<void> {
    const db = this.d.db;
    this.step(l, "scout", "running");
    const sent = new Map(p.rows.map((r) => [String(r.id), r]));
    let id: string;
    try {
      id = await p.runs.start(
        "nightly_scout",
        { profile: profilePayload(p.profile), postings: p.rows.map((r) => ({ id: String(r.id), title: r.title, company: r.company, place: r.place, text: r.text })), top: TOP },
        { user: personUser(PERSON) },
      );
    } catch (e) {
      this.step(l, "scout", "failed", `golem did not start the run: ${reason(e)}`);
      return;
    }
    db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'nightly_scout', ?, 'submitted', ?)").run(id, PERSON, this.d.now().toISOString());
    db.query("UPDATE nights SET run = ? WHERE id = ?").run(id, l.night.id);
    const fail = (raw: string) => {
      const why = scoutReason(raw);
      finishRun(db, id, "failed", why, null, this.d.now());
      this.step(l, "scout", "failed", why);
    };
    try {
      let end: { state: string; error: string | null } | null = null;
      for await (const ev of p.runs.events(id)) {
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
      const named = (Array.isArray(out?.top) ? (out.top as unknown[]) : []).map((t) => Number(t)).filter((n, i, all) => ids.has(n) && all.indexOf(n) === i);
      const top = (named.length ? named : [...saved].sort((a, b) => b.score.score - a.score.score).map((s) => s.posting)).slice(0, TOP);
      const brief = typeof out?.brief === "string" ? out.brief.trim().slice(0, MAX_BRIEF) : "";
      finishRun(db, id, "completed", null, { scores: saved.length }, this.d.now());
      this.save(l, { scored: saved.length, top, brief, headline: brief ? cleanHeadline(out?.headline) : "" });
      const unscored = p.rows.length - saved.length;
      this.step(l, "scout", "done", `${saved.length} of ${p.rows.length} scored${brief ? ", brief written" : ", golem wrote no brief"}${unscored > 0 ? `, ${unscoredLine(unscored)}` : ""}`, undefined, unscored);
    } catch (e) {
      fail(reason(e));
    }
  }
}
