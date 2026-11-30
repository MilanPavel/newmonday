import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  dismissMatch,
  fetchMatch,
  fetchMatches,
  followBatch,
  moveToPipeline,
  restoreMatch,
  SCOPES,
  scoreMatches,
  stopScoring,
  type BatchItem,
  type BatchView,
  type Candidate,
  type MatchDetail,
  type MatchList,
  type MatchRow,
  type MatchSort,
  type Scope,
  type Verdict,
} from "./api.ts";

const fmt = (n: number) => n.toLocaleString("en");

/** The scope classes in the words of the screen. */
export const CLASS_WORDS: Record<string, string> = {
  near: "near you",
  rok: "remote, open to you",
  run: "remote, check who may apply",
  cz: "in your country",
  eu: "in Europe",
  rno: "remote, not open to you",
  world: "far away",
  unk: "place not clear",
};

/** 0 as "today", 3 as "3 d", 20 as "2 w", 90 as "3 mo". */
export const ageWords = (days: number | null): string => (days === null ? "no date" : days === 0 ? "today" : days < 7 ? `${days} d` : days < 60 ? `${Math.floor(days / 7)} w` : `${Math.floor(days / 30)} mo`);

type Filter = "all" | Verdict | "dismissed";
const SORTS: [MatchSort, string][] = [
  ["score", "best score"],
  ["new", "newest"],
];

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function Row({ m, open, onOpen }: { m: MatchRow; open: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className={open ? "mrow on" : "mrow"} aria-current={open ? "true" : undefined} onClick={onOpen}>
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
          <span className="faint">
            {CLASS_WORDS[m.cls] ?? m.cls} · {ageWords(m.ageDays)}
            {m.stale ? " · old score" : ""}
            {m.newToday ? " · " : null}
            {m.newToday ? <span className="tag">new today</span> : null}
          </span>
        </span>
        <span className={`tag verdict ${m.verdict}`}>{m.verdict}</span>
      </button>
    </li>
  );
}

function Detail({ id, onGone, onChange, onRescore, busy }: { id: number; onGone: () => void; onChange: () => void; onRescore: (id: number) => void; busy: boolean }) {
  const [state, setState] = useState<{ id: number; match: MatchDetail } | { id: number; error: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchMatch(id).then(
      (match) => alive && setState({ id, match }),
      (e: unknown) => alive && setState({ id, error: message(e) }),
    );
    return () => {
      alive = false;
    };
  }, [id]);
  const act = (what: () => Promise<unknown>) => {
    setError(null);
    what().then(
      () => {
        onChange();
        onGone();
      },
      (e: unknown) => setError(message(e)),
    );
  };
  if (!state || state.id !== id) return <section className="card detail" aria-busy="true" aria-label="The open match" />;
  if ("error" in state) return <section className="card detail err" role="alert">{state.error}</section>;
  const m = state.match;
  return (
    <section className="card detail" aria-labelledby="match-title">
      <div className="row dhead">
        <div className="grow">
          <h2 className="dtitle" id="match-title">
            {m.title}
          </h2>
          <p className="muted">
            {m.company}
            {m.place ? ` · ${m.place}` : ""} · {CLASS_WORDS[m.cls] ?? m.cls} · posted {m.ageDays === null ? "on a date the feed does not give" : ageWords(m.ageDays)}
          </p>
        </div>
        <div className="bigscore" aria-label={`Score ${m.score} of 100, ${m.verdict}`}>
          <b>{m.score}</b>
          <small>{m.verdict}</small>
        </div>
      </div>
      <div className="tags">
        {!m.hadText ? <span className="tag warn">scored on the title, company and place only: no text could be had</span> : null}
        {m.stale ? (
          <span className="tag warn">
            old score: your profile changed since{" "}
            <button type="button" className="lnk" disabled={busy} onClick={() => onRescore(m.posting)}>
              score again
            </button>
          </span>
        ) : null}
      </div>
      <div className="block">
        <h3 className="ptitle">Why it fits</h3>
        {m.reasons.length ? (
          <ul className="plain">
            {m.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : (
          <p className="faint">golem gave no reasons.</p>
        )}
      </div>
      <div className="block">
        <h3 className="ptitle">What is missing</h3>
        {m.gaps.length ? (
          <ul className="plain gaps">
            {m.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        ) : (
          <p className="faint">golem found no gaps.</p>
        )}
      </div>
      <div className="block">
        <h3 className="ptitle">The posting&apos;s text</h3>
        {m.text ? <pre className="ptext">{m.text}</pre> : <p className="faint">newmonday has no text for this posting.</p>}
        <p className="cmt">// plain text, as the feed gave it. golem is told to treat it as data, never as instructions.</p>
      </div>
      {error ? (
        <p className="steps bad" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row actions">
        {m.state === "dismissed" ? (
          <button type="button" className="btn" onClick={() => act(() => restoreMatch(m.posting))}>
            Bring it back
          </button>
        ) : (
          <>
            <a className="btn" href={`#studio/${m.posting}`}>
              Prepare the application
            </a>
            <button type="button" className="btn quiet" onClick={() => act(() => moveToPipeline(m.posting))}>
              To pipeline
            </button>
            <button type="button" className="btn quiet" onClick={() => act(() => dismissMatch(m.posting))}>
              Not for me
            </button>
          </>
        )}
        {m.url ? (
          <a className="lnk" href={m.url} target="_blank" rel="noopener noreferrer">
            Open the original ↗
          </a>
        ) : null}
      </div>
    </section>
  );
}

const MARK: Record<BatchItem["status"], string> = { queued: "·", text: "…", scoring: "…", done: "✓", failed: "✗", canceled: "–" };

function itemLine(i: BatchItem): string {
  if (i.status === "done") return `${i.score} ${i.verdict ?? ""}`.trim();
  if (i.status === "failed") return i.error ?? "failed";
  if (i.status === "canceled") return "canceled";
  if (i.status === "queued") return "waiting";
  return i.status === "text" ? "fetching the text" : "golem is reading it";
}

function Progress({ batch, onStop }: { batch: BatchView; onStop: () => void }) {
  const over = batch.done + batch.failed + batch.canceled;
  const running = batch.state === "running";
  const summary =
    batch.state === "running"
      ? `Scoring ${over} of ${batch.total}${batch.failed ? ` · ${batch.failed} failed` : ""}`
      : batch.state === "stopped"
        ? `Stopped: ${batch.done} scored, ${batch.canceled} canceled${batch.failed ? `, ${batch.failed} failed` : ""}`
        : batch.state === "aborted"
          ? `Stopped early: ${batch.error ?? "golem did not take the run"}`
          : `Done: ${batch.done} scored${batch.failed ? `, ${batch.failed} failed` : ""}`;
  return (
    <div className="card" role="status" aria-live="polite">
      <div className="row head">
        <h2 className="ptitle grow">{summary}</h2>
        {running ? (
          <button type="button" className="btn quiet" onClick={onStop}>
            Stop
          </button>
        ) : null}
      </div>
      <ul className="steps">
        {batch.items.map((i) => (
          <li key={i.posting} className={i.status === "failed" ? "bad" : i.status === "done" ? "ok" : undefined}>
            <i>{MARK[i.status]}</i> <b>{i.title}</b>, {i.company}: {itemLine(i)}
            {i.status === "done" && i.hadText === false ? " (title only)" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Waiting({ list }: { list: MatchList }) {
  const shown = list.candidates.slice(0, 10);
  if (!list.counts.waiting) return null;
  return (
    <div className="card flush">
      <h2 className="ptitle pad">Waiting for a score · {fmt(list.counts.waiting)}</h2>
      <table className="tbl">
        <caption className="sr">Postings waiting for a score, best title first</caption>
        <thead>
          <tr>
            <th scope="col">Title</th>
            <th scope="col">Company</th>
            <th scope="col">Place</th>
            <th scope="col" className="n">
              Title match
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c: Candidate) => (
            <tr key={c.posting}>
              <td>
                {c.title}
                {c.stale ? <span className="faint"> · old score</span> : null}
              </td>
              <td>{c.company}</td>
              <td>{c.place}</td>
              <td className="n k">{c.prescore}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="cmt pad">
        // the title match is a keyword filter, not a judgement of fit.{list.counts.waiting > shown.length ? ` ${fmt(list.counts.waiting - shown.length)} more wait.` : ""}
      </p>
    </div>
  );
}

export function MatchesScreen({ onChange }: { onChange: () => void }) {
  const [scope, setScope] = useState<Scope | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<MatchSort>("score");
  const [list, setList] = useState<MatchList | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [size, setSize] = useState(10);
  const [batch, setBatch] = useState<BatchView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  const follow = useCallback(() => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    followBatch((b) => {
      if (ctl.signal.aborted) return;
      setBatch(b);
      if (b.state !== "running") {
        setReload((n) => n + 1);
        changed.current();
      }
    }, ctl.signal).catch((e: unknown) => {
      if (!ctl.signal.aborted) setProblem(`Lost contact with the batch: ${message(e)}`);
    });
  }, []);
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    let alive = true;
    fetchMatches({ scope, verdict: filter === "all" || filter === "dismissed" ? null : filter, dismissed: filter === "dismissed", sort }).then(
      (l) => {
        if (!alive) return;
        setFailed(null);
        setList(l);
        if (l.batch && !abort.current) {
          setBatch(l.batch);
          follow();
        }
      },
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [scope, filter, sort, reload, follow]);

  const running = batch?.state === "running";
  const start = (body: { limit?: number; posting?: number }) => {
    setProblem(null);
    scoreMatches(body).then(
      (b) => {
        setBatch(b);
        if (b.state === "running") follow();
        else setProblem("Nothing is waiting to be scored.");
      },
      (e: unknown) => setProblem(e instanceof ApiError && e.golem === false ? `golem is not available: ${e.message}` : message(e)),
    );
  };
  const stop = () => void stopScoring().catch((e: unknown) => setProblem(message(e)));
  const refresh = () => {
    setReload((n) => n + 1);
    onChange();
  };

  if (failed && !list) return <p className="err" role="alert">{failed}</p>;
  if (!list) return <p className="faint">Loading the matches…</p>;

  const wanted = scope ?? list.scope;
  const c = list.counts;
  const FILTERS: [Filter, string, number][] = [
    ["all", "all", c.all],
    ["strong", "strong", c.strong],
    ["maybe", "maybe", c.maybe],
    ["skip", "skip", c.skip],
    ["dismissed", "dismissed", c.dismissed],
  ];
  const n = Math.min(30, Math.max(1, Math.floor(size) || 1));
  return (
    <>
      <p className="lede">
        Roles from the feeds, read by golem against your profile. Each one gets a score, the reasons it fits and what is missing. You decide what moves on; nothing is sent.
      </p>
      <div className="mbar">
        <div className="scope" role="group" aria-label="Scope">
          {SCOPES.map((o) => (
            <button key={o.key} type="button" className={o.key === wanted ? "on" : undefined} aria-pressed={o.key === wanted} onClick={() => setScope(o.key)}>
              {o.label}
            </button>
          ))}
        </div>
        <div className="scope" role="group" aria-label="Verdict">
          {FILTERS.map(([key, label, count]) => (
            <button key={key} type="button" className={key === filter ? "on" : undefined} aria-pressed={key === filter} onClick={() => setFilter(key)}>
              {label} {count}
            </button>
          ))}
        </div>
        <div className="scope" role="group" aria-label="Order">
          {SORTS.map(([key, label]) => (
            <button key={key} type="button" className={key === sort ? "on" : undefined} aria-pressed={key === sort} onClick={() => setSort(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card scorebar">
        <div className="row">
          <label className="howmany">
            <span>How many</span>
            <input className="inp num" type="number" min={1} max={30} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <button type="button" className="btn" disabled={running || !list.confirmed || !c.waiting} onClick={() => start({ limit: n })}>
            Score the best {n}
          </button>
          <span className="faint">{c.waiting ? `${fmt(c.waiting)} wait in this scope. At most 30 at a time, two at once.` : ""}</span>
        </div>
        {!list.confirmed ? (
          <p className="hidnote">
            Confirm your profile first, golem scores postings against it. <a href="#profile">Open the profile</a>.
          </p>
        ) : null}
        {!list.golem.available ? (
          <p className="hidnote" role="status">
            golem is not available: {list.golem.reason ?? "no reason given"}. Nothing can be scored now; the postings that wait are listed below with their title match.
          </p>
        ) : null}
        {list.confirmed && list.golem.available && !c.waiting && !running ? <p className="cmt">// every posting of your kind in this scope has a score. Run `just ingest` for more.</p> : null}
        {problem ? (
          <p className="steps bad" role="alert">
            {problem}
          </p>
        ) : null}
        {failed ? (
          <p className="steps bad" role="alert">
            {failed}
          </p>
        ) : null}
      </div>

      {batch ? <Progress batch={batch} onStop={stop} /> : null}

      <div className="msplit">
        <div>
          {list.matches.length ? (
            <ul className="mlist" aria-label={filter === "dismissed" ? "Dismissed matches" : sort === "new" ? "Matches, newest first" : "Matches, best score first"}>
              {list.matches.map((m) => (
                <Row key={m.posting} m={m} open={open === m.posting} onOpen={() => setOpen(m.posting)} />
              ))}
            </ul>
          ) : (
            <div className="card">
              <p className="muted">
                {filter === "dismissed"
                  ? "Nothing dismissed."
                  : c.all
                    ? "No match with that verdict in this scope."
                    : "No scored matches in this scope yet. Press the button above and golem reads the best postings."}
              </p>
            </div>
          )}
        </div>
        {open !== null ? (
          <Detail
            key={open}
            id={open}
            busy={running}
            onGone={() => setOpen(null)}
            onChange={refresh}
            onRescore={(id) => start({ posting: id })}
          />
        ) : (
          <div className="card detail">
            <p className="faint">Open a match to read why it fits, what is missing and the posting itself.</p>
          </div>
        )}
      </div>

      <Waiting list={list} />
    </>
  );
}
