import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchRehearsal,
  fetchRehearsalCard,
  fetchRehearsalHome,
  runRehearsalTurn,
  startRehearsal,
  stopRehearsalTurn,
  type Rehearsal,
  type RehearsalCard,
  type RehearsalHome,
  type RehearsalMsg,
  type RehearsalRow,
  type TurnOut,
} from "./api.ts";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const HEADINGS = ["What to keep", "What to work on", "Questions to ask them"] as const;

/**
 * The summary golem wrote, split at its three headings. Text only. A summary that does not use
 * them is one block under no heading, so nothing golem said is lost.
 */
export function sections(summary: string): { heading: string | null; body: string }[] {
  const out: { heading: string | null; body: string }[] = [];
  let at: { heading: string | null; lines: string[] } = { heading: null, lines: [] };
  const close = () => {
    const body = at.lines.join("\n").trim();
    if (body || at.heading) out.push({ heading: at.heading, body });
  };
  for (const line of summary.split(/\r?\n/)) {
    const heading = HEADINGS.find((h) => line.replace(/^[\s#*_>-]+|[\s:*_]+$/g, "").toLowerCase() === h.toLowerCase());
    if (heading) {
      close();
      at = { heading, lines: [] };
    } else at.lines.push(line);
  }
  close();
  return out;
}

const day = (iso: string): string => iso.slice(0, 10);

function Cards({ cards, current, all, onAll }: { cards: RehearsalCard[]; current: number | null; all: boolean; onAll: (all: boolean) => void }) {
  return (
    <div className="card">
      <h2 className="ptitle">Your cards</h2>
      {cards.length ? (
        <ul className="plain cardlist">
          {cards.map((c) => (
            <li key={c.application}>
              <a href={`#prep/${c.posting}`} aria-current={c.posting === current ? "true" : undefined} className={c.posting === current ? "on" : undefined}>
                <b>{c.title}</b>
                <span className="muted">
                  {c.company} · {c.stage}
                  {c.open !== null ? " · a rehearsal is open" : c.rehearsals ? ` · ${c.rehearsals} ${c.rehearsals === 1 ? "rehearsal" : "rehearsals"}` : ""}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="faint">{all ? "There are no cards on your pipeline." : "No card is at applied or later yet."}</p>
      )}
      <label className="check">
        <input type="checkbox" checked={all} onChange={(e) => onAll(e.target.checked)} /> Show every card, not only those from applied on
      </label>
    </div>
  );
}

function Messages({ messages, live, busy }: { messages: RehearsalMsg[]; live: string | null; busy: boolean }) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages.length, live]);
  return (
    <div className="msgs" role="log" aria-label="The conversation" aria-busy={busy}>
      <ol>
        {messages.map((m) => (
          <li key={m.id} className={`msg ${m.role === "assistant" ? "them" : "me"}`}>
            <span className="who">{m.role === "assistant" ? "interviewer" : "you"}</span>
            <span className="said">{m.content}</span>
            {m.stopped ? <em className="faint"> (stopped)</em> : null}
          </li>
        ))}
        {live !== null ? (
          <li className="msg them live">
            <span className="who">interviewer</span>
            <span className="said">{live || "…"}</span>
          </li>
        ) : null}
        <li ref={end} aria-hidden="true" className="msgend" />
      </ol>
    </div>
  );
}

function Summary({ rehearsal }: { rehearsal: Rehearsal }) {
  const parts = rehearsal.summary ? sections(rehearsal.summary) : [];
  return (
    <div className="card summary" role="region" aria-label="The summary">
      <h2 className="ptitle">The summary</h2>
      {parts.length ? (
        parts.map((p, i) => (
          <div key={i} className="sumpart">
            {p.heading ? <h3 className="chead">{p.heading}</h3> : null}
            <p className="said">{p.body}</p>
          </div>
        ))
      ) : (
        <p className="faint">{rehearsal.answers ? "golem wrote no summary." : "You gave no answers, so there is nothing to sum up."}</p>
      )}
    </div>
  );
}

/** What the screen does for one card: load its rehearsals, run turns, stop them, end and sum up. */
function useRehearsals(posting: number, onChange: () => void) {
  const [rows, setRows] = useState<RehearsalRow[] | null>(null);
  const [card, setCard] = useState<RehearsalCard | null>(null);
  const [current, setCurrent] = useState<Rehearsal | null>(null);
  const [live, setLive] = useState<string | null>(null);
  const [busy, setBusy] = useState<"turn" | "end" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  useEffect(() => {
    let alive = true;
    fetchRehearsalCard(posting)
      .then(async (got) => {
        if (!alive) return;
        setCard(got.card);
        setRows(got.rehearsals);
        const open = got.rehearsals.find((r) => r.status === "open");
        if (open) {
          const view = await fetchRehearsal(open.id);
          if (alive) setCurrent(view);
        }
      })
      .catch((e: unknown) => alive && setFailed(message(e)));
    return () => {
      alive = false;
      ctl.current?.abort();
    };
  }, [posting]);

  const refreshRows = useCallback(() => {
    fetchRehearsalCard(posting).then(
      (got) => {
        setCard(got.card);
        setRows(got.rehearsals);
      },
      () => undefined,
    );
  }, [posting]);

  const run = useCallback(
    async (id: number, what: { text?: string; end?: boolean }, sent: string | null) => {
      const mine = new AbortController();
      ctl.current = mine;
      setBusy(what.end ? "end" : "turn");
      setProblem(null);
      setLive("");
      const drop = () =>
        setCurrent((c) => (c && sent !== null ? { ...c, answers: c.answers - 1, messages: c.messages.filter((m) => !(m.id < 0 && m.content === sent)) } : c));
      const take = (out: TurnOut) => {
        if (out.kind === "delta") setLive((l) => (l ?? "") + out.text);
        else if (out.kind === "done") {
          setCurrent((c) => (c ? { ...c, messages: [...c.messages, out.message] } : c));
          setLive(null);
        } else if (out.kind === "summary") {
          setCurrent(out.view);
          setLive(null);
        } else {
          const kept = out.kind === "stopped" ? out.message : out.kept;
          if (kept) setCurrent((c) => (c ? { ...c, messages: [...c.messages, kept] } : c));
          if (out.restore !== null) {
            drop();
            setDraft(out.restore);
          }
          setLive(null);
          if (out.kind === "error") setProblem(out.message);
        }
      };
      try {
        await runRehearsalTurn(id, what, take, mine.signal);
      } catch (e) {
        drop();
        if (sent !== null) setDraft(sent);
        setProblem(e instanceof ApiError && e.golem === false ? `golem is not available: ${e.message}` : message(e));
      } finally {
        if (ctl.current === mine) ctl.current = null;
        setLive(null);
        setBusy(null);
        refreshRows();
        changed.current();
      }
    },
    [refreshRows],
  );

  const open = (view: Rehearsal) => {
    setCurrent(view);
    setProblem(null);
    setDraft("");
  };
  return {
    card,
    rows,
    current,
    live,
    busy,
    problem,
    draft,
    failed,
    setDraft,
    /** Start a rehearsal and ask for its first question. */
    start: async () => {
      setProblem(null);
      setBusy("turn");
      try {
        const view = await startRehearsal(posting);
        setCurrent(view);
        setDraft("");
        refreshRows();
        await run(view.id, {}, null);
      } catch (e) {
        setBusy(null);
        setProblem(e instanceof ApiError && e.golem === false ? `golem is not available: ${e.message}` : message(e));
      }
    },
    send: (text: string) => {
      if (!current) return;
      const clean = text.trim();
      if (!clean) return;
      setDraft("");
      setCurrent({ ...current, answers: current.answers + 1, messages: [...current.messages, { id: -Date.now(), role: "user", content: clean, stopped: false, at: new Date().toISOString() }] });
      void run(current.id, { text: clean }, clean);
    },
    end: () => current && void run(current.id, { end: true }, null),
    /** Ask for the first question again, when the opening did not come. */
    opening: () => current && void run(current.id, {}, null),
    stop: () => {
      if (current) stopRehearsalTurn(current.id).catch((e: unknown) => setProblem(message(e)));
    },
    read: (id: number) => {
      fetchRehearsal(id).then(open, (e: unknown) => setProblem(message(e)));
    },
    leave: () => {
      setCurrent(null);
      setProblem(null);
    },
  };
}

function Earlier({ rows, shown, onRead }: { rows: RehearsalRow[]; shown: number | null; onRead: (id: number) => void }) {
  return (
    <div className="card">
      <h2 className="ptitle">Earlier rehearsals of this card</h2>
      {rows.length ? (
        <ul className="plain earlier">
          {rows.map((r) => (
            <li key={r.id} className="row">
              <span className="grow">
                {day(r.startedAt)} · {r.answers} {r.answers === 1 ? "answer" : "answers"} · {r.status === "open" ? "not ended" : r.hasSummary ? "with a summary" : "ended"}
              </span>
              <button type="button" className="btn quiet small" onClick={() => onRead(r.id)} aria-pressed={shown === r.id} aria-label={`${r.status === "open" ? "Go on with" : "Read"} the rehearsal of ${day(r.startedAt)}`}>
                {r.status === "open" ? "Go on" : "Read"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="faint">None yet.</p>
      )}
    </div>
  );
}

function Chat({ s, home }: { s: ReturnType<typeof useRehearsals>; home: RehearsalHome }) {
  const r = s.current;
  if (!r) return null;
  const ready = home.golem.available && home.chat.supported;
  const done = r.status === "done";
  return (
    <div className="card chatcard" role="region" aria-label="The rehearsal">
      <div className="row head">
        <b className="grow">{done ? `Rehearsal of ${day(r.startedAt)}` : "Rehearsal"}</b>
        <span className="tag">
          {r.answers} {r.answers === 1 ? "answer" : "answers"}
        </span>
      </div>
      <Messages messages={r.messages} live={s.live} busy={s.busy !== null} />
      {s.problem ? (
        <p className="steps bad" role="alert">
          {s.problem}
        </p>
      ) : null}
      {done ? null : (
        <form
          className="reply"
          aria-label="Reply to the interviewer"
          onSubmit={(e) => {
            e.preventDefault();
            if (s.busy === null && ready) s.send(s.draft);
          }}
        >
          <label className="lbl">
            Your answer
            <textarea
              className="inp"
              rows={4}
              maxLength={4000}
              value={s.draft}
              disabled={s.busy !== null}
              placeholder="Answer as you would in the room"
              onChange={(e) => s.setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && s.busy === null && ready) {
                  e.preventDefault();
                  s.send(s.draft);
                }
              }}
            />
          </label>
          <div className="row">
            {r.messages.length === 0 && s.busy === null ? (
              <button type="button" className="btn" disabled={!ready} onClick={s.opening}>
                Ask for the first question
              </button>
            ) : null}
            <button type="submit" className="btn" disabled={s.busy !== null || !ready || !s.draft.trim() || r.messages.length === 0}>
              Send
            </button>
            {s.busy !== null ? (
              <button type="button" className="btn quiet" onClick={s.stop}>
                Stop
              </button>
            ) : null}
            <span className="grow" />
            <button type="button" className="btn quiet" disabled={s.busy !== null || !ready} onClick={s.end}>
              End and sum up
            </button>
          </div>
          <p className="cmt">// contact details are taken out of what you write before it goes to golem. Ctrl+Enter sends.</p>
        </form>
      )}
      {done ? (
        <div className="row">
          <button type="button" className="btn quiet" onClick={s.leave}>
            Close
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function PrepScreen({ posting, onChange }: { posting: number | null; onChange: () => void }) {
  const [all, setAll] = useState(false);
  const [home, setHome] = useState<RehearsalHome | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => {
    setTick((n) => n + 1);
    onChange();
  }, [onChange]);
  useEffect(() => {
    let alive = true;
    fetchRehearsalHome(all).then(
      (h) => {
        if (!alive) return;
        setHome(h);
        setFailed(null);
      },
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [all, tick, posting]);
  if (failed && !home) return <p className="err" role="alert">{failed}</p>;
  if (!home) return <p className="faint">Loading your cards…</p>;
  return (
    <div className="rehearse">
      <div className="col">
        <Cards cards={home.cards} current={posting} all={all} onAll={setAll} />
      </div>
      <div className="col">
        {!home.golem.available ? (
          <p className="hidnote" role="status">
            golem is not available: {home.golem.reason ?? "no reason given"}. You can read earlier rehearsals, but not start one.
          </p>
        ) : !home.chat.supported ? (
          <p className="hidnote" role="status">
            {home.chat.reason ?? "golem cannot chat here."} You can read earlier rehearsals.
          </p>
        ) : null}
        {posting === null ? (
          <div className="card">
            <p className="lede">Pick a card to rehearse its interview.</p>
            <span className="cmt">// golem knows the posting, what it found about the company and your profile.</span>
          </div>
        ) : (
          <CardRehearsal key={posting} posting={posting} home={home} onChange={refresh} />
        )}
      </div>
    </div>
  );
}

function CardRehearsal({ posting, home, onChange }: { posting: number; home: RehearsalHome; onChange: () => void }) {
  const s = useRehearsals(posting, onChange);
  if (s.failed) return <p className="err" role="alert">{s.failed}</p>;
  if (!s.card || !s.rows) return <p className="faint">Loading the card…</p>;
  const ready = home.golem.available && home.chat.supported;
  const open = s.rows.find((r) => r.status === "open");
  return (
    <>
      <div className="card studiohead">
        <h2 className="dtitle">{s.card.title}</h2>
        <p className="muted">
          <b>{s.card.company}</b> · {s.card.stage}
        </p>
        {!open && s.current?.status !== "open" ? (
          <div className="row">
            <button type="button" className="btn" disabled={!ready || s.busy !== null} onClick={() => void s.start()}>
              Start a rehearsal
            </button>
            <span className="faint">golem asks one question at a time and says what was strong and what was thin.</span>
          </div>
        ) : null}
        {s.problem && !s.current ? (
          <p className="steps bad" role="alert">
            {s.problem}
          </p>
        ) : null}
      </div>
      <Chat s={s} home={home} />
      {s.current?.status === "done" ? <Summary rehearsal={s.current} /> : null}
      <Earlier rows={s.rows} shown={s.current?.id ?? null} onRead={s.read} />
    </>
  );
}
