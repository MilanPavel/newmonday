export type Stats = {
  read: number;
  inArea: number;
  matches: number;
  needsYou: number;
  yourKind: number;
  applications: number;
  feeds: number;
  snapshot: string | null;
  scope: string;
  home: string;
  /** The hour (local time) the night shift starts, and the next time it will, as an ISO time. */
  nightHour: number;
  nextNight: string | null;
};

export const NO_STATS: Stats = { read: 0, inArea: 0, matches: 0, needsYou: 0, yourKind: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", home: "", nightHour: 2, nextNight: null };

export async function fetchStats(): Promise<Stats> {
  const res = await fetch("/api/stats");
  if (!res.ok) throw new Error(`stats: ${res.status}`);
  return (await res.json()) as Stats;
}

export type Scope = "near" | "country" | "europe" | "anywhere";
export const SCOPES: { key: Scope; label: string }[] = [
  { key: "near", label: "near me" },
  { key: "country", label: "my country" },
  { key: "europe", label: "Europe" },
  { key: "anywhere", label: "anywhere" },
];

export type FeedRow = {
  feed: string;
  name: string;
  group: "boards" | "remote";
  companies: number;
  followed: number;
  read: number;
  near: number;
  rok: number;
  cz: number;
  run: number;
  lastRun: { asked: number; answered: number; postings: number; error: string | null } | null;
  /** The end of the last read that was answered, and its age in whole hours. */
  lastGoodAt: string | null;
  ageHours: number | null;
  /** Ads first seen and ads closed since the last night read began. */
  added: number;
  closed: number;
  /** One line when the source failed three nights in a row or came back empty; else null. */
  warning: string | null;
};

export type Counted = { text: string; n: number };

export type Sources = {
  home: { place: string; cc: string; scope: Scope; radiusKm: number; isDefault: boolean };
  scope: Scope;
  funnel: { read: number; inScope: number; yourKind: number; strong: number };
  feeds: FeedRow[];
  unread: { distinct: number; postings: number; examples: Counted[] };
  unclear: { postings: number; examples: Counted[] };
  lastRun: { id: number; startedAt: string; finishedAt: string | null } | null;
  /** One line on how old the data is. */
  fresh: string;
  companies: number;
};

export type PostingRow = { id: number; title: string; company: string; feed: string; url: string; postedAt: string | null; place: string; cls: string; prescore: number };
export type PostingsPage = { total: number; postings: PostingRow[]; next: string | null };
export type FollowResult = { found: boolean; steps: { ok: boolean; text: string }[]; open: number; near: number; rok: number };

async function getJson<T>(url: string, ok: (v: unknown) => boolean): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const body: unknown = await res.json();
  if (!ok(body)) throw new Error(`${url}: not the answer expected`);
  return body as T;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export const fetchSources = (scope: Scope | null) => getJson<Sources>(scope ? `/api/sources?scope=${scope}` : "/api/sources", (v) => isObj(v) && Array.isArray(v["feeds"]) && isObj(v["funnel"]));

export const fetchPostings = (p: { q: string; scope: Scope; after?: string | null }) =>
  getJson<PostingsPage>(`/api/postings?scope=${p.scope}&q=${encodeURIComponent(p.q)}${p.after ? `&after=${encodeURIComponent(p.after)}` : ""}`, (v) => isObj(v) && Array.isArray(v["postings"]));

export async function followCompany(name: string): Promise<FollowResult> {
  const res = await fetch("/api/companies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
  if (!res.ok) throw new Error(`follow: ${res.status}`);
  return (await res.json()) as FollowResult;
}

export type Stage = "saved" | "drafting" | "applied" | "interview" | "offer" | "closed";
export const STAGES: readonly Stage[] = ["saved", "drafting", "applied", "interview", "offer", "closed"];

export type Application = {
  id: number;
  posting: number;
  title: string;
  company: string;
  place: string;
  url: string | null;
  stage: Stage;
  position: number;
  note: string;
  nextStep: string;
  nextDate: string | null;
  stageSince: string;
  days: number;
  history: { from: Stage | null; to: Stage; at: string }[];
  /** The latest application draft golem prepared for the posting. */
  studio?: { id: number; status: PrepStatus } | null;
  /** The feed no longer lists the ad. The card stays. */
  adClosed?: boolean;
  /** Null when no interview field is set. */
  interview?: Interview | null;
  /** The prep pack of the card's current round, if one was made. */
  pack?: { id: number; status: string } | null;
};
/** The interview of a card: all null or empty until the person sets one. `place` never goes to golem. */
export type Interview = { date: string | null; time: string | null; minutes: number | null; round: number | null; rounds: number | null; kind: string; place: string };
export type InterviewEdit = { interviewDate?: string | null; interviewTime?: string | null; interviewMinutes?: number | null; interviewRound?: number | null; interviewRounds?: number | null; interviewKind?: string; interviewPlace?: string };
export type Board = { today: string; applications: Application[] };

const isBoard = (v: unknown): boolean => isObj(v) && typeof v["today"] === "string" && Array.isArray(v["applications"]);

async function send(method: string, url: string, body?: unknown): Promise<Board> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(isObj(answer) && typeof answer["error"] === "string" ? answer["error"] : `${url}: ${res.status}`);
  if (!isBoard(answer)) throw new Error(`${url}: not the answer expected`);
  return answer as Board;
}

export const fetchBoard = () => getJson<Board>("/api/applications", isBoard);
export const addApplication = (card: { title: string; company: string; url?: string }) => send("POST", "/api/applications", card);
export const moveApplication = (id: number, stage: Stage, index: number) => send("POST", `/api/applications/${id}/move`, { stage, index });
export const editApplication = (id: number, edit: { note?: string; nextStep?: string; nextDate?: string | null } & InterviewEdit) => send("PATCH", `/api/applications/${id}`, edit);
export const deleteApplication = (id: number) => send("DELETE", `/api/applications/${id}`);

// ---- the profile and the first run ----------------------------------------------------------------------------------

export type Profile = { roles: string[]; skills: string[]; years: number; languages: string[]; wishes: string[]; avoid: string[] };
export const EMPTY_PROFILE: Profile = { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] };

export type ProfileView = {
  onboarded: boolean;
  home: { place: string; scope: Scope; radiusKm: number; readable: boolean };
  profile: Profile;
  cv: { name: string; chars: number } | null;
  wishes: string;
  night: { budget: number; hour: number };
};
export type PlaceHit = { city: string; cc: string; country: string | null; place: string };

/** What an API call said when it failed. `golem` is false when the app could not use golem. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly golem: boolean | null = null,
  ) {
    super(message);
  }
}

export async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new ApiError("the newmonday server did not answer");
  }
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(isObj(answer) && typeof answer["error"] === "string" ? answer["error"] : `${url}: ${res.status}`, isObj(answer) && answer["golem"] === false ? false : null);
  return answer as T;
}

const isProfileView = (v: unknown): v is ProfileView => isObj(v) && typeof v["onboarded"] === "boolean" && isObj(v["home"]) && isObj(v["profile"]);

export async function fetchProfile(): Promise<ProfileView> {
  const v = await call<unknown>("GET", "/api/profile");
  if (!isProfileView(v)) throw new ApiError("/api/profile: not the answer expected");
  return v;
}
export type ProfileSave = { home?: string; scope?: Scope; radiusKm?: number; nightBudget?: number; nightHour?: number; profile?: Profile };
export const saveProfile = (save: ProfileSave) => call<ProfileView & { reclassified: boolean }>("PUT", "/api/profile", save);
export const searchPlaces = async (q: string) => (await call<{ places: PlaceHit[] }>("GET", `/api/places?q=${encodeURIComponent(q)}`)).places;
export const startIntake = async (body: { cv?: string; cvName?: string; wishes?: string }) => (await call<{ run: string }>("POST", "/api/intake", body)).run;
export const cancelRun = (id: string) => call<{ canceled: boolean }>("POST", `/api/runs/${id}/cancel`);

/** What the server relays of a run. */
export type RunOut =
  | { kind: "step"; key: string; title: string; status: string }
  | { kind: "state"; state: string; error: string | null }
  | { kind: "result"; profile: Profile; homePlace: string }
  | { kind: "error"; message: string };

/** Follow a run's server-sent events until the run ends or `signal` aborts. */
export async function followRun(id: string, on: (out: RunOut) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/runs/${id}/events`, { signal });
  if (!res.ok || !res.body) throw new ApiError(`the run's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  let ended = false;
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as RunOut;
    if (out.kind === "result" || out.kind === "error") ended = true;
    on(out);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newmonday ended before the run did" });
}

// ---- matches ---------------------------------------------------------------------------------------------------------

export type Verdict = "strong" | "maybe" | "skip";

export type MatchRow = {
  posting: number;
  title: string;
  company: string;
  place: string;
  cls: string;
  url: string | null;
  postedAt: string | null;
  ageDays: number | null;
  prescore: number;
  score: number;
  verdict: Verdict;
  stale: boolean;
  state: "new" | "moved" | "dismissed";
  hadText: boolean;
  scoredAt: string;
  /** When newmonday first saw the ad, and whether that was today. */
  firstSeen: string;
  newToday: boolean;
  /** Where the ad came from: a feed's id or a job site's ("mcp:startupjobs"), its name, and the other sources that held the same ad. */
  source: string;
  sourceName: string;
  alsoOn: { feed: string; name: string }[];
  /** The person has opened the match; a strong match that is not seen has a blue dot. */
  seen: boolean;
  /** golem's first reason, shown on a row in list mode. */
  firstReason: string;
  /** Where the posting is. lat and lon are its own point (an address, or its company's office), null for "city" and for no place; cityLat and cityLon are its city's point, drawn only as "no address". */
  lat: number | null;
  lon: number | null;
  placeHow: "address" | "office" | "city" | "";
  office: string | null;
  cityLat: number | null;
  cityLon: number | null;
};
export type MatchDetail = MatchRow & { reasons: string[]; gaps: string[]; text: string; adClosed: boolean };
export type Candidate = { posting: number; title: string; company: string; place: string; cls: string; url: string | null; postedAt: string | null; ageDays: number | null; prescore: number; stale: boolean };

export type BatchItem = { posting: number; title: string; company: string; status: "queued" | "text" | "scoring" | "done" | "failed" | "canceled"; score?: number; verdict?: Verdict; error?: string; hadText?: boolean };
export type BatchView = { id: string; state: "running" | "done" | "stopped" | "aborted"; startedAt: string; total: number; done: number; failed: number; canceled: number; items: BatchItem[]; error: string | null };

export type MatchList = {
  scope: Scope;
  matches: MatchRow[];
  counts: { all: number; strong: number; maybe: number; skip: number; dismissed: number; stale: number; waiting: number };
  candidates: Candidate[];
  confirmed: boolean;
  golem: { available: boolean; reason: string | null };
  batch: BatchView | null;
};

const isMatchList = (v: unknown): v is MatchList => isObj(v) && Array.isArray(v["matches"]) && Array.isArray(v["candidates"]) && isObj(v["counts"]) && isObj(v["golem"]);

export type MatchSort = "score" | "new";

export async function fetchMatches(q: { scope: Scope | null; verdict: Verdict | null; dismissed: boolean; sort?: MatchSort }): Promise<MatchList> {
  const params = new URLSearchParams();
  if (q.scope) params.set("scope", q.scope);
  if (q.verdict) params.set("verdict", q.verdict);
  if (q.dismissed) params.set("show", "dismissed");
  if (q.sort && q.sort !== "score") params.set("sort", q.sort);
  const v = await call<unknown>("GET", `/api/matches?${params}`);
  if (!isMatchList(v)) throw new ApiError("/api/matches: not the answer expected");
  return v;
}

export async function fetchMatch(id: number): Promise<MatchDetail> {
  const v = await call<{ match?: MatchDetail }>("GET", `/api/matches/${id}`);
  if (!v.match) throw new ApiError(`/api/matches/${id}: not the answer expected`);
  return v.match;
}

/** Start a batch: the best `limit` candidates, or one posting. Fails with `golem === false` when golem is not there. */
export const scoreMatches = async (body: { limit?: number; posting?: number }) => (await call<{ batch: BatchView }>("POST", "/api/matches/score", body)).batch;
export const stopScoring = () => call<{ batch: BatchView | null }>("POST", "/api/matches/score/stop");
export const moveToPipeline = (id: number) => call<{ ok: boolean }>("POST", `/api/matches/${id}/pipeline`);
export const dismissMatch = (id: number) => call<{ ok: boolean }>("POST", `/api/matches/${id}/dismiss`);
export const restoreMatch = (id: number) => call<{ ok: boolean }>("POST", `/api/matches/${id}/restore`);
/** The match was opened: its blue dot goes. */
export const markSeen = (id: number) => call<{ ok: boolean }>("POST", `/api/matches/${id}/seen`);

/** Follow the batch's server-sent events: a snapshot per change, until the batch ends or `signal` aborts. */
export async function followBatch(on: (batch: BatchView) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/matches/score/events", { signal });
  if (!res.ok || !res.body) throw new ApiError(`the batch's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as { kind: string; batch?: BatchView; message?: string };
    if (out.kind === "batch" && out.batch) on(out.batch);
    else if (out.kind === "error") throw new ApiError(out.message ?? "the batch's events failed");
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
}

// ---- the application studio ------------------------------------------------------------------------------------------

export type PrepStatus = "running" | "waiting" | "kept" | "revised" | "dropped" | "failed" | "canceled";
export const isOpen = (s: PrepStatus): boolean => s === "running" || s === "waiting";

export type CvChange = { section: string; before: string; after: string; reason: string };
export type Draft = { cvChanges: CvChange[]; letter: string; answers: { question: string; answer: string }[] };

export type PrepView = {
  id: number;
  posting: number;
  title: string;
  company: string;
  status: PrepStatus;
  error: string | null;
  questions: string[];
  steps: { key: string; title: string; status: string }[];
  research: string;
  links: string[];
  draft: Draft | null;
  changedCv: { text: string; unplaced: number[] } | null;
  startedAt: string;
  finishedAt: string | null;
  /** Only in the answer that starts a preparation: what one look at the ad's link found. */
  adCheck?: { state: "open" | "closed" | "unknown"; notice: string | null };
};

export type StudioInfo = {
  posting: { id: number; title: string; company: string; place: string; url: string | null; hasText: boolean; closed?: boolean };
  hasCv: boolean;
  confirmed: boolean;
  preparation: PrepView | null;
  golem: { available: boolean; reason: string | null };
};

const isStudio = (v: unknown): v is StudioInfo => isObj(v) && isObj(v["posting"]) && typeof v["hasCv"] === "boolean" && isObj(v["golem"]);
const isPrep = (v: unknown): v is PrepView => isObj(v) && typeof v["id"] === "number" && typeof v["status"] === "string" && Array.isArray(v["steps"]);

export async function fetchStudio(posting: number): Promise<StudioInfo> {
  const v = await call<unknown>("GET", `/api/studio/${posting}`);
  if (!isStudio(v)) throw new ApiError(`/api/studio/${posting}: not the answer expected`);
  return v;
}

async function prep(method: string, url: string, body?: unknown): Promise<PrepView> {
  const v = await call<{ preparation?: unknown }>(method, url, body);
  if (!isPrep(v.preparation)) throw new ApiError(`${url}: not the answer expected`);
  return v.preparation;
}

/** Start the preparation of a posting. `questions` are the form's questions, one per line. */
export const startPreparation = (posting: number, questions: string) => prep("POST", `/api/studio/${posting}/prepare`, { questions });
export const answerPreparation = (id: number, verdict: "approve" | "edit" | "reject", text?: string) => prep("POST", `/api/preparations/${id}/answer`, { verdict, ...(text === undefined ? {} : { text }) });
export const cancelPreparation = (id: number) => call<{ canceled: boolean }>("POST", `/api/preparations/${id}/cancel`);

export type PrepOut = { kind: "view"; view: PrepView } | { kind: "error"; message: string };

/** Follow a preparation's server-sent events until its run ends or `signal` aborts. */
export async function followPreparation(id: number, on: (out: PrepOut) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/preparations/${id}/events`, { signal });
  if (!res.ok || !res.body) throw new ApiError(`the preparation's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  let ended = false;
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as PrepOut;
    if (out.kind === "error" || (out.kind === "view" && !isOpen(out.view.status))) ended = true;
    on(out);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newmonday ended before the run did" });
}

// ---- today and the night shift -----------------------------------------------------------------------------------------

export type NightStep = { key: "ingest" | "mcp" | "pick" | "scout" | "places"; title: string; status: "waiting" | "running" | "done" | "failed" | "skipped"; note: string; /** The first sentence of `note`, at most 160 characters; the job-site step says a few words per site. The server makes it. */ short?: string };
export type Night = {
  id: number;
  trigger: "timer" | "manual" | "catch-up";
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt: string | null;
  steps: NightStep[];
  feeds: number;
  added: number;
  picked: number;
  scored: number;
  /** Null when golem does not say what the run cost. */
  cost: number | null;
  /** golem's headline for the brief, "" when it gave none. */
  headline?: string;
  brief: string;
  top: number[];
  error: string | null;
};
export type TodayMatch = { posting: number; title: string; company: string; place: string; score: number; verdict: Verdict; state: string };
export type Today = {
  confirmed: boolean;
  budget: number;
  hour: number;
  nextAt: string;
  night: Night | null;
  /** One line on how old the feed data is. */
  fresh?: string;
  brief: { headline: string; text: string; at: string; night: number } | null;
  top: TodayMatch[];
  needs: {
    drafts: { id: number; posting: number; title: string; company: string }[];
    due: { id: number; posting: number; title: string; company: string; stage: string; nextStep: string; nextDate: string }[];
  };
  log: Night[];
  golem: { available: boolean; reason: string | null };
};

const isToday = (v: unknown): v is Today => isObj(v) && typeof v["confirmed"] === "boolean" && isObj(v["needs"]) && Array.isArray(v["log"]) && isObj(v["golem"]);

export async function fetchToday(): Promise<Today> {
  const v = await call<unknown>("GET", "/api/today");
  if (!isToday(v)) throw new ApiError("/api/today: not the answer expected");
  return v;
}

/** Start a night now. Fails with the server's reason when one runs already or a batch does. */
export const runNight = async () => (await call<{ night: Night }>("POST", "/api/night/run")).night;

/** Follow the night's server-sent events: a snapshot per change, until the night ends or `signal` aborts. */
export async function followNight(on: (night: Night) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/night/events", { signal });
  if (!res.ok || !res.body) throw new ApiError(`the night's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as { kind: string; night?: Night; message?: string };
    if (out.kind === "night" && out.night) on(out.night);
    else if (out.kind === "error") throw new ApiError(out.message ?? "the night's events failed");
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
}

// ---- interview rehearsal ------------------------------------------------------------------------------------------------

export type RehearsalCard = { application: number; posting: number; title: string; company: string; stage: Stage; rehearsals: number; last: string | null; open: number | null };
export type RehearsalHome = {
  cards: RehearsalCard[];
  golem: { available: boolean; reason: string | null };
};
export type RehearsalMsg = { id: number; role: "assistant" | "user"; content: string; stopped: boolean; at: string };
export type Rehearsal = {
  id: number;
  posting: number;
  title: string;
  company: string;
  status: "open" | "done";
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  messages: RehearsalMsg[];
  answers: number;
  running: boolean;
};
export type RehearsalRow = { id: number; status: "open" | "done"; startedAt: string; endedAt: string | null; answers: number; hasSummary: boolean };
/** What the server says while a turn runs: pieces of the answer, then how the turn ended. */
export type TurnOut =
  | { kind: "delta"; text: string }
  | { kind: "done"; message: RehearsalMsg }
  | { kind: "summary"; view: Rehearsal }
  | { kind: "stopped"; message: RehearsalMsg | null; restore: string | null }
  | { kind: "error"; message: string; kept: RehearsalMsg | null; restore: string | null };

export async function fetchRehearsalHome(all: boolean): Promise<RehearsalHome> {
  const v = await call<unknown>("GET", `/api/rehearsals${all ? "?all=1" : ""}`);
  if (!isObj(v) || !Array.isArray(v["cards"]) || !isObj(v["golem"])) throw new ApiError("/api/rehearsals: not the answer expected");
  return v as RehearsalHome;
}
export async function fetchRehearsalCard(posting: number): Promise<{ card: RehearsalCard; rehearsals: RehearsalRow[] }> {
  const v = await call<unknown>("GET", `/api/rehearsals/card/${posting}`);
  if (!isObj(v) || !isObj(v["card"]) || !Array.isArray(v["rehearsals"])) throw new ApiError("a rehearsal card: not the answer expected");
  return v as { card: RehearsalCard; rehearsals: RehearsalRow[] };
}
const rehearsalOf = (v: unknown): Rehearsal => {
  if (!isObj(v) || !isObj(v["rehearsal"]) || !Array.isArray(v["rehearsal"]["messages"])) throw new ApiError("a rehearsal: not the answer expected");
  return v["rehearsal"] as Rehearsal;
};
export const startRehearsal = async (posting: number) => rehearsalOf(await call<unknown>("POST", "/api/rehearsals", { posting }));
export const fetchRehearsal = async (id: number) => rehearsalOf(await call<unknown>("GET", `/api/rehearsals/${id}`));
export const stopRehearsalTurn = (id: number) => call<{ stopped: boolean }>("POST", `/api/rehearsals/${id}/stop`);

/**
 * Run one turn (`text` is the answer, or nothing for the opening question) or, with `end`, the summary,
 * and hand each server-sent event to `on`. Resolves when the stream ends; rejects with the server's reason
 * when the turn is refused before it starts. Aborting `signal` closes the stream, which stops the turn.
 */
export async function runRehearsalTurn(id: number, what: { text?: string; end?: boolean }, on: (out: TurnOut) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/rehearsals/${id}/${what.end ? "end" : "turn"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(what.end ? {} : what.text === undefined ? {} : { text: what.text }), signal });
  } catch (e) {
    if (signal.aborted) return;
    throw new ApiError(e instanceof Error && e.name !== "TypeError" ? e.message : "the newmonday server did not answer");
  }
  if (!res.ok || !res.body) {
    const answer: unknown = await res.json().catch(() => null);
    throw new ApiError(isObj(answer) && typeof answer["error"] === "string" ? answer["error"] : `the rehearsal: ${res.status}`, isObj(answer) && answer["golem"] === false ? false : null);
  }
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  let ended = false;
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as TurnOut;
    if (out.kind !== "delta") ended = true;
    on(out);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decode.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      blocks.forEach(take);
      if (done) break;
    }
  } catch (e) {
    if (signal.aborted) return;
    throw e;
  }
  if (buffer.trim()) take(buffer);
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newmonday ended before the answer did", kept: null, restore: null });
}

// ---- the job sites, searched over MCP ("Search more sources") ------------------------------------------------------------

export type SiteRun = {
  site: string;
  name: string;
  status: "waiting" | "running" | "done" | "skipped" | "failed";
  searches: number;
  found: number;
  read: number;
  added: number;
  duplicates: number;
  dropped: number;
  reason: string;
  /** True when the day's cap stopped it. */
  capped: boolean;
};
export type SearchView = { state: "running" | "done"; trigger: "night" | "manual"; startedAt: string; finishedAt: string | null; sites: SiteRun[] };
export type McpSiteView = { id: string; name: string; enabled: boolean; remainingToday: number; searchedToday: number };
export type McpState = { mcp: { cap: number; sites: McpSiteView[] }; search: SearchView | null };

const isMcp = (v: unknown): v is McpState => isObj(v) && isObj(v["mcp"]) && Array.isArray((v["mcp"] as Record<string, unknown>)["sites"]);

export async function fetchMcp(): Promise<McpState> {
  const v = await call<unknown>("GET", "/api/mcp");
  if (!isMcp(v)) throw new ApiError("/api/mcp: not the answer expected");
  return v;
}

/** Start a search of the job sites. Fails with the server's reason only when one is running already. */
export const startSearch = async () => (await call<{ search: SearchView }>("POST", "/api/mcp/search")).search;

/** Follow the search's server-sent events: a snapshot per change, until it ends or `signal` aborts. */
export async function followSearch(on: (search: SearchView) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/mcp/events", { signal });
  if (!res.ok || !res.body) throw new ApiError(`the search's events: ${res.status}`);
  const reader = res.body.getReader();
  const decode = new TextDecoder();
  let buffer = "";
  const take = (block: string) => {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return;
    const out = JSON.parse(data) as { kind: string; search?: SearchView };
    if (out.kind === "search" && out.search) on(out.search);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decode.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    blocks.forEach(take);
    if (done) break;
  }
  if (buffer.trim()) take(buffer);
}
