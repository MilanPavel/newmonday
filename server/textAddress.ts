import { countryCode, fold, gazetteer } from "./feeds/places.ts";
import { isStreetPart } from "./placing.ts";

/**
 * What a posting says about where it is, read by code. Conservative on purpose: a street and a number is taken only after a word
 * that says "this is the address" ("Address:", "Office:", "Location:", "Adresa:", "Standort:", "we are located at"), and only when the
 * text names exactly one such address. Anything else is not an address and the posting stays city-only.
 */
export type TextPlace = { address: string; district: string };

const CUE = "address|office address|office|location|workplace|place of work|adresa|místo výkonu práce|misto vykonu prace|místo práce|sídlo|kancelář|adresse|standort|arbeitsort|büro|bureau|dirección|indirizzo";
const LABELLED = new RegExp(`(?:^|\\n|[•*·▪-]\\s*)\\s*(?:${CUE})\\s*[:–-]\\s*([^\\n]{4,200})`, "giu");
const PHRASED = /(?:we are located (?:at|on|in)|our office is (?:at|on|in)|office located (?:at|on)|se nachází na adrese|sídlíme na adrese|sídlo máme na adrese|you will work (?:at|on))\s+([^\n.]{4,150})/giu;
const DISTRICT_LABEL = /(?:^|\n|[•*·▪-]\s*)\s*(?:district|city district|neighbou?rhood|městská část|čtvrť|stadtteil|bezirk)\s*[:–-]\s*([^\n,;|]{3,40})/giu;

// A word that is a way of working or a country, never a district.
const NOT_DISTRICT = /^(remote|hybrid|on-?site|in-?office|office|home|europe|emea|eu|global|worldwide|anywhere|flexible|various|multiple|n\/a|tbd|other|czechia|czech republic|slovakia|germany|poland|austria|hungary)$/i;

/** The first piece of a labelled value: up to " | ", "•" or ";", without a trailing remark in brackets. */
const clip = (v: string): string =>
  v
    .split(/\s+[|•]\s+|;/)[0]!
    .replace(/\s*\(.*$/, "")
    .replace(/[.\s]+$/, "")
    .trim();

/** The value ("Šumavská 15, 602 00 Brno") when one of its comma parts is a street and a number; else "". */
function streetValue(value: string): string {
  const v = clip(value);
  if (!v || v.length > 160) return "";
  return v.split(",").some(isStreetPart) ? v : "";
}

/** A district name: a capitalised name of one to three words that is no city, no country and no working mode. */
export function districtName(part: string): string {
  const t = part.trim().replace(/^[-–]\s*/, "");
  if (!/^\p{Lu}[\p{L}.'’-]*(?: \p{L}[\p{L}.'’-]*){0,2}$/u.test(t) || t.length < 3 || t.length > 40) return "";
  if (NOT_DISTRICT.test(t) || countryCode(t) || gazetteer().has(fold(t))) return "";
  return t;
}

/** The address (and the district) a posting's text names, or empty strings. */
export function addressInText(text: string): TextPlace {
  const body = text.slice(0, 20_000);
  const found = new Set<string>();
  for (const re of [LABELLED, PHRASED]) {
    for (const m of body.matchAll(re)) {
      const s = streetValue(m[1] ?? "");
      if (s) found.add(s.slice(0, 200));
    }
  }
  const districts = new Set<string>();
  for (const m of body.matchAll(DISTRICT_LABEL)) {
    const d = districtName(m[1] ?? "");
    if (d) districts.add(d);
  }
  // Two different addresses are two offices: none is taken. One district only.
  const addresses = [...found];
  return { address: addresses.length === 1 ? (addresses[0] as string) : "", district: districts.size === 1 ? ([...districts][0] as string) : "" };
}

/**
 * The district in a place field "Brno - Královo Pole" or "Prague, Karlín": the part after a city the gazetteer knows, when that part
 * is a district name. "Prague, Czechia" and "Brno, Remote" give nothing.
 */
export function districtInPlace(raw: string): string {
  const entries = raw
    .split(/[;|\n]/)
    .map((e) => e.trim())
    .filter(Boolean);
  if (entries.length !== 1) return "";
  const parts = entries[0]!.split(/\s*,\s*|\s+[-–]\s+/);
  if (parts.length !== 2 || !gazetteer().has(fold(parts[0]!.trim()))) return "";
  return districtName(parts[1]!);
}
