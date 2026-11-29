import { useCallback, useEffect, useState } from "react";
import { fetchProfile, fetchStats, NO_STATS, type ProfileView, type Stats } from "./api.ts";
import { GolemBadge } from "./golem-badge.tsx";
import { MatchesScreen } from "./matches.tsx";
import { PipelineScreen } from "./pipeline.tsx";
import { ProfileScreen } from "./profile.tsx";
import { PrepScreen } from "./rehearsal.tsx";
import { prepOf, ROUTES, routeOf, START, STUDIO, studioOf, type RouteKey } from "./routes.ts";
import { SourcesScreen } from "./sources.tsx";
import { StartScreen } from "./start.tsx";
import { StudioScreen } from "./studio.tsx";
import { TodayScreen } from "./today.tsx";

function useRoute(): { route: RouteKey; posting: number | null; card: number | null } {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return { route: routeOf(hash), posting: studioOf(hash), card: prepOf(hash) };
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

const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Types the command for the screen, one character at a time (all at once with reduced motion). */
function useTyped(text: string): string {
  const [typed, setTyped] = useState({ text: "", n: 0 });
  useEffect(() => {
    if (reduced()) return;
    let i = 0;
    const t = setInterval(() => {
      setTyped({ text, n: ++i });
      if (i >= text.length) clearInterval(t);
    }, 22);
    return () => clearInterval(t);
  }, [text]);
  if (reduced()) return text;
  return typed.text === text ? text.slice(0, typed.n) : "";
}

const city = (place: string) => place.split(",")[0] ?? place;
const fmt = (n: number) => n.toLocaleString("en");

const SCOPE_WORDS: Record<string, string> = { near: "near me", country: "my country", europe: "Europe", anywhere: "anywhere" };

/** Time to the next night shift: the server's time when it is still ahead, else the next time the clock shows the hour. */
function useClock(hour: number, nextNight: string | null): string {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const given = nextNight ? new Date(nextNight) : null;
  const next = given && +given > +now ? given : new Date(now);
  if (next !== given) {
    next.setHours(hour, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
  }
  const s = Math.floor((+next - +now) / 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

function Stat({ label, value, acc = false }: { label: string; value: string; acc?: boolean }) {
  return (
    <div className={acc ? "stat acc" : "stat"}>
      <small>{label}</small>
      <b>{value}</b>
      <i />
    </div>
  );
}

export function App() {
  const { route, posting, card } = useRoute();
  const { stats, live, tick, refresh } = useStats();
  const hour = typeof stats.nightHour === "number" ? stats.nightHour : 2;
  const clock = useClock(hour, stats.nextNight ?? null);
  const profile = useFirstRun(tick);
  const current = route === START.key ? START : route === STUDIO.key ? STUDIO : (ROUTES.find((r) => r.key === route) ?? ROUTES[0]);
  const typed = useTyped(current.cmd);

  return (
    <div className="app">
      <header className="top">
        <div className="tty">
          <span className="lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>newmonday — ~/jobs — {current.cmd}</span>
          <span className="sp" />
          <span className="dim">
            {stats.home ? `home ${city(stats.home)} · ` : ""}
            {fmt(stats.feeds)} feeds
          </span>
        </div>
        <div className="hud">
          <div>
            <div className="brand">
              new<em>monday</em>
              <span>/ job search</span>
            </div>
            <div className="sub">
              the agent reads every job ad · you read the few that matter · nothing is sent without you
            </div>
          </div>
          <span className="sp" />
          <Stat label="read" value={fmt(stats.read)} />
          <Stat label="in area" value={fmt(stats.inArea)} />
          <Stat label="your kind" value={fmt(stats.yourKind)} />
          <Stat label="needs you" value={fmt(stats.needsYou)} />
          <Stat label="next sweep" value={clock} acc />
        </div>
        <div className="tick">
          <div>
            <span>
              feed.read <b>{stats.read > 0 ? `${fmt(stats.read)} ads from ${fmt(stats.feeds)} feeds` : "waiting for the first sweep"}</b>
            </span>
          </div>
        </div>
      </header>

      <aside className="rail">
        <nav className="nav" aria-label="Screens">
          {ROUTES.map((r) => (
            <a key={r.key} href={`#${r.key}`} className={r.key === (route === STUDIO.key ? "matches" : route) ? "on" : undefined} aria-current={r.key === route ? "page" : undefined}>
              {r.label}
            </a>
          ))}
        </nav>
        <div className="sp" />
        <div className="kv">
          <h5>
            <span className="dot" aria-hidden="true" />
            night shift
          </h5>
          <div>
            <span>sweep</span>
            <b>{`${String(hour).padStart(2, "0")}:00`}</b>
          </div>
          <div>
            <span>feeds</span>
            <b>{fmt(stats.feeds)}</b>
          </div>
          <div>
            <span>scope</span>
            <b>{live ? SCOPE_WORDS[stats.scope] ?? stats.scope : "not set"}</b>
          </div>
        </div>
      </aside>

      <main className="main">
        <section className="view" data-route={route} aria-labelledby="view-title">
          <div className="crumbline">
            newmonday / <b>{current.label}</b>
          </div>
          {route === "today" || route === "sources" || route === "matches" || route === "pipeline" || route === "profile" || route === "start" || route === "studio" || route === "prep" ? (
            <>
              <h1 className="big" id="view-title">
                {current.title}
              </h1>
              {route === "today" ? <TodayScreen onChange={refresh} /> : route === "sources" ? <SourcesScreen /> : route === "matches" ? <MatchesScreen onChange={refresh} /> : route === "pipeline" ? <PipelineScreen onChange={refresh} /> : route === "profile" ? <ProfileScreen onChange={refresh} /> : route === "prep" ? <PrepScreen posting={card} onChange={refresh} /> : route === "studio" && posting !== null ? <StudioScreen key={posting} posting={posting} onChange={refresh} /> : <StartScreen view={profile} onSaved={refresh} />}
            </>
          ) : (
            <div className="card">
              <h1 className="big" id="view-title">
                {current.title}
              </h1>
              <p className="lede">{current.lede}</p>
              <span className="cmt">{current.hint}</span>
            </div>
          )}
        </section>
      </main>

      <footer className="foot">
        <div className="prompt">
          <b>~/newmonday $</b> <span>{typed}</span>
          <i aria-hidden="true">█</i>
        </div>
        <GolemBadge />
        <div className="finfo">
          <span>
            scope: [<b>{live ? stats.scope : "not set"}</b>]
          </span>
          <span>
            feeds: [<b>{fmt(stats.feeds)}</b>]
          </span>
          <span>
            read: [<b>{fmt(stats.read)}</b>]
          </span>
          <span>
            snapshot: [<b>{stats.snapshot ? stats.snapshot.slice(0, 10) : "none"}</b>]
          </span>
          <span>
            data: [<b>{live ? "this machine" : "waiting for the server"}</b>]
          </span>
          <span>
            <a href="#sources">sources</a> · <a href="#profile">privacy &amp; export</a>
          </span>
          <span>newmonday v0.1</span>
        </div>
      </footer>
    </div>
  );
}
