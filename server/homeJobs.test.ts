import { describe, expect, test } from "bun:test";
// mcp.ts first: the server files import each other in a ring that only loads from there.
import "./mcp.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import { resolveHome } from "./feeds/home.ts";
import type { FeedPosting } from "./feeds/types.ts";
import { countHome } from "./homeJobs.ts";
import { openDb } from "./db.ts";

// Made-up boards: a person at home in Prague, Czechia, who looks for data work.
const db = openDb(":memory:");
ensurePerson(db);
saveProfile(db, { home: "Prague, Czechia", scope: "country", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, new Date(2026, 11, 10));
const person = resolveHome(db);

let n = 0;
const job = (title: string, place: string, o: { remote?: boolean | null; text?: string; ccHint?: string } = {}): FeedPosting => ({
  feed: "ashby", feedId: `j${++n}`, company: "Madeup", title, url: `https://jobs.example.test/${n}`, postedAt: "2026-12-09",
  place: { text: place, remote: o.remote ?? null, ...(o.ccHint ? { ccHint: o.ccHint } : {}) }, text: o.text ?? "",
});
const count = (...ps: FeedPosting[]) => countHome(ps, person);

describe("jobs that can be done from home", () => {
  test("a first location abroad and an extra location at home: it counts", () => {
    expect(count(job("Data Engineer", "Berlin, Germany; Prague, Czechia", { remote: false }))).toEqual({ inCountry: 1, fit: 1 });
    expect(count(job("Office Manager", "Berlin, Germany; Brno, Czechia", { remote: false }))).toEqual({ inCountry: 1, fit: 0 });
    expect(count(job("Data Engineer", "Berlin, Germany; Paris, France", { remote: false }))).toEqual({ inCountry: 0, fit: 0 });
  });

  test("remote, and the hiring area includes home: the country, worldwide, or the home region", () => {
    expect(count(job("Data Engineer", "Remote, Czechia", { remote: true })).inCountry).toBe(1);
    expect(count(job("Data Engineer", "Remote", { remote: true, text: "We hire worldwide." })).inCountry).toBe(1);
    expect(count(job("Data Engineer", "Remote", { remote: true, text: "Candidates based in the EU or UK." })).inCountry).toBe(1);
    // A remote job at a desk in Austin, with an extra location at home.
    expect(count(job("Data Engineer", "Austin, United States; Prague, Czechia", { remote: true })).inCountry).toBe(1);
    expect(count(job("Data Engineer", "Remote", { remote: true, text: "We are hiring in Czechia and Slovakia." }))).toEqual({ inCountry: 1, fit: 1 });
  });

  test("remote for another country only does not count, and a remote job that says nothing does not either", () => {
    expect(count(job("Data Engineer", "Remote (US only)", { remote: true })).inCountry).toBe(0);
    expect(count(job("Data Engineer", "Remote", { remote: true, text: "This role is open to candidates in the United States only." })).inCountry).toBe(0);
    expect(count(job("Data Engineer", "Remote", { remote: true, text: "Join us." })).inCountry).toBe(0);
    expect(count(job("Data Engineer", "Remote", { remote: true, ccHint: "US" })).inCountry).toBe(0);
  });

  test("a hybrid job is where its office is", () => {
    expect(count(job("Data Engineer", "Prague, Czechia (hybrid)", { remote: null })).inCountry).toBe(1);
    expect(count(job("Data Engineer", "Berlin, Germany (hybrid)", { remote: null, text: "Open to candidates anywhere in the world." })).inCountry).toBe(0);
  });

  test("a mixed board adds them up", () => {
    const r = count(
      job("Data Engineer", "Berlin, Germany; Prague, Czechia", { remote: false }),
      job("Data Engineer", "Remote", { remote: true, text: "worldwide" }),
      job("Sales Lead", "Remote", { remote: true, text: "worldwide" }),
      job("Data Engineer", "Remote (US only)", { remote: true }),
      job("Data Engineer", "Berlin, Germany", { remote: false }),
    );
    expect(r).toEqual({ inCountry: 3, fit: 2 });
  });
});
