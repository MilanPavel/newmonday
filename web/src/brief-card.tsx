import { useId, useState, type ReactNode } from "react";
import type { Today } from "./api.ts";
import { RefusedHelp } from "./researcher.tsx";
import { dayWords, type Problem } from "./words.ts";

const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function dueWord(date: string, now: Date): string {
  const today = dayOf(now);
  if (date === today) return "due today";
  const d = new Date(`${date}T12:00:00`);
  const text = dayWords(d.toISOString());
  return date < today ? `was due ${text}` : `due ${text}`;
}

/** What needs the person: drafts that wait for their review and cards whose next date has come. Each leads to its place. Nothing is shown when nothing needs them. */
export function NeedsYou({ needs, now }: { needs: Today["needs"]; now: Date }) {
  const total = needs.drafts.length + needs.due.length;
  if (total === 0) return null;
  return (
    <aside className="t-needs" aria-labelledby="needs-h">
      <h2 id="needs-h">
        Needs you · <b>{total}</b>
      </h2>
      <ul>
        {needs.drafts.map((d) => (
          <li key={`d${d.id}`}>
            <a className="t-need" href={`#studio/${d.posting}`}>
              <span className="k k-draft">draft</span>
              <span>
                {d.title}, {d.company}
                <small>golem&apos;s draft waits for your review</small>
              </span>
            </a>
          </li>
        ))}
        {needs.due.map((c) => (
          <li key={`c${c.id}`}>
            <a className="t-need" href="#pipeline">
              <span className="k k-due">due</span>
              <span>
                {c.title}, {c.company}
                <small>
                  {c.nextStep || "next step"} · {dueWord(c.nextDate, now)}
                </small>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** One problem: the sentence, what to do, and golem's own text behind "technical details" (closed; shown once, whole, wrapping). */
function ProblemItem({ p }: { p: Problem }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className="t-prob">
      <b>{p.what}</b>
      {p.refused ? <RefusedHelp /> : p.todo ? <span className="t-do">{p.todo}</span> : <a className="t-do" href="#admin/run">See what happened in Runs and log</a>}
      {p.raw ? (
        <>
          <button type="button" className="t-tlink t-tech" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            technical details
          </button>
          <pre className="t-raw" id={id} hidden={!open}>
            {p.raw}
          </pre>
        </>
      ) : null}
    </li>
  );
}

/** The problems of the last night, each one plain sentence and what to do. Nothing when the night had none. */
export function Problems({ list }: { list: Problem[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="t-probs" aria-label="What went wrong">
      {list.map((p) => (
        <ProblemItem key={`${p.key}-${p.what}`} p={p} />
      ))}
    </ul>
  );
}

type CardProps = {
  /** "h1" at the top of the list; "p" when the card is the panel of the map view (the strip holds the page's h1). */
  heading: "h1" | "p";
  headline: string;
  date: string;
  /** "brief of 2 Nov" when the brief is not today's. */
  stale: string | null;
  body: ReactNode;
  /** The night line, its history and the problems under it. */
  night: ReactNode;
  /** Notes in place: a run's error, golem not reachable, old data. */
  notes: ReactNode;
  /** The card is folded to its headline and the night line until "read the brief" opens it (when the list and the map share the screen). */
  fold?: boolean;
};

/** The brief card: headline, date, the whole brief, the night's line and what went wrong. First in the list column; it scrolls away with the list. */
export function BriefCard({ heading, headline, date, stale, body, night, notes, fold = false }: CardProps) {
  const H = heading;
  const [open, setOpen] = useState(false);
  const id = useId();
  const shut = fold && !open;
  return (
    <section className="t-card" aria-label="The brief">
      <H className="t-hl" {...(heading === "h1" ? { id: "view-title" } : {})}>
        {headline}
      </H>
      <p className="t-date">
        {date}
        {stale ? <span> · {stale}</span> : null}
      </p>
      {fold ? (
        <button type="button" className="t-tlink t-fold" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "fold the brief" : "read the brief"}
        </button>
      ) : null}
      <div id={id} hidden={shut}>
        {body ? <p className="t-brief">{body}</p> : null}
        {notes}
      </div>
      {night}
    </section>
  );
}

type StripProps = {
  headline: string;
  /** One chip: how the night went ("✓ night 02:00", "✗ night failed"). */
  night: { text: string; bad: boolean } | null;
  needs: number;
  open: boolean;
  onToggle: () => void;
  panelId: string;
};

/** The map view's one-line headline: it opens the brief in a small panel over the map and closes it again. */
export function BriefStrip({ headline, night, needs, open, onToggle, panelId }: StripProps) {
  return (
    <div className="t-bstrip">
      <h1 id="view-title">{headline}</h1>
      <button type="button" className="t-tlink" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        {open ? "close" : "read the brief"}
      </button>
      <div className="t-bchips">
        {night ? <span className={night.bad ? "t-chipn bad" : "t-chipn"}>{night.text}</span> : null}
        {needs > 0 ? (
          <span className="t-chipn">
            <b>{needs}</b> {needs === 1 ? "needs" : "need"} you
          </span>
        ) : null}
      </div>
    </div>
  );
}
