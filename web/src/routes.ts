export const ROUTES = [
  {
    key: "today",
    label: "today",
    cmd: "brief --today",
    title: "Nothing to read yet.",
    lede: "Each morning this page holds the few jobs that made the cut, and what golem did overnight to find them.",
    hint: "Tell newmonday who you are first, and the night shift has something to work from.",
  },
  {
    key: "matches",
    label: "matches",
    cmd: "matches --sort fit",
    title: "No matches yet.",
    lede: "Roles that fit your profile appear here, best fit first, each with the reasons and the honest gaps.",
    hint: "Matches come from the nightly sweep of your sources.",
  },
  {
    key: "pipeline",
    label: "pipeline",
    cmd: "pipeline --board",
    title: "Nothing in the pipeline.",
    lede: "Applications you prepared and sent, from draft to offer, so you can see where each one stands.",
    hint: "Nothing is sent without you.",
  },
  {
    key: "prep",
    label: "interview prep",
    cmd: "rehearse --next",
    title: "No interview to prepare for.",
    lede: "When an application reaches an interview, you can rehearse the questions here.",
    hint: "Start from a match in the pipeline.",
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
    title: "No profile yet.",
    lede: "What newmonday knows about you: your CV, your home place, how far you will go. You can export or erase all of it.",
    hint: "This is step 0 of newmonday.",
  },
] as const;

export type RouteKey = (typeof ROUTES)[number]["key"];

export const DEFAULT_ROUTE: RouteKey = "today";

/** The route a location hash names; anything else is the default. */
export function routeOf(hash: string): RouteKey {
  const key = hash.replace(/^#\/?/, "");
  return ROUTES.find((r) => r.key === key)?.key ?? DEFAULT_ROUTE;
}
