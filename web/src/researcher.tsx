import { useEffect, useRef, useState } from "react";
import { REFUSED_NOTE, REFUSED_RULES, REFUSED_TODO, REFUSED_WHAT } from "./researcher-words.ts";

/** golem's researcher may not use the web: the one text every page shows where its research would be. */
export type ResearcherState = "ok" | "refused" | "unknown";

/** "copy the rules" puts the two rules on the clipboard and says "copied"; with no clipboard it shows the rules to copy by hand. */
export function CopyRules() {
  const [said, setSaid] = useState<"" | "copied" | "failed">("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const done = (v: "copied" | "failed") => {
    setSaid(v);
    clearTimeout(timer.current);
    if (v === "copied") timer.current = setTimeout(() => setSaid(""), 2500);
  };
  const copy = () => {
    if (!navigator.clipboard) return done("failed");
    navigator.clipboard.writeText(REFUSED_RULES).then(
      () => done("copied"),
      () => done("failed"),
    );
  };
  return (
    <span className="rr-copy">
      <button type="button" className="t-tlink" onClick={copy}>
        copy the rules
      </button>
      <span role="status">{said === "copied" ? "copied" : said === "failed" ? "could not copy: select the rules below" : ""}</span>
      {said === "failed" ? <pre className="rr-rules">{REFUSED_RULES}</pre> : null}
    </span>
  );
}

/** What to do about it, after the sentence of what happened: the steps, the copy control and the muted line. */
export function RefusedHelp({ withWhat = false }: { withWhat?: boolean }) {
  return (
    <>
      {withWhat ? <span className="rr-what">{REFUSED_WHAT} </span> : null}
      <span className="t-do">{REFUSED_TODO}</span>
      <CopyRules />
      <small className="rr-note">{REFUSED_NOTE}</small>
    </>
  );
}

export function ResearcherRefused() {
  return (
    <span className="rr">
      <RefusedHelp withWhat />
    </span>
  );
}
