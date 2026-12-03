import { useEffect, useState } from "react";
import { groupProblems, needsYou } from "./health.ts";
import { getRunState } from "./run-api.ts";

export type AdminNeeds = {
  /** False until the first answer; the pill shows no count before. */
  ready: boolean;
  /** How many groups need a person: exactly the "Needs you" list of Health. What fixes itself is not counted. */
  total: number;
};

/** What needs an admin: the "Needs you" groups of the newest result of each step. Read only for an admin (a member is never asked, and the server would refuse). Read again when `tick` changes. */
export function useAdminNeeds(enabled: boolean, tick: number): AdminNeeds {
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    getRunState().then(
      (s) => alive && setTotal(needsYou(groupProblems(s.stages)).length),
      () => alive && setTotal((t) => t ?? 0),
    );
    return () => {
      alive = false;
    };
  }, [enabled, tick]);
  const t = enabled ? total : null;
  return { ready: t !== null, total: t ?? 0 };
}
