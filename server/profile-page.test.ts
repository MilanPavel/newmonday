/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { funnels } from "./feeds/pipeline.ts";
import { MIGRATIONS } from "./migrations.ts";
import { cvFor, secretsOf } from "./privacy.ts";
import { PERSON, readProfile } from "./profile.ts";
import { profilePayload } from "./scoring.ts";
import { VERSION } from "./version.ts";

const NOW = new Date("2026-12-01T09:00:00Z");
const CITY = { brno: { city: "Brno", cc: "CZ", lat: 49.1951, lon: 16.6068 }, blansko: { city: "Blansko", cc: "CZ", lat: 49.3631, lon: 16.6449 }, prague: { city: "Prague", cc: "CZ", lat: 50.0755, lon: 14.4378 }, vienna: { city: "Vienna", cc: "AT", lat: 48.2082, lon: 16.3738 }, berlin: { city: "Berlin", cc: "DE", lat: 52.52, lon: 13.405 } };

let n = 0;
function post(db: Database, title: string, where: keyof typeof CITY | null, o: { owner?: number; closed?: boolean } = {}): number {
  n += 1;
  const places = where ? [CITY[where]] : [];
  return Number(
    db
      .query(`INSERT INTO postings (feed, feed_id, source, company, title, url, place_raw, places, remote, place_label, scope_class, prescore, dedup_key, first_seen, last_seen, closed_at, owner) VALUES ('greenhouse', ?, '', ?, ?, ?, ?, ?, NULL, '', 'unk', 0, ?, ?, ?, ?, ?)`)
      .run(`p${n}`, `Company ${n}`, title, `https://jobs.example.test/${n}`, where ? CITY[where].city : "", JSON.stringify(places), `k${n}`, NOW.toISOString(), NOW.toISOString(), o.closed ? NOW.toISOString() : null, o.owner ?? null).lastInsertRowid,
  );
}

function setup() {
  const db = openDb(":memory:");
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
  const call = (method: string, path: string, body?: unknown) => app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    return { status: res.status, body: (await res.json()) as any };
  };
  return { db, call, json };
}

const PROFILE = { roles: ["Data Engineer"], skills: ["SQL", "Python"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call"] };

/** A person in Brno, a spread of invented postings and two own searches. */
function seeded() {
  const s = setup();
  post(s.db, "Data Engineer", "brno");
  post(s.db, "Data Engineer", "blansko");
  post(s.db, "Data Engineer", "prague");
  post(s.db, "Analytics Engineer", "brno");
  post(s.db, "Data Engineer", "vienna");
  post(s.db, "Data Engineer", "berlin");
  post(s.db, "Office Manager", "brno");
  post(s.db, "Data Engineer", "brno", { closed: true });
  return s;
}

describe("the profile's version", () => {
  test("the version, its date and the old scores come with the profile", async () => {
    const s = setup();
    expect((await s.json("GET", "/api/profile")).body.version).toEqual({ n: 0, savedAt: null, old: 0 });
    const first = await s.json("PUT", "/api/profile", { home: "Brno, Czechia", profile: PROFILE });
    expect(first.body.version).toEqual({ n: 1, savedAt: NOW.toISOString(), old: 0 });
    expect(first.body.home.lat).toBeCloseTo(49.2, 0);
    const p = post(s.db, "Data Engineer", "brno");
    s.db.query("INSERT INTO matches (person, posting, score, verdict, profile_version, scored_at) VALUES (?, ?, 80, 'strong', 1, 'x')").run(PERSON, p);
    // Saving the same profile is not a new version; a changed one is, and the score becomes old.
    expect((await s.json("PUT", "/api/profile", { profile: PROFILE })).body.version.n).toBe(1);
    const next = await s.json("PUT", "/api/profile", { profile: { ...PROFILE, skills: ["SQL"] } });
    expect(next.body.version).toMatchObject({ n: 2, old: 1 });
  });

  test("migration 15 adds the dates", () => {
    expect(MIGRATIONS.some((m) => m.id === 15)).toBe(true);
    const s = setup();
    const cols = (s.db.query("PRAGMA table_info(people)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["profile_saved_at", "cv_stored_at", "cv_read_at"]));
  });
});

describe("the impact of an edit", () => {
  test("counts with the funnel's definitions and saves nothing", async () => {
    const s = seeded();
    await s.json("PUT", "/api/profile", { home: "Brno, Czechia", scope: "europe", radiusKm: 30, profile: PROFILE });
    const before = JSON.stringify((await s.json("GET", "/api/profile")).body);
    const r = (await s.json("POST", "/api/profile/impact", { roles: ["Data Engineer"], scope: "europe", radiusKm: 30 })).body;
    const f = funnels(s.db).europe;
    expect(r.edited.inArea).toBe(f.find((x) => x.key === "inArea")!.n);
    expect(r.edited.yourKind).toBe(f.find((x) => x.key === "yourKind")!.n);
    expect(r.open).toBe(f.find((x) => x.key === "read")!.n);
    expect(r.saved).toEqual(r.edited);
    expect(JSON.stringify((await s.json("GET", "/api/profile")).body)).toBe(before);
  });

  test("a different role, scope or radius is counted as if saved, and saving it gives the same numbers", async () => {
    const s = seeded();
    await s.json("PUT", "/api/profile", { home: "Brno, Czechia", scope: "near", radiusKm: 30, profile: PROFILE });
    const edit = { roles: ["Analytics Engineer"], scope: "country", radiusKm: 15, home: "Prague, Czechia" };
    const r = (await s.json("POST", "/api/profile/impact", edit)).body;
    expect(r.edited.yourKind).toBe(1);
    expect(r.saved.yourKind).toBeGreaterThan(1);
    expect(r.homeKnown).toBe(true);
    expect(r.home.lat).toBeCloseTo(50.08, 1);
    expect(r.scopes.near).toBeLessThanOrEqual(r.scopes.country);
    expect(r.scopes.country).toBeLessThanOrEqual(r.scopes.europe);
    expect(r.scopes.europe).toBeLessThanOrEqual(r.scopes.anywhere);
    await s.json("PUT", "/api/profile", { home: edit.home, scope: edit.scope, radiusKm: edit.radiusKm, profile: { ...PROFILE, roles: edit.roles } });
    const f = funnels(s.db).country;
    expect(r.edited.inArea).toBe(f.find((x) => x.key === "inArea")!.n);
    expect(r.edited.yourKind).toBe(f.find((x) => x.key === "yourKind")!.n);
  });

  test("the ring counts the postings inside it and grows with the radius", async () => {
    const s = seeded();
    await s.json("PUT", "/api/profile", { home: "Brno, Czechia", profile: PROFILE });
    const at = async (radiusKm: number) => (await s.json("POST", "/api/profile/impact", { radiusKm })).body.edited;
    expect((await at(5)).near).toBe(3); // Brno: two data engineers and the office manager
    expect((await at(15)).near).toBe(3);
    expect((await at(30)).near).toBe(4); // Blansko, 19 km north, joins
    expect((await at(100)).near).toBe(4); // Prague and Vienna are further
    expect((await at(100)).nearKind).toBeLessThanOrEqual((await at(100)).near);
  });

  test("refuses what is not a number, a scope or a list", async () => {
    const s = setup();
    expect((await s.json("POST", "/api/profile/impact", { radiusKm: 0 })).status).toBe(400);
    expect((await s.json("POST", "/api/profile/impact", { scope: "moon" })).status).toBe(400);
    expect((await s.json("POST", "/api/profile/impact", { roles: "data" })).status).toBe(400);
    expect((await s.json("POST", "/api/profile/impact", "x")).status).toBe(400);
  });
});

describe("the CV as golem sees it", () => {
  test("has the contact details taken out and counts what went", async () => {
    const s = setup();
    expect((await s.json("GET", "/api/cv")).body.cv).toBeNull();
    s.db.query("INSERT INTO people (id, name, cv, cv_name, cv_stored_at) VALUES (1, '', ?, 'cv.md', ?)").run("Dana Example\ndana@example.test, +420 601 234 567\nData engineer, 9 years.", NOW.toISOString());
    const { cv } = (await s.json("GET", "/api/cv")).body;
    expect(cv.name).toBe("cv.md");
    expect(cv.seen).not.toContain("dana@example.test");
    expect(cv.seen).not.toContain("601 234 567");
    expect(cv.seen).toContain("Data engineer, 9 years.");
    expect(cv.removed).toBe(2);
    expect(cv.storedAt).toBe(NOW.toISOString());
    expect((await s.json("GET", "/api/profile")).body.cv).toMatchObject({ name: "cv.md", chars: cv.chars, bytes: cv.bytes });
  });
});

describe("where the data is", () => {
  test("a file database says where it is and how large", async () => {
    const dir = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "nm-data-"));
    const file = `${dir}/nm.db`;
    const db = openDb(file);
    const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
    const body = (await (await app(new Request("http://x/api/data"))).json()) as any;
    expect(body.path).toBe(file);
    expect(body.bytes).toBeGreaterThan(0);
    expect(body.version).toBe(VERSION);
    expect(body.geocoder).toBe("nominatim");
    db.close();
    (await import("node:fs")).rmSync(dir, { recursive: true });
  });

  test("a database in memory has no path", async () => {
    const s = setup();
    expect((await s.json("GET", "/api/data")).body).toMatchObject({ path: null, bytes: 0 });
  });
});

/** A person with something in every table that holds their data. */
async function filled() {
  const s = seeded();
  await s.json("PUT", "/api/profile", { home: "Brno, Czechia", scope: "europe", nightBudget: 7, nightHour: 4, mcpSearches: 3, profile: PROFILE });
  s.db.query("UPDATE people SET cv = 'Data engineer, 9 years.', cv_name = 'cv.md', salary_floor = 90000 WHERE id = 1").run();
  const shared = (s.db.query("SELECT id FROM postings WHERE closed_at IS NULL LIMIT 1").get() as { id: number }).id;
  const own = post(s.db, "Data Engineer (own search)", "brno", { owner: PERSON });
  s.db.query("INSERT INTO matches (person, posting, score, verdict, reasons, profile_version, scored_at) VALUES (1, ?, 81, 'strong', '[\"SQL\"]', 2, 'x')").run(shared);
  s.db.query("INSERT INTO matches (person, posting, score, verdict, profile_version, scored_at) VALUES (1, ?, 60, 'maybe', 2, 'x')").run(own);
  const app = Number(s.db.query("INSERT INTO applications (person, posting, stage, stage_since, created_at, updated_at) VALUES (1, ?, 'saved', 'x', 'x', 'x')").run(shared).lastInsertRowid);
  s.db.query("INSERT INTO application_history (application, from_stage, to_stage, at) VALUES (?, NULL, 'saved', 'x')").run(app);
  s.db.query("INSERT INTO preparations (person, posting, run, status, draft, started_at) VALUES (1, ?, 'run_a', 'done', 'A cover letter draft', 'x')").run(shared);
  const reh = Number(s.db.query("INSERT INTO rehearsals (person, posting, briefing, started_at) VALUES (1, ?, 'brief', 'x')").run(shared).lastInsertRowid);
  s.db.query("INSERT INTO rehearsal_messages (rehearsal, role, content, at) VALUES (?, 'candidate', 'My answer', 'x')").run(reh);
  const pack = Number(s.db.query("INSERT INTO prep_packs (person, application, created_at, updated_at) VALUES (1, ?, 'x', 'x')").run(app).lastInsertRowid);
  s.db.query("INSERT INTO prep_questions (pack, rank, text) VALUES (?, 1, 'Tell me about a pipeline')").run(pack);
  const drill = Number(s.db.query("INSERT INTO drills (person, pack, plan, started_at) VALUES (1, ?, '[{\"id\":1,\"text\":\"Tell me about a pipeline\"}]', 'x')").run(pack).lastInsertRowid);
  s.db.query("INSERT INTO drill_answers (drill, slot, question, text, outcome, answer, at) VALUES (?, 0, 1, 'Tell me about a pipeline', 'answered', 'I built one.', 'x')").run(drill);
  s.db.query("INSERT INTO stories (person, title, created_at, updated_at) VALUES (1, 'The migration', 'x', 'x')").run();
  const deb = Number(s.db.query("INSERT INTO debriefs (person, company_key, company, body, created_at, updated_at) VALUES (1, 'c', 'Company', 'It went well', 'x', 'x')").run().lastInsertRowid);
  s.db.query("INSERT INTO debrief_questions (debrief, position, text) VALUES (?, 1, 'What is a join?')").run(deb);
  s.db.query("INSERT INTO nights (person, trigger, status, started_at, brief) VALUES (1, 'timer', 'done', 'x', 'Good morning')").run();
  s.db.query("INSERT INTO mcp_sites (person, site, enabled) VALUES (1, 'startupjobs', 0)").run();
  s.db.query("INSERT INTO runs (golem_run_id, kind, person, status, started_at) VALUES ('run_1', 'intake', 1, 'completed', 'x')").run();
  await s.json("POST", "/api/geocoder", { geocoder: "off" });
  return { ...s, shared, own };
}

describe("export everything", () => {
  test("is one JSON file with the person's data, streamed as a download", async () => {
    const s = await filled();
    const res = await s.call("GET", "/api/export");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="newmonday-export-2026-12-01.json"');
    expect(res.headers.get("content-type")).toContain("application/json");
    const text = await res.text();
    const out = JSON.parse(text) as any;
    expect(Object.keys(out)).toEqual(["app", "profile", "cvExperience", "cv", "settings", "applications", "matches", "drafts", "prepPacks", "stories", "debriefs", "rehearsals", "drills", "nights", "yourFinds"]);
    expect(out.app).toMatchObject({ name: "newMonday", version: VERSION, exportedAt: NOW.toISOString() });
    expect(out.profile).toMatchObject({ roles: ["Data Engineer"], skills: ["SQL", "Python"], home: "Brno, Czechia", scope: "europe", version: 1 });
    expect(out.profile).toMatchObject({ next: "", levels: [], belowLevel: true });
    expect(out.cv).toMatchObject({ name: "cv.md", text: "Data engineer, 9 years." });
    expect(out.settings).toMatchObject({ night: { hour: 4, scoresAtMost: 7, jobSiteSearchesADay: 3 }, geocoder: "off", salaryFloor: 90000, jobSites: [{ site: "startupjobs", enabled: 0 }] });
    expect(out.applications).toHaveLength(1);
    expect(out.applications[0]).toMatchObject({ stage: "saved", history: [{ toStage: "saved" }] });
    expect(out.applications[0].title).toMatch(/Engineer/);
    expect(out.matches.map((m: any) => m.score)).toEqual([81, 60]);
    expect(Object.keys(out.matches[0])).toEqual(expect.arrayContaining(["title", "company", "link"]));
    expect(out.drafts[0].draft).toBe("A cover letter draft");
    expect(out.rehearsals[0].messages[0].content).toBe("My answer");
    expect(out.prepPacks[0].questions[0].text).toBe("Tell me about a pipeline");
    expect(out.stories[0].title).toBe("The migration");
    expect(out.debriefs[0].questions[0].text).toBe("What is a join?");
    expect(out.nights[0].brief).toBe("Good morning");
    expect(out.yourFinds.map((f: any) => f.title)).toEqual(["Data Engineer (own search)"]);
    // A posting that is only in the shared feed is not exported.
    expect(text).not.toContain("Office Manager");
  });

  test("an empty database exports an empty person", async () => {
    const out = (await (await setup().call("GET", "/api/export")).json()) as any;
    expect(out.profile.roles).toBeUndefined();
    expect(out.cv).toBeNull();
    expect(out.matches).toEqual([]);
  });
});

describe("delete everything", () => {
  test("asks for the words, and with them empties the person and keeps the shared postings", async () => {
    const s = await filled();
    const posts = (s.db.query("SELECT COUNT(*) AS n FROM postings WHERE owner IS NULL").get() as { n: number }).n;
    const first = await s.json("GET", "/api/data");
    expect(first.body.goes).toMatchObject({ profile: true, cv: true, matches: 2, applications: 1, drafts: 1, prepPacks: 1, stories: 1, debriefs: 1, rehearsals: 2, finds: 1 });
    for (const bad of [undefined, {}, { confirm: "delete" }, { confirm: 1 }]) {
      const r = await s.json("POST", "/api/data/delete", bad);
      expect(r.status).toBe(400);
      expect(r.body.error).toContain("delete everything");
    }
    expect((s.db.query("SELECT COUNT(*) AS n FROM people").get() as { n: number }).n).toBe(1);
    const done = await s.json("POST", "/api/data/delete", { confirm: "Delete Everything" });
    expect(done.status).toBe(200);
    expect(done.body.gone).toMatchObject({ matches: 2, applications: 1, finds: 1 });
    for (const table of ["people", "matches", "applications", "application_history", "preparations", "rehearsals", "rehearsal_messages", "drills", "drill_answers", "prep_packs", "prep_questions", "stories", "debriefs", "debrief_questions", "nights", "mcp_sites", "runs"]) {
      expect([table, (s.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]).toEqual([table, 0]);
    }
    expect((s.db.query("SELECT COUNT(*) AS n FROM postings WHERE owner IS NOT NULL").get() as { n: number }).n).toBe(0);
    expect((s.db.query("SELECT COUNT(*) AS n FROM postings WHERE owner IS NULL").get() as { n: number }).n).toBe(posts);
    expect((s.db.query("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBeGreaterThan(0);
    // First-run again: no profile, default settings, and the app still works.
    const view = (await s.json("GET", "/api/profile")).body;
    expect(view).toMatchObject({ onboarded: false, cv: null, version: { n: 0 }, night: { budget: 20, hour: 2 } });
    expect((await s.json("GET", "/api/geocoder")).body.geocoder).toBe("nominatim");
    expect((await s.json("GET", "/api/stats")).status).toBe(200);
    const again = await s.json("PUT", "/api/profile", { home: "Brno, Czechia", profile: PROFILE });
    expect(again.body).toMatchObject({ onboarded: true, version: { n: 1 } });
  });

  test("on an empty database it deletes nothing and says so", async () => {
    const s = setup();
    const r = await s.json("POST", "/api/data/delete", { confirm: "delete everything" });
    expect(r.body.gone).toMatchObject({ profile: false, cv: false, matches: 0 });
  });
});

describe("what I want next, level, and the one list of skills (22.25.2)", () => {
  const WANTS = { next: "Hands-on work on AI products in a small team.\n\n\nNo pure management.", levels: ["lead", "hands-on senior", "lead"], belowLevel: false };

  test("an older profile has none of them: no text, no level, and roles below the level are shown", async () => {
    const s = setup();
    s.db.query("INSERT INTO people (id, name, profile, confirmed_at) VALUES (1, '', ?, '2026-01-01')").run(JSON.stringify({ roles: ["x"], skills: ["SQL"], years: 3, languages: [], wishes: [], avoid: [] }));
    const v = (await s.json("GET", "/api/profile")).body;
    expect(v.profile).toMatchObject({ next: "", levels: [], belowLevel: true });
    // the plain list shows as a row, with depth basics, until the person changes it
    expect(v.experience.skills).toEqual([{ name: "SQL", depth: "basics", last: null, edited: true }]);
  });

  test("are saved, cleaned, exported, and a change is a new profile version that makes old scores old", async () => {
    const s = setup();
    const p = post(s.db, "Data Engineer", "brno");
    await s.json("PUT", "/api/profile", { home: "Brno, Czechia", profile: PROFILE });
    s.db.query("INSERT INTO matches (person, posting, score, verdict, profile_version, scored_at) VALUES (?, ?, 80, 'strong', 1, 'x')").run(PERSON, p);
    const same = await s.json("PUT", "/api/profile", { profile: { ...PROFILE, next: "", levels: [], belowLevel: true } });
    expect(same.body.version).toMatchObject({ n: 1, old: 0 });
    const saved = await s.json("PUT", "/api/profile", { profile: { ...PROFILE, ...WANTS } });
    expect(saved.status).toBe(200);
    expect(saved.body.profile).toMatchObject({ next: "Hands-on work on AI products in a small team.\n\nNo pure management.", levels: ["hands-on senior", "lead"], belowLevel: false });
    expect(saved.body.version).toMatchObject({ n: 2, old: 1 });
    expect((await s.json("GET", "/api/profile")).body.profile.levels).toEqual(["hands-on senior", "lead"]);
    const out = (await (await s.call("GET", "/api/export")).json()) as any;
    expect(out.profile).toMatchObject({ levels: ["hands-on senior", "lead"], belowLevel: false });
    // each one alone is a change too
    expect((await s.json("PUT", "/api/profile", { profile: { ...PROFILE, ...WANTS, belowLevel: true } })).body.version.n).toBe(3);
    expect((await s.json("PUT", "/api/profile", { profile: { ...PROFILE, ...WANTS, belowLevel: true, levels: ["manager"] } })).body.version.n).toBe(4);
  });

  test("the person's save refuses what is not text, a level or a switch; golem's answer is read as far as it goes", async () => {
    const s = setup();
    for (const bad of [{ next: 5 }, { next: "x".repeat(601) }, { levels: "lead" }, { levels: ["principal"] }, { belowLevel: "no" }]) {
      const r = await s.json("PUT", "/api/profile", { profile: { ...PROFILE, ...bad } });
      expect(r.status).toBe(400);
    }
    expect(readProfile({ levels: ["lead", "wizard"], next: 4, belowLevel: "x" }, false)).toMatchObject({ levels: ["lead"], next: "", belowLevel: true });
  });

  test("skills are one list: the rows are the truth and the plain list is their names", async () => {
    const s = setup();
    const rows = [
      { name: "Python", depth: "daily", last: 2026, edited: false },
      { name: "PHP", depth: "worked", last: 2013, edited: false },
    ];
    // a skill typed by hand (only in the list) becomes a "basics" row
    const a = await s.json("PUT", "/api/profile", { profile: { ...PROFILE, skills: ["Python", "Rust"] }, experience: { entries: [], skills: rows } });
    expect(a.body.profile.skills).toEqual(["Python", "PHP", "Rust"]);
    expect(a.body.experience.skills.at(-1)).toEqual({ name: "Rust", depth: "basics", last: null, edited: true });
    // a changed depth alone changes what golem is sent, so it is a new version
    const edited = a.body.experience.skills.map((r: any) => (r.name === "PHP" ? { ...r, depth: "basics", edited: true } : r));
    const b = await s.json("PUT", "/api/profile", { experience: { entries: [], skills: edited } });
    expect(b.body.version.n).toBe(a.body.version.n + 1);
    // the profile alone, without a skill: that row goes, and one read from the CV is hidden so a re-read does not bring it back
    const c = await s.json("PUT", "/api/profile", { profile: { ...b.body.profile, skills: ["Python", "Rust"] } });
    expect(c.body.experience.skills.map((r: any) => r.name)).toEqual(["Python", "Rust"]);
    expect(c.body.experience.hidden).toBeUndefined(); // PHP was the person's own by then, so it is dropped, not hidden
    expect(c.body.profile.skills).toEqual(["Python", "Rust"]);
    const d = await s.json("PUT", "/api/profile", { profile: { ...c.body.profile, skills: ["Rust"] } });
    expect(d.body.experience.hidden.skills.map((r: any) => r.name)).toEqual(["Python"]);
    const e = await s.json("PUT", "/api/profile", { experience: { ...d.body.experience, skills: [...d.body.experience.skills, { name: "Python", depth: "daily", last: 2026, edited: true }], hidden: undefined } });
    expect(e.body.profile.skills).toEqual(["Rust", "Python"]);
    // the model gets the names of the rows
    const sent = cvFor(s.db, secretsOf(s.db));
    expect(sent.skills.map((r) => r.name)).toEqual(e.body.profile.skills);
    expect(profilePayload(readProfile(e.body.profile, false)!)["skills"]).toEqual(sent.skills.map((r) => r.name));
  });

  test("the years of work stay with the person and are never in the payload", () => {
    const p = readProfile({ ...PROFILE, ...WANTS }, true)!;
    expect(p.years).toBe(9);
    expect(JSON.stringify(profilePayload(p))).not.toContain("years");
  });
});
