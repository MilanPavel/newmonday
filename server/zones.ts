/**
 * Time zones, on the platform's own data (Intl): daylight saving comes with the zone name, never from a fixed offset.
 * A day is a calendar date in one zone; a moment is a number of milliseconds.
 */

const formats = new Map<string, Intl.DateTimeFormat>();
const format = (zone: string): Intl.DateTimeFormat => {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    formats.set(zone, f);
  }
  return f;
};

/** True when the platform knows the zone ("Europe/Prague", "Etc/GMT-2", "UTC"). */
export function isZone(zone: string): boolean {
  if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+\-/]{1,40}$/.test(zone)) return false;
  try {
    format(zone);
    return true;
  } catch {
    return false;
  }
}

type Parts = { y: number; m: number; d: number; h: number; mi: number; s: number; weekday: number };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function partsOf(zone: string, at: number): Parts {
  const p: Record<string, string> = {};
  for (const x of format(zone).formatToParts(new Date(at))) p[x.type] = x.value;
  return { y: Number(p["year"]), m: Number(p["month"]), d: Number(p["day"]), h: Number(p["hour"]) % 24, mi: Number(p["minute"]), s: Number(p["second"]), weekday: WEEKDAYS.indexOf(p["weekday"] ?? "") };
}

/** The zone's offset from UTC at a moment, in minutes (daylight saving included). */
export function offsetMinutes(zone: string, at: number): number {
  const p = partsOf(zone, at);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(at / 1000) * 1000) / 60000);
}

export type Day = { y: number; m: number; d: number };

/** The calendar day (and weekday, 0 = Sunday) a moment falls on in a zone. */
export const dayOf = (zone: string, at: number): Day & { weekday: number } => {
  const p = partsOf(zone, at);
  return { y: p.y, m: p.m, d: p.d, weekday: p.weekday };
};

/** The moment it is `minutes` after midnight of `day` on the clocks of `zone`. `minutes` may be negative or past 1440. A time that does not exist (the hour skipped in spring) is read with the offset before the change. */
export function momentOf(day: Day, minutes: number, zone: string): number {
  const guess = Date.UTC(day.y, day.m - 1, day.d, 0, 0) + minutes * 60000;
  const first = offsetMinutes(zone, guess);
  const t = guess - first * 60000;
  const second = offsetMinutes(zone, t);
  return second === first ? t : guess - second * 60000;
}

/** The day after (or before, with a negative n) `day`. */
export function addDays(day: Day, n: number): Day {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** The working day to measure on: today in the zone, or the Monday after when today is a weekend. */
export function workDay(zone: string, now: number): Day {
  const t = dayOf(zone, now);
  const skip = t.weekday === 6 ? 2 : t.weekday === 0 ? 1 : 0;
  return addDays(t, skip);
}

// ---- the zone of a home -----------------------------------------------------------------------------------------------

/** One zone for the countries that have one (or one that matters); the countries with several are in MANY. */
const ONE: Record<string, string> = {
  CZ: "Europe/Prague", SK: "Europe/Bratislava", DE: "Europe/Berlin", AT: "Europe/Vienna", CH: "Europe/Zurich", PL: "Europe/Warsaw", HU: "Europe/Budapest", FR: "Europe/Paris",
  ES: "Europe/Madrid", IT: "Europe/Rome", NL: "Europe/Amsterdam", BE: "Europe/Brussels", LU: "Europe/Luxembourg", DK: "Europe/Copenhagen", SE: "Europe/Stockholm", NO: "Europe/Oslo",
  FI: "Europe/Helsinki", EE: "Europe/Tallinn", LV: "Europe/Riga", LT: "Europe/Vilnius", GB: "Europe/London", IE: "Europe/Dublin", PT: "Europe/Lisbon", GR: "Europe/Athens",
  BG: "Europe/Sofia", RO: "Europe/Bucharest", HR: "Europe/Zagreb", SI: "Europe/Ljubljana", RS: "Europe/Belgrade", BA: "Europe/Sarajevo", ME: "Europe/Podgorica", MK: "Europe/Skopje",
  AL: "Europe/Tirane", MD: "Europe/Chisinau", UA: "Europe/Kyiv", TR: "Europe/Istanbul", CY: "Asia/Nicosia", MT: "Europe/Malta", IS: "Atlantic/Reykjavik", LI: "Europe/Vaduz",
  IL: "Asia/Jerusalem", AE: "Asia/Dubai", SA: "Asia/Riyadh", QA: "Asia/Qatar", EG: "Africa/Cairo", ZA: "Africa/Johannesburg", NG: "Africa/Lagos", KE: "Africa/Nairobi",
  IN: "Asia/Kolkata", PK: "Asia/Karachi", TH: "Asia/Bangkok", VN: "Asia/Ho_Chi_Minh", MY: "Asia/Kuala_Lumpur", SG: "Asia/Singapore", PH: "Asia/Manila", HK: "Asia/Hong_Kong",
  TW: "Asia/Taipei", CN: "Asia/Shanghai", JP: "Asia/Tokyo", KR: "Asia/Seoul", NZ: "Pacific/Auckland", GE: "Asia/Tbilisi", AM: "Asia/Yerevan", CO: "America/Bogota",
  PE: "America/Lima", CR: "America/Costa_Rica", UY: "America/Montevideo", AR: "America/Argentina/Buenos_Aires", CL: "America/Santiago",
};

/** Countries that span zones: the zones with the longitude each begins at, from the east; a point takes the first zone whose longitude it is at or east of. */
const MANY: Record<string, [string, number][]> = {
  US: [["America/New_York", -87], ["America/Chicago", -101], ["America/Denver", -115], ["America/Los_Angeles", -141], ["Pacific/Honolulu", -999]],
  CA: [["America/Halifax", -64], ["America/Toronto", -87], ["America/Winnipeg", -102], ["America/Edmonton", -115], ["America/Vancouver", -999]],
  AU: [["Australia/Sydney", 141], ["Australia/Adelaide", 129], ["Australia/Perth", -999]],
  BR: [["America/Sao_Paulo", -53], ["America/Manaus", -999]],
  MX: [["America/Mexico_City", -105], ["America/Tijuana", -999]],
  RU: [["Asia/Vladivostok", 130], ["Asia/Novosibirsk", 85], ["Asia/Yekaterinburg", 60], ["Europe/Moscow", -999]],
  ID: [["Asia/Jayapura", 135], ["Asia/Makassar", 114], ["Asia/Jakarta", -999]],
};

/**
 * The time zone of a home: from its country, and for a country with several zones from its longitude (the first zone of the country
 * when the longitude is not known). UTC when the country is not known: a guess that the page shows as a guess, and the person can set their own.
 */
export function zoneOfHome(cc: string, lon: number | null): string {
  const one = ONE[cc];
  if (one) return one;
  const many = MANY[cc];
  if (!many) return "UTC";
  if (lon === null) return (many[0] as [string, number])[0];
  return (many.find(([, from]) => lon >= from) ?? (many[many.length - 1] as [string, number]))[0];
}
