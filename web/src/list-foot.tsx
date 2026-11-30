import type { BatchItem, BatchView, McpState, SearchView, SiteRun } from "./api.ts";
import { fmt, plural } from "./words.ts";

const ITEM_MARK: Record<BatchItem["status"], string> = { queued: "·", text: "…", scoring: "…", done: "✓", failed: "✗", canceled: "–" };

function itemLine(i: BatchItem): string {
  if (i.status === "done") return `${i.score} ${i.verdict ?? ""}`.trim() + (i.hadText === false ? " (title only)" : "");
  if (i.status === "failed") return i.error ?? "failed";
  if (i.status === "canceled") return "canceled";
  if (i.status === "queued") return "waiting";
  return i.status === "text" ? "fetching the text" : "golem is reading it";
}

/** The batch being scored, or the one that just ended, with Stop while it runs. */
function ScoreBlock({ batch, onStop, onClear }: { batch: BatchView; onStop: () => void; onClear: () => void }) {
  const over = batch.done + batch.failed + batch.canceled;
  const running = batch.state === "running";
  const head =
    batch.state === "running"
      ? `Scoring ${over} of ${batch.total}${batch.failed ? ` · ${batch.failed} failed` : ""}`
      : batch.state === "stopped"
        ? `Stopped: ${batch.done} scored, ${batch.canceled} canceled${batch.failed ? `, ${batch.failed} failed` : ""}`
        : batch.state === "aborted"
          ? `Stopped early: ${batch.error ?? "golem did not take the run"}`
          : `Done: ${batch.done} scored${batch.failed ? `, ${batch.failed} failed` : ""}`;
  return (
    <div className="t-job" role="status" aria-live="polite">
      <div className="t-jobhead">
        <b>{head}</b>
        {running ? (
          <button type="button" className="t-tlink" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="button" className="t-tlink" onClick={onClear}>
            dismiss
          </button>
        )}
      </div>
      <ul className="t-steps t-scroll" tabIndex={0} aria-label="The postings of this batch">
        {batch.items.map((i) => (
          <li key={i.posting} className={i.status === "failed" ? "bad" : i.status === "done" ? "ok" : undefined}>
            <i aria-hidden="true">{ITEM_MARK[i.status]}</i> <b>{i.title}</b>, {i.company}: {itemLine(i)}
          </li>
        ))}
      </ul>
    </div>
  );
}

const SITE_MARK: Record<SiteRun["status"], string> = { waiting: "·", running: "…", done: "✓", failed: "✗", skipped: "–" };

function siteLine(s: SiteRun): string {
  if (s.status === "waiting") return "waiting";
  if (s.status === "running") return "searching…";
  if (s.status === "failed") return `failed: ${s.reason || "no reason given"}`;
  if (s.status === "skipped") return `not searched: ${s.reason || "no reason given"}`;
  const parts = [s.added === 0 ? "nothing new" : `${plural(s.added, "new find")}`];
  if (s.duplicates) parts.push(`${fmt(s.duplicates)} already known`);
  if (s.reason) parts.push(s.reason);
  return parts.join(", ");
}

/** What a search of the job sites did, site by site: new finds, a site that failed, one the day's cap stopped, golem missing. */
function SearchBlock({ search, onClear }: { search: SearchView; onClear: () => void }) {
  const running = search.state === "running";
  const tried = search.sites.filter((s) => s.status === "done" || s.status === "failed");
  const failed = search.sites.filter((s) => s.status === "failed");
  const added = search.sites.reduce((n, s) => n + s.added, 0);
  const head = running
    ? "Searching the job sites…"
    : tried.length === 0
      ? "Nothing was searched"
      : failed.length
        ? `Search finished, ${failed.length === 1 ? `${failed[0]!.name} failed` : `${failed.length} sites failed`}${added ? ` · ${plural(added, "new find")}` : ""}`
        : added
          ? `Search finished: ${plural(added, "new find")}`
          : "Search finished: nothing new";
  return (
    <div className="t-job" role="status" aria-live="polite">
      <div className="t-jobhead">
        <b>{head}</b>
        {!running ? (
          <button type="button" className="t-tlink" onClick={onClear}>
            dismiss
          </button>
        ) : null}
      </div>
      <ul className="t-steps">
        {search.sites.map((s) => (
          <li key={s.site} className={s.status === "failed" ? "bad" : s.status === "done" ? "ok" : s.capped ? "warn" : undefined}>
            <i aria-hidden="true">{SITE_MARK[s.status]}</i> <b>{s.name}</b>: {siteLine(s)}
          </li>
        ))}
      </ul>
    </div>
  );
}

type Props = {
  waiting: number;
  confirmed: boolean;
  golem: { available: boolean; reason: string | null };
  batch: BatchView | null;
  scoreProblem: string | null;
  onScore: (n: number) => void;
  onStop: () => void;
  onClearBatch: () => void;
  mcp: McpState["mcp"] | null;
  search: SearchView | null;
  searchProblem: string | null;
  onSearch: () => void;
  onClearSearch: () => void;
};

/** The default size of "Score the best N". */
export const BEST = 10;

/**
 * The line under the list: how many postings wait for a score and "Score the best N", then "Search more sources".
 * Neither button is ever disabled. What cannot run says why, in place: no confirmed profile, golem not available, a batch
 * or a search under way, nothing waiting, the day's cap of searches reached.
 */
export function ListFoot(p: Props) {
  const scoring = p.batch?.state === "running";
  const searching = p.search?.state === "running";
  const n = Math.min(BEST, Math.max(1, p.waiting));
  const sites = p.mcp?.sites ?? [];
  const on = sites.filter((s) => s.enabled);
  const capped = on.length > 0 && on.every((s) => s.remainingToday <= 0);
  return (
    <div className="t-foot">
      {p.batch ? <ScoreBlock batch={p.batch} onStop={p.onStop} onClear={p.onClearBatch} /> : null}
      {p.search ? <SearchBlock search={p.search} onClear={p.onClearSearch} /> : null}
      {p.scoreProblem ? (
        <p className="t-err t-fpad" role="alert">
          {p.scoreProblem}
        </p>
      ) : null}
      {p.searchProblem ? (
        <p className="t-err t-fpad" role="alert">
          {p.searchProblem}
        </p>
      ) : null}
      <div className="t-waiting">
        <span className="t-wtxt">{p.waiting > 0 ? <><b>{fmt(p.waiting)}</b> more {p.waiting === 1 ? "waits" : "wait"} for a score</> : "Nothing waits for a score in this scope."}</span>
        <span className="t-wbtns">
          {p.waiting > 0 ? (
            <button type="button" className="t-pbtn" aria-busy={scoring} onClick={() => p.onScore(n)}>
              {scoring ? "Scoring…" : `Score the best ${n}`}
            </button>
          ) : null}
          <button type="button" className="t-gbtn" aria-busy={searching} onClick={p.onSearch}>
            {searching ? "Searching…" : "Search more sources"}
          </button>
        </span>
        {!p.confirmed ? (
          <p className="t-fnote">
            Nothing is scored until you confirm a profile: golem scores against it. <a href="#profile">Open the profile</a>.
          </p>
        ) : null}
        {!p.golem.available ? (
          <p className="t-fnote" role="status">
            golem is not available: {p.golem.reason ?? "no reason given"}. Scoring and the job-site search wait for it.
          </p>
        ) : null}
        {sites.length > 0 && on.length === 0 ? (
          <p className="t-fnote">
            Every job site is switched off. <a href="#sources">Open Sources</a>.
          </p>
        ) : capped && !p.search ? (
          <p className="t-fnote">Today&apos;s searches are used up on every job site ({p.mcp!.cap} a site). They start again tomorrow.</p>
        ) : null}
      </div>
    </div>
  );
}
