/** golem's researcher may not use the web: the one sentence every page shows where its research would be, with the link to what to allow. */
export type ResearcherState = "ok" | "refused" | "unknown";

export const README_URL = "https://github.com/MilanPavel/newmonday/blob/main/golem/README.md#let-the-researcher-use-the-web";

export function ResearcherRefused() {
  return (
    <>
      golem&rsquo;s researcher may not use the web: allow web_search and web_fetch in golem (
      <a href={README_URL} target="_blank" rel="noopener noreferrer">
        golem/README.md<span className="sr"> (opens in a new tab)</span>
      </a>
      ).
    </>
  );
}
