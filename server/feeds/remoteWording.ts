/**
 * What "remote" means here: fully remote. A posting that asks for days in an office (hybrid) is on-site, and the place it names is where it is.
 * Everything below is patterns over text; no model is asked.
 *
 * Two kinds of text are read differently. A short label (the place text and the title) is read for a bare word: "Hybrid", "Berlin (hybrid)".
 * A posting's description is long, so only a phrase that says how many days in the office counts: "hybrid cloud" in it says nothing.
 */

/** Words in a title that follow "hybrid" and say it is not about where you work. */
const HYBRID_NOT_WORK = "cloud|apps?|mobile|search|ai|ml|multi|infrastructure|data|network|integration|quantum|models?|vehicles?|cars?|engines?|power|energy|materials?|systems?|environments?|transformers?|rag|retrieval";

/** A place text or a title that says the job is not fully remote. Each one is one kind of wording. */
export const HYBRID_LABEL: RegExp[] = [
  new RegExp(`\\bhybrid(?!\\s+(?:${HYBRID_NOT_WORK})\\b)`, "i"), // "Hybrid", "Hybrid - Brno", "hybrid remote"
  /\bhybridn/i, // "hybridní", "hybridně"
  /\b(?:part(?:ly|ially)?|částečně|zčásti)[ -]remote\b/i, // "partly remote"
  /\b(?:remote|home[- ]?office)\s*(?:\+|&|and|and\/or|\/)\s*(?:some\s+)?(?:office|on-?site|in-?office)\s+days?\b/i, // "remote + office days"
  /\b(?:\d|one|two|three|four)\s*days?\s*(?:a|per|\/|in the|in|at the|at)\s*(?:week|wk|office)\b/i, // "3 days in office", "2 days/week"
  /\b(?:in[- ]?office|on-?site)\s*(?:\d|one|two|three|four)\s*days?\b/i, // "in-office 3 days"
  /\b(?:\d|jeden|dva|dvě|tři|čtyři)\s*dn(?:y|ů|i|í|ů)\s*(?:v\s+týdnu\s*)?(?:v|z)\s*kancelář/i, // "2 dny v kanceláři"
  /\b(?:\d|jeden|dva|dvě|tři|čtyři)\s*dn(?:y|ů|i|í)\s*(?:v\s+týdnu\s*)?home[- ]?office\b/i, // "2 dny home office"
  /\bhome[- ]?office\s*(?:\d|jeden|dva|dvě|tři|čtyři)\s*dn(?:y|ů|i|í)\b/i, // "home office 2 dny v týdnu"
];

/** Phrases in a description that ask for days in an office. */
export const OFFICE_DAYS: RegExp[] = [
  /\b(?:\d|one|two|three|four|five)\s*(?:-|to\s*\d\s*)?days?\s+(?:a|per|each|every|in a)\s+week\s+(?:in|at|from)\s+(?:the\s+|our\s+)?(?:\w+\s+)?office/i, // "3 days a week in the office"
  /\b(?:\d|one|two|three|four)\s*days?\s+(?:in|at)\s+(?:the|our)\s+(?:\w+\s+)?office/i, // "2 days in the office"
  /\b(?:in|at)\s+(?:the|our)\s+(?:\w+\s+)?office\s+(?:\w+\s+){0,2}(?:\d|one|two|three|four)\s+days?\s+(?:a|per|each|every)\s+week/i, // "in the office at least 3 days a week"
  /\b(?:\d|one|two|three|four)\s*days?\s+(?:a|per|each|every)\s+week\s+(?:on-?site|onsite|in-?office|in-?person)/i, // "2 days a week on-site"
  /\b(?:hybrid|office[- ]based)\s+(?:role|position|job|work(?:ing)?|model|set-?up|schedule|arrangement|policy|environment|basis)\b/i, // "this is a hybrid role"
  /\b(?:this|the|our)\s+(?:role|position|job|team)\s+is\s+(?:a\s+)?(?:hybrid|office[- ]based|on-?site)/i, // "the role is hybrid"
  /\bhybrid[- ]remote\b|\bremote[- ]hybrid\b/i,
  /\breturn[- ]to[- ]office\b/i,
  /\b(?:required|expected|need|needed|must)\s+(?:to\s+)?(?:be|work|come)\s+(?:in|into|from)\s+(?:the|our)\s+(?:\w+\s+)?office\b/i, // "expected to be in the office"
  /\bhybridní\b|\bhybridně\b/i,
  /\b(?:\d|jeden|dva|dvě|tři|čtyři)\s+dn(?:y|ů|i|í)\s+(?:v\s+týdnu\s+)?(?:v|z)\s+kancelář/i, // "3 dny v týdnu v kanceláři"
  /\b(?:\d|jeden|dva|dvě|tři|čtyři)\s+dn(?:y|ů|i|í)\s+(?:v\s+týdnu\s+)?home[- ]?office\b|\bhome[- ]?office\s+(?:\d|jeden|dva|dvě|tři|čtyři)\s+dn(?:y|ů|i|í)\b/i, // "2 dny v týdnu home office"
  /\bčástečn\w*\s+(?:remote|home[- ]?office|z\s+domova)\b|\bpřítomnost\s+v\s+kancelář/i, // "částečně remote", "přítomnost v kanceláři"
  /\bdocházení\s+do\s+kancelář/i, // "docházení do kanceláře"
];

const OPTIONAL = /\b(?:optional|voluntar\w*|if you (?:want|like|wish|prefer)|when you (?:want|like|wish)|should you|volitel\w*|dobrovoln\w*|nepovinn\w*|pokud (?:chcete|budete chtít))\b/i;
const NEGATION = /\b(?:no|not|never|without|zero|ne|bez)\b[^.;\n]{0,30}$/i;

/** Does the description ask for office days? A match next to "optional", "if you want" or a "no" does not. */
export function officeDaysIn(text: string): boolean {
  for (const re of OFFICE_DAYS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(text); m; m = g.exec(text)) {
      const around = text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
      if (OPTIONAL.test(around)) continue;
      if (NEGATION.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
      return true;
    }
  }
  return false;
}

/** Does a place text or a title say the job is not fully remote? */
export const hybridLabel = (label: string): boolean => HYBRID_LABEL.some((re) => re.test(label));

/** A posting that says it is fully remote in its label ("Fully remote", "100% remote") is not turned hybrid by a description's office phrase. */
const FULLY = /\b(?:fully|100\s*%|totally|completely|100% )[- ]?remote\b|\bremote[- ]first\b|\bplně\s+remote\b|\b100\s*%\s*(?:remote|z domova)/i;

/**
 * True when the posting asks for days in an office: its label (place text and title) says hybrid, or its description names office days
 * and its label does not say "fully remote". Not read: the company's other postings, a map.
 */
export function asksForOffice(label: string, text: string): boolean {
  if (hybridLabel(label)) return true;
  if (!text) return false;
  return !FULLY.test(label) && officeDaysIn(text);
}

/** Wording in a place text that says the job can be done from home. A bare "home office" is not in it: in many ads it is one day a week. */
export const FULL_REMOTE_WORDING = /\b(?:remote(?:ly)?|anywhere|work from home|wfh|distributed|home[- ]?based|worldwide|telecommut\w*)\b|\b(?:us|uk|usa) only\b|z domova|na dálku|vzdáleně|vzdálená práce/i;

/** A title that says "remote" in a form that is not the name of a field ("Remote Sensing"): "(Remote)", "- Remote", "Remote -", "fully remote". */
const TITLE_REMOTE = /\((?:fully\s+)?remote[^)]*\)|\[(?:fully\s+)?remote[^\]]*\]|[-–|,]\s*(?:fully\s+)?remote\b(?!\s+sensing)|\b(?:fully|100\s*%)\s+remote\b|\bremote\s*[-–|]\s/i;

/** True when the label (place text, then title) says the job is remote, in the narrow forms that are safe to read. */
export const remoteLabel = (place: string, title: string): boolean => FULL_REMOTE_WORDING.test(place) || TITLE_REMOTE.test(title);

/**
 * The `remote` flag a posting is stored with: true is fully remote, false is on-site (a feed said so, or it asks for office days),
 * null is not known. A feed's own "remote" stands unless the posting asks for office days. Wording fills a null only when the
 * place text names no city: "Remote or Berlin" stays not known, so it keeps its place on the map and the remote reading of its class.
 */
export function settleRemote(a: { flag: boolean | null; place: string; title: string; text: string; hasCity: boolean }): boolean | null {
  if (asksForOffice(`${a.place} ${a.title}`, a.text)) return false;
  if (a.flag !== null) return a.flag;
  return remoteLabel(a.place, a.title) && !a.hasCity ? true : null;
}
