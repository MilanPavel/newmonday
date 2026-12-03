import { ApiError, call, EMPTY_CV, EMPTY_PROFILE, type CvEvidence, type Profile, type Scope } from "./api.ts";
import type { WorkingDay } from "./remote-api.ts";

export const DEFAULT_DAY: WorkingDay = { start: "09:00", end: "17:30", timeZone: "", timeZoneIsDefault: true };

/** What `/api/profile` answers on the Profile page: the profile, the home, the night shift, the version and the CV file. */
export type ProfileFull = {
  onboarded: boolean;
  home: { place: string; scope: Scope; radiusKm: number; readable: boolean; lat: number | null; lon: number | null };
  profile: Profile;
  version: { n: number; savedAt: string | null; old: number };
  cv: { name: string; chars: number; bytes: number; storedAt: string | null; readAt: string | null } | null;
  night: { budget: number; hour: number; mcpSearches: number };
  /** The CV's dated experience and skill rows (empty until the CV is read again), and the Privacy switch that keeps employer names. */
  experience: CvEvidence;
  sendEmployers: boolean;
  /** The person's working day, which the Remote view measures a team's hours against. `timeZoneIsDefault`: the zone is the home's, not one the person chose. */
  workingDay: WorkingDay;
};
export type SavedFull = ProfileFull & { reclassified: boolean };

export type ProfileEdit = { home?: string; scope?: Scope; radiusKm?: number; nightBudget?: number; nightHour?: number; mcpSearches?: number; profile?: Profile; experience?: CvEvidence; sendEmployers?: boolean; /** An empty time zone goes back to the home's. */ workingDay?: { start?: string; end?: string; timeZone?: string } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFull = (v: unknown): v is ProfileFull => isObj(v) && typeof v["onboarded"] === "boolean" && isObj(v["home"]) && isObj(v["profile"]) && isObj(v["version"]) && isObj(v["night"]);

/** A profile answer from before the CV's experience existed has none: it reads as empty. */
const normal = <T extends ProfileFull>(v: T): T => ({ ...v, profile: { ...EMPTY_PROFILE, ...v.profile }, experience: v.experience ?? EMPTY_CV, sendEmployers: v.sendEmployers ?? false, workingDay: v.workingDay ?? DEFAULT_DAY });

export async function fetchProfileFull(): Promise<ProfileFull> {
  const v = await call<unknown>("GET", "/api/profile");
  if (!isFull(v)) throw new ApiError("/api/profile: not the answer expected");
  return normal(v);
}

export const saveProfileFull = async (edit: ProfileEdit) => normal(await call<SavedFull>("PUT", "/api/profile", edit));

export type Reach = { inArea: number; yourKind: number; near: number; nearKind: number };
export type Impact = { open: number; edited: Reach; saved: Reach; scopes: Record<Scope, number>; homeKnown: boolean; home: { lat: number; lon: number } | null };

export async function fetchImpact(edit: { roles: string[]; scope: Scope; radiusKm: number; home: string }, signal?: AbortSignal): Promise<Impact> {
  let res: Response;
  try {
    res = await fetch("/api/profile/impact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(edit), ...(signal ? { signal } : {}) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError("the newMonday server did not answer");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(isObj(body) && typeof body["error"] === "string" ? body["error"] : `impact: ${res.status}`);
  if (!isObj(body) || !isObj(body["edited"]) || !isObj(body["scopes"])) throw new ApiError("impact: not the answer expected");
  return body as unknown as Impact;
}

export type City = { city: string; cc: string; lat: number; lon: number; open: number; yourKind: number };
export async function fetchCities(): Promise<City[]> {
  const v = await call<unknown>("GET", "/api/profile/cities");
  if (!isObj(v) || !Array.isArray(v["cities"])) throw new ApiError("cities: not the answer expected");
  return v["cities"] as City[];
}

export type CvSeen = { name: string; chars: number; bytes: number; storedAt: string | null; readAt: string | null; seen: string; removed: number };
export async function fetchCvSeen(): Promise<CvSeen | null> {
  const v = await call<unknown>("GET", "/api/cv");
  if (!isObj(v) || !("cv" in v)) throw new ApiError("cv: not the answer expected");
  return v["cv"] as CvSeen | null;
}

export type Gone = { profile: boolean; cv: boolean; matches: number; applications: number; drafts: number; prepPacks: number; stories: number; debriefs: number; rehearsals: number; finds: number };
export type DataInfo = { path: string | null; bytes: number; version: string; geocoder: "nominatim" | "off"; goes: Gone };
export async function fetchDataInfo(): Promise<DataInfo> {
  const v = await call<unknown>("GET", "/api/data");
  if (!isObj(v) || typeof v["bytes"] !== "number" || !isObj(v["goes"])) throw new ApiError("data: not the answer expected");
  return v as unknown as DataInfo;
}

export async function setGeocoder(geocoder: "nominatim" | "off"): Promise<"nominatim" | "off"> {
  const v = await call<{ geocoder: "nominatim" | "off" }>("POST", "/api/geocoder", { geocoder });
  return v.geocoder;
}

/** The export as one file: its text and name, for the page to hand to the browser as a download. */
export async function fetchExport(): Promise<{ blob: Blob; name: string }> {
  let res: Response;
  try {
    res = await fetch("/api/export");
  } catch {
    throw new ApiError("the newMonday server did not answer");
  }
  if (!res.ok) throw new ApiError(`the export failed (${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "newmonday-export.json";
  return { blob: await res.blob(), name };
}

export const deleteEverything = (confirm: string) => call<{ deleted: boolean; gone: Gone }>("POST", "/api/data/delete", { confirm });
