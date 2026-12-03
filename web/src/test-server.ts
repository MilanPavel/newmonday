/* A scripted newmonday server for the page's tests: it answers what Today asks, records every call, and holds the streams a test pushes to. Invented data only. */
import { vi } from "vitest";
import { REMOTE_POSTINGS, remoteAnswer } from "./remote-fixtures.ts";
import type { RemotePosting } from "./remote-api.ts";
import type { Area, AreaPosting, Bounds, BatchView, McpState, MatchDetail, MatchRow, Night, SearchView, Today, TodayMatch } from "./api.ts";

export const STATS = { role: "admin", read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 2, applications: 0, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "europe", home: "Gent, Belgium", nightHour: 5, nextNight: new Date(Date.now() + 3 * 3600_000 + 30_000).toISOString() };
export const ONBOARDED = { onboarded: true, home: { place: "Gent, Belgium", scope: "europe", radiusKm: 30, readable: true }, profile: { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] }, cv: null, wishes: "", night: { budget: 20, hour: 2 } };

export const match = (posting: number, o: Partial<TodayMatch> = {}): TodayMatch => ({ posting, title: `Data Engineer ${posting}`, company: `Acme ${posting}`, place: "Gent", score: 91 - posting, verdict: "strong", state: "new", ...o });

/** The last 02:00 in the reader's time: "last night 02:00" whatever the hour the test runs at. */
const lastTwo = (): string => {
  const d = new Date();
  d.setHours(2, 0, 0, 0);
  if (+d > Date.now()) d.setDate(d.getDate() - 1);
  return d.toISOString();
};

export const night = (o: Partial<Night> = {}): Night => ({
  id: 3,
  trigger: "timer",
  status: "done",
  startedAt: lastTwo(),
  finishedAt: lastTwo(),
  steps: [
    { key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered, 37 postings new" },
    { key: "pick", title: "Pick what to score", status: "done", note: "12 picked of at most 20, 11 with their text" },
    { key: "scout", title: "golem scores and writes the brief", status: "done", note: "12 of 12 scored, brief written" },
  ],
  feeds: 4,
  added: 37,
  picked: 12,
  scored: 12,
  cost: null,
  brief: "The platform one at Acme 1 uses SQL every day. Acme 2 is a lighter fit.",
  headline: "Two roles stand out.",
  top: [1, 2],
  error: null,
  ...o,
});

export const today = (o: Partial<Today> = {}): Today => ({
  confirmed: true,
  budget: 20,
  hour: 2,
  nextAt: "2026-12-02T01:00:00.000Z",
  night: night(),
  brief: { headline: "Two roles stand out.", text: night().brief, at: night().startedAt, night: 3 },
  top: [match(1, { company: "Acme 1" }), match(2, { company: "Acme 2", verdict: "maybe", score: 62 })],
  needs: {
    drafts: [{ id: 5, posting: 7, title: "Platform Engineer", company: "Fjord Labs" }],
    due: [{ id: 9, posting: 8, title: "Data Analyst", company: "Larch", stage: "applied", nextStep: "Ask for news", nextDate: "2020-01-01" }],
  },
  log: [night(), night({ id: 2, trigger: "manual", status: "failed", brief: "", top: [], steps: [{ key: "ingest", title: "Read the feeds", status: "done", note: "4 of 4 feeds answered" }, { key: "pick", title: "Pick what to score", status: "done", note: "3 picked" }, { key: "scout", title: "golem scores and writes the brief", status: "failed", note: "the model did not answer" }], scored: 0, picked: 3, added: 0, startedAt: new Date(Date.now() - 30 * 3600_000).toISOString() })],
  golem: { available: true, reason: null },
  ...o,
});

export const row = (posting: number, o: Partial<MatchRow> = {}): MatchRow => ({
  posting,
  title: `Data Engineer ${posting}`,
  company: `Acme ${posting}`,
  place: "Gent",
  cls: "near",
  url: `https://jobs.example.test/${posting}`,
  postedAt: "2026-11-28",
  ageDays: 3,
  source: "greenhouse",
  sourceName: "Greenhouse",
  alsoOn: [],
  prescore: 88,
  score: 80,
  verdict: "strong",
  stale: false,
  state: "new",
  hadText: true,
  scoredAt: "2026-12-01T09:00:00Z",
  firstSeen: "2026-11-20T10:00:00Z",
  newToday: false,
  seen: true,
  firstReason: `Reason one of ${posting}`,
  lat: null,
  lon: null,
  placeHow: "",
  office: null,
  cityLat: null,
  cityLon: null,
  ...o,
});
export const detail = (r: MatchRow, o: Partial<MatchDetail> = {}): MatchDetail => ({ ...r, reasons: ["Uses SQL and Python every day", "Pipelines are the whole job"], gaps: ["Asks for Kafka, which your profile does not list"], text: "Build the nightly pipeline.\n\n- SQL\n- Python", adClosed: false, ...o });

const POSITRON = { version: 8, glyphs: "https://x/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "rgb(242,243,240)" } }] };

export const GENT = { lat: 51.0543, lng: 3.7174 };

/** A posting of the map area: an address in Gent unless a test says otherwise. */
export const post = (id: number, o: Partial<AreaPosting> = {}): AreaPosting => ({
  id,
  title: `Data Engineer ${id}`,
  company: `Acme ${id}`,
  city: "Gent",
  lat: GENT.lat + id / 1000,
  lng: GENT.lng + id / 1000,
  placeHow: "address",
  hasAddress: true,
  remote: false,
  score: null,
  verdict: null,
  stale: false,
  estimate: 60,
  distanceKm: 2,
  ...o,
});
/** A posting that names only its city. */
export const cityOnly = (id: number, o: Partial<AreaPosting> = {}): AreaPosting => post(id, { lat: GENT.lat, lng: GENT.lng, placeHow: "city", hasAddress: false, ...o });
const scored = (id: number, score: number, o: Partial<AreaPosting> = {}): AreaPosting => post(id, { score, verdict: score >= 70 ? "strong" : score >= 40 ? "maybe" : "skip", estimate: 70, ...o });

const inside = (b: Bounds, p: AreaPosting): boolean => p.lat !== null && p.lng !== null && p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;

/** What the server's area read answers for some postings: the same rules, in a few lines. */
export function areaOf(all: AreaPosting[], remote: AreaPosting[], q: { bounds: Bounds | null; show: string; remote: boolean; limit: number; dots?: boolean }): Area {
  const inArea = q.bounds ? all.filter((p) => inside(q.bounds!, p)) : all;
  const rank = (a: AreaPosting, b: AreaPosting) => (b.score ?? -1) - (a.score ?? -1) || b.estimate - a.estimate || b.id - a.id;
  const shows = (p: AreaPosting) => (q.show === "all" ? true : q.show === "scored" ? p.score !== null : p.verdict === "strong" || p.verdict === "maybe");
  const listed = inArea.filter(shows).sort(rank);
  const cities = new Map<string, Area["cities"][number]>();
  for (const p of inArea) {
    const c = cities.get(p.city) ?? { city: p.city, lat: GENT.lat, lng: GENT.lng, count: 0, scored: 0, good: 0, bestScore: null, bestEstimate: 0 };
    c.count++;
    if (p.score !== null) {
      c.scored++;
      c.bestScore = Math.max(c.bestScore ?? 0, p.score);
    }
    if (p.verdict === "strong" || p.verdict === "maybe") c.good++;
    c.bestEstimate = Math.max(c.bestEstimate, p.estimate);
    cities.set(p.city, c);
  }
  const n = inArea.filter((p) => p.score !== null).length;
  return {
    mode: q.bounds ? "area" : "anywhere",
    bounds: q.bounds,
    show: q.show as Area["show"],
    counts: { total: inArea.length, scored: n, notScored: inArea.length - n, withoutAddress: inArea.filter((p) => !p.hasAddress).length, remote: remote.length, shown: listed.length },
    postings: listed.slice(0, q.limit),
    dots: q.dots && q.bounds ? inArea.filter((p) => p.lat !== null).sort(rank) : [],
    cities: [...cities.values()].sort((a, b) => b.count - a.count),
    remote: q.remote ? remote.filter(shows).sort(rank).slice(0, q.limit) : [],
  };
}

export type Fake = {
  /** The open postings the area read draws from, and the remote ones. */
  postings: AreaPosting[];
  remotePostings: AreaPosting[];
  /** The fully remote postings `GET /api/remote` lists (see remote-fixtures.ts). */
  remote: RemotePosting[];
  /** What `GET /api/map` says. */
  mapInfo: unknown;
  today: Today;
  matches: MatchRow[];
  dismissed: MatchRow[];
  /** The postings sent away while they had no score. */
  dismissedPostings: AreaPosting[];
  details: Record<number, MatchDetail>;
  /** The text the detail of a posting without a score answers with, by id. */
  postingTexts: Record<number, string>;
  batch: BatchView | null;
  scoreStatus: number;
  batchEvents: unknown[];
  mcp: McpState;
  /** What `POST /api/mcp/search` answers, then what its event stream says. */
  searchStart: { status: number; body: unknown };
  searchEvents: SearchView[];
  runStatus: number;
  runError: string;
  /** What `GET /api/run` says: a missed night and a model name, for Today's line. */
  run: { missed: { at: string } | null; model: string | null; /** The stages `GET /api/run` gives (the newest result of each), for Health and the header pill; null: one scoring stage. */ stages?: unknown[] | null };
  calls: string[];
  /** Push a night snapshot to the open night stream; end it. */
  push: (n: Night) => void;
  end: () => void;
  body: (call: string) => unknown;
};

const sse = (outs: unknown[]) => new Response(new ReadableStream({ start: (c) => (outs.forEach((o) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`))), c.close()) }), { headers: { "content-type": "text/event-stream" } });

export const mcpState = (o: Partial<McpState["mcp"]> = {}): McpState["mcp"] => ({
  cap: 6,
  sites: [
    { id: "startupjobs", name: "StartupJobs.cz", enabled: true, remainingToday: 6, searchedToday: 0 },
    { id: "hitprace", name: "Hitprace.cz", enabled: true, remainingToday: 6, searchedToday: 0 },
  ],
  ...o,
});

export const site = (id: "startupjobs" | "hitprace", o: Partial<SearchView["sites"][number]> = {}): SearchView["sites"][number] => ({
  site: id,
  name: id === "startupjobs" ? "StartupJobs.cz" : "Hitprace.cz",
  status: "done",
  searches: 2,
  found: 5,
  read: 4,
  added: 3,
  duplicates: 1,
  dropped: 0,
  reason: "",
  capped: false,
  ...o,
});

/** Stub `fetch` with a scripted server. Call `vi.unstubAllGlobals()` after (the tests do, in afterEach). */
export function serve(): Fake {
  const a = row(1, { score: 91, title: "Senior Data Engineer", company: "Acme", ageDays: 3, verdict: "strong", seen: false, newToday: true, firstReason: "Uses the whole stack you list", alsoOn: [{ feed: "lever", name: "Lever" }] });
  const b = row(2, { score: 55, verdict: "maybe", title: "Analytics Engineer", company: "Fjord Labs", cls: "rok", place: "Remote, Europe", ageDays: 21, source: "mcp:startupjobs", sourceName: "StartupJobs.cz", firstReason: "dbt and Looker, the core of your last role" });
  const c = row(3, { score: 20, verdict: "skip", title: "Software Engineer", company: "Larch & Co", stale: true, hadText: false, ageDays: 0, url: null, firstReason: "" });
  const dismissed = row(4, { state: "dismissed", title: "Dismissed Engineer", score: 61, verdict: "maybe" });
  const fake: Fake = {
    today: today(),
    postings: [scored(1, 91, { title: "Senior Data Engineer", company: "Acme" }), scored(2, 55, { title: "Analytics Engineer", company: "Fjord Labs" }), scored(3, 20, { title: "Software Engineer", company: "Larch & Co", stale: true, city: "Antwerp", lat: 51.22, lng: 4.4, placeHow: "city", hasAddress: false }), post(20, { title: "Platform Engineer", company: "Birch", estimate: 82 }), cityOnly(21, { title: "Data Analyst", company: "Elm", estimate: 50 }), cityOnly(22, { title: "Junior Developer", company: "Oak", estimate: 20 })],
    remotePostings: [post(30, { title: "Remote Engineer", company: "Pine", city: "Remote, Europe", remote: true, lat: null, lng: null, placeHow: "none", hasAddress: false, estimate: 60, distanceKm: null })],
    remote: REMOTE_POSTINGS(),
    mapInfo: { tiles: "online", file: null, bytes: null, home: { lat: GENT.lat, lon: GENT.lng, radiusKm: 30, countryBounds: [2.5, 49.5, 6.4, 51.5] } },
    matches: [a, b, c],
    dismissed: [dismissed],
    dismissedPostings: [],
    postingTexts: {},
    details: { 1: detail(a), 2: detail(b), 3: detail(c, { text: "", reasons: [], gaps: [] }), 4: detail(dismissed) },
    batch: null,
    scoreStatus: 202,
    batchEvents: [],
    mcp: { mcp: mcpState(), search: null },
    searchStart: { status: 202, body: null },
    searchEvents: [],
    runStatus: 202,
    runError: "a night is already running",
    run: { missed: null, model: null },
    calls: [],
    push: () => undefined,
    end: () => undefined,
    body: () => undefined,
  };
  const bodies = new Map<string, unknown>();
  fake.body = (call) => bodies.get(call);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (String(input).startsWith("https://tiles.openfreemap.org/styles/")) return Response.json(POSITRON);
      const url = new URL(input, "http://x");
      const call = `${method} ${url.pathname}${url.search}`;
      fake.calls.push(call);
      if (init?.body) bodies.set(`${method} ${url.pathname}`, JSON.parse(String(init.body)));
      const p = url.pathname;
      if (p === "/api/profile") return Response.json(ONBOARDED);
      if (p === "/api/run") return Response.json({ running: false, run: null, stages: fake.run.stages ?? [{ key: "score", model: fake.run.model, problems: [], counts: {}, detail: {} }], history: [], next: { at: "2026-12-02T01:00:00.000Z", hour: 2 }, missed: fake.run.missed, settings: { hour: 2, budget: 20, searches: 6, offices: 5 } });
      if (p === "/api/run/settings") return Response.json({ settings: { hour: 2, budget: 20, searches: 6, offices: 5 } });
      if (p === "/api/today") return Response.json(fake.today);
      if (p === "/api/night/run") {
        if (fake.runStatus !== 202) return Response.json({ error: fake.runError }, { status: fake.runStatus });
        return Response.json({ night: night({ id: 4, trigger: "manual", status: "running", brief: "", top: [], steps: night().steps.map((s) => ({ ...s, status: "waiting" as const, note: "" })) }) }, { status: 202 });
      }
      if (p === "/api/night/events") {
        const enc = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(ctl) {
              fake.push = (n) => ctl.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "night", night: n })}\n\n`));
              fake.end = () => ctl.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (p === "/api/remote") return Response.json(remoteAnswer(fake.remote, url.searchParams));
      const remoteOne = /^\/api\/remote\/(\d+)$/.exec(p);
      if (remoteOne) {
        const found = fake.remote.find((x) => x.id === Number(remoteOne[1]));
        return found ? Response.json({ posting: found }) : Response.json({ error: "no such remote posting" }, { status: 404 });
      }
      if (p === "/api/map") return Response.json(fake.mapInfo);
      if (p === "/api/postings/area" && method === "GET") {
        const g = url.searchParams;
        const bounds = g.get("west") === null ? null : { west: Number(g.get("west")), south: Number(g.get("south")), east: Number(g.get("east")), north: Number(g.get("north")) };
        return Response.json(areaOf(fake.postings, fake.remotePostings, { bounds, show: g.get("show") ?? "all", remote: g.get("remote") === "1", limit: Number(g.get("limit") ?? 100), dots: g.get("dots") === "1" }));
      }
      if (p === "/api/postings/dismissed" && method === "GET") return Response.json({ postings: fake.dismissedPostings });
      if (p === "/api/matches" && method === "GET") return Response.json({ matches: url.searchParams.get("show") === "dismissed" ? fake.dismissed : fake.matches });
      if (p === "/api/postings/area/score" && method === "POST") {
        if (fake.scoreStatus === 503) return Response.json({ error: "golem did not answer (start, 8 s)", golem: false }, { status: 503 });
        const sent = JSON.parse(String(init?.body)) as { limit?: number; posting?: number };
        const ids = sent.posting !== undefined ? [sent.posting] : fake.postings.filter((x) => x.score === null).map((x) => x.id).slice(0, sent.limit ?? 1);
        const items = ids.map((id) => ({ posting: id, title: fake.postings.find((x) => x.id === id)?.title ?? "", company: "Acme", status: "queued" as const }));
        const batch: BatchView = { id: "b1", state: "running", startedAt: "x", total: items.length, done: 0, failed: 0, canceled: 0, error: null, items };
        return Response.json({ batch }, { status: 202 });
      }
      if (p === "/api/matches/score/events") return sse(fake.batchEvents);
      if (p === "/api/matches/score/stop") return Response.json({ batch: null });
      const plain = /^\/api\/postings\/(\d+)$/.exec(p);
      if (plain && method === "GET") {
        const id = Number(plain[1]);
        const x = fake.postings.find((q) => q.id === id) ?? fake.dismissedPostings.find((q) => q.id === id) ?? fake.remotePostings.find((q) => q.id === id);
        if (!x) return Response.json({ error: "no such posting" }, { status: 404 });
        return Response.json({ posting: { id, title: x.title, company: x.company, place: x.city, url: `https://jobs.example.test/p/${id}`, postedAt: null, ageDays: 4, sourceName: "Lever", text: fake.postingTexts[id] ?? `The made-up text of posting ${id}.`, remote: x.remote, scored: x.score !== null, dismissed: fake.dismissedPostings.some((q) => q.id === id) } });
      }
      const one = /^\/api\/matches\/(\d+)(?:\/(pipeline|dismiss|restore|seen))?$/.exec(p);
      if (one) {
        const id = Number(one[1]);
        if (!one[2]) return Response.json({ match: fake.details[id] });
        const bare = fake.postings.find((x) => x.id === id && x.score === null);
        if (bare && one[2] === "dismiss") fake.dismissedPostings.push(bare);
        if (one[2] === "restore") {
          const back = fake.dismissedPostings.find((x) => x.id === id);
          fake.dismissedPostings = fake.dismissedPostings.filter((x) => x.id !== id);
          if (back) fake.postings.push(back);
        }
        if (one[2] === "pipeline" || one[2] === "dismiss") fake.postings = fake.postings.filter((x) => x.id !== id);
        if (one[2] === "seen") {
          for (const m of fake.matches) if (m.posting === id) m.seen = true;
          if (fake.details[id]) fake.details[id]!.seen = true;
        } else if (one[2] === "restore") {
          const back = fake.dismissed.find((m) => m.posting === id);
          fake.dismissed = fake.dismissed.filter((m) => m.posting !== id);
          if (back) fake.matches.push({ ...back, state: "new" });
        } else {
          const gone = fake.matches.find((m) => m.posting === id);
          fake.matches = fake.matches.filter((m) => m.posting !== id);
          if (one[2] === "dismiss" && gone) fake.dismissed.push({ ...gone, state: "dismissed" });
        }
        return Response.json({ ok: true });
      }
      if (p === "/api/mcp" && method === "GET") return Response.json(fake.mcp);
      if (p === "/api/mcp/search" && method === "POST") {
        if (fake.searchStart.status !== 202) return Response.json({ error: String(fake.searchStart.body) }, { status: fake.searchStart.status });
        return Response.json({ search: fake.searchEvents[0] }, { status: 202 });
      }
      if (p === "/api/mcp/events") return sse(fake.searchEvents.map((search) => ({ kind: "search", search })));
      return Response.json(STATS);
    }),
  );
  return fake;
}

export const search = (state: SearchView["state"], sites: SearchView["sites"]): SearchView => ({ state, trigger: "manual", startedAt: "2026-11-30T09:00:00Z", finishedAt: state === "done" ? "2026-11-30T09:01:00Z" : null, sites });
