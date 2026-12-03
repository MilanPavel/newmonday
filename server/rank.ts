/**
 * The order candidate employers are looked up in (22.32.2). It comes from signs that the employer hires where the person is, or can hire the person
 * from afar, not from a flat tier: thousands of candidates used to share one value and waited in the order they were found.
 * A pure function, no database: `gather` collects the signs, `rankOf` turns them into a number, Ties are broken in SQL by `nextCandidate` (found first, then name, then key), so the order is the same every time.
 */

export type Signs = {
  /** An office or a posting within the person's radius. */
  near: boolean;
  /** An office or a posting in the home country. */
  home: boolean;
  /** A fully remote posting whose hiring area includes the home country (worldwide, the home region, or the country itself). */
  remoteHome: boolean;
  /** An office in a city the person looked at on the map. */
  viewed: boolean;
  /** How many different sources name the company (OpenStreetMap, each job site). */
  sources: number;
  /** A posting of the company has a title that fits the person's roles. */
  fit: boolean;
  /** Open postings of the company seen so far. */
  postings: number;
  /** How well an office's kind fits ("it" best), 0 best, or null when no office is known. */
  officeKind: number | null;
};

export const NO_SIGNS: Signs = { near: false, home: false, remoteHome: false, viewed: false, sources: 1, fit: false, postings: 0, officeKind: null };

export const RANK = { near: 100, home: 80, remoteHome: 75, viewed: 40, other: 10, fit: 30, perExtraSource: 10, maxExtraSources: 2, perPosting: 1, maxPostings: 5, officeKindMax: 8 } as const;

/** The best place sign counts in full; every other sign adds a little, so a company with a posting at home and one remote ranks above one with only one of them. */
export function rankOf(s: Signs): number {
  const place = s.near ? RANK.near : s.home ? RANK.home : s.remoteHome ? RANK.remoteHome : s.viewed ? RANK.viewed : RANK.other;
  const second = (s.near || s.home) && s.remoteHome ? 5 : 0;
  const sources = Math.min(Math.max(s.sources - 1, 0), RANK.maxExtraSources) * RANK.perExtraSource;
  const kind = s.officeKind === null ? 0 : Math.max(0, RANK.officeKindMax - 2 * s.officeKind);
  return place + second + (s.fit ? RANK.fit : 0) + sources + Math.min(s.postings, RANK.maxPostings) * RANK.perPosting + kind;
}
