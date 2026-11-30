import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { Refused } from "./applications.ts";
import { isScope, personFrom, resolveHome, SCOPE_CLASSES, SCOPES, type Person, type Scope } from "./feeds/home.ts";
import { cities } from "./feeds/pipeline.ts";
import { classifyVia, titleScope, type Place, type StoredPlace } from "./feeds/places.ts";
import { KIND_MIN, prescore } from "./feeds/prescore.ts";
import { stripContacts } from "./golem/strip.ts";
import { geocoderSetting } from "./geocode.ts";
import { keepsEmployers, storedCv } from "./cv.ts";
import { PERSON, stored } from "./profile.ts";
import { VERSION } from "./version.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---- the effect of a change, before it is saved ---------------------------------------------------------------------

export type Reach = {
  /** Open postings in the chosen scope. */
  inArea: number;
  /** Of those, the ones whose title is the person's kind (pre-score 60 or more): the pipeline funnel's "In your scope" and "Your kind". */
  yourKind: number;
  /** Open postings inside the "near" ring, and of those the ones that are the person's kind. */
  near: number;
  nearKind: number;
};
export type Impact = { open: number; edited: Reach; saved: Reach; /** Open postings in each scope, for the home and radius as edited. */ scopes: Record<Scope, number>; homeKnown: boolean; /** Where the edited home is, for the small map; null when its place is not read. */ home: { lat: number; lon: number } | null };

type Tally = Map<string, { n: number; kind: number }>;

/** Count the open feed postings by place class for one person's home, radius and roles, without writing anything. */
function tally(rows: PostingRow[], person: Person): Tally {
  const out: Tally = new Map();
  const byPlace = new Map<string, string>();
  for (const r of rows) {
    const key = `${r.place_raw}\u0000${r.places}\u0000${r.remote}\u0000${r.scope_hint}\u0000${r.cc_hint}\u0000${titleScope(r.title).join(",")}`;
    let cls = byPlace.get(key);
    if (cls === undefined) {
      const sp: StoredPlace = { text: r.place_raw, places: JSON.parse(r.places) as Place[], remote: r.remote === null ? null : r.remote === 1, scopeHint: JSON.parse(r.scope_hint) as string[], ccHint: r.cc_hint, title: r.title };
      cls = classifyVia(sp, person).cls;
      byPlace.set(key, cls);
    }
    const t = out.get(cls) ?? { n: 0, kind: 0 };
    t.n += 1;
    if (prescore(r.title, person.roles) >= KIND_MIN) t.kind += 1;
    out.set(cls, t);
  }
  return out;
}

const reach = (t: Tally, scope: Scope): Reach => {
  const sum = (classes: readonly string[], k: "n" | "kind") => classes.reduce((s, c) => s + (t.get(c)?.[k] ?? 0), 0);
  return { inArea: sum(SCOPE_CLASSES[scope], "n"), yourKind: sum(SCOPE_CLASSES[scope], "kind"), near: sum(["near"], "n"), nearKind: sum(["near"], "kind") };
};

type PostingRow = { title: string; place_raw: string; places: string; remote: number | null; scope_hint: string; cc_hint: string | null };

const cleanRoles = (v: unknown): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Refused("roles must be a list of text");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v as string[]) {
    const t = x.trim().replace(/\s+/g, " ").slice(0, 120);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.slice(0, 60);
};

/**
 * How many open postings the edited roles, scope and radius would make "your kind" and "in your scope", counted with the
 * definitions of the Sources funnel (the pre-score and the place class), next to what is saved now. Nothing is saved.
 */
export function impact(db: Database, body: unknown): Impact {
  if (!isObj(body)) throw new Refused("a JSON object is needed");
  const now = resolveHome(db);
  const row = stored(db);
  if (body["home"] !== undefined && (typeof body["home"] !== "string" || body["home"].length > 80)) throw new Refused("home must be a place name of at most 80 characters");
  if (body["scope"] !== undefined && !isScope(body["scope"])) throw new Refused(`scope must be one of ${SCOPES.join(", ")}`);
  const r = body["radiusKm"];
  if (r !== undefined && (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r > 300)) throw new Refused("radiusKm must be a whole number from 1 to 300");
  const roles = body["roles"] === undefined ? now.roles : cleanRoles(body["roles"]);
  const edited = personFrom(typeof body["home"] === "string" ? body["home"].trim() : (row?.place ?? ""), body["scope"] ?? now.scope, roles, r ?? now.radiusKm);
  const rows = db.query("SELECT title, place_raw, places, remote, scope_hint, cc_hint FROM postings WHERE closed_at IS NULL AND owner IS NULL").all() as PostingRow[];
  const t = tally(rows, edited);
  const same = JSON.stringify([edited.lat, edited.lon, edited.cc, edited.radiusKm, edited.roles]) === JSON.stringify([now.lat, now.lon, now.cc, now.radiusKm, now.roles]);
  const savedTally = same ? t : tally(rows, now);
  const scopes = Object.fromEntries(SCOPES.map((s) => [s, reach(t, s).inArea])) as Record<Scope, number>;
  return { open: rows.length, edited: reach(t, edited.scope), saved: reach(savedTally, now.scope), scopes, homeKnown: !edited.isDefault, home: edited.isDefault ? null : { lat: edited.lat, lon: edited.lon } };
}

// ---- the CV as golem sees it -----------------------------------------------------------------------------------------

export type CvView = { name: string; chars: number; bytes: number; storedAt: string | null; readAt: string | null; /** The CV after `stripContacts`: what golem is sent. Each removed part is the text "[removed]". */ seen: string; removed: number };

export function cvView(db: Database): CvView | null {
  const row = stored(db);
  if (!row || !row.cv.trim()) return null;
  const seen = stripContacts(row.cv);
  return { name: row.cvName, chars: row.cv.length, bytes: new TextEncoder().encode(row.cv).length, storedAt: row.cvStoredAt, readAt: row.cvReadAt, seen, removed: seen.split("[removed]").length - 1 };
}

// ---- where the data is -----------------------------------------------------------------------------------------------

export type DataInfo = { /** The data file, with the home folder written "~"; null for a database in memory. */ path: string | null; bytes: number; version: string; geocoder: string };

export function dataInfo(db: Database): DataInfo {
  const file = db.filename;
  const real = file && file !== ":memory:" && existsSync(file);
  const home = homedir();
  const size = (f: string): number => (existsSync(f) ? statSync(f).size : 0);
  return {
    path: real ? (file.startsWith(home + "/") ? `~${file.slice(home.length)}` : file) : null,
    bytes: real ? size(file) + size(`${file}-wal`) : 0,
    version: VERSION,
    geocoder: geocoderSetting(db),
  };
}

// ---- export ----------------------------------------------------------------------------------------------------------

const all = (db: Database, sql: string, ...args: (string | number)[]): Record<string, unknown>[] => db.query(sql).all(...args) as Record<string, unknown>[];

const POSTING = "p.title AS title, p.company AS company, p.url AS link";

/** The person's data, one section at a time (each is read when its turn comes), so a large file is never built whole. */
function* exportParts(db: Database, now: Date): Generator<[string, unknown]> {
  const row = stored(db);
  yield ["app", { name: "newMonday", version: VERSION, exportedAt: now.toISOString(), note: "Everything newMonday keeps about you. The postings are the public ads the feeds read; only their title, company and link are in here." }];
  yield ["profile", { ...(row?.profile ?? {}), version: row?.version ?? 0, savedAt: row?.savedAt ?? null, wishesNote: row?.wishes ?? "", home: row?.place ?? "", scope: row?.scope ?? "near", radiusKm: row?.radius ?? null }];
  yield ["cvExperience", { ...storedCv(db), keepEmployerNames: keepsEmployers(db) }];
  yield ["cv", row?.cv ? { name: row.cvName, text: row.cv, storedAt: row.cvStoredAt, readByGolemAt: row.cvReadAt } : null];
  const extra = db.query("SELECT salary_floor AS salaryFloor, prep_cap AS prepCap FROM people WHERE id = ?").get(PERSON) as { salaryFloor: number | null; prepCap: number } | null;
  yield ["settings", { night: { hour: row?.nightHour ?? null, scoresAtMost: row?.nightBudget ?? null, jobSiteSearchesADay: row?.mcpSearches ?? null }, geocoder: geocoderSetting(db), salaryFloor: extra?.salaryFloor ?? null, prepCap: extra?.prepCap ?? null, jobSites: all(db, "SELECT site, enabled FROM mcp_sites WHERE person = ? ORDER BY site", PERSON) }];
  const history = all(db, "SELECT h.application, h.from_stage AS fromStage, h.to_stage AS toStage, h.at FROM application_history h JOIN applications a ON a.id = h.application WHERE a.person = ? ORDER BY h.id", PERSON);
  yield ["applications", all(db, `SELECT a.*, ${POSTING} FROM applications a JOIN postings p ON p.id = a.posting WHERE a.person = ? ORDER BY a.id`, PERSON).map((a) => ({ ...a, history: history.filter((h) => h["application"] === a["id"]) }))];
  yield ["matches", all(db, `SELECT m.score, m.verdict, m.state, m.reasons, m.gaps, m.profile_version AS profileVersion, m.scored_at AS scoredAt, ${POSTING} FROM matches m JOIN postings p ON p.id = m.posting WHERE m.person = ? ORDER BY m.score DESC, m.id`, PERSON)];
  yield ["drafts", all(db, `SELECT d.*, ${POSTING} FROM preparations d JOIN postings p ON p.id = d.posting WHERE d.person = ? ORDER BY d.id`, PERSON)];
  const questions = all(db, "SELECT q.* FROM prep_questions q JOIN prep_packs k ON k.id = q.pack WHERE k.person = ? ORDER BY q.pack, q.rank", PERSON);
  yield ["prepPacks", all(db, "SELECT k.* FROM prep_packs k WHERE k.person = ? ORDER BY k.id", PERSON).map((k) => ({ ...k, questions: questions.filter((q) => q["pack"] === k["id"]) }))];
  yield ["stories", all(db, "SELECT * FROM stories WHERE person = ? ORDER BY id", PERSON)];
  const asked = all(db, "SELECT q.* FROM debrief_questions q JOIN debriefs d ON d.id = q.debrief WHERE d.person = ? ORDER BY q.debrief, q.position", PERSON);
  yield ["debriefs", all(db, "SELECT * FROM debriefs WHERE person = ? ORDER BY id", PERSON).map((d) => ({ ...d, questions: asked.filter((q) => q["debrief"] === d["id"]) }))];
  const said = all(db, "SELECT m.* FROM rehearsal_messages m JOIN rehearsals r ON r.id = m.rehearsal WHERE r.person = ? ORDER BY m.rehearsal, m.id", PERSON);
  yield ["rehearsals", all(db, `SELECT r.*, ${POSTING} FROM rehearsals r JOIN postings p ON p.id = r.posting WHERE r.person = ? ORDER BY r.id`, PERSON).map((r) => ({ ...r, messages: said.filter((m) => m["rehearsal"] === r["id"]) }))];
  const answered = all(db, "SELECT a.* FROM drill_answers a JOIN drills d ON d.id = a.drill WHERE d.person = ? ORDER BY a.drill, a.slot", PERSON);
  yield ["drills", all(db, "SELECT * FROM drills WHERE person = ? ORDER BY id", PERSON).map((d) => ({ ...d, answers: answered.filter((a) => a["drill"] === d["id"]) }))];
  yield ["nights", all(db, "SELECT * FROM nights WHERE person = ? ORDER BY id", PERSON)];
  yield ["yourFinds", all(db, "SELECT p.feed, p.title, p.company, p.url AS link, p.place_label AS place, p.first_seen AS firstSeen FROM postings p WHERE p.owner = ? ORDER BY p.id", PERSON)];
}

/** One JSON file of the person's data, written as a stream. */
export function exportStream(db: Database, now: Date): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const parts = exportParts(db, now);
  let first = true;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = parts.next();
      if (next.done) {
        controller.enqueue(enc.encode(first ? "{}\n" : "\n}\n"));
        controller.close();
        return;
      }
      const [key, value] = next.value;
      controller.enqueue(enc.encode(`${first ? "{" : ","}\n  ${JSON.stringify(key)}: ${JSON.stringify(value, null, 2).replace(/\n/g, "\n  ")}`));
      first = false;
    },
  });
}

// ---- delete ----------------------------------------------------------------------------------------------------------

export const DELETE_WORDS = "delete everything";

/** What a delete removes, counted, so the page and the answer can say it exactly. */
export type Gone = { profile: boolean; cv: boolean; matches: number; applications: number; drafts: number; prepPacks: number; stories: number; debriefs: number; rehearsals: number; finds: number };

const count = (db: Database, sql: string): number => (db.query(sql).get(PERSON) as { n: number }).n;

export function whatGoes(db: Database): Gone {
  const row = stored(db);
  return {
    profile: row !== null,
    cv: Boolean(row?.cv),
    matches: count(db, "SELECT COUNT(*) AS n FROM matches WHERE person = ?"),
    applications: count(db, "SELECT COUNT(*) AS n FROM applications WHERE person = ?"),
    drafts: count(db, "SELECT COUNT(*) AS n FROM preparations WHERE person = ?"),
    prepPacks: count(db, "SELECT COUNT(*) AS n FROM prep_packs WHERE person = ?"),
    stories: count(db, "SELECT COUNT(*) AS n FROM stories WHERE person = ?"),
    debriefs: count(db, "SELECT COUNT(*) AS n FROM debriefs WHERE person = ?"),
    rehearsals: count(db, "SELECT (SELECT COUNT(*) FROM rehearsals WHERE person = ?1) + (SELECT COUNT(*) FROM drills WHERE person = ?1) AS n"),
    finds: count(db, "SELECT COUNT(*) AS n FROM postings WHERE owner = ?"),
  };
}

/**
 * Empty the person's data: the profile and CV, the settings, the scores, the board, the drafts, the prep packs and stories, the
 * debriefs, the rehearsals, the nights and the postings their own searches found. The postings the feeds read and the list of
 * followed companies are shared and stay. Afterwards the app is as it was before the first run.
 */
export function deleteEverything(db: Database, confirm: unknown): Gone {
  if (typeof confirm !== "string" || confirm.trim().toLowerCase() !== DELETE_WORDS) throw new Refused(`type "${DELETE_WORDS}" to confirm`);
  const gone = whatGoes(db);
  db.transaction(() => {
    const run = (sql: string) => db.query(sql).run(PERSON);
    // Children first: a table that points at another keeps the order the foreign keys want.
    run("DELETE FROM rehearsal_messages WHERE rehearsal IN (SELECT id FROM rehearsals WHERE person = ?)");
    run("DELETE FROM drills WHERE person = ?");
    run("DELETE FROM debrief_questions WHERE debrief IN (SELECT id FROM debriefs WHERE person = ?)");
    run("DELETE FROM prep_questions WHERE pack IN (SELECT id FROM prep_packs WHERE person = ?)");
    run("DELETE FROM application_history WHERE application IN (SELECT id FROM applications WHERE person = ?)");
    for (const table of ["rehearsals", "preparations", "debriefs", "stories", "prep_packs", "applications", "matches", "posting_dismissals", "nights", "mcp_runs", "mcp_sites", "posting_sources"]) run(`DELETE FROM ${table} WHERE person = ?`);
    db.query("DELETE FROM runs WHERE person = ?").run(PERSON);
    db.query("DELETE FROM postings WHERE owner = ?").run(PERSON);
    db.query("DELETE FROM people WHERE id = ?").run(PERSON);
    // Settings kept outside the person's row, and the note of the home the postings were last sorted for.
    db.query("DELETE FROM meta WHERE key IN ('geocoder', 'home')").run();
  })();
  return gone;
}

// ---- the routes ------------------------------------------------------------------------------------------------------

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

/** `/api/profile/impact`, `/api/profile/cities` (the places of the open postings, for the small map), `/api/cv`, `/api/data`, `/api/export` and `/api/data/delete`. `after` runs when the person's data changed. */
export function dataRoutes(d: { db: Database; now: () => Date; after: () => void }): (req: Request, path: string) => Promise<Response | null> {
  const { db, now, after } = d;
  return async (req, path) => {
    try {
      if (path === "/api/profile/impact" && req.method === "POST") return json(impact(db, await req.json().catch(() => null)));
      if (path === "/api/profile/cities" && req.method === "GET") return json(cities(db, 800));
      if (path === "/api/cv" && req.method === "GET") return json({ cv: cvView(db) });
      if (path === "/api/data" && req.method === "GET") return json({ ...dataInfo(db), goes: whatGoes(db) });
      if (path === "/api/export" && req.method === "GET") {
        const day = now().toISOString().slice(0, 10);
        return new Response(exportStream(db, now()), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="newmonday-export-${day}.json"`, "cache-control": "no-store" } });
      }
      if (path === "/api/data/delete" && req.method === "POST") {
        const body: unknown = await req.json().catch(() => null);
        const gone = deleteEverything(db, isObj(body) ? body["confirm"] : undefined);
        after();
        return json({ deleted: true, gone });
      }
      return null;
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
}
