/** The words every page uses when golem refused the researcher's web tools: what happened, exactly what to do, the rules to copy. */
export const REFUSED_WHAT = "golem refused the researcher's web tools, so no offices were read.";
export const REFUSED_TODO = "Add two rules to golem's config: Settings, Config file, in the golem app.";
export const REFUSED_NOTE = "This allows web search and web fetch for every chat and agent in golem.";
export const REFUSED_RULES = `[[rule]]
tool = "web_search"
action = "allow"

[[rule]]
tool = "web_fetch"
action = "allow"
`;
