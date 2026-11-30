/* A scripted newmonday server for the page's tests: it answers what Today asks, records every call, and holds the streams a test pushes to. Invented data only. */
import { vi } from "vitest";
import type { BatchView, McpState, MatchDetail, MatchList, MatchRow, Night, SearchView, Today, TodayMatch } from "./api.ts";

export const STATS = { read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 2, applications: 0, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "europe", home: "Gent, Belgium", nightHour: 5, nextNight: new Date(Date.now() + 3 * 3600_000 + 30_000).toISOString() };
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

export type Fake = {
  today: Today;
  matches: MatchRow[];
  dismissed: MatchRow[];
  waiting: number;
  golem: { available: boolean; reason: string | null };
  confirmed: boolean;
  details: Record<number, MatchDetail>;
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
  run: { missed: { at: string } | null; model: string | null };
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
    matches: [a, b, c],
    dismissed: [dismissed],
    waiting: 5,
    golem: { available: true, reason: null },
    confirmed: true,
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
      const url = new URL(input, "http://x");
      const call = `${method} ${url.pathname}${url.search}`;
      fake.calls.push(call);
      if (init?.body) bodies.set(`${method} ${url.pathname}`, JSON.parse(String(init.body)));
      const p = url.pathname;
      if (p === "/api/profile") return Response.json(ONBOARDED);
      if (p === "/api/run") return Response.json({ running: false, run: null, stages: [{ key: "score", model: fake.run.model }], next: { at: "2026-12-02T01:00:00.000Z", hour: 2 }, missed: fake.run.missed, settings: { hour: 2, budget: 20, searches: 6, offices: 5 } });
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
      if (p === "/api/matches" && method === "GET") {
        const dismissedView = url.searchParams.get("show") === "dismissed";
        const sorted = url.searchParams.get("sort") === "new" ? [...fake.matches].reverse() : fake.matches;
        const list: MatchList = {
          scope: (url.searchParams.get("scope") as MatchList["scope"] | null) ?? "europe",
          matches: dismissedView ? fake.dismissed : sorted,
          counts: { all: fake.matches.length, strong: fake.matches.filter((m) => m.verdict === "strong").length, maybe: fake.matches.filter((m) => m.verdict === "maybe").length, skip: fake.matches.filter((m) => m.verdict === "skip").length, dismissed: fake.dismissed.length, stale: 0, waiting: fake.waiting },
          candidates: [],
          confirmed: fake.confirmed,
          golem: fake.golem,
          batch: fake.batch,
        };
        return Response.json(list);
      }
      if (p === "/api/matches/score" && method === "POST") {
        if (fake.scoreStatus === 503) return Response.json({ error: "golem did not answer (start, 8 s)", golem: false }, { status: 503 });
        const limit = (JSON.parse(String(init?.body)) as { limit?: number }).limit ?? 1;
        const items = [{ posting: 10, title: "Platform Engineer 10", company: "Fjord Labs", status: "queued" as const }, { posting: 11, title: "Platform Engineer 11", company: "Fjord Labs", status: "queued" as const }].slice(0, limit);
        const batch: BatchView = { id: "b1", state: "running", startedAt: "x", total: items.length, done: 0, failed: 0, canceled: 0, error: null, items };
        return Response.json({ batch }, { status: 202 });
      }
      if (p === "/api/matches/score/events") return sse(fake.batchEvents);
      if (p === "/api/matches/score/stop") return Response.json({ batch: null });
      const one = /^\/api\/matches\/(\d+)(?:\/(pipeline|dismiss|restore|seen))?$/.exec(p);
      if (one) {
        const id = Number(one[1]);
        if (!one[2]) return Response.json({ match: fake.details[id] });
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
