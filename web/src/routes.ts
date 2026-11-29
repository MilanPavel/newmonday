export const ROUTES = [
  {
    key: "today",
    label: "today",
    cmd: "brief --today",
    title: "What the night found.",
    lede: "Each morning this page holds the few jobs that made the cut, and what golem did overnight to find them.",
    hint: "Tell newmonday who you are first, and the night shift has something to work from.",
  },
  {
    key: "matches",
    label: "matches",
    cmd: "matches --sort fit",
    title: "The roles worth reading, best fit first.",
    lede: "Roles that fit your profile, best fit first, each with the reasons and the honest gaps.",
    hint: "Press the button to have golem score the best of what the feeds gave.",
  },
  {
    key: "pipeline",
    label: "pipeline",
    cmd: "pipeline --board",
    title: "Everything in motion.",
    lede: "Applications you prepared and sent, from saved to offer, so you can see where each one stands.",
    hint: "Nothing is sent without you.",
  },
  {
    key: "prep",
    label: "interview prep",
    cmd: "rehearse --next",
    title: "Say it out loud before they ask.",
    lede: "Pick a card from your pipeline. golem plays the interviewer for that posting, one question at a time.",
    hint: "Nothing you say here is sent to the company.",
  },
  {
    key: "sources",
    label: "sources",
    cmd: "feeds --status",
    title: "Where I look. No secret sauce.",
    lede: "The job feeds newmonday reads each night, and how many ads each one gave.",
    hint: "Run `just ingest` and this page fills.",
  },
  {
    key: "profile",
    label: "profile",
    cmd: "whoami --everything",
    title: "What newmonday knows about you.",
    lede: "Your home place, how far you will go, the roles you want, and your CV. Change any of it.",
    hint: "Start with your CV, or fill it in by hand.",
  },
] as const;

/** The first run. It is not in the rail: the page sends a person without a profile here once. */
export const START = {
  key: "start",
  label: "start",
  cmd: "init --first-run",
  title: "Start with your CV. That's the whole form.",
  lede: "",
  hint: "",
} as const;

/** The application studio of one posting, `#studio/12`. It is not in the rail: a match or a card leads to it. */
export const STUDIO = {
  key: "studio",
  label: "application studio",
  cmd: "apply --prepare --review",
  title: "A draft by golem, for you to check.",
  lede: "",
  hint: "",
} as const;

export type RouteKey = (typeof ROUTES)[number]["key"] | typeof START.key | typeof STUDIO.key;

export const DEFAULT_ROUTE: RouteKey = "today";

/** The route a location hash names; anything else is the default. */
export function routeOf(hash: string): RouteKey {
  const key = hash.replace(/^#\/?/, "");
  if (key === START.key) return START.key;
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
