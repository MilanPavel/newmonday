import { useEffect, useMemo, useRef, useState } from "react";
import type { Area } from "./api.ts";
import type { MapInfo } from "./map-api.ts";
import { CITY_ZOOM, marksFor, type Bounds, type Box, type Mark } from "./map-data.ts";
import { addPmtiles, loadLib } from "./map-load.ts";
import { MapView, styleFor, type Handlers } from "./map-view.ts";
import "./map.css";

type Phase = { s: "loading" } | { s: "ready"; info: MapInfo } | { s: "failed"; why: string };

type Props = {
  /** The pane is on screen (list + map, or map). It is built the first time this is true and kept after. */
  visible: boolean;
  only: boolean;
  /** What the server says about the map; "failed" when it did not answer, null while it is asked. */
  info: MapInfo | "failed" | null;
  /** The postings of the map area (from the server), which the marks are drawn from. */
  area: Area | null;
  opened: number | null;
  drawer: boolean;
  /** The postings the pointer is over in the list. */
  hover: number[];
  /** Where the map frames: bump `n` to frame `bounds` again (a "jump to" chip). */
  target: { bounds: Bounds; n: number };
  /** The buttons along the bottom edge: "around home" and the areas with the most jobs. */
  areas: { key: string; text: string; onClick: () => void }[];
  onList: () => void;
  onView: (v: { zoom: number; box: Box }) => void;
  /** A tag or a city's "without address" bubble was clicked (a circle zooms in by itself). */
  onMark: (mark: Mark) => void;
  onHover: (ids: number[] | null) => void;
};

const WHY = { info: "The server did not say which map to use.", lib: "The map library could not be loaded.", style: "The map's style could not be read.", gl: "This browser could not start the map." };

/**
 * The map of the postings: MapLibre over OpenFreeMap tiles (or the offline file), restyled to paper. It is where the person chooses
 * the area the list shows. When it cannot load the pane says so and the list goes on working.
 */
export function MapPane(p: Props) {
  const [phase, setPhase] = useState<Phase>({ s: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [wanted, setWanted] = useState(p.visible);
  const [mv, setMv] = useState<MapView | null>(null);
  const [zoom, setZoom] = useState(4);
  const [tilesLate, setTilesLate] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cur = useRef<MapView | null>(null);
  const latest = useRef({ p });
  useEffect(() => {
    latest.current = { p };
  });
  // The map calls back into whatever the page holds now.
  const handlers = useRef<Handlers>({
    onMark: (m) => (m.kind === "circle" ? cur.current?.flyTo(m.lat, m.lng, 11.3) : latest.current.p.onMark(m)),
    onHover: (ids) => latest.current.p.onHover(ids),
    onView: (v) => {
      setZoom(v.zoom);
      latest.current.p.onView(v);
    },
    onTiles: () => setTilesLate(true),
  });
  const targetRef = useRef(p.target);
  useEffect(() => {
    targetRef.current = p.target;
  }, [p.target]);
  // The first time the pane is on screen is when the map starts to load.
  if (p.visible && !wanted) setWanted(true);

  // Build the map the first time it is wanted. Everything after goes through `mv`.
  useEffect(() => {
    if (!wanted || cur.current || !box.current || p.info === null) return;
    if (p.info === "failed") return;
    const info = p.info;
    let cancelled = false;
    const host = box.current;
    (async () => {
      let why: string = WHY.lib;
      try {
        const lib = await loadLib();
        why = WHY.style;
        if (info.tiles === "offline") await addPmtiles(lib);
        const style = await styleFor(info);
        if (cancelled) return;
        why = WHY.gl;
        const m = new MapView(lib, host, style, { info, start: targetRef.current.bounds, handlers: { onMark: (x) => handlers.current.onMark(x), onHover: (x) => handlers.current.onHover(x), onView: (x) => handlers.current.onView(x), onTiles: () => handlers.current.onTiles() } });
        await m.whenReady();
        if (cancelled) return void m.destroy();
        cur.current = m;
        m.fit(targetRef.current.bounds, false);
        seen.current = targetRef.current.n;
        setZoom(m.zoom());
        p.onView({ zoom: m.zoom(), box: m.box() });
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
    // The page's onView is read when the map is ready; a change of it is not a reason to build again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, attempt, p.info]);

  useEffect(
    () => () => {
      cur.current?.destroy();
      cur.current = null;
    },
    [],
  );

  const marks = useMemo(() => (p.area ? marksFor(p.area, zoom) : []), [p.area, zoom]);
  useEffect(() => mv?.setMarks(marks), [mv, marks]);
  useEffect(() => mv?.setSelected(p.opened, p.drawer), [mv, p.opened, p.drawer]);
  useEffect(() => mv?.setHover(p.hover), [mv, p.hover]);
  const seen = useRef(p.target.n);
  useEffect(() => {
    if (!mv || !p.visible) return;
    // On screen: the box has its size, and a jump made while it was hidden (a phone's list view) is framed now.
    const id = requestAnimationFrame(() => {
      mv.resize();
      if (seen.current !== p.target.n) {
        seen.current = p.target.n;
        mv.fit(p.target.bounds, true);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [mv, p.visible, p.target]);
  useEffect(() => {
    const host = box.current;
    if (!mv || !host || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(() => mv.resize());
    o.observe(host);
    return () => o.disconnect();
  }, [mv]);

  const state: Phase = p.info === "failed" ? { s: "failed", why: WHY.info } : phase;
  const circles = zoom < CITY_ZOOM;
  const hint = tilesLate ? "the tiles are not arriving · the marks still work" : state.s === "ready" && state.info.tiles === "offline" ? "offline map · no tile request leaves this machine" : (circles ? "a circle is an area · click it to zoom in" : "every job is a dot · a name where there is room · zoom in for the rest") + " · tiles from OpenFreeMap";

  return (
    <section className="t-map" aria-label="Map of the postings">
      <div className="t-mapgl" ref={box} />
      {state.s === "loading" ? (
        <div className="mp-veil" role="status">
          drawing the map…
        </div>
      ) : null}
      {state.s === "failed" ? (
        <div className="mp-veil">
          <div className="t-mapcard" role="status">
            <svg className="t-pin" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
              <circle cx="12" cy="10" r="2.4" />
            </svg>
            <h2>The map could not be loaded</h2>
            <p>{state.why} The list still works: it shows the best postings anywhere.</p>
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
      {state.s === "ready" ? (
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
              <i className="none" />
              not scored
            </span>
            <span>
              <i className="approx" />
              place is approximate
            </span>
            <span>
              <i className="nocity" />
              city only
            </span>
          </div>
          <div className="mp-zoom" role="group" aria-label="Zoom">
            <button type="button" aria-label="Zoom in" onClick={() => mv?.zoomIn()}>
              +
            </button>
            <button type="button" aria-label="Zoom out" onClick={() => mv?.zoomOut()}>
              −
            </button>
          </div>
          {p.areas.length ? (
            <div className="mp-areas" role="group" aria-label="Areas">
              {p.areas.map((a) => (
                <button key={a.key} type="button" onClick={a.onClick}>
                  {a.text}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mp-hint">{hint}</p>
          <p className="sr" role="status">
            {marks.length} {marks.length === 1 ? "mark" : "marks"} on the map; the list has the best postings of this area.
          </p>
        </>
      ) : null}
    </section>
  );
}
