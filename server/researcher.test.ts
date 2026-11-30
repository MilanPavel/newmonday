/* eslint-disable @typescript-eslint/no-explicit-any -- golem's answers are scripted objects */
import { describe, expect, test } from "bun:test";
import { openDb } from "./db.ts";
import type { GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { correctRefusedRuns, golemRefused, mcpView, recordRun, searchesMade, searchesToday, emptyRun, MCP_SITES } from "./mcp.ts";
import { NightShift } from "./night.ts";
import { officesLine } from "./notes.ts";
import { dueCompanies, findOffices, listOffices, officesState, requestOffices } from "./offices.ts";
import { placesStep } from "./placesStep.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import { OFF } from "./geocode.ts";
import { noteResearcher, REFUSED_WORDS, researcherRefusal, researcherState } from "./researcher.ts";
import { McpScout } from "./scout.ts";

/** Local time, so the tests mean the same in every time zone. */
const NOW = new Date(2026, 11, 10, 12);
const PROFILE = { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] };

/** A GolemRuns for `mcp_scout` and `find_offices`: each run ends at once with what the test scripted. Never a model, never a site. */
class Fake implements GolemRuns {
  started: { id: string; name: WorkflowName; input: any }[] = [];
  /** By site id: what `mcp_scout` answers for it (`searches_made` of its feed is the interesting part). */
  sites = new Map<string, any>();
  /** The state a failed `mcp_scout` run ends in, by site. */
  failed = new Map<string, string>();
  hang = new Set<string>();
  /** What `find_offices` answers, by company; a company that is not here has none. */
  offices = new Map<string, any>();
  officesFailed: string | null = null;
  chat(): AsyncIterable<string> {
    throw new Error("no chat");
  }
  async start(name: WorkflowName, input: Record<string, unknown>) {
    const id = `run_${this.started.length + 1}`;
    this.started.push({ id, name, input });
    return id;
  }
  private run(id: string) {
    return this.started.find((s) => s.id === id)!;
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output(id: string) {
    const r = this.run(id);
    if (r.name === "find_offices") return this.offices.get(r.input.company) ?? { offices: [], note: "", researcher: "ok" };
    return this.sites.get(r.input.sites[0]) ?? { postings: [], found: {}, errors: [] };
  }
  async *events(id: string): AsyncGenerator<RunEvent> {
    const r = this.run(id);
    const site = r.name === "mcp_scout" ? (r.input.sites[0] as string) : "";
    if (this.hang.has(site)) await new Promise(() => undefined);
    const error = r.name === "find_offices" ? this.officesFailed : (this.failed.get(site) ?? null);
    yield error ? { kind: "state", state: "failed", error } : { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}

const hubOf = (runs: GolemRuns): GolemHub => ({ get: async () => runs });

function setup(o: { searches?: number } = {}) {
  const db = openDb(":memory:");
  ensurePerson(db);
  saveProfile(db, { home: "Prague, Czechia", profile: PROFILE, ...(o.searches === undefined ? {} : { mcpSearches: o.searches }) }, NOW);
  const runs = new Fake();
  const clock = { t: NOW };
  const now = () => new Date(clock.t);
  const scout = new McpScout(db, hubOf(runs), now, 50);
  return { db, runs, clock, now, scout };
}

const SJ = "mcp:startupjobs";
const HP = "mcp:hitprace";
const answer = (site: string, made: number | null, errors: string[] = []) => ({ postings: [], found: { [site]: 0 }, errors, ...(made === null ? {} : { searches_made: { [site]: made } }) });
const used = (db: ReturnType<typeof setup>["db"], site: string, now: Date) => searchesToday(db, site, now);

describe("the cap counts only searches that reached a site", () => {
  test("calls golem refused or did not have count zero, so the owner can try again", async () => {
    const { db, runs, scout, now } = setup();
    runs.sites.set("startupjobs", answer(SJ, 0, ["sj search 1: unknown tool 'mcp__startupjobs__search_offers'", "sj search 2: unknown tool 'mcp__startupjobs__search_offers'"]));
    runs.sites.set("hitprace", answer(HP, 0, ["hp search 1: mcp__hitprace__search_jobs is denied by config"]));
    const first = await scout.run("manual");
    expect(first.sites.slice(0, 2).map((s) => [s.status, s.searches])).toEqual([["failed", 0], ["failed", 0]]);
    expect(used(db, "startupjobs", now())).toBe(0);
    expect(used(db, "hitprace", now())).toBe(0);
    // Not capped: a second search goes to golem again.
    const second = await scout.run("manual");
    expect(second.sites.every((s) => !s.capped)).toBe(true);
    expect(runs.started.filter((s) => s.name === "mcp_scout")).toHaveLength(4);
    expect(mcpView(db, now()).sites.slice(0, 2).map((s) => [s.searchedToday, s.remainingToday, s.lastStatus])).toEqual([[0, 6, "failed"], [0, 6, "failed"]]);
    expect(mcpView(db, now()).sites[0]!.lastReason).toContain("unknown tool");
  });

  test("a site that answered with an error, or timed out, did get the call and counts", async () => {
    const { db, runs, scout, now } = setup();
    runs.sites.set("startupjobs", answer(SJ, 2, ["sj search 1: search_offers: 503 service unavailable", "sj search 2: search_offers: 503 service unavailable"]));
    runs.hang.add("hitprace");
    const view = await scout.run("manual");
    expect(view.sites.slice(0, 2).map((s) => [s.status, s.searches])).toEqual([["failed", 2], ["failed", 2]]);
    expect(view.sites[1]!.reason).toContain("did not answer within");
    expect(used(db, "startupjobs", now())).toBe(2);
    expect(used(db, "hitprace", now())).toBe(2);
  });

  test("the server counts what the workflow says was made, never more than asked", async () => {
    const { db, runs, scout, now } = setup();
    runs.sites.set("startupjobs", answer(SJ, 1, ["sj search 2: unknown tool 'x'"]));
    runs.sites.set("hitprace", answer(HP, 99));
    await scout.run("manual");
    expect(used(db, "startupjobs", now())).toBe(1);
    expect(used(db, "hitprace", now())).toBe(2);
    expect(searchesMade({ searches_made: { a: 3 } }, "a", 2)).toBe(2);
    expect(searchesMade({ searches_made: { a: -1 } }, "a", 2)).toBe(2);
    expect(searchesMade({ searches_made: { a: 1.5 } }, "a", 2)).toBe(2);
    expect(searchesMade(null, "a", 2)).toBe(2);
  });

  test("an output without the field (an older workflow) counts the asked searches", async () => {
    const { db, runs, scout, now } = setup();
    runs.sites.set("startupjobs", answer(SJ, null));
    await scout.run("manual");
    expect(used(db, "startupjobs", now())).toBe(2);
  });

  test("a run that failed on golem's refusal counts zero; a run that failed otherwise counts what was asked", async () => {
    const { db, runs, scout, now } = setup();
    runs.failed.set("startupjobs", "unknown tool 'mcp__startupjobs__search_offers'; the tools are web_search");
    runs.failed.set("hitprace", "the model did not answer");
    await scout.run("manual");
    expect(used(db, "startupjobs", now())).toBe(0);
    expect(used(db, "hitprace", now())).toBe(2);
  });

  test("a run golem did not start counts zero", async () => {
    const { db, scout, now } = setup();
    const broken = new McpScout(db, { get: async () => ({ ...new Fake(), start: async () => Promise.reject(new Error("the daemon said no")) }) as unknown as GolemRuns }, now);
    const view = await broken.run("manual");
    expect(view.sites.slice(0, 2).map((s) => [s.status, s.searches])).toEqual([["failed", 0], ["failed", 0]]);
    expect(used(db, "startupjobs", now())).toBe(0);
    void scout;
  });

  test("the cap message tells how to go on only when the limit can be raised", async () => {
    for (const [cap, raise] of [[6, false], [3, true]] as const) {
      const { runs, scout } = setup({ searches: cap });
      runs.sites.set("startupjobs", answer(SJ, cap));
      runs.sites.set("hitprace", answer(HP, cap));
      await scout.run("manual"); // asks for 2
      await scout.run("manual");
      await scout.run("manual");
      const view = await scout.run("manual");
      const text = view.sites[0]!.reason;
      expect(text).toContain("it starts again tomorrow");
      expect(text.includes("raise today's limit in Profile → Night shift")).toBe(raise);
    }
  });

  test("golemRefused knows golem's words and not a site's", () => {
    for (const t of ["unknown tool 'x'", "mcp__a__b is denied by config", "mcp__a__b needs the user's approval (default)", "mcp__a__b was not approved: you said no", "a helper cannot ask for approval: this call needs it"]) expect(golemRefused(t), t).toBe(true);
    for (const t of ["search_offers: 503 service unavailable", "Hitprace.cz did not answer within 1 seconds", "golem gave no reason"]) expect(golemRefused(t), t).toBe(false);
  });
});

describe("today's wrongly counted runs are corrected when the app starts", () => {
  const row = (db: ReturnType<typeof setup>["db"], site: string, at: Date, status: string, searches: number, reason: string) => {
    const r = { ...emptyRun(MCP_SITES.find((s) => s.id === site)!, status as any, reason), searches };
    recordRun(db, { site, trigger: "night", at, end: at, run: r });
  };

  test("a failed run whose reason is an unknown tool, a denial or no start counts zero; nothing else changes", () => {
    const { db, now } = setup();
    const yesterday = new Date(+NOW - 86_400_000);
    row(db, "startupjobs", NOW, "failed", 2, "unknown tool 'mcp__startupjobs__search_offers'");
    row(db, "startupjobs", NOW, "failed", 4, "mcp__startupjobs__search_offers is denied by config");
    row(db, "hitprace", NOW, "failed", 2, "golem did not start the run: unknown tool 'x'");
    row(db, "hitprace", NOW, "failed", 2, "Hitprace.cz did not answer within 180 seconds");
    row(db, "hitprace", NOW, "done", 2, "");
    row(db, "startupjobs", yesterday, "failed", 3, "unknown tool 'y'");
    expect(used(db, "startupjobs", now())).toBe(6);
    expect(correctRefusedRuns(db, now())).toBe(3);
    expect(used(db, "startupjobs", now())).toBe(0);
    expect(used(db, "hitprace", now())).toBe(4);
    expect(used(db, "startupjobs", yesterday)).toBe(3);
    expect(correctRefusedRuns(db, now())).toBe(0);
  });

  test("the night shift does it at its start", () => {
    const { db, now } = setup();
    row(db, "startupjobs", NOW, "failed", 2, "unknown tool 'mcp__startupjobs__search_offers'");
    const shift = new NightShift({ db, hub: hubOf(new Fake()), http: undefined, now, batchRunning: () => false, timer: { set: () => 0, clear: () => undefined } });
    shift.start();
    shift.stop();
    expect(used(db, "startupjobs", now())).toBe(0);
  });
});

describe("offices when golem's researcher may not use the web", () => {
  const follow = (db: ReturnType<typeof setup>["db"], ...names: string[]) => names.forEach((n, i) => db.query("INSERT INTO companies (name, feed, slug) VALUES (?, 'greenhouse', ?)").run(n, `c${i}`));
  const REFUSED = { offices: [], note: "golem's researcher may not use the web", researcher: "refused" };
  const ACME = { offices: [{ label: "Prague", address: "Example Street 12", city: "Prague", country: "Czechia", source_url: "" }, { label: "Brno", address: "Sample Road 3", city: "Brno", country: "Czechia", source_url: "" }], note: "", researcher: "ok" };

  test("a refused read records nothing for the company, so it is read once the web is allowed", async () => {
    const { db, runs, now } = setup();
    follow(db, "Acme");
    runs.offices.set("Acme", REFUSED);
    const res = await findOffices(db, runs, "Acme", now);
    expect(res).toEqual({ company: "Acme", offices: 0, error: null, refused: true });
    expect(officesState(db, "Acme")).toBeNull();
    expect(listOffices(db)).toEqual([]);
    expect(dueCompanies(db, now(), 5)).toEqual(["Acme"]);
    expect(researcherState(db)).toBe("refused");
    expect(db.query("SELECT status FROM runs WHERE kind = 'find_offices'").get()).toEqual({ status: "completed" });
    // The web is allowed: the same company is read and the state is "ok".
    runs.offices.set("Acme", ACME);
    expect((await findOffices(db, runs, "Acme", now)).offices).toBe(2);
    expect(researcherState(db)).toBe("ok");
  });

  test("a run that failed with golem's own words (no tools used) is a refusal too, not a failed read", async () => {
    const { db, runs, now } = setup();
    follow(db, "Acme");
    runs.officesFailed = "agent researcher stopped (calls): stopped at 12 calls, no tools used";
    const res = await findOffices(db, runs, "Acme", now);
    expect(res.refused).toBe(true);
    expect(officesState(db, "Acme")).toBeNull();
    expect(researcherState(db)).toBe("refused");
    // Another failure is still a failed read, tried again in a week.
    runs.officesFailed = "the model did not answer";
    const other = await findOffices(db, runs, "Acme", now);
    expect(other).toMatchObject({ error: "the model did not answer" });
    expect(other.refused).toBeUndefined();
    expect(officesState(db, "Acme")?.error).toBe("the model did not answer");
  });

  test("the places step stops after the first refusal, is skipped with the plain reason, and still places what it can", async () => {
    const { db, runs, now } = setup();
    follow(db, "Acme", "Birch", "Cedar");
    // The person asked for these, so the night reads them (a followed company alone is not read any more).
    for (const c of ["Acme", "Birch", "Cedar"]) requestOffices(db, c, now());
    for (const c of ["Acme", "Birch", "Cedar"]) runs.offices.set(c, REFUSED);
    const res = await placesStep({ db, hub: hubOf(runs), geocoder: OFF, now });
    expect(runs.started.filter((s) => s.name === "find_offices")).toHaveLength(1);
    expect(res.status).toBe("skipped");
    expect(res.note.startsWith(`offices not read: ${REFUSED_WORDS} (golem/README.md);`)).toBe(true);
    expect(res.offices).toEqual({ found: 0, read: 0, refused: true, failed: "" });
    expect(dueCompanies(db, now(), 5).sort()).toEqual(["Acme", "Birch", "Cedar"]);
  });

  test("a night that read offices says how many; a refused or failed one says why", async () => {
    expect(officesLine({ found: 2, read: 1, refused: false, failed: "" })).toBe("2 offices found");
    expect(officesLine({ found: 1, read: 1, refused: false, failed: "" })).toBe("1 office found");
    expect(officesLine({ found: 0, read: 0, refused: true, failed: "" })).toBe("offices not read: the researcher may not use the web");
    expect(officesLine({ found: 0, read: 0, refused: false, failed: "golem did not answer within 240 seconds" })).toBe("offices not read: no answer in time");
    expect(officesLine({ found: 0, read: 2, refused: false, failed: "" })).toBe("");
    expect(officesLine(undefined)).toBe("");

    for (const [script, line, status] of [
      [ACME, "2 offices found", "done"],
      [REFUSED, "offices not read: the researcher may not use the web", "skipped"],
    ] as const) {
      const { db, runs, now } = setup();
      follow(db, "Acme");
      requestOffices(db, "Acme", now());
      runs.offices.set("Acme", script);
      const shift = new NightShift({ db, hub: hubOf(runs), http: { getJson: async () => ({ notModified: true }) }, now, batchRunning: () => false, adapters: [], timer: { set: () => 0, clear: () => undefined } });
      await shift.runNow();
      await shift.idle();
      const n = shift.current()!;
      expect(n.officesLine).toBe(line);
      expect(n.steps.find((s) => s.key === "places")!.status).toBe(status);
      expect(shift.recent(1)[0]!.officesLine).toBe(line);
    }
  });
});

describe("what the pages read", () => {
  test("the state is kept in meta, unknown before a run, and the golem object and the job sites carry it", async () => {
    const { db } = setup();
    expect(researcherState(db)).toBe("unknown");
    expect(mcpView(db, NOW).researcher).toBe("unknown");
    noteResearcher(db, "refused");
    expect(mcpView(db, NOW).researcher).toBe("refused");
    expect(db.query("SELECT value FROM meta WHERE key = 'researcher'").get()).toEqual({ value: "refused" });
    expect(researcherRefusal("a helper cannot ask for approval: this call needs it")).toBe(true);
    expect(researcherRefusal("agent researcher stopped (calls): stopped at 12 calls, no tools used")).toBe(true);
    expect(researcherRefusal("agent researcher stopped (calls): stopped at 12 calls, read 5 pages")).toBe(false);
  });
});
