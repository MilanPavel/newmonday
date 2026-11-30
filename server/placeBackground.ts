import type { Database } from "bun:sqlite";
import type { Activity } from "./activity.ts";
import { countryName, km } from "./feeds/places.ts";
import { cached, geocode, GeoError, geocoderSetting, type Geocoder } from "./geocode.ts";
import { lookupOsm, osmKnown } from "./osm.ts";
import { rankPairs, type RankedPair } from "./placeRank.ts";
import { addressQuery, CITY_KM, cityKey, mergeOffices, officesIn, placePostings } from "./placing.ts";
import { fetchAres, fetchOverpass, fetchWikidata, foldCity, matchOffice, readSite, ServiceError, type Fetch, type OfficeFeature, type WikiFacts } from "./placeSources.ts";
import { ensurePerson, PERSON } from "./profile.ts";

/**
 * Places in the background (22.28.1). One worker in the server process fills the map while nothing else needs the network: it takes the
 * waiting company-and-city pair the owner cares most about (`rankPairs`), runs the ladder of sources for it, cheapest first, and stops at
 * the first hit in the posting's city. The ladder, in the order it is tried:
 *   1. overpass   one request for a whole city (every named office there, kept 30 days), the company matched locally by name;
 *   2. osm        the company's name asked of Nominatim inside the city (the older lookup; the night uses it too);
 *   3. wikidata   once for a company: its headquarters, website and logo; the headquarters counts only within CITY_KM of the city;
 *   4. site       the company's own website, at most 3 pages, an address that names the city;
 *   5. register   Czech companies only: the registered seat from ARES, when it lies in the city.
 * (The posting's own text comes before all of these and golem's page read after them; both exist already.)
 *
 * Pace: one outside request every 5 seconds over all services, a service's own gap on top (Overpass 10 s), a daily cap of requests (a run
 * setting, 0 turns the worker off), an exponential back-off for a service that answered with an error or a limit, and no request at all
 * while the owner's own request or the night runs. Only a company's name and a city's box leave the machine, and the company's own public pages are read.
 */

/** The gap between two outside requests, whichever services they go to. */
export const GLOBAL_GAP_MS = 5000;
/** A service's own gap on top of the global one. Nominatim's one-a-second limit lives in its own limiter. */
export const SERVICE_GAP_MS: Record<Service, number> = { overpass: 10_000, nominatim: 1000, wikidata: 5000, site: 5000, register: 5000 };
export const BACKOFF_BASE_MS = 60_000;
export const BACKOFF_MAX_MS = 3_600_000;
/** A "not found" is asked again after this long, per step. */
export const RETRY_MS = 30 * 86_400_000;
export const START_DELAY_MS = 60_000;
export const DEFAULT_DAILY_CAP = 1500;
/** A line goes to the activity log for every this many pairs. */
export const SUMMARY_EVERY = 50;
/** How long a ranking is used before it is made again. */
const RANK_MS = 300_000;

export type Service = "overpass" | "nominatim" | "wikidata" | "site" | "register";
export type Step = "overpass" | "osm" | "wikidata" | "site" | "register";
export const STEPS: readonly Step[] = ["overpass", "osm", "wikidata", "site", "register"];
const SERVICE_OF: Record<Step, Service> = { overpass: "overpass", osm: "nominatim", wikidata: "wikidata", site: "site", register: "register" };
/** What each step's hit is called in a company's list of offices. */
const SOURCE_OF: Record<Exclude<Step, "osm">, string> = { overpass: "osm", wikidata: "wikidata", site: "site", register: "register" };
export const STEP_LABEL: Record<Step, string> = { overpass: "OpenStreetMap, whole city", osm: "OpenStreetMap, by name", wikidata: "Wikidata headquarters", site: "the company's site", register: "registered seat (ARES)" };

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

class Stopped extends Error {}
class CapReached extends Error {}

export type BgStatus = {
  /** running: working or waiting for its next turn; paused: by the owner, by a request of the owner, or by today's cap; off: not started, cap 0, or the map service is off. */
  state: "running" | "paused" | "off";
  why: string;
  paused: boolean;
  /** Pairs that still have a step to try. */
  waiting: number;
  today: { requests: number; pairs: number; hits: number };
  cap: number;
  rates: { step: string; label: string; tried: number; hits: number }[];
  current: { company: string; city: string; step: Step; label: string } | null;
  errors: { service: Service; message: string; at: string; until: string | null }[];
};

export type BgDeps = {
  db: Database;
  /** The geocoder to use now (the setting "off" gives one that knows nothing). */
  geocoder: () => Geocoder;
  /** The network. A test hands in a fake. */
  fetch?: Fetch;
  clock?: Clock;
  /** True while the owner's own request or the night runs: the worker sends nothing then. */
  busy?: () => boolean;
  activity?: Activity;
  startDelayMs?: number;
  overpassUrl?: string;
};

type Backoff = { failures: number; until: number; message: string; at: string };

const day = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export type TickResult = "off" | "paused" | "busy" | "capped" | "idle" | "worked" | "backoff";

export class PlacesBackground {
  private readonly clock: Clock;
  private readonly f: Fetch;
  private started = false;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private readonly abort = new AbortController();
  private lastAny = -Infinity;
  private readonly lastOf = new Map<Service, number>();
  private readonly backoff = new Map<Service, Backoff>();
  private ranked: RankedPair[] = [];
  private rankedAt = -Infinity;
  private cur: BgStatus["current"] = null;
  private summary = { pairs: 0, hits: 0, by: new Map<Step, number>() };

  constructor(private readonly d: BgDeps) {
    this.clock = d.clock ?? realClock;
    this.f = d.fetch ?? ((url, init) => fetch(url, init));
  }

  private now(): Date {
    return new Date(this.clock.now());
  }

  // ---- settings ---------------------------------------------------------------------------------------------------------------

  private paused(): boolean {
    return (this.d.db.query("SELECT value FROM meta WHERE key = 'places_bg_paused'").get() as { value: string } | null)?.value === "1";
  }

  setPaused(on: boolean): void {
    this.d.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('places_bg_paused', ?)").run(on ? "1" : "0");
    this.poke();
  }

  private cap(): number {
    return capOf(this.d.db);
  }

  private count(): { requests: number; pairs: number; hits: number } {
    return (this.d.db.query("SELECT requests, pairs, hits FROM places_bg_days WHERE day = ?").get(day(this.now())) as { requests: number; pairs: number; hits: number } | null) ?? { requests: 0, pairs: 0, hits: 0 };
  }

  private bump(col: "requests" | "pairs" | "hits"): void {
    this.d.db.query(`INSERT INTO places_bg_days (day, ${col}) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET ${col} = ${col} + 1`).run(day(this.now()));
  }

  // ---- the pace ---------------------------------------------------------------------------------------------------------------

  /** Wait for this request's turn (one every GLOBAL_GAP_MS, and the service's own gap), count it, and refuse it past the day's cap. */
  private readonly gateFor = (service: Service) => async (): Promise<void> => {
    if (this.stopping) throw new Stopped();
    const cap = this.cap();
    if (cap <= 0 || this.count().requests >= cap) throw new CapReached();
    const at = this.clock.now();
    const wait = Math.max(0, this.lastAny + GLOBAL_GAP_MS - at, (this.lastOf.get(service) ?? -Infinity) + SERVICE_GAP_MS[service] - at);
    if (wait > 0) await this.nap(wait);
    if (this.stopping) throw new Stopped();
    this.lastAny = this.clock.now();
    this.lastOf.set(service, this.lastAny);
    this.bump("requests");
  };

  /** Sleep that ends early when the worker is told to stop or its settings change. */
  private nap(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let over = false;
      const end = (): void => {
        if (over) return;
        over = true;
        this.wake = null;
        resolve();
      };
      this.wake = end;
      void this.clock.sleep(ms).then(end);
    });
  }

  private poke(): void {
    this.wake?.();
  }

  private blockedFor(service: Service): boolean {
    const b = this.backoff.get(service);
    return !!b && b.until > this.clock.now();
  }

  private fail(service: Service, e: unknown): void {
    const prev = this.backoff.get(service);
    const failures = (prev?.failures ?? 0) + 1;
    const after = e instanceof ServiceError && e.retryAfterMs ? e.retryAfterMs : 0;
    const wait = Math.min(BACKOFF_MAX_MS, Math.max(after, BACKOFF_BASE_MS * 2 ** (failures - 1)));
    this.backoff.set(service, { failures, until: this.clock.now() + wait, message: (e instanceof Error ? e.message : String(e)).slice(0, 160), at: this.now().toISOString() });
  }

  private ok(service: Service): void {
    const b = this.backoff.get(service);
    if (b) this.backoff.set(service, { ...b, failures: 0, until: 0 });
  }

  // ---- what is waiting --------------------------------------------------------------------------------------------------------

  private tried(c: string, city: string, step: Step): boolean {
    if (step === "osm") return osmKnown(this.d.db, c, city, this.now());
    const r = this.d.db.query("SELECT result, tried_at AS at FROM place_steps WHERE company_key = ? AND city_key = ? AND step = ?").get(c, city, step) as { result: string; at: string } | null;
    return !!r && (r.result === "hit" || +this.now() - Date.parse(r.at) < RETRY_MS);
  }

  private record(p: RankedPair, step: Step, result: "hit" | "none"): void {
    this.d.db.query("INSERT OR REPLACE INTO place_steps (company_key, city_key, step, result, tried_at) VALUES (?, ?, ?, ?, ?)").run(p.companyKey, p.cityKey, step, result, this.now().toISOString());
  }

  private website(c: string): string {
    return (this.d.db.query("SELECT website FROM company_facts WHERE company_key = ?").get(c) as { website: string } | null)?.website ?? "";
  }

  /** Has the company an office in this city already (from any source)? */
  private placed(p: RankedPair): boolean {
    const mine = this.d.db.query("SELECT id, city_key, lat, lon FROM company_offices WHERE company_key = ? AND lat IS NOT NULL AND lon IS NOT NULL").all(p.companyKey) as { id: number; city_key: string; lat: number; lon: number }[];
    return mine.length > 0 && officesIn(mine, new Set([p.cityKey]), [{ city: p.city, cc: p.cc ?? "", lat: p.lat, lon: p.lon }]).length > 0;
  }

  /** The steps of the ladder this pair has not been through (or whose "not found" is 30 days old), in order. */
  stepsOf(p: RankedPair, geo: Geocoder = this.d.geocoder()): Step[] {
    if (this.placed(p)) return [];
    const out: Step[] = [];
    if (!this.tried(p.companyKey, p.cityKey, "overpass")) out.push("overpass");
    if (geo.findPlace && !this.tried(p.companyKey, p.cityKey, "osm")) out.push("osm");
    if (!this.tried(p.companyKey, p.cityKey, "wikidata")) out.push("wikidata");
    if (this.website(p.companyKey) && geo.name !== "off" && !this.tried(p.companyKey, p.cityKey, "site")) out.push("site");
    if (p.cc === "CZ" && geo.name !== "off" && !this.tried(p.companyKey, p.cityKey, "register")) out.push("register");
    return out;
  }

  private ranking(): RankedPair[] {
    if (this.clock.now() - this.rankedAt > RANK_MS || !this.ranked.length) {
      this.ranked = rankPairs(this.d.db, this.now());
      this.rankedAt = this.clock.now();
    }
    return this.ranked;
  }

  /** Make the ranking again at the next turn (a setting changed, the owner looked at the map). */
  refresh(): void {
    this.rankedAt = -Infinity;
  }

  private pick(): { pair: RankedPair; step: Step } | null {
    const geo = this.d.geocoder();
    for (const pair of this.ranking()) {
      const step = this.stepsOf(pair, geo).find((s) => !this.blockedFor(SERVICE_OF[s]));
      if (step) return { pair, step };
    }
    return null;
  }

  private waitCache = { at: -Infinity, n: 0 };

  /** How many pairs still have a step to try; counted at most every 10 seconds (it asks the database about every pair). */
  private waitingCount(): number {
    if (this.clock.now() - this.waitCache.at < 10_000) return this.waitCache.n;
    const geo = this.d.geocoder();
    this.waitCache = { at: this.clock.now(), n: this.ranking().filter((p) => this.stepsOf(p, geo).length > 0).length };
    return this.waitCache.n;
  }

  // ---- one turn ---------------------------------------------------------------------------------------------------------------

  /** Why the worker does nothing now, or "". */
  private idleReason(): { result: TickResult; why: string } | null {
    if (!this.started) return { result: "off", why: "the background worker is not running" };
    if (geocoderSetting(this.d.db) === "off") return { result: "off", why: "the map service is off" };
    const cap = this.cap();
    if (cap <= 0) return { result: "off", why: "the daily cap is 0" };
    if (this.paused()) return { result: "paused", why: "paused by you" };
    if (this.d.busy?.()) return { result: "busy", why: "your request or the run is using the map services" };
    if (this.count().requests >= cap) return { result: "capped", why: `today's cap of ${cap} requests is reached; it goes on tomorrow` };
    return null;
  }

  /** One turn: the best waiting pair, one step of its ladder. Never throws for a service that did not answer (the step is tried again after a back-off). */
  async tick(): Promise<TickResult> {
    const idle = this.idleReason();
    if (idle) return idle.result;
    const pick = this.pick();
    if (!pick) return this.ranking().some((p) => this.stepsOf(p).length) ? "backoff" : "idle";
    const { pair, step } = pick;
    this.cur = { company: pair.company, city: pair.city, step, label: STEP_LABEL[step] };
    let hit = false;
    try {
      hit = await this.run(pair, step);
      this.ok(SERVICE_OF[step]);
    } catch (e) {
      if (e instanceof Stopped || e instanceof CapReached) return e instanceof Stopped ? "paused" : "capped";
      // The step stays untried; the service rests. A company's own site is a different host each time: its failure is that company's, not a service's.
      if (step === "site") this.record(pair, "site", "none");
      else this.fail(SERVICE_OF[step], e);
    } finally {
      this.cur = null;
    }
    if (hit) placePostings(this.d.db, this.now());
    this.afterStep(pair, step, hit);
    return "worked";
  }

  private afterStep(pair: RankedPair, step: Step, hit: boolean): void {
    if (!hit && this.stepsOf(pair).length > 0) return;
    this.bump("pairs");
    this.summary.pairs++;
    if (hit) {
      this.bump("hits");
      this.summary.hits++;
      this.summary.by.set(step, (this.summary.by.get(step) ?? 0) + 1);
    }
    if (this.summary.pairs >= SUMMARY_EVERY) this.say();
  }

  /** A line in the activity log for every SUMMARY_EVERY pairs: a smaller job, started and finished at once. */
  private say(): void {
    const { pairs, hits, by } = this.summary;
    this.summary = { pairs: 0, hits: 0, by: new Map() };
    const act = this.d.activity;
    if (!act) return;
    const how = [...by].map(([s, n]) => `${STEP_LABEL[s]} ${n}`).join(", ");
    act.finishJob(act.startJob("places", "Filling the map in the background"), "done", `${pairs} companies looked up, ${hits} places found${how ? ` (${how})` : ""}`);
  }

  /** Run one step; true when it put an office in the pair's city. A service that did not answer throws. */
  private async run(p: RankedPair, step: Step): Promise<boolean> {
    const db = this.d.db;
    const signal = this.abort.signal;
    const gate = this.gateFor(SERVICE_OF[step]);
    const now = this.now();
    const centre = { lat: p.lat, lon: p.lon };
    const keep = (source: string, address: string, lat: number, lon: number, label: string): void => void saveOffice(db, p, source, address, lat, lon, label, now);
    if (step === "overpass") {
      const cc = p.cc ?? "";
      const row = db.query("SELECT fetched_at AS at FROM overpass_cities WHERE city_key = ? AND cc = ?").get(p.cityKey, cc) as { at: string } | null;
      if (!row || +now - Date.parse(row.at) >= RETRY_MS) {
        const features = await fetchOverpass(this.f, gate, p.lat, p.lon, { ...(this.d.overpassUrl ? { url: this.d.overpassUrl } : {}), signal });
        storeCity(db, p.cityKey, cc, features, now);
      }
      const rows = db.query("SELECT name, names, address, lat, lon FROM overpass_offices WHERE city_key = ? AND cc = ?").all(p.cityKey, cc) as { name: string; names: string; address: string; lat: number; lon: number }[];
      const features: OfficeFeature[] = rows.map((r) => ({ name: r.name, names: JSON.parse(r.names) as string[], address: r.address, lat: r.lat, lon: r.lon }));
      const m = matchOffice(p.company, features, centre);
      if (m) keep(SOURCE_OF.overpass, m.address || p.company, m.lat, m.lon, p.company);
      this.record(p, "overpass", m ? "hit" : "none");
      return !!m;
    }
    if (step === "osm") {
      await gate();
      try {
        return await lookupOsm(db, this.d.geocoder(), { ...p, strong: false }, now);
      } catch (e) {
        if (e instanceof GeoError) throw new ServiceError(e.message);
        throw e;
      }
    }
    if (step === "wikidata") {
      const row = db.query("SELECT wikidata_id AS id, fetched_at AS at FROM company_facts WHERE company_key = ?").get(p.companyKey) as { id: string; at: string } | null;
      if (!row || (row.id === "" && +now - Date.parse(row.at) >= RETRY_MS)) {
        const facts = await fetchWikidata(this.f, gate, p.company, { signal });
        storeFacts(db, p.companyKey, facts, now);
      }
      const seats = db.query("SELECT lat, lon FROM wikidata_seats WHERE company_key = ?").all(p.companyKey) as { lat: number; lon: number }[];
      const near = seats.filter((s) => km(centre.lat, centre.lon, s.lat, s.lon) <= CITY_KM).sort((a, b) => km(centre.lat, centre.lon, a.lat, a.lon) - km(centre.lat, centre.lon, b.lat, b.lon))[0];
      if (near) keep(SOURCE_OF.wikidata, "Headquarters", near.lat, near.lon, "Headquarters");
      this.record(p, "wikidata", near ? "hit" : "none");
      return !!near;
    }
    const geo = this.d.geocoder();
    const country = p.cc ? countryName(p.cc) : null;
    const isCity = (name: string): boolean => cityKey(name, country) === p.cityKey;
    /** An address in the city, geocoded (the shared Nominatim, within its own limiter), kept only when it lies in the city. */
    const place = async (address: string): Promise<{ lat: number; lon: number } | null> => {
      const q = addressQuery(address, p.city, country, p.cc);
      if (!cached(db, q, now)) await this.gateFor("nominatim")();
      try {
        const { result } = await geocode(db, geo, q, centre, now);
        return result.found && km(centre.lat, centre.lon, result.lat, result.lon) <= CITY_KM ? result : null;
      } catch (e) {
        if (e instanceof GeoError) throw new ServiceError(e.message);
        throw e;
      }
    };
    if (step === "site") {
      const read = await readSite(this.f, gate, this.website(p.companyKey), { isCity }, { signal });
      // Two different addresses in the city are two offices, and the posting does not say which: none is used.
      const one = read.addresses.length === 1 ? (read.addresses[0] as string) : "";
      const at = one ? await place(one) : null;
      if (at) keep(SOURCE_OF.site, one, at.lat, at.lon, p.company);
      this.record(p, "site", at ? "hit" : "none");
      return !!at;
    }
    const seat = await fetchAres(this.f, gate, p.company, { signal });
    const at = seat && foldCity(seat.city) !== "" && isCity(seat.city) ? await place(seat.address) : null;
    if (at && seat) keep(SOURCE_OF.register, seat.address, at.lat, at.lon, "Registered seat");
    this.record(p, "register", at ? "hit" : "none");
    return !!at;
  }

  // ---- the loop ---------------------------------------------------------------------------------------------------------------

  /** Start working a minute from now. Without a start nothing is ever sent. `loop: false` only switches the worker on (a test drives `tick` itself). */
  start(loop = true): void {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    if (loop) this.loop = this.go();
  }

  private async go(): Promise<void> {
    await this.nap(this.d.startDelayMs ?? START_DELAY_MS);
    while (!this.stopping) {
      let r: TickResult = "idle";
      try {
        r = await this.tick();
      } catch (e) {
        if (e instanceof Stopped) break;
        r = "backoff";
      }
      if (this.stopping) break;
      // After work the next gate does the pacing; when idle or held, look again later.
      await this.nap(r === "worked" ? 0 : r === "busy" ? 15_000 : r === "backoff" ? 30_000 : r === "idle" ? 300_000 : r === "capped" ? 600_000 : 30_000);
    }
  }

  /** Stop at once: a request on its way is cancelled, a sleep ends, and the loop is awaited. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.started = false;
    this.abort.abort();
    this.poke();
    await this.loop?.catch(() => undefined);
    this.loop = null;
  }

  // ---- what the page shows ----------------------------------------------------------------------------------------------------

  status(): BgStatus {
    const db = this.d.db;
    const idle = this.idleReason();
    const rates = (db.query("SELECT step, COUNT(*) AS tried, COALESCE(SUM(result = 'hit'), 0) AS hits FROM place_steps GROUP BY step").all() as { step: Step; tried: number; hits: number }[]).filter((r) => r.step !== "osm");
    const osm = db.query("SELECT COUNT(*) AS tried, COALESCE(SUM(found), 0) AS hits FROM osm_lookups").get() as { tried: number; hits: number };
    const all = [...rates, { step: "osm" as Step, ...osm }];
    return {
      state: !idle ? "running" : idle.result === "off" ? "off" : "paused",
      why: idle?.why ?? "",
      paused: this.paused(),
      waiting: this.waitingCount(),
      today: this.count(),
      cap: this.cap(),
      rates: STEPS.map((s) => {
        const r = all.find((x) => x.step === s);
        return { step: s, label: STEP_LABEL[s], tried: r?.tried ?? 0, hits: r?.hits ?? 0 };
      }),
      current: this.cur,
      errors: [...this.backoff].filter(([, b]) => b.message).map(([service, b]) => ({ service, message: b.message, at: b.at, until: b.until > this.clock.now() ? new Date(b.until).toISOString() : null })),
    };
  }
}

// ---- what the steps keep ----------------------------------------------------------------------------------------------------

function storeCity(db: Database, city: string, cc: string, features: OfficeFeature[], now: Date): void {
  db.transaction(() => {
    db.query("DELETE FROM overpass_offices WHERE city_key = ? AND cc = ?").run(city, cc);
    const put = db.query("INSERT INTO overpass_offices (city_key, cc, name, names, address, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const f of features) put.run(city, cc, f.name, JSON.stringify(f.names), f.address, f.lat, f.lon);
    db.query("INSERT OR REPLACE INTO overpass_cities (city_key, cc, fetched_at, offices) VALUES (?, ?, ?, ?)").run(city, cc, now.toISOString(), features.length);
  })();
}

/** What Wikidata said of a company (nothing, when it has no entry): kept so it is asked once. */
function storeFacts(db: Database, company: string, facts: WikiFacts | null, now: Date): void {
  db.transaction(() => {
    db.query("INSERT OR REPLACE INTO company_facts (company_key, website, logo, wikidata_id, fetched_at) VALUES (?, ?, ?, ?, ?)").run(company, facts?.website ?? "", facts?.logo ?? "", facts?.id ?? "", now.toISOString());
    db.query("DELETE FROM wikidata_seats WHERE company_key = ?").run(company);
    for (const s of facts?.seats ?? []) db.query("INSERT INTO wikidata_seats (company_key, lat, lon) VALUES (?, ?, ?)").run(company, s.lat, s.lon);
  })();
}

/** A company's office in a city, from one source. A later answer of the same source for the same address replaces the point. */
export function saveOffice(db: Database, p: { companyKey: string; company: string; cityKey: string; city: string; cc: string | null }, source: string, address: string, lat: number, lon: number, label: string, now: Date): void {
  db.transaction(() => {
    db.query(
      `INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
       ON CONFLICT (company_key, address, city_key) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, found_at = excluded.found_at WHERE company_offices.source = excluded.source`,
    ).run(p.companyKey, p.company, label, address.slice(0, 200) || p.company, p.city, p.cityKey, p.cc ? (countryName(p.cc) ?? "") : "", lat, lon, now.toISOString(), source);
    mergeOffices(db);
  })();
}

/** The requests a day the worker may send (a run setting kept on the person: the default when there is no person yet). */
export const capOf = (db: Database): number => (db.query("SELECT places_bg_cap AS n FROM people WHERE id = ?").get(PERSON) as { n: number } | null)?.n ?? DEFAULT_DAILY_CAP;

export const MAX_DAILY_CAP = 20_000;

/** Set the daily cap: a whole number from 0 (the worker is off) to MAX_DAILY_CAP. Returns false for a number that is not allowed. */
export function setCap(db: Database, n: unknown): boolean {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_DAILY_CAP) return false;
  ensurePerson(db);
  db.query("UPDATE people SET places_bg_cap = ? WHERE id = ?").run(n, PERSON);
  return true;
}
