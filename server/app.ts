import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { follow } from "./feeds/ingest.ts";
import { resolveHome, scopeSql } from "./feeds/home.ts";
import { KIND_MIN } from "./feeds/prescore.ts";
import { companies, postings, scopeOf, sources } from "./feeds/queries.ts";
import { seedCompanies, syncHome } from "./feeds/store.ts";
import type { Http } from "./feeds/types.ts";

export type Stats = {
  read: number;
  inArea: number;
  matches: number;
  needsYou: number;
  /** Open postings in the person's scope with a title pre-score of 60 or more. */
  yourKind: number;
  applications: number;
  feeds: number;
  snapshot: string | null;
  scope: string;
};

const one = (db: Database, sql: string): number => (db.query(sql).get() as { n: number }).n;

export function stats(db: Database): Stats {
  const scope = resolveHome(db).scope;
  const open = "closed_at IS NULL";
  return {
    read: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open}`),
    inArea: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open} AND ${scopeSql(scope)}`),
    yourKind: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open} AND ${scopeSql(scope)} AND prescore >= ${KIND_MIN}`),
    matches: one(db, "SELECT COUNT(*) AS n FROM matches"),
    needsYou: one(db, "SELECT COUNT(*) AS n FROM matches WHERE state = 'review'"),
    applications: one(db, "SELECT COUNT(*) AS n FROM applications"),
    feeds: one(db, `SELECT COUNT(DISTINCT feed) AS n FROM postings WHERE ${open}`),
    snapshot: (db.query(`SELECT MAX(last_seen) AS t FROM postings WHERE ${open}`).get() as { t: string | null }).t,
    scope,
  };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

export type AppDeps = {
  /** What "follow a company" uses to ask the feeds. Tests pass fixtures; the server passes the polite one. */
  http?: Http;
};

/** The request handler: the JSON API under /api, else the built page. */
export function createApp(db: Database, webDir: string, deps: AppDeps = {}): (req: Request) => Response | Promise<Response> {
  seedCompanies(db);
  syncHome(db, resolveHome(db));
  const serveFile = (path: string): Response | null => {
    const full = normalize(join(webDir, path));
    if (full !== webDir && !full.startsWith(webDir + sep)) return null;
    if (!existsSync(full) || !statSync(full).isFile()) return null;
    return new Response(Bun.file(full));
  };
  const api = async (req: Request, url: URL): Promise<Response> => {
    const path = url.pathname;
    const q = url.searchParams;
    if (path === "/api/companies" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 80) return json({ error: "a company name is needed" }, 400);
      if (!deps.http) return json({ error: "no network for this server" }, 503);
      return json(await follow(db, deps.http, name));
    }
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
    if (path === "/api/health") return json({ ok: true });
    if (path === "/api/me") {
      const me = db.query("SELECT id, name, home_place AS homePlace, scope FROM people ORDER BY id LIMIT 1").get();
      return json({ me: me ?? null });
    }
    if (path === "/api/stats") return json(stats(db));
    if (path === "/api/sources") return json(sources(db, q.get("scope")));
    if (path === "/api/companies") return json({ companies: companies(db) });
    if (path === "/api/postings") {
      const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 80));
      return json(postings(db, { q: q.get("q") ?? "", scope: scopeOf(db, q.get("scope")), feed: q.get("feed"), after: q.get("after"), limit }));
    }
    return json({ error: "not found" }, 404);
  };
  return (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path.startsWith("/api/")) return api(req, url);
    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);
    const file = serveFile(path === "/" ? "index.html" : path);
    if (file) return file;
    // The page routes with the hash, so any other path is the page itself, unless it names a file.
    if (/\.[a-z0-9]+$/i.test(path)) return json({ error: "not found" }, 404);
    return serveFile("index.html") ?? json({ error: "the page is not built: run `just run`" }, 503);
  };
}
