import { readText } from "./places.ts";
import { decode, MAX_TEXT, toPlainText } from "./text.ts";
import type { Adapter, FeedPosting, Http, PlaceInput } from "./types.ts";

/**
 * Hacker News: the monthly "Ask HN: Who is hiring?" threads and the YC job stories.
 *
 * Read through the HN Search API (Algolia, https://hn.algolia.com/api), not the Firebase API: one request gives a whole
 * thread with every comment, where Firebase gives one item a request (about 250 top-level comments, several hundred
 * with replies, a thread). A read is 5 requests: the threads' ids, the two threads, the job stories (plus one
 * Firebase list of the ids on the jobs page). Once a day, by the night read; the hourly read never asks it (no validators).
 *
 * Each top-level comment is one ad, written by the company for public reading. The first line is read by code,
 * `Company | Role | Place | REMOTE | Salary | URL`; the rest stays as text. Replies are never read.
 */

const ALGOLIA = "https://hn.algolia.com/api/v1";
const FIREBASE = "https://hacker-news.firebaseio.com/v0";
const enc = encodeURIComponent;
export const THREADS = 2;
/** Top-level comments read from one thread. A thread with more is cut here and closes nothing. */
export const MAX_ADS = 800;
export const itemUrl = (id: string | number): string => `https://news.ycombinator.com/item?id=${id}`;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

// ---- text ----------------------------------------------------------------------------------------------------------

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const PHONE = /(?<![\w/])\+?\(?\d[\d ()./-]{5,}\d(?![\w/])/g;
const PERSON_LINK = /\b(?:[a-z]{2,3}\.)?(?:linkedin\.com\/in\/|xing\.com\/profile\/|twitter\.com\/|x\.com\/)\S*/i;
const phoneIn = (line: string): boolean =>
  [...line.matchAll(PHONE)].some((m) => {
    const found = m[0];
    if (/^(?:19|20)\d{2}\s*[-–./]\s*(?:19|20)\d{2}$/.test(found.trim())) return false;
    const digits = found.replace(/\D/g, "").length;
    return found.trimStart().startsWith("+") ? digits >= 7 : digits >= 9;
  });

/**
 * Ads often name a recruiter and give an e-mail or a phone number. A line that holds an e-mail address, a phone number
 * or the link to a person's profile (LinkedIn, Xing, X/Twitter) is dropped whole, so the name next to it goes too. A bare
 * name in a line without any of these cannot be told from a word by code and stays.
 */
export function scrubContacts(text: string): string {
  return text
    .split("\n")
    .filter((l) => !EMAIL.test(l) && !PERSON_LINK.test(l) && !phoneIn(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The comment's HTML as plain text: <p> breaks, tags dropped, entities decoded once. Never HTML after this. */
export function adText(html: string): string {
  return toPlainText(html.replace(/<p>/gi, "\n\n").replace(/<br\s*\/?>/gi, "\n"), MAX_TEXT * 2);
}

/** The first http(s) link a comment points at: from its <a href> (the shown text is cut short), else from the plain text. */
export function firstLink(html: string): string {
  const href = html.match(/<a\s[^>]*href\s*=\s*"([^"]+)"/i)?.[1];
  const plain = href ? decode(href) : (adText(html).match(/https?:\/\/[^\s<>"')\]]+/)?.[0] ?? "");
  return /^https?:\/\//i.test(plain) && plain.length <= 500 && !PERSON_LINK.test(plain) ? plain : "";
}

// ---- the first line ------------------------------------------------------------------------------------------------

const ROLE =
  /engineer|developer|designer|manager|scientist|analyst|\blead\b|director|architect|\bsre\b|devops|product|sales|head of|researcher|administrator|specialist|founding|\bcto\b|\bceo\b|\bvp\b|positions?|roles?|openings?|consultant|recruiter|marketer|writer|account|support|success|technician|programmer|\bpms?\b|\bai\b.*(?:eng|dev)|intern(?:ship)?s?\b|phd|postdoc|professor|staff|\bsde\b|\bswe\b|\bml\b|mts|member of technical|officer|chief|president|counsel|coordinator|associate|executive|representative|strategist|generalist|swe\b|marketing/i;
const REMOTE = /\b(?:remote(?:ly)?|wfh|work from home)\b/i;
const PHYSICAL = /\b(?:on-?\s?site|hybrid|in[- ]office|in[- ]person)\b/gi;
const EMPLOYMENT = /^(?:full[- ]?time|part[- ]?time|contract(?:or)?|internships?|permanent|freelance|hourly|flexible hours|temporary|w2|c2c|seed|series [a-e]\b.*|pre-?seed)\b/i;
const MONEY = /[$€£]\s?\d|\d\s?[kK]\b|\bequity\b|\bsalary\b|\bvisa\b|\brelocation\b|\b(?:usd|eur|gbp)\b|\bbase\b/i;
const DOMAIN = /^(?:https?:\/\/)?(?:www\.)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/i;

export type Ad = { company: string; title: string; place: PlaceInput; note: string; link: string };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** The first line of the ad: up to the first paragraph; a line that ends on a separator goes on to the next. */
function firstLine(html: string): string {
  const head = html.split(/<p>/i)[0] ?? "";
  const lines = adText(head).split("\n");
  let line = lines[0] ?? "";
  for (let i = 1; i < lines.length && /[|·]\s*$/.test(line); i++) line += " " + (lines[i] ?? "");
  return clean(line).slice(0, 400);
}

const physicalOnly = (s: string) => s.replace(PHYSICAL, " ");

/** What a segment is, after the company: a role, a place, a mode and so on. */
function readSegment(seg: string): { kind: "role" | "place" | "skip"; text: string; remote: boolean; physical: boolean } {
  const remote = REMOTE.test(seg);
  const physical = new RegExp(PHYSICAL.source, "i").test(seg);
  const plain = clean(seg);
  if (!plain || DOMAIN.test(plain) || /^https?:\/\//i.test(plain)) return { kind: "skip", text: "", remote, physical };
  const noParens = plain.replace(/\([^)]*\)/g, " ");
  if (ROLE.test(noParens) && plain.length <= 100 && !/[a-z]{3}\.\s/.test(plain)) return { kind: "role", text: clean(plain.replace(/^hiring:?\s*/i, "")), remote, physical };
  if (EMPLOYMENT.test(plain) && plain.length < 60) return { kind: "skip", text: "", remote, physical };
  if (MONEY.test(plain) && !remote) return { kind: "skip", text: "", remote, physical };
  if (/\b(?:funded|backed|stealth|series)\b/i.test(plain) && !remote) return { kind: "skip", text: "", remote, physical };
  let left = clean(physicalOnly(plain).replace(/\(\s*\)/g, "")).replace(/^[,;:\s-]+|[,;:\s-]+$/g, "");
  left = left.replace(/^\((.*)\)$/, "$1").replace(/\bNYC\b/g, "New York").replace(/\bSF\b/g, "San Francisco");
  if (remote && left.length > 90) {
    // A long segment is a sentence about the company: keep only its remote phrase.
    const phrase = left.match(/(?:\d+%\s*)?(?:fully[- ])?remote(?:ly)?(?:\s*\([^)]*\))?(?:\s+(?:worldwide|global|only|first))?/i)?.[0];
    return phrase ? { kind: "place", text: phrase, remote, physical } : { kind: "skip", text: "", remote, physical };
  }
  if (left.length > 90) return { kind: "skip", text: "", remote, physical };
  if (remote) return { kind: "place", text: left.slice(0, 120), remote, physical };
  if (!left) return { kind: "skip", text: "", remote, physical };
  if (readText(left).places.length > 0) return { kind: "place", text: left.slice(0, 120), remote, physical };
  return { kind: "skip", text: "", remote, physical };
}

/** Company and its notes from the first segment: "Mesmer (YC P25)" → "Mesmer" and "YC P25". null when it is no company name. */
export function companyOf(seg: string): { company: string; notes: string[] } | null {
  const notes: string[] = [];
  let s = seg.replace(/\(([^()]*)\)/g, (_, inner: string) => {
    const t = clean(inner);
    if (t && !/^https?:\/\//i.test(t) && !DOMAIN.test(t)) notes.push(t);
    return " ";
  });
  s = clean(s.replace(/\bhttps?:\/\/\S+/gi, " "));
  // A site named next to the company ("Acme acme.example") goes; a company that is a site name ("Fly.io") stays.
  const words = s.split(" ");
  if (words.length > 1) s = words.filter((w) => !DOMAIN.test(w)).join(" ");
  s = s.replace(/^[,;:\s-]+|[,;:\s-]+$/g, "");
  if (s.length < 2 || s.length > 70 || s.split(" ").length > 9) return null;
  if (EMPLOYMENT.test(s) || REMOTE.test(s) && s.length < 12 || /^(update|edit|ps|note)\b/i.test(s)) return null;
  return { company: s, notes };
}

/** Read the conventional first line. null when no company can be found in it. */
export function parseAd(html: string): Ad | null {
  const line = firstLine(html);
  let said: { company: string; notes: string[]; role: string } | null = null;
  // "Acme (https://acme.example) is hiring a developer": no separators, a company and the words "is hiring".
  const hiring = line.match(/^(.{2,80}?)\s+(?:is|are)\s+(?:now\s+)?hiring\b[:,]?\s*(.*)$/i);
  if (!/\|/.test(line) && hiring) {
    const c = companyOf(hiring[1] ?? "");
    if (c) said = { ...c, role: clean((hiring[2] ?? "").split(/[.!]/)[0] ?? "").slice(0, 120) };
  }
  let segs: string[];
  if (/\|/.test(line)) segs = line.split("|");
  else if (/ [·•] /.test(line)) segs = line.split(/ [·•] /);
  else if (/ [-–—] /.test(line) && clean(line.split(/ [-–—] /)[0] ?? "").length <= 60) segs = line.split(/ [-–—] /);
  else segs = [line];
  segs = segs.map(clean).filter(Boolean);
  if (!said && segs.length < 2) return null;
  if (!segs.length) return null;

  let companySeg = segs[0] ?? "";
  let rest = segs.slice(1);
  const places: string[] = [];
  const roles: string[] = [];
  let remote = false;
  let physical = false;
  let mixed = false;
  const take = (s: string, isCompanyCandidate = false) => {
    const r = readSegment(s);
    if (isCompanyCandidate) return r;
    if (r.remote) remote = true;
    if (r.physical) physical = true;
    if (r.kind === "role") roles.push(r.text);
    else if (r.kind === "place" && r.text) {
      places.push(r.text);
      if (r.remote && /\bor\b|(?:possible|optional|option|flexible)\b/i.test(r.text.replace(/\([^)]*\)/g, " "))) mixed = true;
    }
    return r;
  };
  if (said) {
    const inPlace = said.role.match(/^(.*?)\s+(?:in|based in)\s+([^.]+)$/i);
    if (said.role) roles.push((inPlace?.[1] ?? said.role).replace(/^(?:a|an|our|for)\s+/i, ""));
    rest = inPlace?.[2] ? [inPlace[2]] : [];
    if (REMOTE.test(line)) {
      remote = true;
      mixed = /possible|optional|option|flexible/i.test(line) || rest.length > 0;
    }
    companySeg = said.company;
  } else {
    // "Cologne, Germany | UMH | Product Engineer": a place first and a company second.
    const first = companySeg.length <= 50 && readText(clean(physicalOnly(companySeg))).places.length > 0 && !ROLE.test(companySeg);
    const next = rest[0];
    if (first && next) {
      const n = readSegment(next);
      if (n.kind === "skip" && !EMPLOYMENT.test(next) && !DOMAIN.test(next) && !MONEY.test(next) && !REMOTE.test(next)) {
        take(companySeg);
        companySeg = next;
        rest = rest.slice(1);
      }
    }
  }
  const co = companyOf(companySeg);
  if (!co) return null;
  for (const s of rest) take(s);
  // "San Francisco | Remote" is both; "Austin, TX | REMOTE (US)" is remote; a stated office word makes a place an office.
  const placeCount = places.filter((p) => !REMOTE.test(p)).length;
  if (remote && placeCount > 0 && physical) mixed = true;
  const isRemote: boolean | null = remote ? (mixed || physical ? null : true) : physical ? false : null;
  const text = places.join("; ").slice(0, 200);
  const roleTitle = roles.length > 2 ? `${roles[0]}, ${roles[1]} +${roles.length - 2}` : roles.join(", ");
  const note = co.notes.join("; ").slice(0, 120);
  return { company: co.company, title: (roleTitle || "Open roles").slice(0, 160), place: { text, remote: isRemote }, note, link: "" };
}

/** An ad from a comment's HTML: the first line read, the whole text kept, no e-mail or phone left. null when no company is found. */
export function readAd(id: string, html: string, createdAt: string): FeedPosting | null {
  const ad = parseAd(html);
  if (!ad) return null;
  const link = firstLink(html);
  const body = scrubContacts(adText(html));
  const text = [link ? `Link: ${link}` : "", ad.note ? `Note: ${ad.note}` : "", body].filter(Boolean).join("\n\n").slice(0, MAX_TEXT);
  return { feed: "hn", feedId: id, company: ad.company, title: ad.title, url: itemUrl(id), postedAt: createdAt.slice(0, 10) || null, place: ad.place, text };
}

/** "Hazel (YC W24) Is Hiring a Product Designer" → the company, its YC batch and the role. null for any other wording. */
export function readJob(id: string, title: string, url: string, story: string, createdAt: string): FeedPosting | null {
  const m = title.match(/^(.{2,80}?)\s+(?:is|are)\s+(?:now\s+)?hiring\b[:,]?\s*(.*)$/i);
  const c = m ? companyOf(m[1] ?? "") : null;
  if (!m || !c) return null;
  const role = clean((m[2] ?? "").replace(/^(?:a|an|our|for|to join us as)\s+/i, "")).slice(0, 160);
  const body = scrubContacts(adText(story));
  const link = /^https?:\/\//i.test(url) && url.length <= 500 ? url : "";
  const text = [`Note: YC job${c.notes.length ? ` (${c.notes.join("; ")})` : ""}, from the Hacker News jobs page`, link ? `Link: ${link}` : "", body].filter(Boolean).join("\n\n").slice(0, MAX_TEXT);
  return { feed: "hn", feedId: id, company: c.company, title: role || "Open roles", url: itemUrl(id), postedAt: createdAt.slice(0, 10) || null, place: { text: "", remote: null }, text };
}

// ---- the adapter ---------------------------------------------------------------------------------------------------

type Tree = { author?: unknown; text?: unknown; id?: unknown; created_at?: unknown; children?: unknown };

/** The ids and dates of the newest "Who is hiring?" stories of the user `whoishiring`. Not "Who wants to be hired?", not "Freelancer?". */
export function threadsIn(json: unknown): { id: string; created: string }[] {
  return arr(obj(json).hits)
    .map(obj)
    .filter((h) => /^ask hn: who is hiring\?/i.test(str(h.title)) && str(h.author || "whoishiring") === "whoishiring")
    .map((h) => ({ id: str(h.objectID), created: str(h.created_at) }))
    .filter((t) => t.id)
    .sort((a, b) => b.created.localeCompare(a.created))
    .slice(0, THREADS);
}

/** The top-level comments of a thread as ads. Deleted or dead comments carry no text or author and are left out; replies are not read. */
export function adsOf(json: unknown): { ads: FeedPosting[]; unreadable: number; cut: boolean } {
  const kids = arr(obj(json).children).map((k) => obj(k) as Tree);
  const ads: FeedPosting[] = [];
  let unreadable = 0;
  for (const k of kids.slice(0, MAX_ADS)) {
    const text = str(k.text);
    if (!text || !str(k.author) || !k.id) continue;
    const ad = readAd(str(k.id), text, str(k.created_at));
    if (ad) ads.push(ad);
    else unreadable++;
  }
  return { ads, unreadable, cut: kids.length > MAX_ADS };
}

export const hn: Adapter = {
  feed: "hn",
  name: "Hacker News · Who is hiring",
  group: "boards",
  async fetch(_c, http: Http) {
    const found = await http.getJson(`${ALGOLIA}/search_by_date?tags=${enc("story,author_whoishiring")}&query=${enc('"Ask HN: Who is hiring?"')}&hitsPerPage=10`);
    if ("notModified" in found) return { postings: [], notModified: true };
    const threads = threadsIn(found.json);
    if (!threads.length) throw new Error("no Who is hiring thread found");
    const postings: FeedPosting[] = [];
    let skipped = 0;
    let truncated = false;
    for (const t of threads) {
      const r = await http.getJson(`${ALGOLIA}/items/${enc(t.id)}`);
      if ("notModified" in r) continue;
      const got = adsOf(r.json);
      postings.push(...got.ads);
      skipped += got.unreadable;
      truncated ||= got.cut;
    }
    // The YC job stories: the ids on the jobs page now, and their titles from the search (one request, not one a story).
    const onPage = await http.getJson(`${FIREBASE}/jobstories.json`);
    if (!("notModified" in onPage)) {
      const ids = new Set(arr(onPage.json).map(str));
      const jobs = await http.getJson(`${ALGOLIA}/search_by_date?tags=job&hitsPerPage=100`);
      if (!("notModified" in jobs)) {
        for (const h of arr(obj(jobs.json).hits).map(obj)) {
          const id = str(h.objectID);
          if (!ids.has(id)) continue;
          const p = readJob(id, str(h.title), str(h.url), str(h.story_text), str(h.created_at));
          if (p) postings.push(p);
          else skipped++;
        }
      }
    }
    return { postings, truncated, skipped };
  },
};
