import { useCallback, useEffect, useRef, useState } from "react";
import { fetchToday, followNight, runNight, type Night, type NightStep, type Today, type TodayMatch } from "./api.ts";

const fmt = (n: number) => n.toLocaleString("en");
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const hourText = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** "1 Dec, 02:00", in the reader's time. */
const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};

const MARK: Record<NightStep["status"], string> = { waiting: "·", running: "…", done: "✓", failed: "✗", skipped: "–" };
const TRIGGER: Record<Night["trigger"], string> = { timer: "on schedule", manual: "started by you", "catch-up": "at start, after a missed night" };

/** What a night did, in one line. */
function summary(n: Night): string {
  if (n.status === "running") return "Under way";
  const parts = [`${plural(n.feeds, "feed")} read`, `${fmt(n.added)} new`];
  if (n.picked > 0 || n.scored > 0) parts.push(`${fmt(n.scored)} of ${fmt(n.picked)} scored`);
  if (n.cost !== null) parts.push(`cost ${n.cost.toFixed(2)}`);
  return parts.join(", ");
}

function StepList({ steps }: { steps: NightStep[] }) {
  return (
    <ul className="steps">
      {steps.map((s) => (
        <li key={s.key} className={s.status === "failed" ? "bad" : s.status === "done" ? "ok" : undefined}>
          <i>{MARK[s.status]}</i> <b>{s.title}</b>
          {s.note ? `: ${s.note}` : ""}
        </li>
      ))}
    </ul>
  );
}

function Progress({ night }: { night: Night }) {
  return (
    <div className="card" role="status" aria-live="polite">
      <h2 className="ptitle">The night shift is running</h2>
      <StepList steps={night.steps} />
    </div>
  );
}

function MatchLine({ m, note }: { m: TodayMatch; note?: string }) {
  return (
    <li>
      <a className="mrow" href="#today/matches">
        <span className="mscore">
          <b>{m.score}</b>
          <small>of 100</small>
        </span>
        <span className="mmain">
          <b className="mtitle">{m.title}</b>
          <span>
            {m.company}
            {m.place ? ` · ${m.place}` : ""}
          </span>
          {note ? <span className="faint">{note}</span> : null}
        </span>
        <span className={`tag verdict ${m.verdict}`}>{m.verdict}</span>
      </a>
    </li>
  );
}

function NeedsYou({ today }: { today: Today }) {
  const { strong, drafts, due } = today.needs;
  const none = strong.length + drafts.length + due.length === 0;
  return (
    <section className="card" aria-labelledby="needs-h">
      <h2 className="ptitle" id="needs-h">
        Needs you
      </h2>
      {none ? <p className="faint">Nothing needs you right now.</p> : null}
      {drafts.length ? (
        <ul className="plain todo">
          {drafts.map((d) => (
            <li key={`d${d.id}`}>
              <a href={`#studio/${d.posting}`}>
                Draft for {d.title}, {d.company}
              </a>{" "}
              <span className="faint">waits for your review</span>
            </li>
          ))}
        </ul>
      ) : null}
      {due.length ? (
        <ul className="plain todo">
          {due.map((c) => (
            <li key={`c${c.id}`}>
              <a href="#pipeline">
                {c.title}, {c.company}
              </a>{" "}
              <span className="faint">
                {c.nextStep ? `${c.nextStep}, ` : "next step "}due {c.nextDate}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {strong.length ? (
        <>
          <p className="muted">Strong matches you have not moved or sent away:</p>
          <ul className="mlist">
            {strong.map((m) => (
              <MatchLine key={m.posting} m={m} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function Log({ log }: { log: Night[] }) {
  return (
    <section className="card" aria-labelledby="log-h">
      <h2 className="ptitle" id="log-h">
        The last nights
      </h2>
      <ul className="plain nightlog">
        {log.map((n) => (
          <li key={n.id} className={n.status === "failed" ? "bad" : undefined}>
            <b>{when(n.startedAt)}</b> <span className="faint">{TRIGGER[n.trigger]}</span>
            <br />
            {summary(n)}
            {n.status === "failed" ? <span className="steps bad"> failed</span> : null}
            {n.steps
              .filter((s) => s.status === "failed" || s.status === "skipped")
              .map((s) => (
                <span key={s.key} className={s.status === "failed" ? "faint bad" : "faint"}>
                  <br />
                  {s.title.toLowerCase()}: {s.note || s.status}
                </span>
              ))}
            {n.error ? (
              <span className="faint bad">
                <br />
                {n.error}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Today screen: the brief, the top matches, what needs you, and the last nights. */
export function TodayScreen({ onChange }: { onChange: () => void }) {
  const [today, setToday] = useState<Today | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [live, setLive] = useState<Night | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);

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

  /** Show the night as it changes; when it ends, read the screen again. */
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
    // Once, when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async () => {
    setError(null);
    try {
      setLive(await runNight());
      void follow();
    } catch (e) {
      setError(message(e));
    }
  };

  if (!today) return <p className="cmt">{failed ? "The server did not answer. Start it with `just run`." : "Reading…"}</p>;
  const running = live !== null && live.status === "running";
  const last = today.night;
  const first = today.log.length === 0 && !running;
  const button = (
    <button className="btn" type="button" disabled={running} onClick={() => void start()}>
      {running ? "Running…" : "Run the night shift now"}
    </button>
  );
  return (
    <>
      {error ? (
        <p className="steps bad" role="alert">
          {error}
        </p>
      ) : null}
      {!today.golem.available ? (
        <p className="hidnote" role="status">
          golem is not reachable{today.golem.reason ? `: ${today.golem.reason}` : ""}. The night shift still reads the feeds and says that scoring was skipped.
        </p>
      ) : null}
      {running && live ? <Progress night={live} /> : null}
      {first ? (
        <section className="card" aria-labelledby="first-h">
          <h2 className="ptitle" id="first-h">
            Nothing has run yet
          </h2>
          <p className="lede">
            Tonight at {hourText(today.hour)} newmonday reads the feeds, picks what is new and your kind of role, and has golem score {today.budget > 0 ? `up to ${plural(today.budget, "posting")}` : "nothing (the budget is 0)"} against your profile. In the morning this page holds a short brief and the few jobs that made the cut.
          </p>
          {!today.confirmed ? (
            <p className="muted">
              Nothing is scored until you confirm a profile. <a href="#start">Start with your CV</a>.
            </p>
          ) : null}
          <div className="row">{button}</div>
          <span className="cmt">// or wait: it starts by itself.</span>
        </section>
      ) : (
        <>
          <section className="card" aria-labelledby="brief-h">
            <h2 className="ptitle" id="brief-h">
              The brief
            </h2>
            {today.fresh ? <p className="faint">{today.fresh}</p> : null}
            {today.brief ? (
              <>
                <p className="brief">{today.brief.text}</p>
                <span className="cmt">// written by golem, {when(today.brief.at)}, from the best postings of that night.</span>
              </>
            ) : (
              <p className="faint">There is no brief yet: {last && last.status !== "running" ? "the last night scored nothing." : "no night has scored anything."}</p>
            )}
            <div className="row">
              {button}
              <span className="faint">
                {last && last.status !== "running" ? `Last night: ${summary(last)}. ` : ""}
                Next: {hourText(today.hour)}.
              </span>
            </div>
          </section>
          {today.top.length ? (
            <section className="card" aria-labelledby="top-h">
              <div className="row head">
                <h2 className="ptitle grow" id="top-h">
                  The top of the night
                </h2>
                <a className="lnk" href="#today/matches">
                  All matches
                </a>
              </div>
              <ul className="mlist">
                {today.top.map((m) => (
                  <MatchLine key={m.posting} m={m} />
                ))}
              </ul>
            </section>
          ) : null}
          <NeedsYou today={today} />
          <Log log={today.log} />
        </>
      )}
    </>
  );
}
