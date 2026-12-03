/**
 * The honest numbers of the employer search (22.32.2): how many are waiting, how fast the search really goes, and about how long the rest takes at that pace.
 * Pure functions; `employersView` reads the days from the database.
 */

/** The pace in companies a day: the mean of the finished days that had any tries (the last seven), else today's count once it is large enough to mean something. */
export function paceFrom(finishedDays: number[], today: number): number | null {
  const days = finishedDays.filter((n) => n > 0).slice(0, 7);
  if (days.length) return Math.max(1, Math.round(days.reduce((a, b) => a + b, 0) / days.length));
  return today >= 20 ? today : null;
}

/** "about 3 days", "about 6 weeks", "about 4 months". */
export function spanWords(days: number): string {
  if (days <= 1) return "about a day";
  if (days < 14) return `about ${days} days`;
  if (days < 60) return `about ${Math.round(days / 7)} weeks`;
  return `about ${Math.round(days / 30)} months`;
}

/** The sentence under the numbers, in plain words. */
export function leftWords(waiting: number, perDay: number | null): string {
  if (waiting <= 0) return "Nothing is waiting.";
  if (perDay === null) return "Not enough tries yet to say how long the rest takes.";
  return `At about ${perDay} a day, the rest takes ${spanWords(Math.ceil(waiting / perDay))}.`;
}
