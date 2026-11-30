import type { Database } from "bun:sqlite";
import { REMOVED, stripContacts } from "./golem/strip.ts";
import { PERSON, readProfile, type Profile } from "./profile.ts";
import { profilePayload } from "./scoring.ts";

/**
 * What the person's own words may not carry to golem in the prep workflows, besides the contact details
 * `stripContacts` takes out: the town they live in and their salary floor. Both are the person's, and
 * neither is an input of any workflow. A text of theirs (the CV, a story, a note, a debrief) goes through
 * `scrub` first; a posting's own text does not, because it is the company's public ad.
 *
 * The interview's place (an office address or "online") is never sent at all.
 */
export type Secrets = { home: string; floor: number | null };

export function secretsOf(db: Database): Secrets {
  const row = db.query("SELECT home_place AS home, salary_floor AS floor FROM people WHERE id = ?").get(PERSON) as { home: string; floor: number | null } | null;
  return { home: (row?.home ?? "").trim(), floor: row?.floor ?? null };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The ways a floor of 87431 is written: 87431, 87,431, 87 431, 87.431, 87 431 with a no-break space; and 90k for 90000. */
export function floorForms(floor: number): string[] {
  if (!Number.isInteger(floor) || floor < 1000) return [];
  const plain = String(floor);
  const group = (sep: string): string => plain.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const forms = [plain, group(","), group(" "), group("."), group(" "), group(" ")];
  if (floor % 1000 === 0) forms.push(`${floor / 1000}k`, `${floor / 1000}K`, `${floor / 1000} k`);
  return [...new Set(forms)];
}

export function scrub(text: string, secrets: Secrets): string {
  let out = stripContacts(text);
  // The home as typed ("Brno, Czechia") and its town alone ("Brno").
  const town = secrets.home.split(",")[0]?.trim() ?? "";
  for (const place of new Set([secrets.home, town])) {
    if (place.length >= 3) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(place)}(?![\\p{L}\\p{N}])`, "giu"), REMOVED);
  }
  if (secrets.floor !== null) {
    for (const form of floorForms(secrets.floor)) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(form)}(?![\\p{L}\\p{N}])`, "gu"), REMOVED);
  }
  return out;
}

/** `scrub` for each item of a list, dropping the empty ones. */
export const scrubAll = (xs: string[], secrets: Secrets): string[] => xs.map((x) => scrub(x, secrets)).filter((x) => x.trim() !== "");

/** The confirmed profile as golem gets it: `profilePayload` (contact details out), and the person's town and floor out of each text too. */
export function profileFor(db: Database, secrets: Secrets): Record<string, unknown> {
  const row = db.query("SELECT profile FROM people WHERE id = ?").get(PERSON) as { profile: string } | null;
  let profile: Profile;
  try {
    profile = readProfile(JSON.parse(row?.profile ?? "{}"), false) ?? readProfile({}, false)!;
  } catch {
    profile = readProfile({}, false)!;
  }
  const payload = profilePayload(profile);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) out[k] = Array.isArray(v) ? scrubAll(v as string[], secrets) : v;
  return out;
}
