import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";

export type Stats = {
  read: number;
  inArea: number;
  matches: number;
  needsYou: number;
  applications: number;
  feeds: number;
  snapshot: string | null;
};

const one = (db: Database, sql: string): number => (db.query(sql).get() as { n: number }).n;

export function stats(db: Database): Stats {
  return {
    read: one(db, "SELECT COUNT(*) AS n FROM postings"),
    inArea: one(db, "SELECT COUNT(*) AS n FROM postings WHERE scope_class IN ('near','rok','run')"),
    matches: one(db, "SELECT COUNT(*) AS n FROM matches"),
    needsYou: one(db, "SELECT COUNT(*) AS n FROM matches WHERE state = 'review'"),
    applications: one(db, "SELECT COUNT(*) AS n FROM applications"),
    feeds: one(db, "SELECT COUNT(DISTINCT feed) AS n FROM postings"),
    snapshot: (db.query("SELECT MAX(last_seen) AS t FROM postings").get() as { t: string | null }).t,
  };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

/** The request handler: the JSON API under /api, else the built page. */
export function createApp(db: Database, webDir: string): (req: Request) => Response {
  const serveFile = (path: string): Response | null => {
    const full = normalize(join(webDir, path));
    if (full !== webDir && !full.startsWith(webDir + sep)) return null;
    if (!existsSync(full) || !statSync(full).isFile()) return null;
    return new Response(Bun.file(full));
  };
  return (req) => {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/api/")) {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/me") {
        const me = db.query("SELECT id, name, home_place AS homePlace, scope FROM people ORDER BY id LIMIT 1").get();
        return json({ me: me ?? null });
      }
      if (path === "/api/stats") return json(stats(db));
      return json({ error: "not found" }, 404);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);
    const file = serveFile(path === "/" ? "index.html" : path);
    if (file) return file;
    // The page routes with the hash, so any other path is the page itself, unless it names a file.
    if (/\.[a-z0-9]+$/i.test(path)) return json({ error: "not found" }, 404);
    return serveFile("index.html") ?? json({ error: "the page is not built: run `just run`" }, 503);
  };
}
