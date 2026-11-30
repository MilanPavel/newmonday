import { isScope, type Scope } from "./sources-api.ts";

/** The tabs of the Sources screen, in order. Each has its own hash: `#sources/feeds`. */
export const TABS = [
  { key: "run", label: "Run" },
  { key: "addresses", label: "Places" },
  { key: "overview", label: "Overview" },
  { key: "feeds", label: "Feeds" },
  { key: "sites", label: "Job sites" },
  { key: "companies", label: "Companies" },
  { key: "postings", label: "Postings" },
  { key: "places", label: "Places not read" },
] as const;
export type TabKey = (typeof TABS)[number]["key"];

/**
 * Where the screen is, all in the hash so a reload and the back button work:
 *   #sources                            the Run tab, the first and the default
 *   #sources/run/12                     an earlier run, opened
 *   #sources/feeds/greenhouse           an open feed
 *   #sources/postings/42                an open posting
 *   #sources/postings?q=data&feed=lever&class=near&place=EMEA&scope=europe
 */
export type SourcesRoute = { tab: TabKey; id: string | null; scope: Scope | null; q: string; feed: string; cls: string; place: string };

export const parseRoute = (hash: string): SourcesRoute => {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?", 2);
  const [, tab = "", id = ""] = path.split("/");
  const params = new URLSearchParams(query);
  const key = TABS.find((t) => t.key === tab)?.key ?? "run";
  const scope = params.get("scope");
  const takesId = (key === "run" && /^\d{1,9}$/.test(id)) || (key === "feeds" && /^[a-z]{1,30}$/.test(id)) || (key === "postings" && /^\d{1,9}$/.test(id));
  return { tab: key, id: takesId ? id : null, scope: isScope(scope) ? scope : null, q: params.get("q") ?? "", feed: params.get("feed") ?? "", cls: params.get("class") ?? "", place: params.get("place") ?? "" };
};

export const hashOf = (r: SourcesRoute): string => {
  const p = new URLSearchParams();
  if (r.scope) p.set("scope", r.scope);
  if (r.tab === "postings" || r.tab === "companies") {
    if (r.q) p.set("q", r.q);
  }
  if (r.tab === "postings") {
    if (r.feed) p.set("feed", r.feed);
    if (r.cls) p.set("class", r.cls);
    if (r.place) p.set("place", r.place);
  }
  const s = p.toString();
  return `#sources${r.tab === "run" && !r.id ? "" : `/${r.tab}`}${r.id ? `/${r.id}` : ""}${s ? `?${s}` : ""}`;
};
