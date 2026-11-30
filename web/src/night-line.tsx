import { useId, useState } from "react";
import type { Night, NightStep } from "./api.ts";
import { nightFacts, nightWhen, stepShort, when } from "./words.ts";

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

/** A step's note in a few words; "more" opens golem's whole text when there is more than the short form says. */
function StepNote({ step }: { step: NightStep }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const short = stepShort(step);
  if (!short) return null;
  const more = step.note.replace(/\s+/g, " ").trim() !== short;
  return (
    <span className="t-faint">
      : {short}
      {more ? (
        <>
          {" "}
          <button type="button" className="t-tlink t-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            {open ? "less" : "more"}
          </button>
          <span className="t-full" id={id} hidden={!open}>
            {step.note}
          </span>
        </>
      ) : null}
    </span>
  );
}

/** The steps of a night: all of them while it runs, the failed ones after it failed. */
function Steps({ night, only }: { night: Night; only?: NightStep["status"] }) {
  const steps = night.steps.filter((s) => only === undefined || s.status === only);
  if (steps.length === 0) return null;
  return (
    <ul className="t-steps" aria-label={only === "failed" ? "What failed" : "The night's steps"}>
      {steps.map((s) => (
        <li key={s.key} className={s.status === "failed" ? "bad" : s.status === "done" ? "ok" : s.status === "running" ? "now" : undefined}>
          <i aria-hidden="true">{MARK[s.status]}</i> <b>{s.title}</b>
          <StepNote step={s} />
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

/** The step a running night is at, as "step 3 of 5: Search the job sites": the running step, else the one after the last finished. */
export function stepLine(n: Night): string {
  const all = n.steps;
  if (all.length === 0) return "";
  let at = all.findIndex((s) => s.status === "running");
  if (at < 0) {
    const waiting = all.findIndex((s) => s.status === "waiting");
    at = waiting >= 0 ? waiting : all.length - 1;
  }
  return `step ${at + 1} of ${all.length}: ${all[at]!.title}`;
}

/**
 * The night line under the brief: how last night went, "history" (the last nights, failures in red) and "run now".
 * The line itself is red when last night failed. While a night runs the line says so and its steps appear in place.
 */
export function NightLine({ live, last, log, hour, first, now, onRun }: Props) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const id = useId();
  const stepsId = useId();
  const running = live !== null && live.status === "running";
  const failed = !running && last?.status === "failed";
  // The history holds the nights before the one the line already says.
  const before = log.filter((n) => n.status !== "running" && n.id !== (running ? undefined : last?.id));
  return (
    <>
      <div className={failed ? "t-night bad" : "t-night"}>
        {running ? (
          <span role="status">
            <i className="t-pulse" aria-hidden="true" /> the night is running{live && stepLine(live) ? ` · ${stepLine(live)}` : ""}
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
            <span className="sr">{failed ? "Failed: " : "Done: "}</span> {nightWhen(last.startedAt, now)} · {nightFacts(last, !failed).join(" · ")}
          </span>
        ) : null}
        {before.length > 0 ? (
          <button type="button" className="t-tlink" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            history
          </button>
        ) : null}
        {running && live && live.steps.length > 0 ? (
          <button type="button" className="t-tlink" aria-expanded={details} aria-controls={stepsId} onClick={() => setDetails(!details)}>
            details
          </button>
        ) : null}
        <button type="button" className="t-tlink" onClick={onRun}>
          run now
        </button>
      </div>
      {running && live ? (
        <div id={stepsId} hidden={!details}>
          <Steps night={live} />
        </div>
      ) : null}
      {failed && last ? <Steps night={last} only="failed" /> : null}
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

