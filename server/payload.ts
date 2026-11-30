import { stripContacts } from "./golem/strip.ts";
import type { Profile } from "./profile.ts";

/** The profile as golem gets it: the confirmed lists (not the years of work, which stay with the person), each text with contact details taken out. Nothing else of the person. */
export function profilePayload(p: Profile): Record<string, unknown> {
  const clean = (xs: string[]) => xs.map(stripContacts);
  return { roles: clean(p.roles), skills: clean(p.skills), languages: clean(p.languages), wishes: clean(p.wishes), avoid: clean(p.avoid) };
}
