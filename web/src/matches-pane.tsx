import { useCallback, useEffect, useRef, useState } from "react";
import { fetchMatches, SCOPES, type MatchList, type MatchRow, type MatchSort, type Scope } from "./api.ts";
import { useScoring, useSearch } from "./jobs.ts";
import { ListFoot } from "./list-foot.tsx";
import { MapPane } from "./map-pane.tsx";
import { MatchDrawer } from "./match-drawer.tsx";
import { ageWords, countryOf, fmt, message, ROW_WORDS } from "./words.ts";

export type Layout = "list" | "split" | "map";
const LAYOUTS: [Layout, string, string][] = [
  ["list", "▤", "list"],
  ["split", "◫", "list + map"],
  ["map", "◎", "map"],
];
const LAYOUT_KEY = "newmonday-layout";

/** The view the person chose on this machine, else list + map on a wide screen and list on a narrow one. */
function initialLayout(): Layout {
  try {
    const v = window.localStorage.getItem(LAYOUT_KEY);
    if (v === "list" || v === "split" || v === "map") return v;
  } catch {
    // storage can be blocked; the width decides
  }
  return window.innerWidth < 1100 ? "list" : "split";
}

type Filter = "good" | "strong" | "all" | "dismissed";
const SORTS: [MatchSort, string][] = [
  ["score", "best score"],
  ["new", "newest"],
];

/** The open match: its posting, what to call it while it loads, and what had focus when it opened (focus goes back there). */
export type Opened = { id: number; hint: string; from: HTMLElement | null };

/** One row: the score, the title (a blue dot while a strong match is unopened), who and where, then how old, how new and from where. */
function Row({ m, on, onOpen }: { m: MatchRow; on: boolean; onOpen: (from: HTMLElement) => void }) {
  const unseen = m.verdict === "strong" && !m.seen && m.state === "new";
  return (
    <li>
      <button type="button" className={on ? "t-row sel" : "t-row"} data-id={m.posting} aria-current={on ? "true" : undefined} aria-haspopup="dialog" onClick={(e) => onOpen(e.currentTarget)}>
        <span className={`sc ${m.verdict}`}>
          {m.score}
          <span className="sr"> of 100, {m.verdict}</span>
        </span>
        <span className="rmain">
          <span className="t">
            <span className="tt">{m.title}</span>
            {unseen ? <span className="new" role="img" aria-label="not opened yet" /> : null}
            {m.stale ? <span className="old">old score</span> : null}
          </span>
          <span className="s">
            {[m.company, m.place, ROW_WORDS[m.cls] ?? m.cls].filter(Boolean).join(" · ")}
          </span>
        </span>
        {m.firstReason ? (
          <span className="wy">
            <span className="tick" aria-hidden="true">
              ✓
            </span>
            <span className="wyt">
              <span className="sr">Why it fits: </span>
              {m.firstReason}
            </span>
          </span>
        ) : null}
        <span className="a">
          <span className="age">
            {ageWords(m.ageDays)}
            {m.newToday ? <em className="nt">new today</em> : null}
          </span>
          <span className="src">
            {m.sourceName}
            {m.alsoOn.length ? <span className="also"> · also on {m.alsoOn.map((a) => a.name).join(", ")}</span> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

type Props = {
  /** The person's home, "City, Country": the second scope is named after the country. */
  home: string;
  opened: Opened | null;
  onOpen: (o: Opened) => void;
  onClose: () => void;
  /** Something changed that the header counts (a match moved, sent away, a night read). */
  onChange: () => void;
  /** The page reads again (a night ended): bump to reload the list. */
  reload: number;
};

/**
 * The filter bar, the list of matches with its footer, the map pane and the drawer: the lower part of Today.
 * The list keeps its scroll position while a match is open; the drawer never remounts it.
 */
export function MatchesPane({ home, opened, onOpen, onClose, onChange, reload: outer }: Props) {
  const [scope, setScope] = useState<Scope | null>(null);
  const [filter, setFilter] = useState<Filter>("good");
  const [sort, setSort] = useState<MatchSort>("score");
  const [layout, setLayoutState] = useState<Layout>(initialLayout);
  const [loaded, setLoaded] = useState<{ key: string; list: MatchList } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [seen, setSeen] = useState<Set<number>>(() => new Set());
  const [toast, setToast] = useState<string | null>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const giveBack = useRef<{ id: number | null; opener: HTMLElement | null } | null>(null);

  const refresh = useCallback(() => {
    setReload((n) => n + 1);
    onChange();
  }, [onChange]);
  const scoring = useScoring(refresh);
  const searching = useSearch(refresh);
  const adopt = scoring.adopt;

  const dismissed = filter === "dismissed";
  const key = `${scope}|${dismissed}|${sort}|${reload}|${outer}`;
  useEffect(() => {
    let alive = true;
    fetchMatches({ scope, verdict: null, dismissed, sort }).then(
      (l) => {
        if (!alive) return;
        setFailed(null);
        setLoaded({ key, list: l });
        if (l.batch) adopt(l.batch);
      },
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [scope, dismissed, sort, key, adopt]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const say = (text: string) => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const setLayout = (l: Layout) => {
    setLayoutState(l);
    try {
      window.localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      // remembered only while the page is open
    }
  };
  const top = () => {
    if (rowsRef.current) rowsRef.current.scrollTop = 0;
  };

  /** Close the drawer. `gone`: the match left the list, so focus goes to the list, not to a row that is about to vanish. */
  const close = (gone = false) => {
    if (opened) giveBack.current = { id: gone ? null : opened.id, opener: gone ? null : opened.from };
    onClose();
  };
  // Escape closes the drawer, wherever focus is.
  useEffect(() => {
    if (!opened) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
    // close() only reads refs and the current opened id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  // The drawer takes focus when it opens.
  useEffect(() => {
    if (opened) drawerRef.current?.focus({ preventScroll: true });
  }, [opened?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // And gives it back when it closes: to the row, else to what opened it, else to the list.
  useEffect(() => {
    if (opened || !giveBack.current) return;
    const { id, opener: from } = giveBack.current;
    giveBack.current = null;
    const row = id === null ? null : rowsRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`);
    const target = row ?? (from && from.isConnected ? from : rowsRef.current);
    target?.focus({ preventScroll: true });
  }, [opened]);

  const open = (m: MatchRow, from: HTMLElement) => onOpen({ id: m.posting, hint: `${m.title}, ${m.company}`, from });

  const list = loaded?.list ?? null;
  const busy = loaded !== null && loaded.key !== key;
  if (failed && !list) {
    return (
      <div className="t-split l-list">
        <div className="t-list">
          <div className="t-empty" role="alert">
            <p className="t-err">The matches could not be read: {failed}</p>
            <button type="button" className="t-gbtn" onClick={refresh}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const c = list?.counts;
  const wanted = scope ?? list?.scope ?? "near";
  const country = countryOf(home);
  const scopeLabel = (s: Scope, label: string) => (s === "country" && country ? country : label);
  const FILTERS: [Filter, string, number | null][] = [
    ["good", "strong + maybe", c ? c.strong + c.maybe : null],
    ["strong", "strong", c ? c.strong : null],
    ["all", "all", c ? c.all : null],
    ["dismissed", "dismissed", c ? c.dismissed : null],
  ];
  const rows = (list?.matches ?? []).filter((m) => dismissed || filter === "all" || (filter === "strong" ? m.verdict === "strong" : m.verdict !== "skip")).map((m) => (seen.has(m.posting) ? { ...m, seen: true } : m));
  const label = dismissed ? "Dismissed matches" : sort === "new" ? "Matches, newest first" : "Matches, best score first";

  return (
    <>
      <div className="t-bar">
        <div className="t-seg" role="group" aria-label="Scope">
          {SCOPES.map((o) => (
            <button
              key={o.key}
              type="button"
              className={o.key === wanted ? "on" : undefined}
              aria-pressed={o.key === wanted}
              onClick={() => {
                setScope(o.key);
                top();
              }}
            >
              {scopeLabel(o.key, o.label)}
            </button>
          ))}
        </div>
        <div className="t-seg" role="group" aria-label="Verdict">
          {FILTERS.map(([key, text, count]) => (
            <button
              key={key}
              type="button"
              className={key === filter ? "on" : undefined}
              aria-pressed={key === filter}
              onClick={() => {
                setFilter(key);
                top();
              }}
            >
              {text}
              {count !== null ? <small>{fmt(count)}</small> : null}
            </button>
          ))}
        </div>
        <div className="t-seg t-order" role="group" aria-label="Order">
          {SORTS.map(([key, text]) => (
            <button
              key={key}
              type="button"
              className={key === sort ? "on" : undefined}
              aria-pressed={key === sort}
              onClick={() => {
                setSort(key);
                top();
              }}
            >
              {text}
            </button>
          ))}
        </div>
        <div className="t-seg t-vt" role="group" aria-label="View" title="remembered on this machine">
          {LAYOUTS.map(([key, icon, text]) => (
            <button key={key} type="button" className={key === layout ? "on" : key === "split" ? "wide" : undefined} data-layout={key} aria-pressed={key === layout} onClick={() => setLayout(key)}>
              <span aria-hidden="true">{icon} </span>
              {text}
            </button>
          ))}
        </div>
      </div>

      <div className={`t-split l-${layout}${opened ? " has-drawer" : ""}`}>
        <div className="t-list">
          <div className="t-rows" ref={rowsRef} tabIndex={-1} aria-busy={busy}>
            {!list ? (
              <p className="t-empty t-faint" role="status">
                Reading the matches…
              </p>
            ) : rows.length ? (
              <ul aria-label={label}>
                {rows.map((m) => (
                  <Row key={m.posting} m={m} on={opened?.id === m.posting} onOpen={(from) => open(m, from)} />
                ))}
              </ul>
            ) : (
              <div className="t-empty">
                {dismissed ? (
                  <p>Nothing dismissed. A match you send away with “Not for me” waits here.</p>
                ) : c && c.all > 0 ? (
                  <>
                    <p>No match with that verdict in this scope.</p>
                    <button type="button" className="t-tlink" onClick={() => setFilter("all")}>
                      show all {fmt(c.all)}
                    </button>
                  </>
                ) : (
                  <p>No scored matches in this scope yet. After the night, or once you score postings, they land here, best first.</p>
                )}
              </div>
            )}
            {failed ? (
              <p className="t-err t-fpad" role="alert">
                {failed}
              </p>
            ) : null}
          </div>
          <ListFoot
            waiting={c?.waiting ?? 0}
            confirmed={list?.confirmed ?? true}
            golem={list?.golem ?? { available: true, reason: null }}
            batch={scoring.batch}
            scoreProblem={scoring.problem}
            onScore={(n) => {
              if (scoring.batch?.state === "running") return scoring.setProblem("Postings are being scored already; this ends with the last one. Stop it above to start over.");
              void scoring.start({ limit: n }).catch(() => undefined);
            }}
            onStop={scoring.stop}
            onClearBatch={scoring.clear}
            mcp={searching.mcp}
            search={searching.search}
            searchProblem={searching.problem}
            onSearch={() => {
              if (searching.search?.state === "running") return searching.setProblem("A search of the job sites is running; it ends when the last site has answered.");
              void searching.start();
            }}
            onClearSearch={searching.clear}
          />
        </div>
        <MapPane only={layout === "map"} onList={() => setLayout("list")} />
        {opened ? (
          <MatchDrawer
            key={opened.id}
            ref={drawerRef}
            id={opened.id}
            hint={opened.hint}
            onClose={() => close()}
            onSeen={(id) => setSeen((s) => new Set(s).add(id))}
            onActed={(what) => {
              say(what === "pipeline" ? "On the pipeline at “saved”." : what === "dismissed" ? "Hidden. The “dismissed” filter brings it back." : "Back in the list.");
              close(true);
              refresh();
            }}
            onRescore={(id) => scoring.start({ posting: id })}
          />
        ) : null}
      </div>
      <p className="t-toast" role="status" data-on={toast ? "" : undefined}>
        {toast}
      </p>
    </>
  );
}
