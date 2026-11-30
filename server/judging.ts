import type { Database } from "bun:sqlite";
import { cvFor, profileFor, scrub, scrubAll, secretsOf } from "./privacy.ts";
import { PERSON } from "./profile.ts";

/** The five points golem judges a posting on, in the order the drawer shows them, and the points they weigh (of 100). Golem adds them up; this list only names them. */
export const POINTS = ["must_haves", "kind_of_work", "level", "place_mode", "wishes"] as const;
export type Point = (typeof POINTS)[number];

export const FITS = ["yes", "partly", "unclear", "no"] as const;
export type Fit = (typeof FITS)[number];
export const STATUSES = ["met", "partly", "not_shown", "contradicted"] as const;
export type Status = (typeof STATUSES)[number];
export const BASES = ["profile", "cv", "none"] as const;
export type Basis = (typeof BASES)[number];

/** One thing the posting asks for, checked against what the person said (profile) and did (CV). */
export type Requirement = { text: string; must: boolean; status: Status; basis: Basis; evidence: string; last_year: number | null; value: number; old: boolean };
/** One of the five judgments: `value` is 0 to 1, `weight` its points of 100. `relation` is set for the level, `never_hit` for the wishes. */
export type Judgment = { fit: Fit; note: string; evidence: string; value: number; weight: number; relation: string; never_hit: boolean };
/** How a match was scored: the requirements, the five judgments, and the notes (above the level, old evidence, a cap). */
export type Judged = { requirements: Requirement[]; judgments: Record<Point, Judgment>; notes: string[] };

const MAX_REQUIREMENTS = 14;
const MAX_NOTES = 12;
const MAX_TEXT = 300;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, MAX_TEXT) : "");
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (list.includes(v as T) ? (v as T) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** golem's requirements and judgments, checked. Null when the five judgments are not all there: the score then counts as the old kind. */
export function readJudged(o: Record<string, unknown>): Judged | null {
  const raw = o["judgments"];
  if (!isObj(raw)) return null;
  const judgments = {} as Record<Point, Judgment>;
  for (const point of POINTS) {
    const j = raw[point];
    if (!isObj(j)) return null;
    const fit = oneOf(FITS, j["fit"]);
    const value = num(j["value"]);
    const weight = num(j["weight"]);
    if (!fit || value === null || weight === null) return null;
    judgments[point] = { fit, note: text(j["note"]), evidence: text(j["evidence"]), value: Math.min(1, Math.max(0, value)), weight: Math.round(weight), relation: text(j["relation"]), never_hit: j["never_hit"] === true };
  }
  const requirements: Requirement[] = [];
  for (const r of Array.isArray(o["requirements"]) ? (o["requirements"] as unknown[]) : []) {
    if (!isObj(r) || requirements.length >= MAX_REQUIREMENTS) continue;
    const status = oneOf(STATUSES, r["status"]);
    const basis = oneOf(BASES, r["basis"]);
    const label = text(r["text"]);
    if (!status || !basis || !label) continue;
    const year = num(r["last_year"]);
    requirements.push({ text: label, must: r["must"] !== false, status, basis, evidence: text(r["evidence"]), last_year: year === null ? null : Math.round(year), value: Math.min(1, Math.max(0, num(r["value"]) ?? 0)), old: r["old"] === true });
  }
  const notes = (Array.isArray(o["notes"]) ? (o["notes"] as unknown[]) : []).map(text).filter(Boolean).slice(0, MAX_NOTES);
  return { requirements, judgments, notes };
}

/** The levels a person can choose, and the longest "what I want next" text golem gets. */
const MAX_LEVELS = 4;
const MAX_NEXT = 800;

/**
 * What the scoring call gets, in the order of trust: what the person states (the confirmed lists, "what I want next", their levels,
 * "also show roles below my level"), then the dated CV experience, which only supports it. Each text goes through `scrub`; the years
 * of work are not sent. Fields the profile has not got yet (22.25.2) are left out: no next text, no level, roles below the level shown.
 * Names in the stored profile: `next` (text), `levels` (list of text), `belowLevel` (false switches roles below the level off).
 */
export function scoringProfile(db: Database): Record<string, unknown> {
  const secrets = secretsOf(db);
  const out = profileFor(db, secrets);
  const row = db.query("SELECT profile FROM people WHERE id = ?").get(PERSON) as { profile: string } | null;
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row?.profile ?? "{}");
    if (isObj(parsed)) stored = parsed;
  } catch {
    // a profile that is not JSON is the empty one
  }
  const next = typeof stored["next"] === "string" ? scrub(stored["next"], secrets).trim().slice(0, MAX_NEXT) : "";
  if (next) out["next"] = next;
  const levels = Array.isArray(stored["levels"]) ? scrubAll((stored["levels"] as unknown[]).filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 40)), secrets).slice(0, MAX_LEVELS) : [];
  if (levels.length) out["levels"] = levels;
  out["below_level"] = stored["belowLevel"] !== false;
  const cv = cvFor(db, secrets);
  // Skills that only repeat the plain list (depth basics, no year) say nothing more: without dated work or such a row, `cv` is left out.
  if (cv.experience.length || cv.skills.some((r) => r.depth !== "basics" || r.last !== null)) out["cv"] = cv;
  return out;
}
