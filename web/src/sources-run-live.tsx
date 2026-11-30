import { useEffect, useRef, useState } from "react";
import { getJob, type JobView, type LogLine, type Now } from "./run-api.ts";
import { message } from "./words.ts";
import { hhmm, readWords } from "./sources-ui.tsx";

const p2 = (x: number) => String(x).padStart(2, "0");
const clock = (iso: string): string => {
  const d = new Date(iso);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};

/** "4 of 20" when the step knows its total. */
export const progressWords = (n: Now): string => (n.total !== null && n.total > 0 && n.done !== null ? `${n.done} of ${n.total}` : "");

/** The text of the header pill: "running · scoring · 4/20". */
export const pillText = (n: Now): string => `running · ${n.short}${n.total !== null && n.total > 0 && n.done !== null ? ` · ${n.done}/${n.total}` : ""}`;

/** The "now" line of the Run tab: which step of how many, the line the step said last, and a bar when the step knows its total. Informs only. */
export function NowLine({ now }: { now: Now }) {
  const what = now.kind === "run" && now.step !== null ? `Step ${now.step} of ${now.of} · ${now.title}` : now.title;
  const total = now.total !== null && now.total > 0 ? now.total : null;
  const done = Math.min(now.done ?? 0, total ?? 0);
  return (
    <section className="rn-now" aria-label="Now">
      <div className="nw">
        <b>{what}</b>
        {progressWords(now) ? <span className="n">{progressWords(now)}</span> : null}
      </div>
      <p className="line" role="status">
        {now.line}
      </p>
      {total !== null ? (
        <div className="bar" role="progressbar" aria-label={`${now.title}, how far`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          <i style={{ width: `${Math.round((done / total) * 100)}%` }} />
        </div>
      ) : null}
    </section>
  );
}

/** What happened, line by line. It scrolls to the newest line while it grows, unless the person scrolled up. */
export function LogPane({ lines, title, empty }: { lines: LogLine[]; title: string; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);
  return (
    <section className="rn-log" aria-labelledby="rn-log-h">
      <h3 id="rn-log-h">{title}</h3>
      <p className="sm">Every line as it happens. It stays after the run.</p>
      <div
        className="log"
        ref={box}
        tabIndex={0}
        role="log"
        aria-label="What is happening"
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length === 0 ? (
          <p className="sm">{empty}</p>
        ) : (
          lines.map((l) => (
            <div key={l.id} className={l.level}>
              <span className="t">{clock(l.at)}</span>
              {l.text}
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/** The lines of a smaller job: read when its row opens, and again while it runs. */
function JobLines({ job }: { job: JobView }) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getJob(job.id).then(
      (v) => alive && setLines(v.lines),
      (e: unknown) => alive && setError(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [job.id, job.line, job.status]);
  if (error) return <p className="sm bad">The lines did not load: {error}</p>;
  if (!lines) return <p className="sm">Reading the lines…</p>;
  return (
    <div className="log small" role="log" aria-label={`Lines of ${job.title}`}>
      {lines.map((l) => (
        <div key={l.id} className={l.level}>
          <span className="t">{clock(l.at)}</span>
          {l.text}
        </div>
      ))}
    </div>
  );
}

function JobRow({ job }: { job: JobView }) {
  const [open, setOpen] = useState(false);
  const running = job.status === "running";
  const result = running ? `running${job.total ? ` · ${job.done ?? 0} of ${job.total}` : ""}${job.line ? ` · ${job.line}` : ""}` : job.result || job.status;
  return (
    <tr>
      <td data-label="When">{running ? hhmm(job.startedAt) : readWords(job.startedAt).replace(/^tonight |^today /, "")}</td>
      <td data-label="What">
        {job.title}{" "}
        <button type="button" className="lnk" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "hide lines" : "lines"}
        </button>
        {open ? <JobLines job={job} /> : null}
      </td>
      <td data-label="Result" className={running ? "" : job.status === "failed" ? "bad" : job.status === "stopped" ? "warn" : "ok"}>
        {result}
      </td>
    </tr>
  );
}

/** Anything started outside a full run: score N from Today, search more sources, an offices request. */
export function SmallJobs({ jobs }: { jobs: JobView[] }) {
  return (
    <section className="rn-jobs" aria-labelledby="rn-jobs-h">
      <h3 id="rn-jobs-h">Smaller jobs</h3>
      <p className="sm">Anything started from Today lands here too, not only the night.</p>
      {jobs.length === 0 ? (
        <p className="sm">None yet. Score postings on Today, search more sources or ask for a company&apos;s offices, and the job is listed here.</p>
      ) : (
        <div className="tw">
          <table className="t stack">
            <caption className="sr">Smaller jobs, newest first.</caption>
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <JobRow key={j.id} job={j} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The log of the smaller job that runs now: its lines come with each change of its line. */
export function RunningJobLog({ now }: { now: Now }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  useEffect(() => {
    let alive = true;
    getJob(now.id).then(
      (v) => alive && setLines(v.lines),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [now.id, now.line]);
  return <LogPane lines={lines} title={`What is happening · ${now.title}`} empty="No lines yet." />;
}
