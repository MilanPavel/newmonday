import { useEffect, useState } from "react";
import { fetchSources, fetchToday, type Night } from "./api.ts";
import { problems as nightProblems, stageProblems, type Problem } from "./words.ts";

/** The problems of a night, in plain words: the server's own per stage when it gives them, else read from the steps. */
export const problemsOf = (night: Night | null): Problem[] => (night ? (stageProblems(night) ?? nightProblems(night)) : []);

/** The last finished night in what Today gave, or null when none has run. */
export const lastNight = (today: { night: Night | null; log: Night[] }): Night | null => (today.night && today.night.status !== "running" ? today.night : (today.log.find((n) => n.status !== "running") ?? null));

export type AdminNeeds = {
  /** False until the first answer; the pill shows no count before. */
  ready: boolean;
  /** The problems of the last run. */
  problems: Problem[];
  /** The feeds that failed at the last read or came back wrong. */
  feeds: number;
  /** What needs a person: the problems and the feeds. */
  total: number;
};

/** What needs an admin: read only for an admin (a member is never asked, and the server would refuse). Read again when `tick` changes. */
export function useAdminNeeds(enabled: boolean, tick: number): AdminNeeds {
  const [state, setState] = useState<{ problems: Problem[]; feeds: number } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    Promise.all([
      fetchToday().then((t) => problemsOf(lastNight(t)), () => [] as Problem[]),
      fetchSources(null).then((s) => s.feeds.filter((f) => f.lastRun?.error || f.warning).length, () => 0),
    ]).then(([problems, feeds]) => alive && setState({ problems, feeds }));
    return () => {
      alive = false;
    };
  }, [enabled, tick]);
  const s = enabled ? state : null;
  return { ready: s !== null, problems: s?.problems ?? [], feeds: s?.feeds ?? 0, total: (s?.problems.length ?? 0) + (s?.feeds ?? 0) };
}
