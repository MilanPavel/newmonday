import { useEffect, useState } from "react";
import { groupProblems, names, retryLabel, selfWords, steps, tiles, type Group } from "./health.ts";
import { BY, Said, useRunActions, useRunState } from "./sources-run.tsx";
import { getOverview } from "./sources-api.ts";
import { Failed, hhmm, readWords, Skeleton, took } from "./sources-ui.tsx";
import type { StageKey } from "./run-api.ts";

/** One problem: the sentence, what to do, the technical details behind a fold, and the button that tries again. */
function Problem({ g, nextAt, run }: { g: Group; nextAt: string; run: (key: StageKey) => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    await run(g.retry);
    setBusy(false);
  };
  return (
    <div className={g.needs ? "prob" : "prob self"} data-cause={g.cause}>
      <div className="b">
        <b>{g.what}</b>
        {g.subjects.length > 0 ? <div>{names(g.subjects)}.{g.subjects.length > 1 ? " They all failed the same way, so this is one problem, not several." : ""}</div> : null}
        {g.needs ? (g.todo ? <div className="sub">What to do: {g.todo}</div> : null) : <div className="sub">{selfWords(g, nextAt)}</div>}
        {g.details.length > 0 ? (
          <details>
            <summary>technical details</summary>
            <div className="sub">
              {g.details.map((d) => (
                <pre key={d}>{d}</pre>
              ))}
            </div>
          </details>
        ) : null}
      </div>
      <button type="button" className={g.needs ? "abtn pri" : "abtn"} onClick={() => void press()} aria-busy={busy}>
        {busy ? "Starting…" : retryLabel(g)}
      </button>
    </div>
  );
}

/** Health: is everything coming in? Four tiles from the newest result of each step; what needs a person and what fixes itself; the last run. */
export function Health() {
  const { state, error, reload } = useRunState();
  const run = useRunActions(reload);
  const [placed, setPlaced] = useState<{ placed: number; total: number } | null>(null);
  const lastRun = state?.run?.id ?? null;
  const running = state?.running ?? false;
  useEffect(() => {
    if (running) return;
    let alive = true;
    getOverview(null).then(
      (o) => alive && setPlaced({ placed: o.map.placed, total: o.map.placed + o.map.notRead }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [lastRun, running]);

  if (error && !state) return <Failed what="Health" error={error} onRetry={reload} />;
  if (!state) return <Skeleton rows={6} label="Reading the health" />;
  const groups = groupProblems(state.stages);
  const needs = groups.filter((g) => g.needs);
  const selves = groups.filter((g) => !g.needs);
  const nextAt = hhmm(state.next.at);
  const r = state.run && state.run.status !== "running" ? state.run : null;
  const row = steps(state.stages);
  const doStage = (key: StageKey) => run.stage(key);
  return (
    <>
      <p className="adm-sub">One look: is everything coming in? Only what needs a person is red.</p>
      {state.running ? (
        <p className="adm-live" role="status">
          A run is going now. <a href="#admin/run">Watch it in Runs and log</a>, where you can also stop it.
        </p>
      ) : null}
      <div className="tiles">
        {tiles(state.stages, groups, placed).map((t) => (
          <div key={t.key} className={`tile ${t.tone}`}>
            <span className="lbl">{t.label}</span>
            <b>{t.big}</b>
            <span className="sub">{t.sub}</span>
          </div>
        ))}
      </div>

      <h2 className="adm-h">Needs you · {needs.length}</h2>
      {needs.length === 0 ? <p className="adm-sub">Nothing needs you.</p> : needs.map((g) => <Problem key={g.cause} g={g} nextAt={nextAt} run={doStage} />)}

      <h2 className="adm-h">
        Fixes itself · {selves.length} <span className="adm-aside">nothing to do; shown so you know</span>
      </h2>
      {selves.length === 0 ? <p className="adm-sub">Nothing is waiting to be tried again.</p> : selves.map((g) => <Problem key={g.cause} g={g} nextAt={nextAt} run={doStage} />)}

      {r ? (
        <h2 className="adm-h">
          Last run · {readWords(r.startedAt)} · {BY[r.startedBy]}
          {r.finishedAt ? ` · ${took(+new Date(r.finishedAt) - +new Date(r.startedAt))}` : ""}
        </h2>
      ) : (
        <h2 className="adm-h">Last run</h2>
      )}
      {state.run === null && !state.running ? (
        <p className="adm-sub">Nothing has run yet.</p>
      ) : (
        <ol className="steps" aria-label="The six steps of the last run">
          {row.map((s, i) => (
            <li key={s.key} className={s.ok === false ? "f" : s.ok ? "o" : "n"}>
              <b>
                {i + 1} {s.title}
              </b>
              <span className={s.ok === false ? "sub bad" : "sub"}>
                {s.lines.map((l, j) => (
                  <span key={j}>
                    {j > 0 ? <br /> : null}
                    {l}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="adm-go">
        <button type="button" className="abtn pri" onClick={() => void run.start()}>
          Run now
        </button>
        <span className="sub">
          next run at {nextAt} · <a href="#admin/run">all runs and the log</a>
        </span>
      </div>
      <Said text={run.said} />
    </>
  );
}
