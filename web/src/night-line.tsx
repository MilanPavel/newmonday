import type { Night } from "./api.ts";
import { stageNumber } from "./first-api.ts";
import { hourText, nightWhen, plural } from "./words.ts";

const RUN = "#sources";
const LINK = "Sources → Run";

type Props = {
  /** The run going, else null. */
  live: Night | null;
  /** The last finished run, if any. */
  last: Night | null;
  hour: number;
  /** No run has ever started. */
  first: boolean;
  now: Date;
  /** How many plain-word problems the last run has (they are listed in the brief card). */
  problems: number;
  /** The hour the server missed (its time), when it did. */
  missed: { at: string } | null;
};

/**
 * The night line under the brief is one line: when the last run was, how many it scored, how many problems. It links to Sources,
 * Run, where the history, "run now" and the stages are. While a run goes it says which of the six steps it is at; a missed night is said here too.
 */
export function NightLine({ live, last, hour, first, now, problems, missed }: Props) {
  const running = live !== null && live.status === "running";
  const failed = !running && last?.status === "failed";
  const at = running && live ? stageNumber(live) : null;
  return (
    <div className={failed ? "t-night bad" : "t-night"}>
      {running ? (
        <span role="status">
          <i className="t-pulse" aria-hidden="true" /> A search is running{at ? `, step ${at.at} of ${at.of}` : ""}
        </span>
      ) : missed ? (
        <span>The search of {nightWhen(missed.at, now)} did not run, because newMonday was not running then.</span>
      ) : first ? (
        <span>No search has run yet · the first is at {hourText(hour)}</span>
      ) : last ? (
        <span>
          <span className={failed ? "mk bad" : "mk ok"} aria-hidden="true">
            {failed ? "✗" : "✓"}
          </span>
          <span className="sr">{failed ? "Failed: " : "Done: "}</span> {nightWhen(last.startedAt, now)} · {plural(last.scored, "posting")} scored · {problems === 0 ? "no problems" : plural(problems, "problem")}
        </span>
      ) : null}
      <a href={RUN}>{LINK}</a>
    </div>
  );
}
