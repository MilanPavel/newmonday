import type { RemoteFacts, RemotePosting, Source, WorkingDay } from "./remote-api.ts";

/** "15:00" from minutes after midnight; a time past midnight or before it wraps onto the clock. */
export const clockOf = (min: number): string => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** "09:00" as minutes after midnight. */
export const minutesOf = (t: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};

const hoursWord = (h: number): string => `${Number.isInteger(h) ? h : h.toFixed(1)} h`;

/** The hours chip of a card: "4.5 h together", "async", or what is known when the team's hours are not. */
export function hoursChip(f: RemoteFacts): string {
  const h = f.hours;
  if (h.state === "async") return "async";
  if (h.state === "unknown" || h.together === null) return "hours not stated";
  return `${hoursWord(h.together)} together`;
}

/** The team's hours on the person's clock: "15:00–18:00 your time", "" when there are none. */
export const yourTime = (f: RemoteFacts): string => (f.hours.yourFrom !== null && f.hours.yourTo !== null ? `${clockOf(f.hours.yourFrom)}–${clockOf(f.hours.yourTo)} your time` : "");

/** One row of the time line, in words: "Acme: 3 h together, 15:00–18:00 your time". */
export function hoursSentence(p: RemotePosting): string {
  const f = p.facts;
  const h = f.hours;
  if (h.state === "async") return `${p.company}: async, no fixed hours`;
  if (h.state === "unknown" || h.together === null) return `${p.company}: hours not stated`;
  const when = yourTime(f);
  const zone = h.state === "zone" ? `, team in ${h.teamZone}, only the zone is stated so a normal day there is assumed` : "";
  return `${p.company}: ${hoursWord(h.together)} together, ${when}${zone}`;
}

const MONEY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };
const k = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** The pay chip and fact: "€110–140k a year", or "pay not stated". */
export function payWords(f: RemoteFacts, missing = "pay not stated"): string {
  const p = f.pay;
  if (!p.shown) return missing;
  const cur = MONEY[p.currency] ?? (p.currency ? `${p.currency} ` : "");
  const lo = p.min;
  const hi = p.max;
  const span = lo !== null && hi !== null && lo !== hi ? `${cur}${k(lo)}–${k(hi)}` : `${cur}${k((lo ?? hi) as number)}`;
  return `${span}${p.period ? ` a ${p.period}` : ""}${p.byCountry ? " · by country" : ""}`;
}

/** The contract chip: "employee", "employee, partner company", "contractor", or "contract not stated". */
export function contractWords(f: RemoteFacts): string {
  const c = f.contract.kind;
  return c === "employee" ? "employee" : c === "partner" ? "employee, partner company" : c === "contractor" ? "contractor" : "contract not stated";
}

/** What kind of remote the company is: for the line under a title. */
export const kindWords = (f: RemoteFacts): string => (f.kind.value === "whole" ? "whole company remote" : f.kind.value === "allowed" ? "remote allowed, team has an office" : "remote");

export const CAN_HIRE_MARK = { yes: "✓", unclear: "?", no: "✗" } as const;

/** Where a fact came from, for the Remote facts table. */
export const sourceWords = (s: Source, stated: boolean): string => (!stated ? "not stated: ask" : s === "posting" ? "from the posting" : s === "feed" ? "from the feed" : s === "company" ? "from the company's other postings" : "from the posting");

/** The person's working day as one line: "09:00–17:30 Prague time"-style, with the zone's own name. */
export const dayLine = (d: WorkingDay): string => `${d.start}–${d.end} ${d.timeZone.replace(/_/g, " ")}`;
