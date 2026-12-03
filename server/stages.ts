import type { Database } from "bun:sqlite";
import { KIND_MIN } from "./feeds/prescore.ts";
import { funnelCounts, personScope } from "./matches.ts";

/**
 * A run is six stages, in this order. Each stores what the page needs to show one row: status, times, counts, problems in plain
 * words with what to do, golem's run ids, model calls and cost where golem reports them.
 */
export type StageKey = "feeds" | "sites" | "pick" | "score" | "places" | "brief";
/** `idle`: the stage is not part of this run (a run of one stage alone). */
export type StageStatus = "waiting" | "running" | "done" | "failed" | "skipped" | "stopped" | "idle";

/** What went wrong, in words a person reads; `action` says what to do; `details` keeps the raw text for those who want it. */
export type Problem = {
  text: string;
  action: string;
  details: string;
  /** A stable key for the cause (`sites/not-connected`): the same cause on several sources is one problem on the Health page. Absent in a run stored before this. */
  cause?: string;
  /** What it is about (a feed, a job site, a company), when it is about one. */
  subject?: string;
  /** Who fixes it: absent when a person must act; "run" when the next run tries again; "background" when a background worker does. */
  fixes?: "run" | "background";
};

export type Stage = {
  key: StageKey;
  title: string;
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** Numbers of the stage, by name (see README: "A run is six stages"). They change while the stage runs. */
  counts: Record<string, number>;
  /** What the numbers do not say: lists (job sites, postings in work, the funnel's reasons), by name. */
  detail: Record<string, unknown>;
  /** One plain sentence on how the stage went; "" before it ran. */
  note: string;
  problems: Problem[];
  /** Neutral lines that are no problem (a site whose daily searches are used); shown plain, never counted as problems. */
  notes: string[];
  /** golem's run ids this stage started. */
  golemRuns: string[];
  /** Model calls and cost in dollars where golem reports them; null otherwise. */
  calls: number | null;
  cost: number | null;
  /** The model golem used for the stage's runs, where golem says (over the socket); null otherwise. */
  model: string | null;
};

export const STAGES: { key: StageKey; title: string }[] = [
  { key: "feeds", title: "Read the job feeds" },
  { key: "sites", title: "Search the job sites" },
  { key: "pick", title: "Pick what is worth scoring" },
  { key: "score", title: "golem scores the postings" },
  { key: "places", title: "Place the jobs" },
  { key: "brief", title: "Write the brief, refresh prep packs" },
];

/** What a run of one stage alone runs: scoring needs the picking before it. */
export const ONLY: Record<string, StageKey[]> = { feeds: ["feeds"], sites: ["sites"], score: ["pick", "score"], places: ["places"], brief: ["brief"] };
export const isOnly = (v: unknown): v is keyof typeof ONLY => typeof v === "string" && Object.hasOwn(ONLY, v);

export const emptyStage = (key: StageKey, status: StageStatus = "waiting"): Stage => ({
  key,
  title: STAGES.find((s) => s.key === key)!.title,
  status,
  startedAt: null,
  finishedAt: null,
  counts: {},
  detail: {},
  note: "",
  problems: [],
  notes: [],
  golemRuns: [],
  calls: null,
  cost: null,
  model: null,
});

/** The stages of a new run: those it will run wait, the others are idle. */
export const newStages = (only: string | null): Stage[] => STAGES.map((s) => emptyStage(s.key, only === null || ONLY[only]!.includes(s.key) ? "waiting" : "idle"));

/** The stages as stored: always the six, in order, whatever an older or damaged row held. */
export function readStages(raw: unknown): Stage[] {
  const list = Array.isArray(raw) ? (raw as Partial<Stage>[]) : [];
  return STAGES.map((s) => ({ ...emptyStage(s.key, "idle"), ...(list.find((x) => x?.key === s.key) ?? {}), key: s.key, title: s.title }));
}

export type NotPicked = { key: "scope" | "kind" | "limit"; text: string; count: number };

/**
 * The funnel of the picking stage: postings with no score yet (`fresh`), those in your scope, those whose title says your kind,
 * the ones picked (at most `limit`) and those that wait for another run, with the reasons the others were not picked, biggest first.
 */
export function funnel(db: Database, limit: number): { counts: Record<string, number>; notPicked: NotPicked[] } {
  const f = funnelCounts(db, personScope(db));
  const picked = Math.min(f.yourKind, limit);
  const waiting = f.yourKind - picked;
  const notPicked: NotPicked[] = [
    { key: "scope" as const, text: "outside your scope", count: f.fresh - f.inScope },
    { key: "kind" as const, text: "title is not one of your roles", count: f.inScope - f.yourKind },
    { key: "limit" as const, text: "over the limit, they wait for another run", count: waiting },
  ]
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);
  return { counts: { new: f.fresh, inScope: f.inScope, yourKind: f.yourKind, picked, waiting, limit, kindMin: KIND_MIN }, notPicked };
}
