/**
 * Takes the contact details out of a CV before its text goes to golem: no email address, phone
 * number or street address leaves the app. The workflows get what they need to score and write,
 * not what says where to find the person.
 *
 * It is a filter on text, not a promise about every layout: it knows emails, links, phone numbers
 * of nine or more digits (seven with a leading plus), a street with a house number and a post
 * code with its town. The town the person lives in stays: the profile needs it.
 */

export const REMOVED = "[removed]";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
const PROFILE = /\b(?:[a-z]{2,3}\.)?(?:linkedin|github|xing|facebook|instagram|twitter)\.com\/\S*/gi;
const PHONE = /(?<![\w/])\+?\(?\d[\d ()./-]{5,}\d(?![\w/])/g;
const YEARS = /^(?:19|20)\d{2}\s*[-–./]\s*(?:19|20)\d{2}$/;

const STREET_WORD = "(?:[Ss]treet|St\\.|[Rr]oad|Rd\\.|[Aa]venue|Ave\\.|[Ll]ane|[Dd]rive|[Uu]lice|[Uu]l\\.|[Nn]áměstí|[Nn]ám\\.)";
const NAME = "\\p{Lu}[\\p{L}.'-]{1,30}(?:\\s\\p{Lu}[\\p{L}.'-]{1,30})?";
/** "Main Street 12", "12 Main Street". */
const STREET_WORDED = [
  new RegExp(`\\b${NAME}\\s${STREET_WORD}\\s*\\d{1,4}(?:/\\d{1,4})?[a-z]?\\b`, "gu"),
  new RegExp(`\\b\\d{1,4}\\s${NAME}\\s${STREET_WORD}(?![\\p{L}])`, "gu"),
];
/** "Hlavní 12", "Dlouhá 7/3", "Bahnhofstrasse 4": a street name ending as streets do, then a number. */
const STREET_ENDING =
  /\b\p{Lu}[\p{L}'-]*(?:ská|ský|ova|ová|á|ý|é|ní|ice|strasse|straße|gasse|platz|weg|allee)\s+\d{1,4}(?:\/\d{1,4})?[a-z]?\b/gu;
/** "602 00 Brno": a Czech post code and its town. */
const POST_CODE = /\b\d{3}\s\d{2}\s+\p{Lu}[\p{L}-]+(?:\s\p{Lu}[\p{L}-]+)?/gu;
const LABELLED = /^[ \t]*(?:address|adresa|anschrift|home address|bydliště)[ \t]*:.*$/gim;

export function stripContacts(text: string): string {
  let out = text.replace(LABELLED, REMOVED).replace(EMAIL, REMOVED).replace(PROFILE, REMOVED).replace(LINK, REMOVED);
  out = out.replace(PHONE, (found) => (isPhone(found) ? REMOVED : found));
  for (const street of [...STREET_WORDED, STREET_ENDING, POST_CODE]) out = out.replace(street, REMOVED);
  return out;
}

function isPhone(found: string): boolean {
  if (YEARS.test(found.trim())) return false;
  const digits = found.replace(/\D/g, "").length;
  return found.trimStart().startsWith("+") ? digits >= 7 : digits >= 9;
}
