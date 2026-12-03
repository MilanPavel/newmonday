/** The state of a source in the Sources table, from the same groups Health shows, so the two pages never disagree. Pure. */
import type { Group } from "./health.ts";

export type SourceState = "fine" | "retrying" | "needs";
export type SourceKind = "feed" | "site";

const RETRY: Record<SourceKind, string> = { feed: "feeds", site: "sites" };

/** The groups that name this source, or (when a group names no source) the ones about its whole stage. */
export function groupsOf(groups: Group[], kind: SourceKind, name: string): Group[] {
  return groups.filter((g) => (g.subjects.length > 0 ? g.subjects.includes(name) : g.retry === RETRY[kind]));
}

/** needs: a group that needs a person; retrying: only groups that fix themselves; fine: none. */
export function stateOf(groups: Group[], kind: SourceKind, name: string): SourceState {
  const mine = groupsOf(groups, kind, name);
  return mine.some((g) => g.needs) ? "needs" : mine.length > 0 ? "retrying" : "fine";
}

/** The note for a source in trouble: the sentence of its group without the source's own name in front, and when it is tried again. */
export function noteOf(groups: Group[], kind: SourceKind, name: string, nextAt: string): string {
  const g = groupsOf(groups, kind, name).sort((a, b) => Number(b.needs) - Number(a.needs))[0];
  if (!g) return "";
  const said = g.what.replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*`), "").replace(/\.$/, "");
  const sentence = said.charAt(0).toLowerCase() + said.slice(1);
  if (g.needs) return sentence;
  return `${sentence} · ${g.fixes === "background" ? "the background reader tries again" : `read again at ${nextAt}`}`;
}
