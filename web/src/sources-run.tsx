import { useCallback, useEffect, useRef, useState } from "react";
import { groupProblems } from "./health.ts";
import { message } from "./words.ts";
import { followRun, getRunById, siteLines, type LogLine, getRunState, saveRunSettings, startRun, startStage, stopRun, type RunInfo, type PickShares, type RunSettings, type RunStage, type RunState, type StageKey } from "./run-api.ts";
import { LogPane, NowLine, RunningJobLog, SmallJobs } from "./sources-run-live.tsx";
import { money, StageRow, type RowActions } from "./sources-run-stages.tsx";
import { dayLabel, Failed, fmt, hhmm, readWords, Skeleton, took } from "./sources-ui.tsx";

export const BY = { person: "you", night: "the night", first: "the first start" } as const;
const IDLE_POLL_MS = 5_000;

/** The clock of the page: ticks each second while something runs, so "so far" moves. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), on ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const inRun = (r: RunInfo) => r.stages.filter((s) => s.status !== "idle");

/** "in 9 h 27 min", "in 12 min", "in under a minute". */
export function inWords(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "in under a minute";
  const h = Math.floor(min / 60);
  return h ? `in ${h} h ${String(min % 60).padStart(2, "0")} min` : `in ${min} min`;
}

/** The newest state of the run, live: while a run or a smaller job goes it follows the stream; idle it asks now and then (the timer may start a run). Health and Runs and log both read it. */
export function useRunState(): { state: RunState | null; error: string | null; reload: () => void } {
  const [state, setState] = useState<RunState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    getRunState().then(
      (s) => {
        setState(s);
        setError(null);
      },
      (e: unknown) => setError(message(e)),
    );
  }, []);
  useEffect(reload, [reload]);

  // Live: while a run or a smaller job goes, follow the stream; when it ends, ask again. Idle: ask now and then, since the timer may start a run and Today may start a job.
  const running = (state?.running ?? false) || (state?.now ?? null) !== null;
  useEffect(() => {
    if (!running) {
      const t = setInterval(reload, IDLE_POLL_MS);
      return () => clearInterval(t);
    }
    const ctl = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    followRun(
      (ev) =>
        setState((old) => {
          if (!old) return old;
          if (ev.kind === "jobs") return { ...old, jobs: ev.jobs, now: old.running ? old.now : ev.now };
          const run = ev.night;
          const stages = old.stages.map((s) => {
            const mine = run.stages.find((x) => x.key === s.key);
            return mine && mine.status !== "idle" ? { ...mine, run: run.id } : s;
          });
          return { ...old, run, stages, running: run.status === "running", now: run.status === "running" ? (run.now ?? null) : old.now && old.now.kind === "job" ? old.now : null };
        }),
      ctl.signal,
    ).then(
      () => reload(),
      () => {
        if (!ctl.signal.aborted) retry = setTimeout(reload, 2000);
      },
    );
    return () => {
      ctl.abort();
      clearTimeout(retry);
    };
  }, [running, reload]);
  return { state, error, reload };
}

/** Runs and log: what is happening, live, with the stop and the steps; the runs table and the log of one run; the settings. */
export function RunsPage({ runId, hrefOfRun }: { runId: number | null; hrefOfRun: (id: number | null) => string }) {
  const { state, error, reload } = useRunState();
  if (error && !state) return <Failed what="The run" error={error} onRetry={reload} />;
  if (!state) return <Skeleton rows={7} label="Reading the run" />;
  if (runId !== null) return <OpenRun id={runId} state={state} back={hrefOfRun(null)} hrefOfRun={hrefOfRun} />;
  return <Current state={state} reload={reload} hrefOfRun={hrefOfRun} />;
}

function Current({ state, reload, hrefOfRun }: { state: RunState; reload: () => void; hrefOfRun: (id: number | null) => string }) {
  const now = useNow(state.running);
  const limitRef = useRef<HTMLInputElement>(null);
  const run: RunActions = useRunActions(reload);
  const actions: RowActions = {
    run: async (key) => run.stage(key),
    toLimit: () => {
      limitRef.current?.scrollIntoView?.({ block: "center" });
      limitRef.current?.focus();
    },
  };
  const when = new Map(state.history.map((h) => [h.id, readWords(h.startedAt)]));
  return (
    <>
      <Head state={state} now={now} run={run} />
      {state.now ? <NowLine now={state.now} /> : null}
      <RunsTable runs={state.history} hrefOfRun={hrefOfRun} shown={state.run?.id ?? null} />
      <div className="rn-two">
        <div className="main">
          <ol className="rn-stages" aria-label="The six steps of a run">
            {state.stages.map((s, i) => (
              <StageRow key={s.key} s={s} index={i} set={state.settings} current={state.run?.id ?? null} from={(id) => when.get(id) ?? null} actions={actions} />
            ))}
          </ol>
          <SmallJobs jobs={state.jobs ?? []} />
        </div>
        {state.now?.kind === "job" && !state.running ? <RunningJobLog now={state.now} /> : <RunLog key={`${state.run?.id ?? 0}${state.running}`} live={state.running} lines={state.run?.log ?? []} title={state.running ? "What is happening" : state.run ? `What happened · run of ${readWords(state.run.startedAt)}` : "What is happening"} empty={state.run ? "This run wrote no lines." : 'Nothing runs now. Press "Run now" to watch.'} />}
      </div>
      <Settings s={state.settings} left={state.searchesLeft} onSaved={reload} limitRef={limitRef} />
    </>
  );
}

export type RunActions = { start: () => Promise<void>; stop: (mode: "after" | "now") => Promise<void>; stage: (key: StageKey) => Promise<string | null>; said: string | null };

/** Start, stop and run one step. A thing the server cannot do now comes back as its plain sentence, shown in place. */
export function useRunActions(reload: () => void): RunActions {
  const [said, setSaid] = useState<string | null>(null);
  const wrap = async (f: () => Promise<string | null>) => {
    const r = await f().catch((e: unknown) => message(e));
    setSaid(r);
    reload();
    return r;
  };
  return {
    said,
    start: async () => void (await wrap(async () => (await startRun(), null))),
    stop: async (mode) => void (await wrap(async () => ((await stopRun(mode)).note || null))),
    stage: (key) => wrap(async () => (await startStage(key), null)).then((r) => r),
  };
}

function Head({ state, now, run }: { state: RunState; now: number; run: RunActions }) {
  const r = state.run;
  if (state.running && r) {
    const mine = inRun(r);
    const at = Math.max(0, mine.findIndex((s) => s.status === "running"));
    const cur = mine[at];
    const finished = mine.filter((s) => s.status === "done" || s.status === "skipped" || s.status === "failed" || s.status === "stopped").length;
    const spend = [r.calls !== null ? `${fmt(r.calls)} model call${r.calls === 1 ? "" : "s"}` : "", r.cost !== null ? `${money(r.cost)} so far` : ""].filter(Boolean);
    return (
      <section className="rn-head" aria-label="The run now">
        <div className="info">
          <h2 className="big">
            Running now · step {at + 1} of {mine.length}
            {cur ? ` · ${cur.title}` : ""}
          </h2>
          <p className="sm">
            started {hhmm(r.startedAt)} by {BY[r.startedBy]} · {took(Math.max(0, now - +new Date(r.startedAt)))} so far
            {spend.length ? ` · ${spend.join(", ")}` : ""}
            {r.only ? " · one step on its own" : ""}
          </p>
          {r.stop ? <p className="sm warn">{r.stop === "now" ? "Stopping now." : "Stopping after this step."}</p> : null}
          <div className="bar" role="progressbar" aria-label="Steps finished" aria-valuemin={0} aria-valuemax={mine.length} aria-valuenow={finished}>
            <i style={{ width: `${Math.round((finished / Math.max(1, mine.length)) * 100)}%` }} />
          </div>
        </div>
        <div className="sp">
          <button type="button" className="gbtn" onClick={() => void run.stop("after")}>
            Stop after this step
          </button>
          <button type="button" className="dbtn" onClick={() => void run.stop("now")}>
            Stop now
          </button>
        </div>
        <Said text={run.said} />
      </section>
    );
  }
  const next = new Date(state.next.at);
  const last = r && r.status !== "running" ? r : null;
  return (
    <section className="rn-head" aria-label="The next run">
      <div className="info">
        <h2 className="big">
          Next run {next.toDateString() === new Date(now).toDateString() ? "today" : +next - now < 20 * 3_600_000 ? "tonight" : dayLabel(state.next.at)} at {hhmm(state.next.at)}, {inWords(+next - now)}
        </h2>
        <p className="sm">
          {last ? `The last run ${readWords(last.startedAt)}, by ${BY[last.startedBy]}${last.stopped ? ", stopped before the end" : last.status === "failed" ? ", failed" : ""}. The steps show its results.` : "Nothing has run yet. The steps show what each one will do."}
        </p>
        {state.missed ? (
          <p className="sm warn">
            The run at {hhmm(state.missed.at)} on {dayLabel(state.missed.at)} did not happen, the server was off. Nothing is caught up by itself.
          </p>
        ) : null}
      </div>
      <div className="sp">
        <button type="button" className="pbtn" onClick={() => void run.start()}>
          Run now
        </button>
      </div>
      <Said text={run.said} />
    </section>
  );
}

export function Said({ text }: { text: string | null }) {
  return text ? (
    <p className="rn-said wide" role="status">
      {text}
    </p>
  ) : null;
}

function Settings({ s, left, onSaved, limitRef }: { s: RunSettings; left: number; onSaved: () => void; limitRef: React.RefObject<HTMLInputElement | null> }) {
  const [edit, setEdit] = useState<Partial<Pick<RunSettings, "hour" | "budget" | "searches" | "offices" | "places">>>({});
  const draft = { hour: s.hour, budget: s.budget, searches: s.searches, offices: s.offices, places: s.places, ...edit };
  const setDraft = (d: typeof draft) => setEdit(d);
  const [sh, setSh] = useState<Partial<PickShares>>({});
  const shares: PickShares = { ...s.shares, ...sh };
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const num = (key: "budget" | "searches" | "offices" | "places", v: string) => setEdit({ ...edit, [key]: v === "" ? 0 : Number(v) });
  const save = async () => {
    try {
      const r = await saveRunSettings(Object.keys(sh).length ? { ...draft, shares } : draft);
      setEdit({});
      setSh({});
      setSaid({ ok: true, text: r.note ? `Saved. ${r.note}` : "Saved. The next run uses these." });
      onSaved();
    } catch (e) {
      setSaid({ ok: false, text: message(e) });
    }
  };
  return (
    <section className="rn-set" aria-labelledby="rn-set-h">
      <h3 id="rn-set-h">When and how much</h3>
      <div className="rn-fields">
        <label>
          <span>Runs at</span>
          <select value={draft.hour} onChange={(e) => setDraft({ ...draft, hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Postings scored in a run</span>
          <input ref={limitRef} type="number" min={0} max={s.maxBudget} value={draft.budget} onChange={(e) => num("budget", e.target.value)} />
          <small>0 to {s.maxBudget}; 0 turns scoring off</small>
        </label>
        <fieldset className="rn-shares">
          <legend>How the limit is shared by place</legend>
          {(
            [
              ["home", "Near home and country"],
              ["remote", "Remote"],
              ["elsewhere", "Everywhere else"],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <span>{label} (%)</span>
              <input type="number" min={0} max={100} value={shares[key]} onChange={(e) => setSh({ ...sh, [key]: e.target.value === "" ? 0 : Number(e.target.value) })} />
            </label>
          ))}
          <small>Near home is picked first, then your country; a place with too few postings gives its share to the next. Three numbers that add up to 100.</small>
        </fieldset>
        <label>
          <span>Companies read for offices</span>
          <input type="number" min={0} max={s.maxOffices} value={draft.offices} onChange={(e) => num("offices", e.target.value)} />
          <small>0 to {s.maxOffices}; each is one golem run that reads web pages</small>
        </label>
        <label>
          <span>Addresses looked up per night</span>
          <input type="number" min={0} max={s.maxPlaces} value={draft.places} onChange={(e) => num("places", e.target.value)} />
          <small>0 to {s.maxPlaces}; each is one OpenStreetMap request, no model; 0 turns it off</small>
        </label>
        <label>
          <span>Searches a day on each job site</span>
          <input type="number" min={0} max={s.maxSearches} value={draft.searches} onChange={(e) => num("searches", e.target.value)} />
          <small>0 to {s.maxSearches}; left today: {left}</small>
        </label>
      </div>
      <div className="rn-save">
        <button type="button" className="pbtn" onClick={() => void save()}>
          Save
        </button>
        {said ? (
          <span className={said.ok ? "ok" : "bad"} role="status">
            {said.text}
          </span>
        ) : null}
      </div>
    </section>
  );
}

const isRefused = (r: RunInfo) => r.stages.some((s) => s.key === "places" && s.problems.some((p) => /may not use the web/i.test(p.text)));
const stageOf = (r: RunInfo, key: StageKey): RunStage | undefined => r.stages.find((s) => s.key === key);
const ran = (s: RunStage | undefined): s is RunStage => !!s && s.status !== "idle" && s.status !== "waiting";

function resultOf(r: RunInfo): { cls: string; text: string; why: string } {
  const bad = r.stages.filter((s) => s.status === "failed");
  const skipped = r.stages.filter((s) => s.status === "skipped");
  if (r.status === "running") return { cls: "", text: "running", why: "" };
  if (bad.length) return { cls: "bad", text: `✗ ${bad[0]!.key === "score" ? "scoring" : bad[0]!.title.toLowerCase()} failed`, why: bad[0]!.problems[0]?.text ?? bad[0]!.note };
  if (r.status === "failed") return { cls: "bad", text: "✗ the run failed", why: r.error ?? "" };
  if (r.stopped) return { cls: "warn", text: "! stopped before the end", why: "" };
  if (skipped.some((s) => s.problems.length)) return { cls: "warn", text: `! ${skipped.length} step${skipped.length === 1 ? "" : "s"} skipped`, why: skipped.find((s) => s.problems.length)?.problems[0]?.text ?? "" };
  return { cls: "ok", text: "✓", why: "" };
}

/** The log of a run, with a switch: only the problems (the default for a run that has ended) or every line. */
function RunLog({ lines, title, empty, live }: { lines: LogLine[]; title: string; empty: string; live: boolean }) {
  const [all, setAll] = useState(live);
  const bad = lines.filter((l) => l.level === "bad");
  return (
    <div className="rn-logbox">
      <div className="rn-chips" role="group" aria-label="Which lines of the log">
        <button type="button" className={all ? undefined : "on"} aria-pressed={!all} onClick={() => setAll(false)}>
          problems only{bad.length ? ` ${bad.length}` : ""}
        </button>
        <button type="button" className={all ? "on" : undefined} aria-pressed={all} onClick={() => setAll(true)}>
          everything {lines.length}
        </button>
      </div>
      <LogPane lines={all ? lines : bad} title={title} empty={all || lines.length === 0 ? empty : "This run had no problems. Choose everything to read every line."} />
    </div>
  );
}

const sitesOf = (r: RunInfo): { ok: number; all: number } | null => {
  const s = stageOf(r, "sites");
  if (!ran(s)) return null;
  const lines = siteLines(s).filter((l) => !/switched off/.test(l.reason));
  return { ok: lines.filter((l) => l.status === "done").length, all: lines.length };
};

function RunsTable({ runs, hrefOfRun, shown }: { runs: RunInfo[]; hrefOfRun: (id: number | null) => string; shown: number | null }) {
  if (runs.length === 0) return null;
  return (
    <section className="rn-hist" aria-labelledby="rn-hist-h">
      <h3 id="rn-hist-h">Runs</h3>
      <div className="tw">
        <table className="t stack">
          <caption className="sr">The runs, newest first, one row each. Open one to see its steps and its log.</caption>
          <thead>
            <tr>
              <th>When</th>
              <th>Started by</th>
              <th>Took</th>
              <th>Feeds</th>
              <th>Sites</th>
              <th>Scored</th>
              <th>Places</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const f = stageOf(r, "feeds");
              const sc = stageOf(r, "score");
              const pl = stageOf(r, "places");
              const si = sitesOf(r);
              const res = resultOf(r);
              const problems = groupProblems(r.stages).length;
              const result = res.cls === "ok" && problems > 0 ? { cls: "warn", text: `! ${problems} problem${problems === 1 ? "" : "s"}` } : res.cls === "ok" ? { cls: "ok", text: "✓ fine" } : { cls: res.cls, text: res.text };
              const dash = <span className="sm">–</span>;
              return (
                <tr key={r.id} className={r.id === shown ? "now" : undefined}>
                  <td data-label="When">
                    <a href={hrefOfRun(r.id)}>{readWords(r.startedAt)}</a>
                  </td>
                  <td data-label="Started by">{BY[r.startedBy]}</td>
                  <td data-label="Took">{r.finishedAt ? took(+new Date(r.finishedAt) - +new Date(r.startedAt)) : dash}</td>
                  <td data-label="Feeds">{ran(f) ? `${f.counts["read"] ?? 0}/${f.counts["feeds"] ?? 0}` : dash}</td>
                  <td data-label="Sites" className={si && si.ok < si.all ? "bad" : undefined}>
                    {si ? `${si.ok}/${si.all}` : dash}
                  </td>
                  <td data-label="Scored">{ran(sc) ? fmt(sc.counts["scored"] ?? 0) : dash}</td>
                  <td data-label="Places" className={isRefused(r) ? "bad" : undefined}>
                    {isRefused(r) ? "refused" : ran(pl) ? fmt(pl.counts["offices"] ?? 0) : dash}
                  </td>
                  <td data-label="Result" className={result.cls}>
                    {result.text}
                    {res.why || problems > 0 ? (
                      <>
                        {" · "}
                        <a href={hrefOfRun(r.id)}>why</a>
                      </>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="sm rn-foot">A row opens the same six steps as they ended, with golem&apos;s run ids, and its log.</p>
    </section>
  );
}

/** An earlier run: its six stages as they ended. */
function OpenRun({ id, state, back, hrefOfRun }: { id: number; state: RunState; back: string; hrefOfRun: (id: number | null) => string }) {
  const [run, setRun] = useState<RunInfo | null>(state.history.find((h) => h.id === id) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getRunById(id).then(
      (r) => setRun(r),
      (e: unknown) => setError(message(e)),
    );
  }, [id]);
  if (!run) {
    return error ? (
      <div className="srcmsg bad" role="alert">
        <p>
          <b>This run did not open.</b> {error.charAt(0).toUpperCase() + error.slice(1)}.
        </p>
        <a href={back}>Back to the run</a>
      </div>
    ) : (
      <Skeleton rows={7} label="Opening the run" />
    );
  }
  const res = resultOf(run);
  const ms = run.finishedAt ? +new Date(run.finishedAt) - +new Date(run.startedAt) : null;
  return (
    <>
      <section className="rn-head" aria-label="An earlier run">
        <div className="info">
          <h2 className="big">Run of {readWords(run.startedAt)}</h2>
          <p className="sm">
            by {BY[run.startedBy]}
            {ms !== null ? ` · took ${took(ms)}` : ""}
            {run.calls !== null ? ` · ${fmt(run.calls)} model calls` : ""}
            {run.cost !== null ? ` · ${money(run.cost)}` : ""} · <span className={res.cls}>{res.text === "✓" ? "✓ finished" : res.text}</span>
            {run.only ? " · one step on its own" : ""}
          </p>
        </div>
        <div className="sp">
          <a className="gbtn" href={back}>
            Back to the run
          </a>
        </div>
      </section>
      <RunsTable runs={state.history} hrefOfRun={hrefOfRun} shown={id} />
      <div className="rn-two">
        <ol className="rn-stages" aria-label="The six steps as they ended">
          {run.stages.map((s, i) => (
            <StageRow key={s.key} s={s} index={i} set={state.settings} current={null} past />
          ))}
        </ol>
        <RunLog key={run.id} live={false} lines={run.log ?? []} title="What happened" empty="This run wrote no lines." />
      </div>
    </>
  );
}
