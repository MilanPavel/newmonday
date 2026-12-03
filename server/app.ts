import type { Database } from "bun:sqlite";
import { Activity, merge, trackSearch } from "./activity.ts";
import { existsSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { board, create, dueCount, edit, move, Refused, remove } from "./applications.ts";
import { dismiss, isSort, isVerdict, listMatches, markSeen, matchDetail, postingDetail, toPipeline } from "./matches.ts";
import { HourlyRead } from "./hourly.ts";
import { NightShift, nextRunAt, type Timer } from "./night.ts";
import { runState, saveSettings } from "./run.ts";
import { PlacesBackground, setCap, MAX_DAILY_CAP } from "./placeBackground.ts";
import { employersView, hide as hideCandidate, markFollowed, MAX_EMPLOYERS_CAP, noteUnfollowed, setEmployersCap } from "./candidates.ts";
import { EmployersBackground } from "./employersBackground.ts";
import { Turn } from "./turn.ts";
import { recordViews } from "./placeRank.ts";
import type { Fetch } from "./placeSources.ts";
import { dataRoutes } from "./data.ts";
import { Debriefs } from "./debrief.ts";
import { PrepBuilder } from "./prep.ts";
import { prepRoutes } from "./prep-api.ts";
import { StoryDrafter } from "./stories.ts";
import { Scorer } from "./scoring.ts";
import { today } from "./today.ts";
import { follow, unfollow } from "./feeds/ingest.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { golemInfo } from "./golem/state.ts";
import { researcherState } from "./researcher.ts";
import { cancelRun, relayRun, runRow, startIntake, type RunOut } from "./intake.ts";
import { dismissedPostings, postingsInArea, readAreaQuery, refreshEstimates } from "./area.ts";
import { readRemoteQuery, remoteFactsOf, remoteList } from "./remote.ts";
import { DEFAULT_HOUR, ensurePerson, profileView, saveProfile } from "./profile.ts";
import { answerPreparation, cancelPreparation, preparation, relayPreparation, startPreparation, studioOf, waitingCount } from "./studio.ts";
import { countryName, searchPlaces } from "./feeds/places.ts";
import { resolveHome, scopeSql } from "./feeds/home.ts";
import { isAdminPath, listPeople, roleOf, setRole, type Role } from "./people.ts";
import { KIND_MIN } from "./feeds/prescore.ts";
import { companies, postings, scopeOf, sources } from "./feeds/queries.ts";
import { companyRows, feedDetail, feedRows, overview, placesNotRead, postingReasoning, sourcePostings } from "./feeds/pipeline.ts";
import { seedCompanies, syncHome } from "./feeds/store.ts";
import { capOf, mcpView, setSiteEnabled } from "./mcp.ts";
import { COMPANY_FEEDS, type Adapter, type Http } from "./feeds/types.ts";
import { asLink, createResolver, followBoard, MAX_BOARDS, type CompanyFeed } from "./resolver.ts";
import { activeGeocoder, GEOCODERS, geocoderSetting, setGeocoder, type Box, type Geocoder } from "./geocode.ts";
import { clearByHand, companiesIn, PlacesQueue, placeStats, setByHand } from "./placesQueue.ts";
import { listOffices, officesState, requestOffices } from "./offices.ts";
import { mapInfo, serveTiles } from "./map.ts";
import { LogoFetcher, logoOf, serveLogo } from "./logos.ts";
import { directoryPage, isDirFilter } from "./companyDirectory.ts";
import { createLookup } from "./companyLookup.ts";
import { exportDirectory } from "./directory.ts";
import type { PlacesCaps } from "./placesStep.ts";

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
  /** The person's home place; empty until they set one (the default home is not theirs). */
  home: string;
  /** The hour the night shift starts (local time) and the next time it will, as an ISO time. */
  nightHour: number;
  nextNight: string;
};

const one = (db: Database, sql: string): number => (db.query(sql).get() as { n: number }).n;

/** NEEDS YOU: the pipeline cards whose next date is today or past, and the drafts waiting for you. (A strong match nobody opened has its own blue dot in the list.) */
export function stats(db: Database, now: Date = new Date()): Stats {
  const person = resolveHome(db);
  const scope = person.scope;
  const open = "closed_at IS NULL AND owner IS NULL";
  const hour = (db.query("SELECT night_hour AS h FROM people ORDER BY id LIMIT 1").get() as { h: number } | null)?.h ?? DEFAULT_HOUR;
  return {
    read: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open}`),
    inArea: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open} AND ${scopeSql(scope)}`),
    yourKind: one(db, `SELECT COUNT(*) AS n FROM postings WHERE ${open} AND ${scopeSql(scope)} AND prescore >= ${KIND_MIN}`),
    matches: one(db, "SELECT COUNT(*) AS n FROM matches WHERE state = 'new'"),
    needsYou: dueCount(db, now) + waitingCount(db),
    applications: one(db, "SELECT COUNT(*) AS n FROM applications"),
    feeds: one(db, `SELECT COUNT(DISTINCT feed) AS n FROM postings WHERE ${open}`),
    snapshot: (db.query(`SELECT MAX(last_seen) AS t FROM postings WHERE ${open}`).get() as { t: string | null }).t,
    scope,
    home: person.isDefault ? "" : person.place,
    nightHour: hour,
    nextNight: nextRunAt(now, hour).toISOString(),
  };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });

export type AppDeps = {
  /** The id of the person using this server, when it is not the first one (`NEWMONDAY_PERSON`): how a member is tried. */
  person?: number;
  /** What "follow a company" uses to ask the feeds. Tests pass fixtures; the server passes the polite one. */
  http?: Http;
  /** The clock; tests pass a fixed one. */
  now?: () => Date;
  /** How the app reaches golem. Without it every call that needs golem says so. */
  golem?: GolemHub;
  /** The night shift's timer; tests pass a fake one. */
  timer?: Timer;
  /** The feed adapters a night reads; all of them by default. */
  adapters?: Adapter[];
  /** What the night's places step looks addresses up with (Nominatim, made once for the whole app). Without it nothing is looked up. */
  geocoder?: Geocoder;
  /** What the places step may spend in a night; 5 companies and 30 requests by default. */
  placesCaps?: PlacesCaps;
  /** The offline map file (`map.pmtiles` in the data folder). When it exists the map uses it and no tile request leaves the machine. */
  tilesFile?: string | null;
  /** The network the background worker (places) reads Overpass, Wikidata, ARES and company sites with; a test hands in a fake. */
  outsideFetch?: Fetch;
  /** The background worker's clock, and how long it waits after `start()` before it asks anyone. */
  bgClock?: import("./placeBackground.ts").Clock;
  bgStartDelayMs?: number;
  /** What the company resolver asks the hiring systems and careers pages with. Without it "Add a company" says there is no network. */
  resolveFetch?: Fetch;
  /** The resolver's pace clock; a test hands in a fake. */
  resolveClock?: import("./placeBackground.ts").Clock;
  /** Another Overpass server than the public one. */
  overpassUrl?: string;
  /** The employers worker's rest after each company; a test shortens it. */
  employersRestMs?: number;
  /** Where "Export to the app's directory" writes (the app's own data/companies by default); a test hands in a temp folder. */
  directoryDir?: string;
  /** The least milliseconds between two outside requests of "Add companies by name or link"; a test sets 0. */
  lookupGapMs?: number;
};

/** The handler, and the night shift and the hourly read behind it: the caller starts their timers and stops them. */
export type App = ((req: Request) => Response | Promise<Response>) & { /** Settles when the boards just followed have been read (for tests). */ reading: () => Promise<void>; night: NightShift; hourly: HourlyRead; prep: PrepBuilder; debriefs: Debriefs; drafter: StoryDrafter; background: PlacesBackground; employers: EmployersBackground };

const NO_GOLEM: GolemHub = {
  get: () => Promise.reject(new GolemUnavailable("this server was started without golem")),
};

const KEEPALIVE_MS = 8000;

/** A run's events as server-sent events: one `data:` line of JSON each, a comment now and then, ending with the run. */
function eventStream(events: AsyncGenerator<unknown>, onCancel?: () => void): Response {
  const enc = new TextEncoder();
  let ping: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      ping = setInterval(() => controller.enqueue(enc.encode(": keepalive\n\n")), KEEPALIVE_MS);
      try {
        for await (const out of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(out)}\n\n`));
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "error", message } satisfies RunOut)}\n\n`));
      } finally {
        clearInterval(ping);
        controller.close();
      }
    },
    async cancel() {
      clearInterval(ping);
      onCancel?.();
      await events.return(undefined);
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

/** The request handler: the JSON API under /api, else the built page. */
export function createApp(db: Database, webDir: string, deps: AppDeps = {}): App {
  seedCompanies(db);
  syncHome(db, resolveHome(db));
  const serveFile = (path: string): Response | null => {
    const full = normalize(join(webDir, path));
    if (full !== webDir && !full.startsWith(webDir + sep)) return null;
    if (!existsSync(full) || !statSync(full).isFile()) return null;
    return new Response(Bun.file(full));
  };
  const now = () => (deps.now ?? (() => new Date()))();
  const applications = async (req: Request, path: string): Promise<Response | null> => {
    const m = /^\/api\/applications(?:\/(\d+)(\/move)?)?$/.exec(path);
    if (!m) return null;
    const id = m[1] === undefined ? null : Number(m[1]);
    const body = async (): Promise<Record<string, unknown>> => {
      const b: unknown = await req.json().catch(() => null);
      if (typeof b !== "object" || b === null || Array.isArray(b)) throw new Refused("a JSON object is needed");
      return b as Record<string, unknown>;
    };
    try {
      if (id === null && req.method === "GET") return json(board(db, now()));
      if (id === null && req.method === "POST") {
        create(db, await body(), now());
        return json(board(db, now()), 201);
      }
      if (id !== null && m[2] && req.method === "POST") {
        const b = await body();
        move(db, id, b["stage"], b["index"], now());
        return json(board(db, now()));
      }
      if (id !== null && !m[2] && req.method === "PATCH") {
        const seen = (): { d: string | null; r: number | null } | null => db.query("SELECT interview_date AS d, interview_round AS r FROM applications WHERE id = ?").get(id) as { d: string | null; r: number | null } | null;
        const before = seen();
        edit(db, id, await body(), now());
        const after = seen();
        // A date set or changed, or a new round, starts the pack. It never waits for golem and never fails the edit.
        if (after?.d && (before?.d !== after.d || before?.r !== after.r)) prep.onCard(id);
        return json(board(db, now()));
      }
      if (id !== null && !m[2] && req.method === "DELETE") {
        remove(db, id);
        return json(board(db, now()));
      }
      return json({ error: "method not allowed" }, 405);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  const hub = deps.golem ?? NO_GOLEM;
  const prep = new PrepBuilder(db, hub, now);
  const debriefs = new Debriefs(db, hub, now);
  const drafter = new StoryDrafter(db, hub, now);
  const body = async (req: Request): Promise<unknown> => req.json().catch(() => null);
  /** The profile, the home, the CV and the runs of the first run and of "read my CV again". */
  const profile = async (req: Request, path: string, q: URLSearchParams): Promise<Response | null> => {
    try {
      if (path === "/api/profile") {
        if (req.method === "GET") return json(profileView(db));
        if (req.method === "PUT") {
          const sent = await body(req);
          // "Save my profile and start the first search": the first run starts once, when this save is the first one that confirms a profile.
          const first = typeof sent === "object" && sent !== null && (sent as Record<string, unknown>)["startFirstRun"] === true;
          const saved = saveProfile(db, sent, now());
          refreshEstimates(db);
          night.rearm();
          if (!first) return json(saved);
          const why = !saved.onboarded ? "the profile is not confirmed yet, so no search was started" : !night.neverRan() ? "a search was started before, so the first one is not started again" : night.blocked();
          if (why) return json({ ...saved, firstRun: { started: false, why } });
          return json({ ...saved, firstRun: { started: true, why: "", run: await night.runNow("first") } });
        }
        return json({ error: "method not allowed" }, 405);
      }
      if (path === "/api/places" && req.method === "GET") return json({ places: searchPlaces(q.get("q") ?? "") });
      if (path === "/api/intake" && req.method === "POST") {
        try {
          return json({ run: await startIntake(db, hub, await body(req), now()) }, 201);
        } catch (err) {
          if (err instanceof Refused) throw err;
          // golem is not there, or refused: say why, and keep what the person typed (the CV is stored).
          return json({ error: err instanceof GolemUnavailable ? err.message : `golem could not start the run: ${err instanceof Error ? err.message : String(err)}`, golem: false }, 503);
        }
      }
      const m = /^\/api\/runs\/([\w.:-]{1,80})(\/events|\/cancel)?$/.exec(path);
      if (m) {
        const id = m[1] ?? "";
        if (m[2] === "/events" && req.method === "GET") {
          if (!runRow(db, id)) throw new Refused("no such run", 404);
          return eventStream(relayRun(db, hub, id, now));
        }
        if (m[2] === "/cancel" && req.method === "POST") {
          try {
            return json({ canceled: await cancelRun(db, hub, id, now()) });
          } catch (err) {
            if (err instanceof Refused) throw err;
            return json({ error: err instanceof Error ? err.message : String(err) }, 503);
          }
        }
        if (!m[2] && req.method === "GET") {
          const row = runRow(db, id);
          if (!row) throw new Refused("no such run", 404);
          return json({ id, kind: row.kind, status: row.status, error: row.error, result: row.result ? JSON.parse(row.result) : null });
        }
        return json({ error: "method not allowed" }, 405);
      }
      return null;
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  const scorer = new Scorer(db, hub, deps.http, now);
  // The one queue of OpenStreetMap lookups: the person's requests and the night's places stage share it, so nothing is asked twice.
  const placesQueue = new PlacesQueue({ db, hub, geocoder: () => activeGeocoder(db, deps.geocoder), now });
  const activity = new Activity(db, now);
  scorer.activity = activity;
  // Places in the background: made here, started by main.ts (a minute after the server is up), never by a test.
  const turn = new Turn();
  /** How many of the owner's own "find this company" requests are on their way: the employers worker waits for them. */
  let ownerResolving = 0;
  const background = new PlacesBackground({ db, turn, geocoder: () => activeGeocoder(db, deps.geocoder), activity, busy: (): boolean => placesQueue.progress().running || placesQueue.progress().pending > 0 || night.running(), ...(deps.outsideFetch ? { fetch: deps.outsideFetch } : {}), ...(deps.bgClock ? { clock: deps.bgClock } : {}), ...(deps.bgStartDelayMs !== undefined ? { startDelayMs: deps.bgStartDelayMs } : {}), ...(deps.overpassUrl ? { overpassUrl: deps.overpassUrl } : {}) });
  // The company resolver: one pace for everyone who adds a company. Without a network handed in it is off.
  const resolveCompany = deps.resolveFetch ? createResolver({ db, fetch: deps.resolveFetch, now, ...(deps.resolveClock ? { clock: deps.resolveClock } : {}), ...(deps.adapters ? { adapters: deps.adapters } : {}) }) : null;
  const pendingReads = new Set<Promise<void>>();
  const night = new NightShift({ activity, db, hub, http: deps.http, now, prep, places: placesQueue, batchRunning: () => scorer.running(), readRunning: (): boolean => hourly.running(), ...(deps.timer ? { timer: deps.timer } : {}), ...(deps.adapters ? { adapters: deps.adapters } : {}), ...(deps.geocoder ? { geocoder: deps.geocoder } : {}), ...(deps.placesCaps ? { placesCaps: deps.placesCaps } : {}) });
  // Candidate employers resolved in the background (22.29.2): made here, started by main.ts, never by a test. It shares the resolver's pace and the places worker's turn.
  const employers = new EmployersBackground({
    db,
    turn,
    activity,
    resolve: resolveCompany ? (ask) => resolveCompany(ask) : null,
    follow: async (o) => {
      if (!deps.http) throw new Error("no network for this server");
      const c = followBoard(db, o, { http: deps.http, ...(deps.adapters ? { adapters: deps.adapters } : {}), now });
      pendingReads.add(c.done);
      try {
        await c.done;
      } finally {
        pendingReads.delete(c.done);
      }
    },
    busy: (): boolean => ownerResolving > 0 || placesQueue.progress().running || placesQueue.progress().pending > 0 || night.running(),
    ...(deps.bgClock ? { clock: deps.bgClock } : {}),
    ...(deps.bgStartDelayMs !== undefined ? { startDelayMs: deps.bgStartDelayMs } : {}),
    ...(deps.employersRestMs !== undefined ? { restMs: deps.employersRestMs } : {}),
  });
  // The hourly read shares the night's HTTP client, so the one request limiter holds for both. It calls no model.
  const hourly = new HourlyRead({ db, http: deps.http, now, nightRunning: (): boolean => night.running(), ...(deps.timer ? { timer: deps.timer } : {}), ...(deps.adapters ? { adapters: deps.adapters } : {}) });
  scorer.guard = () => (night.running() ? "the night shift is running; wait until it ends" : null);
  /** Today and the night shift: the screen's data, the button, and the night's events. */
  const nights = async (req: Request, path: string, q: URLSearchParams): Promise<Response | null> => {
    const r = /^\/api\/run(?:\/(events|now|stop|settings|history|stage\/([a-z]+)|(\d+)|job\/(\d+)))?$/.exec(path);
    if (r) {
      try {
        const sub = r[1] ?? "";
        if (sub === "" && req.method === "GET") return json(runState(night, db, now(), activity));
        if (sub === "" && req.method === "POST") return json({ run: await night.runNow("person") }, 202);
        if (sub === "events" && req.method === "GET") return eventStream(merge<unknown>(
          (async function* () {
            for await (const n of night.watch()) yield { kind: "night", night: n };
          })(),
          (async function* () {
            for await (const j of activity.watch()) yield { kind: "jobs", ...j };
          })(),
        ));
        if (sub === "now" && req.method === "GET") return json({ now: night.nowRunning() });
        if (r[4] && req.method === "GET") {
          const job = activity.job(Number(r[4]));
          return job ? json({ job, lines: activity.lines({ job: job.id }) }) : json({ error: "no such job" }, 404);
        }
        if (sub === "stop" && req.method === "POST") {
          const b = (await body(req)) as { mode?: unknown } | null;
          return json(night.stopRun(b?.mode));
        }
        if (sub === "settings" && (req.method === "GET" || req.method === "PUT")) {
          if (req.method === "PUT") {
            const saved = saveSettings(db, await body(req));
            night.rearm();
            const { note, ...settings } = saved;
            return json({ settings, ...(note ? { note } : {}) });
          }
          return json({ settings: runState(night, db, now(), activity, 0).settings });
        }
        if (sub === "history" && req.method === "GET") return json({ history: night.recent(Math.min(50, Math.max(1, Number(q.get("limit")) || 20))) });
        if (r[2] && req.method === "POST") return json({ run: await night.runStage(r[2]) }, 202);
        if (r[3] && req.method === "GET") {
          const one = night.find(Number(r[3]));
          return one ? json({ run: one }) : json({ error: "no such run" }, 404);
        }
        return json({ error: "method not allowed" }, 405);
      } catch (err) {
        if (err instanceof Refused) return json({ error: err.message }, err.status);
        throw err;
      }
    }
    const m = /^\/api\/(today|night\/(?:run|events))$/.exec(path);
    if (!m) return null;
    try {
      if (m[1] === "today" && req.method === "GET") {
        const golem = await golemInfo(hub, db);
        return json({ ...today(db, night, now()), golem });
      }
      if (m[1] === "night/run" && req.method === "POST") return json({ night: await night.runNow() }, 202);
      if (m[1] === "night/events" && req.method === "GET") return eventStream((async function* () {
        for await (const n of night.watch()) yield { kind: "night", night: n };
      })());
      return json({ error: "method not allowed" }, 405);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  /** The matches: the list, one match, the batch of scoring runs and the two actions. */
  const matches = async (req: Request, path: string, q: URLSearchParams): Promise<Response | null> => {
    const m = /^\/api\/matches(?:\/(score(?:\/events|\/stop)?|\d+(?:\/(?:pipeline|dismiss|restore|seen))?))?$/.exec(path);
    if (!m) return null;
    const sub = m[1] ?? "";
    try {
      if (sub === "" && req.method === "GET") {
        const verdict = q.get("verdict");
        const view = listMatches(db, { scope: scopeOf(db, q.get("scope")), verdict: isVerdict(verdict) ? verdict : null, dismissed: q.get("show") === "dismissed", sort: isSort(q.get("sort")) ? (q.get("sort") as "score" | "new") : "score" }, now());
        const person = db.query("SELECT confirmed_at AS confirmedAt FROM people ORDER BY id LIMIT 1").get() as { confirmedAt: string | null } | null;
        const golem = await golemInfo(hub, db);
        return json({ ...view, confirmed: Boolean(person?.confirmedAt), golem, batch: scorer.running() ? scorer.view() : null });
      }
      if (sub === "score" && req.method === "POST") {
        try {
          return json({ batch: await scorer.start(await body(req)) }, 202);
        } catch (err) {
          if (err instanceof Refused) throw err;
          return json({ error: err instanceof GolemUnavailable ? err.message : `golem is not reachable: ${err instanceof Error ? err.message : String(err)}`, golem: false }, 503);
        }
      }
      if (sub === "score/stop" && req.method === "POST") return json({ batch: await scorer.stop() });
      if (sub === "score/events" && req.method === "GET") return eventStream(
        (async function* () {
          for await (const batch of scorer.watch()) yield { kind: "batch", batch };
        })(),
      );
      const one = /^(\d+)(?:\/(pipeline|dismiss|restore|seen))?$/.exec(sub);
      if (one) {
        const id = Number(one[1]);
        if (!one[2] && req.method === "GET") return json({ match: matchDetail(db, id, now()) });
        if (req.method === "POST" && one[2]) {
          if (one[2] === "pipeline") toPipeline(db, id, now());
          else if (one[2] === "seen") markSeen(db, id, now());
          else dismiss(db, id, one[2] === "restore");
          return json({ ok: true });
        }
      }
      return json({ error: "method not allowed" }, 405);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  /** The studio: one posting's screen, the start of a preparation, and a preparation's events, answer and cancel. */
  const studio = async (req: Request, path: string): Promise<Response | null> => {
    const m = /^\/api\/(studio|preparations)\/(\d+)(?:\/(prepare|events|answer|cancel))?$/.exec(path);
    if (!m) return null;
    const id = Number(m[2]);
    const sub = m[3] ?? "";
    try {
      if (m[1] === "studio") {
        if (!sub && req.method === "GET") {
          const view = studioOf(db, id);
          const golem = await golemInfo(hub, db);
          return json({ ...view, golem });
        }
        if (sub === "prepare" && req.method === "POST") {
          try {
            return json({ preparation: await startPreparation(db, hub, id, await body(req), now(), deps.http) }, 201);
          } catch (err) {
            if (err instanceof Refused) throw err;
            return json({ error: err instanceof GolemUnavailable ? err.message : `golem could not start the run: ${err instanceof Error ? err.message : String(err)}`, golem: false }, 503);
          }
        }
        return json({ error: "method not allowed" }, 405);
      }
      if (!sub && req.method === "GET") return json({ preparation: preparation(db, id) });
      if (sub === "events" && req.method === "GET") {
        preparation(db, id);
        return eventStream(relayPreparation(db, hub, id, now));
      }
      if (sub === "answer" && req.method === "POST") {
        try {
          return json({ preparation: await answerPreparation(db, hub, id, await body(req), now()) });
        } catch (err) {
          if (err instanceof Refused) throw err;
          return json({ error: err instanceof Error ? err.message : String(err), golem: false }, 503);
        }
      }
      if (sub === "cancel" && req.method === "POST") {
        try {
          return json({ canceled: await cancelPreparation(db, hub, id, now()) });
        } catch (err) {
          if (err instanceof Refused) throw err;
          return json({ error: err instanceof Error ? err.message : String(err), golem: false }, 503);
        }
      }
      return json({ error: "method not allowed" }, 405);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  /**
   * The job sites searched over MCP: the state of the sites, "Search more sources", its events, and a site's switch.
   * A search that cannot run for a site says so in that site's row; only a second search at once is refused.
   */
  const jobSites = async (req: Request, path: string): Promise<Response | null> => {
    const m = /^\/api\/mcp(?:\/(search|events|sites\/([a-z]{1,30})))?$/.exec(path);
    if (!m) return null;
    const sub = m[1] ?? "";
    try {
      if (sub === "" && req.method === "GET") return json({ mcp: mcpView(db, now()), search: night.mcp.view() });
      if (sub === "search" && req.method === "GET") return json({ search: night.mcp.view() });
      if (sub === "search" && req.method === "POST") {
        const search = night.mcp.start("manual");
        trackSearch(activity, night.mcp, capOf(db));
        return json({ search }, 202);
      }
      if (sub === "events" && req.method === "GET") return eventStream((async function* () {
        for await (const search of night.mcp.watch()) yield { kind: "search", search };
      })());
      if (m[2] && (req.method === "POST" || req.method === "PATCH")) {
        const b = await body(req);
        setSiteEnabled(db, m[2], typeof b === "object" && b !== null ? (b as Record<string, unknown>)["enabled"] : undefined);
        return json({ mcp: mcpView(db, now()) });
      }
      return json({ error: "method not allowed" }, 405);
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  /** The Sources screen's data beyond `/api/sources`: the overview, the feeds, the companies, the postings and one posting's reasoning, the places not read. */
  const sourcesApi = (rest: string, q: URLSearchParams): Response => {
    const limitOf = (max: number, fallback: number): number => Math.min(max, Math.max(1, Number(q.get("limit")) || fallback));
    if (rest === "overview") return json(overview(db, q.get("scope"), now()));
    if (rest === "feeds") return json({ feeds: feedRows(db, now()) });
    const feed = rest.match(/^feeds\/([a-z]+)$/);
    if (feed) {
      const detail = feedDetail(db, feed[1] as string, now());
      return detail ? json(detail) : json({ error: "no such feed" }, 404);
    }
    if (rest === "companies") return json({ companies: companyRows(db, scopeOf(db, q.get("scope")), q.get("feed") ?? undefined, q.get("q") ?? "") });
    if (rest === "postings") {
      return json(sourcePostings(db, { q: q.get("q") ?? "", scope: scopeOf(db, q.get("scope")), feed: q.get("feed"), cls: q.get("class"), place: q.get("place"), after: q.get("after"), limit: limitOf(200, 80) }));
    }
    const posting = rest.match(/^postings\/(\d+)$/);
    if (posting) {
      const one = postingReasoning(db, Number(posting[1]), now());
      return one ? json(one) : json({ error: "no such posting" }, 404);
    }
    if (rest === "places") return json(placesNotRead(db, { q: q.get("q") ?? "", limit: limitOf(500, 50) }));
    return json({ error: "not found" }, 404);
  };
  /** Four numbers west,south,east,north as a list or a comma string, or null. */
  const boxOf = (v: unknown): Box | null => {
    const a = typeof v === "string" ? v.split(",").map(Number) : Array.isArray(v) ? (v as unknown[]).map(Number) : [];
    const [w, s, e, n] = a;
    return a.length === 4 && a.every((x) => Number.isFinite(x)) && w! <= e! && s! <= n! && Math.abs(s!) <= 90 && Math.abs(n!) <= 90 ? [w!, s!, e!, n!] : null;
  };
  /** Places: a company's offices, the person's request to read them again, and the geocoder setting. */
  const placesApi = async (req: Request, path: string, q: URLSearchParams): Promise<Response | null> => {
    try {
      if (path === "/api/offices" && req.method === "GET") {
        const company = q.get("company")?.trim() || undefined;
        return json({ offices: listOffices(db, company), ...(company ? { state: officesState(db, company) } : {}) });
      }
      if (path === "/api/offices/request" && req.method === "POST") {
        const b = (await body(req)) as { company?: unknown } | null;
        const company = typeof b?.company === "string" ? b.company : "";
        requestOffices(db, company, now());
        // Recorded as a smaller job, so Run lists it; the reading itself happens in the next run.
        if (company.trim()) activity.finishJob(activity.startJob("offices", `Offices of ${company.trim().slice(0, 80)}`), "done", "asked; the next run reads them");
        return json({ ok: true, note: "the next night reads this company's offices again" }, 202);
      }
      // Places by code: what is known, the queue, a typed address.
      if (path === "/api/places/stats" && req.method === "GET") return json(placeStats(db));
      if (path === "/api/places/companies" && req.method === "GET") {
        const bounds = boxOf(q.get("bounds"));
        if (!bounds) return json({ error: "bounds are four numbers: west,south,east,north" }, 400);
        return json({ companies: companiesIn(db, bounds) });
      }
      if (path === "/api/places/background" && req.method === "GET") return json(background.status());
      if (path === "/api/places/background" && req.method === "PUT") {
        const b = (await body(req)) as { paused?: unknown; cap?: unknown } | null;
        if (b === null || typeof b !== "object" || (b.paused === undefined && b.cap === undefined)) throw new Refused("give paused (true or false) or cap (a whole number)");
        if (b.paused !== undefined && typeof b.paused !== "boolean") throw new Refused("paused is true or false");
        if (b.cap !== undefined && !setCap(db, b.cap)) throw new Refused(`the daily cap is a whole number from 0 to ${MAX_DAILY_CAP}`);
        if (typeof b.paused === "boolean") background.setPaused(b.paused);
        background.refresh();
        return json(background.status());
      }
      if (path === "/api/places/queue" && req.method === "GET") return json(placesQueue.progress());
      if (path === "/api/places/queue" && req.method === "POST") {
        const b = ((await body(req)) ?? {}) as { bounds?: unknown; company?: unknown; city?: unknown; posting?: unknown };
        const bounds = boxOf(b.bounds);
        if (bounds) return json({ ...placesQueue.enqueue({ kind: "area", bounds }), progress: placesQueue.progress() }, 202);
        if (typeof b.posting === "number" && Number.isInteger(b.posting)) return json({ ...placesQueue.enqueue({ kind: "posting", posting: b.posting }), progress: placesQueue.progress() }, 202);
        if (typeof b.company === "string") return json({ ...placesQueue.enqueue({ kind: "company", company: b.company, city: typeof b.city === "string" ? b.city : undefined }), progress: placesQueue.progress() }, 202);
        return json({ error: "give bounds (west,south,east,north), a posting id, or a company" }, 400);
      }
      if (path === "/api/places/model" && req.method === "POST") {
        const b = (await body(req)) as { company?: unknown } | null;
        return json({ ...placesQueue.enqueue({ kind: "model", company: typeof b?.company === "string" ? b.company : "" }), progress: placesQueue.progress() }, 202);
      }
      if (path === "/api/places/hand" && req.method === "POST") {
        const b = ((await body(req)) ?? {}) as Record<string, unknown>;
        const got = await setByHand(db, activeGeocoder(db, deps.geocoder), { company: String(b["company"] ?? ""), city: String(b["city"] ?? ""), address: String(b["address"] ?? ""), cc: typeof b["cc"] === "string" ? b["cc"] : null, lat: typeof b["lat"] === "number" ? b["lat"] : null, lon: typeof b["lon"] === "number" ? b["lon"] : null }, now());
        return json({ ok: true, ...got, source: "hand" });
      }
      if (path === "/api/places/hand" && req.method === "DELETE") {
        const b = ((await body(req)) ?? {}) as Record<string, unknown>;
        return json({ ok: true, removed: clearByHand(db, String(b["company"] ?? ""), String(b["city"] ?? ""), now()) });
      }
      if (path === "/api/geocoder" && req.method === "GET") return json({ geocoder: geocoderSetting(db), options: GEOCODERS });
      if (path === "/api/geocoder" && (req.method === "POST" || req.method === "PATCH")) {
        const b = (await body(req)) as { geocoder?: unknown } | null;
        try {
          return json({ geocoder: setGeocoder(db, b?.geocoder), options: GEOCODERS });
        } catch {
          return json({ error: `the geocoder is one of: ${GEOCODERS.join(", ")}` }, 400);
        }
      }
      return null;
    } catch (err) {
      if (err instanceof Refused) return json({ error: err.message }, err.status);
      throw err;
    }
  };
  const lookup = createLookup({
    db,
    fetch: deps.outsideFetch ?? deps.resolveFetch ?? ((): Promise<Response> => Promise.reject(new Error("no network for this server"))),
    resolve: resolveCompany,
    geocoder: () => activeGeocoder(db, deps.geocoder),
    logo: async (key) => {
      if (!key) return false;
      if (logoOf(db, key)) return true;
      return (await new LogoFetcher({ db, ...(deps.outsideFetch ?? deps.resolveFetch ? { fetch: (deps.outsideFetch ?? deps.resolveFetch) as Fetch } : {}), now, ...(deps.lookupGapMs !== undefined ? { gapMs: deps.lookupGapMs } : {}) }).fillOne(key)) === "found";
    },
    now,
    gapMs: deps.lookupGapMs ?? 1500,
  });
  /** The lookup steps of one request at a time: lines pasted together wait their turn on the server too. */
  let lookupTurn: Promise<unknown> = Promise.resolve();
  /** Admin → Companies: the directory table, add by name or link, and the export to the app's own files. */
  const directoryApi = async (req: Request, path: string, q: URLSearchParams): Promise<Response | null> => {
    if (path === "/api/directory" && req.method === "GET") {
      const filter = q.get("filter") ?? "";
      if (!isDirFilter(filter)) return json({ error: "filter is no-address, no-logo or by-hand" }, 400);
      const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 50));
      const offset = Math.max(0, Math.floor(Number(q.get("offset")) || 0));
      return json(directoryPage(db, { q: (q.get("q") ?? "").slice(0, 100), filter, offset, limit }));
    }
    if (path === "/api/directory/lookup" && req.method === "POST") {
      const b = ((await body(req)) ?? {}) as Record<string, unknown>;
      const text = (k: string, max: number): string => (typeof b[k] === "string" ? (b[k] as string).trim().slice(0, max) : "");
      const step = text("step", 12);
      const name = text("name", 80);
      const line = text("line", 300);
      if (step === "site" ? !line : !name) return json({ error: step === "site" ? "a company name or a link is needed" : "a company name is needed" }, 400);
      if (!["site", "system", "offices", "logo"].includes(step)) return json({ error: "step is site, system, offices or logo" }, 400);
      const run = lookupTurn.then(async () => {
        if (step === "site") return lookup.site(line, name);
        if (step === "system") return lookup.system(name, text("link", 300));
        if (step === "offices") return lookup.offices(name);
        return lookup.logo(name);
      });
      lookupTurn = run.catch(() => undefined);
      try {
        return json(await run);
      } catch (e) {
        if (e instanceof Refused) return json({ error: e.message }, e.status);
        return json({ error: e instanceof Error ? e.message : String(e) }, 502);
      }
    }
    if (path === "/api/directory/export" && req.method === "POST") {
      try {
        const out = exportDirectory(db, deps.directoryDir);
        return json({ companies: out.companies, offices: out.offices, written: out.written, removed: out.removed, files: out.files, dir: deps.directoryDir ? "" : "data/companies" });
      } catch (e) {
        return json({ error: `the files could not be written: ${e instanceof Error ? e.message : String(e)}` }, 500);
      }
    }
    return null;
  };
  const dataApi = dataRoutes({ db, now, after: () => (syncHome(db, resolveHome(db)), night.rearm()) });
  const prepApi = prepRoutes({ db, hub, now, prep, debriefs, drafter, stream: (events, onCancel) => eventStream(events, onCancel) });
  const api = async (req: Request, url: URL): Promise<Response> => {
    const path = url.pathname;
    const q = url.searchParams;
    // The Admin part is for an admin only: a member is refused here, before any of its routes.
    if (isAdminPath(path, req.method) && roleOf(db, deps.person) !== "admin") return json({ error: "only an admin can use this", role: "member" satisfies Role }, 403);
    if (path === "/api/people" && req.method === "GET") return json({ people: listPeople(db, deps.person) });
    const who = /^\/api\/people\/(\d{1,9})$/.exec(path);
    if (who && (req.method === "PUT" || req.method === "PATCH")) {
      try {
        const b = (await body(req)) as { role?: unknown } | null;
        setRole(db, Number(who[1]), b?.role);
        return json({ people: listPeople(db, deps.person) });
      } catch (err) {
        if (err instanceof Refused) return json({ error: err.message }, err.status);
        throw err;
      }
    }
    const mine = await applications(req, path);
    if (mine) return mine;
    const own = await profile(req, path, q);
    if (own) return own;
    const scoring = await matches(req, path, q);
    if (scoring) return scoring;
    const prep = await studio(req, path);
    if (prep) return prep;
    const mineData = await dataApi(req, path);
    if (mineData) return mineData;
    const prepared = await prepApi(req, path, q);
    if (prepared) return prepared;
    const tonight = await nights(req, path, q);
    if (tonight) return tonight;
    const sites = await jobSites(req, path);
    if (sites) return sites;
    const placed = await placesApi(req, path, q);
    if (placed) return placed;
    const directory = await directoryApi(req, path, q);
    if (directory) return directory;
    if (path === "/api/employers" && req.method === "GET") return json({ ...employersView(db, now()), status: employers.status() });
    if (path === "/api/employers/background" && req.method === "PUT") {
      const b = (await body(req)) as { paused?: unknown; cap?: unknown } | null;
      if (b === null || typeof b !== "object" || (b.paused === undefined && b.cap === undefined)) return json({ error: "give paused (true or false) or cap (a whole number)" }, 400);
      if (b.paused !== undefined && typeof b.paused !== "boolean") return json({ error: "paused is true or false" }, 400);
      if (b.cap !== undefined && !setEmployersCap(db, b.cap, () => ensurePerson(db))) return json({ error: `the daily cap is a whole number from 0 to ${MAX_EMPLOYERS_CAP}` }, 400);
      if (typeof b.paused === "boolean") employers.setPaused(b.paused);
      return json(employers.status());
    }
    if ((path === "/api/employers/follow" || path === "/api/employers/hide") && req.method === "POST") {
      const b = (await body(req)) as { key?: unknown } | null;
      const key = typeof b?.key === "string" ? b.key : "";
      const c = db.query("SELECT name, feed, slug, state FROM candidates WHERE company_key = ?").get(key) as { name: string; feed: string; slug: string; state: string } | null;
      if (!c) return json({ error: "no such company" }, 404);
      if (path.endsWith("/hide")) return json({ hidden: hideCandidate(db, key, now()) });
      if (!c.feed || !c.slug) return json({ error: "no job board was found for this company" }, 400);
      if (!deps.http) return json({ error: "no network for this server" }, 503);
      const read = followBoard(db, { name: c.name, feed: c.feed as CompanyFeed, slug: c.slug }, { http: deps.http, ...(deps.adapters ? { adapters: deps.adapters } : {}), now });
      void read.done.then(() => pendingReads.delete(read.done));
      pendingReads.add(read.done);
      markFollowed(db, key, { auto: false, now: now() });
      return json({ followed: true, company: { id: read.id, name: read.name } });
    }
    if (path === "/api/companies/resolve" && req.method === "POST") {
      const b = (await req.json().catch(() => null)) as { name?: unknown; link?: unknown } | null;
      let name = typeof b?.name === "string" ? b.name.trim() : "";
      let link = typeof b?.link === "string" ? b.link.trim() : "";
      // One field takes a name or a link: an address in the name field is the link.
      if (!link && asLink(name)) [name, link] = ["", name];
      if (!name && !link) return json({ error: "a company name or a link is needed" }, 400);
      if (name.length > 80 || link.length > 300) return json({ error: "that is too long for a name or a link" }, 400);
      if (!resolveCompany) return json({ error: "no network for this server" }, 503);
      ownerResolving++;
      const got = await resolveCompany({ name, link }).finally(() => ownerResolving--);
      // The words for "in your country" are the home country's name.
      return json("notFound" in got ? got : { ...got, homeCountry: countryName(resolveHome(db).cc) ?? "" });
    }
    if (path === "/api/companies" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { name?: unknown; feed?: unknown; slug?: unknown; boards?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 80) return json({ error: "a company name is needed" }, 400);
      if (!deps.http) return json({ error: "no network for this server" }, 503);
      // From a resolver result: follow that board (or every board of a company that has several: `boards`), and read each now in the background.
      if (typeof body?.feed === "string" || typeof body?.slug === "string" || Array.isArray(body?.boards)) {
        const asked = Array.isArray(body?.boards) ? (body.boards as { feed?: unknown; slug?: unknown }[]).slice(0, MAX_BOARDS) : [{ feed: body?.feed, slug: body?.slug }];
        const list: { feed: CompanyFeed; slug: string }[] = [];
        for (const b of asked) {
          const feed = b?.feed as CompanyFeed;
          const slug = typeof b?.slug === "string" ? b.slug : "";
          if (!(COMPANY_FEEDS as string[]).includes(feed) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(slug)) return json({ error: "that is not a board newMonday reads" }, 400);
          list.push({ feed, slug });
        }
        if (!list.length) return json({ error: "that is not a board newMonday reads" }, 400);
        // Each board is its own row under the company's name, so each is read, counted and unfollowed by itself.
        const followed = list.map((b) => {
          const c = followBoard(db, { name, ...b }, { http: deps.http as Http, ...(deps.adapters ? { adapters: deps.adapters } : {}), now });
          void c.done.then(() => pendingReads.delete(c.done));
          pendingReads.add(c.done);
          return c;
        });
        const c = followed[0] as (typeof followed)[number];
        const many = followed.length > 1;
        return json({
          found: true,
          reading: true,
          company: { id: c.id, name: c.name, feed: c.feed, slug: c.slug },
          ...(many ? { companies: followed.map((f) => ({ id: f.id, name: f.name, feed: f.feed, slug: f.slug })) } : {}),
          note: many ? `Followed ${followed.length} boards. Their jobs are being read now; they show up here in a minute.` : "Followed. Its jobs are being read now; they show up here in a minute.",
        });
      }
      return json(await follow(db, deps.http, name));
    }
    const gone = /^\/api\/companies\/(\d{1,9})$/.exec(path);
    if (gone && req.method === "DELETE") {
      const done = unfollow(db, Number(gone[1]), now());
      // A company the owner stops following is never suggested or followed by newMonday again.
      if (done) noteUnfollowed(db, done, now());
      return done ? json(done) : json({ error: "no such company" }, 404);
    }
    if (path === "/api/postings/area/score" && req.method === "POST") {
      // "Score the best 10 here" (or one posting): the same batch as POST /api/matches/score, with the postings picked from the area.
      const sent = await body(req);
      const b = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>) : {};
      return (await matches(new Request(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }), "/api/matches/score", q)) ?? json({ error: "not found" }, 404);
    }
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
    if (path === "/api/postings/dismissed") return json({ postings: dismissedPostings(db) });
    if (path === "/api/postings/area") {
      try {
        const area = postingsInArea(db, readAreaQuery(q));
        // The cities in a zoomed-in view are cities the owner looked at: the background worker asks about them sooner.
        recordViews(db, area.bounds, area.cities, now());
        return json(area);
      } catch (err) {
        if (err instanceof Refused) return json({ error: err.message }, err.status);
        throw err;
      }
    }
    // The Remote view: the fully remote postings with the facts each states, and the four filters (canHire, together, employee, pay).
    if (path === "/api/remote") {
      try {
        return json(remoteList(db, readRemoteQuery(q), now()));
      } catch (err) {
        if (err instanceof Refused) return json({ error: err.message }, err.status);
        throw err;
      }
    }
    const remoteOne = /^\/api\/remote\/(\d{1,9})$/.exec(path);
    if (remoteOne) {
      const posting = remoteFactsOf(db, Number(remoteOne[1]), now());
      return posting ? json({ posting }) : json({ error: "no such remote posting" }, 404);
    }
    const one = /^\/api\/postings\/(\d{1,9})$/.exec(path);
    if (one) {
      try {
        return json({ posting: postingDetail(db, Number(one[1]), now()) });
      } catch (err) {
        if (err instanceof Refused) return json({ error: err.message }, err.status);
        throw err;
      }
    }
    if (path === "/api/health") return json({ ok: true, researcher: researcherState(db) });
    if (path === "/api/me") {
      const me = db.query("SELECT id, name, home_place AS homePlace, scope FROM people ORDER BY id LIMIT 1").get();
      return json({ me: me ?? null, role: roleOf(db, deps.person) });
    }
    if (path === "/api/stats") return json({ ...stats(db, now()), role: roleOf(db, deps.person) });
    const logo = /^\/api\/logo\/([^/]+)$/.exec(path);
    if (logo) return serveLogo(db, logo[1]!);
    if (path === "/api/map") return json(mapInfo(db, deps.tilesFile));
    if (path === "/api/map/tiles.pmtiles") return serveTiles(req, deps.tilesFile);
    if (path === "/api/sources") return json(sources(db, q.get("scope"), now()));
    if (path.startsWith("/api/sources/")) return sourcesApi(path.slice("/api/sources/".length), q);
    if (path === "/api/companies") return json({ companies: companies(db) });
    if (path === "/api/postings") {
      const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 80));
      return json(postings(db, { q: q.get("q") ?? "", scope: scopeOf(db, q.get("scope")), feed: q.get("feed"), after: q.get("after"), limit }));
    }
    return json({ error: "not found" }, 404);
  };
  const handler = (req: Request): Response | Promise<Response> => {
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
  return Object.assign(handler, { reading: async (): Promise<void> => void (await Promise.all([...pendingReads])), night, hourly, prep, debriefs, drafter, background, employers });
}
