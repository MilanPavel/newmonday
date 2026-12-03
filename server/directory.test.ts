import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectDirectory, DIRECTORY_DIR, exportDirectory, formatLine, loadDirectory, loadFiles, officeProblem, parseLine, shippedSite, type DirCompany } from "./directory.ts";
import { openDb } from "./db.ts";
import { companyKey, mergeOffices } from "./placing.ts";

// Made-up companies and places only.
const tmp = (): string => mkdtempSync(join(tmpdir(), "newmonday-dir-"));
const NOW = new Date("2026-12-03T09:00:00Z");

const FENNEL: DirCompany = {
  id: "fennel-works",
  name: "Fennel Works",
  aliases: ["Fennel Works s.r.o."],
  site: "fennel.example",
  jobs: { system: "ashby", slug: "fennel" },
  offices: [{ city: "Brno", cc: "CZ", street: "Lipová 12", lat: 49.1951, lon: 16.6068, from: "site", checked: "2026-12-01" }],
  logo: { url: "https://fennel.example/icon.png", sha: "a".repeat(64) },
};
const QUILL: DirCompany = {
  id: "quill-labs",
  name: "Quill Labs",
  aliases: [],
  site: "quill.example",
  jobs: null,
  offices: [{ city: "Ostrava", cc: "CZ", street: "", lat: 49.8209, lon: 18.2625, from: "wikidata", checked: "2026-12-02" }],
  logo: null,
};
const ZED: DirCompany = { id: "zed-co", name: "Zed Co", aliases: [], site: "zed.example", jobs: null, offices: [], logo: null };

const put = (dir: string, file: string, cs: DirCompany[]): void => writeFileSync(join(dir, file), `${cs.map(formatLine).join("\n")}\n`);
const offices = (db: Database, name: string) =>
  db.query("SELECT city, address, source, shipped_from AS sf, lat, lon FROM company_offices WHERE company_key = ? ORDER BY id").all(companyKey(name)) as { city: string; address: string; source: string; sf: string; lat: number; lon: number }[];
const own = (db: Database, name: string, address: string, city: string, source: string, lat: number | null = 1, lon: number | null = 2) =>
  db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES (?, ?, 'x', ?, ?, ?, 'Czechia', ?, ?, '2026-11-01T00:00:00Z', ?)").run(companyKey(name), name, address, city, city.toLowerCase(), lat, lon, source);

describe("company directory", () => {
  test("migration 33 makes the tables", () => {
    const db = openDb(":memory:");
    expect((db.query("SELECT id FROM schema_migrations WHERE id = 33").get() as { id: number } | null)?.id).toBe(33);
  });

  test("a line round trips with a fixed key order", () => {
    const line = formatLine(FENNEL);
    expect(line.startsWith('{"id":"fennel-works","name":"Fennel Works","aliases":')).toBe(true);
    expect(Object.keys(JSON.parse(line) as object)).toEqual(["id", "name", "aliases", "site", "jobs", "offices", "logo"]);
    expect(parseLine(line)).toEqual(FENNEL);
  });

  test("export then load gives the same facts", () => {
    const dir = tmp();
    put(dir, "f.jsonl", [FENNEL]);
    put(dir, "q.jsonl", [QUILL]);
    const a = openDb(":memory:");
    expect(loadDirectory(a, dir, NOW).companies).toBe(2);
    const out = tmp();
    exportDirectory(a, out);
    expect(readdirSync(out).sort()).toEqual(["f.jsonl", "q.jsonl"]);
    expect(readFileSync(join(out, "f.jsonl"), "utf8")).toBe(readFileSync(join(dir, "f.jsonl"), "utf8"));
    expect(readFileSync(join(out, "q.jsonl"), "utf8")).toBe(readFileSync(join(dir, "q.jsonl"), "utf8"));
    // The facts also come back through a second database.
    const b = openDb(":memory:");
    loadDirectory(b, out, NOW);
    expect(collectDirectory(b)).toEqual(collectDirectory(a));
    expect(collectDirectory(b).map((c) => c.id)).toEqual(["fennel-works", "quill-labs"]);
  });

  test("export is deterministic and sorted, and files that are not needed go", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    put(dir, "z.jsonl", [ZED]);
    put(dir, "f.jsonl", [FENNEL]);
    loadDirectory(db, dir, NOW);
    const out = tmp();
    writeFileSync(join(out, "x.jsonl"), "old\n");
    const first = exportDirectory(db, out);
    expect(first.removed).toEqual(["x.jsonl"]);
    const second = exportDirectory(db, out);
    expect(second.written).toEqual([]);
    expect(first.files).toEqual(["f.jsonl", "z.jsonl"]);
  });

  test("the app's own facts are exported, with nothing about a person", () => {
    const db = openDb(":memory:");
    own(db, "Fennel Works", "Lipová 12", "Brno", "osm");
    own(db, "Fennel Works", "Home street 1", "Brno", "hand");
    own(db, "Fennel Works", "Text street 1", "Brno", "text");
    own(db, "Fennel Works", "No point", "Brno", "page", null, null);
    db.query("INSERT INTO companies (name, feed, slug) VALUES ('Fennel Works', 'greenhouse', 'fennel')").run();
    db.query("INSERT INTO company_facts (company_key, website, fetched_at) VALUES (?, 'https://www.fennel.example/', '2026-12-01T00:00:00Z')").run(companyKey("Fennel Works"));
    db.query("INSERT INTO candidates (company_key, name, state, created_at, note, reasons) VALUES ('nobody', 'Nobody Inc', 'hidden', '2026-12-01T00:00:00Z', 'my private note', '[]')").run();
    const all = collectDirectory(db);
    expect(all.map((c) => c.id)).toEqual(["fennel-works"]);
    const c = all[0] as DirCompany;
    expect(c.site).toBe("fennel.example");
    expect(c.jobs).toEqual({ system: "greenhouse", slug: "fennel" });
    // Only the OpenStreetMap office: the hand-typed one is left out, the text one is not a company address, the one without a point has nothing to place.
    expect(c.offices.map((o) => [o.street, o.from])).toEqual([["Lipová 12", "osm"]]);
    const text = JSON.stringify(all);
    for (const bad of ["Home street", "private note", "Nobody", "followed", "score"]) expect(text).not.toContain(bad);
  });

  test("shipped offices are stored as 'shipped', with the original source kept", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    put(dir, "f.jsonl", [FENNEL]);
    loadDirectory(db, dir, NOW);
    expect(offices(db, "Fennel Works")).toEqual([{ city: "Brno", address: "Lipová 12", source: "shipped", sf: "site", lat: 49.1951, lon: 16.6068 }]);
    expect(shippedSite(db, companyKey("Fennel Works"))).toBe("https://fennel.example");
  });

  test("trust order: a shipped office never replaces the app's own, by hand or found", () => {
    for (const source of ["hand", "osm"]) {
      const db = openDb(":memory:");
      own(db, "Fennel Works", "Lipová 12", "Brno", source, 10, 20);
      const dir = tmp();
      put(dir, "f.jsonl", [FENNEL]);
      loadDirectory(db, dir, NOW);
      expect(offices(db, "Fennel Works")).toEqual([{ city: "Brno", address: "Lipová 12", source, sf: "", lat: 10, lon: 20 }]);
    }
    // The same street spelt another way is the same office.
    const db = openDb(":memory:");
    own(db, "Fennel Works", "LIPOVA 12", "Brno", "hand", 10, 20);
    const dir = tmp();
    put(dir, "f.jsonl", [FENNEL]);
    loadDirectory(db, dir, NOW);
    expect(offices(db, "Fennel Works").map((o) => o.source)).toEqual(["hand"]);
    // A different office of the company is added next to it, and sorts after the app's own.
    const dir2 = tmp();
    put(dir2, "f.jsonl", [{ ...FENNEL, offices: [{ ...(FENNEL.offices[0] as DirCompany["offices"][0]), street: "Dubová 3" }] }]);
    loadDirectory(db, dir2, NOW);
    expect(offices(db, "Fennel Works").map((o) => o.source)).toEqual(["hand", "shipped"]);
  });

  test("a later find of the app replaces a shipped office with the same address", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    put(dir, "f.jsonl", [FENNEL]);
    loadDirectory(db, dir, NOW);
    own(db, "Fennel Works", "lipova 12", "Brno", "osm", 11, 22);
    mergeOffices(db);
    expect(offices(db, "Fennel Works").map((o) => [o.source, o.lat])).toEqual([["osm", 11]]);
  });

  test("a second start adds nothing, and a changed file adds only the changed lines", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    put(dir, "f.jsonl", [FENNEL]);
    put(dir, "q.jsonl", [QUILL]);
    expect(loadDirectory(db, dir, NOW)).toMatchObject({ files: 2, unchanged: 0, companies: 2, offices: 2 });
    const again = loadDirectory(db, dir, NOW);
    expect(again).toMatchObject({ files: 2, unchanged: 2, companies: 0, offices: 0 });
    // A new company in a file: only it is applied.
    const more = { ...FENNEL, id: "fig-corp", name: "Fig Corp", aliases: [] };
    put(dir, "f.jsonl", [FENNEL, more]);
    expect(loadDirectory(db, dir, NOW)).toMatchObject({ unchanged: 1, companies: 1 });
    // A changed line moves the office; the old shipped one goes.
    put(dir, "f.jsonl", [{ ...FENNEL, offices: [{ ...(FENNEL.offices[0] as DirCompany["offices"][0]), street: "Dubová 3" }] }, more]);
    expect(loadDirectory(db, dir, NOW).companies).toBe(1);
    expect(offices(db, "Fennel Works").map((o) => o.address)).toEqual(["Dubová 3"]);
    expect(db.query("SELECT COUNT(*) AS n FROM company_directory").get()).toEqual({ n: 3 });
  });

  test("a bad line is skipped and reported, the rest loads", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    const bad = [
      "{not json",
      '{"id":"Bad Id","name":"X"}',
      '{"id":"no-name","name":""}',
      JSON.stringify({ ...FENNEL, id: "wrong-point", name: "Wrong Point", offices: [{ ...(FENNEL.offices[0] as object), lat: 123 }] }),
      '["array"]',
    ];
    writeFileSync(join(dir, "f.jsonl"), `${formatLine(FENNEL)}\n${bad.join("\n")}\n\n${formatLine(QUILL)}\n`);
    const r = loadDirectory(db, dir, NOW);
    expect(r.companies).toBe(2);
    expect(r.skipped.map((s) => s.line)).toEqual([2, 3, 4, 5, 6]);
    expect(r.skipped.every((s) => s.file === "f.jsonl" && s.reason)).toBe(true);
    // The same file again is not read again, and loads without a throw.
    expect(loadDirectory(db, dir, NOW).unchanged).toBe(1);
  });

  test("a missing directory loads nothing", () => {
    expect(loadDirectory(openDb(":memory:"), join(tmp(), "nope"), NOW)).toEqual({ files: 0, unchanged: 0, companies: 0, offices: 0, removed: 0, skipped: [] });
  });

  test("the files that ship with the repo load without a skipped line, and export back the same", () => {
    const db = openDb(":memory:");
    const r = loadDirectory(db, DIRECTORY_DIR, NOW);
    expect(r.skipped).toEqual([]);
    expect(r.companies).toBeGreaterThan(50);
    const out = tmp();
    exportDirectory(db, out);
    for (const f of readdirSync(out)) expect(readFileSync(join(out, f), "utf8")).toBe(readFileSync(join(DIRECTORY_DIR, f), "utf8"));
  });

  test("every shipped office lies near its city, in its city's country", () => {
    const offices = loadFiles(DIRECTORY_DIR).flatMap((c) => c.offices.map((o) => ({ id: c.id, ...o })));
    expect(offices.length).toBeGreaterThan(40);
    expect(offices.map((o) => [o.id, officeProblem(o)]).filter((x) => x[1])).toEqual([]);
  });

  test("an office far from its city, or in another country, is a problem", () => {
    expect(officeProblem({ city: "Brno", cc: "CZ", lat: 49.2, lon: 16.6 })).toBeNull();
    expect(officeProblem({ city: "Brno", cc: "CZ", lat: 50.08, lon: 14.43 })).toContain("km");
    expect(officeProblem({ city: "Brno", cc: "DE", lat: 49.2, lon: 16.6 })).toContain("CZ");
    expect(officeProblem({ city: "Nowhereville", cc: "CZ", lat: 1, lon: 1 })).toBeNull();
  });

  test("an install that loaded wrong offices loses them: the shipped row goes, the app's own stays, postings are placed again", () => {
    const db = openDb(":memory:");
    const dir = tmp();
    const wrong = { ...FENNEL, offices: [{ city: "Brno", cc: "CZ", street: "Lipová 12", lat: 37.77, lon: -122.4, from: "wikidata", checked: "2026-12-01" }] };
    put(dir, "f.jsonl", [wrong]);
    loadDirectory(db, dir, NOW);
    own(db, "Fennel Works", "Typed 1", "Brno", "hand", 10, 20);
    own(db, "Quill Labs", "Own 1", "Ostrava", "osm", 11, 22);
    db.query("INSERT INTO postings (feed, feed_id, source, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen, remote, place_how, places) VALUES ('remotive', 'p1', '', 'Fennel Works', 'Engineer', 'https://jobs.example.test/1', 'Brno', 'near', 50, '', '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z', 0, '', ?)").run(JSON.stringify([{ city: "Brno", cc: "CZ", lat: 49.2, lon: 16.6 }]));
    const row = () => db.query("SELECT lat, office_id AS office FROM postings").get() as { lat: number | null; office: number | null };
    const shippedId = (db.query("SELECT id FROM company_offices WHERE source = 'shipped'").get() as { id: number }).id;
    db.query("UPDATE postings SET office_id = ?, lat = 37.77, lon = -122.4, place_how = 'office'").run(shippedId);
    // The fixed file no longer has the office.
    put(dir, "f.jsonl", [{ ...FENNEL, offices: [] }]);
    const r = loadDirectory(db, dir, NOW);
    expect(r.removed).toBe(1);
    expect(offices(db, "Fennel Works").map((o) => o.source)).toEqual(["hand"]);
    expect(offices(db, "Quill Labs").map((o) => o.source)).toEqual(["osm"]);
    expect(row().office).not.toBe(shippedId);
    expect(row().lat).not.toBe(37.77);
    // A company that is gone from the files loses what shipped for it, and nothing else.
    put(dir, "q.jsonl", [QUILL]);
    loadDirectory(db, dir, NOW);
    expect(offices(db, "Quill Labs").map((o) => o.source).sort()).toEqual(["osm", "shipped"]);
    writeFileSync(join(dir, "q.jsonl"), "");
    expect(loadDirectory(db, dir, NOW).removed).toBe(1);
    expect(offices(db, "Quill Labs").map((o) => o.source)).toEqual(["osm"]);
    expect(db.query("SELECT COUNT(*) AS n FROM company_directory WHERE company_key = ?").get(companyKey("Quill Labs"))).toEqual({ n: 0 });
  });
});
