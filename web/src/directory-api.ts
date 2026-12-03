/** What Admin → Companies asks of the server: `/api/directory/*`. Kept apart from sources-api.ts. */
import { call } from "./api.ts";

export type DirFilter = "" | "no-address" | "no-logo" | "by-hand";
export type DirRow = {
  key: string;
  name: string;
  site: string;
  jobs: { system: string; slug: string; followed: boolean } | null;
  offices: { count: number; first: string };
  hasAddress: boolean;
  logo: boolean;
  known: "shipped" | "found" | "hand";
  from: string;
  checked: string | null;
};
export type DirCounts = { companies: number; shipped: number; followed: number; withAddress: number; withLogo: number; noAddress: number; noLogo: number; byHand: number };
export type DirPage = { counts: DirCounts; total: number; rows: DirRow[] };

export const PAGE_SIZE = 50;

export const getDirectory = (o: { q: string; filter: DirFilter; offset: number }) => {
  const p = new URLSearchParams({ offset: String(o.offset), limit: String(PAGE_SIZE) });
  if (o.q) p.set("q", o.q);
  if (o.filter) p.set("filter", o.filter);
  return call<DirPage>("GET", `/api/directory?${p}`);
};

export type SiteAnswer = { name: string; key: string; site: string; link: string; how: string };
export type SystemAnswer =
  | { found: true; name: string; feed: string; slug: string; system: string; boardName: string; open: number; inCountry: number; how: string; boards?: { feed: string; slug: string; boardName: string; open: number; inCountry: number }[]; did?: string }
  | { found: false; name: string; system: string; readable: false; known: boolean; url: string; tried: string[]; incomplete: boolean; did?: string };
export type OfficesAnswer = { count: number; first: string; how: "known" | "site" | "none"; note: string };

export const lookupSite = (line: string, name = "") => call<SiteAnswer>("POST", "/api/directory/lookup", { step: "site", line, ...(name ? { name } : {}) });
export const lookupSystem = (name: string, link: string) => call<SystemAnswer>("POST", "/api/directory/lookup", { step: "system", name, ...(link ? { link } : {}) });
export const lookupOffices = (name: string) => call<OfficesAnswer>("POST", "/api/directory/lookup", { step: "offices", name });
export const lookupLogo = (name: string) => call<{ has: boolean }>("POST", "/api/directory/lookup", { step: "logo", name });

export type Exported = { companies: number; offices: number; written: string[]; removed: string[]; files: string[]; dir: string };
export const exportDirectory = () => call<Exported>("POST", "/api/directory/export", {});
