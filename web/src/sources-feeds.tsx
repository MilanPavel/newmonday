import { useEffect, useRef, useState, type ReactNode } from "react";
import { ResearcherRefused } from "./researcher.tsx";
import { ClassLegend, Spark, StackBar } from "./sources-charts.tsx";
import { getFeed, setSite, type FeedDetail, type FeedRow, type McpView, type SiteRow } from "./sources-api.ts";
import { CLASS_ORDER, classLabel, dayLabel, Empty, Failed, fmt, hhmm, Skeleton, Status, tookShort, useLoad, whenWords, readWords } from "./sources-ui.tsx";

/**
 * A side panel on a wide screen, a full-screen sheet on a narrow one (the CSS decides). It takes the focus when it opens, closes on
 * Escape and on its own button, and gives the focus back to what opened it.
 */
export function Panel({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      const o = opener.current;
      if (o instanceof HTMLElement && o.isConnected) o.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside
      className="det"
      ref={ref}
      tabIndex={-1}
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <button type="button" className="close" aria-label="Close" onClick={onClose}>
        ×
      </button>
      {children}
    </aside>
  );
}

const canOpen = (e: React.MouseEvent) => !(e.target instanceof Element && e.target.closest("a, button"));

/** The answered column: "51/52" for a feed asked per company, yes or no for a board. */
function answered(f: FeedRow): ReactNode {
  const l = f.last;
  if (!l) return <span className="sm">–</span>;
  if (f.kind === "per company") return `${l.answered}/${l.asked}`;
  return l.answered > 0 ? "yes" : <span className="er">no</span>;
}

export function FeedsTab({ feeds, cc, selected, hrefOf, onOpen, onClose }: { feeds: FeedRow[]; cc: string; selected: string | null; hrefOf: (feed: string) => string; onOpen: (feed: string) => void; onClose: () => void }) {
  return (
    <>
      <ClassLegend cc={cc} />
      <div className={selected ? "tw withpanel" : "tw"}>
        <table className="t stack">
          <caption className="sr">The feeds, one row each. Select a feed to see its last night.</caption>
          <thead>
            <tr>
              <th scope="col">Feed</th>
              <th scope="col">Last night</th>
              <th scope="col" className="num">Answered</th>
              <th scope="col" className="num">Open</th>
              <th scope="col" className="wide">Where its postings are</th>
              <th scope="col" className="num">New</th>
              <th scope="col" className="num">Closed</th>
              <th scope="col" className="num">Dupes</th>
              <th scope="col">14 nights, new</th>
            </tr>
          </thead>
          <tbody>
            {feeds.map((f) => (
              <tr key={f.feed} className={selected === f.feed ? "click sel" : "click"} onClick={(e) => canOpen(e) && onOpen(f.feed)}>
                <td data-label="Feed" className="first">
                  <a className="nm rowlink" href={hrefOf(f.feed)} aria-current={selected === f.feed ? "true" : undefined}>
                    {f.name}
                  </a>
                  <div className="sm">{f.kind}</div>
                </td>
                <td data-label="Last night">
                  <Status status={f.status} />
                </td>
                <td data-label="Answered" className="num">{answered(f)}</td>
                <td data-label="Open" className="num">{fmt(f.open)}</td>
                <td data-label="Where its postings are" className="wide">
                  <StackBar classes={f.classes} open={f.open} cc={cc} />
                </td>
                <td data-label="New" className="num">{f.last ? `+${fmt(f.added)}` : "–"}</td>
                <td data-label="Closed" className="num">{f.last ? fmt(f.closed) : "–"}</td>
                <td data-label="Dupes" className="num">{f.last ? fmt(f.duplicates) : "–"}</td>
                <td data-label="14 nights, new">
                  <Spark values={f.nights.map((n) => n.added)} bad={f.status === "bad"} label={`New postings in the last ${f.nights.length} nights, ${f.name}: ${f.nights.map((n) => n.added).join(", ")}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {selected ? <FeedPanel feed={selected} cc={cc} onClose={onClose} /> : null}
      </div>
      <p className="note">Duplicates are dropped by feed id, then by company + title + place across feeds. A posting a feed stops listing is closed after two reads in a row without it, not deleted; a feed stopped by its page cap closes nothing.</p>
    </>
  );
}

function FeedPanel({ feed, cc, onClose }: { feed: string; cc: string; onClose: () => void }) {
  const load = useLoad(() => getFeed(feed), feed);
  const f = load.data;
  return (
    <Panel label={f ? `${f.name}, its last night` : "A feed"} onClose={onClose}>
      {load.error && !f ? (
        /^no such feed/.test(load.error) ? (
          <Empty>There is no feed called &ldquo;{feed}&rdquo;.</Empty>
        ) : (
          <Failed what="This feed" error={load.error} onRetry={load.reload} />
        )
      ) : !f ? (
        <Skeleton rows={7} label="Reading the feed" />
      ) : (
        <FeedBody f={f} cc={cc} />
      )}
    </Panel>
  );
}

function FeedBody({ f, cc }: { f: FeedDetail; cc: string }) {
  const l = f.last;
  return (
    <>
      <h2 tabIndex={-1}>{f.name}</h2>
      <div className="s">
        {f.kind} · {fmt(f.open)} open · <Status status={f.status} />
      </div>
      {f.message ? (
        <>
          <h3>What went wrong</h3>
          <div className={f.status === "bad" ? "err" : "wrn"}>{f.message}</div>
        </>
      ) : null}
      {l ? (
        <>
          <h3>
            {whenWords(l.at) === "last night" ? "Last night" : dayLabel(l.at)}, {hhmm(l.at)}
          </h3>
          <dl className="kv">
            <dt>requests</dt>
            <dd>{l.asked} asked, {l.answered} answered</dd>
            <dt>not modified (304)</dt>
            <dd>{l.notModified}{l.notModified ? " · kept what was held" : ""}</dd>
            <dt>retries (429, 503)</dt>
            <dd>{l.retries}</dd>
            <dt>postings in answers</dt>
            <dd>{fmt(l.postings)}</dd>
            <dt>new</dt>
            <dd>+{fmt(l.added)}</dd>
            <dt>duplicates dropped</dt>
            <dd>{fmt(l.duplicates)}</dd>
            <dt>closed</dt>
            <dd>{fmt(l.closed)}</dd>
            {l.skipped ? (
              <>
                <dt>could not be read</dt>
                <dd>{fmt(l.skipped)} · no company found in the ad</dd>
              </>
            ) : null}
            <dt>took</dt>
            <dd>{tookShort(l.tookMs)}</dd>
          </dl>
        </>
      ) : (
        <>
          <h3>Last night</h3>
          <p className="p">This feed has not been read yet. The first night shift reads it.</p>
        </>
      )}
      <h3>Where its postings are</h3>
      <dl className="kv">
        {CLASS_ORDER.map((k) => (
          <div className="kvr" key={k}>
            <dt>
              <i className={`sw c-${k}`} aria-hidden="true" />
              {classLabel(k, cc)}
            </dt>
            <dd>
              {fmt(f.classes[k])} · {f.open ? Math.round((f.classes[k] / f.open) * 100) : 0}%
            </dd>
          </div>
        ))}
      </dl>
      <h3>How it is read</h3>
      <p className="p soft">
        {f.how} Polite: one generic User-Agent, at most {f.polite.concurrency} requests at once, conditional requests where the feed sends validators.
      </p>
      {f.runs.length ? (
        <>
          <h3>The last {f.runs.length} runs</h3>
          <dl className="kv">
            {f.runs.map((r) => (
              <div className="kvr" key={r.run}>
                <dt>{dayLabel(r.at)}</dt>
                <dd>
                  +{fmt(r.added)} new{r.failed ? <> · <span className="er">failed</span></> : null}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      {f.companies.length ? (
        <>
          <h3>Companies on {f.name}</h3>
          <dl className="kv">
            {f.companies.map((c) => (
              <div className="kvr" key={c.id}>
                <dt>{c.name}</dt>
                <dd>
                  {c.problem ? <span className="er">{c.problem}</span> : <>{fmt(c.open)} open</>}
                  {c.capped ? <span className="warn"> · read to the page cap</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </>
  );
}

// ---- job sites -----------------------------------------------------------------------------------------------------

const host = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function SitesTab({ mcp, onChange }: { mcp: McpView; onChange: (m: McpView) => void }) {
  const [problem, setProblem] = useState<{ site: string; text: string } | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const flip = (s: SiteRow) => {
    const enabled = !s.enabled;
    setProblem(null);
    onChange({ ...mcp, sites: mcp.sites.map((x) => (x.id === s.id ? { ...x, enabled } : x)) });
    setPending((p) => new Set(p).add(s.id));
    setSite(s.id, enabled).then(
      (m) => {
        setPending((p) => (p.delete(s.id), new Set(p)));
        onChange(m);
      },
      (e: unknown) => {
        setPending((p) => (p.delete(s.id), new Set(p)));
        onChange({ ...mcp, sites: mcp.sites.map((x) => (x.id === s.id ? { ...x, enabled: s.enabled } : x)) });
        setProblem({ site: s.id, text: `${s.name} was not switched ${enabled ? "on" : "off"}: ${e instanceof Error ? e.message : String(e)}. It is ${s.enabled ? "on" : "off"} still.` });
      },
    );
  };
  return (
    <>
      {mcp.researcher === "refused" ? (
        <p className="srcmsg bad" role="status">
          <ResearcherRefused />
        </p>
      ) : null}
      <table className="t stack sites">
        <caption className="sr">The job sites golem searches for you</caption>
        <thead>
          <tr>
            <th scope="col">Job site</th>
            <th scope="col">Last search</th>
            <th scope="col" className="num">Finds</th>
            <th scope="col" className="num">Searches today</th>
            <th scope="col" className="sw-col">Searching</th>
          </tr>
        </thead>
        <tbody>
          {mcp.sites.map((s) => (
            <tr key={s.id} className={s.enabled ? "" : "off"}>
              <td data-label="Job site" className="first">
                <a className="nm" href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.name}<span className="sr"> (opens the site)</span>
                </a>
                <div className="sm">
                  {host(s.url)}
                  {s.remote ? " · remote jobs only" : ""}
                  {s.everyMinutes ? ` · one search an hour` : ""}
                </div>
              </td>
              <td data-label="Last search">
                {s.lastSearchAt ? (
                  <>
                    <span className={s.lastStatus === "failed" ? "er" : ""}>{s.lastStatus === "failed" ? "failed" : "done"}</span> <span className="sm inl">{readWords(s.lastSearchAt)}</span>
                    {s.lastStatus === "failed" && s.lastReason ? <div className="er">{s.lastReason}</div> : null}
                  </>
                ) : (
                  <span className="sm">never searched</span>
                )}
              </td>
              <td data-label="Finds" className="num">
                {fmt(s.finds)}
                <div className="sm">{fmt(s.matches)} {s.matches === 1 ? "match" : "matches"}</div>
              </td>
              <td data-label="Searches today" className="num">
                {s.searchedToday} of {mcp.cap}
                <div className="sm">{s.remainingToday} left</div>
              </td>
              <td data-label="Searching" className="sw-col">
                <button type="button" role="switch" aria-checked={s.enabled} aria-label={`Search ${s.name}`} className={s.enabled ? "switch on" : "switch"} onClick={() => flip(s)} aria-busy={pending.has(s.id) || undefined}>
                  <i aria-hidden="true" />
                  <span>{s.enabled ? "on" : "off"}</span>
                </button>
              </td>
            </tr>
          ))}
          {mcp.sites.length === 0 ? (
            <tr>
              <td colSpan={5} className="sm">
                No job site is set up.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {problem ? (
        <p className="srcmsg bad" role="alert">
          {problem.text}
        </p>
      ) : null}
      <p className="note">
        golem searches these sites for you, at most {mcp.cap} times a day each (the night&rsquo;s search and &ldquo;Search more sources&rdquo; together). Off: the site is left out of both, and what it found stays. A find that a site has not returned for {mcp.keepDays} days is deleted. A search that cannot run says why here. A find shows the site&rsquo;s name as its source and opens on the site&rsquo;s own job page. Jobicy asks for at most one automated search an hour, so a second search within the hour waits.
      </p>
    </>
  );
}
