import type { Database } from "bun:sqlite";
import { researcherState, type ResearcherState } from "../researcher.ts";
import type { GolemHub } from "./hub.ts";

export type GolemInfo = {
  available: boolean;
  reason: string | null;
  /** Can golem's researcher use the web? Remembered from the last run that used it (kept in `meta`); "unknown" before the first. */
  researcher: ResearcherState;
};

/** Is golem set up now? A screen shows the reason when not; it never keeps the person from pressing a button. */
export async function golemInfo(hub: GolemHub, db: Database): Promise<GolemInfo> {
  const researcher = researcherState(db);
  try {
    await hub.get();
    return { available: true, reason: null, researcher };
  } catch (e) {
    return { available: false, reason: e instanceof Error ? e.message : String(e), researcher };
  }
}

export async function golemState(hub: GolemHub, db: Database): Promise<{ golem: GolemInfo }> {
  return { golem: await golemInfo(hub, db) };
}
