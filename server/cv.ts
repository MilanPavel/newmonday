import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { PERSON } from "./profile.ts";

/**
 * What the CV shows, as dated work (22.25.1): the experience entries golem reads from it, and the skill
 * rows derived from them. Both live beside the profile, not in it: reading the CV again refreshes them,
 * and a line the person has edited or added (`edited`) is theirs and survives every re-read.
 */
export const KINDS = ["hands-on", "lead", "management", "research"] as const;
export type Kind = (typeof KINDS)[number];
export const DEPTHS = ["daily", "worked", "basics"] as const;
export type Depth = (typeof DEPTHS)[number];

/** `to` is null while the work goes on. `employer` may be empty. */
export type Entry = { what: string; employer: string; tech: string[]; from: number; to: number | null; kind: Kind; edited: boolean };
/** `last` is the last year the skill was used, null when the CV does not say. */
export type SkillRow = { name: string; depth: Depth; last: number | null; edited: boolean };
/** `hidden` holds the CV-read lines the person removed: not shown, not sent to the model, and not brought back by a re-read. */
export type CvEvidence = { entries: Entry[]; skills: SkillRow[]; hidden?: { entries: Entry[]; skills: SkillRow[] } };

export const EMPTY_CV: CvEvidence = Object.freeze({ entries: [], skills: [] }) as CvEvidence;
export const MAX_ENTRIES = 60;
const MAX_SKILLS = 200;
const MAX_TEXT = 300;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneLine = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const year = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1950 && v <= 2100 ? v : null);

/** The entries from untrusted JSON. Strict (the person's save) refuses what is wrong; otherwise (golem's answer) it drops it. Snake or camel names are both read. */
export function readEntries(raw: unknown, strict: boolean): Entry[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    if (strict) throw new Refused("the experience must be a list");
    return [];
  }
  if (strict && raw.length > MAX_ENTRIES) throw new Refused(`the experience holds more than ${MAX_ENTRIES} entries`);
  const out: Entry[] = [];
  for (const r of raw.slice(0, MAX_ENTRIES)) {
    const bad = (why: string): void => {
      if (strict) throw new Refused(`an experience entry ${why}`);
    };
    if (!isObj(r)) {
      bad("must be an object");
      continue;
    }
    const what = oneLine(r["what"], MAX_TEXT);
    const from = year(r["from"] ?? r["from_year"]);
    const toRaw = r["to"] ?? r["to_year"] ?? null;
    const to = toRaw === null ? null : year(toRaw);
    const kind = KINDS.find((k) => k === r["kind"]);
    if (!what || from === null || (toRaw !== null && to === null) || (to !== null && to < from) || !kind) {
      bad("needs what was done, a first year, a last year not before it (or none), and a kind of work");
      continue;
    }
    const tech: string[] = [];
    for (const t of Array.isArray(r["tech"]) ? r["tech"] : []) {
      const x = oneLine(t, 60);
      if (x && !tech.some((y) => y.toLowerCase() === x.toLowerCase())) tech.push(x);
    }
    out.push({ what, employer: oneLine(r["employer"], 120), tech: tech.slice(0, 30), from, to, kind, edited: r["edited"] === true });
  }
  return out;
}

export function readSkillRows(raw: unknown, strict: boolean): SkillRow[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    if (strict) throw new Refused("the skill rows must be a list");
    return [];
  }
  if (strict && raw.length > MAX_SKILLS) throw new Refused(`the skill rows hold more than ${MAX_SKILLS} lines`);
  const seen = new Set<string>();
  const out: SkillRow[] = [];
  for (const r of raw.slice(0, MAX_SKILLS)) {
    const name = isObj(r) ? oneLine(r["name"], 80) : "";
    const depth = isObj(r) ? DEPTHS.find((d) => d === r["depth"]) : undefined;
    const last = isObj(r) ? year(r["last"]) : null;
    if (!name || !depth || (isObj(r) && r["last"] !== null && r["last"] !== undefined && last === null)) {
      if (strict) throw new Refused("a skill row needs a name, a depth (daily, worked or basics) and a last year or none");
      continue;
    }
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, depth, last, edited: isObj(r) && r["edited"] === true });
  }
  return out;
}

export function readCv(raw: unknown, strict: boolean): CvEvidence {
  if (!isObj(raw)) {
    if (strict && raw !== undefined && raw !== null) throw new Refused("the experience must be an object");
    return { entries: [], skills: [] };
  }
  const out: CvEvidence = { entries: readEntries(raw["entries"], strict), skills: readSkillRows(raw["skills"], strict) };
  const h = raw["hidden"];
  if (isObj(h)) {
    const hidden = { entries: readEntries(h["entries"], strict), skills: readSkillRows(h["skills"], strict) };
    if (hidden.entries.length || hidden.skills.length) out.hidden = hidden;
  }
  return out;
}

/** How much of an entry's years count as daily work: building and research fully, leading half, managing a quarter. */
const WEIGHT: Record<Kind, number> = { "hands-on": 1, research: 1, lead: 0.5, management: 0.25 };

/**
 * The skill rows the entries show. A skill's depth comes from the years of its entries, weighted by the kind
 * of work: 3 or more is daily work, 1 or more worked with, less is basics. Its last year is the latest end of
 * those entries (this year when one goes on). A skill the profile lists that no entry names is basics, last year unknown.
 */
export function deriveSkills(entries: Entry[], listed: string[], thisYear: number): SkillRow[] {
  const by = new Map<string, { name: string; years: number; last: number }>();
  for (const e of entries) {
    const end = e.to ?? thisYear;
    const span = Math.max(1, end - e.from + 1);
    for (const t of e.tech) {
      const k = t.toLowerCase();
      const cur = by.get(k) ?? { name: t, years: 0, last: 0 };
      cur.years += span * WEIGHT[e.kind];
      cur.last = Math.max(cur.last, end);
      by.set(k, cur);
    }
  }
  const rows: SkillRow[] = [...by.values()].map((s) => ({ name: s.name, depth: s.years >= 3 ? "daily" : s.years >= 1 ? "worked" : "basics", last: s.last, edited: false }));
  for (const name of listed) if (!by.has(name.toLowerCase())) rows.push({ name, depth: "basics", last: null, edited: false });
  const order: Record<Depth, number> = { daily: 0, worked: 1, basics: 2 };
  return rows.sort((a, b) => order[a.depth] - order[b.depth] || (b.last ?? 0) - (a.last ?? 0) || a.name.localeCompare(b.name));
}

/**
 * One place for skills (22.25.2): the rows are the truth, the profile's plain list is their names. A skill that is only in the
 * list (typed by hand, or read without dated work) becomes a row with depth "basics" and no year, as the person's own line,
 * unless they removed it (it is in `hidden`). Returns the rows and the names, in the rows' order.
 */
export function unifySkills(listed: string[], cv: CvEvidence, listWins = false): { skills: string[]; cv: CvEvidence } {
  const has = (rows: SkillRow[], n: string): boolean => rows.some((r) => r.name.toLowerCase() === n.toLowerCase());
  if (listWins) {
    // Only the plain list was given (an older client, or the API): a row it no longer names is removed, and one read from the CV stays hidden.
    const gone = cv.skills.filter((r) => !has(listed.map((name) => ({ name }) as SkillRow), r.name));
    if (gone.length) {
      const hid = cv.hidden ?? { entries: [], skills: [] };
      cv = { ...cv, skills: cv.skills.filter((r) => !gone.includes(r)), hidden: { entries: hid.entries, skills: [...hid.skills, ...gone.filter((r) => !r.edited)] } };
    }
  }
  const rows = [...cv.skills];
  for (const name of listed) if (name.trim() && !has(rows, name) && !has(cv.hidden?.skills ?? [], name) && rows.length < MAX_SKILLS) rows.push({ name, depth: "basics", last: null, edited: true });
  return { skills: rows.map((r) => r.name), cv: rows.length === cv.skills.length ? cv : { ...cv, skills: rows } };
}

const sameEntry = (a: Entry, b: Entry): boolean => a.from === b.from && ((a.employer !== "" && a.employer.toLowerCase() === b.employer.toLowerCase()) || a.what.toLowerCase() === b.what.toLowerCase());

/**
 * A new reading of the CV against what is stored. The person's lines (edited or added) stay as they are and
 * win over the same line read again; every other line is replaced by what was read now.
 */
export function mergeRead(read: CvEvidence, mine: CvEvidence): CvEvidence {
  const keptEntries = mine.entries.filter((e) => e.edited);
  const keptSkills = mine.skills.filter((s) => s.edited);
  const hid = mine.hidden ?? { entries: [], skills: [] };
  read = {
    entries: read.entries.filter((e) => !hid.entries.some((h) => sameEntry(h, e))),
    skills: read.skills.filter((s) => !hid.skills.some((h) => h.name.toLowerCase() === s.name.toLowerCase())),
  };
  const entries = [...keptEntries, ...read.entries.filter((e) => !keptEntries.some((k) => sameEntry(k, e)))].sort((a, b) => b.from - a.from || (b.to ?? 9999) - (a.to ?? 9999));
  const skills = [...keptSkills, ...read.skills.filter((s) => !keptSkills.some((k) => k.name.toLowerCase() === s.name.toLowerCase()))];
  return { entries: entries.slice(0, MAX_ENTRIES), skills: skills.slice(0, MAX_SKILLS), ...(mine.hidden ? { hidden: mine.hidden } : {}) };
}

/** From golem's answer: the entries it read and the skill rows they give, with the profile's skill list as the floor. */
export function evidenceFromRead(rawEntries: unknown, listed: string[], thisYear: number): CvEvidence {
  const entries = readEntries(rawEntries, false);
  // Without dated entries a skill list would be all "basics", which says nothing: no rows then.
  return { entries, skills: entries.length ? deriveSkills(entries, listed, thisYear) : [] };
}

export function storedCv(db: Database): CvEvidence {
  const row = db.query("SELECT cv_evidence AS e FROM people WHERE id = ?").get(PERSON) as { e: string } | null;
  if (!row?.e) return { entries: [], skills: [] };
  try {
    return readCv(JSON.parse(row.e), false);
  } catch {
    return { entries: [], skills: [] };
  }
}

export function keepsEmployers(db: Database): boolean {
  return ((db.query("SELECT send_employers AS s FROM people WHERE id = ?").get(PERSON) as { s: number } | null)?.s ?? 0) === 1;
}
