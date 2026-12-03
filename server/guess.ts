import type { Database } from "bun:sqlite";
import { COMPANY_FEEDS } from "./feeds/types.ts";
import type { CompanyFeed } from "./resolver.ts";

/**
 * Guessing a company's board from its name (22.32.2): which (system, id) pairs to ask, in which order, and which not to ask at all.
 *
 * Before, every id was tried on one system before the next system began, one request every two seconds: about 28 requests, a minute and more, for a company
 * that has no board. Now the guesses go in rounds, one id (the most likely) on every system at once, then the next id. The sites differ, so the requests of a round
 * go side by side under the per-site pace (pace.ts); the first round with a confident hit ends the search, and the likeliest system wins a tie.
 */

/** What a system accepts as a board id: an id that cannot be one is never asked. */
const ACCEPTS: Record<CompanyFeed, RegExp> = {
  greenhouse: /^[a-z0-9][a-z0-9_-]{1,60}$/i,
  lever: /^[a-z0-9][a-z0-9_-]{1,60}$/i,
  // Ashby ids can be a domain.
  ashby: /^[a-z0-9][a-z0-9._-]{1,80}$/i,
  smartrecruiters: /^[a-z0-9][a-z0-9_-]{1,60}$/i,
  workable: /^[a-z0-9][a-z0-9-]{1,60}$/i,
  // The id is a sub-domain: letters, digits and hyphens only.
  personio: /^[a-z0-9][a-z0-9-]{1,60}$/i,
};

export const canBeBoardId = (feed: CompanyFeed, slug: string): boolean => ACCEPTS[feed].test(slug) && !slug.endsWith("-");

/** The order for a tie when nothing is known yet. */
const PRIOR: CompanyFeed[] = ["greenhouse", "ashby", "lever", "smartrecruiters", "workable", "personio"];

/** The systems by how many boards the app already knows on each (followed companies, boards found), most first; unknown ones keep the default order. */
export function likelySystems(db: Database): CompanyFeed[] {
  const n = new Map<string, number>();
  const add = (sql: string): void => {
    for (const r of db.query(sql).all() as { feed: string; n: number }[]) n.set(r.feed, (n.get(r.feed) ?? 0) + r.n);
  };
  add("SELECT feed, COUNT(*) AS n FROM companies GROUP BY feed");
  add("SELECT feed, COUNT(*) AS n FROM board_probes WHERE found = 1 GROUP BY feed");
  return [...(COMPANY_FEEDS as CompanyFeed[])].sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0) || PRIOR.indexOf(a) - PRIOR.indexOf(b));
}

export type Guess = { feed: CompanyFeed; slug: string };

/**
 * The rounds of guesses: round i holds the i-th most likely id of every system that has one, systems in the given order. Ids a system cannot take are left out.
 * An id the resolver already asked (kept probe) stays in: it costs no request.
 */
export function guessRounds(systems: CompanyFeed[], ids: (feed: CompanyFeed) => string[]): Guess[][] {
  const lists = systems.map((feed) => ({ feed, slugs: ids(feed).filter((s) => canBeBoardId(feed, s)) }));
  const most = Math.max(0, ...lists.map((l) => l.slugs.length));
  const rounds: Guess[][] = [];
  for (let i = 0; i < most; i++) rounds.push(lists.flatMap((l) => (l.slugs[i] !== undefined ? [{ feed: l.feed, slug: l.slugs[i] as string }] : [])));
  return rounds;
}
