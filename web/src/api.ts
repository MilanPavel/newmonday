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
};

export const NO_STATS: Stats = { read: 0, inArea: 0, matches: 0, needsYou: 0, yourKind: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" };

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
};

export type Counted = { text: string; n: number };

export type Sources = {
  home: { place: string; cc: string; scope: Scope; isDefault: boolean };
  scope: Scope;
  funnel: { read: number; inScope: number; yourKind: number; strong: number };
  feeds: FeedRow[];
  unread: { distinct: number; postings: number; examples: Counted[] };
  unclear: { postings: number; examples: Counted[] };
  lastRun: { id: number; startedAt: string; finishedAt: string | null } | null;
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
