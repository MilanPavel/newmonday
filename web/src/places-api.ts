/** What the Places tab asks of the server: `/api/places/*`. Kept apart from sources-api.ts. */

export type Bounds = [number, number, number, number];
export type PlaceStats = {
  postings: { total: number; text: number; osm: number; page: number; hand: number; site: number; wikidata: number; register: number; cityOnly: number; noPlace: number; district: number };
  addresses: { page: number; osm: number; hand: number; osmAsked: number; osmFound: number; osmNotFound: number };
};
export type PlaceCompany = { company: string; city: string; lat: number | null; lon: number | null; address: string; source: string; how: string; postings: number; strong: boolean; notFound?: boolean; lookedUp?: boolean; unmapped?: string; approx?: boolean };
export type QueueProgress = {
  running: boolean;
  phase: "requests" | "night" | "";
  total: number;
  done: number;
  found: number;
  notFound: number;
  waiting: number;
  current: { company: string; city: string; how: "osm" | "page" } | null;
  pending: number;
  error: string;
};
export type Queued = { id: number; companies: number; progress: QueueProgress };

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const answer: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const said = typeof answer === "object" && answer !== null && typeof (answer as Record<string, unknown>)["error"] === "string" ? String((answer as Record<string, unknown>)["error"]) : "";
    throw new Error(said || `the server answered ${res.status}`);
  }
  return answer as T;
}

export const getPlaceStats = () => request<PlaceStats>("GET", "/api/places/stats");
export const getPlaceCompanies = (b: Bounds) => request<{ companies: PlaceCompany[] }>("GET", `/api/places/companies?bounds=${b.map((n) => n.toFixed(5)).join(",")}`).then((r) => r.companies);
export const getQueue = () => request<QueueProgress>("GET", "/api/places/queue");
export const queueArea = (bounds: Bounds) => request<Queued>("POST", "/api/places/queue", { bounds });
export const queueCompany = (company: string, city: string) => request<Queued>("POST", "/api/places/queue", { company, city });
export const askModel = (company: string) => request<Queued>("POST", "/api/places/model", { company });
export const typeAddress = (company: string, city: string, address: string) => request<{ ok: boolean; address: string }>("POST", "/api/places/hand", { company, city, address });
export const removeAddress = (company: string, city: string) => request<{ ok: boolean; removed: boolean }>("DELETE", "/api/places/hand", { company, city });

/** The background worker (Places filling the map by itself): `/api/places/background`. */
export type Background = {
  state: "running" | "paused" | "off";
  why: string;
  paused: boolean;
  waiting: number;
  today: { requests: number; pairs: number; hits: number };
  cap: number;
  rates: { step: string; label: string; tried: number; hits: number }[];
  current: { company: string; city: string; step: string; label: string } | null;
  errors: { service: string; message: string; at: string; until: string | null }[];
};
export const getBackground = () => request<Background>("GET", "/api/places/background");
export const putBackground = (b: { paused?: boolean; cap?: number }) => request<Background>("PUT", "/api/places/background", b);
