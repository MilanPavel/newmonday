import { ApiError, call } from "./api.ts";

/** The four filters of the Remote list, as the server names them. */
export const FILTERS = ["canHire", "together", "employee", "pay"] as const;
export type Filter = (typeof FILTERS)[number];
export type Filters = Record<Filter, boolean>;

/** Where a fact was read from; "" when the posting says nothing. */
export type Source = "posting" | "feed" | "company" | "";

export type Hours = {
  state: "core" | "zone" | "async" | "unknown";
  teamZone: string;
  teamFrom: number | null;
  teamTo: number | null;
  /** The team's hours on the person's clock, minutes from midnight of the person's day (may be below 0 or above 1440). */
  yourFrom: number | null;
  yourTo: number | null;
  /** Hours shared with the person's working day; null for async and unknown. */
  together: number | null;
  source: Source;
  text: string;
};

export type RemoteFacts = {
  canHire: { answer: "yes" | "unclear" | "no"; why: string };
  hiring: { kind: string; codes: string[]; name: string; source: Source; text: string };
  contract: { kind: "employee" | "partner" | "contractor" | ""; employee: boolean; source: Source; text: string };
  hours: Hours;
  pay: { shown: boolean; min: number | null; max: number | null; currency: string; period: string; byCountry: boolean; source: Source; text: string };
  travel: { count: number | null; source: Source; text: string };
  kind: { value: "whole" | "allowed" | ""; source: Source };
  extras: { kind?: string; text: string }[];
};

export type RemotePosting = {
  id: number;
  title: string;
  company: string;
  companyKey: string;
  hasLogo: boolean;
  label: string;
  url: string | null;
  score: number | null;
  verdict: "strong" | "maybe" | "skip" | null;
  stale: boolean;
  estimate: number;
  /** Where the company sits, when a table knows; absent on a server that does not say. */
  seat?: { lat: number; lon: number; place: string } | null;
  facts: RemoteFacts;
};

export type WorkingDay = { start: string; end: string; timeZone: string; timeZoneIsDefault: boolean };

export type RemoteList = {
  you: { homeCc: string; workingDay: WorkingDay };
  filters: Filters;
  counts: { total: number; shown: number; hidden: number; byFilter: Record<Filter, number>; unread: number };
  togetherHours: number;
  postings: RemotePosting[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isList = (v: unknown): v is RemoteList => isObj(v) && Array.isArray(v["postings"]) && isObj(v["counts"]) && isObj(v["you"]);

/** The fully remote postings with their facts, the filters applied. */
export async function fetchRemote(filters: Filters, limit = 100): Promise<RemoteList> {
  const q = new URLSearchParams();
  for (const k of FILTERS) if (filters[k]) q.set(k, "1");
  q.set("limit", String(limit));
  const v = await call<unknown>("GET", `/api/remote?${q}`);
  if (!isList(v)) throw new ApiError("/api/remote: not the answer expected");
  return v;
}

/** One remote posting's facts (the side panel of a posting the list does not hold); null when it is not fully remote. */
export async function fetchRemoteOne(id: number): Promise<RemotePosting | null> {
  try {
    const v = await call<unknown>("GET", `/api/remote/${id}`);
    return isObj(v) && isObj(v["posting"]) ? (v["posting"] as unknown as RemotePosting) : null;
  } catch {
    return null;
  }
}
