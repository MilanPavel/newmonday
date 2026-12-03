/** What the Sources screen reads: the `/api/sources/*` answers, the job sites and following a company. Kept apart from api.ts. */

export type Scope = "near" | "country" | "europe" | "anywhere";
export const SCOPE_KEYS: Scope[] = ["near", "country", "europe", "anywhere"];
export const isScope = (s: unknown): s is Scope => SCOPE_KEYS.includes(s as Scope);

export type PlaceClass = "near" | "rok" | "cz" | "eu" | "world" | "run" | "rno" | "unk";
export type FeedStatus = "ok" | "warn" | "bad" | "unread";

export type Night = { day: string; added: number; closed: number };
export type FunnelStep = { key: string; label: string; note: string; n: number; share: number | null; golem: boolean };
export type City = { city: string; cc: string; lat: number; lon: number; open: number; yourKind: number; km: number; eu: boolean };

export type RunView = {
  run: number;
  at: string;
  finishedAt: string | null;
  asked: number;
  answered: number;
  notModified: number;
  postings: number;
  added: number;
  duplicates: number;
  closed: number;
  requests: number;
  retries: number;
  tookMs: number;
  truncated: number;
  /** Ads left out because no company could be found in them (Hacker News). */
  skipped?: number;
  error: string | null;
  errorWords: string | null;
  failed: boolean;
};

export type CompanyRow = {
  id: number;
  name: string;
  feed: string;
  feedName: string;
  slug: string;
  open: number;
  inScope: number;
  yourKind: number;
  lastAnswered: string | null;
  problem: string | null;
  capped: boolean;
  /** Set when newMonday followed the company by itself: why, in words, and when. */
  addedBy?: { note: string; at: string } | null;
};

export type FeedRow = {
  feed: string;
  name: string;
  group: string;
  kind: string;
  status: FeedStatus;
  message: string | null;
  followed: number;
  last: RunView | null;
  lastGoodAt: string | null;
  open: number;
  classes: Record<PlaceClass, number>;
  added: number;
  closed: number;
  duplicates: number;
  nights: Night[];
};
export type FeedDetail = FeedRow & { how: string; polite: { userAgent: string; concurrency: number; conditional: boolean }; runs: RunView[]; companies: CompanyRow[] };

export type SiteRow = {
  id: string;
  feed: string;
  name: string;
  url: string;
  /** A board of remote jobs only. */
  remote: boolean;
  enabled: boolean;
  /** The least minutes between two searches, when the site asks for one. */
  everyMinutes: number | null;
  lastSearchAt: string | null;
  lastStatus: "done" | "failed" | null;
  lastReason: string;
  finds: number;
  matches: number;
  searchedToday: number;
  remainingToday: number;
};
export type McpView = { cap: number; maxCap: number; keepDays: number; researcher?: "ok" | "refused" | "unknown"; sites: SiteRow[] };

export type Overview = {
  home: { place: string; cc: string; lat: number; lon: number; radiusKm: number; scope: Scope; isDefault: boolean };
  scope: Scope;
  header: { feeds: number; followed: number; open: number; lastRun: { at: string; finishedAt: string | null; tookMs: number | null } | null; failed: number; needLook: number; fresh: string };
  funnel: FunnelStep[];
  nights: Night[];
  map: { cities: City[]; placed: number; remote: number; notRead: number; classes: Record<PlaceClass, number> };
  feeds: FeedRow[];
  mcp: McpView;
};

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const said = typeof answer === "object" && answer !== null && typeof (answer as Record<string, unknown>)["error"] === "string" ? String((answer as Record<string, unknown>)["error"]) : "";
    throw new Error(said || `the server answered ${res.status}`);
  }
  return answer as T;
}

const qs = (o: Record<string, string | number | null | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const getOverview = (scope: Scope | null) => request<Overview>("GET", `/api/sources/overview${qs({ scope })}`);
export const getFeeds = () => request<{ feeds: FeedRow[] }>("GET", "/api/sources/feeds").then((r) => r.feeds);
export const getFeed = (feed: string) => request<FeedDetail>("GET", `/api/sources/feeds/${encodeURIComponent(feed)}`);
export const getCompanies = (o: { scope: Scope | null; q: string }) => request<{ companies: CompanyRow[] }>("GET", `/api/sources/companies${qs({ scope: o.scope, q: o.q })}`).then((r) => r.companies);
export const getSites = () => request<{ mcp: McpView }>("GET", "/api/mcp").then((r) => r.mcp);
export const setSite = (id: string, enabled: boolean) => request<{ mcp: McpView }>("POST", `/api/mcp/sites/${encodeURIComponent(id)}`, { enabled }).then((r) => r.mcp);
export type BoardOne = { feed: string; slug: string; boardName: string; open: number; inCountry: number; truncated?: boolean; how: string };
export type BoardFound = BoardOne & { homeCountry: string; boards?: BoardOne[]; did?: string };
export type BoardNotFound = { notFound: true; tried: string[]; system?: string; url?: string; incomplete?: boolean; did?: string };
export type Resolved = BoardFound | BoardNotFound;
/** Ask where a company hires, by name or by an address pasted in the same field; the second field adds a careers link. Follows nothing. */
export const resolveCompany = (name: string, link?: string) => request<Resolved>("POST", "/api/companies/resolve", { name, ...(link ? { link } : {}) });
/** Follow a board a resolve found. The server reads it at once, in the background, and says so. */
export const followBoard = (name: string, feed: string, slug: string, boards?: { feed: string; slug: string }[]) =>
  request<{ found: boolean; reading: boolean; note: string }>("POST", "/api/companies", boards && boards.length > 1 ? { name, boards: boards.map((b) => ({ feed: b.feed, slug: b.slug })) } : { name, feed, slug });
export const unfollowCompany = (id: number) => request<{ name: string; closed: number }>("DELETE", `/api/companies/${id}`);

/** Candidate employers (22.29.2): `/api/employers`. */
export type Suggested = { key: string; name: string; why: string; found: string; feed: string; slug: string; value: number };
export type EmployersStatus = { state: "running" | "paused" | "off"; why: string; paused: boolean; waiting: number; today: { resolved: number; followed: number }; cap: number; current: { company: string } | null };
export type Employers = {
  suggested: Suggested[];
  unread: { system: string; label: string; n: number }[];
  counts: { waiting: number; suggested: number; followedByUs: number; hidden: number; notFound: number };
  /** The honest numbers: what waits, what was tried today, what was found and followed so far, and about how long the rest takes. */
  progress: { waiting: number; triedToday: number; cap: number; found: number; followed: number; perDay: number | null; left: string };
  status: EmployersStatus;
};
export const getEmployers = () => request<Employers>("GET", "/api/employers");
export const followSuggested = (key: string) => request<{ followed: boolean }>("POST", "/api/employers/follow", { key });
export const hideSuggested = (key: string) => request<{ hidden: boolean }>("POST", "/api/employers/hide", { key });
export const putEmployers = (b: { paused?: boolean; cap?: number }) => request<EmployersStatus>("PUT", "/api/employers/background", b);
