import type { Database } from "bun:sqlite";
import { countryName, fold, gazetteer } from "./feeds/places.ts";
import { geocode, GeoError, spacer, type Geocoder } from "./geocode.ts";
import { saveOffice } from "./placeBackground.ts";
import { addressQuery, cityKey, companyKey } from "./placing.ts";
import { fetchWikidata, readSite, ServiceError, type Fetch } from "./placeSources.ts";
import { asLink, hostLabel, spot, systemName, type Ask, type Resolution } from "./resolver.ts";

/**
 * Add companies by name or link (22.31.7): the steps of one line, each its own request so the page can show a cell as it fills.
 *   site     the company's own site: the host of a link that is no hiring-system address, else Wikidata (one search, at most three requests);
 *   system   the hiring system and board, by the resolver (it keeps its own pace and its own 30-day answers);
 *   offices  what is known already, else the company's own pages (at most three, robots.txt allowed), one address that names a city;
 *   logo     the icon from the company's own site, by the slow logo fetcher.
 * No model is asked anywhere. Outside requests are sent only when a person presses Look up, one at a time, at the existing polite gaps.
 */

export type LookupDeps = {
  db: Database;
  fetch: Fetch;
  resolve: ((ask: Ask) => Promise<Resolution>) | null;
  geocoder: () => Geocoder;
  /** Fetch and keep the logo of a company (key); true when there is a picture after it. */
  logo: (key: string) => Promise<boolean>;
  now: () => Date;
  /** The least milliseconds between two outside requests of these steps. */
  gapMs: number;
};

export type SiteAnswer = { name: string; key: string; site: string; link: string; how: string };
export type SystemAnswer =
  | { found: true; name: string; feed: string; slug: string; system: string; boardName: string; open: number; inCountry: number; how: string; boards: { feed: string; slug: string; boardName: string; open: number; inCountry: number }[]; did: string }
  | { found: false; name: string; system: string; readable: false; known: boolean; url: string; tried: string[]; incomplete: boolean; did: string };
export type OfficesAnswer = { count: number; first: string; how: "known" | "site" | "none"; note: string };

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const titled = (s: string): string => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export function createLookup(d: LookupDeps) {
  const gate = spacer(d.gapMs);

  const keepSite = (key: string, website: string, logo: string, id: string): void => {
    d.db
      .query(
        `INSERT INTO company_facts (company_key, website, logo, wikidata_id, fetched_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (company_key) DO UPDATE SET website = CASE WHEN excluded.website <> '' THEN excluded.website ELSE company_facts.website END,
           logo = CASE WHEN excluded.logo <> '' THEN excluded.logo ELSE company_facts.logo END, wikidata_id = CASE WHEN excluded.wikidata_id <> '' THEN excluded.wikidata_id ELSE company_facts.wikidata_id END, fetched_at = excluded.fetched_at`,
      )
      .run(key, website, logo, id, d.now().toISOString());
  };

  /** Step 1: who the company is and where its site is. `asName` keeps the name a person typed when the line is a link they gave later. */
  const site = async (line: string, asName = ""): Promise<SiteAnswer> => {
    const text = line.trim();
    const link = asLink(text);
    const hired = link ? spot(link) : null;
    const name = (asName.trim() || (link ? (hired?.kind === "readable" ? hired.slug : titled(hostLabel(hostOf(link)))) : text)).slice(0, 80).trim();
    const key = companyKey(name);
    if (!key) return { name, key: "", site: "", link, how: "" };
    if (link && !hired) {
      const own = hostOf(link);
      keepSite(key, `https://${own}`, "", "");
      return { name, key, site: own, link, how: "its link" };
    }
    const known = (d.db.query("SELECT website FROM company_facts WHERE company_key = ? AND website <> ''").get(key) as { website: string } | null)?.website;
    if (known) return { name, key, site: hostOf(known), link, how: "known already" };
    const shipped = (d.db.query("SELECT site FROM company_directory WHERE company_key = ? AND site <> ''").get(key) as { site: string } | null)?.site;
    if (shipped) return { name, key, site: shipped, link, how: "came with the app" };
    let facts: Awaited<ReturnType<typeof fetchWikidata>> = null;
    try {
      facts = await fetchWikidata(d.fetch, gate, name);
    } catch (e) {
      if (e instanceof ServiceError) return { name, key, site: "", link, how: "Wikidata did not answer" };
      throw e;
    }
    if (!facts?.website) return { name, key, site: "", link, how: "" };
    keepSite(key, facts.website, facts.logo, facts.id);
    return { name, key, site: hostOf(facts.website), link, how: "Wikidata" };
  };

  /** Step 2: the hiring system. */
  const system = async (name: string, link: string): Promise<SystemAnswer> => {
    if (!d.resolve) throw new ServiceError("no network for this server");
    const got = await d.resolve({ name, link });
    if ("notFound" in got) {
      return { found: false, name, system: got.system ? systemName(got.system) : "", readable: false, known: !!got.system, url: got.url ?? "", tried: got.tried, incomplete: !!got.incomplete, did: got.did ?? "" };
    }
    const boards = (got.boards ?? [got]).map((b) => ({ feed: b.feed, slug: b.slug, boardName: b.boardName, open: b.open, inCountry: b.inCountry }));
    return { found: true, name, feed: got.feed, slug: got.slug, system: systemName(got.feed), boardName: got.boardName, open: got.open, inCountry: got.inCountry, how: got.how, boards, did: got.did ?? "" };
  };

  const known = (key: string): { count: number; first: string } => {
    const rows = d.db.query("SELECT city, address, company FROM company_offices WHERE company_key = ? AND city <> '' ORDER BY (lat IS NULL), id").all(key) as { city: string; address: string; company: string }[];
    const r = rows[0];
    if (!r) return { count: 0, first: "" };
    const street = fold(r.address) !== fold(r.company) && r.address ? r.address : "";
    return { count: rows.length, first: street ? `${r.city} · ${street}` : r.city };
  };

  /** Step 3: the offices. */
  const offices = async (name: string): Promise<OfficesAnswer> => {
    const key = companyKey(name);
    const have = known(key);
    if (have.count > 0) return { ...have, how: "known", note: "" };
    const website = (d.db.query("SELECT website FROM company_facts WHERE company_key = ? AND website <> ''").get(key) as { website: string } | null)?.website ?? (d.db.query("SELECT site FROM company_directory WHERE company_key = ? AND site <> ''").get(key) as { site: string } | null)?.site ?? "";
    if (!website) return { count: 0, first: "", how: "none", note: "no site to read, so no offices yet" };
    const cities = new Map<string, { name: string; cc: string }>();
    const read = await readSite(d.fetch, gate, /^https?:/i.test(website) ? website : `https://${website}`, {
      isCity: (n: string): boolean => {
        const c = gazetteer().get(fold(n));
        if (c) cities.set(fold(c.name), { name: c.name, cc: c.cc });
        return !!c;
      },
    });
    const one = read.addresses.length === 1 ? (read.addresses[0] as string) : "";
    const city = cities.size === 1 ? [...cities.values()][0] : undefined;
    if (!one || !city) return { count: 0, first: "", how: "none", note: read.addresses.length > 1 ? "its site names more than one address; none was taken. The background reader looks again when its jobs are read." : "no address found on its site yet. The background reader looks again when its jobs are read." };
    const country = countryName(city.cc);
    const g = gazetteer().get(fold(city.name));
    const near = g ? { lat: g.lat, lon: g.lon } : null;
    const geo = d.geocoder();
    if (geo.name === "off") return { count: 0, first: "", how: "none", note: "the map service is off, so the address was not placed" };
    try {
      const { result } = await geocode(d.db, geo, addressQuery(one, city.name, country, city.cc), near, d.now());
      if (!result.found) return { count: 0, first: "", how: "none", note: "the address on its site was not found on the map" };
      saveOffice(d.db, { companyKey: key, company: name, cityKey: cityKey(city.name, country), city: city.name, cc: city.cc }, "site", one, result.lat, result.lon, name, d.now());
    } catch (e) {
      if (e instanceof GeoError) return { count: 0, first: "", how: "none", note: `the map service did not answer: ${e.message}` };
      throw e;
    }
    const now = known(key);
    return { ...now, how: "site", note: "" };
  };

  /** Step 4: the logo. */
  const logo = async (name: string): Promise<{ has: boolean }> => ({ has: await d.logo(companyKey(name)) });

  return { site, system, offices, logo };
}
