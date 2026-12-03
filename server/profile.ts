import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { EMPTY_CV, readCv, storedCv, unifySkills, type CvEvidence } from "./cv.ts";
import { isScope, resolveHome, SCOPES } from "./feeds/home.ts";
import { gazetteer, NEAR_KM, readText } from "./feeds/places.ts";
import { syncHome } from "./feeds/store.ts";
import { DEFAULT_SEARCHES, MAX_SEARCHES } from "./mcp.ts";
import { workingDaySets, workingDayView } from "./workingDay.ts";

/** What golem's `intake` returns and what the person confirms: the lists are free text, one short phrase each. */
export type Profile = {
  roles: string[];
  /** The names of the skill rows (22.25.2): the one list the rows and the model share. */
  skills: string[];
  /** Kept for the person; never sent to golem. */
  years: number;
  languages: string[];
  wishes: string[];
  avoid: string[];
  /** What the person wants to do next and is done with: a few lines of free text. */
  next: string;
  /** The levels they look for, any of LEVELS. */
  levels: Level[];
  /** False means: do not show roles below my level. Absent or true: show them, with a note. */
  belowLevel: boolean;
};

export const LEVELS = ["hands-on senior", "staff or principal", "lead", "manager"] as const;
export type Level = (typeof LEVELS)[number];
export const MAX_NEXT = 600;

export const EMPTY_PROFILE: Profile = Object.freeze({ roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [], next: "", levels: [], belowLevel: true }) as Profile;

const LISTS = ["roles", "skills", "languages", "wishes", "avoid"] as const;
/** Postings golem may score in one night: the usual number and the most. The hour is local time. */
export const DEFAULT_BUDGET = 20;
export const MAX_BUDGET = 60;
export const DEFAULT_HOUR = 2;
const MAX_ITEMS = 60;
const MAX_TEXT = 120;
export const MAX_CV = 200_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A profile from untrusted JSON. `strict` refuses what is not a profile (the person's edit);
 * otherwise (golem's answer) it takes what it can and returns null only for a non-object.
 */
export function readProfile(raw: unknown, strict: boolean): Profile | null {
  if (!isObj(raw)) {
    if (strict) throw new Refused("the profile must be an object");
    return null;
  }
  const out: Profile = { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [], next: "", levels: [], belowLevel: true };
  for (const key of LISTS) {
    const v = raw[key];
    if (strict && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) throw new Refused(`${key} must be a list of text`);
    const seen = new Set<string>();
    for (const x of Array.isArray(v) ? v : []) {
      const t = typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, MAX_TEXT) : "";
      if (t && !seen.has(t.toLowerCase())) {
        seen.add(t.toLowerCase());
        out[key].push(t);
      }
    }
    if (out[key].length > MAX_ITEMS) {
      if (strict) throw new Refused(`${key} holds more than ${MAX_ITEMS} entries`);
      out[key].length = MAX_ITEMS;
    }
  }
  const years = raw["years"];
  if (typeof years === "number" && Number.isFinite(years)) out.years = Math.min(70, Math.max(0, Math.round(years)));
  else if (strict && years !== undefined) throw new Refused("years must be a number");
  const next = raw["next"];
  if (typeof next === "string") {
    out.next = next.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim().replace(/[ \t]+/g, " ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (out.next.length > MAX_NEXT) {
      if (strict) throw new Refused(`what you want next is at most ${MAX_NEXT} characters`);
      out.next = out.next.slice(0, MAX_NEXT);
    }
  } else if (strict && next !== undefined) throw new Refused("next must be text");
  const levels = raw["levels"];
  if (Array.isArray(levels) && levels.every((x) => LEVELS.includes(x as Level))) out.levels = LEVELS.filter((l) => levels.includes(l));
  else if (strict && levels !== undefined) throw new Refused(`levels must be a list of: ${LEVELS.join(", ")}`);
  else if (Array.isArray(levels)) out.levels = LEVELS.filter((l) => levels.includes(l));
  const below = raw["belowLevel"];
  if (typeof below === "boolean") out.belowLevel = below;
  else if (strict && below !== undefined) throw new Refused("belowLevel must be true or false");
  return out;
}

type Stored = { profile: Profile; place: string; scope: string; radius: number; cv: string; cvName: string; cvStoredAt: string | null; cvReadAt: string | null; wishes: string; confirmedAt: string | null; version: number; savedAt: string | null; nightBudget: number; nightHour: number; mcpSearches: number; evidence: string; sendEmployers: number };

export function stored(db: Database): Stored | null {
  const row = db
    .query("SELECT profile, home_place AS place, scope, radius_km AS radius, cv, cv_name AS cvName, cv_stored_at AS cvStoredAt, cv_read_at AS cvReadAt, wishes, confirmed_at AS confirmedAt, profile_version AS version, profile_saved_at AS savedAt, night_budget AS nightBudget, night_hour AS nightHour, mcp_searches AS mcpSearches, cv_evidence AS evidence, send_employers AS sendEmployers FROM people ORDER BY id LIMIT 1")
    .get() as (Omit<Stored, "profile"> & { profile: string }) | null;
  if (!row) return null;
  let profile = EMPTY_PROFILE;
  try {
    profile = readProfile(JSON.parse(row.profile), false) ?? EMPTY_PROFILE;
  } catch {
    // an unreadable profile is an empty one
  }
  return { ...row, profile };
}

export type ProfileView = {
  /** True once the person has confirmed or typed a profile. Until then the page offers the first run. */
  onboarded: boolean;
  home: { place: string; scope: string; radiusKm: number; /** The gazetteer reads the place. */ readable: boolean; /** Where the home is, for the small map on this machine; null when the place is not read. It is never sent to golem. */ lat: number | null; lon: number | null };
  profile: Profile;
  /** The profile's version (0 until one is saved), when it last changed, and how many open scores were made with an older one ("old"). */
  version: { n: number; savedAt: string | null; old: number };
  cv: { name: string; chars: number; bytes: number; storedAt: string | null; readAt: string | null } | null;
  wishes: string;
  /** The night shift: how many postings golem may score a night (0 is off), the hour it starts (local time) and how many searches a day each job site is asked (0 is off). */
  night: { budget: number; hour: number; mcpSearches: number };
  /** What the CV shows as dated work: entries and skill rows, empty until the CV is read (again). The person's own lines have `edited`. */
  experience: CvEvidence;
  /** Privacy: true keeps the employers' names in what golem gets of the experience; the default removes them. */
  sendEmployers: boolean;
  /** The person's working day, for the hours a remote team shares with it: "09:00" to "17:30" in a time zone (the home's until they choose one). */
  workingDay: { start: string; end: string; timeZone: string; timeZoneIsDefault: boolean };
};

const readEvidence = (json: string): CvEvidence => {
  try {
    return json ? readCv(JSON.parse(json), false) : { entries: [], skills: [] };
  } catch {
    return { entries: [], skills: [] };
  }
};

export function profileView(db: Database): ProfileView {
  const row = stored(db);
  if (!row) return { onboarded: false, home: { place: "", scope: "near", radiusKm: NEAR_KM, readable: false, lat: null, lon: null }, profile: EMPTY_PROFILE, version: { n: 0, savedAt: null, old: 0 }, cv: null, wishes: "", night: { budget: DEFAULT_BUDGET, hour: DEFAULT_HOUR, mcpSearches: DEFAULT_SEARCHES }, experience: EMPTY_CV, sendEmployers: false, workingDay: workingDayView(db) };
  const at = readText(row.place, gazetteer()).places.find((p) => p.lat !== null && p.lon !== null);
  const old = (db.query("SELECT COUNT(*) AS n FROM matches m JOIN postings p ON p.id = m.posting WHERE m.person = ? AND m.state = 'new' AND p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = m.person) AND m.profile_version <> ?").get(PERSON, row.version) as { n: number }).n;
  // One place for skills: the rows are shown, and the plain list is their names (a list-only skill is a "basics" row).
  const one = unifySkills(row.profile.skills, readEvidence(row.evidence));
  return {
    onboarded: row.confirmedAt !== null,
    home: { place: row.place, scope: row.scope, radiusKm: row.radius, readable: at !== undefined, lat: at?.lat ?? null, lon: at?.lon ?? null },
    profile: { ...row.profile, skills: one.skills },
    version: { n: row.version, savedAt: row.savedAt, old },
    cv: row.cv ? { name: row.cvName, chars: row.cv.length, bytes: new TextEncoder().encode(row.cv).length, storedAt: row.cvStoredAt, readAt: row.cvReadAt } : null,
    wishes: row.wishes,
    night: { budget: row.nightBudget, hour: row.nightHour, mcpSearches: row.mcpSearches },
    experience: one.cv,
    sendEmployers: row.sendEmployers === 1,
    workingDay: workingDayView(db),
  };
}

/** The one person (id 1) at this step. */
export const PERSON = 1;

export function ensurePerson(db: Database): void {
  db.query("INSERT OR IGNORE INTO people (id, name) VALUES (?, '')").run(PERSON);
}

export type Saved = ProfileView & { reclassified: boolean };

/**
 * Save what the person typed or confirmed: home place, scope, radius and/or the profile. A change of
 * home, radius or wanted roles classifies all postings again. Giving a profile marks the person as set up.
 */
export function saveProfile(db: Database, body: unknown, now: Date): Saved {
  if (!isObj(body)) throw new Refused("a JSON object is needed");
  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (body["home"] !== undefined) {
    if (typeof body["home"] !== "string" || body["home"].length > 80) throw new Refused("home must be a place name of at most 80 characters");
    sets.push("home_place = ?");
    args.push(body["home"].trim());
  }
  if (body["scope"] !== undefined) {
    if (!isScope(body["scope"])) throw new Refused(`scope must be one of ${SCOPES.join(", ")}`);
    sets.push("scope = ?");
    args.push(body["scope"]);
  }
  if (body["radiusKm"] !== undefined) {
    const r = body["radiusKm"];
    if (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r > 300) throw new Refused("radiusKm must be a whole number from 1 to 300");
    sets.push("radius_km = ?");
    args.push(r);
  }
  if (body["nightBudget"] !== undefined) {
    const n = body["nightBudget"];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_BUDGET) throw new Refused(`the night's budget is a whole number from 0 to ${MAX_BUDGET}`);
    sets.push("night_budget = ?");
    args.push(n);
  }
  if (body["mcpSearches"] !== undefined) {
    const n = body["mcpSearches"];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_SEARCHES) throw new Refused(`the searches a day on each job site are a whole number from 0 to ${MAX_SEARCHES}`);
    sets.push("mcp_searches = ?");
    args.push(n);
  }
  if (body["nightHour"] !== undefined) {
    const h = body["nightHour"];
    if (typeof h !== "number" || !Number.isInteger(h) || h < 0 || h > 23) throw new Refused("the night shift starts at a whole hour from 0 to 23");
    sets.push("night_hour = ?");
    args.push(h);
  }
  if (body["sendEmployers"] !== undefined) {
    if (typeof body["sendEmployers"] !== "boolean") throw new Refused("sendEmployers must be true or false");
    sets.push("send_employers = ?");
    args.push(body["sendEmployers"] ? 1 : 0);
  }
  const day = workingDaySets(db, body["workingDay"]);
  sets.push(...day.sets);
  args.push(...day.args);
  // The profile and the CV's skill rows are one list: the profile's `skills` are the rows' names, and a name without a row gets one.
  const given = body["profile"] !== undefined ? readProfile(body["profile"], true) : null;
  const givenCv = body["experience"] !== undefined ? readCv(body["experience"], true) : null;
  if (given || givenCv) {
    const before = stored(db);
    const was = storedCv(db);
    const one = unifySkills((given ?? before?.profile ?? EMPTY_PROFILE).skills, givenCv ?? was, given !== null && givenCv === null);
    const profile: Profile = { ...(given ?? before?.profile ?? EMPTY_PROFILE), skills: one.skills };
    if (givenCv || JSON.stringify(one.cv) !== JSON.stringify(was)) {
      sets.push("cv_evidence = ?");
      args.push(JSON.stringify(one.cv));
    }
    // A changed profile is a new version: scores made against an older one are marked stale.
    // The skill rows (depth, last year) are part of what golem is sent, so a change in them counts too.
    const rows = (c: CvEvidence): string => JSON.stringify(c.skills.map((r) => [r.name, r.depth, r.last]));
    const changed = !before || JSON.stringify(before.profile) !== JSON.stringify(profile) || rows(was) !== rows(one.cv);
    if (given || changed) {
      sets.push("profile = ?");
      args.push(JSON.stringify(profile));
    }
    if (given) {
      sets.push("confirmed_at = COALESCE(confirmed_at, ?)");
      args.push(now.toISOString());
    }
    if (changed) sets.push("profile_version = profile_version + 1", "profile_saved_at = ?");
    if (changed) args.push(now.toISOString());
  }
  ensurePerson(db);
  if (sets.length) db.query(`UPDATE people SET ${sets.join(", ")} WHERE id = ?`).run(...args, PERSON);
  const reclassified = syncHome(db, resolveHome(db));
  return { ...profileView(db), reclassified };
}
