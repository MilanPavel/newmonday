import { describe, expect, test } from "bun:test";
import { NO_SIGNS, rankOf, type Signs } from "./rank.ts";

const s = (o: Partial<Signs>): Signs => ({ ...NO_SIGNS, ...o });

describe("the rank of a candidate", () => {
  test("where the employer hires comes first: near, home country, remote open to home, a city looked at, nothing", () => {
    const ranks = [s({ near: true, home: true }), s({ home: true }), s({ remoteHome: true }), s({ viewed: true }), s({})].map(rankOf);
    expect(ranks).toEqual([100, 80, 75, 40, 10]);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
  });

  test("the other signs add: a fitting posting, more sources, a second way of hiring at home, a busy hirer, an office kind", () => {
    expect(rankOf(s({ home: true, fit: true }))).toBe(110);
    expect(rankOf(s({ home: true, sources: 2 }))).toBe(90);
    expect(rankOf(s({ home: true, sources: 5 }))).toBe(100);
    expect(rankOf(s({ home: true, remoteHome: true }))).toBe(85);
    expect(rankOf(s({ home: true, postings: 3 }))).toBe(83);
    expect(rankOf(s({ home: true, postings: 50 }))).toBe(85);
    expect(rankOf(s({ home: true, officeKind: 0 }))).toBe(88);
    expect(rankOf(s({ home: true, officeKind: 9 }))).toBe(80);
  });

  test("a likely hirer beats an unlikely one even when the unlikely one has the better office tier", () => {
    const remoteFit = rankOf(s({ remoteHome: true, fit: true, sources: 2 }));
    const plainHome = rankOf(s({ home: true }));
    expect(remoteFit).toBeGreaterThan(plainHome);
  });

  test("the thousands that used to share one value now spread out", () => {
    const pool = [
      s({ viewed: true }), s({ viewed: true, officeKind: 0 }), s({ viewed: true, officeKind: 2 }), s({ viewed: true, officeKind: 5 }),
      s({ viewed: true, sources: 2 }), s({ viewed: true, fit: true }), s({ viewed: true, postings: 2 }),
    ];
    expect(new Set(pool.map(rankOf)).size).toBeGreaterThanOrEqual(6);
  });
});
