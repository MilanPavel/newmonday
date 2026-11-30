/** What the Run tab reads: `/api/run`, its stream, the stages, the stop and the settings. Kept apart from api.ts. */
import { ApiError, call } from "./api.ts";

export type StageKey = "feeds" | "sites" | "pick" | "score" | "places" | "brief";
export type StageStatus = "waiting" | "running" | "done" | "failed" | "skipped" | "stopped" | "idle";
export type RunProblem = { text: string; action: string; details: string };

export type RunStage = {
  key: StageKey;
  title: string;
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  counts: Record<string, number>;
  detail: Record<string, unknown>;
  note: string;
  problems: RunProblem[];
  /** Neutral lines, no problem (a site at its daily cap). Absent in an older run. */
  notes?: string[];
  golemRuns: string[];
  /** Null unless golem reports them. */
  calls: number | null;
  cost: number | null;
  model: string | null;
  /** The run this row comes from; null when no run has run the stage. */
  run?: number | null;
};

/** One plain line of what happened, kept with the run or the smaller job. */
export type LogLine = { id: number; at: string; stage: string; level: "" | "good" | "bad"; text: string };

/** What runs right now: a run (step N of M) or a smaller job. */
export type Now = { kind: "run" | "job"; id: number; short: string; step: number | null; of: number | null; title: string; line: string; done: number | null; total: number | null };

export type JobView = { id: number; kind: "score" | "search" | "offices"; title: string; status: "running" | "done" | "failed" | "stopped"; startedAt: string; finishedAt: string | null; result: string; line: string; done: number | null; total: number | null };

export type RunInfo = {
  id: number;
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt: string | null;
  startedBy: "person" | "night" | "first";
  only: string | null;
  stopped: boolean;
  stop: "" | "after" | "now";
  calls: number | null;
  cost: number | null;
  error: string | null;
  stages: RunStage[];
  /** The plain lines of the run (the current run and an opened one); absent in a list. */
  log?: LogLine[];
  now?: Now | null;
};

export type RunSettings = { hour: number; budget: number; maxBudget: number; searches: number; maxSearches: number; offices: number; maxOffices: number; /** OpenStreetMap lookups per night. */ places: number; maxPlaces: number; /** How the limit is shared: near home and country, remote, everywhere else; sums to 100. */ shares: PickShares };
export type PickShares = { home: number; remote: number; elsewhere: number };

export type RunState = {
  running: boolean;
  run: RunInfo | null;
  stages: RunStage[];
  next: { at: string; hour: number };
  missed: { at: string } | null;
  settings: RunSettings;
  searchesLeft: number;
  history: RunInfo[];
  /** The smaller jobs, newest first, and what runs now (a run or a job). */
  jobs?: JobView[];
  now?: Now | null;
};

export const STAGE_KEYS: StageKey[] = ["feeds", "sites", "pick", "score", "places", "brief"];

export const getRunState = async (): Promise<RunState> => {
  const v = await call<RunState>("GET", "/api/run");
  if (!Array.isArray(v?.stages) || !Array.isArray(v.history) || !v.settings || !v.next) throw new ApiError("/api/run: not the answer expected");
  return v;
};
export const getRunById = async (id: number) => (await call<{ run: RunInfo }>("GET", `/api/run/${id}`)).run;
export const getJob = (id: number) => call<{ job: JobView; lines: LogLine[] }>("GET", `/api/run/job/${id}`);
/** What runs now, for the header: null when nothing does. Never throws a page away: a bad answer is "nothing". */
export async function getNow(): Promise<Now | null> {
  const v = await call<{ now?: Now | null }>("GET", "/api/run/now");
  const n = v?.now;
  return n && typeof n.line === "string" && typeof n.short === "string" ? n : null;
}
export const startRun = () => call<{ run: RunInfo }>("POST", "/api/run");
export const startStage = (stage: StageKey) => call<{ run: RunInfo }>("POST", `/api/run/stage/${stage === "pick" ? "score" : stage}`);
export const stopRun = (mode: "after" | "now") => call<{ ok: boolean; note: string }>("POST", "/api/run/stop", { mode });
export const saveRunSettings = (s: Partial<Pick<RunSettings, "hour" | "budget" | "searches" | "offices" | "places" | "shares">>) => call<{ settings: RunSettings; note?: string }>("PUT", "/api/run/settings", s);

/** Follow the run's server-sent events: a snapshot per change (of the run, and of the smaller jobs), until they end or `signal` aborts. */
export type RunEvent = { kind: "night"; night: RunInfo } | { kind: "jobs"; jobs: JobView[]; now: Now | null };

export async function followRun(on: (e: RunEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/run/events", { signal });
  if (!res.ok || !res.body) throw new ApiError(`the run's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as { kind: string; night?: RunInfo; jobs?: JobView[]; now?: Now | null; message?: string };
    if (out.kind === "night" && out.night) on({ kind: "night", night: out.night });
    else if (out.kind === "jobs" && out.jobs) on({ kind: "jobs", jobs: out.jobs, now: out.now ?? null });
    else if (out.kind === "error") throw new ApiError(out.message ?? "the run's events failed");
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
}

// ---- reading `detail`, which the server types as unknown ------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export type FeedLine = { feed: string; name: string; status: string; postings: number; added: number; reason: string; details: string };
export const feedLines = (s: RunStage): FeedLine[] => list(s.detail["feeds"]).map((r) => ({ feed: str(r["feed"]), name: str(r["name"]) || str(r["feed"]), status: str(r["status"]), postings: num(r["postings"]), added: num(r["new"]), reason: str(r["reason"]), details: str(r["details"]) }));

export type QueryLine = { query: string; place: string; remote: boolean; found: number; fresh: number };
export type SiteLine = { site: string; name: string; status: string; searches: number; found: number; added: number; reason: string; capped: boolean; queries: QueryLine[]; used: number | null; cap: number | null; connection: string; last: string; lastReason: string };
export const siteLines = (s: RunStage): SiteLine[] =>
  list(s.detail["sites"]).map((r) => ({
    site: str(r["site"]),
    name: str(r["name"]) || str(r["site"]),
    status: str(r["status"]),
    searches: num(r["searches"]),
    found: num(r["found"]),
    added: num(r["added"]),
    reason: str(r["reason"]),
    capped: r["capped"] === true,
    used: typeof r["used"] === "number" ? r["used"] : null,
    cap: typeof r["cap"] === "number" ? r["cap"] : null,
    connection: str(r["connection"]),
    last: str(r["last"]),
    lastReason: str(r["lastReason"]),
    queries: list(r["queries"]).map((q) => ({ query: str(q["query"]), place: str(q["place"]), remote: q["remote"] === true, found: num(q["found"]), fresh: num(q["fresh"]) })),
  }));

export type CompanyLine = { name: string; status: string; offices: number; reason: string; details: string };
export const companyLines = (s: RunStage): CompanyLine[] => list(s.detail["companies"]).map((r) => ({ name: str(r["name"]), status: str(r["status"]), offices: num(r["offices"]), reason: str(r["reason"]), details: str(r["details"]) }));

export type Named = { id: number; title: string; company: string };
export const namedLines = (s: RunStage, key: string): Named[] => list(s.detail[key]).map((r) => ({ id: num(r["id"]), title: str(r["title"]), company: str(r["company"]) }));

export type NotPickedLine = { key: string; text: string; count: number };
export const notPicked = (s: RunStage): NotPickedLine[] => list(s.detail["notPicked"]).map((r) => ({ key: str(r["key"]), text: str(r["text"]), count: num(r["count"]) }));
