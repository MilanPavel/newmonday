import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import "./drill.css";
import { endDrill, fetchDrillOf, markPractised, nextQuestion, runTurn, startDrill, stopTurn, type Drill, type DrillAnswer, type Feedback, type Verdict } from "./drill-api.ts";
import { fetchPack, type GolemState } from "./prep-api.ts";
import { drillHash, packHash, type DrillAsk } from "./routes.ts";
import { message } from "./words.ts";

type Target = { kind: "card"; application: number } | { kind: "usual" };

const p2 = (n: number): string => String(n).padStart(2, "0");
/** 102 s as "1:42". */
export const clock = (s: number): string => `${Math.floor(s / 60)}:${p2(s % 60)}`;
/** 160 s as "2 min 40 s". */
const spoken = (s: number): string => {
  if (s < 60) return `${s} s`;
  return s % 60 === 0 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
const wordsOf = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
/** A point as a line of a list: it starts with a capital. */
const up = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The bar of a verdict, in the width the design draws. */
const WIDTH: Record<Verdict, string> = { strong: "90%", ok: "60%", thin: "30%" };

/** The company in a line's label: "Fits Harbor" for "Harbor Labs". */
const shortCompany = (company: string): string => {
  const first = company.trim().split(/\s+/)[0] ?? "";
  return first.length > 12 ? `${first.slice(0, 11)}…` : first;
};

/** The minute marks a screen reader hears, once each: never the seconds. */
const MARKS: { at: number; say: string }[] = [
  { at: 600, say: "10 minutes left" },
  { at: 300, say: "5 minutes left" },
  { at: 60, say: "1 minute left" },
  { at: 0, say: "Time is up. Finish your answer: nothing is cut off." },
];

/**
 * The clock of the session. `left` is the seconds left, counted from the server's clock when the drill was read (the page's own clock
 * may be wrong), and negative when the time is up: nothing is cut off then. It stops when the drill is done. `said` is the line for
 * the polite status region: a minute mark, said once, so a screen reader never hears the seconds go by.
 */
function useClock(drill: Drill | null): { left: number | null; said: string } {
  const [state, setState] = useState<{ left: number | null; said: string }>({ left: null, said: "" });
  const startedAt = drill?.startedAt;
  const now = drill?.now;
  const minutes = drill?.minutes;
  const open = drill?.status === "open";
  useEffect(() => {
    if (startedAt === undefined || now === undefined || minutes === undefined) return;
    const skew = Date.parse(now) - Date.now();
    const end = Date.parse(startedAt) + minutes * 60_000;
    const read = () => Math.ceil((end - (Date.now() + skew)) / 1000);
    const marked = new Set<number>();
    let first = true;
    const step = () => {
      const left = read();
      let said = "";
      if (open) {
        for (const m of MARKS) {
          if (left > m.at || marked.has(m.at)) continue;
          marked.add(m.at);
          // A mark already behind us when the drill opens (a reload) is not announced: the time-up line is on the screen.
          if (!first && left > m.at - 5) said = m.say;
        }
      }
      first = false;
      setState((s) => ({ left, said: said || s.said }));
    };
    const soon = setTimeout(step, 0);
    const tick = open ? setInterval(step, 1000) : undefined;
    return () => {
      clearTimeout(soon);
      if (tick) clearInterval(tick);
    };
  }, [startedAt, now, minutes, open]);
  return state;
}

function Rubric({ f, company, usual }: { f: Feedback; company: string; usual: boolean }) {
  const rows: [string, { verdict: Verdict; note: string }][] = [
    ["Structure", f.structure],
    ["Specifics", f.specifics],
    [usual ? "To the point" : `Fits ${shortCompany(company) || "the role"}`, f.fit],
    ["Length", f.length],
  ];
  return (
    <>
      <div className="rub">
        {rows.map(([label, line]) => (
          <div key={label} className="rub-row">
            <span>{label}</span>
            <b style={{ "--v": WIDTH[line.verdict] } as React.CSSProperties} aria-hidden="true" />
            <span>
              <span className="sr">{line.verdict}: </span>
              {line.note}
            </span>
          </div>
        ))}
      </div>
      <p className="fb">
        <b>Strong:</b> {f.strong} <b>Thin:</b> {f.thin}
      </p>
    </>
  );
}

/** The latest answer with feedback before the one being answered. */
const lastFeedback = (d: Drill): DrillAnswer | null => [...d.answers].filter((a) => a.slot < d.position && a.feedback !== null).sort((a, b) => b.slot - a.slot)[0] ?? null;

function Summary({ drill, target, onAgain, again }: { drill: Drill; target: Target; onAgain: () => void; again: boolean }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const answered = drill.answers.filter((a) => a.outcome === "answered");
  const marked = drill.answers.filter((a) => a.outcome === "marked");
  const skipped = drill.answers.filter((a) => a.outcome === "skipped");
  const rated = answered.filter((a) => a.feedback !== null);
  const used = drill.endedAt ? Math.max(0, Math.round((Date.parse(drill.endedAt) - Date.parse(drill.startedAt)) / 1000)) : 0;
  const did = answered.length + marked.length;
  const title = did === 0 ? "Nothing answered this time" : `Done: ${did} of ${plural(drill.questions.length, "question")} practised`;
  const bits = [skipped.length ? `${skipped.length} skipped` : "", `${spoken(used)} of ${drill.minutes} min`].filter(Boolean).join(" · ");
  return (
    <>
      <div className="date">Rehearsal · finished</div>
      <h2 ref={head} tabIndex={-1} className="dr-q">
        {title}
      </h2>
      <p className="sm">{bits}</p>
      <h3 className="dr-h">What was strong</h3>
      {rated.length ? (
        <ul className="dr-pts">
          {rated.map((a) => (
            <li key={a.slot}>
              {up(a.feedback!.strong)}
              <small>{a.text}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dr-none">{did === 0 ? "No question was answered." : "No feedback came this time, so there is nothing to list."}</p>
      )}
      <h3 className="dr-h">What to work on</h3>
      {rated.length ? (
        <ul className="dr-pts thin">
          {rated.map((a) => (
            <li key={a.slot}>
              {up(a.feedback!.thin)}
              <small>{a.text}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dr-none">{did === 0 ? "Start with the first question next time." : "Practise them again with golem running to get this list."}</p>
      )}
      <h3 className="dr-h">The questions</h3>
      <ul className="dr-qs">
        {drill.questions.map((q) => {
          const a = drill.answers.find((x) => x.slot === q.slot);
          const chip = !a ? "not reached" : a.outcome === "skipped" ? "skipped" : a.outcome === "marked" ? "marked practised" : a.state ?? "answered";
          const tone = a?.outcome === "answered" && a.state ? a.state : "none";
          return (
            <li key={q.slot}>
              <span>{q.text}</span>
              <em className={`dr-chip ${tone}`}>{chip}</em>
            </li>
          );
        })}
      </ul>
      <div className="dr-act">
        <a className="pr-btn p" href={packHash(target)}>
          Back to the pack
        </a>
        <button type="button" className="pr-btn g" onClick={onAgain} aria-busy={again}>
          Rehearse again
        </button>
      </div>
    </>
  );
}

type Turn = { running: boolean; reply: string; error: string | null; stopped: boolean };
const IDLE: Turn = { running: false, reply: "", error: null, stopped: false };

/**
 * The drill: a panel over the pack (a full screen on a phone) that asks the pack's questions one by one against a clock for the
 * whole session, plays the interviewer, and rates each answer. It never blocks: without golem the person practises against the
 * clock and marks the question practised; a clock that runs out says so and lets them finish.
 */
export function DrillPanel(props: { target: Target; packId: number | null; ask: DrillAsk; golem: GolemState | null; onChanged: () => void }) {
  const [tries, setTries] = useState(0);
  const { packId, ask } = props;
  // A new pack, a new address or "Try again" opens it afresh: the body's state starts over with its key.
  return <DrillBody key={`${packId ?? "none"}:${ask.mode === "question" ? `q${ask.question}` : ask.mode}:${tries}`} {...props} retry={() => setTries((n) => n + 1)} />;
}

type Load = { status: "loading" } | { status: "ready" } | { status: "empty"; why: string } | { status: "error"; message: string };

function DrillBody({ target, packId, ask, golem, onChanged, retry }: { target: Target; packId: number | null; ask: DrillAsk; golem: GolemState | null; onChanged: () => void; retry: () => void }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [drill, setDrill] = useState<Drill | null>(null);
  const [golemNow, setGolemNow] = useState<GolemState | null>(golem);
  const [text, setText] = useState("");
  const [turn, setTurn] = useState<Turn>(IDLE);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const answerBox = useRef<HTMLTextAreaElement>(null);
  const feedbackHead = useRef<HTMLHeadingElement>(null);
  const abort = useRef<AbortController | null>(null);
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });

  // Open: go on with the pack's open drill, or start one.
  useEffect(() => {
    if (packId === null) return;
    let alive = true;
    const why = async (err: unknown): Promise<Load> => {
      // A pack with no question has nothing to rehearse: that is a state of its own, not a failure.
      try {
        const p = await fetchPack(packId);
        if (p.questions.length === 0) return { status: "empty", why: p.status === "building" ? "golem is still building this pack; the questions come when it is done." : p.status === "waiting" ? "golem has not built this pack yet." : "This pack has no question yet." };
      } catch {
        // the reason below is the one to show
      }
      return { status: "error", message: message(err) };
    };
    (async () => {
      try {
        let got: { drill: Drill; golem: GolemState } | null = null;
        if (ask.mode !== "question") {
          const found = await fetchDrillOf(packId);
          if (found.drill && (found.drill.status === "open" || ask.mode === "resume")) got = { drill: found.drill, golem: found.golem };
          else if (alive) setGolemNow(found.golem);
        }
        if (!got) {
          got = await startDrill(packId, ask.mode === "question" ? { first: ask.question } : {});
          // The address says where the drill is, so a reload goes on with it instead of starting another.
          if (ask.mode !== "resume") history.replaceState(null, "", drillHash(target));
        }
        if (!alive) return;
        setDrill(got.drill);
        setGolemNow(got.golem);
        setLoad({ status: "ready" });
      } catch (e) {
        const next = await why(e);
        if (alive) setLoad(next);
      }
    })();
    return () => {
      alive = false;
    };
    // The key of this body is the pack and the address: it opens once for each.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => abort.current?.abort(), []);

  const { left, said } = useClock(drill);
  const open = drill?.status === "open";
  const here = drill?.answers.find((a) => a.slot === drill.position) ?? null;
  const reviewing = open && here !== null && !editing && !turn.running;
  const answering = open && !reviewing;
  const slot = drill?.position ?? 0;

  // Focus goes to the answer box on every question, and to the feedback once an answer has it.
  useEffect(() => {
    if (load.status !== "ready") return;
    if (answering && !turn.running) answerBox.current?.focus({ preventScroll: true });
  }, [load.status, slot, answering, turn.running, editing]);
  useEffect(() => {
    if (reviewing) feedbackHead.current?.focus({ preventScroll: true });
  }, [reviewing, slot]);

  const take = useCallback((d: Drill) => {
    setDrill(d);
    changed.current();
  }, []);
  const fail = (e: unknown) => setProblem(message(e));

  const send = async () => {
    if (!drill || turn.running) return;
    const answer = text.trim();
    if (answer === "") {
      setProblem("Write your answer first.");
      answerBox.current?.focus();
      return;
    }
    setProblem(null);
    setEditing(false);
    setTurn({ running: true, reply: "", error: null, stopped: false });
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await runTurn(
        drill.id,
        answer,
        (out) => {
          if (out.kind === "delta") setTurn((t) => ({ ...t, reply: t.reply + out.text }));
          else if (out.kind === "done") {
            take(out.drill);
            setText("");
            setTurn(IDLE);
          } else if (out.kind === "stopped") {
            setDrill(out.drill);
            setText(out.restore);
            setTurn({ ...IDLE, stopped: true });
          } else {
            setText(out.restore ?? answer);
            setTurn({ ...IDLE, error: out.message });
          }
        },
        ctl.signal,
      );
    } catch (e) {
      setTurn({ ...IDLE, error: message(e) });
    }
  };
  const stop = () => {
    if (!drill) return;
    abort.current?.abort();
    void stopTurn(drill.id).catch(() => undefined);
    setTurn({ ...IDLE, stopped: true });
  };
  const go = async (job: Promise<Drill>) => {
    setBusy(true);
    setProblem(null);
    try {
      const d = await job;
      take(d);
      setText("");
      setEditing(false);
      setTurn(IDLE);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void send();
    }
  };
  const restart = () => {
    setAgain(true);
    startDrill(packId!).then(
      (r) => {
        history.replaceState(null, "", drillHash(target));
        setDrill(r.drill);
        setGolemNow(r.golem);
        setAgain(false);
      },
      (e: unknown) => {
        setAgain(false);
        fail(e);
      },
    );
  };

  const close = (
    <a className="dr-x" href={packHash(target)} aria-label="Close the rehearsal and go back to the pack">
      <span aria-hidden="true">×</span>
    </a>
  );
  const back = (
    <a className="dr-back" href={packHash(target)}>
      ← Back to the pack
    </a>
  );
  const frame = (children: React.ReactNode, busyFlag = false) => (
    <aside className="dr" aria-label="Rehearsal" aria-busy={busyFlag}>
      {close}
      {back}
      {children}
    </aside>
  );

  if (packId !== null && load.status === "loading") return frame(<p className="dr-load" role="status">Opening the rehearsal…</p>, true);
  if (packId === null)
    return frame(
      <>
        <div className="date">Rehearsal</div>
        <h2 className="dr-q">{target.kind === "usual" ? "The usual questions have no pack yet" : "This card has no prep pack yet"}</h2>
        <p className="dr-p">The rehearsal asks the questions of a prep pack. Build the pack first; it takes a few minutes, and you can come back to this page after.</p>
        <div className="dr-act">
          <a className="pr-btn p" href={packHash(target)}>
            Back to the pack
          </a>
        </div>
      </>,
    );
  if (load.status === "empty")
    return frame(
      <>
        <div className="date">Rehearsal</div>
        <h2 className="dr-q">No questions to rehearse yet</h2>
        <p className="dr-p">
          {load.why} You can also write one of your own in the pack, under Likely questions, and rehearse that.
        </p>
        <div className="dr-act">
          <a className="pr-btn p" href={packHash(target)}>
            Back to the pack
          </a>
        </div>
      </>,
    );
  if (load.status === "error" || !drill)
    return frame(
      <div role="alert">
        <div className="date">Rehearsal</div>
        <h2 className="dr-q">The rehearsal did not open</h2>
        <p className="dr-p">{load.status === "error" ? load.message : "Something went wrong."}</p>
        <div className="dr-act">
          <button type="button" className="pr-btn p" onClick={retry}>
            Try again
          </button>
          <a className="pr-btn g" href={packHash(target)}>
            Back to the pack
          </a>
        </div>
      </div>,
    );

  const status = <div className="sr" role="status" aria-live="polite">{said}</div>;
  if (drill.status === "done") return frame(<><Summary drill={drill} target={target} onAgain={restart} again={again} />{status}</>);

  const q = drill.questions[slot]!;
  const total = drill.questions.length;
  const up = left !== null && left <= 0;
  const awayNote = golemNow && !golemNow.available;
  const prev = answering && !turn.running ? lastFeedback(drill) : null;
  const words = wordsOf(text);
  const timeLine = left === null ? null : up ? "time is up" : `${clock(left)} left`;
  const last = slot + 1 >= total;

  return frame(
    <>
      <div className="date">
        Rehearsal · question {slot + 1} of {total}
        {timeLine ? <> · <span className={up ? "dr-t up" : "dr-t"}>{timeLine}</span></> : null}
      </div>
      <h2 id="dr-q" className="dr-q">
        {q.text}
      </h2>
      <p id="dr-role" className="sm">the interviewer plays {drill.role}</p>
      {up ? <p className="dr-up">Time is up. Finish your answer: nothing is cut off.</p> : null}
      {awayNote && !reviewing ? (
        <div className="dr-note away">
          <b>golem is not available{golemNow.reason ? `: ${golemNow.reason.replace(/[.\s]+$/, "")}` : ""}.</b> You can still practise: answer here or out loud, against the clock, then mark the question practised. There will be no reply and no feedback.
        </div>
      ) : null}

      {answering ? (
        <>
          {turn.running ? (
            <>
              <h3 className="dr-h">Your answer</h3>
              <p className="dr-said">{text}</p>
              <h3 className="dr-h">The interviewer</h3>
              <p className={turn.reply ? "dr-reply live" : "dr-reply"} aria-busy="true">
                {turn.reply || <span className="dr-wait">is thinking…</span>}
              </p>
              <p className="dr-wait" role="status">Rating your answer…</p>
              <div className="dr-act">
                <button type="button" className="pr-btn g" onClick={stop}>
                  Stop
                </button>
              </div>
            </>
          ) : (
            <>
              <label htmlFor="dr-answer" className="sr">
                Your answer to: {q.text}
              </label>
              <textarea
                id="dr-answer"
                ref={answerBox}
                className="inp dr-in"
                rows={7}
                value={text}
                placeholder="Answer as you would in the room."
                aria-describedby="dr-role dr-count"
                onChange={(e) => (setText(e.target.value), setProblem(null))}
                onKeyDown={key}
              />
              {turn.error ? (
                <p className="dr-note bad" role="alert">
                  The turn did not finish: {turn.error} Your answer is still here; send it again when you like.
                </p>
              ) : null}
              {turn.stopped ? <p className="dr-note" role="status">Stopped. Your answer is still here.</p> : null}
              {problem ? (
                <p className="dr-note bad" role="alert">
                  {problem}
                </p>
              ) : null}
              <div className="dr-act">
                <button type="button" className="pr-btn p" onClick={() => void send()} title="Send (Ctrl or ⌘ + Enter)">
                  Send
                </button>
                <button type="button" className="pr-btn g" onClick={() => void go(nextQuestion(drill.id))} aria-busy={busy}>
                  Skip
                </button>
                {awayNote ? (
                  <button type="button" className="pr-btn g" onClick={() => void go(markPractised(drill.id))} aria-busy={busy}>
                    Mark practised
                  </button>
                ) : null}
                <span id="dr-count" className="sm dr-count">
                  {words === 0 ? "Ctrl or ⌘ + Enter sends" : `${plural(words, "word")} · about ${spoken(Math.round((words * 60) / 130))}`}
                </span>
              </div>
              {prev?.feedback ? (
                <section aria-labelledby="dr-last">
                  <h3 id="dr-last" className="dr-h">
                    On your last answer
                  </h3>
                  <Rubric f={prev.feedback} company={drill.company} usual={drill.kind === "usual"} />
                </section>
              ) : null}
            </>
          )}
        </>
      ) : here ? (
        <Review a={here} drill={drill} head={feedbackHead} last={last} busy={busy} onNext={() => void go(nextQuestion(drill.id))} onAgain={() => (setText(here.answer), setEditing(true))} problem={problem} />
      ) : null}
      {!turn.running ? (
        <p className="dr-end">
          <button type="button" className="pr-lnk quiet" onClick={() => void go(endDrill(drill.id))}>
            End the rehearsal
          </button>
        </p>
      ) : null}
      {status}
    </>,
  );
}

function Review({ a, drill, head, last, busy, onNext, onAgain, problem }: { a: DrillAnswer; drill: Drill; head: React.RefObject<HTMLHeadingElement | null>; last: boolean; busy: boolean; onNext: () => void; onAgain: () => void; problem: string | null }) {
  const marked = a.outcome === "marked";
  const next = useRef<HTMLButtonElement>(null);
  // A question marked practised has no feedback to read, so the focus goes to what is next.
  useEffect(() => {
    if (marked) next.current?.focus({ preventScroll: true });
  }, [marked]);
  return (
    <>
      {marked ? (
        <p className="dr-note ok" role="status">
          Marked practised. It counts in the pack; there is no feedback to show.
        </p>
      ) : (
        <>
          <h3 className="dr-h">Your answer</h3>
          <p className="dr-said">{a.answer}</p>
          {a.reply ? (
            <>
              <h3 className="dr-h">The interviewer</h3>
              <p className="dr-reply">{a.reply}</p>
            </>
          ) : null}
          {a.replyError ? (
            <p className="dr-note bad" role="alert">
              The interviewer's reply stopped short: {a.replyError}. Your answer is kept.
            </p>
          ) : null}
          <section aria-labelledby="dr-fb">
            <h3 id="dr-fb" ref={head} tabIndex={-1} className="dr-h">
              On your answer
            </h3>
            {a.feedback ? (
              <Rubric f={a.feedback} company={drill.company} usual={drill.kind === "usual"} />
            ) : (
              <p className="dr-note">{a.feedbackNote ?? "There is no feedback for this answer."}</p>
            )}
          </section>
        </>
      )}
      {problem ? (
        <p className="dr-note bad" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="dr-act">
        <button ref={next} type="button" className="pr-btn p" onClick={onNext} aria-busy={busy}>
          {last ? "Finish" : "Next question"}
        </button>
        {marked ? null : (
          <button type="button" className="pr-btn g" onClick={onAgain}>
            Answer again
          </button>
        )}
      </div>
    </>
  );
}
