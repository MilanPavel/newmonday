import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getNow, type Now } from "./run-api.ts";
import { pillText } from "./sources-run-live.tsx";
import { fetchProfile, fetchSources, fetchStats, NO_STATS, type ProfileView, type Stats } from "./api.ts";
import { GolemBadge } from "./golem-badge.tsx";
import { Mark, Wordmark } from "./logo.tsx";
import { PipelineScreen } from "./pipeline.tsx";
import { ProfileScreen } from "./profile.tsx";
import { InterviewPrep } from "./prep.tsx";
import { NAV, NAV_OF, prepRouteOf, ROUTES, routeOf, SIDE, START, STUDIO, studioOf, type RouteKey } from "./routes.ts";
import { SourcesScreen } from "./sources.tsx";
import { StartScreen } from "./start.tsx";
import { StudioScreen } from "./studio.tsx";
import { TodayScreen } from "./today.tsx";

function useRoute(): { route: RouteKey; posting: number | null; hash: string } {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return { route: routeOf(hash), posting: studioOf(hash), hash };
}

function useStats(): { stats: Stats; live: boolean; tick: number; refresh: () => void } {
  const [state, setState] = useState<{ stats: Stats; live: boolean }>({ stats: NO_STATS, live: false });
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    fetchStats().then(
      (stats) => alive && setState({ stats, live: true }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  return { ...state, tick, refresh };
}

/** The profile once, to send a person who has none to the first run (only from the bare address). */
function useFirstRun(tick: number): ProfileView | null {
  const [view, setView] = useState<ProfileView | null>(null);
  useEffect(() => {
    let alive = true;
    fetchProfile().then(
      (v) => {
        if (!alive) return;
        setView(v);
        if (!v.onboarded && window.location.hash === "") window.location.hash = "#start";
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  return view;
}

const fmt = (n: number) => n.toLocaleString("en");

/** How many feeds failed or came back wrong at the last read, for the "!" next to Sources. */
function useFeedTrouble(tick: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchSources(null).then(
      (s) => alive && setN(s.feeds.filter((f) => f.lastRun?.error || f.warning).length),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  return n;
}

const p2 = (x: number) => String(x).padStart(2, "0");

/** The next night shift: its clock time, and the time left to it. The server's time when it is still ahead, else the next time the clock shows the hour. */
function useSweep(hour: number, nextNight: string | null): { at: string; left: string } {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const given = nextNight ? new Date(nextNight) : null;
  const next = given && +given > +now ? given : new Date(now);
  if (next !== given) {
    next.setHours(hour, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
  }
  const m = Math.floor((+next - +now) / 60_000);
  return { at: `${p2(next.getHours())}:${p2(next.getMinutes())}`, left: `${Math.floor(m / 60)}:${p2(m % 60)}` };
}

const NOW_POLL_MS = 2_000;
const IDLE_NOW_POLL_MS = 8_000;

/** What runs now (a run or a smaller job), read every few seconds, quicker while something runs. Null when idle or when the server does not say. */
function useNow(): Now | null {
  const [now, setNow] = useState<Now | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () =>
      getNow().then(
        (n) => {
          if (!alive) return;
          setNow(n);
          timer = setTimeout(tick, n ? NOW_POLL_MS : IDLE_NOW_POLL_MS);
        },
        () => {
          if (alive) timer = setTimeout(tick, IDLE_NOW_POLL_MS);
        },
      );
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  return now;
}

function Header({ route, stats, trouble }: { route: RouteKey; stats: Stats; trouble: number }) {
  const lit = NAV_OF[route];
  const hour = typeof stats.nightHour === "number" ? stats.nightHour : 2;
  const sweep = useSweep(hour, stats.nextNight ?? null);
  const live = useNow();
  const link = (r: { key: string; label: string }, className: string, extra?: ReactNode, before?: ReactNode) => (
    <a key={r.key} href={`#${r.key}`} className={r.key === lit ? `${className} on` : className} aria-current={r.key === route ? "page" : undefined}>
      {before}
      {r.label}
      {extra}
    </a>
  );
  return (
    <header className="top">
      <a className="brand" href="#today" aria-label="newMonday, Today">
        <Mark size={26} />
        <Wordmark size={22} />
      </a>
      <nav className="nav" aria-label="Screens">
        {NAV.map((r) => link(r, "tab", r.key === "today" && stats.needsYou > 0 ? <span className="need" title={`${stats.needsYou} need${stats.needsYou === 1 ? "s" : ""} you`}>{fmt(stats.needsYou)}</span> : null))}
      </nav>
      <div className="hright">
        {live ? (
          <a className="sweep live" href="#sources" title={`${live.line}. Open Sources, Run`}>
            <i aria-hidden="true" />
            <span role="status" aria-label={`Running: ${live.line}`}>
              {pillText(live)}
            </span>
          </a>
        ) : (
          <a className="sweep" href="#sources" title="Sources, Run">
            <i aria-hidden="true" />
            next sweep <b>{sweep.at}</b> · in <b>{sweep.left}</b>
          </a>
        )}
        <span className="hsep" aria-hidden="true" />
        <nav className="hlinks" aria-label="Sources and profile">
          {link(SIDE[0], "hl", trouble > 0 ? <span className="warnDot" title={`${trouble} feed${trouble === 1 ? "" : "s"} need${trouble === 1 ? "s" : ""} a look`} role="img" aria-label={`${trouble} feed${trouble === 1 ? "" : "s"} need${trouble === 1 ? "s" : ""} a look`}>!</span> : null)}
          {link(SIDE[1], "hl", null, <span className="av" aria-hidden="true"><svg viewBox="0 0 12 12"><circle cx="6" cy="4" r="2.2" fill="currentColor" /><path d="M1.5 11a4.5 4.5 0 0 1 9 0z" fill="currentColor" /></svg></span>)}
        </nav>
      </div>
    </header>
  );
}

export function App() {
  const { route, posting, hash } = useRoute();
  const prep = route === "prep" ? prepRouteOf(hash) : null;
  const { stats, live, tick, refresh } = useStats();
  const trouble = useFeedTrouble(tick);
  const profile = useFirstRun(tick);
  const [lastStep, setLastStep] = useState(false);
  const current = route === START.key ? START : route === STUDIO.key ? STUDIO : (ROUTES.find((r) => r.key === route) ?? ROUTES[0]);

  return (
    <div className="app">
      <Header route={route} stats={stats} trouble={trouble} />
      {route === "today" ? (
        // Today runs edge to edge: the brief is its headline, and the list with the map below it needs the whole width.
        <main className="main fill scroll">
          <section className="view" data-route="today" aria-label="Today">
            <TodayScreen stats={stats} onChange={refresh} />
          </section>
        </main>
      ) : prep ? (
        // Interview prep runs edge to edge as well: the list and a pack each scroll on their own.
        <main className="main fill">
          <section className="view" data-route="prep" aria-label="Interview prep">
            <InterviewPrep route={prep} onChange={refresh} />
          </section>
        </main>
      ) : (
        <main className="main">
          <section className="view" data-route={route} aria-labelledby="view-title">
            <h1 className="page-title" id="view-title">
              {route === START.key && lastStep ? "4 · Start the first search" : current.title}
            </h1>
            {route === "sources" ? (
              <SourcesScreen />
            ) : route === "pipeline" ? (
              <PipelineScreen onChange={refresh} />
            ) : route === "profile" ? (
              <ProfileScreen onChange={refresh} stats={stats} live={live} />
            ) : route === "studio" && posting !== null ? (
              <StudioScreen key={posting} posting={posting} onChange={refresh} />
            ) : (
              <StartScreen view={profile} onSaved={refresh} onLast={setLastStep} />
            )}
          </section>
        </main>
      )}
      <GolemBadge />
    </div>
  );
}
