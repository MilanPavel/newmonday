/* eslint-disable @typescript-eslint/no-explicit-any -- stored rows and golem answers are checked field by field */
import { describe, expect, test } from "bun:test";
import { openDb } from "./db.ts";
import { POINTS, readJudged, scoringProfile } from "./judging.ts";
import { candidates, matchDetail, listMatches } from "./matches.ts";
import { PERSON } from "./profile.ts";
import { readScore, saveMatch } from "./scoring.ts";

// Invented people, employers and postings only: this repository is public.
const NOW = new Date("2026-12-01T09:00:00Z");

const judgment = (fit: string, extra: Record<string, unknown> = {}) => ({ fit, note: "One sentence.", evidence: "", value: 1, weight: 20, relation: "", never_hit: false, ...extra });
const GOLEM = {
  score: 74,
  verdict: "strong",
  reasons: ["Python in production: skills: python, daily work"],
  gaps: ["Vector databases: not shown"],
  requirements: [
    { text: "Python in production", must: true, status: "met", basis: "profile", evidence: "skills: python, daily work", last_year: null, value: 1, old: false },
    { text: "Vector databases", must: true, status: "not_shown", basis: "none", evidence: "", last_year: null, value: 0.35, old: false },
  ],
  judgments: {
    must_haves: judgment("partly", { weight: 35, value: 0.68 }),
    kind_of_work: judgment("yes"),
    level: judgment("yes", { weight: 15, relation: "role_below" }),
    place_mode: judgment("yes", { weight: 15 }),
    wishes: judgment("partly", { weight: 15, value: 0.6, never_hit: true }),
  },
  notes: ["The role is below your level. Noted, not counted against it."],
  method: "judged",
};

function setup(profile: object = {}) {
  const db = openDb(":memory:");
  db.query("INSERT INTO people (id, name, profile, confirmed_at, home_place, profile_version) VALUES (?, '', ?, '2026-11-01', 'Brno, Czechia', 1)").run(PERSON, JSON.stringify({ roles: ["backend developer"], skills: ["python"], years: 28, languages: ["english"], wishes: ["small team"], avoid: ["on-call"], ...profile }));
  return db;
}

function seedPosting(db: ReturnType<typeof openDb>, title = "Python developer"): number {
  const r = db
    .query(
      `INSERT INTO postings (feed, feed_id, source, company, title, url, posted_at, place_label, scope_class, prescore, text, first_seen, last_seen)
       VALUES ('remotive', ?, '', 'Example Co', ?, ?, '2026-11-28', 'Brno', 'near', 88, 'x', '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z')`,
    )
    .run(title.toLowerCase(), title, `https://jobs.example.test/${title.toLowerCase().replace(/ /g, "-")}`);
  return Number(r.lastInsertRowid);
}

describe("readScore", () => {
  test("reads the five judgments and the requirements golem gives", () => {
    const s = readScore(GOLEM)!;
    expect(s.score).toBe(74);
    expect(s.judged).not.toBeNull();
    expect(Object.keys(s.judged!.judgments)).toEqual([...POINTS]);
    expect(s.judged!.requirements.map((r) => r.status)).toEqual(["met", "not_shown"]);
    expect(s.judged!.judgments.wishes).toMatchObject({ fit: "partly", never_hit: true });
    expect(s.judged!.judgments.level.relation).toBe("role_below");
    expect(s.judged!.notes).toHaveLength(1);
    expect(s.reasons).toEqual(["Python in production: skills: python, daily work"]);
  });

  test("an answer of the old kind is a score without judgments", () => {
    expect(readScore({ score: 80, reasons: ["a"], gaps: [], verdict: "strong" })!.judged).toBeNull();
  });

  test("a judgment outside the scale, or a missing one, makes the judgments unusable, not the score", () => {
    const bad = { ...GOLEM, judgments: { ...GOLEM.judgments, level: judgment("excellent") } };
    expect(readScore(bad)).toMatchObject({ score: 74, judged: null });
    const four: Record<string, unknown> = { ...GOLEM.judgments };
    delete four["wishes"];
    expect(readScore({ ...GOLEM, judgments: four })!.judged).toBeNull();
  });

  test("a requirement with an unknown status is left out", () => {
    const j = readJudged({ ...GOLEM, requirements: [...GOLEM.requirements, { text: "x", status: "maybe", basis: "cv" }] })!;
    expect(j.requirements).toHaveLength(2);
  });
});

describe("how a match is stored and read", () => {
  test("a new score keeps its judgments and is marked new; a match saved before stays old", () => {
    const db = setup();
    const a = seedPosting(db, "Python developer");
    const b = seedPosting(db, "Java developer");
    saveMatch(db, b, { score: 60, verdict: "maybe", reasons: ["old reason"], gaps: [] }, 1, true, "run_0", NOW);
    saveMatch(db, a, readScore(GOLEM)!, 1, true, "run_1", NOW);
    const fresh = matchDetail(db, a, NOW);
    expect(fresh.scoring).toBe("new");
    expect(fresh.judged?.judgments.must_haves.fit).toBe("partly");
    expect(fresh.reasons).toEqual(["Python in production: skills: python, daily work"]);
    expect(fresh.gaps).toEqual(["Vector databases: not shown"]);
    const old = matchDetail(db, b, NOW);
    expect(old.scoring).toBe("old");
    expect(old.judged).toBeNull();
    expect(listMatches(db, { scope: "anywhere", verdict: null, dismissed: false }, NOW).matches.map((m) => [m.posting, m.scoring])).toEqual([[a, "new"], [b, "old"]]);
  });

  test("a migrated match is old, and is scored again only when asked for", () => {
    const db = setup();
    const id = seedPosting(db);
    db.query("INSERT INTO matches (person, posting, score, verdict, reasons, gaps, profile_version, had_text, run, scored_at) VALUES (1, ?, 50, 'maybe', '[]', '[]', 1, 1, 'r', '2026-11-30T00:00:00Z')").run(id);
    expect(matchDetail(db, id, NOW).scoring).toBe("old");
    expect(candidates(db, { scope: "anywhere", limit: 10 })).toEqual([]);
    expect(candidates(db, { scope: "anywhere", limit: 1, only: id }).map((c) => c.id)).toEqual([id]);
    saveMatch(db, id, readScore(GOLEM)!, 1, true, "run_2", NOW);
    expect(candidates(db, { scope: "anywhere", limit: 1, only: id })).toEqual([]);
  });
});

describe("what the scoring call is sent", () => {
  const CV = { entries: [{ what: "Built the booking API for Birchfield Example s.r.o.", employer: "Birchfield Example s.r.o.", tech: ["Python"], from: 2019, to: null, kind: "hands-on", edited: false }], skills: [{ name: "Python", depth: "daily", last: 2026, edited: false }] };

  test("the stated profile first, then the dated CV, never the years of work or the employer", () => {
    const db = setup({ next: "Hands-on work on AI products. Write to ana@example.org", levels: ["hands-on senior"], belowLevel: false });
    db.query("UPDATE people SET cv_evidence = ? WHERE id = 1").run(JSON.stringify(CV));
    const sent = scoringProfile(db);
    expect(Object.keys(sent).sort()).toEqual(["avoid", "below_level", "cv", "languages", "levels", "next", "roles", "skills", "wishes"]);
    expect(sent["below_level"]).toBe(false);
    expect(sent["levels"]).toEqual(["hands-on senior"]);
    expect(sent["next"]).toBe("Hands-on work on AI products. Write to [removed]");
    const wire = JSON.stringify(sent);
    expect(wire).not.toMatch(/Birchfield|28|Brno|ana@example/);
    expect(wire).toContain("[employer]");
    expect((sent["cv"] as any).skills[0]).toEqual({ name: "Python", depth: "daily", last: 2026 });
  });

  test("cv is sent only when it says more than the plain skills: dated work, a depth above basics, or a last year", () => {
    const row = (depth: string, last: number | null) => ({ entries: [], skills: [{ name: "SQL", depth, last, edited: true }] });
    const sentWith = (cv: unknown) => {
      const db = setup();
      db.query("UPDATE people SET cv_evidence = ? WHERE id = 1").run(JSON.stringify(cv));
      return scoringProfile(db);
    };
    expect("cv" in sentWith(row("basics", null))).toBe(false); // typed by hand
    expect("cv" in sentWith(row("worked", null))).toBe(true);
    expect("cv" in sentWith(row("basics", 2019))).toBe(true);
    expect("cv" in sentWith(CV)).toBe(true);
    expect("cv" in sentWith({ entries: [], skills: [] })).toBe(false);
  });

  test("a profile without the new fields sends no next text and no level, and shows roles below the level", () => {
    const db = setup();
    const sent = scoringProfile(db);
    expect(Object.keys(sent).sort()).toEqual(["avoid", "below_level", "languages", "roles", "skills", "wishes"]);
    expect(sent["below_level"]).toBe(true);
  });
});
