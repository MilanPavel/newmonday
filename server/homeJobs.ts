import type { Person } from "./feeds/home.ts";
import { classifyVia, EUROPE } from "./feeds/places.ts";
import { KIND_MIN, prescore } from "./feeds/prescore.ts";
import { stored } from "./feeds/store.ts";
import type { FeedPosting } from "./feeds/types.ts";
import { canHire, readArea } from "./remoteFacts.ts";

/**
 * Which postings of a board "can be done from here" (22.32.2): the job is in or near the home country (any of its locations, the first or an extra one),
 * or it is fully remote and its hiring area is worldwide, the home region or includes the home country. The place reader (`classifyVia`) decides the
 * places and the remote scope; where a remote job states no scope there ("run"), the remote facts reader (`readArea`, `canHire`) is asked about the posting's
 * own text. One rule, the one the Remote page uses. A remote job that names other countries only ("US only") does not count.
 */

export type HomeCount = { inCountry: number; fit: number };

/** The classes that count at once: near home, in the home country, fully remote and open to the home country. */
const HOME_CLASSES: ReadonlySet<string> = new Set(["near", "cz", "rok"]);

/** Does this posting say who may apply, and is the home country one of them? Only a posting that is remote with no scope in its place is asked. */
export function canBeDoneFromHome(p: FeedPosting, person: Person, cls: string, scopeHint: string[], ccHint: string | null): boolean {
  if (HOME_CLASSES.has(cls)) return true;
  if (cls !== "run") return false;
  const feedCodes = [...scopeHint, ...(ccHint ? [ccHint] : [])];
  return canHire(readArea({ title: p.title, place: p.place.text, text: p.text ?? "", feedCodes, companyAllRemote: null }), person.cc, EUROPE) === "yes";
}

/** The jobs of a board that can be done from home, and of those the ones whose title fits the person's roles. */
export function countHome(postings: FeedPosting[], person: Person): HomeCount {
  let inCountry = 0;
  let fit = 0;
  for (const p of postings) {
    const { sp } = stored(p);
    // `classifyVia` reads every location of the posting; the best one wins, so an extra location at home counts.
    const { cls } = classifyVia(sp, person);
    if (!canBeDoneFromHome(p, person, cls, sp.scopeHint, sp.ccHint)) continue;
    inCountry++;
    if (prescore(p.title, person.roles) >= KIND_MIN) fit++;
  }
  return { inCountry, fit };
}
