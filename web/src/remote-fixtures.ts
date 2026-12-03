/* Made-up remote postings and the server's answer for them, for the tests of the Remote view. */
import { FILTERS, type Filter, type RemoteFacts, type RemoteList, type RemotePosting } from "./remote-api.ts";

const NONE: RemoteFacts = {
  canHire: { answer: "unclear", why: "the posting does not say who it hires" },
  hiring: { kind: "", codes: [], name: "", source: "", text: "" },
  contract: { kind: "", employee: false, source: "", text: "" },
  hours: { state: "unknown", teamZone: "", teamFrom: null, teamTo: null, yourFrom: null, yourTo: null, together: null, source: "", text: "" },
  pay: { shown: false, min: null, max: null, currency: "", period: "", byCountry: false, source: "", text: "" },
  travel: { count: null, source: "", text: "" },
  kind: { value: "", source: "" },
  extras: [],
};

/** A remote posting; `facts` overrides are merged one level deep. */
export const rposting = (id: number, o: Partial<Omit<RemotePosting, "facts">> & { facts?: { [K in keyof RemoteFacts]?: Partial<RemoteFacts[K]> } } = {}): RemotePosting => {
  const { facts, ...rest } = o;
  const merged = Object.fromEntries((Object.keys(NONE) as (keyof RemoteFacts)[]).map((k) => [k, Array.isArray(NONE[k]) ? (facts?.[k] ?? NONE[k]) : { ...(NONE[k] as object), ...(facts?.[k] as object | undefined) }])) as unknown as RemoteFacts;
  return { id, title: `Backend Engineer ${id}`, company: `Remote Co ${id}`, companyKey: `remote co ${id}`, hasLogo: false, label: "Remote · region not stated", url: null, score: null, verdict: null, stale: false, estimate: 60, seat: null, ...rest, facts: merged };
};

/** The day the fixtures are worked out for: 09:00-17:30 in Gent's zone, so a team from 10:00 to 18:00 shares 7.5 hours. */
export const DAY = { start: "09:00", end: "17:30", timeZone: "Europe/Brussels", timeZoneIsDefault: true };

const passes: Record<Filter, (f: RemoteFacts) => boolean> = {
  canHire: (f) => f.canHire.answer !== "no",
  together: (f) => f.hours.together === null || f.hours.together >= 4,
  employee: (f) => f.contract.employee,
  pay: (f) => f.pay.shown,
};

/** What `GET /api/remote` answers: the same rules as the server's, in a few lines. */
export function remoteAnswer(all: RemotePosting[], q: URLSearchParams, day = DAY): RemoteList {
  const filters = Object.fromEntries(FILTERS.map((k) => [k, q.get(k) === "1"])) as RemoteList["filters"];
  const on = FILTERS.filter((k) => filters[k]);
  const shown = all.filter((p) => on.every((k) => passes[k](p.facts)));
  return {
    you: { homeCc: "BE", workingDay: day },
    filters,
    counts: { total: all.length, shown: shown.length, hidden: all.length - shown.length, byFilter: Object.fromEntries(FILTERS.map((k) => [k, all.filter((p) => passes[k](p.facts)).length])) as RemoteList["counts"]["byFilter"], unread: 0 },
    togetherHours: 4,
    postings: shown.slice(0, Number(q.get("limit") ?? 100)),
  };
}

/** Five postings that cover the cases: shared hours, async, a team on another clock, a posting that closes the person's country, and no hours at all. */
export const REMOTE_POSTINGS = (): RemotePosting[] => [
  rposting(31, {
    title: "Staff Data Engineer",
    company: "Linden",
    score: 88,
    verdict: "strong",
    seat: { lat: 59.91, lon: 10.75, place: "Oslo" },
    facts: {
      canHire: { answer: "yes", why: "hires worldwide" },
      hiring: { kind: "worldwide", name: "worldwide", source: "posting" },
      contract: { kind: "contractor", employee: false, source: "posting" },
      hours: { state: "async", source: "posting" },
      pay: { shown: true, min: 120000, max: 170000, currency: "USD", period: "year", source: "posting" },
      kind: { value: "whole", source: "posting" },
    },
  }),
  rposting(30, {
    title: "Remote Engineer",
    company: "Pine",
    estimate: 82,
    seat: { lat: 59.91, lon: 10.75, place: "Oslo" },
    facts: {
      canHire: { answer: "yes", why: "hires in Europe" },
      hiring: { kind: "region", name: "Europe", source: "feed" },
      contract: { kind: "partner", employee: true, source: "posting" },
      hours: { state: "core", teamZone: "Europe/Berlin", teamFrom: 10, teamTo: 18, yourFrom: 600, yourTo: 1080, together: 7.5, source: "posting" },
      travel: { count: 2, text: "2 team weeks a year", source: "posting" },
      kind: { value: "allowed", source: "company" },
    },
  }),
  rposting(32, {
    title: "ML Engineer",
    company: "Alder",
    score: 70,
    verdict: "maybe",
    seat: { lat: 41.88, lon: -87.63, place: "Chicago" },
    facts: {
      canHire: { answer: "no", why: "hires US only" },
      hiring: { kind: "country", name: "US", source: "posting" },
      contract: { kind: "employee", employee: true, source: "posting" },
      hours: { state: "core", teamZone: "America/Chicago", teamFrom: 9, teamTo: 17, yourFrom: 960, yourTo: 1440, together: 1.5, source: "posting" },
      pay: { shown: true, min: 150000, max: 150000, currency: "USD", period: "year", source: "posting" },
    },
  }),
  rposting(33, {
    title: "Data Analyst",
    company: "Moss",
    facts: { canHire: { answer: "unclear", why: "the posting does not say who it hires" } },
  }),
  rposting(34, {
    title: "Platform Engineer",
    company: "Fir",
    seat: { lat: 59.91, lon: 10.75, place: "Oslo" },
    facts: {
      canHire: { answer: "yes", why: "hires in Belgium" },
      contract: { kind: "employee", employee: true, source: "posting" },
      hours: { state: "zone", teamZone: "Europe/London", yourFrom: 600, yourTo: 1110, together: 7.5, source: "feed" },
    },
  }),
];
