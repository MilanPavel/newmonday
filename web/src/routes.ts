/** The daily pages, in the header's nav. */
export const NAV = [
  { key: "today", label: "Today", title: "Today" },
  { key: "pipeline", label: "Pipeline", title: "Pipeline" },
  { key: "prep", label: "Interview prep", title: "Interview prep" },
] as const;

/** Profile sits at the right of the header: always one click away, out of the morning's path. */
export const SIDE = [{ key: "profile", label: "Profile", title: "Profile" }] as const;

/** The Admin part (Health, Sources, Companies, Runs and log, People). An admin reaches it from the pill in the header; the old `#sources…` links lead into it. */
export const ADMIN = { key: "admin", label: "Admin", title: "Admin" } as const;

export const ROUTES = [...NAV, ...SIDE] as const;

/** The first run. It is not in the nav: the page sends a person without a profile here once. */
export const START = { key: "start", label: "Start", title: "Start with your CV. That's the whole form." } as const;

/** The application studio of one posting, `#studio/12`. It is not in the nav: a match or a card leads to it. */
export const STUDIO = { key: "studio", label: "Application studio", title: "Application studio" } as const;

export type RouteKey = (typeof ROUTES)[number]["key"] | typeof START.key | typeof STUDIO.key | typeof ADMIN.key;

export const DEFAULT_ROUTE: RouteKey = "today";

/** The route a location hash names; anything else is Today, and so are the old `#matches` and `#today/matches` (Today holds the match list now). */
export function routeOf(hash: string): RouteKey {
  const key = hash.replace(/^#\/?/, "");
  if (key === START.key) return START.key;
  if (prepRouteOf(hash).kind !== "list") return "prep";
  if (studioOf(hash) !== null) return STUDIO.key;
  if (/^(sources|admin)([/?]|$)/.test(key)) return ADMIN.key;
  if (matchOf(hash) !== null || tabOf(hash) === "remote") return "today";
  return ROUTES.find((r) => r.key === key)?.key ?? DEFAULT_ROUTE;
}

/** Where one match opens on Today: `#today/match/12`. Today opens the drawer of that posting; the route is Today for any other part of the page. */
export const todayMatchHash = (posting: number): string => `#today/match/${posting}`;

/** The tabs of Jobs: the on-site list with its map, and the Remote view. The choice lives in the hash, `#today/remote`, so a reload keeps it. */
export type JobsTab = "onsite" | "remote";
export const REMOTE_HASH = "#today/remote";
/** Go to a hash. */
export const goTo = (hash: string): void => {
  window.location.hash = hash;
};
export const tabOf = (hash: string): JobsTab => (/^#\/?today\/remote$/.test(hash) ? "remote" : "onsite");

/** The posting a `#today/match/12` hash names, or null for any other hash. */
export function matchOf(hash: string): number | null {
  const m = /^#\/?today\/match\/(\d{1,9})$/.exec(hash);
  return m ? Number(m[1]) : null;
}

/** The posting a `#studio/12` hash names, or null for any other hash. */
export function studioOf(hash: string): number | null {
  const m = /^#\/?studio\/(\d{1,9})$/.exec(hash);
  return m ? Number(m[1]) : null;
}

/**
 * What a drill hash asks for. `resume` is the bare `/drill`: the drill the pack has (open: go on; finished: its summary), else a new one.
 * `new` is "Rehearse 20 min": go on with the open drill, else start one. `question` is "practise" on one question: always a new drill with that question first.
 */
export type DrillAsk = { mode: "resume" } | { mode: "new" } | { mode: "question"; question: number };

/**
 * Where inside Interview prep a hash points: the list (`#prep`, which shows the first pack beside it), the pack of a card
 * (`#prep/a/12`, by application), the usual questions, the story bank, and the drill over a pack's questions on top of a pack
 * (`#prep/a/12/drill`, `#prep/usual/drill`, with `/new` or `/q/45`). The old rehearsal's `#prep/12` (by posting) and `#prep/rehearse` are `legacy`:
 * the page sends them to the drill or the pack.
 */
export type PrepRoute =
  | { kind: "list" }
  | { kind: "card"; application: number; drill?: DrillAsk }
  | { kind: "usual"; drill?: DrillAsk }
  | { kind: "stories" }
  | { kind: "legacy"; posting: number | null };

function drillOf(rest: string): DrillAsk | undefined | null {
  if (rest === "") return undefined;
  if (rest === "/drill") return { mode: "resume" };
  if (rest === "/drill/new") return { mode: "new" };
  const q = /^\/drill\/q\/(\d{1,9})$/.exec(rest);
  return q ? { mode: "question", question: Number(q[1]) } : null;
}

export function prepRouteOf(hash: string): PrepRoute {
  const key = hash.replace(/^#\/?/, "");
  const card = /^prep\/a\/(\d{1,9})(\/.*)?$/.exec(key);
  if (card) {
    const drill = drillOf(card[2] ?? "");
    return drill === null ? { kind: "list" } : { kind: "card", application: Number(card[1]), ...(drill ? { drill } : {}) };
  }
  const usual = /^prep\/usual(\/.*)?$/.exec(key);
  if (usual) {
    const drill = drillOf(usual[1] ?? "");
    return drill === null ? { kind: "list" } : { kind: "usual", ...(drill ? { drill } : {}) };
  }
  if (key === "prep/stories") return { kind: "stories" };
  if (key === "prep/rehearse") return { kind: "legacy", posting: null };
  const posting = /^prep\/(\d{1,9})$/.exec(key);
  return posting ? { kind: "legacy", posting: Number(posting[1]) } : { kind: "list" };
}

/** The hash of a pack, and of the drill on it. */
export const packHash = (r: { kind: "card"; application: number } | { kind: "usual" }): string => (r.kind === "card" ? `#prep/a/${r.application}` : "#prep/usual");
export const drillHash = (r: { kind: "card"; application: number } | { kind: "usual" }, ask: "" | "/new" | `/q/${number}` = ""): string => `${packHash(r)}/drill${ask}`;

/** The nav item a route lights up: the studio belongs to Today. */
export const NAV_OF: Record<RouteKey, RouteKey | null> = { today: "today", pipeline: "pipeline", prep: "prep", profile: "profile", studio: "today", start: null, admin: "admin" };
