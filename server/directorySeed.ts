// mcp.ts first: it and profile.ts import each other, and only this order loads.
import "./mcp.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DIRECTORY_DIR, loadFiles, officeProblem, siteOf, writeDirectory, type DirCompany } from "./directory.ts";
import { companyKey } from "./placing.ts";
import { fetchWikidata, WIKIDATA_URL, type Fetch } from "./placeSources.ts";

/**
 * bun run directory:seed   builds data/companies/*.jsonl from the company lists the repo already ships (server/feeds/data/companies.json),
 * and fills site and head office from Wikidata (CC0) where one confident match exists. It is run by a person, never by a test and never by the app.
 * Polite: one request every two seconds, a pause and a retry after an HTTP 429, a generic User-Agent that names the app and no one else. Every office comes from a Wikidata claim read here;
 * nothing is guessed. DIRECTORY_ONLY=id,id asks again for those companies only and keeps the rest of the files. A company without a confident match keeps its name and board and no site or office.
 */
const GAP_MS = 2000;
const UA = "newmonday-directory-seed/1 (open-source job search app)";
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let last = 0;
const gate = async (): Promise<void> => {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
};
const f: Fetch = (url, init) => fetch(url, { ...init, headers: { ...(init?.headers ?? {}), "user-agent": UA, accept: "application/json" } });

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const dv = (claim: unknown): unknown => obj(obj(obj(claim)["mainsnak"])["datavalue"])["value"];
const live = (claims: Obj, p: string): Obj[] => arr(claims[p]).map(obj).filter((c) => c["rank"] !== "deprecated" && !("P582" in obj(c["qualifiers"])));

async function ask(params: Record<string, string>): Promise<Obj> {
  await gate();
  const res = await f(`${WIKIDATA_URL}?${new URLSearchParams({ ...params, format: "json" })}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return obj(await res.json());
}

const countries = new Map<string, string>();
async function iso(countryQ: string): Promise<string> {
  const hit = countries.get(countryQ);
  if (hit !== undefined) return hit;
  const e = obj(obj(obj(await ask({ action: "wbgetentities", ids: countryQ, props: "claims" }))["entities"])[countryQ]);
  const code = s(dv(live(obj(e["claims"]), "P297")[0]));
  countries.set(countryQ, /^[A-Z]{2}$/.test(code) ? code : "");
  return countries.get(countryQ) ?? "";
}

/** The company's name, once the spelling of its address is taken out: a match is confident only when the site's name part shows the company's slug or name. */
function confident(site: string, name: string, slug: string): boolean {
  const host = site.split("/")[0] ?? "";
  const label = host.split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
  const want = [slug, name].map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((x) => x.length >= 3);
  return want.some((w) => label.includes(w) || (label.length >= 4 && w.includes(label)));
}

async function headOffice(id: string): Promise<{ city: string; cc: string; street: string; lat: number; lon: number } | null> {
  const company = obj(obj(obj(await ask({ action: "wbgetentities", ids: id, props: "claims" }))["entities"])[id]);
  const claims = obj(company["claims"]);
  // Two current head-office statements that name different places (or none preferred): Wikidata does not say which is right, so none is used.
  const seats = live(claims, "P159");
  const preferred = seats.filter((c) => c["rank"] === "preferred");
  const pool = preferred.length ? preferred : seats;
  if (new Set(pool.map((c) => s(obj(dv(c))["id"]))).size !== 1) return null;
  const hq = pool[0];
  if (!hq) return null;
  const placeQ = s(obj(dv(hq))["id"]);
  if (!/^Q\d+$/.test(placeQ)) return null;
  const place = obj(obj(obj(await ask({ action: "wbgetentities", ids: placeQ, props: "labels|claims", languages: "en" }))["entities"])[placeQ]);
  const pc = obj(place["claims"]);
  const city = s(obj(obj(place["labels"])["en"])["value"]);
  // The city and the point come from the same item (the place's label and its own coordinates); a claim's qualifier is never mixed in.
  const point = obj(dv(live(pc, "P625")[0]));
  const lat = Number(point["latitude"]);
  const lon = Number(point["longitude"]);
  const countryQ = s(obj(dv(live(pc, "P17")[0]))["id"]);
  if (!city || !Number.isFinite(lat) || !Number.isFinite(lon) || !/^Q\d+$/.test(countryQ)) return null;
  const cc = await iso(countryQ);
  if (!cc) return null;
  const street = s(obj(dv(live(claims, "P6375")[0]))["text"]).slice(0, 200);
  return { city, cc, street, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 };
}

const list = JSON.parse(readFileSync(resolve(import.meta.dir, "feeds", "data", "companies.json"), "utf8")) as { name: string; feed: string; slug: string }[];
const today = new Date().toISOString().slice(0, 10);
const out: DirCompany[] = [];
const seen = new Set<string>();
let matched = 0;
const only = new Set((process.env["DIRECTORY_ONLY"] ?? "").split(",").filter(Boolean));
for (const c of list) {
  const key = companyKey(c.name);
  if (!key || seen.has(key)) continue;
  if (only.size && !only.has(key.replace(/\s+/g, "-"))) continue;
  seen.add(key);
  const rec: DirCompany = { id: key.replace(/\s+/g, "-"), name: c.name, aliases: [], site: "", jobs: { system: c.feed, slug: c.slug }, offices: [], logo: null };
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const w = await fetchWikidata(f, gate, c.name);
      const site = w ? (siteOf(w.website).split("/")[0] ?? "") : "";
      if (w && site && confident(site, c.name, c.slug)) {
        matched++;
        rec.site = site;
        const hq = await headOffice(w.id);
        // A region is not a city ("Silicon Valley", "Brussels metropolitan area"): such a head office is left out.
        // An office whose point is not near its city (or in its city's country) is dropped, never corrected by guessing.
        const bad = hq ? officeProblem(hq) : null;
        if (bad) console.error(`${c.name}: office dropped, ${bad}`);
        if (hq && !bad && !/metropolitan area|valley/i.test(hq.city)) rec.offices.push({ city: hq.city, cc: hq.cc, street: hq.street, lat: hq.lat, lon: hq.lon, from: "wikidata", checked: today });
      }
      break;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`${c.name}: ${msg}${attempt < 4 ? " (waiting, then again)" : " (kept without site)"}`);
      if (/429|503/.test(msg)) await sleep(60_000 * attempt);
    }
  }
  console.log(`${c.name}: ${rec.site || "-"} ${rec.offices[0]?.city ?? "-"}`);
  out.push(rec);
}
const keep = only.size ? loadFiles(DIRECTORY_DIR).filter((c) => !only.has(c.id)) : [];
const r = writeDirectory([...keep, ...out], DIRECTORY_DIR);
console.log(`seed: ${r.companies} companies, ${matched} matched on Wikidata, ${out.filter((c) => c.site).length} with a site, ${r.offices} offices`);
