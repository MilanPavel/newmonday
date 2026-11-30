import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { deriveSkills, mergeRead, readCv, readEntries, type CvEvidence, type Entry } from "./cv.ts";
import { openDb } from "./db.ts";
import type { GolemHub } from "./golem/hub.ts";
import type { GolemRuns, RunEvent, WorkflowName } from "./golem/types.ts";
import { cvFor, scrubCv, secretsOf } from "./privacy.ts";
import { profilePayload } from "./scoring.ts";

// Invented people, employers and text only: this repository is public.
const READ_ENTRIES = [
  { what: "Built the booking API", employer: "Birchfield Example s.r.o.", tech: ["Python", "PostgreSQL"], from_year: 2019, to_year: null, kind: "hands-on" },
  { what: "Led four developers at Birchfield Example s.r.o.", employer: "Birchfield Example s.r.o.", tech: ["Python"], from_year: 2016, to_year: 2018, kind: "lead" },
  { what: "PHP shops", employer: "Example Web Studio", tech: ["PHP", "MySQL"], from_year: 2012, to_year: 2013, kind: "hands-on" },
];
const PROFILE = { roles: ["Backend Developer"], skills: ["Python", "SQL"], years: 12, languages: ["English"], home_place: "Brno", wishes: ["remote"], avoid: [] };

class FakeRuns implements GolemRuns {
  chat(): AsyncIterable<string> {
    throw new Error("no chat");
  }
  result: unknown = { profile: PROFILE, experience: READ_ENTRIES };
  started: { name: WorkflowName; input: Record<string, unknown>; user: string }[] = [];
  async start(name: WorkflowName, input: Record<string, unknown>, who: { user: string }) {
    this.started.push({ name, input, user: who.user });
    return "run_1";
  }
  async status(id: string) {
    return { id, state: "working" as const, error: null, reviews: [] };
  }
  async output() {
    return this.result;
  }
  async *events(): AsyncGenerator<RunEvent> {
    yield { kind: "state", state: "completed", error: null };
  }
  async cancel() {
    return true;
  }
  async answer() {}
}

const NOW = new Date("2026-12-01T09:00:00Z");

function setup(runs = new FakeRuns()) {
  const db = openDb(":memory:");
  const hub: GolemHub = { get: async () => runs };
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW, golem: hub });
  const call = (method: string, path: string, body?: unknown) => app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test replies are read loosely
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  /** Start a run and follow it: the result event. */
  const read = async () => {
    await json("POST", "/api/intake", { cv: "Dana Example\nData engineer.", cvName: "cv.txt" });
    const text = await (await call("GET", "/api/runs/run_1/events")).text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test replies are read loosely
    const events = text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)) as Record<string, any>);
    return events.find((e) => e["kind"] === "result");
  };
  return { db, json, read };
}

describe("reading the entries", () => {
  test("golem's answer is read leniently, the person's save strictly", () => {
    const got = readEntries([...READ_ENTRIES, { what: "", from_year: 2000, kind: "lead" }, { what: "x", from_year: 2020, to_year: 2010, kind: "lead" }, "junk"], false);
    expect(got.map((e) => [e.what, e.from, e.to, e.kind])).toEqual([
      ["Built the booking API", 2019, null, "hands-on"],
      ["Led four developers at Birchfield Example s.r.o.", 2016, 2018, "lead"],
      ["PHP shops", 2012, 2013, "hands-on"],
    ]);
    expect(() => readEntries([{ what: "x", from: 2020, to: 2010, kind: "lead" }], true)).toThrow();
    expect(() => readEntries([{ what: "x", from: 2020, to: null, kind: "boss" }], true)).toThrow();
    expect(readEntries([{ what: " x  y ", from: 2020, to: null, kind: "lead", tech: ["Go", "go", " "] }], true)[0]).toMatchObject({ what: "x y", tech: ["Go"], edited: false });
  });
  test("nothing, or an older profile's missing field, is empty", () => {
    expect(readCv(undefined, true)).toEqual({ entries: [], skills: [] });
    expect(readCv({}, true)).toEqual({ entries: [], skills: [] });
    expect(() => readCv({ skills: [{ name: "Go", depth: "expert", last: null }] }, true)).toThrow();
  });
});

describe("the skill rows", () => {
  const entries = readEntries(READ_ENTRIES, false);
  test("depth from the weighted years, last year from the latest end, this year when it goes on", () => {
    const rows = deriveSkills(entries, ["Python", "SQL"], 2026);
    expect(rows.find((r) => r.name === "Python")).toEqual({ name: "Python", depth: "daily", last: 2026, edited: false });
    expect(rows.find((r) => r.name === "PHP")).toEqual({ name: "PHP", depth: "worked", last: 2013, edited: false });
    // listed in the profile, named by no entry: basics, no year
    expect(rows.find((r) => r.name === "SQL")).toEqual({ name: "SQL", depth: "basics", last: null, edited: false });
    expect(rows[0]?.depth).toBe("daily");
  });
  test("leading counts half and managing a quarter", () => {
    const e = (kind: "lead" | "management"): Entry => ({ what: "w", employer: "", tech: ["Go"], from: 2020, to: 2023, kind, edited: false });
    expect(deriveSkills([e("lead")], [], 2026)[0]?.depth).toBe("worked");
    expect(deriveSkills([e("management")], [], 2026)[0]?.depth).toBe("worked");
    expect(deriveSkills([{ ...e("management"), to: 2021 }], [], 2026)[0]?.depth).toBe("basics");
  });
});

describe("a corrected line wins over the CV", () => {
  test("mergeRead keeps the person's lines and replaces the rest", () => {
    const read: CvEvidence = { entries: readEntries(READ_ENTRIES, false), skills: deriveSkills(readEntries(READ_ENTRIES, false), [], 2026) };
    const mine: CvEvidence = {
      entries: [
        { what: "Built the booking API (my words)", employer: "Birchfield Example s.r.o.", tech: ["Python", "Kafka"], from: 2019, to: null, kind: "lead", edited: true },
        { what: "Old line from the CV", employer: "Gone Ltd", tech: [], from: 2001, to: 2002, kind: "hands-on", edited: false },
      ],
      skills: [
        { name: "python", depth: "basics", last: 2020, edited: true },
        { name: "Machine learning theory", depth: "basics", last: null, edited: true },
        { name: "Stale", depth: "daily", last: 2000, edited: false },
      ],
    };
    const out = mergeRead(read, mine);
    expect(out.entries.map((e) => e.what)).toEqual(["Built the booking API (my words)", "Led four developers at Birchfield Example s.r.o.", "PHP shops"]);
    expect(out.entries[0]).toMatchObject({ kind: "lead", edited: true });
    expect(out.skills.find((s) => s.name.toLowerCase() === "python")).toEqual({ name: "python", depth: "basics", last: 2020, edited: true });
    expect(out.skills.filter((s) => s.name.toLowerCase() === "python")).toHaveLength(1);
    expect(out.skills.some((s) => s.name === "Machine learning theory")).toBe(true);
    expect(out.skills.some((s) => s.name === "Stale")).toBe(false);
  });
});

describe("what goes to the model", () => {
  const cv: CvEvidence = { entries: readEntries(READ_ENTRIES, false).map((e) => ({ ...e, what: `${e.what} in Brno, mail dana@example.test` })), skills: [{ name: "Python", depth: "daily", last: 2026, edited: false }] };
  const secrets = { home: "Brno", floor: 90000 };
  test("employer names are out by default, also where another text says them", () => {
    const sent = scrubCv(cv, secrets, false);
    const all = JSON.stringify(sent);
    expect(all).not.toContain("Birchfield");
    expect(all).not.toContain("Example Web Studio");
    expect(all).not.toContain("employer\"");
    expect(sent.experience[1]?.what).toContain("[employer]");
    expect(sent.experience[0]).toEqual({ what: "Built the booking API in [removed], mail [removed]", tech: ["Python", "PostgreSQL"], from: 2019, to: null, kind: "hands-on" });
    expect(sent.skills).toEqual([{ name: "Python", depth: "daily", last: 2026 }]);
  });
  test("the switch keeps them, and the rest is scrubbed all the same", () => {
    const sent = scrubCv(cv, secrets, true);
    expect(sent.experience[0]?.employer).toBe("Birchfield Example s.r.o.");
    expect(JSON.stringify(sent)).not.toMatch(/Brno|dana@|edited/);
  });
  test("the profile payload no longer carries the years of work", () => {
    expect(Object.keys(profilePayload({ roles: [], skills: [], years: 12, languages: [], wishes: [], avoid: [], next: "", levels: [], belowLevel: true })).sort()).toEqual(["avoid", "languages", "roles", "skills", "wishes"]);
  });
});

describe("the API", () => {
  test("an older profile without entries reads as empty", async () => {
    const { db, json } = setup();
    db.query("INSERT INTO people (id, name, profile, confirmed_at) VALUES (1, '', ?, '2026-01-01')").run(JSON.stringify({ roles: ["x"], skills: [], years: 3, languages: [], wishes: [], avoid: [] }));
    const v = await json("GET", "/api/profile");
    expect(v.body["experience"]).toEqual({ entries: [], skills: [] });
    expect(v.body["sendEmployers"]).toBe(false);
    expect(cvFor(db, secretsOf(db))).toEqual({ experience: [], skills: [] });
  });

  test("a read gives entries and skill rows; saving them keeps them; a second read keeps the person's corrections", async () => {
    const runs = new FakeRuns();
    const { db, json, read } = setup(runs);
    const first = await read();
    expect(first?.["experience"].entries).toHaveLength(3);
    expect(first?.["experience"].skills.find((s: { name: string }) => s.name === "Python")).toMatchObject({ depth: "daily", last: 2026, edited: false });

    // nothing is saved until the person confirms
    expect((await json("GET", "/api/profile")).body["experience"]).toEqual({ entries: [], skills: [] });
    const save = await json("PUT", "/api/profile", { profile: { roles: ["Backend Developer"], skills: ["Python"], years: 12, languages: [], wishes: [], avoid: [] }, experience: first?.["experience"] });
    expect(save.status).toBe(200);
    const version = save.body["version"].n;

    // the person corrects one line and one skill, and adds a skill
    const exp = save.body["experience"] as CvEvidence;
    exp.entries[2] = { ...exp.entries[2]!, kind: "research", edited: true };
    exp.skills = exp.skills.map((s) => (s.name === "PHP" ? { ...s, depth: "basics" as const, last: 2011, edited: true } : s));
    exp.skills.push({ name: "Machine learning theory", depth: "basics", last: null, edited: true });
    const fixed = await json("PUT", "/api/profile", { experience: exp });
    // the skill rows are the profile's skills: a new row is a new name, so a new version; the plain list is the rows' names
    expect(fixed.body["version"].n).toBe(version + 1);
    expect(fixed.body["profile"].skills).toEqual(exp.skills.map((s) => s.name));

    // the CV is read again; golem now sees the PHP job differently and one more job
    runs.result = { profile: PROFILE, experience: [...READ_ENTRIES.slice(0, 2), { ...READ_ENTRIES[2], kind: "management" }, { what: "Intern", employer: "Example Web Studio", tech: ["HTML"], from_year: 2010, to_year: 2011, kind: "hands-on" }] };
    await json("POST", "/api/intake", { cv: "Dana Example\nData engineer, again.", cvName: "cv.txt" });
    db.query("DELETE FROM runs").run();
    const second = await read();
    const entries = second?.["experience"].entries as Entry[];
    expect(entries.find((e) => e.from === 2012)).toMatchObject({ kind: "research", edited: true });
    expect(entries.some((e) => e.what === "Intern")).toBe(true);
    const skills = second?.["experience"].skills as { name: string; depth: string; last: number | null }[];
    expect(skills.find((s) => s.name === "PHP")).toMatchObject({ depth: "basics", last: 2011 });
    expect(skills.some((s) => s.name === "Machine learning theory")).toBe(true);
  });

  test("a removed CV line stays removed after a re-read, is not sent, and comes back when shown", async () => {
    const runs = new FakeRuns();
    const { db, json, read } = setup(runs);
    const first = await read();
    const exp = first?.["experience"] as CvEvidence;
    const php = exp.entries.find((e) => e.from === 2012)!;
    const phpSkill = exp.skills.find((s) => s.name === "PHP")!;
    const kept = { entries: exp.entries.filter((e) => e !== php), skills: exp.skills.filter((s) => s !== phpSkill), hidden: { entries: [php], skills: [phpSkill] } };
    const saved = await json("PUT", "/api/profile", { experience: kept });
    expect(saved.body["experience"].hidden.entries).toHaveLength(1);
    expect(JSON.stringify(cvFor(db, secretsOf(db)))).not.toContain("PHP");
    db.query("DELETE FROM runs").run();
    const second = await read();
    expect((second?.["experience"] as CvEvidence).entries.some((e) => e.from === 2012)).toBe(false);
    expect((second?.["experience"] as CvEvidence).skills.some((s) => s.name === "PHP")).toBe(false);
    expect((second?.["experience"] as CvEvidence).hidden?.entries).toHaveLength(1);
    // showing them again: the page sends them back as ordinary lines
    const back = await json("PUT", "/api/profile", { experience: { entries: [...kept.entries, php], skills: [...kept.skills, phpSkill] } });
    expect(back.body["experience"].hidden).toBeUndefined();
    expect(JSON.stringify(cvFor(db, secretsOf(db)))).toContain("PHP");
  });

  test("export everything holds the CV evidence and the employer choice; delete everything clears both", async () => {
    const { db, json, read } = setup();
    const first = await read();
    await json("PUT", "/api/profile", { experience: first?.["experience"], sendEmployers: true });
    const out = (await (await createApp(db, "/x", { now: () => NOW })(new Request("http://x/api/export"))).json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(out["cvExperience"].entries).toHaveLength(3);
    expect(out["cvExperience"].skills.length).toBeGreaterThan(0);
    expect(out["cvExperience"].keepEmployerNames).toBe(true);
    const gone = await json("POST", "/api/data/delete", { confirm: "delete everything" });
    expect(gone.status).toBe(200);
    expect(db.query("SELECT COUNT(*) AS n FROM people").get()).toEqual({ n: 0 });
    const v = await json("GET", "/api/profile");
    expect(v.body["experience"]).toEqual({ entries: [], skills: [] });
    expect(v.body["sendEmployers"]).toBe(false);
    // a new person after the deletion starts clean
    await json("PUT", "/api/profile", { home: "Brno, Czechia" });
    expect((await json("GET", "/api/profile")).body["sendEmployers"]).toBe(false);
  });

  test("a golem answer without experience gives none, and the profile still reads", async () => {
    const runs = new FakeRuns();
    runs.result = { profile: PROFILE };
    const { read } = setup(runs);
    expect((await read())?.["experience"]).toEqual({ entries: [], skills: [] });
  });

  test("the Privacy switch is saved and decides what cvFor sends", async () => {
    const { db, json, read } = setup();
    const first = await read();
    await json("PUT", "/api/profile", { experience: first?.["experience"] });
    expect(JSON.stringify(cvFor(db, secretsOf(db)))).not.toContain("Birchfield");
    const on = await json("PUT", "/api/profile", { sendEmployers: true });
    expect(on.body["sendEmployers"]).toBe(true);
    expect(JSON.stringify(cvFor(db, secretsOf(db)))).toContain("Birchfield");
    expect((await json("PUT", "/api/profile", { sendEmployers: false })).body["sendEmployers"]).toBe(false);
  });

  test("bad experience or switch is refused", async () => {
    const { json } = setup();
    expect((await json("PUT", "/api/profile", { experience: { entries: [{ what: "x", from: 1800, to: null, kind: "lead" }] } })).status).toBe(400);
    expect((await json("PUT", "/api/profile", { experience: "text" })).status).toBe(400);
    expect((await json("PUT", "/api/profile", { sendEmployers: "yes" })).status).toBe(400);
  });
});
