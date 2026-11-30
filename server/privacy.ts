import type { Database } from "bun:sqlite";
import { REMOVED, stripContacts } from "./golem/strip.ts";
import { keepsEmployers, storedCv, type CvEvidence, type Depth, type Kind } from "./cv.ts";
import { PERSON, readProfile, type Profile } from "./profile.ts";
import { profilePayload } from "./payload.ts";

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

/** One experience entry as golem gets it: no `employer` unless the person's Privacy switch keeps them. */
export type SentEntry = { what: string; tech: string[]; from: number; to: number | null; kind: Kind; employer?: string };
export type SentCv = { experience: SentEntry[]; skills: { name: string; depth: Depth; last: number | null }[] };

/**
 * The CV's dated experience and skill rows as the model may see them (the scoring step calls this):
 * every text through `scrub` (contact details, home town, salary floor), no name, and no employer names unless
 * `keepEmployers`: the field is left out and the name is replaced by "[employer]" wherever another text mentions it.
 * The person's own corrections are in it already; `edited` is not sent.
 */
export function scrubCv(cv: CvEvidence, secrets: Secrets, keepEmployers: boolean): SentCv {
  const names = [...new Set(cv.entries.map((e) => e.employer.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  const hide = (t: string): string => (keepEmployers ? t : names.reduce((acc, n) => acc.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, "giu"), "[employer]"), t));
  const clean = (t: string): string => scrub(hide(t), secrets);
  return {
    experience: cv.entries.map((e) => {
      const out: SentEntry = { what: clean(e.what), tech: scrubAll(e.tech.map(hide), secrets), from: e.from, to: e.to, kind: e.kind };
      if (keepEmployers && e.employer) out.employer = scrub(e.employer, secrets);
      return out;
    }),
    skills: cv.skills.map((s) => ({ name: clean(s.name), depth: s.depth, last: s.last })).filter((s) => s.name.trim() !== ""),
  };
}

/** `scrubCv` of what is stored, with the person's Privacy switch. An older profile without entries gives empty lists. */
export const cvFor = (db: Database, secrets: Secrets): SentCv => scrubCv(storedCv(db), secrets, keepsEmployers(db));
