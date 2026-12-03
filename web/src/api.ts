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
  /** What the person using this server is: shows or hides the Admin part. Null until the server has said (nothing admin shows then). */
  role: "admin" | "member" | null;
};

export const NO_STATS: Stats = { role: null, read: 0, inArea: 0, matches: 0, needsYou: 0, yourKind: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", home: "", nightHour: 2, nextNight: null };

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

async function getJson<T>(url: string, ok: (v: unknown) => boolean): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const body: unknown = await res.json();
  if (!ok(body)) throw new Error(`${url}: not the answer expected`);
  return body as T;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export const fetchSources = (scope: Scope | null) => getJson<Sources>(scope ? `/api/sources?scope=${scope}` : "/api/sources", (v) => isObj(v) && Array.isArray(v["feeds"]) && isObj(v["funnel"]));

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
  /** golem's score; null (or absent on an older server) when the card was taken to the board without one. */
  score?: number | null;
  verdict?: string | null;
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

export const LEVELS = ["hands-on senior", "staff or principal", "lead", "manager"] as const;
export type Level = (typeof LEVELS)[number];
/** `skills` are the names of the skill rows; `years` stays with the person; `next`, `levels` and `belowLevel` say what they want next (22.25.2). */
export type Profile = { roles: string[]; skills: string[]; years: number; languages: string[]; wishes: string[]; avoid: string[]; next: string; levels: Level[]; belowLevel: boolean };
export const EMPTY_PROFILE: Profile = { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [], next: "", levels: [], belowLevel: true };

/** The CV as dated work (22.25.1). `to` null means it goes on; `edited` marks the person's own lines, which a re-read keeps. */
export type Kind = "hands-on" | "lead" | "management" | "research";
export type Depth = "daily" | "worked" | "basics";
export type CvEntry = { what: string; employer: string; tech: string[]; from: number; to: number | null; kind: Kind; edited: boolean };
export type CvSkill = { name: string; depth: Depth; last: number | null; edited: boolean };
export type CvEvidence = { entries: CvEntry[]; skills: CvSkill[]; hidden?: { entries: CvEntry[]; skills: CvSkill[] } };
export const EMPTY_CV: CvEvidence = { entries: [], skills: [] };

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
    throw new ApiError("the newMonday server did not answer");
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
export type ProfileSave = { home?: string; scope?: Scope; radiusKm?: number; nightBudget?: number; nightHour?: number; profile?: Profile; experience?: CvEvidence; sendEmployers?: boolean };
export const saveProfile = (save: ProfileSave) => call<ProfileView & { reclassified: boolean }>("PUT", "/api/profile", save);
export const searchPlaces = async (q: string) => (await call<{ places: PlaceHit[] }>("GET", `/api/places?q=${encodeURIComponent(q)}`)).places;
export const startIntake = async (body: { cv?: string; cvName?: string; wishes?: string }) => (await call<{ run: string }>("POST", "/api/intake", body)).run;
export const cancelRun = (id: string) => call<{ canceled: boolean }>("POST", `/api/runs/${id}/cancel`);

/** What the server relays of a run. */
export type RunOut =
  | { kind: "step"; key: string; title: string; status: string }
  | { kind: "state"; state: string; error: string | null }
  | { kind: "result"; profile: Profile; homePlace: string; experience?: CvEvidence }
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
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newMonday ended before the run did" });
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
  /** The point is the company's office or seat in the city, or a district: the card says "place is approximate". Absent on a server that does not say. */
  approx?: boolean;
  office: string | null;
  cityLat: number | null;
  cityLon: number | null;
};
export type MatchDetail = MatchRow & { reasons: string[]; gaps: string[]; text: string; adClosed: boolean };

export type BatchItem = { posting: number; title: string; company: string; status: "queued" | "text" | "scoring" | "done" | "failed" | "canceled"; score?: number; verdict?: Verdict; error?: string; hadText?: boolean };
export type BatchView = { id: string; state: "running" | "done" | "stopped" | "aborted"; startedAt: string; total: number; done: number; failed: number; canceled: number; items: BatchItem[]; error: string | null };

/** The matches the person sent away: the one list the map does not show, since the area read leaves them out. */
export async function fetchDismissed(): Promise<MatchRow[]> {
  const v = await call<unknown>("GET", "/api/matches?show=dismissed");
  if (!isObj(v) || !Array.isArray(v["matches"])) throw new ApiError("/api/matches: not the answer expected");
  return v["matches"] as MatchRow[];
}

/** The postings sent away while they had no score: the matches' dismissed list does not hold them. */
export async function fetchDismissedPostings(): Promise<AreaPosting[]> {
  const v = await call<unknown>("GET", "/api/postings/dismissed");
  if (!isObj(v) || !Array.isArray(v["postings"])) throw new ApiError("/api/postings/dismissed: not the answer expected");
  return v["postings"] as AreaPosting[];
}

// ---- the postings in a map area ----------------------------------------------------------------------------------------

export type Bounds = { west: number; south: number; east: number; north: number };
export type Show = "all" | "scored" | "good";

export type AreaPosting = {
  id: number;
  title: string;
  company: string;
  /** The company's key and whether the server holds its logo (`/api/logo/<key>`). Absent on a server that does not say: the page then tries the logo. */
  companyKey?: string;
  hasLogo?: boolean;
  city: string;
  lat: number | null;
  lng: number | null;
  /** "address", "office", "city", "none", and since the places step "district"; a value not known here reads as city only. */
  placeHow: string;
  /** Where the address came from: "text", "osm", "page" or "hand". Absent on a server that does not say. */
  placeSource?: string | null;
  hasAddress: boolean;
  /** The point is the company's office or seat in the city (the posting named no address), or a district: drawn dashed, and the card says "place is approximate". Absent on a server that does not say. */
  approx?: boolean;
  remote: boolean;
  score: number | null;
  verdict: Verdict | null;
  stale: boolean;
  estimate: number;
  distanceKm: number | null;
};
export type CityBubble = { city: string; lat: number; lng: number; count: number; scored: number; good: number; bestScore: number | null; bestEstimate: number };
export type AreaCounts = { total: number; scored: number; notScored: number; withoutAddress: number; remote: number; shown: number };
export type Area = {
  mode: "area" | "anywhere";
  bounds: Bounds | null;
  show: Show;
  counts: AreaCounts;
  postings: AreaPosting[];
  /** Every on-site posting of the area with a point (the map draws them), when the page asked for them. */
  dots?: AreaPosting[];
  cities: CityBubble[];
  remote: AreaPosting[];
};

const isArea = (v: unknown): v is Area => isObj(v) && Array.isArray(v["postings"]) && Array.isArray(v["cities"]) && Array.isArray(v["remote"]) && isObj(v["counts"]);

/** The postings in a map area (or the best anywhere when `bounds` is null), with the cities' counts and the remote postings. */
export async function fetchArea(q: { bounds: Bounds | null; remote: boolean; limit: number; /** Also every job of the area, for the map close in. */ dots?: boolean }, signal?: AbortSignal): Promise<Area> {
  const p = new URLSearchParams({ limit: String(q.limit) });
  if (q.remote) p.set("remote", "1");
  if (q.dots) p.set("dots", "1");
  if (q.bounds) for (const k of ["west", "south", "east", "north"] as const) p.set(k, String(q.bounds[k]));
  let res: Response;
  try {
    res = await fetch(`/api/postings/area?${p}`, signal ? { signal } : undefined);
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError("the newMonday server did not answer");
  }
  const v: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(isObj(v) && typeof v["error"] === "string" ? v["error"] : `/api/postings/area: ${res.status}`);
  if (!isArea(v)) throw new ApiError("/api/postings/area: not the answer expected");
  return v;
}

/** A posting as the feed gave it, scored or not: what the drawer of an unscored posting reads. */
export type PostingDetail = { id: number; title: string; company: string; place: string; url: string | null; postedAt: string | null; ageDays: number | null; sourceName: string; text: string; remote: boolean; scored: boolean; /** Sent away with "Not for me" while it had no score. */ dismissed?: boolean };

export async function fetchPosting(id: number): Promise<PostingDetail> {
  const v = await call<{ posting?: PostingDetail }>("GET", `/api/postings/${id}`);
  if (!v.posting) throw new ApiError(`/api/postings/${id}: not the answer expected`);
  return v.posting;
}

export async function fetchMatch(id: number): Promise<MatchDetail> {
  const v = await call<{ match?: MatchDetail }>("GET", `/api/matches/${id}`);
  if (!v.match) throw new ApiError(`/api/matches/${id}: not the answer expected`);
  return v.match;
}

/** Start a batch: the best unscored postings in `bounds` (or anywhere), or one posting. Fails with `golem === false` when golem is not there. */
export const scoreMatches = async (body: { bounds?: Bounds; limit?: number; posting?: number }) => (await call<{ batch: BatchView }>("POST", "/api/postings/area/score", body)).batch;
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
  /** "refused": golem's researcher may not use the web, so there is no research. */
  researcher?: "ok" | "refused";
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
  if (!ended && !signal.aborted) on({ kind: "error", message: "the connection to newMonday ended before the run did" });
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
  /** What the offices reading adds to the night's line ("2 offices found", "offices not read: …"); "" or absent when there is nothing to say. */
  officesLine?: string;
  unscoredLine?: string;
  /** The prep packs the night refreshed before an interview day; null or absent when it did not get to them. */
  prep?: { day: string | null; cap: number; packs: { id: number; title: string; status: string }[]; note: string } | null;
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
  /** True when the site's own rule of time between searches stopped it. */
  paused?: boolean;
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
