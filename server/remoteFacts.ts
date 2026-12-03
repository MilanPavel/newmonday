/**
 * The facts a fully remote posting states, read by patterns from its text and its feed fields. No model is asked.
 * A fact that is not there is "not stated" (an empty source); silence is never read as a yes.
 *
 * Where a fact came from: "posting" (its description, title or place text), "feed" (a structured field of the feed: the place, the
 * country hint, the scope hint), "company" (what the company's other postings show), or "" (not stated).
 */
import { COUNTRY, scopeName } from "./feeds/places.ts";
import { isZone } from "./zones.ts";

export type Source = "posting" | "feed" | "company" | "";

export type HiringArea = { kind: "worldwide" | "region" | "countries" | "country" | ""; /** "EU", "XX" (another region) and country codes. */ codes: string[]; source: Source; text: string };
export type Contract = { kind: "employee" | "partner" | "contractor" | ""; source: Source; text: string };
/** The team's hours: its own zone and local minutes (so daylight saving is the platform's), or "async" when there are no fixed hours. */
export type Hours = { kind: "core" | "zone" | "async" | ""; zone: string; from: number | null; to: number | null; source: Source; text: string };
export type Pay = { min: number | null; max: number | null; currency: string; period: "year" | "month" | "day" | "hour" | ""; byCountry: boolean; source: Source; text: string };
export type Travel = { count: number | null; source: Source; text: string };
export type Extra = { kind: "equipment" | "home office" | "coworking" | "language"; text: string; source: Source };
export type Facts = { area: HiringArea; contract: Contract; hours: Hours; pay: Pay; travel: Travel; kind: { value: "whole" | "allowed" | ""; source: Source }; extras: Extra[] };

export type FactsInput = {
  title: string;
  place: string;
  text: string;
  /** What the feed itself says about who may apply: its scope hint and country hint (codes). */
  feedCodes: string[];
  /** True when every open posting of the company is fully remote; false when some are not; null when not known. */
  companyAllRemote: boolean | null;
};

const snippet = (text: string, at: number, len: number): string => {
  const from = Math.max(0, at - 30);
  return text.slice(from, Math.min(text.length, at + len + 30)).replace(/\s+/g, " ").trim().slice(0, 140);
};

// ---- hiring area ------------------------------------------------------------------------------------------------------

const REGIONS: [RegExp, string][] = [
  [/\b(?:europe(?:an)?(?:\s+union)?|emea|eea|eu|evropa|evropě|evropy|evropské unie|eu)\b/i, "EU"],
  [/\b(?:americas|latam|latin america|apac|asia(?:[- ]pacific)?|middle east|africa|oceania)\b/i, "XX"],
];
const WORLDWIDE = /\b(?:worldwide|world[- ]wide|anywhere in the world|from anywhere|work from anywhere|globally|global remote|any country|all countries|celém světě|z celého světa|odkudkoli|kdekoli)\b/i;

/** The words before a place that say who may apply. The clause that follows (up to a full stop) is read for places. */
const HIRING_CUE = new RegExp(
  [
    "(?:must|need to|have to|should|required to)\\s+(?:be\\s+)?(?:live|living|located|based|reside|residing|resident|eligible to work)\\s+(?:in|within|from)",
    "(?:candidates|applicants|residents|people)\\s+(?:from|in|based in|located in|living in|residing in)",
    "(?:we|company)\\s+(?:are\\s+)?(?:currently\\s+)?(?:hiring|hire|accepting|recruiting)\\s+(?:only\\s+)?(?:in|from|within|across)",
    "(?:open|available)\\s+to\\s+(?:candidates\\s+|applicants\\s+)?(?:in|from|located in|based in|living in)",
    "(?:only|just)\\s+(?:in|from|within)",
    "(?:work authori[sz]ation|right to work|authori[sz]ed to work|eligible to work)\\s+(?:in|for)",
    "(?:remote|remotely)\\s*(?:[-–—:(]|within|in|from)",
    "(?:located|based|living|residing)\\s+(?:in|within)",
    "(?:pouze|jen)\\s+(?:z|ze|v|ve)",
    "(?:s\\s+)?(?:trvalým\\s+)?bydlištěm\\s+(?:v|ve)",
    "(?:uchazeči|kandidáti)\\s+(?:z|ze|v|ve)",
    "(?:hledáme|nabíráme)\\s+(?:lidi\\s+)?(?:z|ze|v|ve)",
    "(?:v rámci|napříč)",
  ].join("|"),
  "gi",
);

const COUNTRY_NAMES = Object.keys(COUNTRY)
  .filter((n) => n.length > 3 || n === "us" || n === "uk")
  .sort((a, b) => b.length - a.length);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const COUNTRY_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${COUNTRY_NAMES.map(escape).join("|")})(?![\\p{L}\\p{N}])`, "giu");

/** Czech names of the countries a Czech ad names; the English names are in COUNTRY. */
const CZECH_COUNTRIES: Record<string, string> = { "česka": "CZ", "česku": "CZ", "čr": "CZ", "slovenska": "SK", "slovensku": "SK", "německa": "DE", "německu": "DE", "rakouska": "AT", "polska": "PL", "evropy": "EU" };
const CZECH_RE = /(?<![\p{L}\p{N}])(česka|česku|čr|slovenska|slovensku|německa|německu|rakouska|polska)(?![\p{L}\p{N}])/giu;

/** Region and country codes named in a short clause. "US" is read only in capitals (the word "us" is not the country). */
function codesIn(clause: string): string[] {
  const out = new Set<string>();
  for (const [re, code] of REGIONS) if (re.test(clause)) out.add(code);
  COUNTRY_RE.lastIndex = 0;
  for (let m = COUNTRY_RE.exec(clause); m; m = COUNTRY_RE.exec(clause)) {
    const name = m[1] ?? "";
    if ((name.toLowerCase() === "us" && name !== "US") || (name.toLowerCase() === "uk" && name !== "UK")) continue;
    const cc = COUNTRY[name.toLowerCase()];
    if (cc) out.add(cc);
  }
  CZECH_RE.lastIndex = 0;
  for (let m = CZECH_RE.exec(clause); m; m = CZECH_RE.exec(clause)) {
    const cc = CZECH_COUNTRIES[(m[1] ?? "").toLowerCase()];
    if (cc) out.add(cc);
  }
  if (/\bUSA?\b|\bU\.S\./.test(clause)) out.add("US");
  // "North America" is the US and Canada; "the Americas" is a region only.
  if (/\bnorth america\b/i.test(clause)) {
    out.add("US");
    out.add("CA");
  }
  return [...out];
}

const areaOf = (codes: string[], worldwide: boolean, source: Source, text: string): HiringArea => {
  if (worldwide) return { kind: "worldwide", codes: [], source, text };
  if (!codes.length) return { kind: "", codes: [], source: "", text: "" };
  const countries = codes.filter((c) => c !== "EU" && c !== "XX");
  const kind = countries.length === 0 ? "region" : codes.length === 1 ? "country" : "countries";
  return { kind, codes, source, text };
};

/** Who may apply: the feed's own fields first, then the clause of the posting that names who may apply, then a worldwide wording. */
export function readArea(i: FactsInput): HiringArea {
  const fromFeed = new Set<string>(i.feedCodes);
  const placeWorld = WORLDWIDE.test(i.place) || fromFeed.has("WORLD");
  fromFeed.delete("WORLD");
  const placeCodes = codesIn(i.place);
  const feedCodes = [...new Set([...fromFeed, ...placeCodes])];
  if (placeWorld || feedCodes.length) return areaOf(feedCodes, placeWorld, "feed", i.place || feedCodes.join(", "));
  const label = `${i.title} ${i.text}`;
  // The title can say it plainly ("Remote (US only)", "Engineer - Brazil/Remote").
  const titleCodes = codesIn(i.title.match(/(?:remote|only)[^|]*|[^|]*(?:remote|only)/i)?.[0] ?? "");
  if (titleCodes.length && /\bremote\b|\bonly\b/i.test(i.title)) return areaOf(titleCodes, false, "posting", i.title.slice(0, 100));
  const found = new Set<string>();
  let at = -1;
  HIRING_CUE.lastIndex = 0;
  for (let m = HIRING_CUE.exec(i.text); m; m = HIRING_CUE.exec(i.text)) {
    const clause = i.text.slice(m.index, m.index + m[0].length + 120).split(/[.!?\n]/)[0] ?? "";
    const codes = codesIn(clause);
    if (codes.length && at < 0) at = m.index;
    for (const c of codes) found.add(c);
  }
  // "US only", "EU only", "UK-based" next to the word that limits.
  const only = /(?<![\p{L}\p{N}])((?:[A-Z]{2,3}|[\p{Lu}][\p{L}]+)(?:\s+(?:and|or|&|\/)\s+[\p{Lu}][\p{L}]+)*)[\s-]*(?:only|based|residents)\b/gu;
  for (let m = only.exec(i.text); m; m = only.exec(i.text)) {
    const codes = codesIn(m[1] ?? "");
    if (codes.length && at < 0) at = m.index;
    for (const c of codes) found.add(c);
  }
  if (found.size) return areaOf([...found], false, "posting", snippet(i.text, at, 60));
  const w = WORLDWIDE.exec(label);
  if (w) return areaOf([], true, "posting", snippet(label, w.index, w[0].length));
  return { kind: "", codes: [], source: "", text: "" };
}

/**
 * Can a company that hires in this area hire the person in their home country? "yes" when the area is worldwide or names the home
 * country (or a region the home country is in); "no" when the area names places and the home country is not one of them;
 * "unclear" when the posting does not say. Silence is never "yes".
 */
export function canHire(area: HiringArea, homeCc: string, europe: ReadonlySet<string>): "yes" | "unclear" | "no" {
  if (area.kind === "worldwide") return "yes";
  if (area.kind === "") return "unclear";
  if (area.codes.includes(homeCc)) return "yes";
  if (area.codes.includes("EU") && europe.has(homeCc)) return "yes";
  return "no";
}

/** A short name for an area, for a line of text: "worldwide", "Europe", "US only", "Czechia, Slovakia". */
export function areaName(a: HiringArea): string {
  if (a.kind === "worldwide") return "worldwide";
  if (a.kind === "") return "not stated";
  const names = a.codes.map((c) => (c === "XX" ? "another region" : scopeName(c)));
  return a.kind === "country" ? `${names[0]} only` : names.join(", ");
}

// ---- contract ---------------------------------------------------------------------------------------------------------

const PARTNER = /\b(?:employer[- ]of[- ]record|eor\b|peo\b|through (?:our|a|an|the) (?:partner|local partner|employment partner)|via (?:our|a) (?:partner|employment partner)|(?:deel|remote\.com|oyster|papaya global|velocity global|rippling)\b|zaměstnavatel(?:em)? (?:je|bude)? ?partnerská)/i;
const CONTRACTOR = /(?<!\bno\s)(?<!\bnot\s)(?<!\bnon-)(?:\b(?:as an? |work as an? )?(?:independent|freelance|self-employed)\s+contractor|\bcontractor\s+(?:basis|agreement|position|role|model|status)|\bb2b\b|\binvoic(?:e|ing)\b|\bfreelanc\w+|\bself-employed\b|\b1099\b|\bosvč\b|\bna\s+ičo\b|\bna\s+fakturu\b|\bživnost\w*|\bkontrakt(?:or|orsk)\w*)/i;
const EMPLOYEE = /\b(?:employment contract|permanent contract|permanent employment|full[- ]time employee|employee of|as an employee|w-?2\b|(?:local|our) (?:\w+ )?(?:entity|subsidiary)|hpp\b|pracovní smlouv\w*|pracovní poměr\w*|zaměstnanec|zaměstnaneck\w*|zaměstnání na hlavní)/i;

/** A cheap look first: most postings say nothing about the contract, and the patterns below are the dearest to run. */
const CONTRACT_WORDS = /contract|employ|b2b|invoice|freelanc|self-employed|1099|osvč|ičo|faktur|živnost|kontrakt|\beor\b|\bpeo\b|deel|oyster|papaya|rippling|w-?2|hpp|pracovní|zaměstn|partner|entity|subsidiary|velocity/i;

export function readContract(text: string): Contract {
  if (!CONTRACT_WORDS.test(text)) return { kind: "", source: "", text: "" };
  const partner = PARTNER.exec(text);
  if (partner) return { kind: "partner", source: "posting", text: snippet(text, partner.index, partner[0].length) };
  const contractor = CONTRACTOR.exec(text);
  const employee = EMPLOYEE.exec(text);
  // Both named ("employees or contractors"): the posting does not decide, so it is not stated.
  if (contractor && employee) return { kind: "", source: "", text: "" };
  if (contractor) return { kind: "contractor", source: "posting", text: snippet(text, contractor.index, contractor[0].length) };
  if (employee) return { kind: "employee", source: "posting", text: snippet(text, employee.index, employee[0].length) };
  return { kind: "", source: "", text: "" };
}

// ---- hours ------------------------------------------------------------------------------------------------------------

/** A zone word and the platform zone it names. The abbreviations are read in capitals only. */
const ZONE_ABBR: Record<string, string> = {
  CET: "Europe/Berlin", CEST: "Europe/Berlin", MET: "Europe/Berlin", MEZ: "Europe/Berlin", EET: "Europe/Helsinki", EEST: "Europe/Helsinki", WET: "Europe/Lisbon", WEST: "Europe/Lisbon",
  GMT: "Europe/London", BST: "Europe/London", UTC: "UTC", EST: "America/New_York", EDT: "America/New_York", ET: "America/New_York", CST: "America/Chicago", CDT: "America/Chicago",
  CT: "America/Chicago", MST: "America/Denver", MDT: "America/Denver", MT: "America/Denver", PST: "America/Los_Angeles", PDT: "America/Los_Angeles", PT: "America/Los_Angeles",
  AEST: "Australia/Sydney", AEDT: "Australia/Sydney", ACST: "Australia/Adelaide", AWST: "Australia/Perth", NZST: "Pacific/Auckland", NZDT: "Pacific/Auckland",
  JST: "Asia/Tokyo", KST: "Asia/Seoul", SGT: "Asia/Singapore", HKT: "Asia/Hong_Kong",
};

/** Words that name a zone: a city's time, a region's hours. Checked in order, the first match wins. */
const ZONE_WORDS: [RegExp, string][] = [
  [/\b(?:prague|praha|czech|brno|ostrava)\s+(?:time|timezone|time ?zone)\b/i, "Europe/Prague"],
  [/\b(?:berlin|german)\s+(?:time|timezone|time ?zone)\b/i, "Europe/Berlin"],
  [/\b(?:paris|amsterdam|vienna|warsaw|madrid|rome|zurich|stockholm|copenhagen|oslo|central european)\s+(?:time|timezone|time ?zone)\b/i, "Europe/Berlin"],
  [/\b(?:london|uk|british|dublin)\s+(?:time|timezone|time ?zone)\b/i, "Europe/London"],
  [/\b(?:new york|eastern|us east|east coast|boston)\b(?:\s+(?:time|timezone|time ?zone|hours))?/i, "America/New_York"],
  [/\b(?:chicago|central)\s+(?:time|timezone|time ?zone)\b|\bus central\b/i, "America/Chicago"],
  [/\bmountain\s+(?:time|timezone|time ?zone)\b|\bus mountain\b/i, "America/Denver"],
  [/\b(?:pacific|san francisco|us west|west coast|los angeles)\b(?:\s+(?:time|timezone|time ?zone|hours))?/i, "America/Los_Angeles"],
  [/\b(?:european|europe|emea|eu|cet)\s+(?:time ?zones?|timezones?|working hours|business hours|hours)\b/i, "Europe/Berlin"],
  [/\b(?:overlap|overlapping|align(?:ed)?|within)\b[^.]{0,40}\b(?:european|europe|emea|eu)\s+(?:time ?zones?|hours)\b/i, "Europe/Berlin"],
  [/\b(?:us|american|north american)\s+(?:time ?zones?|timezones?|working hours|business hours|hours)\b/i, "America/New_York"],
  [/\b(?:americas)\s+(?:time ?zones?|timezones?|hours)\b/i, "America/New_York"],
  [/\b(?:india|indian)\s+(?:time|timezone|time ?zone|hours)\b/i, "Asia/Kolkata"],
  [/\b(?:apac|asia[- ]pacific|singapore|asian)\s+(?:time ?zones?|timezones?|hours|time)\b/i, "Asia/Singapore"],
  [/\b(?:australia|australian|sydney)\s+(?:time|timezone|time ?zone|hours)\b/i, "Australia/Sydney"],
  [/\b(?:israel|tel aviv)\s+(?:time|timezone|time ?zone)\b/i, "Asia/Jerusalem"],
  [/\b(?:brazil|brazilian|são paulo|sao paulo)\s+(?:time|timezone|time ?zone|hours)\b/i, "America/Sao_Paulo"],
  [/\b(?:středoevropsk\w+|pražsk\w+)\s+(?:čas|časov\w+ pásm\w+)\b|\bčasov\w+ pásm\w+\s+(?:cet|středoevropsk\w+)/i, "Europe/Prague"],
];

const IANA = /\b((?:Europe|America|Asia|Africa|Australia|Pacific|Atlantic)\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?)\b/;
const OFFSET = /\b(?:UTC|GMT)\s?([+-])\s?(\d{1,2})(?::?(\d{2}))?\b/;

/** The zone a short piece of text names, and the words that named it. Null when it names none. */
export function zoneIn(s: string): { zone: string; text: string } | null {
  const iana = IANA.exec(s);
  if (iana && isZone(iana[1] as string)) return { zone: iana[1] as string, text: iana[0] };
  const off = OFFSET.exec(s);
  if (off) {
    const hours = Number(off[2]);
    const minutes = Number(off[3] ?? 0);
    // Etc/GMT-2 is two hours east of UTC: the sign is the other way round. Half-hour zones have no Etc name and are not read.
    if (hours <= 14 && minutes === 0) return { zone: hours === 0 ? "UTC" : `Etc/GMT${off[1] === "+" ? "-" : "+"}${hours}`, text: off[0] };
  }
  for (const m of s.matchAll(/\b(CEST|CET|MET|MEZ|EEST|EET|WEST|WET|GMT|BST|UTC|EST|EDT|PST|PDT|MST|MDT|CST|CDT|AEST|AEDT|ACST|AWST|NZST|NZDT|JST|KST|SGT|HKT|ET|CT|MT|PT)\b/g)) {
    const zone = ZONE_ABBR[m[1] as string];
    if (zone) return { zone, text: m[1] as string };
  }
  for (const [re, zone] of ZONE_WORDS) {
    const m = re.exec(s);
    if (m) return { zone, text: m[0] };
  }
  return null;
}

const NUM = "(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?";
const RANGE = new RegExp(`(?<![\\d:.])${NUM}\\s*(?:-|–|—|to|until|till|and|do|až)\\s*${NUM}(?![\\d])`, "gi");
const HOURS_CUE = /\b(?:core|overlap|working|office|business|team|support|shift|schedule|availab\w+|between|from|hours?|pracovní|pevná|jádro|doba|od)\b/i;

function minutesOf(h: string, mi: string | undefined, ap: string | undefined): number | null {
  let hour = Number(h);
  if (hour > 24) return null;
  const m = Number(mi ?? 0);
  if (ap) {
    const pm = ap.toLowerCase().startsWith("p");
    if (hour > 12 || hour === 0) return null;
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  return hour * 60 + m;
}

/** A time range with a zone next to it ("10:00–18:00 CET", "9am to 5pm Eastern", "CET: 10-18"): the team's core hours in that zone. */
export function coreHoursIn(text: string): { zone: string; from: number; to: number; text: string } | null {
  RANGE.lastIndex = 0;
  for (let m = RANGE.exec(text); m; m = RANGE.exec(text)) {
    const [, h1, m1, a1, h2, m2, a2] = m;
    const to0 = minutesOf(h2 as string, m2, a2);
    const from = minutesOf(h1 as string, m1, a1);
    if (from === null || to0 === null) continue;
    // "9-5 EST": the end is in the afternoon.
    const to = to0 <= from && !a2 && Number(h2) <= 12 ? to0 + 720 : to0;
    if (to <= from || to - from > 14 * 60 || to - from < 120) continue;
    const plain = !a1 && !a2 && !m1 && !m2;
    const around = text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 40);
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 32);
    const zone = zoneIn(after) ?? zoneIn(before);
    if (!zone) continue;
    // A bare "9-17" needs words about hours next to it; "2019-2023 CET" is not a day.
    if (plain && !HOURS_CUE.test(around)) continue;
    return { zone: zone.zone, from, to, text: snippet(text, m.index, m[0].length + 20) };
  }
  return null;
}

const ASYNC = /\b(?:async(?:hronous(?:ly)?)?(?:[- ](?:first|work|culture|company|team))?|fully async|no (?:fixed|set|core) (?:working )?hours|no (?:fixed|set) schedule|(?:set|choose|decide) your own (?:working )?(?:hours|schedule)|work (?:any|whatever|whenever) (?:hours|time|you)|(?:any|all) time ?zones?|time ?zone[- ]independent|bez pevné pracovní doby|libovoln\w+ pracovní doba|nezáleží na časov\w+ pásm\w+)\b/i;

/** The team's hours: core hours with a zone, else a zone, else "async" when the posting says there are no fixed hours. */
export function readHours(text: string, place: string): Hours {
  const core = coreHoursIn(text);
  if (core) return { kind: "core", zone: core.zone, from: core.from, to: core.to, source: "posting", text: core.text };
  const near = /(?:time ?zone|timezone|hours|overlap|časov\w+ pásm\w+|pracovní doba|working|based|team|work)/i;
  const lines = text.split(/(?<=[.!?\n])\s+/);
  for (const line of lines) {
    if (ASYNC.test(line)) continue;
    // A zone only counts in a sentence that is about time zones or hours.
    if (!near.test(line)) continue;
    const z = zoneIn(line);
    if (z) return { kind: "zone", zone: z.zone, from: null, to: null, source: "posting", text: z.text };
  }
  const placeZone = /(?:time ?zone|timezone|hours)/i.test(place) ? zoneIn(place) : null;
  if (placeZone) return { kind: "zone", zone: placeZone.zone, from: null, to: null, source: "feed", text: placeZone.text };
  const a = ASYNC.exec(text);
  if (a) return { kind: "async", zone: "", from: null, to: null, source: "posting", text: snippet(text, a.index, a[0].length) };
  return { kind: "", zone: "", from: null, to: null, source: "", text: "" };
}

// ---- pay --------------------------------------------------------------------------------------------------------------

const CUR = "US\\$|CA\\$|A\\$|\\$|€|£|USD|EUR|GBP|CHF|CZK|PLN|CAD|AUD|Kč|zł";
const AMOUNT = "\\d{1,3}(?:[ ,.\\u00a0\\u202f]\\d{3})+|\\d+(?:[.,]\\d+)?";
const BEFORE = new RegExp(`(${CUR})\\s?(${AMOUNT})\\s?(k|K|tis\\.?)?(?:\\s?(?:-|–|—|to|až|and)\\s?(?:${CUR})?\\s?(${AMOUNT})\\s?(k|K|tis\\.?)?)?`, "g");
const AFTER = new RegExp(`(${AMOUNT})\\s?(k|K|tis\\.?)?(?:\\s?(?:-|–|—|to|až)\\s?(${AMOUNT})\\s?(k|K|tis\\.?)?)?\\s?(${CUR})(?![\\p{L}])`, "gu");
const CODE: Record<string, string> = { $: "USD", "US$": "USD", "CA$": "CAD", "A$": "AUD", "€": "EUR", "£": "GBP", Kč: "CZK", zł: "PLN" };
/** Words before a sum that say it is not pay, and words right after it. */
const MONEY_BEFORE = /\b(?:raised|funding|valuation|revenue|arr|series [a-z]|investment|invested|budget of|worth|sales)\b[^.]{0,20}$/i;
const MONEY_AFTER = /^\s*(?:million|billion|bn|m|users|customers|employees)(?![\p{L}])/iu;
const BY_COUNTRY = /\b(?:(?:depends?|depending) on (?:your )?(?:location|country|where you live)|(?:location|geo|country)[- ]based (?:pay|salary|compensation)|geo[- ]?(?:based|graphic)? ?(?:pay|salary|compensation|adjust\w*)|adjusted (?:by|for|to) (?:your )?(?:location|country|region)|cost of living|(?:pay|salary|compensation)\s+(?:varies|differs|depends)\s+(?:by|on|with)\s+(?:your\s+)?(?:location|country|region)|pásmo podle země|podle (?:vaší )?(?:lokality|země))\b/i;
const PERIOD: [RegExp, Pay["period"]][] = [
  [/^\s*(?:\/|per\s+|a\s+|p\.\s?)?(?:hour|hr|h)\b|^\s*\/h\b|^\s*(?:na\s+)?hod(?:inu)?\b|^\s*\/hod/i, "hour"],
  [/^\s*(?:\/|per\s+|a\s+|na\s+)?(?:month|mo|měsíc|měs)\b|^\s*(?:monthly|měsíčně)/i, "month"],
  [/^\s*(?:\/|per\s+|a\s+|na\s+)?(?:year|yr|annum|rok)\b|^\s*(?:annually|yearly|ročně|p\.a\.|pa\b)|^\s*(?:gross )?(?:annual|yearly)/i, "year"],
  [/^\s*(?:\/|per\s+|a\s+)?(?:day|den)\b/i, "day"],
];

function amount(raw: string, k: string | undefined): number {
  let s = raw.replace(/[\s  ]/g, "");
  // "120,000" and "120.000" are thousands; "1.5" and "1,5" are decimals (with k: 1.5k).
  if (/^\d{1,3}([,.]\d{3})+$/.test(s)) s = s.replace(/[,.]/g, "");
  else s = s.replace(",", ".");
  const n = Number(s);
  return k ? Math.round(n * 1000) : Math.round(n);
}

type Found = { min: number; max: number | null; currency: string; at: number; len: number };

const CURRENCY_WORDS = /[$€£]|Kč|CZK|EUR|USD|GBP|CHF|PLN|CAD|AUD|zł/;

function payIn(text: string): Found | null {
  if (!CURRENCY_WORDS.test(text)) return null;
  const hits: Found[] = [];
  BEFORE.lastIndex = 0;
  for (let m = BEFORE.exec(text); m; m = BEFORE.exec(text)) {
    const [whole, cur, a, ka, b, kb] = m;
    const lo0 = amount(a as string, ka);
    let lo = lo0;
    const hi = b ? amount(b, kb) : null;
    // "€110–140k": the k at the end is for both numbers.
    if (hi !== null && kb && !ka && lo0 < 1000 && lo0 < hi / 100) lo = lo0 * 1000;
    hits.push({ min: lo, max: hi, currency: CODE[cur as string] ?? (cur as string), at: m.index, len: whole.length });
  }
  AFTER.lastIndex = 0;
  for (let m = AFTER.exec(text); m; m = AFTER.exec(text)) {
    const [whole, a, ka, b, kb, cur] = m;
    const lo0 = amount(a as string, ka);
    let lo = lo0;
    const hi = b ? amount(b, kb) : null;
    if (hi !== null && kb && !ka && lo0 < 1000 && lo0 < hi / 100) lo = lo0 * 1000;
    hits.push({ min: lo, max: hi, currency: CODE[cur as string] ?? (cur as string), at: m.index, len: whole.length });
  }
  hits.sort((x, y) => x.at - y.at);
  for (const h of hits) {
    const after = text.slice(h.at + h.len, h.at + h.len + 24);
    const period = PERIOD.find(([re]) => re.test(after))?.[1] ?? "";
    if (MONEY_BEFORE.test(text.slice(Math.max(0, h.at - 40), h.at)) || MONEY_AFTER.test(after)) continue;
    const top = h.max ?? h.min;
    const ok = period === "hour" ? top >= 8 && top <= 2000 : period === "day" ? top >= 50 && top <= 20000 : top >= 1000;
    if (!ok || h.min <= 0) continue;
    if (h.max !== null && h.max < h.min) continue;
    return h;
  }
  return null;
}

export function readPay(text: string): Pay {
  const byCountry = BY_COUNTRY.test(text);
  const f = payIn(text);
  if (!f) return { min: null, max: null, currency: "", period: "", byCountry, source: byCountry ? "posting" : "", text: byCountry ? (BY_COUNTRY.exec(text)?.[0] ?? "") : "" };
  const after = text.slice(f.at + f.len, f.at + f.len + 24);
  const period = PERIOD.find(([re]) => re.test(after))?.[1] ?? "";
  // "up to $150k" has only a top; "from 5000 EUR" only a bottom.
  const before = text.slice(Math.max(0, f.at - 12), f.at);
  const upTo = f.max === null && /\b(?:up to|až do|do)\s*$/i.test(before);
  return { min: upTo ? null : f.min, max: upTo ? f.min : f.max, currency: f.currency, period, byCountry, source: "posting", text: snippet(text, f.at, f.len) };
}

// ---- travel -----------------------------------------------------------------------------------------------------------

const WORDS: Record<string, number> = { one: 1, once: 1, jednou: 1, two: 2, twice: 2, dvakrát: 2, three: 3, four: 4, quarterly: 4, čtvrtletně: 4, five: 5, six: 6, jeden: 1, dva: 2, dvě: 2, tři: 3, čtyři: 4 };
const TRAVEL_THING = "(?:team\\s+|company\\s+)?(?:meet-?ups?|meetings?|retreats?|offsites?|off-sites?|get-?togethers?|weeks?|trips?|summits?|gatherings?|setkání|srazy?|výjezd\\w*)";
const TRAVEL_A = new RegExp(`\\b(\\d{1,2}|one|two|three|four|five|six|jeden|dva|dvě|tři|čtyři)\\s+(?:in[- ]person\\s+|annual\\s+|company\\s+|team\\s+)?${TRAVEL_THING}(?:\\s+(?:in[- ]person|together))?\\s+(?:a|per|each|every|ročně|za)\\s*(?:year|annum|rok)?`, "i");
const TRAVEL_B = new RegExp(`\\b(once|twice|quarterly|jednou|dvakrát|čtvrtletně)\\s+(?:a|per|each|every)?\\s*(?:year|annually|ročně)?[^.]{0,50}\\b${TRAVEL_THING}|\\b${TRAVEL_THING}[^.]{0,30}\\b(once|twice|quarterly|jednou|dvakrát)\\s*(?:a|per|each|every)?\\s*(?:year|annually|ročně)`, "i");
const NO_TRAVEL = /\b(?:no travel(?: required)?|travel is not required|žádné cestování|bez cestování)\b/i;
const TRAVEL_PCT = /\btravel(?:ling|ing)?\s+(?:up to\s+)?(\d{1,2})\s*%/i;

export function readTravel(text: string): Travel {
  const a = TRAVEL_A.exec(text);
  if (a) return { count: WORDS[(a[1] as string).toLowerCase()] ?? Number(a[1]), source: "posting", text: snippet(text, a.index, a[0].length) };
  const b = TRAVEL_B.exec(text);
  if (b) {
    const w = (b[1] ?? b[2] ?? "").toLowerCase();
    return { count: WORDS[w] ?? null, source: "posting", text: snippet(text, b.index, b[0].length) };
  }
  const n = NO_TRAVEL.exec(text);
  if (n) return { count: 0, source: "posting", text: n[0] };
  const p = TRAVEL_PCT.exec(text);
  if (p) return { count: null, source: "posting", text: snippet(text, p.index, p[0].length) };
  return { count: null, source: "", text: "" };
}

// ---- kind of remote and extras ----------------------------------------------------------------------------------------

const WHOLE = /\b(?:remote[- ]first|fully remote company|100\s*%\s*remote(?: company| team)?|(?:we are|we're|is)\s+(?:a\s+)?(?:fully\s+|completely\s+|all[- ])?(?:remote|distributed)(?:[- ]first)?\s+(?:company|team|organi[sz]ation)|all[- ]remote|fully distributed|distributed company|celofiremně remote|jsme (?:plně )?remote)/i;
const ALLOWED = /\b(?:remote (?:option|possible|friendly|allowed)|remote[- ]friendly|possible to work remotely|can work remotely|option to work (?:remotely|from home)|remote work is possible|možnost (?:práce )?(?:na dálku|z domova|remote)|home[- ]?office (?:je )?možn\w+)\b/i;

export function readKind(text: string, companyAllRemote: boolean | null): Facts["kind"] {
  const w = WHOLE.test(text);
  if (w) return { value: "whole", source: "posting" };
  if (ALLOWED.test(text)) return { value: "allowed", source: "posting" };
  if (companyAllRemote === true) return { value: "whole", source: "company" };
  if (companyAllRemote === false) return { value: "allowed", source: "company" };
  return { value: "", source: "" };
}

const EXTRAS: [Extra["kind"], RegExp][] = [
  ["home office", /\b(?:home[- ]?office|work[- ]from[- ]home|wfh|remote work)\s+(?:budget|stipend|allowance|setup budget|set-?up)|\b(?:budget|stipend|allowance)\s+for\s+(?:your\s+)?(?:home[- ]?office|remote (?:work|setup))|\bpříspěvek\s+na\s+home[- ]?office/i],
  ["equipment", /\b(?:equipment|hardware|laptop|macbook|computer|monitor)\s+(?:budget|allowance|stipend|of your choice|provided)|\b(?:we|company)\s+(?:provide|supply|ship|give)s?\s+(?:you\s+)?(?:a\s+|with\s+)?(?:laptop|macbook|equipment|hardware|computer)|\bnotebook\s+(?:a|od)\b|\bvybavení\b/i],
  ["coworking", /\b(?:co-?working|shared office|office space)\s+(?:space\s+)?(?:budget|allowance|stipend|membership|available|access)|\b(?:budget|stipend|allowance)\s+for\s+(?:a\s+)?(?:co-?working|shared office)|\bco-?working\b/i],
  ["language", /\b(?:english|czech|german|spanish|french|portuguese|polish|slovak)\s+(?:is\s+)?(?:our\s+)?(?:the\s+)?(?:working|company|team|business)\s+language|\bworking language\s+(?:is\s+)?(?:english|czech|german|spanish|french|portuguese|polish|slovak)|\b(?:communicat\w+|work)\s+(?:in|fluently in)\s+(?:english|czech|german)\b|\bpracovní jazyk\w*\s+(?:je\s+)?(?:angličtin|čeština|němčin)\w*|\bkomunikace\s+(?:v|ve)\s+(?:angličtině|češtině|němčině)/i],
];

export function readExtras(text: string): Extra[] {
  const out: Extra[] = [];
  for (const [kind, re] of EXTRAS) {
    const m = re.exec(text);
    if (m) out.push({ kind, text: snippet(text, m.index, m[0].length), source: "posting" });
  }
  return out;
}

/** All the facts of one posting. */
export function readFacts(i: FactsInput): Facts {
  return {
    area: readArea(i),
    contract: readContract(i.text),
    hours: readHours(`${i.title}. ${i.text}`, i.place),
    pay: readPay(i.text),
    travel: readTravel(i.text),
    kind: readKind(`${i.title}. ${i.place}. ${i.text}`, i.companyAllRemote),
    extras: readExtras(i.text),
  };
}
