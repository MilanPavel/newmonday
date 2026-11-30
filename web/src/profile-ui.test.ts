import { describe, expect, test } from "vitest";
import { changesOf, savingDoes } from "./profile.tsx";
import { bytesOf, kmBetween, nextRun, reading } from "./profile-ui.tsx";

const P = { roles: ["Data Engineer", "Analytics Engineer"], skills: ["SQL", "Python", "dbt", "Airflow"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call", "travel"] };
const text = (p: typeof P) => reading(p).map((s) => s.text).join("");

describe("golem's reading", () => {
  test("is built from the fields in the pattern", () => {
    expect(text(P)).toBe("Data Engineer with 9 years of work, mostly SQL, Python and dbt. Looking for Data Engineer or Analytics Engineer roles: remote. Speaks English. Not: on-call, travel.");
    expect(reading(P).filter((s) => s.b).map((s) => s.text)).toEqual(["Data Engineer", "9 years", "SQL, Python and dbt", "Data Engineer", "Analytics Engineer", "remote", "English", "on-call", "travel"]);
  });
  test("copes with gaps", () => {
    expect(text({ roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] })).toBe("");
    expect(text({ ...P, roles: [], languages: [], wishes: [], avoid: [] })).toBe("Someone with 9 years of work, mostly SQL, Python and dbt.");
    expect(text({ ...P, roles: ["Backend Developer"], years: 1, skills: [], wishes: [], languages: [], avoid: [] })).toBe("Backend Developer with 1 year of work. Looking for Backend Developer roles.");
  });
});

describe("the save bar's words", () => {
  const base = { profile: P, home: "Brno, Czechia", scope: "near" as const, radius: 30, hour: 2, budget: 20, searches: 6, experience: { entries: [], skills: [] }, sendEmployers: false };
  test("counts each changed field once", () => {
    expect(changesOf(base, base)).toEqual([]);
    expect(changesOf({ ...base, profile: { ...P, skills: [] }, radius: 40, hour: 3 }, base)).toEqual(["skills", "radius", "hour"]);
  });
  test("counts the CV lines and the employer switch as changes that leave the profile's version alone", () => {
    const line = { what: "Built the API", employer: "Birchfield", tech: ["Python"], from: 2019, to: null, kind: "hands-on" as const, edited: true };
    expect(changesOf({ ...base, experience: { entries: [line], skills: [] } }, base)).toEqual(["experience"]);
    expect(changesOf({ ...base, sendEmployers: true }, base)).toEqual(["employers"]);
    expect(savingDoes(["experience", "employers"])).toBe("saving keeps your CV lines and privacy choice");
  });
  test("says what saving does", () => {
    expect(savingDoes(["skills"])).toBe("saving marks older scores “old”");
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
