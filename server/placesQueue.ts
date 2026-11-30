import type { Database } from "bun:sqlite";
import { Refused } from "./applications.ts";
import { countryCode, countryName, readText, type Place } from "./feeds/places.ts";
import type { GolemHub } from "./golem/hub.ts";
import { geocode, GeoError, type Box, type Geocoder } from "./geocode.ts";
import { findOffices, OFFICES_TIMEOUT_MS, requestOffices } from "./offices.ts";
import { candidatePairs, lookupOsm, type CityPair, type PairFilter } from "./osm.ts";

type PairFilterScope = NonNullable<PairFilter["scope"]>;
import { addressQuery, cityKey, companyKey, placePostings } from "./placing.ts";
import { PERSON } from "./profile.ts";

/** One request is worked through at most this many companies (a whole country asked for at once is not a bulk run on a shared service). */
export const MAX_PAIRS_PER_REQUEST = 300;

export type QueueRequest =
  | { kind: "area"; bounds: Box }
  | { kind: "company"; company: string; city?: string | undefined }
  | { kind: "posting"; posting: number }
  | { kind: "model"; company: string };

/** What the queue is doing now, for the Run view and the map. `done` of `total` companies in this batch; `current` the one being asked. */
export type QueueProgress = {
  running: boolean;
  /** "requests": what the person asked for, first; "night": the rest, up to the night's cap; "" when idle. */
  phase: "" | "requests" | "night";
  total: number;
  done: number;
  found: number;
  notFound: number;
  /** Companies not asked because the night's cap was reached. */
  waiting: number;
  current: { company: string; city: string; how: "osm" | "page" } | null;
  /** Requests of the person not worked through yet. */
  pending: number;
  error: string;
};

const IDLE: QueueProgress = { running: false, phase: "", total: 0, done: 0, found: 0, notFound: 0, waiting: 0, current: null, pending: 0, error: "" };

type Dep = { db: Database; hub: GolemHub | null; /** The geocoder to use now (the setting "off" gives one that knows nothing). */ geocoder: () => Geocoder; now: () => Date; officesTimeoutMs?: number };

type Pending = { id: number; kind: string; company: string; company_key: string; city_key: string; posting: number | null; west: number | null; south: number | null; east: number | null; north: number | null };

/** The one queue of OpenStreetMap lookups: the person's requests go first, the night's rest follows within its cap. Only one thing runs at a time, so a company is never asked twice. */
export class PlacesQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private state: QueueProgress = { ...IDLE };
  private listeners = new Set<(p: QueueProgress) => void>();

  constructor(private readonly d: Dep) {}

  progress(): QueueProgress {
    return { ...this.state, current: this.state.current ? { ...this.state.current } : null, pending: this.pendingCount() };
  }

  /** Follow the progress (the night's Run view). Returns the way to stop following. */
  onProgress(fn: (p: QueueProgress) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<QueueProgress>): void {
    this.state = { ...this.state, ...patch };
    const p = this.progress();
    for (const fn of this.listeners) fn(p);
  }

  private pendingCount(): number {
    return (this.d.db.query("SELECT COUNT(*) AS n FROM places_queue WHERE done_at IS NULL").get() as { n: number }).n;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Put a request in the queue, in the order asked; the lookups start now in the background and go before the night's. */
  enqueue(req: QueueRequest): { id: number; companies: number } {
    const db = this.d.db;
    const at = this.d.now().toISOString();
    let id: number;
    if (req.kind === "area") {
      const [w, s, e, n] = req.bounds;
      id = (db.query("INSERT INTO places_queue (kind, west, south, east, north, requested_at) VALUES ('area', ?, ?, ?, ?, ?) RETURNING id").get(w, s, e, n, at) as { id: number }).id;
    } else if (req.kind === "posting") {
      const p = db.query("SELECT company FROM postings WHERE id = ?").get(req.posting) as { company: string } | null;
      if (!p) throw new Refused("no such posting", 404);
      id = (db.query("INSERT INTO places_queue (kind, company_key, company, posting, requested_at) VALUES ('posting', ?, ?, ?, ?) RETURNING id").get(companyKey(p.company), p.company, req.posting, at) as { id: number }).id;
    } else {
      const name = req.company.trim();
      if (!name || name.length > 120) throw new Refused("a company name is needed", 400);
      const city = req.kind === "company" && req.city?.trim() ? cityKey(req.city.trim(), null) : "";
      id = (db.query("INSERT INTO places_queue (kind, company_key, company, city_key, requested_at) VALUES (?, ?, ?, ?, ?) RETURNING id").get(req.kind, companyKey(name), name, city, at) as { id: number }).id;
      // golem reads the page again also if this run does not finish: the night picks the request up.
      if (req.kind === "model") requestOffices(db, name, this.d.now());
    }
    const companies = req.kind === "model" ? 1 : this.pairsOf(this.row(id)).length;
    this.kick();
    return { id, companies };
  }

  /** Work through what the person asked for, in the background. */
  kick(): void {
    void this.exclusive(() => this.drain("requests")).catch(() => undefined);
  }

  private row(id: number): Pending {
    return this.d.db.query("SELECT id, kind, company, company_key, city_key, posting, west, south, east, north FROM places_queue WHERE id = ?").get(id) as Pending;
  }

  private pairsOf(r: Pending): CityPair[] {
    const f = r.kind === "area" ? { bounds: [r.west, r.south, r.east, r.north] as Box } : r.kind === "posting" ? { posting: r.posting as number } : { company: r.company };
    const pairs = candidatePairs(this.d.db, this.d.now(), f);
    const only = r.kind === "company" && r.city_key ? pairs.filter((p) => p.cityKey === r.city_key) : pairs;
    return only.slice(0, MAX_PAIRS_PER_REQUEST);
  }

  /** The night's turn: first what the person asked for, then the rest, at most `cap` companies asked of OpenStreetMap. */
  run(o: { cap: number; scope: PairFilterScope }): Promise<QueueProgress> {
    return this.exclusive(async () => {
      await this.drain("requests");
      return this.night(o.cap, o.scope);
    });
  }

  private async night(cap: number, scope: PairFilterScope): Promise<QueueProgress> {
    const geo = this.d.geocoder();
    if (!geo.findPlace || cap <= 0) return this.progress();
    const all = candidatePairs(this.d.db, this.d.now(), { scope });
    const todo = all.slice(0, cap);
    this.set({ ...IDLE, running: true, phase: "night", total: todo.length, waiting: all.length - todo.length });
    await this.work(geo, todo);
    this.set({ running: false, current: null });
    return this.progress();
  }

  private async drain(phase: "requests"): Promise<void> {
    const db = this.d.db;
    for (;;) {
      const r = db.query("SELECT id, kind, company, company_key, city_key, posting, west, south, east, north FROM places_queue WHERE done_at IS NULL ORDER BY id LIMIT 1").get() as Pending | null;
      if (!r) break;
      const geo = this.d.geocoder();
      const done = (note: string): void => void db.query("UPDATE places_queue SET done_at = ?, note = ? WHERE id = ?").run(this.d.now().toISOString(), note, r.id);
      if (r.kind === "model") {
        await this.model(r, done);
        continue;
      }
      if (!geo.findPlace) {
        done("the map service is off");
        this.set({ ...IDLE, error: "the map service is off, nothing was asked" });
        continue;
      }
      const pairs = this.pairsOf(r);
      this.set({ ...IDLE, running: true, phase, total: pairs.length });
      const stopped = await this.work(geo, pairs);
      this.set({ running: false, current: null });
      if (stopped) break;
      done(`${this.state.done} asked, ${this.state.found} found`);
    }
  }

  /** golem reads one company's page, because the person asked for it. */
  private async model(r: Pending, done: (note: string) => void): Promise<void> {
    this.set({ ...IDLE, running: true, phase: "requests", total: 1, current: { company: r.company, city: "", how: "page" } });
    try {
      if (!this.d.hub) throw new Error("golem is not set up");
      const runs = await this.d.hub.get();
      const res = await findOffices(this.d.db, runs, r.company, this.d.now, this.d.officesTimeoutMs ?? OFFICES_TIMEOUT_MS);
      done(res.refused ? "golem's researcher may not use the web" : (res.error ?? `${res.offices} offices found`));
      this.set({ done: 1, found: res.offices > 0 ? 1 : 0, notFound: res.offices > 0 ? 0 : 1, error: res.refused ? "golem's researcher may not use the web" : (res.error ?? "") });
    } catch (e) {
      done(`golem is not reachable: ${e instanceof Error ? e.message : String(e)}`);
      this.set({ done: 1, notFound: 1, error: "golem is not reachable" });
    }
    this.set({ running: false, current: null });
  }

  /** Ask for each pair in turn. Returns true when the service stopped answering (the rest waits). */
  private async work(geo: Geocoder, pairs: CityPair[]): Promise<boolean> {
    for (const p of pairs) {
      this.set({ current: { company: p.company, city: p.city, how: "osm" } });
      try {
        const found = await lookupOsm(this.d.db, geo, p, this.d.now());
        this.set(found ? { done: this.state.done + 1, found: this.state.found + 1 } : { done: this.state.done + 1, notFound: this.state.notFound + 1 });
      } catch (e) {
        if (!(e instanceof GeoError)) throw e;
        this.set({ error: `the map service did not answer: ${e.message}`, waiting: this.state.waiting + (pairs.length - this.state.done) });
        placePostings(this.d.db, this.d.now());
        return true;
      }
      // Every answer places the postings of that company at once: the map fills while the queue runs.
      placePostings(this.d.db, this.d.now());
    }
    return false;
  }
}

// ---- by hand ---------------------------------------------------------------------------------------------------------------

export type HandInput = { company: string; city: string; cc?: string | null; address: string; lat?: number | null; lon?: number | null };

/**
 * The person types or fixes the address of a company in a city. It is geocoded (or the point is given); it replaces an earlier typed
 * address of that company in that city, and wins over every other source for the postings there.
 */
export async function setByHand(db: Database, geocoder: Geocoder, i: HandInput, now: Date): Promise<{ lat: number; lon: number; address: string }> {
  const company = i.company.trim();
  const city = i.city.trim();
  const address = i.address.trim().slice(0, 200);
  if (!company || company.length > 120) throw new Refused("a company name is needed", 400);
  if (!city || city.length > 80) throw new Refused("a city is needed", 400);
  if (!address) throw new Refused("an address is needed", 400);
  const cc = i.cc && /^[A-Za-z]{2}$/.test(i.cc) ? i.cc.toUpperCase() : null;
  const read = readText(cc ? `${city}, ${countryName(cc) ?? ""}` : city).places.find((p: Place) => p.city && p.lat !== null && p.lon !== null);
  const near = read ? { lat: read.lat as number, lon: read.lon as number } : null;
  const country = cc ? countryName(cc) : read?.cc ? countryName(read.cc) : null;
  let point: { lat: number; lon: number } | null = null;
  if (typeof i.lat === "number" && typeof i.lon === "number" && Math.abs(i.lat) <= 90 && Math.abs(i.lon) <= 180) point = { lat: i.lat, lon: i.lon };
  else {
    if (geocoder.name === "off") throw new Refused("geocoding is off: give a point (lat and lon) or turn the geocoder on", 409);
    try {
      const q = addressQuery(address, city, country, cc ?? read?.cc ?? countryCode(country));
      const { result } = await geocode(db, geocoder, q, near, now);
      if (result.found) point = { lat: result.lat, lon: result.lon };
    } catch (e) {
      if (e instanceof GeoError) throw new Refused(`the map service did not answer: ${e.message}`, 502);
      throw e;
    }
  }
  if (!point) throw new Refused("that address was not found: check it, or give a point (lat and lon)", 422);
  const key = companyKey(company);
  const ck = cityKey(city, country);
  db.transaction(() => {
    db.query("DELETE FROM company_offices WHERE company_key = ? AND city_key = ? AND source = 'hand'").run(key, ck);
    db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES (?, ?, 'Typed address', ?, ?, ?, ?, '', ?, ?, ?, 'hand') ON CONFLICT (company_key, address, city_key) DO UPDATE SET source = 'hand', lat = excluded.lat, lon = excluded.lon, found_at = excluded.found_at").run(key, company, address, city, ck, country ?? "", point.lat, point.lon, now.toISOString());
  })();
  placePostings(db, now);
  return { ...point, address };
}

/** The typed address of a company in a city goes; the other sources speak again. Returns whether there was one. */
export function clearByHand(db: Database, company: string, city: string, now: Date): boolean {
  const read = readText(city.trim()).places.find((p: Place) => p.city);
  const res = db.query("DELETE FROM company_offices WHERE company_key = ? AND city_key = ? AND source = 'hand'").run(companyKey(company), cityKey(city, read?.cc ? countryName(read.cc) : null));
  placePostings(db, now);
  return res.changes > 0;
}

// ---- what is known ---------------------------------------------------------------------------------------------------------

export type PlaceStats = {
  /** Open postings that are not remote, by where their point came from. */
  postings: { total: number; text: number; osm: number; page: number; hand: number; cityOnly: number; noPlace: number; /** Of `text`, those with only a district's point. */ district: number };
  /** The addresses kept for companies, by source, and OpenStreetMap's answers. */
  addresses: { page: number; osm: number; hand: number; osmAsked: number; osmFound: number; osmNotFound: number };
};

export function placeStats(db: Database): PlaceStats {
  const by = (sql: string): number => (db.query(sql).get(PERSON) as { n: number }).n;
  const base = "FROM postings WHERE closed_at IS NULL AND (owner IS NULL OR owner = ?) AND remote IS NOT 1";
  const off = (s: string): number => (db.query("SELECT COUNT(*) AS n FROM company_offices WHERE source = ?").get(s) as { n: number }).n;
  const asked = db.query("SELECT COUNT(*) AS n, COALESCE(SUM(found), 0) AS f FROM osm_lookups").get() as { n: number; f: number };
  return {
    postings: {
      total: by(`SELECT COUNT(*) AS n ${base}`),
      text: by(`SELECT COUNT(*) AS n ${base} AND place_source = 'text'`),
      osm: by(`SELECT COUNT(*) AS n ${base} AND place_source = 'osm'`),
      page: by(`SELECT COUNT(*) AS n ${base} AND place_source = 'page'`),
      hand: by(`SELECT COUNT(*) AS n ${base} AND place_source = 'hand'`),
      cityOnly: by(`SELECT COUNT(*) AS n ${base} AND place_how = 'city'`),
      noPlace: by(`SELECT COUNT(*) AS n ${base} AND place_how = ''`),
      district: by(`SELECT COUNT(*) AS n ${base} AND place_how = 'district'`),
    },
    addresses: { page: off("page"), osm: off("osm"), hand: off("hand"), osmAsked: asked.n, osmFound: asked.f, osmNotFound: asked.n - asked.f },
  };
}

export type PlaceCompany = { company: string; city: string; lat: number | null; lon: number | null; /** The address, or "" while only the city is known. */ address: string; /** text, osm, page or hand; "" for city only. */ source: string; how: string; postings: number; strong: boolean; /** OpenStreetMap was asked for this company in this city and had nothing. */ notFound: boolean; /** The point is one of several offices of the company in the city (the nearest the centre). */ approx: boolean };

/**
 * The companies that have an open posting in the box (its own point, else its city's), with the address and where it came from.
 * A company with postings in two cities is two rows. At most 500, strong matches first.
 */
export function companiesIn(db: Database, bounds: Box): PlaceCompany[] {
  const [w, s, e, n] = bounds;
  const rows = db
    .query(
      `SELECT p.company, p.places, p.lat, p.lon, p.place_how AS how, p.place_source AS source, p.place_address AS address, p.text_district AS district, p.office_id,
         (SELECT o.address FROM company_offices o WHERE o.id = p.office_id) AS officeAddress,
         EXISTS (SELECT 1 FROM matches m WHERE m.posting = p.id AND m.verdict = 'strong' AND m.state <> 'dismissed') AS strong,
         (SELECT COUNT(*) FROM company_offices o2, company_offices o1 WHERE o1.id = p.office_id AND o2.company_key = o1.company_key AND o2.city_key = o1.city_key AND o2.source = o1.source AND o2.lat IS NOT NULL) AS officesHere
       FROM postings p WHERE p.closed_at IS NULL AND (p.owner IS NULL OR p.owner = ?) AND p.remote IS NOT 1 AND p.place_how <> '' ORDER BY strong DESC, p.prescore DESC, p.id DESC`,
    )
    .all(PERSON) as { company: string; places: string; lat: number | null; lon: number | null; how: string; source: string; address: string; district: string; officeAddress: string | null; strong: number; officesHere: number }[];
  const out = new Map<string, PlaceCompany>();
  for (const r of rows) {
    let city: Place | undefined;
    try {
      city = (JSON.parse(r.places) as Place[]).find((p) => p.city);
    } catch {
      city = undefined;
    }
    const pointed = r.lat !== null && r.lon !== null;
    const lat = pointed ? r.lat : (city?.lat ?? null);
    const lon = pointed ? r.lon : (city?.lon ?? null);
    if (lat === null || lon === null || lat < s || lat > n || lon < w || lon > e) continue;
    const key = `${companyKey(r.company)}|${city ? cityKey(city.city as string, null) : ""}|${pointed ? `${r.lat},${r.lon}` : ""}`;
    const have = out.get(key);
    if (have) {
      have.postings++;
      continue;
    }
    if (out.size >= 500) continue;
    const address = r.how === "office" ? (r.officeAddress ?? "") : r.how === "address" ? r.address : r.how === "district" ? r.district : "";
    const lookedUp = !address && city ? (db.query("SELECT found FROM osm_lookups WHERE company_key = ? AND city_key = ?").get(companyKey(r.company), cityKey(city.city as string, null)) as { found: number } | null) : null;
    out.set(key, { company: r.company, city: city?.city ?? "", lat, lon, address, source: r.source, how: r.how, postings: 1, strong: r.strong === 1, notFound: lookedUp?.found === 0, approx: r.how === "office" && r.source !== "hand" && r.officesHere > 1 });
  }
  return [...out.values()];
}
