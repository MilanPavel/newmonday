import { isScope, type Scope } from "./sources-api.ts";

/** The tabs of the Sources screen, in order. Each has its own hash, under the side entry it belongs to: `#admin/sources/feeds`. */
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

/** The side entries of Admin that show these tabs, and the tabs of each. Run is "Runs and log"; the Companies entry holds the companies and their places. */
export const SECTIONS = {
  sources: { label: "Sources", tabs: ["overview", "feeds", "sites", "postings"] },
  companies: { label: "Companies", tabs: ["companies", "addresses", "places"] },
  run: { label: "Runs and log", tabs: ["run"] },
} as const satisfies Record<string, { label: string; tabs: readonly TabKey[] }>;
export type SectionKey = keyof typeof SECTIONS;

export const sectionOfTab = (tab: TabKey): SectionKey => (Object.keys(SECTIONS) as SectionKey[]).find((k) => (SECTIONS[k].tabs as readonly TabKey[]).includes(tab)) ?? "run";

/**
 * Where the screen is, all in the hash so a reload and the back button work:
 *   #admin/run                          Runs and log, the latest run
 *   #admin/run/12                       an earlier run, opened
 *   #admin/sources                      the Overview; #admin/sources/feeds/greenhouse an open feed
 *   #admin/sources/postings/42          an open posting
 *   #admin/sources/postings?q=data&feed=lever&class=near&place=EMEA&scope=europe
 *   #admin/companies/places             the tabs of Companies
 * The old `#sources`, `#sources/feeds/greenhouse` and the like still work: the tab says where it belongs, and a bare `#sources` is the run.
 */
export type SourcesRoute = { tab: TabKey; id: string | null; scope: Scope | null; q: string; feed: string; cls: string; place: string };

export const parseRoute = (hash: string): SourcesRoute => {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?", 2);
  const parts = path.split("/");
  let tab: string;
  let id: string;
  if (parts[0] === "admin") {
    const section = parts[1] ?? "";
    if (section === "run") [tab, id] = ["run", parts[2] ?? ""];
    else {
      const first = (SECTIONS[section as SectionKey]?.tabs[0] ?? "run") as string;
      const asked = parts[2] ?? "";
      const inSection = (SECTIONS[section as SectionKey]?.tabs as readonly string[] | undefined)?.includes(asked);
      [tab, id] = [inSection ? asked : first, inSection ? (parts[3] ?? "") : ""];
    }
  } else [tab, id] = [parts[1] ?? "", parts[2] ?? ""];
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
  const section = sectionOfTab(r.tab);
  return `#admin/${section}${section === "run" ? "" : `/${r.tab}`}${r.id ? `/${r.id}` : ""}${s ? `?${s}` : ""}`;
};
