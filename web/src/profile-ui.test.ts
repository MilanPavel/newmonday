import { describe, expect, test } from "vitest";
import type { Level } from "./api.ts";
import { changesOf, savingDoes } from "./profile.tsx";
import { bytesOf, firstSentence, kmBetween, nextRun, reading } from "./profile-ui.tsx";

const P = { roles: ["Data Engineer", "Analytics Engineer"], skills: ["SQL", "Python", "dbt", "Airflow"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call", "travel"], next: "Hands-on data work in a small team. No pure management.", levels: ["hands-on senior", "lead"] as Level[], belowLevel: true };
const ROWS = [
  { name: "SQL", depth: "daily" },
  { name: "Python", depth: "daily" },
  { name: "dbt", depth: "worked" },
  { name: "Airflow", depth: "basics" },
];
const text = (p: typeof P, rows = ROWS) => reading(p, rows).map((s) => s.text).join("");

describe("golem's reading", () => {
  test("is built from the roles, level, daily skills, what is wanted next and the languages, without the years", () => {
    expect(text(P)).toBe("Looking for Data Engineer or Analytics Engineer roles at hands-on senior or lead level. Works daily with SQL and Python. Wants next: Hands-on data work in a small team. Wishes: remote. Speaks English. Not: on-call and travel.");
    expect(text(P)).not.toMatch(/year/);
    expect(reading(P, ROWS).filter((s) => s.b).map((s) => s.text)).toEqual(["Data Engineer", "Analytics Engineer", "hands-on senior", "lead", "SQL", "Python", "Hands-on data work in a small team", "remote", "English", "on-call", "travel"]);
  });
  test("copes with gaps", () => {
    expect(text({ ...P, roles: [], skills: [], languages: [], wishes: [], avoid: [], next: "", levels: [] }, [])).toBe("");
    expect(text({ ...P, roles: [], levels: ["manager"], languages: [], wishes: [], avoid: [], next: "" })).toBe("Level: manager. Works daily with SQL and Python.");
    // without rows the plain list is all there is to read
    expect(text({ ...P, levels: [], next: "", wishes: [], languages: [], avoid: [] }, [])).toBe("Looking for Data Engineer or Analytics Engineer roles. Skills: SQL, Python and dbt.");
    // no daily work: nothing is claimed about it
    expect(text({ ...P, levels: [], next: "", wishes: [], languages: [], avoid: [] }, [{ name: "SQL", depth: "worked" }])).toBe("Looking for Data Engineer or Analytics Engineer roles.");
  });
  test("takes the first sentence of the text about the next step", () => {
    expect(firstSentence("Build AI products. No management!")).toBe("Build AI products");
    expect(firstSentence("  one line only  ")).toBe("one line only");
    expect(firstSentence("First line\nSecond line. Third.")).toBe("First line");
    expect(firstSentence("")).toBe("");
  });
});

describe("the save bar's words", () => {
  const base = { profile: P, home: "Brno, Czechia", scope: "near" as const, radius: 30, hour: 2, budget: 20, searches: 6, experience: { entries: [], skills: [] }, sendEmployers: false, day: { start: "09:00", end: "17:30", zone: "" } };
  test("counts each changed field once", () => {
    expect(changesOf(base, base)).toEqual([]);
    expect(changesOf({ ...base, profile: { ...P, skills: [] }, radius: 40, hour: 3 }, base)).toEqual(["skills", "radius", "hour"]);
    expect(changesOf({ ...base, profile: { ...P, next: "Something else.", levels: ["manager"], belowLevel: false } }, base)).toEqual(["next", "levels", "belowLevel"]);
    // a skill row's depth is a change of the skills, not of the CV lines
    expect(changesOf({ ...base, experience: { entries: [], skills: [{ name: "SQL", depth: "basics", last: null, edited: true }] } }, base)).toEqual(["skills"]);
  });
  test("counts the CV lines and the employer switch as changes that leave the profile's version alone", () => {
    const line = { what: "Built the API", employer: "Birchfield", tech: ["Python"], from: 2019, to: null, kind: "hands-on" as const, edited: true };
    expect(changesOf({ ...base, experience: { entries: [line], skills: [] } }, base)).toEqual(["experience"]);
    expect(changesOf({ ...base, sendEmployers: true }, base)).toEqual(["employers"]);
    expect(changesOf({ ...base, day: { start: "08:00", end: "17:30", zone: "" } }, base)).toEqual(["day"]);
    expect(savingDoes(["day"])).toBe("saving changes the hours you share with remote teams");
    expect(savingDoes(["experience", "employers"])).toBe("saving keeps your CV lines and privacy choice");
  });
  test("says what saving does", () => {
    expect(savingDoes(["skills"])).toBe("saving marks older scores “old”");
    expect(savingDoes(["next", "levels", "belowLevel"])).toBe("saving marks older scores “old”");
    expect(savingDoes(["radius"])).toBe("saving sorts every posting again");
    expect(savingDoes(["roles", "radius"])).toBe("saving sorts every posting again and marks older scores “old”");
    expect(savingDoes(["scope", "budget"])).toBe("saving sets the next night shift and changes the default look");
  });
});

describe("small helpers", () => {
  test("sizes, distances and the next night", () => {
    expect(bytesOf(3100)).toBe("3.1 kB");
    expect(bytesOf(14_200_000)).toBe("14.2 MB");
    expect(kmBetween(49.1951, 16.6068, 50.0755, 14.4378)).toBeCloseTo(184.5, -1);
    const now = new Date(2026, 11, 1, 10, 0);
    expect(nextRun(23, now)).toBe("today at 23:00");
    expect(nextRun(2, now)).toBe("tomorrow at 02:00");
  });
});
