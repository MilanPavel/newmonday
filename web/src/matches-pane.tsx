import { CompanyLogo } from "./company-logo.tsx";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchArea, fetchDismissed, fetchDismissedPostings, type Area, type AreaPosting, type Bounds as Box, type BatchView } from "./api.ts";
import { BriefStrip } from "./brief-card.tsx";
import { useScoring, useSearch } from "./jobs.ts";
import { ListFoot } from "./list-foot.tsx";
import { fetchMapInfo, type MapInfo } from "./map-api.ts";
import { boxAt, cityBox, CITY_ZOOM, estimateWord, fittedBox, fromMatch, jumpBounds, kmBetween, viewOf, type Jump, type Mark } from "./map-data.ts";
import { takeGoto } from "./map-goto.ts";
import { MapPane } from "./map-pane.tsx";
import { MatchDrawer } from "./match-drawer.tsx";
import { RemoteFactsBlock, useRemotePosting } from "./remote-facts.tsx";
import { DEFAULT_FILTERS, RemotePane, useRemote } from "./remote-pane.tsx";
import type { Filters, RemotePosting } from "./remote-api.ts";
import { goTo, REMOTE_HASH, tabOf, type JobsTab } from "./routes.ts";
import { UnscoredDrawer } from "./unscored-drawer.tsx";
import { countryOf, fmt, message, plural } from "./words.ts";

export type Layout = "list" | "split" | "map";
const LAYOUTS: [Layout, string, string][] = [
  ["list", "▤", "list"],
  ["split", "◫", "list + map"],
  ["map", "◎", "map"],
];
const LAYOUT_KEY = "newmonday-layout";
const FOLLOW_KEY = "newmonday-follow";

const stored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // remembered only while the page is open
  }
};

/** The view the person chose on this machine, else list + map on a wide screen and list on a narrow one. */
function initialLayout(): Layout {
  const v = stored(LAYOUT_KEY);
  if (v === "list" || v === "split" || v === "map") return v;
  return window.innerWidth < 1100 ? "list" : "split";
}

/** The postings of the list: the best this many are drawn; the server's count says how many there are. */
const SHOWN = 100;
/** The areas offered as buttons along the bottom of the map: the ones with the most jobs. */
const AREA_BUTTONS = 8;
const BEST = 10;

/** The open match: its posting, what to call it while it loads, and what had focus when it opened (focus goes back there). */
export type Opened = { id: number; hint: string; from: HTMLElement | null };

/** A remote posting as the drawers read a row: it has no place of its own, so the drawer says "Remote". */
const asRow = (p: RemotePosting): AreaPosting => ({ id: p.id, title: p.title, company: p.company, companyKey: p.companyKey, hasLogo: p.hasLogo, city: p.label, lat: null, lng: null, placeHow: "none", hasAddress: false, remote: true, score: p.score, verdict: p.verdict, stale: p.stale, estimate: p.estimate, distanceKm: null });

type Narrow = { ids: Set<number>; head: (n: number) => string; chip: string };

/** One row: the box (the score, or "–" and the quick estimate in words), the title, who and where, and "score" for one that has none. */
const Row = memo(function Row({ p, on, working, onOpen, onScore }: { p: AreaPosting; on: boolean; working: boolean; onOpen: (p: AreaPosting, from: HTMLElement) => void; onScore: (p: AreaPosting) => void }) {
  const scored = p.score !== null;
  const verdict = p.verdict ?? "skip";
  const where = p.remote ? p.city : [p.city, p.distanceKm !== null ? `${fmt(p.distanceKm)} km` : null].filter(Boolean).join(" · ");
  return (
    <li className="t-li">
      <button type="button" className={on ? "t-row sel" : "t-row"} data-id={p.id} aria-current={on ? "true" : undefined} aria-haspopup="dialog" onClick={(e) => onOpen(p, e.currentTarget)}>
        <span className={`sc ${working ? "work" : scored ? verdict : "none"}`}>
          {working ? "…" : scored ? p.score : "–"}
          <small>{working ? "scoring" : scored ? verdict : estimateWord(p.estimate)}</small>
          <span className="sr">{working ? "being scored" : scored ? ` of 100, ${verdict}` : `, not scored, the quick estimate says ${estimateWord(p.estimate)}`}</span>
        </span>
        <span className="rmain">
          <span className="t">
            <span className="tt">{p.title}</span>
            {p.stale && scored ? <span className="old">old score</span> : null}
          </span>
          <span className="s">
            <CompanyLogo name={p.company} has={p.hasLogo} big />
            {p.company}
            {where ? ` · ${where}` : ""}
            {!p.remote && !p.hasAddress ? <span className="tag">city only</span> : null}
            {p.approx ? <span className="tag">place is approximate</span> : null}
          </span>
        </span>
      </button>
      {!scored && !working ? (
        <button type="button" className="t-score" aria-label={`Score ${p.title}, ${p.company}`} onClick={() => onScore(p)}>
          score
        </button>
      ) : null}
    </li>
  );
});

/** Whether the map has room: list + map needs a wide screen (on a phone the map is its own view). */
function useRoom(): boolean {
  const [wide, setWide] = useState(() => window.innerWidth > 720);
  useEffect(() => {
    const on = () => setWide(window.innerWidth > 720);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return wide;
}

type Props = {
  /** The person's home, "City, Country": the chips are named after it. */
  home: string;
  confirmed: boolean;
  golem: { available: boolean; reason: string | null };
  opened: Opened | null;
  onOpen: (o: Opened) => void;
  onClose: () => void;
  /** Something changed that the header counts (a match moved, sent away, a night read). */
  onChange: () => void;
  /** The page reads again (a night ended): bump to reload the list. */
  reload: number;
  /** The brief card with what needs the person: the first thing in the list column, and the panel of the map view. */
  card: (heading: "h1" | "p", fold?: boolean) => ReactNode;
  /** What the map view's one-line strip says. */
  strip: { headline: string; night: { text: string; bad: boolean } | null; needs: number };
};

/** The postings being scored now (a batch that runs). */
const inWork = (b: BatchView | null): Set<number> => new Set(b && b.state === "running" ? b.items.filter((i) => i.status === "queued" || i.status === "text" || i.status === "scoring").map((i) => i.posting) : []);

const EUROPE_BOX: Box = { west: -10, south: 36, east: 30, north: 58 };

/**
 * The jump chips, the list of the postings in the map area with its head, the map and the drawer: the lower part of
 * Today. The list shows what the map shows; moving the map reads it again. The list keeps its scroll position while a posting is
 * open; the drawer never remounts it.
 */
export function MatchesPane({ home, confirmed, golem, opened, onOpen, onClose, onChange, reload: outer, card, strip }: Props) {
  // The dismissed jobs are not on the map; one link in the list head shows them in the list.
  const [showDismissed, setShowDismissed] = useState(false);
  // The tab lives in the address, so a reload keeps it.
  const [tab, setTab] = useState<JobsTab>(() => tabOf(window.location.hash));
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [follow, setFollowState] = useState(() => stored(FOLLOW_KEY) !== "0");
  const [layout, setLayoutState] = useState<Layout>(initialLayout);
  const [info, setInfo] = useState<MapInfo | "failed" | null>(null);
  const [target, setTarget] = useState<{ bounds: [[number, number], [number, number]]; n: number }>({ bounds: [[-10, 36], [30, 58]], n: 0 });
  const [view, setView] = useState<Box>(EUROPE_BOX);
  const [zoom, setZoom] = useState(0);
  const [area, setArea] = useState<Area | null>(null);
  const [anywhere, setAnywhere] = useState<Area | null>(null);
  const [dismissed, setDismissed] = useState<AreaPosting[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [reload, setReload] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [hover, setHover] = useState<number[]>([]);
  const [narrow, setNarrow] = useState<Narrow | null>(null);
  const room = useRoom();
  useEffect(() => {
    const on = () => setTab(tabOf(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const [briefOpen, setBriefOpen] = useState(false);
  const panelId = useId();
  const stripBtn = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const giveBack = useRef<{ id: number | null; opener: HTMLElement | null } | null>(null);
  const mapShown = layout === "map" || (layout === "split" && room);
  const mapShownRef = useRef(mapShown);
  useEffect(() => {
    mapShownRef.current = mapShown;
  });

  const refresh = useCallback(() => {
    setReload((n) => n + 1);
    onChange();
  }, [onChange]);
  const scoring = useScoring(refresh);
  const searching = useSearch(refresh);
  const working = useMemo(() => inWork(scoring.batch), [scoring.batch]);
  const remote = useRemote(filters, reload + outer);
  const remotePosting = useRemotePosting(tab === "remote" && opened ? opened.id : null, remote.list?.postings ?? []);
  // A drawer left open on one tab is not carried to the other.
  const firstTab = useRef(true);
  useEffect(() => {
    if (firstTab.current) firstTab.current = false;
    else if (opened) onClose();
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const goTab = (t: JobsTab) => {
    if (t === tab) return;
    setTab(t);
    goTo(t === "remote" ? REMOTE_HASH : "#today");
  };

  // What the server says about the map: the home for the chips, the tiles. The map opens on the home's city.
  useEffect(() => {
    let alive = true;
    fetchMapInfo().then(
      (i) => {
        if (!alive) return;
        setInfo(i);
        // The Places tab may have sent the person to one city: the map opens there, else on the home's city.
        const goto = takeGoto();
        const b = goto ? boxAt(goto.lat, goto.lon, goto.zoom) : (fittedBox(i.home) ?? jumpBounds("city", i.home));
        if (b) {
          setTarget((t) => ({ bounds: b, n: t.n + 1 }));
          setView(viewOf(b));
        }
      },
      () => alive && setInfo("failed"),
    );
    return () => {
      alive = false;
    };
  }, []);
  const mapInfo = info && info !== "failed" ? info : null;

  // Each posting a batch finishes reads the list again, so its box turns into a score as it happens.
  const progress = scoring.batch ? scoring.batch.done + scoring.batch.failed + scoring.batch.canceled : 0;
  const batchRunning = scoring.batch?.state === "running";
  // The postings of the map area: read again a moment after the map stops. The list keeps what it has while the answer is on its way.
  // Close in, the read also holds every job of the box (a dot each); far out it holds the counts of the cities only.
  const dots = zoom >= CITY_ZOOM;
  const key = `${view.west}|${view.south}|${view.east}|${view.north}|${dots}|${reload}|${outer}|${progress}`;
  useEffect(() => {
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setPending((n) => n + 1);
      fetchArea({ bounds: view, remote: false, limit: SHOWN, dots }, ctl.signal).then(
        (a) => {
          setFailed(null);
          setArea(a);
        },
        (e: unknown) => {
          if (!ctl.signal.aborted) setFailed(message(e));
        },
      ).finally(() => setPending((n) => n - 1));
    }, 220);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // `key` carries everything the read depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // "Best anywhere": the list when it does not follow the map, the area buttons (the cities with the most jobs) and the nearest cities when the area is empty.
  useEffect(() => {
    let alive = true;
    fetchArea({ bounds: null, remote: false, limit: SHOWN }).then(
      (a) => alive && (setAnywhere(a), setFailed(null)),
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [reload, outer, progress]);

  // The ones sent away: the link in the list head counts them, and shows them when it is clicked.
  useEffect(() => {
    let alive = true;
    // The scored ones the person sent away, and the ones sent away before they had a score.
    Promise.all([fetchDismissed(), fetchDismissedPostings()]).then(
      ([scored, unscored]) => alive && (setDismissed([...scored.map(fromMatch), ...unscored]), setFailed(null)),
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [reload, outer]);


  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const say = (text: string) => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const setLayout = (l: Layout) => {
    setLayoutState(l);
    remember(LAYOUT_KEY, l);
  };
  const setFollow = (on: boolean) => {
    setFollowState(on);
    setNarrow(null);
    remember(FOLLOW_KEY, on ? "1" : "0");
  };
  // The list starts under the brief card: "top" scrolls back to its first row, not to the card.
  const leadRef = useRef<HTMLDivElement>(null);
  const top = () => {
    const rows = rowsRef.current;
    if (rows) rows.scrollTop = Math.min(rows.scrollTop, leadRef.current?.offsetHeight ?? 0);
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

  // The drawer takes focus when it opens; the page scrolls just enough to show the whole area it opens over.
  useEffect(() => {
    if (opened) workRef.current?.scrollIntoView?.({ block: "nearest" });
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

  const open = (p: AreaPosting, from: HTMLElement | null) => onOpen({ id: p.id, hint: `${p.title}, ${p.company}`, from });
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  const openRow = useCallback((p: AreaPosting, from: HTMLElement) => openRef.current(p, from), []);
  const scoreOne = useCallback(
    (id: number) => scoring.start({ posting: id }),
    // `start` is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoring.start],
  );

  // A posting opened from the map scrolls into view in the list.
  useEffect(() => {
    if (!opened) return;
    rowsRef.current?.querySelector<HTMLElement>(`[data-id="${opened.id}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [opened?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The row the pointer is over on a mark shows too.
  const rowsKey = area?.postings.length;
  useEffect(() => {
    const host = rowsRef.current;
    if (!host) return;
    for (const r of host.querySelectorAll<HTMLElement>(".t-row")) r.classList.toggle("hov", hover.includes(Number(r.dataset["id"])));
  }, [hover, rowsKey, opened?.id]);

  const frame = (b: [[number, number], [number, number]]) => {
    setNarrow(null);
    setTarget((t) => ({ bounds: b, n: t.n + 1 }));
    // With no map on screen (a phone's list) the list reads the box the jump frames.
    if (!mapShownRef.current) setView(viewOf(b));
    top();
  };
  const jump = (to: Jump | { lat: number; lng: number }) => {
    const b = typeof to === "object" ? cityBox(to.lat, to.lng) : jumpBounds(to, mapInfo?.home ?? null);
    if (b) frame(b);
  };

  const onMark = (m: Mark) => {
    const rows = (area?.dots ?? area?.postings ?? []).filter((p) => m.ids.includes(p.id));
    if (m.kind === "tag" && rows.length === 1) return open(rows[0]!, null);
    const near = m.key.startsWith("m|"); // tags that overlapped on the map and were drawn as one
    setNarrow({ ids: new Set(m.ids), head: (n) => (m.kind === "bubble" ? `${plural(n, "posting")} in ${m.city} without an address` : near ? `${plural(n, "posting")} close together on the map` : `${plural(n, "posting")} at this address`), chip: m.kind === "bubble" ? `${m.city}, no address` : near ? "close together" : "this address" });
    top();
  };

  // What the list shows: the map area's read, or the best anywhere; the dismissed ones when asked for.
  const source: Area | null = follow ? area : anywhere;
  const counts = source?.counts ?? null;
  const narrowed = useMemo(() => {
    // A tag or a stack of dots was clicked: the list shows those from every job of the box, not only the best.
    const all: AreaPosting[] = showDismissed ? (dismissed ?? []) : narrow ? (source?.dots ?? source?.postings ?? []) : (source?.postings ?? []);
    return narrow ? all.filter((p) => narrow.ids.has(p.id)) : all;
  }, [showDismissed, dismissed, source, narrow]);
  const cut = narrow || showDismissed ? narrowed : narrowed.slice(0, SHOWN);
  const rows = cut;
  const scoredRows = rows.filter((p) => p.score !== null);
  const openRows = rows.filter((p) => p.score === null);
  const total = narrow || showDismissed ? narrowed.length : (counts?.shown ?? narrowed.length);
  const notScored = !narrow ? (counts?.notScored ?? 0) : openRows.length;
  const scoredN = !narrow ? (counts?.scored ?? scoredRows.length) : scoredRows.length;
  const busy = pending > 0 || (showDismissed && dismissed === null);
  const loadedAny = showDismissed ? dismissed !== null : source !== null;

  const home1 = home.split(",")[0]?.trim() ?? "";
  const country = countryOf(home);
  const hasHome = mapInfo?.home != null;
  const chips: [string, Jump][] = [
    ...(hasHome ? ([["near me", "near"], [home1 || "my city", "city"], [country ?? "my country", "country"]] as [string, Jump][]) : []),
    ["Europe", "europe"],
  ];

  const nearest = useMemo(() => {
    const here = { lat: (view.south + view.north) / 2, lng: (view.west + view.east) / 2 };
    return [...(anywhere?.cities ?? [])].sort((a, b) => kmBetween(here.lat, here.lng, a.lat, a.lng) - kmBetween(here.lat, here.lng, b.lat, b.lng)).slice(0, 3);
  }, [anywhere, view]);

  // Along the bottom of the map: around home (the jobs that can be reached), then the areas with the most jobs.
  const around = fittedBox(mapInfo?.home ?? null) ?? jumpBounds("near", mapInfo?.home ?? null);
  const areaButtons = [
    ...(around ? [{ key: "home", text: "around home", onClick: () => frame(around) }] : []),
    ...(anywhere?.cities ?? []).slice(0, AREA_BUTTONS).map((c) => ({ key: `${c.city}|${c.lat}|${c.lng}`, text: `${c.city} ${fmt(c.count)}`, onClick: () => jump({ lat: c.lat, lng: c.lng }) })),
  ];

  const headline = narrow ? narrow.head(total) : showDismissed ? `${plural(total, "dismissed posting")}` : follow ? `${plural(total, "posting")} in this map area` : `Best ${fmt(rows.length)} of ${fmt(counts?.shown ?? 0)} anywhere`;
  const subline = showDismissed ? "sent away with “Not for me”" : `${fmt(scoredN)} scored · ${fmt(notScored)} not scored yet`;
  const dismissedN = dismissed?.length ?? 0;
  const clipped = !narrow && !showDismissed && rows.length < total ? `showing the best ${fmt(rows.length)} of ${fmt(total)}` : null;

  const todo = Math.min(BEST, Math.max(1, counts?.notScored ?? 0));
  const startScoring = () => {
    if (scoring.batch?.state === "running") return scoring.setProblem("Postings are being scored already; this ends with the last one. Stop it below to start over.");
    void scoring.start(follow ? { bounds: view, limit: todo } : { limit: todo }).catch(() => undefined);
  };

  // The drawer: a scored posting reads its match; one without a score shows the quick estimate and the way to score it.
  const openedRow = opened ? ([...(area?.postings ?? []), ...(anywhere?.postings ?? [])].find((p) => p.id === opened.id) ?? null) : null;

  if (failed && !loadedAny) {
    return (
      <div className="t-split l-list">
        <div className="t-list">
          <div className="t-lead">{card("h1")}</div>
          <div className="t-empty" role="alert">
            <p className="t-err">The postings could not be read: {failed}</p>
            <button type="button" className="t-gbtn" onClick={refresh}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const list = (items: AreaPosting[], label: string) => (
    <ul
      aria-label={label}
      onMouseOver={(e) => {
        const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset["id"]);
        setHover((h) => (Number.isFinite(id) ? (h.length === 1 && h[0] === id ? h : [id]) : h.length ? [] : h));
      }}
      onMouseLeave={() => setHover((h) => (h.length ? [] : h))}
    >
      {items.map((p) => (
        <Row key={p.id} p={p} on={opened?.id === p.id} working={working.has(p.id)} onOpen={openRow} onScore={(x) => void scoring.start({ posting: x.id }).catch(() => undefined)} />
      ))}
    </ul>
  );

  const acted = (what: "pipeline" | "dismissed" | "restored") => {
    say(what === "pipeline" ? "On the pipeline at “saved”." : what === "dismissed" ? "Hidden. The “dismissed” link above the list brings it back." : "Back in the list.");
    close(true);
    refresh();
  };
  let drawer: ReactNode = null;
  if (opened && !(tab === "remote" && remotePosting === undefined)) {
    const rp = tab === "remote" ? remotePosting : null;
    const row = rp ? asRow(rp) : tab === "remote" ? null : openedRow;
    // A remote job's panel starts with its remote facts.
    const top = rp ? <RemoteFactsBlock posting={rp} /> : undefined;
    drawer =
      row && row.score === null ? (
        <UnscoredDrawer key={opened.id} ref={drawerRef} row={row} working={working.has(opened.id)} onClose={() => close()} onScore={scoreOne} onActed={acted} top={top} />
      ) : (
        <MatchDrawer key={opened.id} ref={drawerRef} id={opened.id} hint={opened.hint} onClose={() => close()} onSeen={() => undefined} onActed={acted} onRescore={(id) => scoring.start({ posting: id })} top={top} />
      );
  }

  return (
    <div className="t-work" ref={workRef}>
      <div className="t-tabs" role="tablist" aria-label="Jobs">
        {(["onsite", "remote"] as const).map((t) => (
          <button key={t} type="button" role="tab" id={`jobs-tab-${t}`} aria-selected={tab === t} aria-controls="jobs-panel" tabIndex={tab === t ? 0 : -1} onClick={() => goTab(t)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                goTab(t === "onsite" ? "remote" : "onsite");
                document.getElementById(`jobs-tab-${t === "onsite" ? "remote" : "onsite"}`)?.focus();
              }
            }}>
            {t === "onsite" ? "On-site" : "Remote"}
            {(t === "onsite" ? anywhere?.counts.total : remote.list?.counts.total) !== undefined ? <small> {fmt((t === "onsite" ? anywhere?.counts.total : remote.list?.counts.total) as number)}</small> : null}
          </button>
        ))}
        {tab === "remote" ? <span className="hint">no map here: remote jobs are judged by hiring area and hours</span> : null}
      </div>
      <div className="t-panel" role="tabpanel" id="jobs-panel" aria-labelledby={`jobs-tab-${tab}`}>
      {tab === "remote" ? (
        <RemotePane
          list={remote.list}
          failed={remote.failed}
          busy={remote.busy}
          onRetry={remote.retry}
          filters={filters}
          onFilters={setFilters}
          country={country ?? "my country"}
          opened={opened?.id ?? null}
          onOpen={(p, from) => onOpen({ id: p.id, hint: `${p.title}, ${p.company}`, from })}
        >
          {drawer}
        </RemotePane>
      ) : (
      <>
      <div className="t-bar">
        <div className="t-grp">
        <span className="t-lbl">jump to</span>
        <div className="t-seg" role="group" aria-label="Jump to">
          {chips.map(([text, to]) => (
            <button key={to} type="button" onClick={() => jump(to)}>
              {text}
            </button>
          ))}
        </div>
        </div>
        <label className="t-chk">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> the list follows the map
        </label>
        <div className="t-seg t-vt" role="group" aria-label="View" title="remembered on this machine">
          {LAYOUTS.map(([k, icon, text]) => (
            <button key={k} type="button" className={k === layout ? "on" : k === "split" ? "wide" : undefined} data-layout={k} aria-label={text} aria-pressed={k === layout} onClick={() => setLayout(k)}>
              <span aria-hidden="true">{icon}</span>
              <span className="t-vtx" aria-hidden="true">
                {" "}
                {text}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className={`t-split l-${layout}${opened ? " has-drawer" : ""}`}>
        {layout === "map" ? (
          <div
            ref={stripBtn}
            onKeyDown={(e) => {
              if (e.key === "Escape" && briefOpen) setBriefOpen(false);
            }}
          >
            <BriefStrip {...strip} open={briefOpen} panelId={panelId} onToggle={() => setBriefOpen(!briefOpen)} />
          </div>
        ) : null}
        {layout === "map" && briefOpen ? (
          <div
            className="t-bpanel"
            id={panelId}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              setBriefOpen(false);
              stripBtn.current?.querySelector("button")?.focus();
            }}
          >
            {card("p")}
          </div>
        ) : null}
        <div className="t-list">
          <div className="t-rows" ref={rowsRef} tabIndex={-1} aria-busy={busy}>
            {layout !== "map" ? (
              <div className="t-lead" ref={leadRef}>
                {card("h1", mapShown && layout === "split")}
              </div>
            ) : null}
            <div className="t-lhead">
              <p className="t-ln" role="status">
                {loadedAny ? headline : "Reading the postings…"}
              </p>
              {loadedAny ? (
                <p className="t-lsub">
                  {subline}
                  {clipped ? ` · ${clipped}` : ""}
                  {narrow ? (
                    <>
                      {" · "}
                      <button type="button" className="t-tlink" aria-label="Show all the postings of this area again" onClick={() => setNarrow(null)}>
                        show all here
                      </button>
                    </>
                  ) : null}
                  {showDismissed ? (
                    <>
                      {" · "}
                      <button type="button" className="t-tlink" onClick={() => (setShowDismissed(false), setNarrow(null), top())}>
                        back to the jobs
                      </button>
                    </>
                  ) : dismissedN > 0 ? (
                    <>
                      {" · "}
                      <button type="button" className="t-tlink" aria-label={`Show the ${plural(dismissedN, "dismissed posting")}`} onClick={() => (setShowDismissed(true), setNarrow(null), top())}>
                        {fmt(dismissedN)} dismissed
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}
              <div className="t-lact">
                <button type="button" className="t-pbtn" aria-busy={batchRunning} onClick={startScoring}>
                  {batchRunning ? "Scoring…" : counts && counts.total === 0 ? "Nothing to score here" : counts && counts.notScored === 0 ? (follow ? "All scored here" : "All scored") : `Score the best ${todo}${follow ? " here" : ""}`}
                </button>
                {scoring.problem ? (
                  <span className="t-err" role="alert">
                    {scoring.problem}
                  </span>
                ) : null}
              </div>
            </div>
            {!loadedAny ? null : rows.length === 0 ? (
              <div className="t-empty">
                {showDismissed ? (
                  <p>Nothing dismissed. A match you send away with “Not for me” waits here.</p>
                ) : follow && counts && counts.total === 0 ? (
                  <>
                    <p>No postings in this map area.</p>
                    {nearest.length ? (
                      <p className="t-near">
                        Nearest:{" "}
                        {nearest.map((c, i) => (
                          <span key={`${c.city}${c.lat}`}>
                            {i ? " · " : ""}
                            <button type="button" className="t-tlink" onClick={() => jump({ lat: c.lat, lng: c.lng })}>
                              {c.city} · {fmt(c.count)}
                            </button>
                          </span>
                        ))}
                      </p>
                    ) : null}
                  </>
                ) : narrow ? (
                  <p>Nothing is left of this place.</p>
                ) : (
                  <p>No postings yet. After the night, or once the feeds are read, they land here.</p>
                )}
              </div>
            ) : (
              <>
                {scoredRows.length ? (
                  <>
                    <h2 className="t-sect">{showDismissed ? "Dismissed · best first" : "Scored · best first"}</h2>
                    {list(scoredRows, showDismissed ? "Dismissed matches" : "Scored postings, best score first")}
                  </>
                ) : null}
                {openRows.length ? (
                  <>
                    <h2 className="t-sect">Not scored yet · by quick estimate</h2>
                    {list(openRows, "Postings not scored yet, best estimate first")}
                  </>
                ) : null}
              </>
            )}
            {failed ? (
              <p className="t-err t-fpad" role="alert">
                {failed}
              </p>
            ) : null}
          </div>
          <ListFoot
            confirmed={confirmed}
            golem={golem}
            batch={scoring.batch}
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
        <MapPane
          visible={mapShown}
          only={layout === "map"}
          info={info}
          area={area}
          areas={areaButtons}
          opened={opened?.id ?? null}
          drawer={opened !== null}
          hover={hover}
          target={target}
          onList={() => setLayout("list")}
          onView={(v) => (setZoom(v.zoom), setView((old) => (old.west === v.box.west && old.east === v.box.east && old.south === v.box.south && old.north === v.box.north ? old : v.box)))}
          onMark={onMark}
          onHover={(ids) => setHover(ids ?? [])}
        />
        {drawer}
      </div>
      </>
      )}
      </div>
      <p className="t-toast" role="status" data-on={toast ? "" : undefined}>
        {toast}
      </p>
    </div>
  );
}
