import { useEffect, useRef, useState } from "react";
import type * as MapLibre from "maplibre-gl";
import { fetchMapInfo } from "./map-api.ts";
import { addPmtiles, loadLib } from "./map-load.ts";
import { styleFor } from "./map-view.ts";
import type { Bounds } from "./places-api.ts";
import "./map.css";

export type CityDot = { city: string; cc: string; lat: number; lon: number; open: number };
type Phase = "loading" | "ready" | "failed";

const size = (n: number): number => Math.round(Math.min(64, 16 + Math.sqrt(n) * 2.2));

/** The same real map as Today (MapLibre over OpenFreeMap, in paper), with one circle per city. Reports the box it shows. */
export function PlacesMap({ cities, onBounds, onCity }: { cities: CityDot[]; onBounds: (b: Bounds) => void; onCity: (c: CityDot) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre.Map | null>(null);
  const lib = useRef<typeof MapLibre | null>(null);
  const markers = useRef<MapLibre.Marker[]>([]);
  const fitted = useRef(false);
  const cb = useRef({ onBounds, onCity });
  const [phase, setPhase] = useState<Phase>("loading");
  const [ready, setReady] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => void (cb.current = { onBounds, onCity }), [onBounds, onCity]);

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const info = await fetchMapInfo();
        const l = await loadLib();
        if (info.tiles === "offline") await addPmtiles(l);
        const style = await styleFor(info);
        if (dead || !host.current) return;
        const m = new l.Map({ container: host.current, style: style as unknown as MapLibre.StyleSpecification, center: [10, 50.5], zoom: 3.6, attributionControl: { compact: true }, dragRotate: false, maxZoom: 16, minZoom: 1, renderWorldCopies: false });
        m.touchZoomRotate.disableRotation();
        m.addControl(new l.NavigationControl({ showCompass: false }), "top-right");
        const said = () => {
          const b = m.getBounds();
          cb.current.onBounds([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        };
        m.on("moveend", said);
        map.current = m;
        lib.current = l;
        said();
        setPhase("ready");
        setReady((n) => n + 1);
      } catch (e) {
        console.warn("newMonday places map:", e);
        if (!dead) setPhase("failed");
      }
    })();
    return () => {
      dead = true;
      map.current?.remove();
      map.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    const m = map.current;
    const l = lib.current;
    if (!m || !l) return;
    for (const x of markers.current) x.remove();
    markers.current = cities.map((c) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "pm-city";
      const s = size(c.open);
      el.style.width = el.style.height = `${s}px`;
      el.title = `${c.city} · ${c.open} open ${c.open === 1 ? "posting" : "postings"}`;
      el.setAttribute("aria-label", `${c.city}, ${c.open} open ${c.open === 1 ? "posting" : "postings"}. Open Today there`);
      el.textContent = c.open >= 10 ? String(c.open) : "";
      el.addEventListener("click", () => cb.current.onCity(c));
      return new l.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(m);
    });
    if (!fitted.current && cities.length) {
      fitted.current = true;
      const b = new l.LngLatBounds([cities[0]!.lon, cities[0]!.lat], [cities[0]!.lon, cities[0]!.lat]);
      for (const c of cities) b.extend([c.lon, c.lat]);
      m.fitBounds(b, { padding: 50, maxZoom: 7, duration: 0 });
    }
  }, [cities, ready]);

  return (
    <div className="pm" aria-label="Map of the open postings, one circle per city">
      <div className="pm-gl" ref={host} />
      {phase === "loading" ? <div className="pm-veil" role="status">drawing the map…</div> : null}
      {phase === "failed" ? (
        <div className="pm-veil" role="status">
          <p>The map could not be loaded. The table below still works for the whole world.</p>
          <button type="button" className="gbtn" onClick={() => (setPhase("loading"), setAttempt((n) => n + 1))}>
            Try again
          </button>
        </div>
      ) : null}
    </div>
  );
}
