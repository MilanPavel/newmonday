import type { Database } from "bun:sqlite";
import { fold } from "./feeds/places.ts";
import { addressKey, companyKey } from "./placing.ts";

/**
 * What Admin → Companies shows (22.31.7): every company the app knows a public fact about, as one row, and the counts over them. Read from
 * the company tables only (the loaded directory, followed boards, resolved candidates, offices, sites, logos), never from a person's data.
 * A company is one row however many tables name it; the answer does not depend on the order of rows.
 */

export type DirRow = {
  key: string;
  name: string;
  /** The company's own site ("" when not known). */
  site: string;
  /** The hiring system and board it posts jobs on; `followed` when the app reads that board for the person. */
  jobs: { system: string; slug: string; followed: boolean } | null;
  offices: { count: number; first: string };
  /** At least one office with a point on the map. */
  hasAddress: boolean;
  logo: boolean;
  /** shipped: it came with the app and nothing else is known; found: the app found something itself; hand: an address was typed. */
  known: "shipped" | "found" | "hand";
  /** For `found`, where in words ("OpenStreetMap", "company site"). */
  from: string;
  checked: string | null;
};

export type DirCounts = { companies: number; shipped: number; followed: number; withAddress: number; withLogo: number; noAddress: number; noLogo: number; byHand: number };
export type DirFilter = "" | "no-address" | "no-logo" | "by-hand";
export const isDirFilter = (v: unknown): v is DirFilter => v === "" || v === "no-address" || v === "no-logo" || v === "by-hand";

const FROM_WORDS: Record<string, string> = { osm: "OpenStreetMap", site: "company site", page: "company page", text: "posting text", wikidata: "Wikidata headquarters", register: "company register" };

type Acc = { name: string; rank: number; site: string; system: string; slug: string; followed: boolean; shipped: boolean; logo: boolean; offices: { city: string; address: string; company: string; source: string; at: string; lat: number | null }[] };

/** All companies the app has a public fact for, sorted by name. */
export function directoryAll(db: Database): DirRow[] {
  const acc = new Map<string, Acc>();
  const get = (key: string, name: string, rank: number): Acc => {
    let a = acc.get(key);
    if (!a) acc.set(key, (a = { name, rank, site: "", system: "", slug: "", followed: false, shipped: false, logo: false, offices: [] }));
    else if (rank < a.rank && name.trim()) {
      a.name = name;
      a.rank = rank;
    }
    return a;
  };
  for (const r of db.query("SELECT company_key AS k, name, site, jobs_system AS system, jobs_slug AS slug, logo_url AS logo FROM company_directory").all() as { k: string; name: string; site: string; system: string; slug: string; logo: string }[]) {
    const a = get(r.k, r.name, 0);
    a.shipped = true;
    a.site ||= r.site;
    if (r.system) {
      a.system = r.system;
      a.slug = r.slug;
    }
    if (r.logo) a.logo = true;
  }
  for (const r of db.query("SELECT name, feed, slug FROM candidates WHERE feed <> '' AND slug <> ''").all() as { name: string; feed: string; slug: string }[]) {
    const a = get(companyKey(r.name), r.name, 2);
    if (!a.followed) {
      a.system = r.feed;
      a.slug = r.slug;
    }
  }
  for (const r of db.query("SELECT name, feed, slug FROM companies ORDER BY id").all() as { name: string; feed: string; slug: string }[]) {
    const a = get(companyKey(r.name), r.name, 1);
    a.followed = true;
    a.system = r.feed;
    a.slug = r.slug;
  }
  for (const r of db.query("SELECT company_key AS k, company, address, city, source, shipped_from AS sf, found_at AS at, lat FROM company_offices WHERE city <> '' ORDER BY id").all() as { k: string; company: string; address: string; city: string; source: string; sf: string; at: string; lat: number | null }[]) {
    get(r.k, r.company, 3).offices.push({ city: r.city, address: r.address, company: r.company, source: r.source, at: r.at, lat: r.lat });
  }
  for (const r of db.query("SELECT company_key AS k, website FROM company_facts WHERE website <> ''").all() as { k: string; website: string }[]) {
    const a = acc.get(r.k);
    if (a) a.site = hostOf(r.website) || a.site;
  }
  for (const r of db.query("SELECT company_key AS k FROM company_logos WHERE image IS NOT NULL OR feed_url <> ''").all() as { k: string }[]) {
    const a = acc.get(r.k);
    if (a) a.logo = true;
  }
  const rows: DirRow[] = [];
  for (const [key, a] of acc) {
    if (!a.name.trim()) continue;
    const own = a.offices.filter((o) => o.source !== "shipped");
    const byHand = a.offices.some((o) => o.source === "hand");
    const dated = a.offices.map((o) => o.at.slice(0, 10)).filter((d) => d > "1970-01-01").sort();
    const first = [...a.offices].sort((p, q) => Number(q.lat !== null) - Number(p.lat !== null) || (p.city < q.city ? -1 : 1))[0];
    const street = first && addressKey(first.address) !== addressKey(first.company) ? first.address : "";
    const fromSource = own.find((o) => o.source !== "hand")?.source;
    rows.push({
      key,
      name: a.name,
      site: a.site,
      jobs: a.system ? { system: a.system, slug: a.slug, followed: a.followed } : null,
      offices: { count: a.offices.length, first: first ? (street ? `${first.city} · ${street}` : first.city) : "" },
      hasAddress: a.offices.some((o) => o.lat !== null),
      logo: a.logo,
      known: byHand ? "hand" : a.shipped && own.length === 0 && !a.followed ? "shipped" : "found",
      from: byHand ? "" : a.shipped && own.length === 0 && !a.followed ? "" : fromSource ? (FROM_WORDS[fromSource] ?? fromSource) : a.followed ? "a followed board" : "",
      checked: dated[dated.length - 1] ?? null,
    });
  }
  return rows.sort((p, q) => (fold(p.name) < fold(q.name) ? -1 : fold(p.name) > fold(q.name) ? 1 : p.key < q.key ? -1 : 1));
}

const hostOf = (site: string): string => {
  try {
    return new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

export function directoryCounts(rows: DirRow[], shipped: number, followed: number): DirCounts {
  const withAddress = rows.filter((r) => r.hasAddress).length;
  const withLogo = rows.filter((r) => r.logo).length;
  return { companies: rows.length, shipped, followed, withAddress, withLogo, noAddress: rows.length - withAddress, noLogo: rows.length - withLogo, byHand: rows.filter((r) => r.known === "hand").length };
}

/** One page of the directory, filtered and searched here so a long directory never reaches the page whole. */
export function directoryPage(db: Database, o: { q: string; filter: DirFilter; offset: number; limit: number }): { counts: DirCounts; total: number; rows: DirRow[] } {
  const all = directoryAll(db);
  const n = (sql: string): number => (db.query(sql).get() as { n: number }).n;
  const counts = directoryCounts(all, n("SELECT COUNT(*) AS n FROM company_directory"), n("SELECT COUNT(*) AS n FROM companies"));
  const q = fold(o.q.trim());
  const hit = all.filter((r) => (o.filter === "no-address" ? !r.hasAddress : o.filter === "no-logo" ? !r.logo : o.filter === "by-hand" ? r.known === "hand" : true) && (!q || fold(r.name).includes(q) || fold(r.site).includes(q)));
  return { counts, total: hit.length, rows: hit.slice(o.offset, o.offset + o.limit) };
}
