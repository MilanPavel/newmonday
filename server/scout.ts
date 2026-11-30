import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { resolveHome, SCOPE_CLASSES } from "./feeds/home.ts";
import type { GolemHub } from "./golem/hub.ts";
import { personUser } from "./golem/select.ts";
import { ENDED, type GolemRuns } from "./golem/types.ts";
import { capOf, emptyRun, golemRefused, MAX_SEARCHES, MCP_SITES, minutesToWait, pauseReason, READS, searchesMade, readFinds, recordRun, searchesToday, siteEnabled, storeFinds, purgeFinds, absorbFinds, type McpSite, type SiteRun } from "./mcp.ts";
import { PERSON, readProfile } from "./profile.ts";
import { finishRun, profilePayload } from "./scoring.ts";

/** A site that has not answered after this long is given up on; the others go on. */
export const SITE_TIMEOUT_MS = 180_000;

/** One search call of a site: its words, place, the hits it gave and how many of them no earlier search of the run had. */
export type SearchRow = { query: string; place: string; remote: boolean; found: number; fresh: number };

/** The searches `mcp_scout` lists for a site (an older workflow lists none). */
export function readSearches(out: unknown, feed: string): SearchRow[] {
  const list = typeof out === "object" && out !== null ? (out as { searches?: unknown }).searches : undefined;
  const rows: SearchRow[] = [];
  for (const item of Array.isArray(list) ? (list as unknown[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    if (o["site"] !== feed || typeof o["query"] !== "string") continue;
    const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    rows.push({ query: o["query"].slice(0, 120), place: typeof o["place"] === "string" ? o["place"].slice(0, 80) : "", remote: o["remote"] === true, found: n(o["found"]), fresh: n(o["fresh"]) });
  }
  return rows;
}

export type ScoutTrigger = "night" | "manual";
export type ScoutView = { state: "running" | "done"; trigger: ScoutTrigger; startedAt: string; finishedAt: string | null; sites: SiteRun[] };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Searches `plan` in `mcp_scout`: a place search for each role, then, with remote, a remote search for it. A remote-only board gets one search a role (`plan_remote`). */
export const plannedSearches = (roles: number, remote: boolean, remoteOnly = false): number => roles * (remote && !remoteOnly ? 2 : 1);

type Live = { view: ScoutView; rev: number; waiters: Set<() => void> };

/**
 * Searches the job sites over MCP for the person, through golem's `mcp_scout` (no model). One run per site, so a
 * site that fails or is slow costs the others nothing, and a site that is switched off is never called. A night and the
 * "Search more sources" button both come here and share the day's cap of searches per site. One search at a time.
 */
export class McpScout {
  private live: Live | null = null;

  constructor(
    private readonly db: Database,
    private readonly hub: GolemHub,
    private readonly now: () => Date,
    private readonly timeoutMs: number = SITE_TIMEOUT_MS,
  ) {}

  running(): boolean {
    return this.live?.view.state === "running";
  }

  /** golem's run ids of the search under way or the last one, one for each site that was started. */
  readonly runIds: string[] = [];
  /** The searches each site made in the search under way or the last one, by site id. */
  readonly searchRows: Record<string, SearchRow[]> = {};
  private halted = false;
  private current: { runs: GolemRuns; id: string } | null = null;

  /** Stop now: the run in hand is canceled at golem and the sites not yet tried are left. What was stored stays. */
  stop(): void {
    this.halted = true;
    const c = this.current;
    if (c) void c.runs.cancel(c.id).catch(() => false);
  }

  /** The search under way, else the last one this process made; null before the first. */
  view(): ScoutView | null {
    return this.live ? { ...this.live.view, sites: this.live.view.sites.map((s) => ({ ...s })) } : null;
  }

  /** The search as it changes: a snapshot now, one after each change, ending with the search. Nothing when there was none. */
  async *watch(): AsyncGenerator<ScoutView> {
    const l = this.live;
    if (!l) return;
    for (;;) {
      const rev = l.rev;
      const snapshot = this.view() as ScoutView;
      yield snapshot;
      if (snapshot.state !== "running") return;
      if (l.rev === rev) await new Promise<void>((resolve) => l.waiters.add(resolve));
    }
  }

  private change(l: Live, site: McpSite, patch: Partial<SiteRun>): void {
    l.view.sites = l.view.sites.map((s) => (s.site === site.id ? { ...s, ...patch } : s));
    this.bump(l);
  }

  private bump(l: Live): void {
    l.rev++;
    const waiting = [...l.waiters];
    l.waiters.clear();
    for (const w of waiting) w();
  }

  /**
   * Start a search in the background. Throws `Refused` (409) only when one is already running; every other reason it
   * cannot search a site is in that site's row of the view ("inform, never refuse").
   */
  start(trigger: ScoutTrigger): ScoutView {
    if (this.running()) throw new Refused("a search of the job sites is already running", 409);
    const l: Live = { view: { state: "running", trigger, startedAt: this.now().toISOString(), finishedAt: null, sites: MCP_SITES.map((s) => emptyRun(s)) }, rev: 0, waiters: new Set() };
    this.live = l;
    this.runIds.length = 0;
    for (const k of Object.keys(this.searchRows)) delete this.searchRows[k];
    this.halted = false;
    void this.drive(l).catch(() => undefined);
    return this.view() as ScoutView;
  }

  /** `start`, and wait for the end: what a night does. */
  async run(trigger: ScoutTrigger): Promise<ScoutView> {
    this.start(trigger);
    return this.done();
  }

  private job: Promise<void> = Promise.resolve();

  async done(): Promise<ScoutView> {
    await this.job;
    return this.view() as ScoutView;
  }

  private drive(l: Live): Promise<void> {
    this.job = (async () => {
      try {
        await this.sites(l);
      } catch (e) {
        // Never thrown on purpose; whatever was not reached says so.
        for (const s of l.view.sites) if (s.status === "waiting" || s.status === "running") this.change(l, MCP_SITES.find((x) => x.id === s.site)!, { status: "failed", reason: reason(e) });
      } finally {
        l.view.state = "done";
        l.view.finishedAt = this.now().toISOString();
        this.bump(l);
      }
    })();
    return this.job;
  }

  private async sites(l: Live): Promise<void> {
    const db = this.db;
    purgeFinds(db, this.now());
    absorbFinds(db, this.now(), resolveHome(db));
    const row = db.query("SELECT profile, confirmed_at AS confirmedAt FROM people WHERE id = ?").get(PERSON) as { profile: string; confirmedAt: string | null } | null;
    const skipAll = (why: string): void => {
      for (const s of MCP_SITES) this.change(l, s, { status: "skipped", reason: why });
    };
    if (!row?.confirmedAt) return skipAll("there is no confirmed profile yet: the search needs the roles you want");
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(row.profile);
    } catch {
      // an unreadable profile has no roles
    }
    const profile = readProfile(parsed, false) ?? readProfile({}, false)!;
    const avoid = profile.avoid;
    const roles = (profilePayload(profile)["roles"] as string[]).filter((r) => r.trim() !== "").slice(0, 5);
    if (!roles.length) return skipAll("the profile names no role to search for");
    const live = MCP_SITES.filter((s) => siteEnabled(db, s.id));
    for (const s of MCP_SITES) if (!live.includes(s)) this.change(l, s, { status: "skipped", reason: "switched off on Sources" });
    if (!live.length) return;
    let runs: GolemRuns;
    try {
      runs = await this.hub.get();
    } catch (e) {
      for (const s of live) this.change(l, s, { status: "skipped", reason: `golem is not reachable (${reason(e)})` });
      return;
    }
    const person = resolveHome(db);
    const place = person.isDefault ? "" : (person.place.split(",")[0] ?? "").trim();
    // Remote ads are searched when the person's scope lets remote work through (every scope has the "rok" class) and
    // the profile does not list remote work under what to avoid. Without it each role gets the place search only.
    const remote = SCOPE_CLASSES[person.scope].includes("rok") && !avoid.some((a) => /remote/i.test(a));
    const cap = capOf(db);
    for (const site of live) {
      if (this.halted) {
        this.change(l, site, { status: "skipped", reason: "stopped" });
        continue;
      }
      const left = cap - searchesToday(db, site.id, this.now());
      if (left <= 0) {
        this.change(l, site, { status: "skipped", capped: true, reason: `today's cap of ${cap} searches on this site is reached; nights and "Search more sources" share it, and it starts again tomorrow${cap < MAX_SEARCHES ? "; you can raise today's limit in Profile → Night shift" : ""}` });
        continue;
      }
      const wait = minutesToWait(db, site, this.now());
      if (wait > 0) {
        this.change(l, site, { status: "skipped", paused: true, reason: pauseReason(wait) });
        continue;
      }
      this.change(l, site, { status: "running" });
      const searches = Math.min(left, plannedSearches(roles.length, remote, site.remote));
      await this.one(l, runs, site, { roles, place, remote, searches, country: person.isDefault ? "" : person.cc }, person);
    }
  }

  private async one(l: Live, runs: GolemRuns, site: McpSite, ask: { roles: string[]; place: string; remote: boolean; searches: number; country: string }, person: ReturnType<typeof resolveHome>): Promise<void> {
    const db = this.db;
    const at = this.now();
    const result = emptyRun(site, "failed");
    let id: string;
    try {
      id = await runs.start("mcp_scout", { ...ask, reads: READS, sites: [site.id] }, { user: personUser(PERSON) });
    } catch (e) {
      result.reason = `golem did not start the run: ${reason(e)}`;
      this.change(l, site, result);
      return recordRun(db, { site: site.id, trigger: l.view.trigger, at, end: this.now(), run: result });
    }
    this.runIds.push(id);
    this.current = { runs, id };
    // Until the run says how many calls reached the site, the asked ones count (a site that never answers was still asked).
    result.searches = ask.searches;
    db.query("INSERT OR REPLACE INTO runs (golem_run_id, kind, person, status, started_at) VALUES (?, 'mcp_scout', ?, 'submitted', ?)").run(id, PERSON, at.toISOString());
    const fail = (why: string): void => {
      result.status = "failed";
      result.reason = why;
      finishRun(db, id, "failed", why, null, this.now());
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const wait = async (): Promise<{ state: string; error: string | null } | null> => {
        for await (const ev of runs.events(id)) if (ev.kind === "state" && ENDED.includes(ev.state)) return ev;
        return null;
      };
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), this.timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      });
      const end = await Promise.race([wait(), late]);
      if (end === "late") {
        await runs.cancel(id).catch(() => false);
        fail(`${site.name} did not answer within ${Math.max(1, Math.round(this.timeoutMs / 1000))} seconds`);
      } else if (!end) fail("golem stopped sending events before the run ended");
      else if (end.state === "canceled") fail("the run was canceled");
      else if (end.state === "failed") {
        fail(end.error ?? "golem gave no reason");
        // A refusal by golem (unknown tool, denied) never reached the site: it counts nothing.
        if (golemRefused(result.reason)) result.searches = 0;
      }
      else {
        const out = (await runs.output(id)) as { postings?: unknown; found?: unknown; errors?: unknown } | null;
        const finds = readFinds(out, site.feed);
        this.searchRows[site.id] = readSearches(out, site.feed);
        const kept = storeFinds(db, PERSON, person, finds, this.now());
        const errors = (Array.isArray(out?.errors) ? (out.errors as unknown[]) : []).filter((e): e is string => typeof e === "string");
        const listed = out && typeof out.found === "object" && out.found !== null ? Number((out.found as Record<string, unknown>)[site.feed]) : 0;
        result.searches = searchesMade(out, site.feed, ask.searches);
        Object.assign(result, { status: "done", found: Number.isFinite(listed) ? listed : 0, read: finds.length, added: kept.added, duplicates: kept.duplicates, dropped: kept.dropped + (Array.isArray(out?.postings) ? (out.postings as unknown[]).length - finds.length : 0) });
        // Nothing listed and nothing read, with calls that failed: the site did not answer.
        if (errors.length) {
          result.reason = errors[0]!.slice(0, 300);
          if (result.found === 0 && finds.length === 0) result.status = "failed";
        }
        finishRun(db, id, "completed", null, { stored: kept.added }, this.now());
      }
    } catch (e) {
      fail(reason(e));
    } finally {
      clearTimeout(timer);
      this.current = null;
    }
    this.change(l, site, result);
    recordRun(db, { site: site.id, trigger: l.view.trigger, at, end: this.now(), run: result });
  }
}

/** One line for the brief and the step's note: what each site did, in words. */
export function scoutLine(sites: SiteRun[]): string {
  return sites
    .map((s) => {
      if (s.status === "done") return `${s.name}: ${s.searches} ${s.searches === 1 ? "search" : "searches"}, ${s.added} new ${s.added === 1 ? "find" : "finds"}${s.duplicates ? `, ${s.duplicates} already known` : ""}${s.reason ? ` (${s.reason})` : ""}`;
      return `${s.name}: ${s.status === "failed" ? "failed" : "skipped"}, ${s.reason || "not reached"}`;
    })
    .join("; ");
}
