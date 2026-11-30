import { useId, useState } from "react";
import type { Night, NightStep } from "./api.ts";
import { nightFacts, nightWhen, when } from "./words.ts";

const MARK: Record<NightStep["status"], string> = { waiting: "·", running: "…", done: "✓", failed: "✗", skipped: "–" };
const TRIGGER: Record<Night["trigger"], string> = { timer: "", manual: "started by you", "catch-up": "at start, after a missed night" };

/** One night in the history: its date and what it did; a failed night is red and says why. */
function Past({ n }: { n: Night }) {
  const facts = nightFacts(n);
  const trigger = TRIGGER[n.trigger];
  return (
    <li className={n.status === "failed" ? "bad" : undefined}>
      {n.status === "failed" ? <span className="sr">Failed: </span> : null}
      {when(n.startedAt)} · {facts.join(" · ")}
      {trigger ? <span className="t-faint"> · {trigger}</span> : null}
    </li>
  );
}

/** The night under way, step by step. */
function Steps({ night }: { night: Night }) {
  return (
    <ul className="t-steps" aria-label="The night's steps">
      {night.steps.map((s) => (
        <li key={s.key} className={s.status === "failed" ? "bad" : s.status === "done" ? "ok" : s.status === "running" ? "now" : undefined}>
          <i aria-hidden="true">{MARK[s.status]}</i> <b>{s.title}</b>
          {s.note ? <span className="t-faint">: {s.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}

type Props = {
  /** The night under way (live), else null. */
  live: Night | null;
  /** The last finished night, if any. */
  last: Night | null;
  log: Night[];
  hour: number;
  first: boolean;
  now: Date;
  onRun: () => void;
};

/**
 * The night line under the brief: how last night went, "history" (the last nights, failures in red) and "run now".
 * The line itself is red when last night failed. While a night runs the line says so and its steps appear in place.
 */
export function NightLine({ live, last, log, hour, first, now, onRun }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const running = live !== null && live.status === "running";
  const failed = !running && last?.status === "failed";
  // The history holds the nights before the one the line already says.
  const before = log.filter((n) => n.status !== "running" && n.id !== (running ? undefined : last?.id));
  return (
    <>
      <div className={failed ? "t-night bad" : "t-night"}>
        {running ? (
          <span role="status">
            <i className="t-pulse" aria-hidden="true" /> the night is running
          </span>
        ) : first ? (
          <span>
            no night has run yet · the first is at {String(hour).padStart(2, "0")}:00
          </span>
        ) : last ? (
          <span>
            <span className={failed ? "mk bad" : "mk ok"} aria-hidden="true">
              {failed ? "✗" : "✓"}
            </span>
            <span className="sr">{failed ? "Failed: " : "Done: "}</span> {nightWhen(last.startedAt, now)} · {nightFacts(last).join(" · ")}
          </span>
        ) : null}
        {before.length > 0 ? (
          <button type="button" className="t-tlink" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            history
          </button>
        ) : null}
        <button type="button" className="t-tlink" onClick={onRun}>
          run now
        </button>
      </div>
      {running && live ? <Steps night={live} /> : null}
      <div className="t-hist" id={id} hidden={!open}>
        <ul>
          {before.map((n) => (
            <Past key={n.id} n={n} />
          ))}
        </ul>
      </div>
    </>
  );
}

