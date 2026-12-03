import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { parseRange, tilesPathFor } from "./map.ts";

let dir = "";
let file = "";
const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "nm-map-"));
  file = join(dir, "map.pmtiles");
  writeFileSync(file, bytes);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const call = (app: ReturnType<typeof createApp>, path: string, headers: Record<string, string> = {}, method = "GET") => app(new Request(`http://x${path}`, { method, headers }));

describe("which tiles", () => {
  test("online without a file", async () => {
    const app = createApp(openDb(":memory:"), "/nonexistent-web-dir", { tilesFile: join(dir, "missing.pmtiles") });
    const body = (await (await call(app, "/api/map")).json()) as { tiles: string; file: string | null; home: unknown };
    expect(body.tiles).toBe("online");
    expect(body.file).toBeNull();
    expect(body.home).toBeNull();
    expect((await call(app, "/api/map/tiles.pmtiles")).status).toBe(404);
  });

  test("offline when the file is there", async () => {
    const app = createApp(openDb(":memory:"), "/nonexistent-web-dir", { tilesFile: file });
    const body = (await (await call(app, "/api/map")).json()) as { tiles: string; file: string; bytes: number };
    expect(body).toMatchObject({ tiles: "offline", file: "/api/map/tiles.pmtiles", bytes: 1000 });
  });

  test("the home point comes with the radius once a home is set", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO people (name, home_place, scope, radius_km) VALUES ('p', 'Prague, Czechia', 'near', 25)");
    const body = (await (await call(createApp(db, "/x"), "/api/map")).json()) as { home: { lat: number; lon: number; radiusKm: number } | null };
    expect(body.home?.radiusKm).toBe(25);
    expect(body.home?.lat).toBeCloseTo(50.08, 0);
    const b = (body.home as unknown as { countryBounds: number[] }).countryBounds;
    expect(b[0]).toBeLessThan(13);
    expect(b[2]).toBeGreaterThan(17);
  });

  test("the map starts fitted to the open on-site jobs within the radius; none, and there is no box", async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO people (name, home_place, scope, radius_km) VALUES ('p', 'Prague, Czechia', 'near', 25)");
    const get = async () => ((await (await call(createApp(db, "/x"), "/api/map")).json()) as { home: { jobsBox: number[] | null } }).home.jobsBox;
    expect(await get()).toBeNull();
    const add = (lat: number, lon: number, o: { remote?: number; closed?: boolean } = {}) =>
      db.query("INSERT INTO postings (feed, feed_id, source, company, title, url, place_label, scope_class, prescore, text, first_seen, last_seen, closed_at, remote, lat, lon) VALUES ('f', ?, '', 'Co', 'T', ?, '', 'near', 1, '', 'x', 'x', ?, ?, ?, ?)").run(`i${lat}${lon}`, `u${lat}${lon}`, o.closed ? "x" : null, o.remote ?? 0, lat, lon);
    add(50.05, 14.4);
    add(50.1, 14.5);
    add(49.2, 16.6); // Brno: outside the radius
    add(50.07, 14.45, { remote: 1 });
    add(50.06, 14.42, { closed: true });
    expect(await get()).toEqual([14.4, 50.05, 14.5, 50.1]);
  });

  test("the file sits next to the database", () => {
    expect(tilesPathFor("/data/newmonday.db")).toBe("/data/map.pmtiles");
    expect(tilesPathFor(":memory:")).toBeNull();
  });
});

describe("the tiles file over HTTP", () => {
  const app = createApp(openDb(":memory:"), "/nonexistent-web-dir", { tilesFile: join(tmpdir(), "x") });
  const served = () => createApp(openDb(":memory:"), "/nonexistent-web-dir", { tilesFile: file });

  test("a range answers 206 with exactly those bytes", async () => {
    const res = await call(served(), "/api/map/tiles.pmtiles", { range: "bytes=10-19" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/1000");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes.slice(10, 20));
  });

  test("open-ended and suffix ranges", async () => {
    const tail = await call(served(), "/api/map/tiles.pmtiles", { range: "bytes=-5" });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(995));
    const open = await call(served(), "/api/map/tiles.pmtiles", { range: "bytes=990-" });
    expect(open.headers.get("content-range")).toBe("bytes 990-999/1000");
  });

  test("a range past the end is 416, no range is the whole file", async () => {
    expect((await call(served(), "/api/map/tiles.pmtiles", { range: "bytes=5000-6000" })).status).toBe(416);
    const all = await call(served(), "/api/map/tiles.pmtiles");
    expect(all.status).toBe(200);
    expect((await all.arrayBuffer()).byteLength).toBe(1000);
    expect((await call(app, "/api/map/tiles.pmtiles")).status).toBe(404);
  });

  test("parseRange", () => {
    expect(parseRange(null, 10)).toBeNull();
    expect(parseRange("bytes=2-4", 10)).toEqual([2, 4]);
    expect(parseRange("bytes=2-99", 10)).toEqual([2, 9]);
    expect(parseRange("bytes=-0", 10)).toBe("bad");
    expect(parseRange("bytes=9-3", 10)).toBe("bad");
    expect(parseRange("items=1-2", 10)).toBeNull();
  });
});
