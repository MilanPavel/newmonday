import type { Database } from "bun:sqlite";

/**
 * Can golem's researcher use the web? It is the `researcher` agent that `find_offices`, `prepare_application` and `prep_pack` run.
 * In a workflow an agent cannot ask for approval, so a `web_search` or `web_fetch` that needs it is refused, and the research comes
 * back empty. golem/README.md says what to allow. The state is remembered from the last run that used the researcher, in `meta`
 * (key `researcher`), so it survives a restart. "unknown" until a run has used it.
 */
export type ResearcherState = "ok" | "refused" | "unknown";

/** The plain words the pages show where the research would be. */
export const REFUSED_WORDS = "golem's researcher may not use the web: allow web_search and web_fetch in golem";
/** Where the README says how. The pages link to it. */
export const README_FILE = "golem/README.md";
export const README_URL = "https://github.com/MilanPavel/newmonday/blob/main/golem/README.md#let-the-researcher-use-the-web";

/** The refusal in one line with its file, for a step's note. */
export const REFUSED_LINE = `${REFUSED_WORDS} (${README_FILE})`;

/**
 * True when a golem error text shows the researcher got no web tool: the workflows already catch these and answer
 * `researcher: "refused"`, so this is for a run that failed with them anyway. golem's own words only, no guessing.
 */
export const researcherRefusal = (text: string): boolean => /a helper cannot ask for approval|stopped[^\n]{0,80}no tools used/i.test(text);

export function researcherState(db: Database): ResearcherState {
  const v = (db.query("SELECT value FROM meta WHERE key = 'researcher'").get() as { value: string } | null)?.value;
  return v === "ok" || v === "refused" ? v : "unknown";
}

/** Remember what the last run that used the researcher found. */
export function noteResearcher(db: Database, state: "ok" | "refused"): void {
  db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('researcher', ?)").run(state);
}

/** The state a workflow's output says (`researcher`), or null when it says none. */
export function researcherOf(out: unknown): "ok" | "refused" | null {
  const v = typeof out === "object" && out !== null ? (out as { researcher?: unknown }).researcher : undefined;
  return v === "ok" || v === "refused" ? v : null;
}
