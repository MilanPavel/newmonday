/* What the first start and Today's one line read from the run API (22.24.3). Kept apart from api.ts and the Sources files. */
import { call, type Night, type ProfileSave, type ProfileView } from "./api.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The answer to saving the profile with `startFirstRun`. */
export type FirstRun = { started: boolean; why: string };

/** Save the confirmed profile and, when asked, start the first search once. The answer says if it started and, if not, why. */
export async function saveAndStart(save: ProfileSave, start: boolean): Promise<FirstRun | null> {
  const out = await call<ProfileView & { firstRun?: { started?: boolean; why?: string } }>("PUT", "/api/profile", start ? { ...save, startFirstRun: true } : save);
  if (!start) return null;
  return { started: out.firstRun?.started === true, why: out.firstRun?.why ?? "" };
}

/** The limits a run keeps: postings scored and companies read for offices. A field the server does not give is null. */
export type Limits = { budget: number | null; offices: number | null };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function fetchLimits(): Promise<Limits> {
  const v = await call<unknown>("GET", "/api/run/settings");
  const s = isObj(v) && isObj(v["settings"]) ? v["settings"] : {};
  return { budget: num(s["budget"]), offices: num(s["offices"]) };
}

/** What Today reads of the run: a missed night, the six stages' states, the model golem last named. */
export type RunBrief = { running: boolean; missed: { at: string } | null; model: string | null };

export async function fetchRunBrief(): Promise<RunBrief> {
  const v = await call<unknown>("GET", "/api/run");
  if (!isObj(v)) return { running: false, missed: null, model: null };
  const missed = isObj(v["missed"]) && typeof v["missed"]["at"] === "string" ? { at: v["missed"]["at"] } : null;
  const stages = Array.isArray(v["stages"]) ? v["stages"] : [];
  const model = stages.map((s) => (isObj(s) && typeof s["model"] === "string" && s["model"] ? s["model"] : null)).find((m) => m !== null) ?? null;
  return { running: v["running"] === true, missed, model };
}

/** The stage a run is at, as 1 to 6; null when the night carries no stages (an older answer). */
export function stageNumber(n: Night): { at: number; of: number } | null {
  const stages = (n as Night & { stages?: { status: string }[] }).stages;
  if (!Array.isArray(stages)) return null;
  const real = stages.filter((s) => s.status !== "idle");
  if (real.length === 0) return null;
  let i = stages.findIndex((s) => s.status === "running");
  if (i < 0) i = stages.findIndex((s) => s.status === "waiting");
  return { at: (i < 0 ? stages.length - 1 : i) + 1, of: stages.length };
}
