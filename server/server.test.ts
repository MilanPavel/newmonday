import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { MIGRATIONS, migrate } from "./migrations.ts";

const tables = (db: ReturnType<typeof openDb>) =>
  db
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => (r as { name: string }).name);

describe("migrations", () => {
  test("create the tables on an empty file and do nothing the second time", () => {
    const db = openDb(":memory:");
    expect(tables(db)).toEqual(["activity_log", "application_history", "applications", "board_probes", "candidates", "careers_pages", "companies", "company_directory", "company_facts", "company_logos", "company_office_runs", "company_offices", "company_resolutions", "company_runs", "debrief_questions", "debriefs", "directory_files", "drill_answers", "drills", "employers_bg_days", "feed_runs", "geocode_cache", "http_cache", "ingest_runs", "jobs", "map_views", "matches", "mcp_runs", "mcp_sites", "meta", "nights", "osm_lookups", "overpass_cities", "overpass_offices", "people", "place_steps", "places_bg_days", "places_queue", "posting_dismissals", "posting_dupes", "posting_sources", "postings", "prep_packs", "prep_questions", "preparations", "rehearsal_messages", "rehearsals", "remote_facts", "robots_files", "runs", "schema_migrations", "stories", "wikidata_seats"]);
    expect(migrate(db)).toEqual([]);
    expect((db.query("SELECT COUNT(*) AS n FROM schema_migrations").get() as { n: number }).n).toBe(MIGRATIONS.length);
  });

  test("every table of a person's rows has the person column", () => {
    const db = openDb(":memory:");
    for (const t of ["matches", "applications", "runs"]) {
      const cols = db
        .query(`PRAGMA table_info(${t})`)
        .all()
        .map((c) => (c as { name: string }).name);
      expect(cols).toContain("person");
    }
  });
});

describe("api", () => {
  const app = createApp(openDb(":memory:"), "/nonexistent-web-dir");
  const get = async (path: string) => {
    const res = await app(new Request(`http://x${path}`));
    return { status: res.status, body: await res.json() };
  };

  test("health", async () => {
    expect(await get("/api/health")).toEqual({ status: 200, body: { ok: true, researcher: "unknown" } });
  });

  test("stats are zeros at first", async () => {
    const { status, body } = await get("/api/stats");
    expect(status).toBe(200);
    expect(body).toEqual({ read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", home: "", nightHour: 2, nextNight: expect.any(String), role: "admin" });
  });

  test("me is null before step 0", async () => {
    expect(await get("/api/me")).toEqual({ status: 200, body: { me: null, role: "admin" } });
  });

  test("an unknown api path is 404 and a post is refused", async () => {
    expect((await get("/api/nope")).status).toBe(404);
    expect((await app(new Request("http://x/api/stats", { method: "POST" }))).status).toBe(405);
  });

  test("the page route says to build when there is no build", async () => {
    expect((await get("/")).status).toBe(503);
  });
});
