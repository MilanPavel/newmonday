/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { MIGRATIONS } from "./migrations.ts";
import { isAdminPath } from "./people.ts";

const get = (app: ReturnType<typeof createApp>, path: string, method = "GET", body?: unknown) =>
  app(new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }));

const withTwo = () => {
  const db = openDb(":memory:");
  db.run("INSERT INTO people (id, name) VALUES (1, 'First')");
  db.run("INSERT INTO people (id, name) VALUES (2, 'Second')");
  return db;
};

describe("roles (22.31.1)", () => {
  test("migration 31 makes the person who was there admin, and the first person of a new file too", () => {
    const db = openDb(":memory:");
    expect(MIGRATIONS.some((m) => m.id === 31)).toBe(true);
    db.run("INSERT INTO people (id, name) VALUES (1, 'First')");
    db.run("INSERT INTO people (id, name) VALUES (2, 'Second')");
    expect(db.query("SELECT id, role FROM people ORDER BY id").all()).toEqual([
      { id: 1, role: "admin" },
      { id: 2, role: "member" },
    ]);
  });

  test("the admin paths are the Sources ones; Today and the profile keep what they read", () => {
    for (const p of ["/api/sources", "/api/sources/feeds", "/api/employers", "/api/companies", "/api/directory", "/api/directory/lookup", "/api/places/queue", "/api/run/history", "/api/run/stage/score", "/api/people"]) expect(isAdminPath(p, "GET"), p).toBe(true);
    expect(isAdminPath("/api/run", "POST")).toBe(true);
    for (const p of ["/api/today", "/api/stats", "/api/me", "/api/mcp", "/api/run/now", "/api/run/events", "/api/run/settings", "/api/map"]) expect(isAdminPath(p, "GET"), p).toBe(false);
    expect(isAdminPath("/api/run", "GET")).toBe(false);
  });

  test("an admin reaches the admin routes; a member gets 403 with a plain problem", async () => {
    const db = withTwo();
    const admin = createApp(db, "/nowhere");
    expect((await get(admin, "/api/sources")).status).toBe(200);
    expect(((await (await get(admin, "/api/stats")).json()) as any).role).toBe("admin");
    const member = createApp(db, "/nowhere", { person: 2 });
    for (const [path, method] of [["/api/sources", "GET"], ["/api/sources/feeds", "GET"], ["/api/companies", "GET"], ["/api/places/queue", "GET"], ["/api/run", "POST"], ["/api/people", "GET"]] as const) {
      const res = await get(member, path, method);
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as any).error).toContain("admin");
    }
    expect(((await (await get(member, "/api/stats")).json()) as any).role).toBe("member");
    expect((await get(member, "/api/today")).status).toBe(200);
  });

  test("a person that is no row is a member, not an admin", async () => {
    const app = createApp(withTwo(), "/nowhere", { person: 99 });
    expect((await get(app, "/api/sources")).status).toBe(403);
  });

  test("an admin changes a role; the last admin stays and the answer says why", async () => {
    const db = withTwo();
    const app = createApp(db, "/nowhere");
    const people = (await (await get(app, "/api/people")).json()) as any;
    expect(people.people.map((p: any) => [p.id, p.role, p.you])).toEqual([[1, "admin", true], [2, "member", false]]);
    const last = await get(app, "/api/people/1", "PUT", { role: "member" });
    expect(last.status).toBe(409);
    expect(((await last.json()) as any).error).toContain("last admin");
    expect((await get(app, "/api/people/2", "PUT", { role: "admin" })).status).toBe(200);
    expect((await get(app, "/api/people/2", "PUT", { role: "boss" })).status).toBe(400);
    expect((await get(app, "/api/people/7", "PUT", { role: "member" })).status).toBe(404);
    expect((await get(app, "/api/people/1", "PUT", { role: "member" })).status).toBe(200);
    expect(db.query("SELECT role FROM people ORDER BY id").all()).toEqual([{ role: "member" }, { role: "admin" }]);
    // The first row is a member now, so this server (which uses the first row) refuses the admin routes.
    expect((await get(app, "/api/people")).status).toBe(403);
  });

  test("with no person yet the server is the admin's: nobody else could be using it", async () => {
    const app = createApp(openDb(":memory:"), "/nowhere");
    expect(((await (await get(app, "/api/stats")).json()) as any).role).toBe("admin");
  });
});
