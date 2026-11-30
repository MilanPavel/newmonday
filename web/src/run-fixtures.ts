/* Invented runs for the Run tab's tests and screenshots: the six stages in each state the page shows. No real company, feed or person. */
import type { JobView, LogLine, Now, RunInfo, RunProblem, RunSettings, RunStage, RunState, StageKey } from "./run-api.ts";

export const SETTINGS: RunSettings = { hour: 2, budget: 20, maxBudget: 60, searches: 2, maxSearches: 6, offices: 5, maxOffices: 10, places: 40, maxPlaces: 200, shares: { home: 50, remote: 25, elsewhere: 25 } };

const TITLES: Record<StageKey, string> = {
  feeds: "Read the job feeds",
  sites: "Search the job sites",
  pick: "Pick what is worth scoring",
  score: "golem scores the postings",
  places: "Place the jobs",
  brief: "Write the brief, refresh prep packs",
};
export const KEYS = Object.keys(TITLES) as StageKey[];

export const stage = (key: StageKey, o: Partial<RunStage> = {}): RunStage => ({
  key,
  title: TITLES[key],
  status: "idle",
  startedAt: null,
  finishedAt: null,
  counts: {},
  detail: {},
  note: "",
  problems: [],
  golemRuns: [],
  calls: null,
  cost: null,
  model: null,
  run: null,
  ...o,
});

const BASE = Math.floor((Date.now() - 6 * 60_000) / 60_000) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();

const FEEDS = [
  { feed: "greenhouse", name: "Greenhouse boards of the larger Prague product companies", status: "read", tasks: 52, done: 52, postings: 9120, new: 61, closed: 12, reason: "", details: "" },
  { feed: "lever", name: "Lever", status: "failed", tasks: 31, done: 3, postings: 0, new: 0, closed: 0, reason: "it did not answer (timeout)", details: "Error: connect ETIMEDOUT 203.0.113.9:443\n    at TCPConnectWrap.afterConnect (node:net:1555:16)" },
  { feed: "ashby", name: "Ashby", status: "read", tasks: 12, done: 12, postings: 2410, new: 14, closed: 3, reason: "", details: "" },
  { feed: "remoteok", name: "Remote OK", status: "reading", tasks: 1, done: 0, postings: 0, new: 0, closed: 0, reason: "", details: "" },
  { feed: "personio", name: "Personio", status: "waiting", tasks: 8, done: 0, postings: 0, new: 0, closed: 0, reason: "", details: "" },
];
const SITES = [
  {
    site: "startupjobs", name: "StartupJobs.cz", status: "done", searches: 2, found: 21, read: 14, added: 7, duplicates: 3, dropped: 4, reason: "", capped: false,
    queries: [
      { query: "ai engineer", place: "Prague", remote: false, found: 12, fresh: 12 },
      { query: "python developer", place: "Prague", remote: false, found: 9, fresh: 4 },
    ],
  },
  {
    site: "hitprace", name: "Hitprace.cz", status: "done", searches: 2, found: 16, read: 10, added: 5, duplicates: 2, dropped: 1, reason: "", capped: false,
    queries: [
      { query: "typescript", place: "", remote: true, found: 10, fresh: 8 },
      { query: "engineering manager", place: "Prague", remote: false, found: 6, fresh: 2 },
    ],
  },
];
const COMPANIES = [
  { name: "Northwind Analytics and Logistics Holding", status: "read", offices: 2, reason: "", details: "" },
  { name: "Fjord Labs", status: "failed", offices: 0, reason: "it could not be read", details: "researcher: page returned 403 for https://fjord.example.test/careers" },
  { name: "Acme Robotics", status: "waiting", offices: 0, reason: "", details: "" },
];
export const REFUSED_TEXT = "golem's researcher may not use the web, so no offices were read.";
const NAMED = [
  { id: 1, title: "Senior AI Engineer", company: "Apify Example" },
  { id: 2, title: "(Sr.) AI Python Developer", company: "GoodData Example" },
  { id: 3, title: "Platform Engineer", company: "Keboola Example" },
  { id: 4, title: "Data Engineer", company: "Rohlik Example" },
];

const feedsDone = (o: Partial<RunStage> = {}) => stage("feeds", { status: "done", startedAt: at(1), finishedAt: at(1.8), counts: { feeds: 5, read: 4, failed: 1, seen: 21993, new: 133, closed: 41 }, detail: { feeds: FEEDS.map((f) => (f.status === "reading" || f.status === "waiting" ? { ...f, status: "read" } : f)) }, note: "4 of 5 feeds read", ...o });
const sitesDone = (o: Partial<RunStage> = {}) => stage("sites", { status: "done", startedAt: at(1.8), finishedAt: at(2.4), counts: { sites: 2, searches: 4, found: 37, read: 24, new: 12, searchesLeft: 4 }, detail: { sites: SITES }, note: "4 searches, 37 found, 12 new to you", ...o });
const pickDone = (o: Partial<RunStage> = {}) =>
  stage("pick", { status: "done", startedAt: at(2.4), finishedAt: at(2.5), counts: { new: 145, inScope: 61, yourKind: 34, picked: 20, waiting: 14, limit: 20, withText: 20, near: 4, country: 6, remote: 9, elsewhere: 15, pickedNear: 4, pickedCountry: 6, pickedRemote: 5, pickedElsewhere: 5 }, detail: { country: "Czechia", notPicked: [{ key: "scope", text: "outside your scope", count: 84 }, { key: "kind", text: "title is not one of your roles", count: 27 }, { key: "limit", text: "over the limit, they wait for another run", count: 14 }] }, ...o });
const scoreDone = (o: Partial<RunStage> = {}) => stage("score", { status: "done", startedAt: at(2.5), finishedAt: at(4), counts: { total: 20, scored: 19, strong: 3, maybe: 9, skip: 7, couldNot: 1 }, detail: { inWork: [], unscored: [NAMED[3]] }, golemRuns: ["run-7f3a91"], calls: 14, cost: 0.02, model: "example-model-1", problems: [{ text: "1 posting could not be scored.", action: "they are picked again in the next run", details: "" }], ...o });
const placesDone = (o: Partial<RunStage> = {}) => stage("places", { status: "done", startedAt: at(4), finishedAt: at(4.8), counts: { companies: 5, read: 2, offices: 3, looked: 3, waiting: 0, placed: 6 }, detail: { companies: COMPANIES.map((c) => (c.status === "waiting" ? { ...c, status: "read", offices: 1 } : c)) }, golemRuns: ["run-7f3a92"], calls: 3, cost: 0.01, model: "example-model-1", problems: [{ text: "The offices of Fjord Labs were not read: it could not be read.", action: "It is tried again next run; or run this step again", details: COMPANIES[1]!.details }], ...o });
const briefDone = (o: Partial<RunStage> = {}) => stage("brief", { status: "done", startedAt: at(4.8), finishedAt: at(5), counts: { brief: 1, packs: 2, packsReady: 2, top: 3 }, detail: { packs: [], day: null, headline: "Two roles stand out." }, ...o });

const run = (id: number, o: Partial<RunInfo> = {}): RunInfo => ({ id, status: "done", startedAt: at(1), finishedAt: at(5), startedBy: "person", only: null, stopped: false, stop: "", calls: 17, cost: 0.03, error: null, stages: [feedsDone(), sitesDone(), pickDone(), scoreDone(), placesDone(), briefDone()], ...o });

const NEXT = { at: new Date(Date.now() + 9.5 * 3_600_000).toISOString(), hour: 2 };
const OLD_REFUSED = run(8, {
  startedAt: at(-1500),
  finishedAt: at(-1497),
  startedBy: "night",
  calls: null,
  cost: null,
  stages: [feedsDone(), sitesDone(), pickDone(), scoreDone({ calls: null, cost: null, model: null }), stage("places", { status: "skipped", startedAt: at(4), finishedAt: at(4.1), problems: [{ text: REFUSED_TEXT, action: "allow web use for the researcher in golem, then run this step again", details: "golem refused: tool web_fetch is not allowed for agent researcher" }], note: "offices not read" }), briefDone()],
});
const OLD_FAILED = run(7, { startedAt: at(-90), finishedAt: at(-88), status: "failed", cost: null, calls: null, stages: [feedsDone(), sitesDone(), pickDone(), stage("score", { status: "failed", startedAt: at(2.5), finishedAt: at(2.6), problems: [{ text: "Scoring failed: golem did not answer.", action: "start golem, then run this step again", details: "ECONNREFUSED /tmp/golem-example.sock" }], note: "golem did not answer" }), stage("places", { status: "skipped" }), stage("brief", { status: "skipped" })] });
export const HISTORY = [OLD_FAILED, OLD_REFUSED];

const rows = (r: RunInfo): RunStage[] => r.stages.map((s) => ({ ...s, run: s.status === "idle" ? null : r.id }));

/** Nothing has ever run. */
export const NOTHING: RunState = { running: false, run: null, stages: KEYS.map((k) => stage(k)), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 4, history: [] };

/** A run at step 4: scoring, with postings in work, the feeds with one failed and one still reading. */
const live = run(9, {
  status: "running",
  finishedAt: null,
  calls: 14,
  cost: 0.02,
  stages: [
    feedsDone(),
    sitesDone(),
    pickDone(),
    stage("score", { status: "running", startedAt: at(2.5), counts: { total: 20, scored: 13, strong: 3, maybe: 6, skip: 4, couldNot: 1 }, detail: { inWork: NAMED, golemStep: "scoring" }, golemRuns: ["run-7f3a91"] }),
    stage("places", { status: "waiting" }),
    stage("brief", { status: "waiting" }),
  ],
});
export const RUNNING: RunState = { running: true, run: live, stages: rows(live), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 4, history: HISTORY };

/** The feeds step still reading, with the list under the row. */
const feeding = run(9, { status: "running", finishedAt: null, calls: null, cost: null, stages: [stage("feeds", { status: "running", startedAt: at(1), counts: { feeds: 5, read: 2, failed: 1, seen: 11530, new: 75, closed: 15 }, detail: { feeds: FEEDS } }), ...KEYS.slice(1).map((k) => stage(k, { status: "waiting" }))] });
export const FEEDING: RunState = { ...RUNNING, run: feeding, stages: rows(feeding) };

/** The last run failed at scoring; the offices of the run before were refused. */
const failed = OLD_FAILED;
export const FAILED: RunState = { running: false, run: failed, stages: KEYS.map((k) => ({ ...(rows(failed).find((s) => s.key === k) ?? stage(k)) })), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 4, history: [OLD_FAILED, OLD_REFUSED] };

/** A finished run; its places step was refused (the offices problem). */
const refused = run(10, { stages: [feedsDone(), sitesDone(), pickDone(), scoreDone(), stage("places", { status: "skipped", startedAt: at(4), finishedAt: at(4.1), problems: [{ text: REFUSED_TEXT, action: "allow web use for the researcher in golem, then run this step again", details: "golem refused: tool web_fetch is not allowed for agent researcher" }], note: "offices not read" }), briefDone()] });
export const REFUSED: RunState = { running: false, run: refused, stages: rows(refused), next: NEXT, missed: { at: at(-2000) }, settings: SETTINGS, searchesLeft: 4, history: [refused, ...HISTORY] };

/** A finished run with golem reporting nothing about calls, cost and model. */
const quiet = run(11, { calls: null, cost: null, stages: [feedsDone(), sitesDone(), pickDone(), scoreDone({ calls: null, cost: null, model: null, problems: [] }), placesDone({ calls: null, cost: null, model: null, problems: [] }), briefDone({ calls: null, cost: null })] });
export const FINISHED: RunState = { running: false, run: quiet, stages: rows(quiet), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 4, history: [quiet, ...HISTORY] };

/** A run a stop cut short: the scoring ended, the rest skipped. */
const stopped = run(12, { stopped: true, stages: [feedsDone(), sitesDone(), pickDone(), scoreDone({ status: "stopped", problems: [], note: "stopped by you" }), stage("places", { status: "skipped", note: "the run was stopped" }), stage("brief", { status: "skipped", note: "the run was stopped" })] });
export const STOPPED: RunState = { running: false, run: stopped, stages: rows(stopped), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 4, history: [stopped, ...HISTORY] };

export const problem = (o: Partial<RunProblem> = {}): RunProblem => ({ text: "x", action: "", details: "", ...o });
export { OLD_FAILED, OLD_REFUSED };

// ---- what is happening: the log, the "now" line and the smaller jobs (invented companies) ----------------------------------

const line = (id: number, min: number, stageKey: string, text: string, level: LogLine["level"] = ""): LogLine => ({ id, at: at(min), stage: stageKey, level, text });
export const LOG: LogLine[] = [
  line(1, 1, "feeds", "Read the job feeds: started"),
  line(2, 1.1, "feeds", "reading 5 feeds"),
  line(3, 1.3, "feeds", "Greenhouse boards: 9120 open, 61 new"),
  line(4, 1.5, "feeds", "Lever: it did not answer (timeout)", "bad"),
  line(5, 1.8, "feeds", "done: 4 of 5 feeds read", "good"),
  line(6, 2.5, "score", "sending 20 postings to golem"),
  line(7, 3, "score", "1 of 20 · Senior Data Engineer, Harbor Labs → 86 strong"),
  line(8, 3.1, "score", "2 of 20 · Platform Engineer, Quay Systems → 71 maybe"),
];
export const NOW_SCORING: Now = { kind: "run", id: 9, short: "scoring", step: 4, of: 6, title: "golem scores the postings", line: "2 of 20 · Platform Engineer, Quay Systems → 71 maybe", done: 2, total: 20 };
export const JOBS: JobView[] = [
  { id: 3, kind: "offices", title: "Offices of Fennel Foods", status: "done", startedAt: at(-20), finishedAt: at(-20), result: "asked; the next run reads them", line: "", done: null, total: null },
  { id: 2, kind: "search", title: "Search more sources", status: "done", startedAt: at(-40), finishedAt: at(-38), result: "27 found · 8 new", line: "", done: null, total: null },
  { id: 1, kind: "score", title: "Score the best 10", status: "failed", startedAt: at(-60), finishedAt: at(-58), result: "7 scored · 2 strong, 5 maybe · 3 could not be scored", line: "", done: 10, total: 10 },
];
/** A run at step 4 with its log, the now line and the jobs of the day. */
export const LIVE: RunState = { ...RUNNING, run: { ...live, log: LOG, now: NOW_SCORING }, now: NOW_SCORING, jobs: JOBS };
/** Idle: the last run's log stays; smaller jobs are listed. */
export const IDLE_WITH_JOBS: RunState = { ...FINISHED, run: { ...quiet, log: LOG }, now: null, jobs: JOBS };
/** Idle, and a smaller job runs (score N from Today). */
export const JOB_RUNNING_NOW: Now = { kind: "job", id: 4, short: "scoring", step: null, of: null, title: "Score the best 10", line: "4 of 10 · Data Engineer, Larch Works → 64 maybe", done: 4, total: 10 };
export const JOB_RUNNING: RunState = { ...IDLE_WITH_JOBS, now: JOB_RUNNING_NOW, jobs: [{ id: 4, kind: "score", title: "Score the best 10", status: "running", startedAt: at(5.5), finishedAt: null, result: "", line: JOB_RUNNING_NOW.line, done: 4, total: 10 }, ...JOBS] };

/** The job-site search with one site not connected in golem and one at its daily cap: a note and one problem, the step done. */
const NOT_CONNECTED_RAW = "sj search 1: unknown tool 'mcp__startupjobs__search_offers'; the tools are read_file, list_dir, glob, ... and 60 more";
const mixed = run(13, {
  stages: [
    feedsDone(),
    sitesDone({
      counts: { sites: 1, searches: 0, found: 0, read: 0, new: 0, searchesLeft: 0 },
      detail: {
        sites: [
          { site: "startupjobs", name: "StartupJobs.cz", status: "failed", searches: 0, found: 0, read: 0, added: 0, duplicates: 0, dropped: 0, reason: NOT_CONNECTED_RAW, capped: false, queries: [], used: 0, cap: 6, connection: "not connected", last: "failed", lastReason: "golem is not connected to this site's server" },
          { site: "hitprace", name: "Hitprace.cz", status: "skipped", searches: 0, found: 0, read: 0, added: 0, duplicates: 0, dropped: 0, reason: "today's cap of 6 searches on this site is reached", capped: true, queries: [], used: 6, cap: 6, connection: "connected", last: "done", lastReason: "" },
        ],
      },
      note: "0 searches, 0 found, 0 new to you",
      notes: ["Hitprace.cz: today's 6 searches are used; the next ones run tomorrow. The limit is in the settings below."],
      problems: [{ text: "StartupJobs.cz: golem is not connected to this site's server right now.", action: "golem reconnects by itself; search again in a minute. If it stays, open golem → Settings → MCP servers and check 'startupjobs'", details: NOT_CONNECTED_RAW }],
    }),
    pickDone(),
    scoreDone({ problems: [] }),
    placesDone({ problems: [] }),
    briefDone(),
  ],
});
export const SITES_MIXED: RunState = { running: false, run: mixed, stages: rows(mixed), next: NEXT, missed: null, settings: SETTINGS, searchesLeft: 0, history: [mixed, ...HISTORY] };
