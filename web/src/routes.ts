/** The daily pages, in the header's nav. */
export const NAV = [
  { key: "today", label: "Today", title: "Today" },
  { key: "pipeline", label: "Pipeline", title: "Pipeline" },
  { key: "prep", label: "Interview prep", title: "Interview prep" },
] as const;

/** Sources and Profile sit at the right of the header: always one click away, out of the morning's path. */
export const SIDE = [
  { key: "sources", label: "Sources", title: "Sources" },
  { key: "profile", label: "Profile", title: "Profile" },
] as const;

export const ROUTES = [...NAV, ...SIDE] as const;

/** Every match, `#today/matches`. Until Today and Matches are one page, Today leads here; it is not in the nav. */
export const MATCHES = { key: "matches", label: "All matches", title: "All matches" } as const;

/** The first run. It is not in the nav: the page sends a person without a profile here once. */
export const START = { key: "start", label: "Start", title: "Start with your CV. That's the whole form." } as const;

/** The application studio of one posting, `#studio/12`. It is not in the nav: a match or a card leads to it. */
export const STUDIO = { key: "studio", label: "Application studio", title: "Application studio" } as const;

export type RouteKey = (typeof ROUTES)[number]["key"] | typeof MATCHES.key | typeof START.key | typeof STUDIO.key;

export const DEFAULT_ROUTE: RouteKey = "today";

/** The route a location hash names; anything else (the old `#matches` too) is Today. */
export function routeOf(hash: string): RouteKey {
  const key = hash.replace(/^#\/?/, "");
  if (key === START.key) return START.key;
  if (key === "today/matches") return MATCHES.key;
  if (prepOf(hash) !== null) return "prep";
  if (studioOf(hash) !== null) return STUDIO.key;
  return ROUTES.find((r) => r.key === key)?.key ?? DEFAULT_ROUTE;
}

/** The posting a `#studio/12` hash names, or null for any other hash. */
export function studioOf(hash: string): number | null {
  const m = /^#\/?studio\/(\d{1,9})$/.exec(hash);
  return m ? Number(m[1]) : null;
}

/** The card a `#prep/12` hash names (by posting), or null for `#prep` and any other hash. */
export function prepOf(hash: string): number | null {
  const m = /^#\/?prep\/(\d{1,9})$/.exec(hash);
  return m ? Number(m[1]) : null;
}

/** The nav item a route lights up: the matches and the studio belong to Today. */
export const NAV_OF: Record<RouteKey, RouteKey | null> = { today: "today", pipeline: "pipeline", prep: "prep", sources: "sources", profile: "profile", matches: "today", studio: "today", start: null };
