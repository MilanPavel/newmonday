/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { HttpError, type Http } from "./feeds/types.ts";
import type { Geocoder } from "./geocode.ts";
import type { Fetch } from "./placeSources.ts";

// Made-up companies only. Every outside request goes to `net`; no model is asked.

const j = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const html = (s: string): Response => new Response(s, { headers: { "content-type": "text/html" } });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3, 4]);

function net() {
  const seen: string[] = [];
  const routes: [RegExp, (url: string) => Response][] = [];
  const fetch: Fetch = async (url) => {
    seen.push(url);
    const hit = routes.find(([re]) => re.test(url));
    return hit ? hit[1](url) : new Response("not found", { status: 404 });
  };
  return { fetch, seen, on: (re: RegExp, a: (url: string) => Response) => void routes.unshift([re, a]) };
}

const geo: Geocoder = { name: "nominatim", lookup: async () => ({ lat: 50.0812, lon: 14.4254, rank: 30, display: "Sample Road 12, Prague" }) };

const setup = () => {
  const db = openDb(":memory:");
  db.run("INSERT INTO people (id, name) VALUES (1, 'First')");
  db.run("INSERT INTO people (id, name) VALUES (2, 'Second')");
  const n = net();
  n.on(/boards-api\.greenhouse\.io\/v1\/boards\/madeup\/jobs/, () => j({ jobs: [{ id: 1, title: "Role", absolute_url: "https://boards.greenhouse.io/madeup/jobs/1", location: { name: "Prague, Czechia" }, updated_at: "2026-11-30T00:00:00Z" }] }));
  n.on(/boards-api\.greenhouse\.io\/v1\/boards\/madeup$/, () => j({ name: "Madeup" }));
  const http: Http = {
    async getJson(url) {
      const res = await n.fetch(url);
      if (!res.ok) throw new HttpError(res.status, url);
      return { json: await res.json() };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "nm-dir-"));
  const noWait = { now: () => 0, sleep: async () => undefined };
  const make = (person?: number) => createApp(db, "/nowhere", { http, resolveFetch: n.fetch, resolveClock: noWait, geocoder: geo, directoryDir: dir, lookupGapMs: 0, ...(person ? { person } : {}) });
  const call = (app: ReturnType<typeof createApp>, path: string, body?: unknown) => app(new Request(`http://x${path}`, { method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }));
  const app = make();
  const member = make(2);
  // The app follows its default boards when it starts; these tests count only their own companies.
  db.run("DELETE FROM companies");
  return { db, n, dir, app, member, call };
};

const seed = (db: Database) => {
  db.run("INSERT INTO company_directory (company_key, id, name, site, jobs_system, jobs_slug, logo_url, line_sha) VALUES ('birch labs', 'birch-labs', 'Birch Labs', 'birch.example.test', 'ashby', 'birch', 'https://birch.example.test/i.png', 'x')");
  db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source, shipped_from) VALUES ('birch labs', 'Birch Labs', 'Prague', 'Sample Road 1', 'Prague', 'prague', 'Czechia', 50.08, 14.43, '2026-12-01T00:00:00.000Z', 'shipped', 'site')");
  db.run("INSERT INTO companies (name, feed, slug) VALUES ('Larch Works', 'lever', 'larch')");
  db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES ('larch works', 'Larch Works', 'Brno', 'Larch Works', 'Brno', 'brno', 'Czechia', 49.19, 16.6, '2026-11-28T00:00:00.000Z', 'osm')");
  db.run("INSERT INTO company_facts (company_key, website, fetched_at) VALUES ('larch works', 'https://www.larch.example.test/', '2026-11-28')");
  db.run("INSERT INTO company_logos (company_key, mime, image, fetched_at) VALUES ('larch works', 'image/png', x'89504e470d0a1a0a0000000001020304', '2026-11-28')");
  db.run("INSERT INTO candidates (company_key, name, feed, slug, created_at) VALUES ('fir co', 'Fir Co', 'greenhouse', 'fir', '2026-11-20')");
  db.run("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, lat, lon, found_at, source) VALUES ('fir co', 'Fir Co', 'Typed address', 'Mill Street 4', 'Ostrava', 'ostrava', 'Czechia', 49.83, 18.28, '2026-11-14T00:00:00.000Z', 'hand')");
};

describe("only an admin (22.31.7)", () => {
  test("a member gets 403 on the directory, the lookup and the export", async () => {
    const { member, call } = setup();
    for (const [path, body] of [["/api/directory", undefined], ["/api/directory/lookup", { step: "site", line: "Madeup" }], ["/api/directory/export", {}]] as const) {
      const res = await call(member, path, body);
      expect(res.status, path).toBe(403);
    }
  });
});

describe("the directory table", () => {
  test("one row per company with where it is known from, and real counts", async () => {
    const { db, app, call } = setup();
    seed(db);
    const out: any = await (await call(app, "/api/directory")).json();
    expect(out.counts).toEqual({ companies: 3, shipped: 1, followed: 1, withAddress: 3, withLogo: 2, noAddress: 0, noLogo: 1, byHand: 1 });
    const by = Object.fromEntries(out.rows.map((r: any) => [r.name, r]));
    expect(by["Birch Labs"]).toMatchObject({ site: "birch.example.test", known: "shipped", logo: true, jobs: { system: "ashby", followed: false }, offices: { count: 1, first: "Prague · Sample Road 1" } });
    expect(by["Larch Works"]).toMatchObject({ site: "larch.example.test", known: "found", from: "OpenStreetMap", jobs: { system: "lever", followed: true }, offices: { count: 1, first: "Brno" }, checked: "2026-11-28" });
    expect(by["Fir Co"]).toMatchObject({ known: "hand", logo: false, jobs: { system: "greenhouse", followed: false } });
    expect(out.rows.map((r: any) => r.name)).toEqual(["Birch Labs", "Fir Co", "Larch Works"]);
  });

  test("the filters, the search and the paging are done here", async () => {
    const { db, app, call } = setup();
    seed(db);
    db.run("INSERT INTO company_facts (company_key, website, fetched_at) VALUES ('plain co', 'https://plain.example.test', '2026-12-01')");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Plain Co', 'workable', 'plain')");
    const get = async (qs: string): Promise<any> => (await call(app, `/api/directory${qs}`)).json();
    expect((await get("?filter=no-address")).rows.map((r: any) => r.name)).toEqual(["Plain Co"]);
    expect((await get("?filter=no-logo")).total).toBe(2);
    expect((await get("?filter=by-hand")).rows.map((r: any) => r.name)).toEqual(["Fir Co"]);
    expect((await get("?q=larch")).rows.map((r: any) => r.name)).toEqual(["Larch Works"]);
    expect((await get("?q=plain.example")).rows.map((r: any) => r.name)).toEqual(["Plain Co"]);
    const page: any = await get("?limit=2&offset=2");
    expect(page.total).toBe(4);
    expect(page.rows).toHaveLength(2);
    expect((await call(app, "/api/directory?filter=nope")).status).toBe(400);
  });
});

describe("add by name or link", () => {
  test("a name: site from Wikidata, the board, the offices on its own site, the logo", async () => {
    const { db, app, n, call } = setup();
    n.on(/wbsearchentities/, () => j({ search: [{ id: "Q10", label: "Madeup", description: "Czech software company", match: { type: "label", text: "Madeup" } }] }));
    n.on(/wbgetentities/, () => j({ entities: { Q10: { claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q4830453" } } } }], P856: [{ mainsnak: { datavalue: { value: "https://madeup.example.test" } } }] } } } }));
    n.on(/madeup\.example\.test\/$/, () => html('<link rel="apple-touch-icon" href="/icon.png"><script type="application/ld+json">{"@type":"PostalAddress","streetAddress":"Sample Road 12","addressLocality":"Prague"}</script>'));
    n.on(/madeup\.example\.test\/icon\.png/, () => new Response(PNG, { headers: { "content-type": "image/png" } }));
    const step = async (body: unknown): Promise<any> => (await call(app, "/api/directory/lookup", body)).json();

    const site = await step({ step: "site", line: "Madeup" });
    expect(site).toMatchObject({ name: "Madeup", site: "madeup.example.test", how: "Wikidata" });
    const sys = await step({ step: "system", name: "Madeup" });
    expect(sys).toMatchObject({ found: true, feed: "greenhouse", slug: "madeup", system: "Greenhouse", open: 1 });
    const offices = await step({ step: "offices", name: "Madeup" });
    expect(offices).toMatchObject({ how: "site", count: 1, first: "Prague · Sample Road 12" });
    expect(db.query("SELECT source FROM company_offices WHERE company_key = 'madeup'").all()).toEqual([{ source: "site" }]);
    expect(await step({ step: "logo", name: "Madeup" })).toEqual({ has: true });
    expect((db.query("SELECT image IS NOT NULL AS has FROM company_logos WHERE company_key = 'madeup'").get() as any).has).toBe(1);
    // Nothing was followed by looking up.
    expect((db.query("SELECT COUNT(*) AS n FROM companies").get() as any).n).toBe(0);
    // It now shows in the directory.
    const rows: any = await (await call(app, "/api/directory?q=madeup")).json();
    expect(rows.rows[0]).toMatchObject({ name: "Madeup", site: "madeup.example.test", hasAddress: true, logo: true });
  });

  test("a link to a hiring system the app cannot read is said plainly", async () => {
    const { app, call } = setup();
    const step = async (body: unknown): Promise<any> => (await call(app, "/api/directory/lookup", body)).json();
    const site = await step({ step: "site", line: "https://acme.wd5.myworkdayjobs.com/en-US/careers" });
    expect(site.site).toBe("");
    const sys = await step({ step: "system", name: site.name, link: site.link });
    expect(sys).toMatchObject({ found: false, known: true, readable: false, system: "Workday" });
  });

  test("a link that is the company's own site gives the site without asking Wikidata", async () => {
    const { app, n, call } = setup();
    const site: any = await (await call(app, "/api/directory/lookup", { step: "site", line: "https://www.madeup.test/careers" })).json();
    expect(site).toMatchObject({ name: "Madeup", site: "madeup.test", how: "its link" });
    expect(n.seen.some((u) => /wikidata/.test(u))).toBe(false);
  });

  test("a link given later keeps the name that was typed", async () => {
    const { app, call } = setup();
    const site: any = await (await call(app, "/api/directory/lookup", { step: "site", line: "https://mystery.test/careers", name: "Mystery Ltd" })).json();
    expect(site).toMatchObject({ name: "Mystery Ltd", key: "mystery ltd", site: "mystery.test", link: "https://mystery.test/careers" });
  });

  test("a missing name or step is a 400", async () => {
    const { app, call } = setup();
    expect((await call(app, "/api/directory/lookup", { step: "site", line: "" })).status).toBe(400);
    expect((await call(app, "/api/directory/lookup", { step: "system", name: "" })).status).toBe(400);
    expect((await call(app, "/api/directory/lookup", { step: "nope", name: "x" })).status).toBe(400);
  });
});

describe("export", () => {
  test("writes the files in the app's folder and says what changed; a second export changes nothing", async () => {
    const { db, app, dir, call } = setup();
    seed(db);
    const first: any = await (await call(app, "/api/directory/export", {})).json();
    expect(first.companies).toBeGreaterThanOrEqual(2);
    expect(first.written.length).toBeGreaterThan(0);
    expect(readdirSync(dir).sort()).toEqual(first.files);
    expect(readFileSync(join(dir, "l.jsonl"), "utf8")).toContain('"name":"Larch Works"');
    const again: any = await (await call(app, "/api/directory/export", {})).json();
    expect(again.written).toEqual([]);
  });
});
