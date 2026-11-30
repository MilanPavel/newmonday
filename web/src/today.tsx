import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { fetchMatch, fetchToday, followNight, type Night, type Stats, type Today, type TodayMatch } from "./api.ts";
import { BriefCard, NeedsYou, Problems } from "./brief-card.tsx";
import { fetchRunBrief } from "./first-api.ts";
import { MatchesPane, type Opened } from "./matches-pane.tsx";
import { NightLine } from "./night-line.tsx";
import { matchOf } from "./routes.ts";
import { dateLine, dayWords, hourText, message, nightWhen, plural, problems, stageProblems } from "./words.ts";

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** golem's text, as text. A company the brief names that is one of the night's best matches becomes a link that opens it. */
function Linked({ text, top, onOpen }: { text: string; top: TodayMatch[]; onOpen: (m: TodayMatch, from: HTMLElement) => void }) {
  // "Senior Data Engineer at Harbor Labs" links as a whole when the brief says it so; else the company alone.
  const byName = new Map<string, TodayMatch>();
  for (const m of top) {
    if (m.company.trim().length <= 2) continue;
    if (!byName.has(`${m.title} at ${m.company}`)) byName.set(`${m.title} at ${m.company}`, m);
    if (!byName.has(m.company)) byName.set(m.company, m);
  }
  if (byName.size === 0) return <>{text}</>;
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const parts = text.split(new RegExp(`(${names.map(escape).join("|")})`));
  const used = new Set<string>();
  return (
    <>
      {parts.map((part, i) => {
        const m = i % 2 === 1 && !used.has(part) ? byName.get(part) : undefined;
        if (!m) return <Fragment key={i}>{part}</Fragment>;
        used.add(part);
        return (
          // A span, not a button: a button is one box and cannot wrap with the text around it.
          <span
            key={i}
            role="button"
            tabIndex={0}
            className="t-inline"
            onClick={(e) => onOpen(m, e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              onOpen(m, e.currentTarget);
            }}
          >
            {part}
          </span>
        );
      })}
    </>
  );
}

/** The Today page: one list of matches with its map and drawer; the brief, the night line and what needs you are the first card of the list. */
export function TodayScreen({ stats, onChange }: { stats: Stats; onChange: () => void }) {
  const [today, setToday] = useState<Today | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [live, setLive] = useState<Night | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missed, setMissed] = useState<{ at: string } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [reload, setReload] = useState(0);
  // A `#today/match/12` hash opens that match; an id that cannot be read is said in one line, not an error page.
  const [missing, setMissing] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const [now] = useState(() => new Date());

  const load = useCallback(async () => {
    try {
      const t = await fetchToday();
      if (alive.current) setToday(t);
      return t;
    } catch (e) {
      if (alive.current) setFailed(message(e));
      return null;
    }
  }, []);

  /** Show the night as it changes; when it ends, read the page again, the list too. */
  const follow = useCallback(async () => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await followNight((n) => alive.current && setLive(n), ctl.signal);
    } catch (e) {
      if (!ctl.signal.aborted && alive.current) setError(`Lost the night's progress: ${message(e)}`);
    }
    if (ctl.signal.aborted || !alive.current) return;
    setLive(null);
    await load();
    fetchRunBrief().then((r) => alive.current && setMissed(r.missed), () => undefined);
    setReload((n) => n + 1);
    onChange();
  }, [load, onChange]);

  useEffect(() => {
    alive.current = true;
    fetchRunBrief().then(
      (r) => alive.current && setMissed(r.missed),
      () => undefined,
    );
    fetchToday().then(
      (t) => {
        if (!alive.current) return;
        setToday(t);
        if (t.night?.status === "running") {
          setLive(t.night);
          void follow();
        }
      },
      (e: unknown) => alive.current && setFailed(message(e)),
    );
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let current = 0;
    const on = () => {
      const id = matchOf(window.location.hash);
      const mine = ++current;
      setMissing(null);
      if (id === null) return;
      fetchMatch(id).then(
        (m) => alive.current && mine === current && setOpened({ id, hint: `${m.title}, ${m.company}`, from: null }),
        () => alive.current && mine === current && setMissing(id),
      );
    };
    on();
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  /** Close the drawer; when it was opened by the hash, the hash goes back to `#today`. */
  const closeMatch = () => {
    setOpened(null);
    if (matchOf(window.location.hash) !== null) window.location.hash = "#today";
  };

  if (!today) {
    return (
      <div className="t-page">
        <h1 className="sr">Today</h1>
        <p className="t-load" role={failed ? "alert" : "status"}>
          {failed ? "The server did not answer. Start it with `just run`." : "Reading…"}
        </p>
      </div>
    );
  }

  const running = live !== null && live.status === "running";
  const last = today.night && today.night.status !== "running" ? today.night : (today.log.find((n) => n.status !== "running") ?? null);
  const first = today.log.length === 0 && !running;
  const brief = today.brief;
  const staleBrief = today.brief && new Date(today.brief.at).toDateString() !== now.toDateString();
  const troubles = last ? (stageProblems(last) ?? problems(last)).filter((p) => !(p.golem && !today.golem.available)) : [];
  const openMatch = (m: TodayMatch, from: HTMLElement | null) => setOpened({ id: m.posting, hint: `${m.title}, ${m.company}`, from });
  // The server says how old the data is in one line; only a warning belongs on the page (older than, or sources that need a look).
  const fresh = today.fresh ?? "";
  const freshWarns = /older than/.test(fresh);

  let headline: string;
  let body: ReactNode;
  if (first) {
    headline = "Nothing has run yet.";
    body = (
      <>
        Tonight at {hourText(today.hour)} newMonday reads the feeds, picks what is new and your kind of role, and has golem score {today.budget > 0 ? `up to ${plural(today.budget, "posting")}` : "nothing (the budget is 0)"} against your profile. In the morning this page holds a short brief and the matches that made the cut.
        {!today.confirmed ? (
          <>
            {" "}
            Nothing is scored until you confirm a profile. <a href="#start">Start with your CV</a>.
          </>
        ) : null}
      </>
    );
  } else if (brief) {
    headline = brief.headline;
    body = brief.text ? <Linked text={brief.text} top={today.top} onOpen={openMatch} /> : null;
  } else {
    headline = "No brief this morning.";
    body = last && last.status === "failed" ? "The last night failed before golem could write one. What went wrong is below." : last ? "The last night scored nothing, so golem had nothing to write about." : "No night has scored anything yet.";
  }

  const card = (heading: "h1" | "p", fold = false): ReactNode => (
    <>
      <BriefCard
        heading={heading}
        headline={headline}
        date={dateLine(now)}
        stale={staleBrief && today.brief ? `brief of ${dayWords(today.brief.at)}` : null}
        body={body}
        fold={fold && !first && !!brief}
        night={
          <>
            <NightLine live={live} last={last} hour={today.hour} first={first} now={now} problems={troubles.length} missed={running ? null : missed} />
            {!running && last ? <Problems list={troubles} /> : null}
          </>
        }
        notes={
          <>
            {missing !== null ? (
              <p className="t-nnote" role="status">
                Match {missing} is not in the current view. It may have been removed, or the list was read again since the link was made.
              </p>
            ) : null}
            {error ? (
              <p className="t-nnote bad" role="alert">
                {error}
              </p>
            ) : null}
            {!today.golem.available ? (
              <p className="t-nnote" role="status">
                golem is not reachable{today.golem.reason ? `: ${today.golem.reason}` : ""}. A night still reads the feeds; it says that scoring was skipped.
              </p>
            ) : null}
            {freshWarns ? <p className="t-nnote warn">{fresh}</p> : null}
          </>
        }
      />
      <NeedsYou needs={today.needs} now={now} />
    </>
  );
  const chip = running ? { text: "night running", bad: false } : first ? { text: "no night yet", bad: false } : last ? { text: last.status === "failed" ? "✗ night failed" : `✓ ${nightWhen(last.startedAt, now)}`, bad: last.status === "failed" } : null;

  return (
    <div className="t-page">
      <MatchesPane
        home={stats.home}
        confirmed={today.confirmed}
        golem={today.golem}
        opened={opened}
        onOpen={setOpened}
        onClose={closeMatch}
        onChange={onChange}
        reload={reload}
        card={card}
        strip={{ headline, night: chip, needs: today.needs.drafts.length + today.needs.due.length }}
      />
    </div>
  );
}
