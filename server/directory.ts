import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { countryCode, countryName, fold, gazetteer, km } from "./feeds/places.ts";
import { addressKey, cityKey, companyKey, placePostings } from "./placing.ts";

/**
 * The company directory (22.31.6): a portable copy of public company facts, kept in data/companies/<first letter>.jsonl, one company per line.
 * It holds who a company is, its site, where it posts jobs, its offices (with where each came from) and its logo as a link and a check sum.
 * It never holds anything about a person: no followed flag, no score, no search, no home place, no typed address.
 *
 * Trust order stays: by hand > the app's own finding > shipped. Shipped offices are stored with source "shipped" (and `shipped_from`, the
 * original source, for the licence); they never replace an office the app has, and they sort last.
 */

export const DIRECTORY_DIR = resolve(import.meta.dir, "..", "data", "companies");

/** Where an office of the file says it came from (hand is read but never written: see `exportable`). */
export const DIR_FROM = ["osm", "page", "site", "wikidata", "register", "hand"] as const;

export type DirOffice = { city: string; cc: string; street: string; lat: number; lon: number; from: string; checked: string };
export type DirCompany = {
  id: string;
  name: string;
  aliases: string[];
  site: string;
  jobs: { system: string; slug: string } | null;
  offices: DirOffice[];
  logo: { url: string; sha: string } | null;
};

const sha256 = (b: string | Uint8Array): string => createHash("sha256").update(b).digest("hex");

// ---- the line -----------------------------------------------------------------------------------------------------------------

/** One company as a line: a fixed key order, so a diff shows only what changed. */
export function formatLine(c: DirCompany): string {
  return JSON.stringify({
    id: c.id,
    name: c.name,
    aliases: c.aliases,
    site: c.site,
    jobs: c.jobs ? { system: c.jobs.system, slug: c.jobs.slug } : null,
    offices: c.offices.map((o) => ({ city: o.city, cc: o.cc, street: o.street, lat: o.lat, lon: o.lon, from: o.from, checked: o.checked })),
    logo: c.logo ? { url: c.logo.url, sha: c.logo.sha } : null,
  });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);

/** A line read back and checked, or the reason it is not usable. */
export function parseLine(line: string): DirCompany | { error: string } {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { error: "not JSON" };
  }
  if (!isObj(v)) return { error: "not an object" };
  const id = str(v["id"], 80);
  if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) return { error: "bad id" };
  const name = str(v["name"], 200)?.trim();
  if (!name) return { error: "no name" };
  const aliasesRaw = v["aliases"] ?? [];
  if (!Array.isArray(aliasesRaw) || aliasesRaw.some((a) => typeof a !== "string" || a.length > 200)) return { error: "bad aliases" };
  const site = v["site"] === undefined || v["site"] === null ? "" : str(v["site"], 200);
  if (site === null) return { error: "bad site" };
  let jobs: DirCompany["jobs"] = null;
  if (v["jobs"] !== undefined && v["jobs"] !== null) {
    const j = v["jobs"];
    const system = isObj(j) ? str(j["system"], 40) : null;
    const slug = isObj(j) ? str(j["slug"], 120) : null;
    if (!system || !slug) return { error: "bad jobs" };
    jobs = { system, slug };
  }
  const offices: DirOffice[] = [];
  const officesRaw = v["offices"] ?? [];
  if (!Array.isArray(officesRaw)) return { error: "bad offices" };
  for (const o of officesRaw) {
    if (!isObj(o)) return { error: "bad office" };
    const city = str(o["city"], 80)?.trim();
    const cc = o["cc"] === undefined || o["cc"] === null ? "" : str(o["cc"], 2);
    const street = o["street"] === undefined || o["street"] === null ? "" : str(o["street"], 200);
    const from = str(o["from"], 20);
    const checked = o["checked"] === undefined || o["checked"] === null ? "" : str(o["checked"], 10);
    const lat = o["lat"];
    const lon = o["lon"];
    if (!city || cc === null || (cc !== "" && !/^[A-Z]{2}$/.test(cc)) || street === null || !from || !(DIR_FROM as readonly string[]).includes(from) || checked === null || (checked !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(checked))) return { error: "bad office" };
    if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { error: "bad office point" };
    offices.push({ city, cc, street, lat, lon, from, checked });
  }
  let logo: DirCompany["logo"] = null;
  if (v["logo"] !== undefined && v["logo"] !== null) {
    const l = v["logo"];
    const url = isObj(l) ? str(l["url"], 500) : null;
    const sha = isObj(l) ? (l["sha"] === undefined ? "" : str(l["sha"], 64)) : null;
    if (!url || !/^https?:\/\/\S+$/.test(url) || sha === null || (sha !== "" && !/^[0-9a-f]{64}$/.test(sha))) return { error: "bad logo" };
    logo = { url, sha };
  }
  return { id, name, aliases: aliasesRaw as string[], site, jobs, offices, logo };
}

/** An office is believable only when its point lies near its city. */
export const OFFICE_KM = 50;

/**
 * Why an office cannot be right, or null. When the bundled gazetteer knows the city, the point must lie within OFFICE_KM of it and the
 * country code must be the city's. A city it does not know cannot be checked and passes. Used by the seed (the office is dropped, never
 * corrected by guessing) and by the test over the shipped files.
 */
export function officeProblem(o: { city: string; cc: string; lat: number; lon: number }): string | null {
  const g = gazetteer().get(fold(o.city));
  if (!g) return null;
  if (o.cc && g.cc && o.cc !== g.cc) return `${o.city} is in ${g.cc}, not ${o.cc}`;
  const d = km(g.lat, g.lon, o.lat, o.lon);
  return d > OFFICE_KM ? `${o.city} is ${Math.round(d)} km from the point` : null;
}

// ---- writing the files ----------------------------------------------------------------------------------------------------

const FILE = /^[a-z_]\.jsonl$/;
/** The file a company lives in: its first letter; a digit or anything else goes to "_". */
export const fileOf = (id: string): string => `${/^[a-z]/.test(id) ? id[0] : "_"}.jsonl`;

/** Write the companies to `dir`, sorted by id, one file per first letter. Only files that changed are written; files that are no longer needed go. */
export function writeDirectory(companies: DirCompany[], dir: string = DIRECTORY_DIR): { companies: number; offices: number; files: string[]; written: string[]; removed: string[] } {
  mkdirSync(dir, { recursive: true });
  const sorted = [...companies].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const by = new Map<string, string[]>();
  for (const c of sorted) by.set(fileOf(c.id), [...(by.get(fileOf(c.id)) ?? []), formatLine(c)]);
  const written: string[] = [];
  for (const [file, lines] of [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const path = join(dir, file);
    const text = `${lines.join("\n")}\n`;
    if (existsSync(path) && readFileSync(path, "utf8") === text) continue;
    writeFileSync(path, text);
    written.push(file);
  }
  const removed: string[] = [];
  for (const f of readdirSync(dir)) {
    if (FILE.test(f) && !by.has(f)) {
      unlinkSync(join(dir, f));
      removed.push(f);
    }
  }
  return { companies: sorted.length, offices: sorted.reduce((n, c) => n + c.offices.length, 0), files: [...by.keys()].sort(), written, removed };
}

/** Every usable company of the files in `dir` (a bad line is left out). */
export function loadFiles(dir: string = DIRECTORY_DIR): DirCompany[] {
  const out: DirCompany[] = [];
  for (const f of readdirSync(dir).filter((x) => FILE.test(x))) for (const l of readFileSync(join(dir, f), "utf8").split("\n")) {
    if (!l.trim()) continue;
    const c = parseLine(l);
    if (!("error" in c)) out.push(c);
  }
  return out;
}

// ---- export: from the database ----------------------------------------------------------------------------------------------

/** A site as the file keeps it: the host (no "www.") and a path only when there is one. */
export function siteOf(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!host.includes(".")) return "";
    return (host + (u.pathname === "/" ? "" : u.pathname.replace(/\/$/, ""))).slice(0, 200);
  } catch {
    return "";
  }
}

const slugOf = (key: string): string => key.replace(/\s+/g, "-").replace(/^-+|-+$/g, "");
/** Only company addresses leave: an office typed by hand is never written (it may be any address, so in doubt it stays out), nor is anything the app only read from a posting's text. */
const exportable = (from: string): boolean => (DIR_FROM as readonly string[]).includes(from) && from !== "hand";

type NameRow = { name: string };

/**
 * Every company the database has public facts for, as directory entries. Reads only company tables (offices, facts, logos, boards,
 * resolved candidates, the loaded directory), never a person's follows, scores, searches or notes. The result does not depend on the order of rows.
 */
export function collectDirectory(db: Database): DirCompany[] {
  type Acc = { names: Map<string, number>; dir: { id: string; name: string; aliases: string[]; site: string; system: string; slug: string; logoUrl: string; logoSha: string } | null };
  const acc = new Map<string, Acc>();
  const get = (key: string): Acc => {
    let a = acc.get(key);
    if (!a) acc.set(key, (a = { names: new Map(), dir: null }));
    return a;
  };
  // Rank of where a name came from: the directory's own, a board's, an office's, a resolved candidate's.
  const note = (key: string, name: string, rank: number): void => {
    const n = name.trim();
    if (!key || !n) return;
    const a = get(key);
    a.names.set(n, Math.min(a.names.get(n) ?? 9, rank));
  };
  for (const r of db.query("SELECT company_key AS k, id, name, aliases, site, jobs_system AS system, jobs_slug AS slug, logo_url AS logoUrl, logo_sha AS logoSha FROM company_directory").all() as { k: string; id: string; name: string; aliases: string; site: string; system: string; slug: string; logoUrl: string; logoSha: string }[]) {
    get(r.k).dir = { id: r.id, name: r.name, aliases: JSON.parse(r.aliases) as string[], site: r.site, system: r.system, slug: r.slug, logoUrl: r.logoUrl, logoSha: r.logoSha };
    note(r.k, r.name, 0);
    for (const al of JSON.parse(r.aliases) as string[]) note(r.k, al, 5);
  }
  const jobs = new Map<string, { system: string; slug: string }>();
  for (const r of db.query("SELECT name, feed, slug FROM companies ORDER BY id").all() as (NameRow & { feed: string; slug: string })[]) {
    const k = companyKey(r.name);
    note(k, r.name, 1);
    if (!jobs.has(k)) jobs.set(k, { system: r.feed, slug: r.slug });
  }
  for (const r of db.query("SELECT name, feed, slug FROM candidates WHERE feed <> '' AND slug <> '' ORDER BY company_key").all() as (NameRow & { feed: string; slug: string })[]) {
    const k = companyKey(r.name);
    note(k, r.name, 3);
    if (!jobs.has(k)) jobs.set(k, { system: r.feed, slug: r.slug });
  }
  const offices = new Map<string, DirOffice[]>();
  for (const o of db.query("SELECT company_key AS k, company, address, city, country, lat, lon, found_at AS at, source, shipped_from AS sf FROM company_offices WHERE lat IS NOT NULL AND lon IS NOT NULL AND city <> '' ORDER BY id").all() as { k: string; company: string; address: string; city: string; country: string; lat: number; lon: number; at: string; source: string; sf: string }[]) {
    note(o.k, o.company, 2);
    const from = o.source === "shipped" ? o.sf : o.source;
    if (!exportable(from)) continue;
    const street = addressKey(o.address) === addressKey(o.company) ? "" : o.address;
    const list = offices.get(o.k) ?? [];
    list.push({ city: o.city, cc: countryCode(o.country) ?? "", street, lat: Math.round(o.lat * 1e5) / 1e5, lon: Math.round(o.lon * 1e5) / 1e5, from, checked: o.at.slice(0, 10) });
    offices.set(o.k, list);
  }
  const sites = new Map((db.query("SELECT company_key AS k, website FROM company_facts WHERE website <> ''").all() as { k: string; website: string }[]).map((r) => [r.k, r.website]));
  const logos = new Map((db.query("SELECT company_key AS k, feed_url AS url, image FROM company_logos WHERE feed_url <> ''").all() as { k: string; url: string; image: Uint8Array | null }[]).map((r) => [r.k, r]));

  const out: DirCompany[] = [];
  const used = new Set<string>();
  for (const key of [...acc.keys()].sort()) {
    const a = acc.get(key) as Acc;
    const names = [...a.names].sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map((n) => n[0]);
    const name = a.dir?.name ?? names[0];
    if (!name) continue;
    const job = jobs.get(key) ?? (a.dir?.system ? { system: a.dir.system, slug: a.dir.slug } : null);
    const site = siteOf(sites.get(key) ?? "") || a.dir?.site || "";
    const logoRow = logos.get(key);
    const logo = logoRow ? { url: logoRow.url, sha: logoRow.image ? sha256(logoRow.image) : a.dir?.logoUrl === logoRow.url ? a.dir.logoSha : "" } : a.dir?.logoUrl ? { url: a.dir.logoUrl, sha: a.dir.logoSha } : null;
    const offs = (offices.get(key) ?? [])
      .filter((o, i, all) => all.findIndex((p) => p.city === o.city && addressKey(p.street) === addressKey(o.street)) === i)
      .sort((p, q) => cmp(p.city, q.city) || cmp(p.street, q.street) || cmp(p.from, q.from));
    // A name seen only in a table with no facts is not a company the directory can say anything about.
    if (!offs.length && !job && !site && !logo) continue;
    let id = a.dir?.id ?? slugOf(key);
    if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) continue;
    for (let n = 2; used.has(id); n++) id = `${slugOf(key)}-${n}`;
    used.add(id);
    const aliases = [...new Set(names.filter((n) => n !== name))].sort(cmp);
    out.push({ id, name, aliases, site, jobs: job, offices: offs, logo });
  }
  return out.sort((a, b) => cmp(a.id, b.id));
}
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Write the directory files from a database. Run twice on the same data, the files do not change. */
export function exportDirectory(db: Database, dir: string = DIRECTORY_DIR): ReturnType<typeof writeDirectory> {
  return writeDirectory(collectDirectory(db), dir);
}

// ---- load: into the database ---------------------------------------------------------------------------------------------

export type LoadReport = { files: number; unchanged: number; companies: number; offices: number; /** Shipped offices that went because the files no longer have them. */ removed: number; skipped: { file: string; line: number; reason: string }[] };

/** The site of a company that came with the app, as an address (empty when none): the place steps use it until the app has found one itself. */
export function shippedSite(db: Database, key: string): string {
  const s = (db.query("SELECT site FROM company_directory WHERE company_key = ?").get(key) as { site: string } | null)?.site ?? "";
  return s ? `https://${s}` : "";
}

function applyCompany(db: Database, c: DirCompany, lineSha: string): { kept: number; removed: number } {
  const key = companyKey(c.name);
  db.query(
    `INSERT INTO company_directory (company_key, id, name, aliases, site, jobs_system, jobs_slug, logo_url, logo_sha, line_sha) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (company_key) DO UPDATE SET id = excluded.id, name = excluded.name, aliases = excluded.aliases, site = excluded.site, jobs_system = excluded.jobs_system, jobs_slug = excluded.jobs_slug, logo_url = excluded.logo_url, logo_sha = excluded.logo_sha, line_sha = excluded.line_sha`,
  ).run(key, c.id, c.name, JSON.stringify(c.aliases), siteOf(c.site), c.jobs?.system ?? "", c.jobs?.slug ?? "", c.logo?.url ?? "", c.logo?.sha ?? "", lineSha);
  // A logo link the app already has stays; the file's is only the first guess.
  if (c.logo) db.query("INSERT INTO company_logos (company_key, feed_url) VALUES (?, ?) ON CONFLICT (company_key) DO NOTHING").run(key, c.logo.url);
  const own = db.query("SELECT city_key AS ck, address FROM company_offices WHERE company_key = ? AND source <> 'shipped'").all(key) as { ck: string; address: string }[];
  const keep: number[] = [];
  for (const o of c.offices) {
    const country = o.cc ? (countryName(o.cc) ?? o.cc) : "";
    const ck = cityKey(o.city, country);
    // The app has this office already (found or typed): that one is better, the shipped copy is not stored.
    if (own.some((x) => x.ck === ck && addressKey(x.address) === addressKey(o.street))) continue;
    const row = db
      .query(
        `INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source, shipped_from) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'shipped', ?)
         ON CONFLICT (company_key, address, city_key) DO UPDATE SET label = excluded.label, country = excluded.country, lat = excluded.lat, lon = excluded.lon, found_at = excluded.found_at, shipped_from = excluded.shipped_from WHERE company_offices.source = 'shipped' RETURNING id`,
      )
      .get(key, c.name, o.city, o.street, o.city, ck, country, o.lat, o.lon, o.checked ? `${o.checked}T00:00:00.000Z` : "1970-01-01T00:00:00.000Z", o.from) as { id: number } | null;
    if (row) keep.push(row.id);
  }
  // Shipped offices the line no longer has go; the app's own stay.
  const gone = db.query(`DELETE FROM company_offices WHERE company_key = ? AND source = 'shipped'${keep.length ? ` AND id NOT IN (${keep.map(() => "?").join(",")})` : ""}`).run(key, ...keep).changes;
  db.query("UPDATE postings SET office_id = NULL, place_how = '' WHERE office_id IS NOT NULL AND office_id NOT IN (SELECT id FROM company_offices)").run();
  return { kept: keep.length, removed: gone };
}

/**
 * Load the files of `dir` into the database. A file whose check sum is the one already loaded is not read again; in a changed file
 * only new or changed lines are applied. A line that is not usable is skipped and reported, never fatal. The postings are placed again
 * by the caller (start does it right after).
 */
export function loadDirectory(db: Database, dir: string = DIRECTORY_DIR, now: Date = new Date()): LoadReport {
  const report: LoadReport = { files: 0, unchanged: 0, companies: 0, offices: 0, removed: 0, skipped: [] };
  if (!existsSync(dir)) return report;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()) {
    const text = readFileSync(join(dir, file), "utf8");
    const sha = sha256(text);
    report.files++;
    if ((db.query("SELECT sha FROM directory_files WHERE file = ?").get(file) as { sha: string } | null)?.sha === sha) {
      report.unchanged++;
      continue;
    }
    let skipped = 0;
    let lines = 0;
    db.transaction(() => {
      const known = new Map((db.query("SELECT company_key AS k, line_sha AS s FROM company_directory").all() as { k: string; s: string }[]).map((r) => [r.k, r.s]));
      text.split("\n").forEach((line, i) => {
        if (!line.trim()) return;
        lines++;
        const c = parseLine(line);
        if ("error" in c) {
          skipped++;
          report.skipped.push({ file, line: i + 1, reason: c.error });
          return;
        }
        const lineSha = sha256(line);
        if (known.get(companyKey(c.name)) === lineSha) return;
        const a = applyCompany(db, c, lineSha);
        report.offices += a.kept;
        report.removed += a.removed;
        report.companies++;
      });
      db.query("INSERT INTO directory_files (file, sha, loaded_at, lines, skipped) VALUES (?, ?, ?, ?, ?) ON CONFLICT (file) DO UPDATE SET sha = excluded.sha, loaded_at = excluded.loaded_at, lines = excluded.lines, skipped = excluded.skipped").run(file, sha, now.toISOString(), lines, skipped);
    })();
  }
  // A company that is no longer in any file: what shipped for it goes (the app's own and typed offices never do).
  if (report.files > report.unchanged || report.removed) {
    const keys = new Set(loadFiles(dir).map((c) => companyKey(c.name)));
    db.transaction(() => {
      for (const r of db.query("SELECT company_key AS k FROM company_directory").all() as { k: string }[]) {
        if (keys.has(r.k)) continue;
        db.query("DELETE FROM company_directory WHERE company_key = ?").run(r.k);
        report.removed += db.query("DELETE FROM company_offices WHERE company_key = ? AND source = 'shipped'").run(r.k).changes;
      }
      db.query("UPDATE postings SET office_id = NULL, place_how = '' WHERE office_id IS NOT NULL AND office_id NOT IN (SELECT id FROM company_offices)").run();
    })();
  }
  // Postings that sat on a shipped office that went (or moved) are placed again, from what is left.
  if (report.removed || report.companies) placePostings(db, now);
  return report;
}
