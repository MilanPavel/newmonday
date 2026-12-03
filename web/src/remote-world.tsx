import { useEffect, useMemo, useRef, useState } from "react";
import type * as MapLibre from "maplibre-gl";
import { fetchMapInfo } from "./map-api.ts";
import { addPmtiles, loadLib } from "./map-load.ts";
import { styleFor } from "./map-view.ts";
import type { RemotePosting } from "./remote-api.ts";
import "./map.css";

/** The companies that sit in one place. `place` is "" for a seat that is only a point. */
export type Seat = { key: string; place: string; lat: number; lon: number; postings: RemotePosting[] };

/** Group the postings by where their company sits; the ones whose company has no known place come back apart (never given a made-up point). */
export function seatsOf(postings: RemotePosting[]): { seats: Seat[]; unknown: RemotePosting[] } {
  const by = new Map<string, Seat>();
  const unknown: RemotePosting[] = [];
  for (const p of postings) {
    if (!p.seat) {
      unknown.push(p);
      continue;
    }
    const key = p.seat.place ? p.seat.place.toLowerCase() : `${p.seat.lat.toFixed(1)}|${p.seat.lon.toFixed(1)}`;
    const g = by.get(key) ?? { key, place: p.seat.place, lat: p.seat.lat, lon: p.seat.lon, postings: [] };
    g.postings.push(p);
    by.set(key, g);
  }
  return { seats: [...by.values()].sort((a, b) => b.postings.length - a.postings.length || a.place.localeCompare(b.place)), unknown };
}

const names = (s: Seat): string => [...new Set(s.postings.map((p) => p.company))].join(", ");
const seatName = (s: Seat): string => s.place || `${s.lat.toFixed(1)}, ${s.lon.toFixed(1)}`;
type Phase = "loading" | "ready" | "failed";

/**
 * "Where the team is": the same real map as Today, one marker per place where a company sits (its office, else the seat Wikidata
 * names). A company with no known place is listed under the map, not drawn. Under the map every place is also a list, so the view needs no eyes or mouse.
 */
export function RemoteWorld({ postings, opened, onOpen }: { postings: RemotePosting[]; opened: number | null; onOpen: (p: RemotePosting, from: HTMLElement | null) => void }) {
  const { seats, unknown } = useMemo(() => seatsOf(postings), [postings]);
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre.Map | null>(null);
  const lib = useRef<typeof MapLibre | null>(null);
  const markers = useRef<MapLibre.Marker[]>([]);
  const cb = useRef({ onOpen });
  const [phase, setPhase] = useState<Phase>("loading");
  const [ready, setReady] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => void (cb.current = { onOpen }), [onOpen]);

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const info = await fetchMapInfo();
        const l = await loadLib();
        if (info.tiles === "offline") await addPmtiles(l);
        const style = await styleFor(info);
        if (dead || !host.current) return;
        const m = new l.Map({ container: host.current, style: style as unknown as MapLibre.StyleSpecification, center: [10, 35], zoom: 1.3, attributionControl: { compact: true }, dragRotate: false, maxZoom: 12, minZoom: 0.5, renderWorldCopies: false });
        map.current = m;
        lib.current = l;
        setPhase("ready");
        setReady((n) => n + 1);
      } catch (e) {
        console.warn("newMonday remote map:", e);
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
    markers.current = seats.map((s) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "rw-seat";
      el.textContent = `${seatName(s)} ${s.postings.length > 1 ? s.postings.length : ""}`.trim();
      el.setAttribute("aria-label", `${seatName(s)}: ${names(s)}`);
      el.addEventListener("click", () => {
        if (s.postings.length === 1) cb.current.onOpen(s.postings[0]!, el);
        else setPicked(s.key);
      });
      return new l.Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(m);
    });
  }, [seats, ready]);

  return (
    <div className="rw">
      <div className="rw-map" aria-hidden="true">
        <div className="rw-gl" ref={host} />
        {phase === "loading" ? <div className="rw-veil">drawing the map…</div> : null}
        {phase === "failed" ? (
          <div className="rw-veil" role="status">
            <p>The map could not be loaded. The list below says the same.</p>
            <button type="button" className="t-gbtn" onClick={() => (setPhase("loading"), setAttempt((n) => n + 1))}>
              Try again
            </button>
          </div>
        ) : null}
      </div>
      <div className="rw-list">
        {seats.length === 0 ? <p className="rw-none">No company here has a place on record yet. A seat comes from the company&apos;s page, OpenStreetMap or Wikidata, and is never guessed.</p> : null}
        <ul aria-label="Where the companies sit">
          {seats.map((s) => (
            <li key={s.key} className={picked === s.key ? "on" : undefined}>
              <b>{seatName(s)}</b>
              {": "}
              {s.postings.map((p, i) => (
                <span key={p.id}>
                  {i ? ", " : ""}
                  <button type="button" className={opened === p.id ? "t-tlink sel" : "t-tlink"} aria-label={`Open ${p.title}, ${p.company}`} onClick={(e) => onOpen(p, e.currentTarget)}>
                    {p.company}
                  </button>
                </span>
              ))}
            </li>
          ))}
        </ul>
        {unknown.length ? (
          <p className="rw-unknown">
            <b>Place not known:</b>{" "}
            {unknown.map((p, i) => (
              <span key={p.id}>
                {i ? ", " : ""}
                <button type="button" className="t-tlink" aria-label={`Open ${p.title}, ${p.company}`} onClick={(e) => onOpen(p, e.currentTarget)}>
                  {p.company}
                </button>
              </span>
            ))}
          </p>
        ) : null}
      </div>
    </div>
  );
}
