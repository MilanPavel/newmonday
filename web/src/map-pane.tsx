import { useEffect, useMemo, useRef, useState } from "react";
import type { MatchRow, Scope } from "./api.ts";
import { fetchMapInfo, type MapInfo } from "./map-api.ts";
import { CITY_ZOOM, onTheMap, placePins, type Pin } from "./map-data.ts";
import { addPmtiles, loadLib } from "./map-load.ts";
import { takeGoto } from "./map-goto.ts";
import { MapView, styleFor, type Handlers } from "./map-view.ts";
import "./map.css";

type Phase = { s: "loading" } | { s: "ready"; info: MapInfo } | { s: "failed"; why: string };

type Props = {
  /** The pane is on screen (list + map, or map). It is built the first time this is true and kept after. */
  visible: boolean;
  only: boolean;
  /** The matches the list shows. */
  rows: MatchRow[];
  scope: Scope;
  opened: number | null;
  drawer: boolean;
  /** The matches the pointer is over in the list. */
  hover: number[];
  /** A match to bring into view (the person opened it from the list or a pin). */
  focus: { id: number; n: number } | null;
  /** Bumped when the person picks a scope: the map frames it. */
  fit: number;
  onList: () => void;
  onPin: (pin: Pin) => void;
  onOpen: (m: MatchRow, from: HTMLElement) => void;
  onHover: (ids: number[] | null) => void;
  onScope: (s: Scope) => void;
};

const WHY = { info: "The server did not say which map to use.", lib: "The map library could not be loaded.", style: "The map's style could not be read.", gl: "This browser could not start the map." };

/**
 * The map of the matches: MapLibre over OpenFreeMap tiles (or the offline file), restyled to paper. Every match is also in the
 * list; the map is a second way to see where they are. When it cannot load the pane says so and the list goes on working.
 */
export function MapPane(p: Props) {
  const [phase, setPhase] = useState<Phase>({ s: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [wanted, setWanted] = useState(p.visible);
  const [mv, setMv] = useState<MapView | null>(null);
  const [view, setView] = useState({ zoom: 4, box: null as ReturnType<MapView["box"]> | null });
  const [tilesLate, setTilesLate] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cur = useRef<MapView | null>(null);
  const handlers = useRef<Handlers>({ onPin: p.onPin, onHover: p.onHover, onScope: p.onScope, onView: setView, onTiles: () => setTilesLate(true) });
  const scopeRef = useRef(p.scope);
  // The map calls back into whatever the page holds now.
  useEffect(() => {
    handlers.current = { onPin: p.onPin, onHover: p.onHover, onScope: p.onScope, onView: setView, onTiles: () => setTilesLate(true) };
    scopeRef.current = p.scope;
  }, [p.onPin, p.onHover, p.onScope, p.scope]);
  // The first time the pane is on screen is when the map starts to load.
  if (p.visible && !wanted) setWanted(true);

  // Build the map the first time it is wanted. Everything after goes through `mv`.
  useEffect(() => {
    if (!wanted || cur.current || !box.current) return;
    let cancelled = false;
    const host = box.current;
    (async () => {
      let why: string = WHY.info;
      try {
        const info = await fetchMapInfo();
        why = WHY.lib;
        const lib = await loadLib();
        why = WHY.style;
        if (info.tiles === "offline") await addPmtiles(lib);
        const style = await styleFor(info);
        if (cancelled) return;
        why = WHY.gl;
        const proxy: Handlers = { onPin: (x) => handlers.current.onPin(x), onHover: (x) => handlers.current.onHover(x), onScope: (x) => handlers.current.onScope(x), onView: (x) => handlers.current.onView(x), onTiles: () => handlers.current.onTiles() };
        const m = new MapView(lib, host, style, { info, handlers: proxy });
        await m.whenReady();
        if (cancelled) return void m.destroy();
        cur.current = m;
        m.setScope(scopeRef.current);
        m.fitScope(scopeRef.current, false);
        setView({ zoom: m.zoom(), box: m.box() });
        setMv(m);
        setPhase({ s: "ready", info });
      } catch (e) {
        // The pane says what failed in words; the console has the exact error for whoever looks.
        console.warn("newMonday map:", e);
        if (!cancelled) setPhase({ s: "failed", why });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wanted, attempt]);

  useEffect(
    () => () => {
      cur.current?.destroy();
      cur.current = null;
    },
    [],
  );

  const { pins, unplaced } = useMemo(() => placePins(p.rows), [p.rows]);
  const cities = view.zoom < CITY_ZOOM;
  const onMap = useMemo(() => onTheMap(pins, cities ? 0 : CITY_ZOOM, null).shown, [pins, cities]);
  const { tray } = onTheMap(pins, view.zoom, view.box);

  useEffect(() => void mv?.setPins(onMap), [mv, onMap]);
  // The map opens on the pins of the scope: once, when the first pins come; after that the person moves it, or presses "fit to matches".
  const framed = useRef(false);
  useEffect(() => {
    if (!mv || framed.current) return;
    // The Places tab sent the person to one city: open there, not on the pins.
    const goto = takeGoto();
    if (goto) {
      mv.jumpToPoint(goto.lat, goto.lon, goto.zoom);
      framed.current = true;
      return;
    }
    if (!pins.length) return;
    framed.current = mv.fitPins(pins, false);
  }, [mv, pins]);
  useEffect(() => mv?.setScope(p.scope), [mv, p.scope]);
  useEffect(() => mv?.setSelected(p.opened, p.drawer), [mv, p.opened, p.drawer]);
  useEffect(() => mv?.setHover(p.hover), [mv, p.hover]);
  const fitSeen = useRef(p.fit);
  useEffect(() => {
    if (!mv || fitSeen.current === p.fit) return;
    fitSeen.current = p.fit;
    mv.fitScope(scopeRef.current, true);
  }, [mv, p.fit]);
  useEffect(() => {
    if (!mv || !p.focus) return;
    const pin = pins.find((x) => x.rows.some((r) => r.posting === p.focus!.id));
    if (pin) mv.flyToPin(pin);
    // only when asked to: a new focus, not a new list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mv, p.focus]);
  useEffect(() => {
    if (mv && p.visible) requestAnimationFrame(() => mv.resize());
  }, [mv, p.visible]);
  useEffect(() => {
    const host = box.current;
    if (!mv || !host || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(() => mv.resize());
    o.observe(host);
    return () => o.disconnect();
  }, [mv]);

  const placed = p.rows.length - unplaced.length;
  const hint = tilesLate ? "the tiles are not arriving · the pins still work" : phase.s === "ready" && phase.info.tiles === "offline" ? "offline map · no tile request leaves this machine" : "scroll to zoom to street level · tiles from OpenFreeMap";

  return (
    <section className="t-map" aria-label="Map of the matches">
      <div className="t-mapgl" ref={box} />
      {phase.s === "loading" ? (
        <div className="mp-veil" role="status">
          drawing the map…
        </div>
      ) : null}
      {phase.s === "failed" ? (
        <div className="mp-veil">
          <div className="t-mapcard" role="status">
            <svg className="t-pin" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
              <circle cx="12" cy="10" r="2.4" />
            </svg>
            <h2>The map could not be loaded</h2>
            <p>{phase.why} The list still works: every match is in it, with its place.</p>
            <div className="mp-acts">
              <button type="button" className="t-btn" onClick={() => (setPhase({ s: "loading" }), setAttempt((n) => n + 1))}>
                Try again
              </button>
              {p.only ? (
                <button type="button" className="t-btn" onClick={p.onList}>
                  Back to the list
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {phase.s === "ready" ? (
        <>
          <div className="mp-legend" aria-hidden="true">
            <span>
              <i className="strong" />
              strong
            </span>
            <span>
              <i className="maybe" />
              maybe
            </span>
            <span>
              <i className="several" />
              several
            </span>
            <span>
              <i className="nocity" />
              city only, no address
            </span>
          </div>
          <div className="mp-zoom" role="group" aria-label="Zoom">
            <button type="button" aria-label="Zoom in" onClick={() => mv?.zoomIn()}>
              +
            </button>
            <button type="button" aria-label="Zoom out" onClick={() => mv?.zoomOut()}>
              −
            </button>
            <button type="button" aria-label="Fit to matches" title="fit to matches" onClick={() => (mv?.fitPins(pins, true) ? undefined : mv?.fitScope(p.scope, true))}>
              ◎
            </button>
            <button type="button" aria-label="Fit the scope" title="fit the scope" onClick={() => mv?.fitScope(p.scope, true)}>
              ⤢
            </button>
          </div>
          <p className="mp-hint">{hint}</p>
          <div className="mp-trays">
            {tray.length ? (
              <div className="mp-tray" role="group" aria-label="No address in the posting">
                <p className="mp-tray-h">
                  No address in the posting · <b>{tray.length}</b> in {[...new Set(tray.map((m) => (m.place.split(",")[0] ?? "").trim() || "the city"))].join(", ")}
                </p>
                <Chips rows={tray} opened={p.opened} onOpen={p.onOpen} />
              </div>
            ) : null}
            {unplaced.length ? (
              <div className="mp-tray" role="group" aria-label="Remote or no place">
                <p className="mp-tray-h">
                  Remote or no place · <b>{unplaced.length}</b> · not on the map
                </p>
                <Chips rows={unplaced} opened={p.opened} onOpen={p.onOpen} />
              </div>
            ) : null}
          </div>
          <p className="sr" role="status">
            {placed} of {p.rows.length} matches are on the map; the list has all of them.
          </p>
        </>
      ) : null}
    </section>
  );
}

function Chips({ rows, opened, onOpen }: { rows: MatchRow[]; opened: number | null; onOpen: (m: MatchRow, from: HTMLElement) => void }) {
  return (
    <div className="rr">
      {rows.map((m) => (
        <button key={m.posting} type="button" className={m.posting === opened ? "on" : undefined} data-id={m.posting} aria-current={m.posting === opened ? "true" : undefined} aria-haspopup="dialog" onClick={(e) => onOpen(m, e.currentTarget)}>
          <b className={m.verdict}>
            {m.score}
            <span className="sr"> of 100, {m.verdict}</span>
          </b>
          {m.company}
          <span className="sr">, {m.title}</span>
        </button>
      ))}
    </div>
  );
}
