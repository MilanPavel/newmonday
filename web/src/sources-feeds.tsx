import { useEffect, useRef, type ReactNode } from "react";
import { getFeed, type FeedDetail } from "./sources-api.ts";
import { CLASS_ORDER, classLabel, dayLabel, Empty, Failed, fmt, hhmm, Skeleton, Status, tookShort, useLoad, whenWords } from "./sources-ui.tsx";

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

export function FeedPanel({ feed, cc, onClose }: { feed: string; cc: string; onClose: () => void }) {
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
