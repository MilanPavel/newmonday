import { ResearcherRefused } from "./researcher.tsx";
import { CityMap, NightChart, citiesIn } from "./sources-charts.tsx";
import type { FeedRow, FunnelStep, Overview, Scope } from "./sources-api.ts";
import { fmt, scopeLabel, Status, tookShort } from "./sources-ui.tsx";

function Funnel({ steps, scope, cc }: { steps: FunnelStep[]; scope: Scope; cc: string }) {
  const max = Math.max(1, steps[0]?.n ?? 1);
  return (
    <>
      <ol className="fun">
        {steps.map((s, i) => {
          const share = s.share === null ? null : Math.round(s.share * 100);
          const note = s.key === "inArea" ? scopeLabel(scope, cc) : s.note;
          return (
            <li key={s.key}>
              <div className="l">
                {s.label}
                <small>{note}</small>
              </div>
              <div className={s.golem ? "b g" : "b"} aria-hidden="true" data-tip={`${fmt(s.n)} ${s.label.toLowerCase()}${i && s.share !== null ? `\n${(s.share * 100).toFixed(1)}% of the step before` : ""}`}>
                <span style={{ width: `${(s.n / max) * 100}%` }} />
              </div>
              <div className="n">{fmt(s.n)}</div>
              <div className="p">{share === null ? "" : <><span className="sr">{share}% of the step before</span><span aria-hidden="true">{share}%</span></>}</div>
            </li>
          );
        })}
      </ol>
      <p className="note">Blue steps are newmonday&rsquo;s own reading, free and local. Black steps are golem&rsquo;s, and cost tokens.</p>
    </>
  );
}

/** What last night said of a feed in a line: the reason when there is one, else the counts. */
export function nightLine(f: FeedRow): string {
  if (f.message) return f.message;
  const l = f.last;
  if (!l) return "Not read yet. The first night shift reads it.";
  const asked = f.kind === "per company" ? `${l.answered} of ${l.asked} answered` : `${l.requests} ${l.requests === 1 ? "request" : "pages"}`;
  return `${asked} · +${fmt(l.added)} new · ${fmt(l.closed)} closed · ${tookShort(l.tookMs)}`;
}

export function OverviewTab({ data, scope, openFeed }: { data: Overview; scope: Scope; openFeed: (feed: string) => string }) {
  const { home, map } = data;
  const shown = citiesIn(map.cities, scope, home);
  const placed = shown.reduce((t, c) => t + c.open, 0);
  const none = data.feeds.every((f) => f.status === "unread");
  return (
    <div className="grid2">
      <section className="card" aria-labelledby="ov-funnel">
        <h2 className="ct" id="ov-funnel">
          From every ad to the few that matter<span className="r">scope: {scopeLabel(scope, home.cc)}</span>
        </h2>
        <Funnel steps={data.funnel} scope={scope} cc={home.cc} />
      </section>
      <section className="card chart" aria-labelledby="ov-nights">
        <h2 className="ct" id="ov-nights">
          New and closed each night
          <span className="r leg inline" aria-hidden="true">
            <span><i className="k-new" />new</span>
            <span><i className="k-closed" />closed</span>
          </span>
        </h2>
        <NightChart nights={data.nights} />
      </section>
      <section className="card" aria-labelledby="ov-map">
        <h2 className="ct" id="ov-map">
          Where the open postings are<span className="r">{fmt(placed)} placed · {fmt(map.remote)} remote · {fmt(map.notRead)} not read</span>
        </h2>
        <CityMap cities={map.cities} home={home} scope={scope} />
        <p className="note">One circle per city, its area the number of open postings. Scroll or use the buttons to zoom; drag to move. Hover a circle for the count.</p>
      </section>
      <section className="card" aria-labelledby="ov-health">
        <h2 className="ct" id="ov-health">
          Last night, feed by feed
        </h2>
        {none ? (
          <p className="note nomargin">No feed has been read yet. The first night shift reads all {data.header.feeds} of them.</p>
        ) : (
          <ul className="health">
            {data.feeds.map((f) => (
              <li key={f.feed}>
                <a href={openFeed(f.feed)}>
                  <b>
                    <Status status={f.status} /> {f.name}
                  </b>
                  <span className="hmsg">{nightLine(f)}</span>
                </a>
              </li>
            ))}
            {data.mcp.researcher === "refused" ? (
              <li>
                <span className="hmsg">
                  <b>Researcher</b> <ResearcherRefused />
                </span>
              </li>
            ) : null}
          </ul>
        )}
      </section>
    </div>
  );
}
