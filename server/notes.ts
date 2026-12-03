import type { SiteRun } from "./mcp.ts";
import type { OfficesTally } from "./placesStep.ts";
import type { Problem } from "./stages.ts";

/** How long a step's short note and the headline may be. */
export const SHORT_NOTE = 160;
export const MAX_HEADLINE = 60;

const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The first sentence of a text, on one line, cut at `max` characters (at a word, with "…") when it is longer. */
export function firstSentence(text: string, max = SHORT_NOTE): string {
  const one = flat(text);
  const end = /[.!?](?=\s|$)/.exec(one);
  const sentence = end ? one.slice(0, end.index + 1) : one;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** golem has no tools for a site's MCP server: the server is not connected (an unknown tool, or golem's own "not connected" text). */
export const NOT_CONNECTED = /unknown tool|no such tool|tool .{0,40}not (?:found|available|registered)|unknown mcp|mcp server .{0,60}is not connected/i;
/** A site that rate-limits the calls. */
export const SLOW_DOWN = /\b429\b|rate.?limit|too many requests|slow down/i;

/** The id of the MCP server in golem's text ("mcp__startupjobs__search_offers", "MCP server 'startupjobs' is not connected"); `fallback` when it names none. */
export function serverId(raw: string, fallback: string): string {
  return /mcp__([a-z0-9-]+?)__/i.exec(raw)?.[1] ?? /mcp server ['"]([^'"]+)['"]/i.exec(raw)?.[1] ?? fallback;
}

/** What a known golem error says, in plain words; else the error's first sentence. */
export function plainReason(raw: string): string {
  const t = raw.toLowerCase();
  if (NOT_CONNECTED.test(t)) return "golem is not connected to this site's server";
  if (SLOW_DOWN.test(t)) return "the site asked to slow down";
  if (/denied|not allowed|permission|forbidden|refused/.test(t)) return "golem did not allow the call";
  if (/time(?:d)? ?out|deadline|no answer|did not answer/.test(t)) return "no answer in time";
  return firstSentence(raw, 100);
}

/** One site in a few words: "StartupJobs.cz: golem does not have this site's tools (…)". */
export function siteShort(s: SiteRun): string {
  if (s.status === "done") return `${s.name}: ${s.added} new ${s.added === 1 ? "find" : "finds"}${s.reason ? ` (${plainReason(s.reason)})` : ""}`;
  return `${s.name}: ${s.reason ? plainReason(s.reason) : s.status === "failed" ? "failed" : "not reached"}`;
}

/** What golem says when the model's answer does not fit the schema (pydantic text, field names): never shown as it is. */
const SCHEMA_MISS = /does not fit the schema|validation errors? for|field required|input should be|json_invalid/i;

/** Why a scoring run failed, in plain words: a schema miss is said plainly, any other reason as it is. */
export function scoutReason(raw: string): string {
  return SCHEMA_MISS.test(raw) ? "the model's answers could not be used" : raw;
}

/** "2 postings could not be scored", or "" when every posting was scored. */
export function unscoredLine(n: number | undefined): string {
  return n && n > 0 ? `${n} ${n === 1 ? "posting" : "postings"} could not be scored` : "";
}

/** The short form of a step's note: the first sentence; for the job-site search a few words per site. */
export function shortNote(key: string, note: string, sites: SiteRun[]): string {
  if (key === "mcp" && sites.length > 0) return firstSentence(sites.map(siteShort).join("; "), 400);
  if (key === "scout") return firstSentence(scoutReason(note));
  return firstSentence(note);
}

/** A headline golem wrote, if it is fit to show: one line, one to 60 characters, no score numbers. Else "". */
export function cleanHeadline(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const h = raw.trim();
  if (h === "" || h.length > MAX_HEADLINE || /[\r\n]/.test(h)) return "";
  if (/\d{2,}|\/\s*100|%/.test(h)) return "";
  return h;
}

/** The headline the code makes from how many roles of the night's best are a strong fit. */
export function madeHeadline(strong: number): string {
  if (strong <= 0) return "Nothing stood out last night.";
  if (strong === 1) return "One role stands out.";
  const words = ["", "", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
  return `${words[strong] ?? strong} roles stand out.`;
}

/**
 * A stored brief without the paragraph the server used to append to it ("Job sites not searched tonight: ..."). The
 * paragraph is the last one, in the raw form (golem's own error text) or in plain words, and may run over several lines,
 * so everything from the marker on goes. The sites are named in the night's search step, not in the brief.
 */
export function stripSkippedSites(brief: string): string {
  return brief.replace(/(?:^|\n)[ \t]*Job sites not searched tonight:[\s\S]*$/i, "").trim();
}

/**
 * What the night's offices reading adds to the one-line summary: "2 offices found", "offices not read: the researcher may not use the
 * web", "offices not read: <why>". "" when it found nothing and nothing went wrong (or was not tried).
 */
export function officesLine(t: OfficesTally | undefined): string {
  if (!t) return "";
  if (t.refused) return "offices not read: the researcher may not use the web";
  if (t.found > 0) return `${t.found} ${t.found === 1 ? "office" : "offices"} found`;
  if (t.failed) return `offices not read: ${plainReason(t.failed)}`;
  return "";
}

/**
 * A raw failure (golem's error, a network error) in plain words for a person. The raw text goes to the problem's `details`, never here.
 * `what` names what failed: "the feeds", "scoring".
 */
export function plainFailure(raw: string): string {
  const t = raw.toLowerCase();
  if (SCHEMA_MISS.test(raw)) return "the model's answers could not be used";
  if (/time(?:d)? ?out|deadline|no answer|did not answer within|within \d+ seconds/.test(t)) return "no answer in time";
  if (/not reachable|econnrefused|could not connect|unavailable|no network|did not start the run|without golem/.test(t)) return "golem could not be reached";
  if (NOT_CONNECTED.test(t)) return "golem is not connected to the server";
  if (SLOW_DOWN.test(t)) return "the site asked to slow down";
  if (/denied|not allowed|permission|forbidden|refused/.test(t)) return "golem did not allow the call";
  if (/cancel/.test(t)) return "the run was stopped";
  return "something went wrong";
}

/** A stable key for why something failed, from golem's or the network's raw text; the same order as `plainFailure`. */
export function causeOf(raw: string): string {
  const t = raw.toLowerCase();
  if (SCHEMA_MISS.test(raw)) return "bad-answer";
  if (/time(?:d)? ?out|deadline|no answer|did not answer within|within \d+ seconds/.test(t)) return "timeout";
  if (/not reachable|econnrefused|could not connect|unavailable|no network|did not start the run|without golem/.test(t)) return "golem-down";
  if (NOT_CONNECTED.test(t)) return "not-connected";
  if (SLOW_DOWN.test(t)) return "slow-down";
  if (/denied|not allowed|permission|forbidden|refused/.test(t)) return "denied";
  if (/cancel/.test(t)) return "stopped";
  return "other";
}

/** The causes only a person can fix (golem must be started or set up); any other is tried again by the next run or a background worker. */
const NEEDS_A_PERSON = new Set(["golem-down", "not-connected", "denied", "bad-answer", "no-profile", "budget-zero", "web-refused"]);

/** The cause, subject and who fixes it, for a problem of `stage`. `background`: a background worker retries it, else the next run does. */
export function tagged(stage: string, cause: string, subject?: string, background = false): Pick<Problem, "cause" | "subject" | "fixes"> {
  return { cause: `${stage}/${cause}`, ...(subject ? { subject } : {}), ...(NEEDS_A_PERSON.has(cause) ? {} : { fixes: background ? ("background" as const) : ("run" as const) }) };
}

/** The neutral line for a site whose daily searches are used: no problem, only a note. */
export const capNote = (name: string, cap: number): string => `${name}: today's ${cap} searches are used; the next ones run tomorrow. The limit is in the settings below.`;

/** What a failed site says to a person: the sentence, what to do, golem's raw text apart. */
export function siteTrouble(s: { site: string; name: string; reason: string }): Problem {
  const t = s.reason.toLowerCase();
  const tag = tagged("sites", causeOf(s.reason), s.name);
  if (NOT_CONNECTED.test(t)) {
    const id = serverId(s.reason, s.site);
    return { text: `${s.name}: golem is not connected to this site's server right now.`, action: `golem reconnects by itself; search again in a minute. If it stays, open golem → Settings → MCP servers and check '${id}'`, details: s.reason, ...tag };
  }
  if (SLOW_DOWN.test(t)) return { text: `${s.name} asked to slow down.`, action: "nothing; it is tried again next run", details: s.reason, ...tag };
  return { text: `${s.name}: ${plainFailure(s.reason)}.`, action: "search again later; it is tried again next run", details: s.reason, ...tag };
}
