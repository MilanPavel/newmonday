/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { EmployersBackground, REST_MS } from "./employersBackground.ts";
import { readPending } from "./remote.ts";
import { applyResolution, askAgainOldVerdicts, buildCandidates, employersView, markFollowed, nextCandidate, fitsOwner, hide, MAX_PER_CITY, noteUnfollowed, plausibleOffice, VERDICT_V } from "./candidates.ts";
import type { Clock } from "./bgLoop.ts";
import { openDb } from "./db.ts";
import { MIGRATIONS } from "./migrations.ts";
import { resolveHome } from "./feeds/home.ts";
import { upsertPosting } from "./feeds/store.ts";
import type { FeedId } from "./feeds/types.ts";
import { parseOverpass } from "./placeSources.ts";
import { recordViews, spotOf } from "./placeRank.ts";
import { ensurePerson, saveProfile } from "./profile.ts";
import type { Found, NotFound, Resolution } from "./resolver.ts";
import { Turn } from "./turn.ts";

const NOW = new Date(2026, 11, 10, 12);

function person(db: Database): void {
  ensurePerson(db);
  saveProfile(db, { home: "Prague, Czechia", scope: "country", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, NOW);
}

function fresh(): Database {
  const db = openDb(":memory:");
  person(db);
  return db;
}

let counter = 0;
/** A stored posting on a plain feed (not a company board). */
function post(db: Database, o: { company: string; feed?: FeedId; place?: string; title?: string; remote?: boolean; text?: string }): void {
  const n = ++counter;
  upsertPosting(
    db,
    { feed: o.feed ?? "remotive", feedId: `c${n}`, company: o.company, title: o.title ?? "Office Manager", url: `https://jobs.example.test/c${n}`, postedAt: "2026-12-09", place: { text: o.place ?? "Prague, Czechia", remote: o.remote ?? false }, ...(o.text ? { text: o.text } : {}) },
    "",
    1,
    NOW.toISOString(),
    resolveHome(db),
  );
}

/** A downloaded city of offices. */
function city(db: Database, key: string, cc: string, lat: number, lon: number, offices: { name: string; kind?: string; dLat?: number }[]): void {
  db.query("INSERT INTO overpass_cities (city_key, cc, fetched_at, offices) VALUES (?, ?, ?, ?)").run(key, cc, NOW.toISOString(), offices.length);
  const put = db.query("INSERT INTO overpass_offices (city_key, cc, name, names, address, lat, lon, kind) VALUES (?, ?, ?, '[]', '', ?, ?, ?)");
  for (const o of offices) put.run(key, cc, o.name, lat + (o.dLat ?? 0), lon, o.kind ?? "company");
}

const row = (db: Database, name: string): any => db.query("SELECT * FROM candidates WHERE name = ?").get(name);
const all = (db: Database): any[] => db.query("SELECT * FROM candidates ORDER BY value DESC, name").all();

describe("the noise filter on OpenStreetMap offices", () => {
  test("an employer-like kind is kept, a law firm, a dentist, an embassy and a public office are not", () => {
    for (const kind of ["company", "it", "software", "telecommunication", "research", "engineer", "consulting", "financial"]) expect(plausibleOffice({ name: "Fennel Works", kind })).toBe(true);
    expect(plausibleOffice({ name: "Fennel Works", kind: "lawyer" })).toBe(false);
    expect(plausibleOffice({ name: "Fennel Works", kind: "government" })).toBe(false);
    for (const name of ["Madeup & Partners Law Firm", "Advokátní kancelář Nováková", "Dental Studio Birch", "Zubní ordinace Lipa", "Embassy of Nowhere", "Velvyslanectví Madeupu", "Ministerstvo něčeho", "Městský úřad Lípa", "Church of the Birch", "Základní škola Lípa", "Sdružení vlastníků", "Student Union"]) expect(plausibleOffice({ name, kind: "company" })).toBe(false);
    // Words inside a name do not drop it by accident.
    expect(plausibleOffice({ name: "Evident Systems", kind: "it" })).toBe(true);
    expect(plausibleOffice({ name: "Quadrant Data", kind: "it" })).toBe(true);
  });

  test("an unknown kind or a bare building needs a legal form in the name; a name that is too short or has no letters never counts", () => {
    expect(plausibleOffice({ name: "Fennel Works s.r.o.", kind: "" })).toBe(true);
    expect(plausibleOffice({ name: "Fennel Works GmbH", kind: "building" })).toBe(true);
    expect(plausibleOffice({ name: "Fennel Works", kind: "" })).toBe(false);
    expect(plausibleOffice({ name: "AB", kind: "company" })).toBe(false);
    expect(plausibleOffice({ name: "1234", kind: "company" })).toBe(false);
  });
});

describe("the Overpass step keeps the office kind", () => {
  test("the office tag, 'building' for a bare office building, empty when neither", () => {
    const el = (tags: Record<string, string>) => ({ lat: 50, lon: 14, tags: { name: "Fennel Works", ...tags } });
    const got = parseOverpass({ elements: [el({ office: "IT" }), el({ building: "office" }), el({ office: "company", building: "office" })] });
    expect(got.map((o) => o.kind)).toEqual(["it", "building", "company"]);
  });
});

describe("candidates from offices", () => {
  test("near home, the home country, a city looked at, anywhere else none: ranked in that order", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Near Works", kind: "it" }, { name: "Dental Studio Birch", kind: "company" }]);
    city(db, "brno", "CZ", 49.19, 16.61, [{ name: "Country Works", kind: "software" }]);
    city(db, "lyon", "FR", 45.76, 4.84, [{ name: "Seen Works", kind: "software" }, { name: "Unseen Works", kind: "software", dLat: 0.3 }]);
    recordViews(db, { west: 4, south: 45, east: 5, north: 46 }, [{ lat: 45.76, lng: 4.84 }], NOW);
    expect(db.query("SELECT spot FROM map_views").all()).toEqual([{ spot: spotOf(45.76, 4.84) }]);
    city(db, "oslo", "NO", 59.9, 10.75, [{ name: "Far Works", kind: "it" }]);
    buildCandidates(db, NOW);
    expect(row(db, "Near Works")).toMatchObject({ value: 108, state: "waiting" });
    expect(JSON.parse(row(db, "Near Works").reasons)).toEqual([{ src: "osm", text: "office in Prague" }]);
    expect(row(db, "Country Works").value).toBe(88);
    expect(row(db, "Seen Works").value).toBe(48);
    expect(row(db, "Unseen Works")).toBeNull();
    expect(row(db, "Far Works")).toBeNull();
    expect(row(db, "Dental Studio Birch")).toBeNull();
  });

  test("a city adds at most the 300 best offices, the kind of work first", () => {
    const db = fresh();
    const many = Array.from({ length: 400 }, (_, i) => ({ name: `Plain ${String(i).padStart(3, "0")} s.r.o.`, kind: "financial" }));
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Zeta Software", kind: "it" }, ...many]);
    buildCandidates(db, NOW);
    expect(all(db)).toHaveLength(MAX_PER_CITY);
    expect(row(db, "Zeta Software")).not.toBeNull();
  });
});

describe("candidates from postings", () => {
  test("a company of a stored posting on a plain feed, not followed, with the site and the place in the reason", () => {
    const db = fresh();
    post(db, { company: "Fennel Works", feed: "arbeitnow", place: "Brno, Czechia" });
    post(db, { company: "Followed Co", feed: "himalayas" });
    db.query("INSERT INTO companies (name, feed, slug) VALUES ('Followed Co', 'greenhouse', 'followedco')").run();
    post(db, { company: "Board Co", feed: "greenhouse" });
    post(db, { company: "Faraway Co", feed: "remotive", place: "Lyon, France" });
    buildCandidates(db, NOW);
    expect(JSON.parse(row(db, "Fennel Works").reasons)[0].text).toBe("a posting on Arbeitnow in Brno");
    expect(row(db, "Fennel Works").value).toBe(81);
    expect(row(db, "Followed Co")).toBeNull();
    expect(row(db, "Board Co")).toBeNull();
    // Outside the owner's scope (the home country): not a candidate.
    expect(row(db, "Faraway Co")).toBeNull();
  });

  test("the same company from an office and a posting is one candidate with both reasons, a second source and a fitting posting adding to the rank", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works s.r.o.", kind: "it" }, { name: "Quiet Works", kind: "it" }]);
    post(db, { company: "Fennel Works", feed: "remotive", title: "Data Engineer" });
    buildCandidates(db, NOW);
    const r = row(db, "Fennel Works s.r.o.");
    expect(JSON.parse(r.reasons).map((x: any) => x.src)).toEqual(["osm", "remotive"]);
    expect(r.value).toBe(100 + 30 + 10 + 1 + 8);
    expect(row(db, "Quiet Works").value).toBe(108);
    expect(all(db).map((c) => c.name)).toEqual(["Fennel Works s.r.o.", "Quiet Works"]);
  });

  test("a rebuild keeps the state and does not add the same company twice", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    expect(buildCandidates(db, NOW)).toBe(1);
    db.query("UPDATE candidates SET state = 'not_found', verdict_v = ?").run(VERDICT_V);
    expect(buildCandidates(db, NOW)).toBe(0);
    expect(all(db)).toHaveLength(1);
    expect(all(db)[0].state).toBe("not_found");
  });
});

const found = (o: Partial<Found> = {}): Found => ({ feed: "ashby", slug: "fennel", boardName: "Fennel Works", open: 90, inCountry: 36, fit: 4, how: "the name on Ashby", ...o });
const unread: NotFound = { notFound: true, tried: [], system: "workday" };

describe("the order of the waiting queue", () => {
  test("a remote posting open to the home country ranks above a far office, a remote posting for another country does not count", () => {
    const db = fresh();
    post(db, { company: "Remote Open Co", feed: "remotive", place: "Remote, Czechia", remote: true });
    post(db, { company: "Remote Closed Co", feed: "remotive", place: "Remote (US only)", remote: true });
    post(db, { company: "Local Co", feed: "remotive", place: "Brno, Czechia" });
    buildCandidates(db, NOW);
    expect(row(db, "Remote Closed Co")).toBeNull();
    expect(row(db, "Remote Open Co").value).toBe(76);
    expect(JSON.parse(row(db, "Remote Open Co").reasons)[0].text).toBe("a remote posting on Remotive open to Czechia");
    expect(all(db).map((c) => c.name)).toEqual(["Local Co", "Remote Open Co"]);
  });

  test("a remote posting that states no region counts when its facts say the company hires the home country", () => {
    const db = openDb(":memory:");
    ensurePerson(db);
    saveProfile(db, { home: "Prague, Czechia", scope: "anywhere", profile: { roles: ["data engineer"], skills: ["SQL"], years: 5, languages: ["English"], wishes: [], avoid: [] } }, NOW);
    post(db, { company: "Facts Yes Co", feed: "remotive", place: "Remote", remote: true, text: "We are hiring in Czechia and Slovakia." });
    post(db, { company: "Facts No Co", feed: "remotive", place: "Remote", remote: true, text: "We are hiring only in the United States." });
    post(db, { company: "Silent Co", feed: "remotive", place: "Remote", remote: true, text: "Join us." });
    readPending(db, NOW);
    buildCandidates(db, NOW);
    expect(all(db).map((c) => [c.name, c.value])).toEqual([["Facts Yes Co", 76], ["Facts No Co", 11], ["Silent Co", 11]]);
  });

  test("seen in several sources and a fitting posting move a candidate up within its tier; ties keep one stable order", () => {
    const db = fresh();
    city(db, "brno", "CZ", 49.19, 16.61, [{ name: "Plain Works" }, { name: "Alpha Works" }, { name: "Both Works" }, { name: "Fit Works" }, { name: "Zed Works" }]);
    post(db, { company: "Both Works", feed: "remotive", place: "Brno, Czechia", title: "Office Manager" });
    post(db, { company: "Fit Works", feed: "remotive", place: "Brno, Czechia", title: "Data Engineer" });
    buildCandidates(db, NOW);
    const names = all(db).map((c) => c.name);
    expect(names.slice(0, 2)).toEqual(["Fit Works", "Both Works"]);
    expect(names.slice(2)).toEqual(["Alpha Works", "Plain Works", "Zed Works"]);
    // The queue gives the same one every time.
    for (const key of ["fit works", "both works", "alpha works"]) {
      expect(nextCandidate(db, NOW)?.key).toBe(names[["fit works", "both works", "alpha works"].indexOf(key)]?.toLowerCase());
      db.query("UPDATE candidates SET state = 'resolving' WHERE company_key = ?").run(key);
    }
  });

  test("candidates that are stored already get the new rank at the next rebuild", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    buildCandidates(db, NOW);
    db.query("UPDATE candidates SET value = 60").run();
    buildCandidates(db, NOW);
    expect(row(db, "Fennel Works").value).toBe(108);
  });
});

describe("a not found is not final", () => {
  const seedOld = (db: Database, v: number): void => {
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    buildCandidates(db, NOW);
    const key = row(db, "Fennel Works").company_key;
    applyResolution(db, key, { notFound: true, tried: [] }, NOW);
    db.query("INSERT INTO company_resolutions (company_key, link, name, result, found, system, resolved_at) VALUES (?, '', 'Fennel Works', '{}', 0, '', ?)").run(key, NOW.toISOString());
    db.query("UPDATE candidates SET verdict_v = ? WHERE company_key = ?").run(v, key);
  };

  test("a not found keeps the version of the way that said it; a newer way asks it once more and drops the resolver's kept answer", () => {
    const db = fresh();
    seedOld(db, VERDICT_V - 1);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "not_found" });
    expect(askAgainOldVerdicts(db)).toBe(1);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "waiting", verdict_v: VERDICT_V });
    expect((db.query("SELECT COUNT(*) AS n FROM company_resolutions").get() as { n: number }).n).toBe(0);
    // Said again by the current way: it stays.
    applyResolution(db, row(db, "Fennel Works").company_key, { notFound: true, tried: [] }, NOW);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "not_found", verdict_v: VERDICT_V });
    expect(askAgainOldVerdicts(db)).toBe(0);
    expect(buildCandidates(db, NOW)).toBe(0);
    expect(row(db, "Fennel Works").state).toBe("not_found");
  });

  test("the rebuild does it", () => {
    const db = fresh();
    seedOld(db, 0);
    buildCandidates(db, NOW);
    expect(row(db, "Fennel Works").state).toBe("waiting");
  });

  test("migration 35: today's not founds count as the current version, found boards are counted again", () => {
    const db = new Database(":memory:");
    for (const m of MIGRATIONS.filter((x) => x.id <= 33)) db.run(m.sql);
    db.run("INSERT INTO candidates (company_key, name, state, created_at) VALUES ('a', 'A', 'not_found', 'x'), ('b', 'B', 'suggested', 'x'), ('c', 'C', 'suggested', 'x')");
    db.run("UPDATE candidates SET in_country = 4 WHERE company_key = 'c'");
    db.run("INSERT INTO board_probes (feed, slug, found, in_country_fit, asked_at) VALUES ('ashby', 'b', 1, 2, 'x'), ('ashby', 'z', 0, 0, 'x')");
    db.run("INSERT INTO company_resolutions (company_key, link, name, result, found, resolved_at) VALUES ('b', '', 'B', '{}', 1, 'x'), ('a', '', 'A', '{}', 0, 'x')");
    db.run(MIGRATIONS.find((x) => x.id === 35)?.sql ?? "");
    expect(db.query("SELECT company_key AS k, state, verdict_v AS v FROM candidates ORDER BY company_key").all()).toEqual([{ k: "a", state: "not_found", v: 1 }, { k: "b", state: "waiting", v: 0 }, { k: "c", state: "suggested", v: 0 }]);
    expect(db.query("SELECT slug, in_country_fit AS f FROM board_probes ORDER BY slug").all()).toEqual([{ slug: "b", f: -1 }, { slug: "z", f: 0 }]);
    expect(db.query("SELECT company_key AS k FROM company_resolutions").all()).toEqual([{ k: "a" }]);
  });
});

describe("the numbers of the search", () => {
  test("waiting, tried today, found, followed, and about how long the rest takes", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, Array.from({ length: 10 }, (_, i) => ({ name: `Works ${String.fromCharCode(65 + i)}`, kind: "it" })));
    buildCandidates(db, NOW);
    const keys = all(db).map((c) => c.company_key as string);
    applyResolution(db, keys[0] as string, found(), NOW);
    applyResolution(db, keys[1] as string, found(), NOW);
    markFollowed(db, keys[1] as string, { auto: true, now: NOW });
    db.query("INSERT INTO companies (name, feed, slug) VALUES ('Works', 'ashby', 'fennel')").run();
    applyResolution(db, keys[2] as string, { notFound: true, tried: [] }, NOW);
    db.query("INSERT INTO employers_bg_days (day, resolved, followed) VALUES ('2026-12-10', 3, 1), ('2026-12-09', 4, 0), ('2026-12-08', 5, 1)").run();
    const v = employersView(db, NOW);
    expect(v.progress).toMatchObject({ waiting: 7, triedToday: 3, found: 2, followed: 1, perDay: 5, left: "At about 5 a day, the rest takes about 2 days." });
  });

  test("without history it says so, and with nothing waiting it says that", () => {
    const db = fresh();
    expect(employersView(db, NOW).progress).toMatchObject({ waiting: 0, perDay: null, left: "Nothing is waiting." });
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    buildCandidates(db, NOW);
    expect(employersView(db, NOW).progress.left).toBe("Not enough tries yet to say how long the rest takes.");
  });
});

describe("following by itself", () => {
  test("the rule: open jobs in the home country and at least one of them fits the owner's roles", () => {
    expect(fitsOwner({ inCountry: 36, fit: 4 })).toBe(true);
    expect(fitsOwner({ inCountry: 36, fit: 0 })).toBe(false);
    expect(fitsOwner({ inCountry: 0, fit: 4 })).toBe(false);
    expect(fitsOwner({ inCountry: 5 })).toBe(false);
  });

  test("a result becomes a state: fits -> follow, found otherwise -> suggested, a system not read -> unreadable, no answer -> waits", () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, ["A", "B", "C", "D"].map((n) => ({ name: `${n} Works`, kind: "it" })));
    buildCandidates(db, NOW);
    const key = (n: string): string => row(db, n).company_key;
    expect(applyResolution(db, key("A Works"), found(), NOW)).toEqual({ state: "suggested", follow: true });
    expect(row(db, "A Works")).toMatchObject({ state: "suggested", summary: "Ashby · 90 open · 36 in Czechia · 4 your kind", feed: "ashby", slug: "fennel" });
    expect(applyResolution(db, key("B Works"), found({ fit: 0 }), NOW)).toEqual({ state: "suggested", follow: false });
    expect(applyResolution(db, key("C Works"), unread, NOW)).toEqual({ state: "unreadable", follow: false });
    expect(row(db, "C Works")).toMatchObject({ state: "unreadable", system: "workday" });
    expect(applyResolution(db, key("D Works"), { notFound: true, tried: [], incomplete: true }, NOW)).toEqual({ state: "waiting", follow: false });
  });
});

/** The worker with a fake resolver and a fake follow: nothing here has a network. */
function worker(db: Database, answers: Record<string, Resolution>, o: { busy?: () => boolean; turn?: Turn; resolve?: null } = {}) {
  const asked: string[] = [];
  const followed: { name: string; feed: string; slug: string }[] = [];
  const clock: Clock & { t: number } = { t: +NOW, now: () => clock.t, sleep: (ms: number) => ((clock.t += ms), Promise.resolve()) };
  const w = new EmployersBackground({
    db,
    clock,
    resolve:
      o.resolve === null
        ? null
        : async (ask) => {
            asked.push(ask.name);
            return answers[ask.name] ?? { notFound: true, tried: [] };
          },
    follow: async (f) => {
      followed.push(f);
      db.query("INSERT OR IGNORE INTO companies (name, feed, slug) VALUES (?, ?, ?)").run(f.name, f.feed, f.slug);
    },
    ...(o.busy ? { busy: o.busy } : {}),
    ...(o.turn ? { turn: o.turn } : {}),
  });
  w.start(false);
  return { w, asked, followed, clock };
}

describe("the worker", () => {
  const seed = (db: Database): void => city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }, { name: "Birch Works", kind: "it" }, { name: "Alder Works", kind: "it" }, { name: "Cedar Works", kind: "it" }]);

  test("it takes the best candidate first and follows a fitting board with the reason in words", async () => {
    const db = fresh();
    seed(db);
    post(db, { company: "Birch Works", feed: "remotive", title: "Data Engineer" });
    const t = worker(db, { "Birch Works": found({ slug: "birch" }), "Fennel Works": found({ slug: "fennel", fit: 0 }), "Alder Works": unread });
    expect(await t.w.tick()).toBe("worked");
    expect(t.asked).toEqual(["Birch Works"]);
    expect(t.followed).toEqual([{ name: "Birch Works", feed: "ashby", slug: "birch" }]);
    expect(row(db, "Birch Works")).toMatchObject({ state: "followed", auto: 1, note: "followed by newMonday on 2026-12-10: office in Prague, 36 jobs in Czechia, 4 your kind" });
    await t.w.tick();
    await t.w.tick();
    await t.w.tick();
    expect(t.followed).toHaveLength(1);
    expect(all(db).map((c) => [c.name, c.state])).toEqual([["Birch Works", "followed"], ["Alder Works", "unreadable"], ["Cedar Works", "not_found"], ["Fennel Works", "suggested"]]);
    expect(t.w.status().today).toEqual({ resolved: 4, followed: 1 });
  });

  test("a company that is hidden or was unfollowed is never resolved or followed again", async () => {
    const db = fresh();
    seed(db);
    buildCandidates(db, NOW);
    hide(db, row(db, "Fennel Works").company_key, NOW);
    noteUnfollowed(db, { name: "Birch Works" }, NOW);
    const t = worker(db, { "Alder Works": found({ slug: "alder" }), "Cedar Works": found({ slug: "cedar" }), "Fennel Works": found(), "Birch Works": found() });
    for (let i = 0; i < 6; i++) await t.w.tick();
    expect(t.asked.sort()).toEqual(["Alder Works", "Cedar Works"]);
    expect(row(db, "Fennel Works").state).toBe("hidden");
    expect(row(db, "Birch Works")).toMatchObject({ state: "hidden", note: "unfollowed by you" });
    // The data changes and the candidates are made again: still hidden.
    buildCandidates(db, NOW);
    expect(row(db, "Fennel Works").state).toBe("hidden");
  });

  test("the owner who unfollows a company newMonday followed: it becomes hidden and stays out", async () => {
    const db = fresh();
    seed(db);
    const t = worker(db, { "Alder Works": found({ slug: "alder" }), "Birch Works": unread, "Fennel Works": unread, "Cedar Works": unread });
    await t.w.tick();
    expect(row(db, "Alder Works").state).toBe("followed");
    db.query("DELETE FROM companies").run();
    buildCandidates(db, NOW);
    expect(row(db, "Alder Works")).toMatchObject({ state: "hidden", note: "followed by newMonday, then unfollowed by you" });
    for (let i = 0; i < 5; i++) await t.w.tick();
    expect(t.followed).toHaveLength(1);
  });

  test("a company the owner followed by hand is not a candidate any more and is not marked as ours", async () => {
    const db = fresh();
    seed(db);
    buildCandidates(db, NOW);
    db.query("INSERT INTO companies (name, feed, slug) VALUES ('Fennel Works', 'lever', 'fennelworks')").run();
    buildCandidates(db, NOW);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "followed", auto: 0 });
    const t = worker(db, {});
    for (let i = 0; i < 5; i++) await t.w.tick();
    expect(t.asked).not.toContain("Fennel Works");
  });

  test("a board the owner hides while it is being asked is not followed", async () => {
    const db = fresh();
    seed(db);
    buildCandidates(db, NOW);
    const key = row(db, "Fennel Works").company_key;
    const t = worker(db, {});
    // The owner hides the company in the middle of the resolver's work.
    (t.w as any).d.resolve = async () => (hide(db, key, NOW), found());
    post(db, { company: "Fennel Works", title: "Data Engineer" });
    buildCandidates(db, NOW);
    await t.w.tick();
    expect(t.followed).toEqual([]);
    expect(row(db, "Fennel Works").state).toBe("hidden");
  });

  test("a service that did not answer keeps the candidate waiting, asked again after an hour", async () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    const t = worker(db, { "Fennel Works": { notFound: true, tried: [], incomplete: true } });
    expect(await t.w.tick()).toBe("backoff");
    expect(row(db, "Fennel Works").state).toBe("waiting");
    expect(await t.w.tick()).toBe("idle");
    t.clock.t += 3_600_001;
    expect(await t.w.tick()).toBe("backoff");
    expect(t.asked).toHaveLength(2);
  });

  test("it does nothing while paused, busy, capped, at cap 0, without a network, or before it is started; the owner is told why", async () => {
    const db = fresh();
    seed(db);
    let busy = false;
    const t = worker(db, { "Fennel Works": unread }, { busy: () => busy });
    t.w.setPaused(true);
    expect(await t.w.tick()).toBe("paused");
    expect(t.w.status()).toMatchObject({ state: "paused", why: "paused by you", paused: true });
    t.w.setPaused(false);
    busy = true;
    expect(await t.w.tick()).toBe("busy");
    expect(t.w.status().state).toBe("paused");
    busy = false;
    db.query("UPDATE people SET employers_bg_cap = 1").run();
    expect(await t.w.tick()).toBe("worked");
    expect(await t.w.tick()).toBe("capped");
    expect(t.w.status().why).toContain("cap of 1");
    // The next day it goes on.
    t.clock.t += 86_400_000;
    expect(await t.w.tick()).toBe("worked");
    db.query("UPDATE people SET employers_bg_cap = 0").run();
    expect(await t.w.tick()).toBe("off");
    expect(t.asked).toHaveLength(2);
    expect(await worker(db, {}, { resolve: null }).w.tick()).toBe("off");
    const idle = new EmployersBackground({ db, resolve: async () => unread, follow: async () => undefined });
    expect(await idle.tick()).toBe("off");
  });

  test("the places worker's turn: it waits for it, and the two let each other go first", async () => {
    const db = fresh();
    seed(db);
    const turn = new Turn(() => 0);
    const t = worker(db, { "Fennel Works": unread }, { turn });
    expect(turn.take("places")).toBe(true);
    expect(await t.w.tick()).toBe("busy");
    expect(t.asked).toEqual([]);
    turn.give("places");
    // The places worker had the turn last and employers waits: places has to let it go first.
    expect(turn.take("places")).toBe(false);
    expect(await t.w.tick()).toBe("worked");
    expect(turn.heldBy()).toBeNull();
    expect(t.asked).toEqual(["Alder Works"]);
  });

  test("a wish of the other worker lapses, so a paused worker holds nobody back", () => {
    let t = 0;
    const turn = new Turn(() => t);
    expect(turn.take("employers")).toBe(true);
    turn.give("employers");
    expect(turn.take("places")).toBe(true);
    turn.give("places");
    expect(turn.take("employers")).toBe(true);
    turn.give("employers");
    // places asks, is refused (employers holds), and employers comes again while places waits
    expect(turn.take("places")).toBe(true);
    expect(turn.take("employers")).toBe(false);
    turn.give("places");
    expect(turn.take("employers")).toBe(true);
    turn.give("employers");
    expect(turn.take("places")).toBe(true);
    turn.give("places");
    t += 61_000;
    expect(turn.take("places")).toBe(true);
  });

  test("a short rest after every candidate: the places worker still gets its turn, through its wish", () => {
    expect(REST_MS).toBeLessThanOrEqual(5_000);
    const turn = new Turn(() => 0);
    expect(turn.take("employers")).toBe(true);
    expect(turn.take("places")).toBe(false);
    turn.give("employers");
    expect(turn.take("employers")).toBe(false);
    expect(turn.take("places")).toBe(true);
  });
});

describe("the API", () => {
  async function app(db: Database) {
    const adapters: any[] = [{ feed: "ashby", name: "Ashby", conditional: false, fetch: async () => ({ postings: [] }) }];
    const a = createApp(db, "/nonexistent-web-dir", { now: () => NOW, http: { getJson: async () => ({ json: {} }), getText: async () => ({ text: "" }) } as any, adapters });
    const get = async (p: string): Promise<any> => (await a(new Request(`http://x${p}`))).json();
    const send = async (m: string, p: string, b?: unknown): Promise<Response> => a(new Request(`http://x${p}`, { method: m, headers: { "content-type": "application/json" }, ...(b === undefined ? {} : { body: JSON.stringify(b) }) }));
    return { a, get, send };
  }

  test("suggestions come with why and what was found; follow and hide change them; the unread systems are counted", async () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, ["Fennel", "Birch", "Alder", "Cedar"].map((n) => ({ name: `${n} Works`, kind: "it" })));
    buildCandidates(db, NOW);
    const key = (n: string): string => row(db, n).company_key;
    applyResolution(db, key("Fennel Works"), found({ slug: "fennel" }), NOW);
    applyResolution(db, key("Birch Works"), found({ slug: "birch", fit: 0 }), NOW);
    applyResolution(db, key("Alder Works"), unread, NOW);
    applyResolution(db, key("Cedar Works"), unread, NOW);
    const { get, send } = await app(db);
    const v = await get("/api/employers");
    expect(v.suggested.map((s: any) => [s.name, s.why, s.found])).toEqual([
      ["Birch Works", "office in Prague", "Ashby · 90 open · 36 in Czechia"],
      ["Fennel Works", "office in Prague", "Ashby · 90 open · 36 in Czechia · 4 your kind"],
    ]);
    expect(v.unread).toEqual([{ system: "workday", label: "Workday", n: 2 }]);
    expect(v.status).toMatchObject({ state: "off", cap: 300 });

    expect((await send("POST", "/api/employers/hide", { key: key("Birch Works") })).status).toBe(200);
    const f = await send("POST", "/api/employers/follow", { key: key("Fennel Works") });
    expect(f.status).toBe(200);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "followed", auto: 0 });
    expect(db.query("SELECT name, feed, slug FROM companies WHERE name = 'Fennel Works'").all()).toEqual([{ name: "Fennel Works", feed: "ashby", slug: "fennel" }]);
    expect((await get("/api/employers")).suggested).toEqual([]);
    expect((await send("POST", "/api/employers/follow", { key: "nobody" })).status).toBe(404);
    expect((await send("POST", "/api/employers/follow", { key: key("Alder Works") })).status).toBe(400);
  });

  test("a company newMonday followed shows its reason in the companies list, and unfollowing it hides the candidate for good", async () => {
    const db = fresh();
    city(db, "prague", "CZ", 50.08, 14.43, [{ name: "Fennel Works", kind: "it" }]);
    const t = worker(db, { "Fennel Works": found({ slug: "fennel" }) });
    await t.w.tick();
    const { get, send } = await app(db);
    const rows = (await get("/api/sources/companies?scope=anywhere&q=Fennel")).companies;
    expect(rows).toHaveLength(1);
    expect(rows[0].addedBy.note).toBe("followed by newMonday on 2026-12-10: office in Prague, 36 jobs in Czechia, 4 your kind");
    expect((await send("DELETE", `/api/companies/${rows[0].id}`)).status).toBe(200);
    expect(row(db, "Fennel Works")).toMatchObject({ state: "hidden", note: "unfollowed by you" });
    expect((await get("/api/sources/companies?scope=anywhere&q=Fennel")).companies).toEqual([]);
    buildCandidates(db, NOW);
    expect(row(db, "Fennel Works").state).toBe("hidden");
  });

  test("the background setting: pause and the daily cap, with a refusal for a cap that is not allowed", async () => {
    const db = fresh();
    const { send } = await app(db);
    const r = await send("PUT", "/api/employers/background", { paused: true, cap: 50 });
    expect(await r.json()).toMatchObject({ paused: true, cap: 50 });
    expect((await send("PUT", "/api/employers/background", { cap: -1 })).status).toBe(400);
    expect((await send("PUT", "/api/employers/background", { cap: 1.5 })).status).toBe(400);
    expect((await send("PUT", "/api/employers/background", {})).status).toBe(400);
  });
});
