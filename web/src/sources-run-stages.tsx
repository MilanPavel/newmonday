import { useId, useState, type ReactNode } from "react";
import { RefusedHelp } from "./researcher.tsx";
import { companyLines, feedLines, namedLines, notPicked, siteLines, type RunProblem, type RunSettings, type RunStage, type SiteLine, type StageKey } from "./run-api.ts";
import { fmt, hhmm, readWords, took } from "./sources-ui.tsx";

/** What each stage does, in one line, before it has done anything. */
const DOES: Record<StageKey, (s: RunStage) => string> = {
  feeds: () => "plain downloads of the job feeds, no model",
  sites: (s) => {
    const names = siteLines(s).map((x) => x.name);
    return names.length ? `${names.join(", ")}, by your roles, no model` : "the job sites you switched on, searched by your roles, no model";
  },
  pick: () => "by place and by your roles, no model",
  score: () => "golem reads each picked posting against your profile and scores it",
  places: () => "addresses from the posting text and OpenStreetMap, by code; golem reads a company page only for strong matches",
  brief: () => "golem writes the brief, then the prep packs for the next interviews are refreshed",
};

const WORD: Record<string, string> = { waiting: "waits", running: "running", done: "done", failed: "failed", skipped: "skipped", stopped: "stopped", idle: "has not run yet" };
const LIST_WORD: Record<string, string> = { waiting: "waits", reading: "reading", read: "read", failed: "did not answer", skipped: "skipped", running: "searching", done: "done" };

/** "$0.02", "under $0.01"; never a price that was not reported. */
export const money = (cost: number): string => (cost > 0 && cost < 0.01 ? "under $0.01" : `$${cost.toFixed(2)}`);

/** A number that leads to the list behind it in another tab. */
function Num({ n, href, label }: { n: number; href?: string; label?: string }) {
  const inner = <b>{fmt(n)}</b>;
  return href ? (
    <a href={href} className="rn-n" aria-label={label}>
      {inner}
    </a>
  ) : (
    inner
  );
}

/** One thing that went wrong: the plain sentence, what to do, the raw text only behind "technical details". */
export function ProblemLine({ p }: { p: RunProblem }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const refused = /may not use the web/i.test(p.text);
  return (
    <div className="rn-fix" role="group" aria-label="A problem">
      <b>{p.text}</b>
      {refused ? <RefusedHelp /> : p.action ? <span className="t-do">What to do: {p.action.charAt(0).toLowerCase() === p.action.charAt(0) ? p.action.charAt(0).toUpperCase() + p.action.slice(1) : p.action}.</span> : null}
      {p.details ? (
        <>
          <button type="button" className="t-tlink t-tech" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            technical details
          </button>
          <pre className="t-raw" id={id} hidden={!open}>
            {p.details}
          </pre>
        </>
      ) : null}
    </div>
  );
}

/** One site's state today in a line: connected or not, searches used of the cap, the last result. */
export function siteState(x: SiteLine): string {
  const conn = x.connection === "not connected" ? "not connected" : x.connection === "connected" ? "connected" : "connection not known yet";
  const used = x.used !== null && x.cap !== null ? `${x.used} of ${x.cap} searches used today` : "";
  const last = x.last === "failed" ? `last result: failed${x.lastReason ? `, ${x.lastReason}` : ""}` : x.last === "done" ? "last result: answered" : "not searched yet";
  return [conn, used, last].filter(Boolean).join(" · ");
}

function Details({ summary, tone, children, count }: { summary: string; tone?: "bad" | "warn"; children: ReactNode; count: number }) {
  if (count === 0) return null;
  return (
    <details className="rn-list">
      <summary className={tone}>{summary}</summary>
      {children}
    </details>
  );
}

function Counts({ s, set }: { s: RunStage; set: RunSettings }) {
  const c = s.counts;
  const n = (k: string) => c[k] ?? 0;
  const has = (k: string) => c[k] !== undefined;
  if (s.key === "feeds") {
    const feeds = feedLines(s);
    return (
      <>
        <div className="rn-kv">
          <span>
            <Num n={n("read")} href="#sources/feeds" /> of {fmt(n("feeds"))} read
          </span>
          {n("failed") > 0 ? (
            <span className="bad">
              <Num n={n("failed")} href="#sources/feeds" /> failed
            </span>
          ) : null}
          <span>
            <Num n={n("seen")} href="#sources/postings" /> postings seen
          </span>
          <span>
            <Num n={n("new")} href="#sources/postings" /> new
          </span>
          <span>
            <Num n={n("closed")} href="#sources/postings" /> closed
          </span>
        </div>
        <Details count={feeds.length} summary={`Each feed (${feeds.length})${feeds.some((f) => f.status === "failed") ? `, ${feeds.filter((f) => f.status === "failed").length} did not answer` : ""}`} tone={feeds.some((f) => f.status === "failed") ? "bad" : undefined}>
          <ul>
            {feeds.map((f) => (
              <li key={f.feed} className={f.status}>
                <a href={`#sources/feeds/${f.feed}`} className="nm">
                  {f.name}
                </a>
                <span className="w">{LIST_WORD[f.status] ?? f.status}</span>
                <span className="v">
                  {f.status === "read" || f.postings > 0 ? (
                    <>
                      <a href={`#sources/postings?feed=${encodeURIComponent(f.feed)}`}>{fmt(f.postings)} postings</a>, {fmt(f.added)} new
                    </>
                  ) : null}
                </span>
                {f.reason ? <Why reason={f.reason} details={f.details} /> : null}
              </li>
            ))}
          </ul>
        </Details>
      </>
    );
  }
  if (s.key === "sites") {
    const sites = siteLines(s);
    return (
      <>
        <div className="rn-kv">
          <span>
            <Num n={n("searches")} href="#sources/sites" /> searches
          </span>
          <span>
            <Num n={n("found")} href="#sources/sites" /> found
          </span>
          <span>
            <Num n={n("new")} href="#sources/postings" /> kept as new
          </span>
          {has("searchesLeft") ? (
            <span>
              searches left today: <b>{fmt(n("searchesLeft"))}</b>
            </span>
          ) : null}
        </div>
        <Details count={sites.length} summary={`Each site and its searches (${sites.length})`}>
          <ul>
            {sites.map((x) => (
              <li key={x.site} className={x.status}>
                <a href="#sources/sites" className="nm">
                  {x.name}
                </a>
                <span className="w">{LIST_WORD[x.status] ?? x.status}</span>
                <span className="v">
                  {x.searches} searches, {x.found} found, {x.added} kept
                </span>
                {x.reason ? <span className="why">{x.reason}</span> : null}
                <span className="site-state">{siteState(x)}</span>
                {x.queries.length ? (
                  <ul className="q">
                    {x.queries.map((q, i) => (
                      <li key={i}>
                        <span className="nm">
                          &quot;{q.query}&quot; {q.remote ? "remote" : q.place}
                        </span>
                        <span className="v">
                          found {q.found}, {q.fresh} not found by an earlier search of this run
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </Details>
      </>
    );
  }
  if (s.key === "pick") {
    const np = notPicked(s);
    const country = typeof s.detail["country"] === "string" && s.detail["country"] ? s.detail["country"] : "your country";
    return (
      <>
        <div className="rn-kv">
          <span>
            <Num n={n("new")} href="#sources/postings" /> new
          </span>
          <span>
            → <Num n={n("inScope")} href="#sources/postings" /> in your scope
          </span>
          <span>
            → <Num n={n("yourKind")} href="#sources/postings" /> your kind of role
          </span>
          <span>
            → best <Num n={n("picked")} href="#sources/postings" /> picked
          </span>
          {n("waiting") > 0 ? (
            <span>
              <b>{fmt(n("waiting"))}</b> wait for another run
            </span>
          ) : null}
        </div>
        {n("near") + n("country") + n("remote") + n("elsewhere") > 0 ? (
          <div className="rn-live" aria-label="Postings by place and how many were picked from each">
            <span>
              <b>{fmt(n("near"))}</b> near home, <b>{fmt(n("country"))}</b> in {country}, <b>{fmt(n("remote"))}</b> remote, <b>{fmt(n("elsewhere"))}</b> elsewhere
            </span>
            <br />
            <span>
              picked <b>{fmt(n("pickedNear"))}</b> near home, <b>{fmt(n("pickedCountry"))}</b> in {country}, <b>{fmt(n("pickedRemote"))}</b> remote, <b>{fmt(n("pickedElsewhere"))}</b> elsewhere
            </span>
          </div>
        ) : null}
        {np.length ? (
          <div className="rn-live">
            not picked, top reasons: {np.map((r) => `${r.text} ${fmt(r.count)}`).join(" · ")} · <a href="#sources/postings">see the postings</a>
          </div>
        ) : null}
      </>
    );
  }
  if (s.key === "score") {
    const inWork = namedLines(s, "inWork");
    const unscored = namedLines(s, "unscored");
    return (
      <>
        <div className="rn-kv">
          <span>
            <Num n={n("scored")} href="#today" /> of {fmt(n("total"))} scored
          </span>
          <span className="ok">
            <Num n={n("strong")} href="#today" /> strong
          </span>
          <span>
            <Num n={n("maybe")} href="#today" /> maybe
          </span>
          <span>
            <Num n={n("skip")} href="#today" /> skip
          </span>
          {n("couldNot") > 0 ? (
            <span className="warn">
              <b>{fmt(n("couldNot"))}</b> could not be scored
            </span>
          ) : null}
        </div>
        {s.status === "running" && inWork.length ? (
          <div className="rn-live" aria-live="polite">
            in work now: {inWork.map((p) => `${p.title} at ${p.company}`).join(" · ")}
            {typeof s.detail["golemStep"] === "string" && s.detail["golemStep"] ? <span className="step"> · golem&apos;s step: {String(s.detail["golemStep"])}</span> : null}
          </div>
        ) : null}
        {s.status !== "running" && unscored.length ? <div className="rn-live">not scored, picked again next run: {unscored.map((p) => `${p.title} at ${p.company}`).join(" · ")}</div> : null}
      </>
    );
  }
  if (s.key === "places") {
    const rows = companyLines(s);
    const failed = rows.filter((r) => r.status === "failed").length;
    return (
      <>
        <div className="rn-kv">
          <span>
            <Num n={n("read")} href="#sources/companies" /> of up to {fmt(n("companies") || set.offices)} companies read
          </span>
          <span>
            <Num n={n("offices")} href="#sources/places" /> offices found
          </span>
          <span>
            <Num n={n("looked")} href="#sources/places" /> addresses looked up
          </span>
          {n("waiting") > 0 ? (
            <span>
              <b>{fmt(n("waiting"))}</b> wait for the cap
            </span>
          ) : null}
          <span>
            <Num n={n("placed")} href="#sources/postings" /> postings placed
          </span>
        </div>
        <Details count={rows.length} summary={`Each company (${rows.length})${failed ? `, ${failed} not read` : ""}`} tone={failed ? "bad" : undefined}>
          <ul>
            {rows.map((r, i) => (
              <li key={`${r.name}${i}`} className={r.status}>
                <a href="#sources/companies" className="nm">
                  {r.name}
                </a>
                <span className="w">{LIST_WORD[r.status] ?? r.status}</span>
                <span className="v">{r.status === "read" ? `${r.offices} office${r.offices === 1 ? "" : "s"}` : ""}</span>
                {r.reason ? <Why reason={r.reason} details={r.details} /> : null}
              </li>
            ))}
          </ul>
        </Details>
      </>
    );
  }
  return (
    <div className="rn-kv">
      <span>{n("brief") ? "brief written" : "no new brief"}</span>
      {has("packs") ? (
        <span>
          <Num n={n("packsReady")} href="#prep" /> of {fmt(n("packs"))} prep packs ready
        </span>
      ) : null}
      {n("top") > 0 ? (
        <span>
          best <Num n={n("top")} href="#today" /> on Today
        </span>
      ) : null}
    </div>
  );
}

/** The plain reason of a row, with the raw text behind "technical details". */
function Why({ reason, details }: { reason: string; details: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="why">
      {reason}
      {details && details !== reason ? (
        <>
          {" "}
          <button type="button" className="t-tlink t-tech" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            technical details
          </button>
          <pre className="t-raw" id={id} hidden={!open}>
            {details}
          </pre>
        </>
      ) : null}
    </span>
  );
}

/** Calls, cost and model, only what golem reported; a model stage with none says so. */
function Spend({ s }: { s: RunStage }) {
  if (s.key === "feeds" || s.key === "sites" || s.key === "pick") return null;
  if (s.status !== "done" && s.status !== "failed" && s.status !== "stopped" && s.status !== "skipped") return null;
  const parts = [s.calls !== null ? `${fmt(s.calls)} model call${s.calls === 1 ? "" : "s"}` : "", s.cost !== null ? money(s.cost) : "", s.model ?? ""].filter(Boolean);
  if (s.golemRuns.length === 0 && parts.length === 0) return null;
  return (
    <div className="rn-spend">
      {parts.length ? parts.join(" · ") : "calls and cost not reported"}
      {s.golemRuns.length ? (
        <>
          {" · "}
          golem {s.golemRuns.length === 1 ? "run" : "runs"}: {s.golemRuns.map((r) => <code key={r}>{r}</code>)}
        </>
      ) : null}
    </div>
  );
}

export type RowActions = {
  /** Start this step alone. Returns the server's plain sentence when it cannot, else null. */
  run: (key: StageKey) => Promise<string | null>;
  /** The settings field the "change the limit" button takes the person to. */
  toLimit: () => void;
};

export function StageRow({ s, index, set, current, past, from, actions }: { s: RunStage; index: number; set: RunSettings; current: number | null; past?: boolean; from?: (id: number) => string | null; actions?: RowActions }) {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const earlier = s.run != null && current !== null && s.run !== current;
  const shown = s.status === "idle" || s.status === "waiting" ? s.status : earlier && s.status === "running" ? "done" : s.status;
  const cls = shown === "running" ? "now" : shown === "done" ? "done" : shown === "failed" ? "bad" : shown === "waiting" || shown === "idle" ? "wait" : "warn";
  const ms = s.startedAt && s.finishedAt ? +new Date(s.finishedAt) - +new Date(s.startedAt) : null;
  const had = s.run != null || Object.keys(s.counts).length > 0;
  const label = s.key === "pick" ? "change the limit" : !had ? "run this step" : s.key === "score" ? "pick and score again" : s.key === "feeds" ? "read feeds again" : s.key === "sites" ? "search again" : "run this step";
  const press = async () => {
    if (s.key === "pick") return actions?.toLimit();
    setBusy(true);
    setSaid(null);
    const err = await actions?.run(s.key);
    setBusy(false);
    setSaid(err ?? null);
  };
  const waits = shown === "waiting" || shown === "idle";
  return (
    <li className={`rn-stage ${cls}`} aria-label={`Step ${index + 1}: ${s.title}`}>
      <span className="n" aria-hidden="true">
        {index + 1}
      </span>
      <div className="what">
        <h3 className="t">{s.title}</h3>
        <div className="sm">{DOES[s.key](s)}</div>
        <div className={`state ${cls}`} hidden={shown === "idle" && !past && s.run == null}>
          {shown === "idle" && past ? "not part of this run" : shown === "idle" ? "" : WORD[shown]}
          {shown === "running" && s.startedAt ? ` since ${hhmm(s.startedAt)}` : ""}
          {ms !== null && shown !== "running" ? ` · ${took(ms)}` : ""}
        </div>
      </div>
      <div className="body">
        {earlier || (s.status === "idle" && s.run != null) ? (
          <div className="rn-from">
            last result, from the run of{" "}
            {s.run != null && from?.(s.run) ? <a href={`#sources/run/${s.run}`}>{from(s.run)}</a> : s.finishedAt ? readWords(s.finishedAt) : "an earlier run"}
          </div>
        ) : null}
        {Object.keys(s.counts).length === 0 ? (
          <div className="rn-kv">
            <span>{s.status === "idle" ? (past ? "not part of this run" : "has not run yet") : s.status === "waiting" ? "waits" : s.status === "skipped" ? "did not run" : s.status === "failed" ? "did not finish" : s.status === "stopped" ? "stopped before it counted anything" : "nothing to show"}{!waits ? "" : s.key === "places" ? ` · will read up to ${set.offices} companies, near you first` : s.key === "score" ? ` · will score at most ${set.budget} postings` : ""}</span>
          </div>
        ) : (
          <Counts s={s} set={set} />
        )}
        {s.note && !(s.notes ?? []).length && (shown === "failed" || shown === "skipped" || shown === "stopped") ? <div className="rn-live">{s.note}</div> : null}
        {(s.notes ?? []).map((t, i) => (
          <div key={`n${i}`} className="rn-live rn-note" role="note">
            {t}
          </div>
        ))}
        {s.problems.map((p, i) => (
          <ProblemLine key={i} p={p} />
        ))}
        <Spend s={s} />
      </div>
      {actions ? (
        <div className="act">
          <button type="button" className="gbtn small" onClick={press} aria-busy={busy || undefined}>
            {label}
          </button>
          {said ? (
            <p className="rn-said" role="status">
              {said}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
