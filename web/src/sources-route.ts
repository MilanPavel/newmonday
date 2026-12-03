import { isScope, type Scope } from "./sources-api.ts";

/** The tabs of the Sources screen, in order. Each has its own hash, under the side entry it belongs to: `#admin/sources/feeds`. */
export const TABS = [
  { key: "run", label: "Run" },
  { key: "feeds", label: "Sources" },
  { key: "companies", label: "Directory" },
  { key: "followed", label: "Followed" },
  { key: "addresses", label: "Places" },
] as const;
export type TabKey = (typeof TABS)[number]["key"];

/** The side entries of Admin that show these tabs, and the tabs of each. Run is "Runs and log"; Sources is one table (the `feeds` tab); the Companies entry holds the directory, the followed companies and their places. */
export const SECTIONS = {
  sources: { label: "Sources", tabs: ["feeds"] },
  companies: { label: "Companies", tabs: ["companies", "followed", "addresses"] },
  run: { label: "Runs and log", tabs: ["run"] },
} as const satisfies Record<string, { label: string; tabs: readonly TabKey[] }>;
export type SectionKey = keyof typeof SECTIONS;

/** The tabs that were folded into the new pages: an old address lands on the page that now holds what it showed. */
const MOVED: Record<string, TabKey> = { overview: "feeds", sites: "feeds", postings: "feeds", places: "companies" };

export const sectionOfTab = (tab: TabKey): SectionKey => (Object.keys(SECTIONS) as SectionKey[]).find((k) => (SECTIONS[k].tabs as readonly TabKey[]).includes(tab)) ?? "run";

/**
 * Where the screen is, all in the hash so a reload and the back button work:
 *   #admin/run                          Runs and log, the latest run
 *   #admin/run/12                       an earlier run, opened
 *   #admin/sources                      the table of sources; #admin/sources/feeds/greenhouse an open feed, #admin/sources/feeds/site-startupjobs an open job site
 *   #admin/companies?q=ab               the directory, searched; #admin/companies/followed and #admin/companies/addresses its other tabs
 * The old `#sources`, `#sources/feeds/greenhouse` and the like still work: the tab says where it belongs, and a bare `#sources` is the run.
 * Overview, Job sites and Postings land on the table of sources; Places not read lands on the directory.
 */
export type SourcesRoute = { tab: TabKey; id: string | null; scope: Scope | null; q: string };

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
      const asked = MOVED[parts[2] ?? ""] ?? parts[2] ?? "";
      const inSection = (SECTIONS[section as SectionKey]?.tabs as readonly string[] | undefined)?.includes(asked);
      [tab, id] = [inSection ? asked : first, inSection ? (parts[3] ?? "") : ""];
    }
  } else [tab, id] = [parts[1] ?? "", parts[2] ?? ""];
  const params = new URLSearchParams(query);
  const key = TABS.find((t) => t.key === (MOVED[tab] ?? tab))?.key ?? "run";
  const scope = params.get("scope");
  const takesId = (key === "run" && /^\d{1,9}$/.test(id)) || (key === "feeds" && /^(site-)?[a-z][a-z0-9]{0,29}$/.test(id));
  return { tab: key, id: takesId ? id : null, scope: isScope(scope) ? scope : null, q: params.get("q") ?? "" };
};

export const hashOf = (r: SourcesRoute): string => {
  const p = new URLSearchParams();
  if (r.scope) p.set("scope", r.scope);
  if ((r.tab === "followed" || r.tab === "companies") && r.q) p.set("q", r.q);
  const s = p.toString();
  const section = sectionOfTab(r.tab);
  // The first tab of a side entry is the entry itself, unless it has an open item to name.
  const bare = section === "run" || (r.tab === SECTIONS[section].tabs[0] && !r.id);
  return `#admin/${section}${bare ? "" : `/${r.tab}`}${r.id ? `/${r.id}` : ""}${s ? `?${s}` : ""}`;
};
