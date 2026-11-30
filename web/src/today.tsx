import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fetchToday, followNight, runNight, type Night, type Stats, type Today, type TodayMatch } from "./api.ts";
import { MatchesPane, type Opened } from "./matches-pane.tsx";
import { NightLine } from "./night-line.tsx";
import { dateLine, dayWords, hourText, message, plural } from "./words.ts";

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** golem's text, as text. A company the brief names that is one of the night's best matches becomes a link that opens it. */
function Linked({ text, top, onOpen }: { text: string; top: TodayMatch[]; onOpen: (m: TodayMatch, from: HTMLElement) => void }) {
  // "Senior Data Engineer at Harbor Labs" links as a whole when the brief says it so; else the company alone.
  const byName = new Map<string, TodayMatch>();
  for (const m of top) {
    if (m.company.trim().length <= 2) continue;
    if (!byName.has(`${m.title} at ${m.company}`)) byName.set(`${m.title} at ${m.company}`, m);
    if (!byName.has(m.company)) byName.set(m.company, m);
  }
  if (byName.size === 0) return <>{text}</>;
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const parts = text.split(new RegExp(`(${names.map(escape).join("|")})`));
  const used = new Set<string>();
  return (
    <>
      {parts.map((part, i) => {
        const m = i % 2 === 1 && !used.has(part) ? byName.get(part) : undefined;
        if (!m) return <Fragment key={i}>{part}</Fragment>;
        used.add(part);
        return (
          <button key={i} type="button" className="t-inline" onClick={(e) => onOpen(m, e.currentTarget)}>
            {part}
          </button>
        );
      })}
    </>
  );
}

/** golem's brief in at most three lines; "more" opens the rest in place and "less" closes it. A brief that fits shows no control. */
function Brief({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Measured while it is clamped; once open, what was known stays (the width decides again on a resize).
    const measure = () => {
      if (!open) setLong(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, children]);
  return (
    <div className={open ? "t-briefbox open" : "t-briefbox"}>
      <p className={open ? "t-brief open" : "t-brief"} id={id} ref={ref}>
        {children}
      </p>
      {long || open ? (
        <button type="button" className="t-tlink t-bmore" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "less" : "more"}
        </button>
      ) : null}
    </div>
  );
}

const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function dueWord(date: string, now: Date): string {
  const today = dayOf(now);
  if (date === today) return "due today";
  const d = new Date(`${date}T12:00:00`);
  const text = dayWords(d.toISOString());
  return date < today ? `was due ${text}` : `due ${text}`;
}

/** What needs the person: drafts that wait for their review and cards whose next date has come. Each leads to its place. */
function NeedsYou({ needs, now }: { needs: Today["needs"]; now: Date }) {
  const total = needs.drafts.length + needs.due.length;
  return (
    <aside className="t-needs" aria-labelledby="needs-h">
      <h2 id="needs-h">
        Needs you{total ? <> · <b>{total}</b></> : null}
      </h2>
      {total === 0 ? <p className="t-nonee">Nothing needs you right now. A draft that waits for your review, or a card whose date has come, shows up here.</p> : null}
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

/** The Today page: the brief as the headline with the night line, what needs you, and one list of matches with its map and drawer. */
export function TodayScreen({ stats, onChange }: { stats: Stats; onChange: () => void }) {
  const [today, setToday] = useState<Today | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [live, setLive] = useState<Night | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [reload, setReload] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const [now] = useState(() => new Date());

  const load = useCallback(async () => {
    try {
      const t = await fetchToday();
      if (alive.current) setToday(t);
      return t;
    } catch (e) {
      if (alive.current) setFailed(message(e));
      return null;
    }
  }, []);

  /** Show the night as it changes; when it ends, read the page again, the list too. */
  const follow = useCallback(async () => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await followNight((n) => alive.current && setLive(n), ctl.signal);
    } catch (e) {
      if (!ctl.signal.aborted && alive.current) setError(`Lost the night's progress: ${message(e)}`);
    }
    if (ctl.signal.aborted || !alive.current) return;
    setLive(null);
    await load();
    setReload((n) => n + 1);
    onChange();
  }, [load, onChange]);

  useEffect(() => {
    alive.current = true;
    fetchToday().then(
      (t) => {
        if (!alive.current) return;
        setToday(t);
        if (t.night?.status === "running") {
          setLive(t.night);
          void follow();
        }
      },
      (e: unknown) => alive.current && setFailed(message(e)),
    );
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async () => {
    setError(null);
    if (live?.status === "running") {
      setError("A night is running already; the line above follows it and the page reads again when it ends.");
      return;
    }
    try {
      setLive(await runNight());
      void follow();
    } catch (e) {
      setError(message(e));
    }
  };

  if (!today) {
    return (
      <div className="t-page">
        <h1 className="sr">Today</h1>
        <p className="t-load" role={failed ? "alert" : "status"}>
          {failed ? "The server did not answer. Start it with `just run`." : "Reading…"}
        </p>
      </div>
    );
  }

  const running = live !== null && live.status === "running";
  const last = today.night && today.night.status !== "running" ? today.night : (today.log.find((n) => n.status !== "running") ?? null);
  const first = today.log.length === 0 && !running;
  const brief = today.brief;
  const staleBrief = today.brief && new Date(today.brief.at).toDateString() !== now.toDateString();
  const openMatch = (m: TodayMatch, from: HTMLElement | null) => setOpened({ id: m.posting, hint: `${m.title}, ${m.company}`, from });
  // The server says how old the data is in one line; only a warning belongs on the page (older than, or sources that need a look).
  const fresh = today.fresh ?? "";
  const freshWarns = /older than/.test(fresh);

  let headline: string;
  let body: ReactNode;
  if (first) {
    headline = "Nothing has run yet.";
    body = (
      <>
        Tonight at {hourText(today.hour)} newMonday reads the feeds, picks what is new and your kind of role, and has golem score {today.budget > 0 ? `up to ${plural(today.budget, "posting")}` : "nothing (the budget is 0)"} against your profile. In the morning this page holds a short brief and the matches that made the cut.
        {!today.confirmed ? (
          <>
            {" "}
            Nothing is scored until you confirm a profile. <a href="#start">Start with your CV</a>.
          </>
        ) : null}
      </>
    );
  } else if (brief) {
    headline = brief.headline;
    body = brief.text ? <Linked text={brief.text} top={today.top} onOpen={openMatch} /> : null;
  } else {
    headline = "No brief this morning.";
    body = last && last.status === "failed" ? "The last night failed before golem could write one; the line below says why." : last ? "The last night scored nothing, so golem had nothing to write about." : "No night has scored anything yet.";
  }

  return (
    <div className="t-page">
      <div className="t-band">
        <div className="t-lead">
          <div className="t-head">
            <h1 id="view-title">{headline}</h1>
            <p className="t-date">
              {dateLine(now)}
              {staleBrief && today.brief ? <span> · brief of {dayWords(today.brief.at)}</span> : null}
            </p>
          </div>
          {body ? <Brief>{body}</Brief> : null}
          <NightLine live={live} last={last} log={today.log} hour={today.hour} first={first} now={now} onRun={() => void run()} />
          {error ? (
            <p className="t-nnote bad" role="alert">
              {error}
            </p>
          ) : null}
          {!today.golem.available ? (
            <p className="t-nnote" role="status">
              golem is not reachable{today.golem.reason ? `: ${today.golem.reason}` : ""}. A night still reads the feeds; it says that scoring was skipped.
            </p>
          ) : null}
          {freshWarns ? <p className="t-nnote warn">{fresh}</p> : null}
        </div>
        <NeedsYou needs={today.needs} now={now} />
      </div>
      <MatchesPane home={stats.home} opened={opened} onOpen={setOpened} onClose={() => setOpened(null)} onChange={onChange} reload={reload} />
    </div>
  );
}

