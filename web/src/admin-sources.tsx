import { useMemo, useState } from "react";
import { ResearcherRefused } from "./researcher.tsx";
import { groupProblems } from "./health.ts";
import { getRunState } from "./run-api.ts";
import { getOverview, setSite, type FeedRow, type McpView, type Overview, type SiteRow } from "./sources-api.ts";
import { FeedPanel, Panel } from "./sources-feeds.tsx";
import { noteOf, stateOf, type SourceKind, type SourceState } from "./source-state.ts";
import { Empty, Failed, fmt, hhmm, readWords, Skeleton, useLoad } from "./sources-ui.tsx";

/** One row of the table: a feed or a job site, the same kind of thing here. */
export type SourceItem = {
  /** The hash id: the feed id, or `site-` and the site id. */
  id: string;
  kind: SourceKind;
  name: string;
  state: SourceState;
  /** When it was last read or searched; null before the first time. */
  last: string | null;
  open: number;
  /** New postings in a read of today; null when the source has no such number. */
  newToday: number | null;
  note: string;
  off: boolean;
};

const sameDay = (iso: string, now: Date): boolean => new Date(iso).toDateString() === now.toDateString();

/** The rows, with each source's state taken from the groups Health shows. */
export function sourceItems(feeds: FeedRow[], mcp: McpView, groups: ReturnType<typeof groupProblems>, nextAt: string, now = new Date()): SourceItem[] {
  const items: SourceItem[] = feeds.map((f) => {
    const state = stateOf(groups, "feed", f.name);
    const last = f.last?.at ?? null;
    return {
      id: f.feed,
      kind: "feed",
      name: f.name,
      state,
      last,
      open: f.open,
      newToday: f.last && sameDay(f.last.at, now) ? f.last.added : 0,
      note: state === "fine" ? (f.status === "unread" ? "not read yet" : "") : noteOf(groups, "feed", f.name, nextAt),
      off: false,
    };
  });
  for (const s of mcp.sites) {
    const state = s.enabled ? stateOf(groups, "site", s.name) : "fine";
    items.push({
      id: `site-${s.id}`,
      kind: "site",
      name: s.name,
      state,
      last: s.lastSearchAt,
      open: s.finds,
      newToday: null,
      note: !s.enabled ? "switched off" : state === "fine" ? (s.lastSearchAt ? "" : "not searched yet") : noteOf(groups, "site", s.name, nextAt),
      off: !s.enabled,
    });
  }
  return items;
}

const STATE_WORD: Record<SourceState, string> = { fine: "fine", retrying: "retrying", needs: "needs you" };

/** Admin → Sources: every place jobs come from, in one table. A row opens what it has to show; state is Health's grouping. */
export function SourcesTable({ selected, hrefOf, onOpen, onClose }: { selected: string | null; hrefOf: (id: string) => string; onOpen: (id: string) => void; onClose: () => void }) {
  const ov = useLoad(() => getOverview(null), "sources-table");
  const run = useLoad(getRunState, "sources-health");
  const [kind, setKind] = useState<"" | SourceKind>("");
  const [problem, setProblem] = useState(false);
  const mcp = ov.data?.mcp ?? null;
  const items = useMemo(() => {
    if (!ov.data || !run.data) return null;
    const nextAt = hhmm(run.data.next.at);
    return sourceItems(ov.data.feeds, ov.data.mcp, groupProblems(run.data.stages), nextAt);
  }, [ov.data, run.data]);

  if (ov.error && !ov.data) return <Failed what="The sources" error={ov.error} onRetry={ov.reload} />;
  if (!items || !ov.data) return <Skeleton rows={9} label="Reading the sources" />;
  const shown = items.filter((i) => (!kind || i.kind === kind) && (!problem || i.state !== "fine"));
  const feeds = items.filter((i) => i.kind === "feed").length;
  const sites = items.length - feeds;
  const withProblem = items.filter((i) => i.state !== "fine").length;
  const open = selected ? items.find((i) => i.id === selected) : undefined;
  const changeSites = (m: McpView) => ov.set({ ...ov.data!, mcp: m } as Overview);
  return (
    <>
      <div className="adm-head">
        <p className="adm-sub">Every place jobs come from, in one table. Feeds and job sites are the same kind of thing here.</p>
        <a className="abtn pri" href="#admin/companies" title="Add a company board by name or link, on the Companies page">
          + add a source
        </a>
      </div>
      {mcp?.researcher === "refused" ? (
        <p className="srcmsg bad" role="status">
          <ResearcherRefused />
        </p>
      ) : null}
      <div className="rn-chips" role="group" aria-label="Filter the sources">
        <span className="adm-lbl">kind</span>
        <button type="button" className={kind === "" ? "on" : undefined} aria-pressed={kind === ""} onClick={() => setKind("")}>
          all {items.length}
        </button>
        <button type="button" className={kind === "feed" ? "on" : undefined} aria-pressed={kind === "feed"} onClick={() => setKind("feed")}>
          feeds {feeds}
        </button>
        <button type="button" className={kind === "site" ? "on" : undefined} aria-pressed={kind === "site"} onClick={() => setKind("site")}>
          job sites {sites}
        </button>
        <span className="adm-lbl">state</span>
        <button type="button" className={problem ? "on" : undefined} aria-pressed={problem} onClick={() => setProblem(!problem)}>
          with a problem {withProblem}
        </button>
        <span className="sub adm-right">
          {fmt(ov.data.header.followed)} followed company boards are read through the feeds of their hiring system → <a href="#admin/companies">Companies</a>
        </span>
      </div>
      <div className={open ? "tw withpanel" : "tw"}>
        <table className="t stack">
          <caption className="sr">The sources, one row each. Select a row to see more.</caption>
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Kind</th>
              <th scope="col">State</th>
              <th scope="col">Last read</th>
              <th scope="col" className="num">Open</th>
              <th scope="col" className="num">New today</th>
              <th scope="col">Note</th>
              <th scope="col"><span className="sr">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id} className={`${selected === i.id ? "click sel" : "click"}${i.off ? " off" : ""}`} data-state={i.state} onClick={(e) => !(e.target instanceof Element && e.target.closest("a, button")) && onOpen(i.id)}>
                <td data-label="Source" className="first">
                  <a className="nm rowlink" href={hrefOf(i.id)} aria-current={selected === i.id ? "true" : undefined}>
                    {i.name}
                  </a>
                </td>
                <td data-label="Kind">{i.kind === "feed" ? "feed" : "job site"}</td>
                <td data-label="State">
                  <span className={`adm-state ${i.state}`}>
                    <i aria-hidden="true" />
                    {STATE_WORD[i.state]}
                  </span>
                </td>
                <td data-label="Last read">{i.last ? readWords(i.last) : <span className="sm">never</span>}</td>
                <td data-label="Open" className="num">{fmt(i.open)}</td>
                <td data-label="New today" className="num">{i.newToday === null ? <span className="sm">–</span> : fmt(i.newToday)}</td>
                <td data-label="Note" className={i.state === "needs" ? "er" : "sm"}>{i.note}</td>
                <td>
                  <a href={hrefOf(i.id)}>open</a>
                </td>
              </tr>
            ))}
            {shown.length === 0 ? (
              <tr>
                <td colSpan={8} className="sm">
                  {items.length === 0 ? "No source is set up." : "No source matches these filters."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {open ? (
          open.kind === "feed" ? (
            <FeedPanel feed={open.id} cc={ov.data.home.cc} onClose={onClose} />
          ) : (
            <SitePanel site={mcp?.sites.find((s) => `site-${s.id}` === open.id)} mcp={mcp as McpView} onChange={changeSites} onClose={onClose} />
          )
        ) : selected ? (
          <Panel label="Not a source" onClose={onClose}>
            <Empty>There is no source called &ldquo;{selected}&rdquo;.</Empty>
          </Panel>
        ) : null}
      </div>
      <p className="note">Job sites are searched through golem, at most {mcp?.cap ?? 0} times a day each. Switch one on or off in its panel. A feed is read in every run.</p>
    </>
  );
}

const host = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** A job site's detail: its searches today, what it found, and the switch that includes it in the searches. */
function SitePanel({ site, mcp, onChange, onClose }: { site: SiteRow | undefined; mcp: McpView; onChange: (m: McpView) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  if (!site) return null;
  const flip = () => {
    const enabled = !site.enabled;
    setProblem("");
    setBusy(true);
    onChange({ ...mcp, sites: mcp.sites.map((x) => (x.id === site.id ? { ...x, enabled } : x)) });
    setSite(site.id, enabled).then(
      (m) => {
        setBusy(false);
        onChange(m);
      },
      (e: unknown) => {
        setBusy(false);
        onChange({ ...mcp, sites: mcp.sites.map((x) => (x.id === site.id ? { ...x, enabled: site.enabled } : x)) });
        setProblem(`${site.name} was not switched ${enabled ? "on" : "off"}: ${e instanceof Error ? e.message : String(e)}. It is ${site.enabled ? "on" : "off"} still.`);
      },
    );
  };
  return (
    <Panel label={`${site.name}, its searches`} onClose={onClose}>
      <h2 tabIndex={-1}>{site.name}</h2>
      <div className="s">
        job site · <a href={site.url} target="_blank" rel="noopener noreferrer">{host(site.url)}<span className="sr"> (opens the site)</span></a>
        {site.remote ? " · remote jobs only" : ""}
      </div>
      {mcp.researcher === "refused" ? (
        <p className="srcmsg bad" role="status">
          <ResearcherRefused />
        </p>
      ) : null}
      <h3>Searching</h3>
      <p>
        <button type="button" role="switch" aria-checked={site.enabled} aria-label={`Search ${site.name}`} className={site.enabled ? "switch on" : "switch"} onClick={flip} aria-busy={busy || undefined}>
          <i aria-hidden="true" />
          <span>{site.enabled ? "on" : "off"}</span>
        </button>
      </p>
      {problem ? (
        <p className="srcmsg bad" role="alert">
          {problem}
        </p>
      ) : null}
      <h3>The last search</h3>
      {site.lastSearchAt ? (
        <dl className="kv">
          <dt>when</dt>
          <dd>{readWords(site.lastSearchAt)}</dd>
          <dt>result</dt>
          <dd>
            <span className={site.lastStatus === "failed" ? "er" : ""}>{site.lastStatus === "failed" ? "failed" : "done"}</span>
            {site.lastStatus === "failed" && site.lastReason ? <div className="er">{site.lastReason}</div> : null}
          </dd>
        </dl>
      ) : (
        <p className="p">This site has not been searched yet.</p>
      )}
      <h3>What it gave</h3>
      <dl className="kv">
        <dt>open finds</dt>
        <dd>{fmt(site.finds)}</dd>
        <dt>matches</dt>
        <dd>{fmt(site.matches)}</dd>
        <dt>searches today</dt>
        <dd>
          {site.searchedToday} of {mcp.cap} · {site.remainingToday} left
          {site.everyMinutes ? " · one search an hour" : ""}
        </dd>
      </dl>
      <p className="p soft">golem searches this site for you. Off: it is left out of the night&rsquo;s search and of &ldquo;Search more sources&rdquo;; what it found stays.</p>
    </Panel>
  );
}
