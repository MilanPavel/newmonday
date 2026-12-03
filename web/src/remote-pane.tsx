import { memo, useEffect, useState, type ReactNode } from "react";
import { CompanyLogo } from "./company-logo.tsx";
import { fetchRemote, FILTERS, type Filter, type Filters, type RemoteList, type RemotePosting } from "./remote-api.ts";
import { RemoteWorld } from "./remote-world.tsx";
import { CAN_HIRE_MARK, clockOf, contractWords, dayLine, hoursChip, hoursSentence, kindWords, minutesOf, payWords } from "./remote-words.ts";
import { estimateWord } from "./map-data.ts";
import { fmt, message, plural } from "./words.ts";
import "./remote.css";

export const DEFAULT_FILTERS: Filters = { canHire: true, together: false, employee: false, pay: false };

/** The Remote list, read again when a filter changes or `reload` does. */
export function useRemote(filters: Filters, reload: number): { list: RemoteList | null; failed: string | null; busy: boolean; retry: () => void } {
  const [got, setGot] = useState<{ key: string; list: RemoteList } | null>(null);
  const [bad, setBad] = useState<{ key: string; text: string } | null>(null);
  const [again, setAgain] = useState(0);
  const key = `${FILTERS.map((k) => (filters[k] ? 1 : 0)).join("")}|${reload}|${again}`;
  useEffect(() => {
    let alive = true;
    fetchRemote(filters).then(
      (list) => alive && (setGot({ key, list }), setBad(null)),
      (e: unknown) => alive && setBad({ key, text: message(e) }),
    );
    return () => {
      alive = false;
    };
    // `key` carries everything the read depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // The list stays on screen while the next read is on its way.
  return { list: got?.list ?? null, failed: bad ? bad.text : null, busy: got?.key !== key && bad?.key !== key, retry: () => setAgain((n) => n + 1) };
}

const Card = memo(function Card({ p, on, onOpen }: { p: RemotePosting; on: boolean; onOpen: (p: RemotePosting, from: HTMLElement) => void }) {
  const f = p.facts;
  const scored = p.score !== null;
  const verdict = p.verdict ?? "skip";
  const together = f.hours.together;
  return (
    <li className="t-li">
      <button type="button" className={on ? "t-row sel rc" : "t-row rc"} data-id={p.id} aria-current={on ? "true" : undefined} aria-haspopup="dialog" onClick={(e) => onOpen(p, e.currentTarget)}>
        <span className={`sc ${scored ? verdict : "none"}`}>
          {scored ? p.score : "–"}
          <small>{scored ? verdict : estimateWord(p.estimate)}</small>
          <span className="sr">{scored ? ` of 100, ${verdict}` : `, not scored, the quick estimate says ${estimateWord(p.estimate)}`}</span>
        </span>
        <span className="rmain">
          <span className="t">
            <span className="tt">{p.title}</span>
            {p.stale && scored ? <span className="old">old score</span> : null}
          </span>
          <span className="s">
            <CompanyLogo name={p.company} has={p.hasLogo} big />
            {p.company} · {kindWords(f)}
          </span>
          <span className="rchips">
            <span className={`rchip ${f.canHire.answer}`}>
              <span aria-hidden="true">{CAN_HIRE_MARK[f.canHire.answer]} </span>
              {f.canHire.answer === "unclear" ? "hiring area not stated" : f.canHire.why}
              <span className="sr">{f.canHire.answer === "yes" ? ", they can hire you" : f.canHire.answer === "no" ? ", they cannot hire you" : ", unclear if they can hire you"}</span>
            </span>
            <span className={`rchip${together === 0 ? " zero" : ""}`}>{hoursChip(f)}</span>
            <span className="rchip">{contractWords(f)}</span>
            <span className="rchip">{payWords(f)}</span>
          </span>
        </span>
      </button>
    </li>
  );
});

const FILTER_WORDS = (country: string, hours: number): Record<Filter, string> => ({
  canHire: `can hire me in ${country}`,
  together: `${hours} h or more together`,
  employee: "employee, not contractor",
  pay: "pay is shown",
});

type Props = {
  list: RemoteList | null;
  failed: string | null;
  busy: boolean;
  onRetry: () => void;
  filters: Filters;
  onFilters: (f: Filters) => void;
  /** The country of the person's home, "Czechia"; "my country" when unknown. */
  country: string;
  opened: number | null;
  onOpen: (p: RemotePosting, from: HTMLElement | null) => void;
  /** The drawer, over the right side. */
  children?: ReactNode;
};

/** The hour axis: the person's day, from three hours before it starts for 24 hours, in the person's time. */
function Hours({ list, opened, onOpen }: { list: RemoteList; opened: number | null; onOpen: Props["onOpen"] }) {
  const day = list.you.workingDay;
  const ws = minutesOf(day.start);
  const we = minutesOf(day.end);
  const a0 = (Math.floor(ws / 60) - 3) * 60;
  const a1 = a0 + 1440;
  const pc = (m: number): number => ((Math.min(Math.max(m, a0), a1) - a0) / 1440) * 100;
  const ticks: number[] = [];
  for (let m = a0; m <= a1; m += 120) ticks.push(m);
  return (
    <div className="rh">
      <p className="rh-key">
        <i className="k core" /> the team&apos;s core hours, in your time · <i className="k ovl" /> the hours you share · <i className="k zone" /> only the team&apos;s zone is stated, a normal day is assumed · <i className="k async" /> async, no fixed hours · no bar: hours not stated. The shaded column is your working day.
      </p>
      <div className="rh-axis" aria-hidden="true">
        <span />
        <div className="tr">
          {ticks.map((m) => (
            <span key={m} style={{ left: `${pc(m)}%` }}>
              {clockOf(m)}
            </span>
          ))}
        </div>
        <span className="lbl">together</span>
      </div>
      <ul aria-label="Shared hours with each team, in your time">
        {list.postings.map((p) => {
          const h = p.facts.hours;
          const from = h.yourFrom;
          const to = h.yourTo;
          const bar = from !== null && to !== null && Math.min(to, a1) > Math.max(from, a0);
          const o = bar && h.together ? { s: Math.max(ws, from), e: Math.min(we, to) } : null;
          return (
            <li key={p.id}>
              <button type="button" className={opened === p.id ? "rh-row sel" : "rh-row"} data-id={p.id} aria-label={hoursSentence(p)} aria-haspopup="dialog" onClick={(e) => onOpen(p, e.currentTarget)}>
                <span className="nm" aria-hidden="true">
                  <b>{p.company}</b>
                  {h.state === "async" ? " · no fixed hours" : h.teamZone ? ` · ${h.teamZone.replace(/_/g, " ")}` : ""}
                </span>
                <span className="tr2" aria-hidden="true">
                  <span className="mine" style={{ left: `${pc(ws)}%`, width: `${pc(we) - pc(ws)}%` }} />
                  {h.state === "async" ? <span className="core async" style={{ left: 0, width: "100%" }} /> : null}
                  {bar ? <span className={h.state === "zone" ? "core zone" : "core"} style={{ left: `${pc(from)}%`, width: `${pc(to) - pc(from)}%` }} /> : null}
                  {o && o.e > o.s ? <span className="ovl" style={{ left: `${pc(o.s)}%`, width: `${pc(o.e) - pc(o.s)}%` }} /> : null}
                </span>
                <span className={`hrs${h.together === 0 ? " z" : h.together === null ? " a" : ""}`} aria-hidden="true">
                  {h.state === "async" ? "async" : h.together === null ? "?" : `${h.together} h`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="rh-foot">0 h together does not hide a job by itself. It is your call; the filter “{list.togetherHours} h or more together” does it when you want.</p>
    </div>
  );
}

/** The Remote tab: the list with its four filters at the left; at the right the shared hours and where the team is. No map of jobs: a remote job has no place. */
export function RemotePane({ list, failed, busy, onRetry, filters, onFilters, country, opened, onOpen, children }: Props) {
  const [view, setView] = useState<"hours" | "world">("hours");
  if (!list) {
    return (
      <div className="t-split l-remote">
        <div className="t-list">
          {failed ? (
            <div className="t-empty" role="alert">
              <p className="t-err">The remote jobs could not be read: {failed}</p>
              <button type="button" className="t-gbtn" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : (
            <p className="t-empty" role="status">
              Reading the remote jobs…
            </p>
          )}
        </div>
      </div>
    );
  }
  const c = list.counts;
  const words = FILTER_WORDS(country, list.togetherHours);
  const day = list.you.workingDay;
  return (
    <div className={`t-split l-remote${opened !== null ? " has-drawer" : ""}`}>
      <div className="t-list">
        <div className="t-rows rr" tabIndex={-1} aria-busy={busy}>
          <div className="t-lhead">
            <p className="t-ln" role="status">
              {plural(c.shown, "remote job")} fit · {fmt(c.hidden)} hidden by the filters
            </p>
            <p className="t-lsub">
              Remote means fully remote. What decides: can they hire you, and do your hours meet.
              {list.postings.length < c.shown ? ` Showing the best ${fmt(list.postings.length)}.` : ""}
              {c.unread > 0 ? ` ${plural(c.unread, "posting")} still being read.` : ""}
            </p>
            <div className="rfil" role="group" aria-label="Filters">
              {FILTERS.map((k) => (
                <button key={k} type="button" className={filters[k] ? "rfc on" : "rfc"} aria-pressed={filters[k]} onClick={() => onFilters({ ...filters, [k]: !filters[k] })}>
                  {words[k]}
                  <small> {fmt(c.byFilter[k])}</small>
                </button>
              ))}
            </div>
            {failed ? (
              <p className="t-err" role="alert">
                {failed}
              </p>
            ) : null}
          </div>
          {list.postings.length === 0 ? (
            <div className="t-empty">
              <p>{c.total === 0 ? "No fully remote jobs yet. After the night, or once the feeds are read, they land here." : "No remote job passes these filters. Turn a filter off to see the rest."}</p>
            </div>
          ) : (
            <ul aria-label="Remote jobs, best first">
              {list.postings.map((p) => (
                <Card key={p.id} p={p} on={opened === p.id} onOpen={onOpen} />
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="rpane">
        <div className="t-bar">
          <div className="t-seg" role="group" aria-label="Right side">
            <button type="button" className={view === "hours" ? "on" : undefined} aria-pressed={view === "hours"} onClick={() => setView("hours")}>
              shared hours
            </button>
            <button type="button" className={view === "world" ? "on" : undefined} aria-pressed={view === "world"} onClick={() => setView("world")}>
              where the team is
            </button>
          </div>
          <span className="rday">
            your working day: <b>{dayLine(day)}</b>
            {day.timeZoneIsDefault ? " (the zone of your home)" : ""} · <a href="#profile">change</a>
          </span>
        </div>
        <div className="rbody">{view === "hours" ? <Hours list={list} opened={opened} onOpen={onOpen} /> : <RemoteWorld postings={list.postings} opened={opened} onOpen={onOpen} />}</div>
      </div>
      {children}
    </div>
  );
}
