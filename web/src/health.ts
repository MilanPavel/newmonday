/** Health: the problems of the six stages, grouped. Pure, so the grouping is tested without a page. */
import { siteLines, type RunProblem, type RunStage, type StageKey } from "./run-api.ts";
import { fmt } from "./sources-ui.tsx";

/** One problem as a person sees it: every source that failed the same way is named in this one. */
export type Group = {
  /** The server's stable key for the cause (`sites/not-connected`); a run stored before keys have `stage/older-N`, one group each. */
  cause: string;
  /** The stage that retries it: a check again starts this one. */
  retry: StageKey;
  /** A person must act. False: the next run or a background worker tries again (`fixes` says which). */
  needs: boolean;
  fixes: "run" | "background" | null;
  /** The sources it names (feeds, job sites, companies); empty when it is about no one source. */
  subjects: string[];
  /** The one sentence. */
  what: string;
  /** What to do; "" when there is nothing to do. */
  todo: string;
  /** The raw texts of the stage, each once, for "technical details". */
  details: string[];
};

type Tagged = RunProblem & { cause?: string; subject?: string; fixes?: "run" | "background" };

/** What a stage's name stands for, in the plural. */
const THINGS: Partial<Record<StageKey, [one: string, many: string]>> = { feeds: ["feed", "feeds"], sites: ["job site", "job sites"], places: ["company", "companies"] };

/** The stage a cause belongs to (the part before the slash); picking and scoring are retried together. */
const retryOf = (cause: string, fallback: StageKey): StageKey => {
  const key = cause.split("/")[0];
  return key === "feeds" || key === "sites" || key === "places" || key === "score" ? key : fallback === "pick" ? "score" : fallback;
};

/** The sentence and the action of a group of several, for the causes that need their own words; null: say it generally. */
function manyWords(cause: string, n: number): { what: string; todo: string } | null {
  if (cause === "sites/not-connected") return { what: `golem is not connected to the ${n} job sites.`, todo: "Open golem, then Settings, then MCP servers, and check that these servers are on. Then check again." };
  if (cause === "sites/golem-down" || cause === "feeds/golem-down" || cause === "score/golem-down") return { what: "golem could not be reached.", todo: "Start golem, then check again." };
  return null;
}

/** "Artifact, Grafana and Reddit". */
export const names = (list: string[]): string => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);

/**
 * The problems of these stages (the newest result of each), one group per cause. The same cause on several sources, or in two
 * stages that share it (picking skipped and scoring skipped), is one group. A person must act ("needs") unless the server says the
 * next run or a background worker retries it. Needs-you groups come first.
 */
export function groupProblems(stages: RunStage[]): Group[] {
  const groups = new Map<string, Group & { texts: string[]; todos: string[] }>();
  for (const st of stages) {
    (st.problems ?? []).forEach((q: Tagged, i) => {
      const cause = q.cause ?? `${st.key}/older-${i}`;
      let g = groups.get(cause);
      if (!g) {
        g = { cause, retry: retryOf(cause, st.key), needs: !q.fixes, fixes: q.fixes ?? null, subjects: [], what: "", todo: "", details: [], texts: [], todos: [] };
        groups.set(cause, g);
      }
      if (q.subject && !g.subjects.includes(q.subject)) g.subjects.push(q.subject);
      if (!g.texts.includes(q.text)) g.texts.push(q.text);
      if (q.action && !g.todos.includes(q.action)) g.todos.push(q.action);
      const raw = (q.details || "").trim();
      const line = q.subject && raw ? `${q.subject}: ${raw}` : raw;
      if (line && !g.details.includes(line)) g.details.push(line);
    });
  }
  const out = [...groups.values()].map(({ texts, todos, ...g }): Group => {
    const n = g.subjects.length;
    const said = n > 1 ? manyWords(g.cause, n) : null;
    const thing = THINGS[g.retry];
    const what = said?.what ?? (n > 1 ? `${fmt(n)} ${thing ? thing[1] : "sources"} failed the same way.` : (texts[0] ?? ""));
    const todo = said?.todo ?? (todos.length === 1 ? todos[0]! : (todos[0] ?? ""));
    return { ...g, what, todo };
  });
  return [...out.filter((g) => g.needs), ...out.filter((g) => !g.needs)];
}

export const needsYou = (groups: Group[]): Group[] => groups.filter((g) => g.needs);

/** When a group that fixes itself is tried again, in words: `nextAt` is the time of the next run, "02:00". */
export const selfWords = (g: Group, nextAt: string): string => (g.fixes === "background" ? "The background reader tries again later." : `It is tried again in the next run, at ${nextAt}.`);

/** The button of a group: what pressing it does. */
export const retryLabel = (g: Group): string => (g.needs ? "Check again" : g.retry === "feeds" ? "Read now" : g.retry === "sites" ? "Search now" : "Try now");

// ---- the tiles ---------------------------------------------------------------------------------------------------------------

export type Tone = "good" | "bad" | "work" | "idle";
export type Tile = { key: "feeds" | "sites" | "places" | "score"; label: string; big: string; sub: string; tone: Tone };

const stageOf = (stages: RunStage[], key: StageKey) => stages.find((s) => s.key === key);
const ranStage = (s: RunStage | undefined): s is RunStage => !!s && s.status !== "idle" && s.status !== "waiting";

/** The tone of a stage's tile: red when a group that needs a person is about it, amber when only self-fixing ones are, else green. */
const toneOf = (groups: Group[], key: StageKey): Tone => {
  const mine = groups.filter((g) => g.retry === key);
  return mine.some((g) => g.needs) ? "bad" : mine.length > 0 ? "work" : "good";
};

/**
 * The four tiles from the numbers of the newest stages. `placed`: the share of postings that have a point on the map, when known.
 */
export function tiles(stages: RunStage[], groups: Group[], placed: { placed: number; total: number } | null): Tile[] {
  const f = stageOf(stages, "feeds");
  const s = stageOf(stages, "sites");
  const p = stageOf(stages, "places");
  const c = stageOf(stages, "score");
  const none = (key: Tile["key"], label: string): Tile => ({ key, label, big: "–", sub: "has not run yet", tone: "idle" });

  const feeds: Tile = ranStage(f) ? { key: "feeds", label: "Job feeds", big: `${fmt(f.counts["read"] ?? 0)} of ${fmt(f.counts["feeds"] ?? 0)}`, sub: `${fmt(f.counts["seen"] ?? 0)} postings read · ${fmt(f.counts["new"] ?? 0)} new`, tone: toneOf(groups, "feeds") } : none("feeds", "Job feeds");

  let sites: Tile = none("sites", "Job sites (through golem)");
  if (ranStage(s)) {
    const lines = siteLines(s).filter((l) => !/switched off/.test(l.reason));
    const ok = lines.filter((l) => l.status === "done").length;
    const tone = toneOf(groups, "sites");
    const mine = groups.filter((g) => g.retry === "sites");
    sites = { key: "sites", label: "Job sites (through golem)", big: `${fmt(ok)} of ${fmt(lines.length)}`, sub: mine.length === 0 ? `${fmt(lines.reduce((n, l) => n + l.added, 0))} new from the job sites` : mine.length === 1 ? "one cause, see below" : `${fmt(mine.length)} causes, see below`, tone };
  }

  const waiting = p?.counts["waiting"] ?? 0;
  const places: Tile = placed && placed.total > 0
    ? { key: "places", label: "Company places", big: `${Math.round((placed.placed / placed.total) * 100)} %`, sub: `${fmt(placed.placed)} of ${fmt(placed.total)} postings have a place on the map${waiting > 0 ? ` · ${fmt(waiting)} companies wait, working in the background` : ""}`, tone: groups.some((g) => g.retry === "places" && g.needs) ? "bad" : waiting > 0 || groups.some((g) => g.retry === "places") ? "work" : "good" }
    : ranStage(p)
      ? { key: "places", label: "Company places", big: fmt(p.counts["offices"] ?? 0), sub: "offices found in the last run", tone: toneOf(groups, "places") }
      : none("places", "Company places");

  const score: Tile = ranStage(c) ? { key: "score", label: "Scoring", big: fmt(c.counts["scored"] ?? 0), sub: `scored in the last run · ${fmt(c.counts["strong"] ?? 0)} strong`, tone: toneOf(groups, "score") } : none("score", "Scoring");
  return [feeds, sites, places, score];
}

/** One of the six steps, in a few words for the strip: the title, how it ended, two short lines. */
export type Step = { key: StageKey; title: string; ok: boolean | null; lines: string[] };

const STEP_TITLES: Record<StageKey, string> = { feeds: "Feeds", sites: "Job sites", pick: "Pick", score: "Score", places: "Places", brief: "Brief" };

export function steps(stages: RunStage[]): Step[] {
  return stages.map((s) => {
    const n = (k: string) => s.counts[k] ?? 0;
    const ok = !ranStage(s) ? null : s.status === "failed" || (s.status === "skipped" && s.problems.length > 0) ? false : true;
    let lines: string[];
    if (!ranStage(s)) lines = ["not in this run"];
    else if (s.key === "feeds") lines = [`${fmt(n("read"))} of ${fmt(n("feeds"))} read`, `${fmt(n("new"))} new`];
    else if (s.key === "sites") {
      const l = siteLines(s).filter((x) => !/switched off/.test(x.reason));
      lines = [`${fmt(l.filter((x) => x.status === "done").length)} of ${fmt(l.length)}`, ok === false ? "a problem" : `${fmt(l.reduce((a, x) => a + x.added, 0))} new`];
    } else if (s.key === "pick") lines = [`${fmt(n("picked"))} picked`];
    else if (s.key === "score") lines = [`${fmt(n("scored"))} scored`, `${fmt(n("strong"))} strong`];
    else if (s.key === "places") lines = [`${fmt(n("offices"))} offices found`, n("waiting") > 0 ? `${fmt(n("waiting"))} for later` : ""].filter(Boolean);
    else lines = [s.status === "done" ? "written" : s.status];
    if (ok === false && s.status === "skipped") lines = [...lines.slice(0, 1), "skipped"];
    return { key: s.key, title: STEP_TITLES[s.key], ok, lines };
  });
}
