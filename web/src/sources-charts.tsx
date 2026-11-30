import { useEffect, useMemo, useRef, useState } from "react";
import { CLASS_ORDER, classLabel, cityOf, fmt, useWidth } from "./sources-ui.tsx";
import type { City, Night, PlaceClass, Scope } from "./sources-api.ts";

// ---- the stacked bar of place classes (one feed) -------------------------------------------------------------------

export function StackBar({ classes, open, cc, thin }: { classes: Record<PlaceClass, number>; open: number; cc: string; thin?: boolean }) {
  const parts = CLASS_ORDER.filter((k) => classes[k] > 0);
  const words = parts.map((k) => `${fmt(classes[k])} ${classLabel(k, cc)}`).join(", ");
  return (
    <div className={thin ? "stk thin" : "stk"} role="img" aria-label={open ? `Where its ${fmt(open)} postings are: ${words}` : "No open postings"}>
      {open === 0 ? <span className="none" /> : null}
      {parts.map((k) => (
        <span key={k} className={`c-${k}`} style={{ flex: classes[k] }} data-tip={`${fmt(classes[k])} ${classLabel(k, cc)}\n${Math.round((classes[k] / open) * 100)}% of ${fmt(open)} open`} />
      ))}
    </div>
  );
}

/** The legend of the eight classes, shared by the Feeds table. */
export function ClassLegend({ cc }: { cc: string }) {
  return (
    <ul className="leg" aria-label="Place classes">
      {CLASS_ORDER.map((k) => (
        <li key={k}>
          <i className={`c-${k}`} aria-hidden="true" />
          {classLabel(k, cc)}
        </li>
      ))}
    </ul>
  );
}

// ---- a sparkline of 14 nights ------------------------------------------------------------------------------------------

export function Spark({ values, bad, label }: { values: number[]; bad?: boolean; label: string }) {
  const w = 96;
  const h = 22;
  const max = Math.max(1, ...values);
  const x = (i: number) => 2 + (i / Math.max(1, values.length - 1)) * (w - 6);
  const y = (v: number) => h - 3 - (v / max) * (h - 6);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const lastV = values[values.length - 1] ?? 0;
  return (
    <svg className={bad ? "spark bad" : "spark"} width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <path d={d} fill="none" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(values.length - 1)} cy={y(lastV)} r="2.5" />
    </svg>
  );
}

// ---- new and closed each night -------------------------------------------------------------------------------------------

const dayName = (iso: string): string => {
  const [y = 0, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

/** Round ticks from 0 up past `max`: 0, 100, 200, 300. */
export function niceTicks(max: number, count = 4): number[] {
  const raw = Math.max(max, count) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: number[] = [];
  for (let t = 0; t <= max + step * 0.999; t += step) out.push(Math.round(t * 100) / 100);
  return out;
}

export function NightChart({ nights }: { nights: Night[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref, 560);
  const h = 210;
  const m = { t: 8, r: 4, b: 22, l: 34 };
  const ticks = niceTicks(Math.max(1, ...nights.map((n) => Math.max(n.added, n.closed))) * 1.05);
  const top = ticks[ticks.length - 1] ?? 1;
  const y = (v: number) => h - m.b - (v / top) * (h - m.b - m.t);
  const pad = 0.28;
  const step = (w - m.l - m.r) / (nights.length - pad + 2 * pad);
  const bandX = (i: number) => m.l + pad * step + i * step;
  const band = step * (1 - pad);
  const bw = (band - 2) / 2;
  const bar = (px: number, v: number) => {
    const hh = y(0) - y(v);
    if (hh <= 0) return null;
    const r = Math.min(2, hh, bw / 2);
    return `M${px},${y(0)}v${-(hh - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${hh - r}z`;
  };
  const sumNew = nights.reduce((t, n) => t + n.added, 0);
  const sumClosed = nights.reduce((t, n) => t + n.closed, 0);
  return (
    <div className="nchart" ref={ref}>
      <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`New and closed postings for each of the last ${nights.length} nights: ${fmt(sumNew)} new and ${fmt(sumClosed)} closed in all. The table below has every night.`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="gl" x1={m.l} x2={w - m.r} y1={y(t)} y2={y(t)} />
            <text className="ax" x={m.l - 6} y={y(t) + 3} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {nights.map((n, i) => (
          <g key={n.day}>
            {bar(bandX(i), n.added) ? <path className="b-new" d={bar(bandX(i), n.added) as string} /> : null}
            {bar(bandX(i) + bw + 2, n.closed) ? <path className="b-closed" d={bar(bandX(i) + bw + 2, n.closed) as string} /> : null}
            {i % 2 === (nights.length - 1) % 2 ? (
              <text className="ax" x={bandX(i) + band / 2} y={h - 6} textAnchor="middle">
                {dayName(n.day)}
              </text>
            ) : null}
            <rect x={bandX(i) - (step * pad) / 2} y={m.t} width={step} height={h - m.b - m.t} fill="transparent" data-tip={`${dayName(n.day)}\n${fmt(n.added)} new · ${fmt(n.closed)} closed`} />
          </g>
        ))}
      </svg>
      {sumNew + sumClosed === 0 ? <p className="note">No night has been read yet, so there is nothing to count.</p> : null}
      <table className="sr">
        <caption>New and closed postings per night</caption>
        <thead>
          <tr>
            <th>Night</th>
            <th>New</th>
            <th>Closed</th>
          </tr>
        </thead>
        <tbody>
          {nights.map((n) => (
            <tr key={n.day}>
              <td>{dayName(n.day)}</td>
              <td>{n.added}</td>
              <td>{n.closed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- the city map: plain SVG, no tiles, no shapes of countries ----------------------------------------------------------

type Home = { place: string; lat: number; lon: number; radiusKm: number; cc: string };
const RAD = Math.PI / 180;
const mercY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (Math.max(-80, Math.min(80, lat)) * RAD) / 2));
const KEEP: Record<Scope, (c: City, h: Home) => boolean> = {
  near: (c, h) => c.km <= h.radiusKm,
  country: (c, h) => c.cc === h.cc,
  europe: (c) => c.eu,
  anywhere: () => true,
};
export const citiesIn = (cities: City[], scope: Scope, home: Home): City[] => cities.filter((c) => KEEP[scope](c, home));

type View = { k: number; tx: number; ty: number };
const MAP_H = 360;

export function CityMap({ cities, home, scope }: { cities: City[]; home: Home; scope: Scope }) {
  const box = useRef<HTMLDivElement>(null);
  const w = useWidth(box, 640);
  const shown = useMemo(() => citiesIn(cities, scope, home), [cities, scope, home]);
  const maxOpen = Math.max(1, ...shown.map((c) => c.open));
  // the world in pixels at k = 1: 2π radians wide (a world that is as wide as the box); the view then fits the points
  const S = w / (2 * Math.PI);
  const px = (lon: number) => lon * RAD * S;
  const py = (lat: number) => -mercY(lat) * S;
  const fit = useMemo((): View => {
    const pts: [number, number][] = shown.map((c) => [px(c.lon), py(c.lat)]);
    pts.push([px(home.lon), py(home.lat)]);
    if (scope === "near") {
      const r = (home.radiusKm / 6371) * S * (1 / Math.cos(home.lat * RAD));
      pts.push([px(home.lon) - r, py(home.lat) - r], [px(home.lon) + r, py(home.lat) + r]);
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const m = 48; // room for the biggest circle and the labels
    const k = Math.min(900, Math.max(1, Math.min((w - 2 * m) / ((x1 - x0) || 0.0001), (MAP_H - 2 * m) / ((y1 - y0) || 0.0001))));
    return { k, tx: w / 2 - ((x0 + x1) / 2) * k, ty: MAP_H / 2 - ((y0 + y1) / 2) * k };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- px/py follow S, which follows w
  }, [shown, home, scope, w, S]);
  const [view, setView] = useState<{ for: View; v: View } | null>(null);
  const v = view && view.for === fit ? view.v : fit;
  const zoomAt = (f: number, cx = w / 2, cy = MAP_H / 2) => {
    const k = Math.min(900, Math.max(fit.k * 0.5, v.k * f));
    const r = k / v.k;
    setView({ for: fit, v: { k, tx: cx - (cx - v.tx) * r, ty: cy - (cy - v.ty) * r } });
  };
  const svg = useRef<SVGSVGElement>(null);
  const vRef = useRef({ v, fit });
  useEffect(() => {
    vRef.current = { v, fit };
  });
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const { v: cur, fit: base } = vRef.current;
      const k = Math.min(900, Math.max(base.k * 0.5, cur.k * Math.exp(-e.deltaY * 0.0015)));
      const f = k / cur.k;
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      setView({ for: base, v: { k, tx: cx - (cx - cur.tx) * f, ty: cy - (cy - cur.ty) * f } });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const drag = useRef<{ x: number; y: number; v: View } | null>(null);

  const X = (lon: number) => v.tx + px(lon) * v.k;
  const Y = (lat: number) => v.ty + py(lat) * v.k;
  // graticule: the step follows how much of the globe is in view
  const lonSpan = (w / v.k / S) / RAD;
  const gStep = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 45].find((s) => lonSpan / s <= 9) ?? 45;
  const lon0 = (0 - v.tx) / v.k / S / RAD, lon1 = (w - v.tx) / v.k / S / RAD;
  const latAt = (yy: number) => (2 * Math.atan(Math.exp(-(yy - v.ty) / v.k / S)) - Math.PI / 2) / RAD;
  const lat0 = latAt(MAP_H), lat1 = latAt(0);
  const range = (a: number, b: number, s: number) => {
    const out: number[] = [];
    for (let t = Math.ceil(a / s) * s; t <= b && out.length < 60; t += s) out.push(Math.round(t * 1000) / 1000);
    return out;
  };
  const meridians = range(lon0, lon1, gStep);
  const parallels = range(lat0, lat1, gStep);
  const deg = (n: number, pos: string, neg: string) => `${Math.abs(n)}°${n >= 0 ? pos : neg}`;
  const ringR = (home.radiusKm / 6371) * S * v.k * (1 / Math.cos(home.lat * RAD));
  // a scale bar
  const pxPerKm = (S * v.k) / (6371 * Math.cos(latAt(MAP_H / 2) * RAD));
  const barKm = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((km) => km * pxPerKm >= 56) ?? 5000;
  const rr = (n: number) => Math.max(3, Math.sqrt(n / maxOpen) * 20);
  const placed = shown.reduce((t, c) => t + c.open, 0);
  // labels for the biggest cities that fit without covering each other
  const labels = useMemo(() => {
    const hw = (`home · ${cityOf(home.place)}`).length * 6.6 + 14;
    const taken: { x0: number; x1: number; y0: number; y1: number }[] = [{ x0: X(home.lon) - 12 - hw, x1: X(home.lon) + 12, y0: Y(home.lat) - 12, y1: Y(home.lat) + 12 }];
    const out: { c: City; x: number; y: number }[] = [];
    for (const c of shown) {
      if (out.length >= 12) break;
      const x = X(c.lon), y = Y(c.lat) + rr(c.open) + 11;
      const wide = c.city.length * 6.4;
      const b = { x0: x - wide / 2, x1: x + wide / 2, y0: y - 10, y1: y + 3 };
      if (b.x0 < 4 || b.x1 > w - 4 || b.y0 < 0 || b.y1 > MAP_H) continue;
      if (taken.some((t) => b.x0 < t.x1 && b.x1 > t.x0 && b.y0 < t.y1 && b.y1 > t.y0)) continue;
      taken.push(b);
      out.push({ c, x, y });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- X, Y and rr follow v, w and maxOpen
  }, [shown, v, w, maxOpen, home]);
  const onKey = (e: React.KeyboardEvent) => {
    const step = 60;
    const move = (dx: number, dy: number) => setView({ for: fit, v: { ...v, tx: v.tx + dx, ty: v.ty + dy } });
    if (e.key === "+" || e.key === "=") zoomAt(1.4);
    else if (e.key === "-") zoomAt(1 / 1.4);
    else if (e.key === "0") setView(null);
    else if (e.key === "ArrowLeft") move(step, 0);
    else if (e.key === "ArrowRight") move(-step, 0);
    else if (e.key === "ArrowUp") move(0, step);
    else if (e.key === "ArrowDown") move(0, -step);
    else return;
    e.preventDefault();
  };
  const top = shown.slice(0, 12);
  return (
    <div className="dmap" ref={box} style={{ height: MAP_H }} tabIndex={0} role="group" aria-label="The map. Plus and minus zoom, the arrow keys move it, 0 fits it to the cities." onKeyDown={onKey}>
      <svg
        ref={svg}
        width="100%"
        height={MAP_H}
        viewBox={`0 0 ${w} ${MAP_H}`}
        role="img"
        aria-label={`Map of where the open postings are: ${fmt(placed)} postings in ${fmt(shown.length)} ${shown.length === 1 ? "city" : "cities"}${top[0] ? `, the most in ${top[0].city}` : ""}. The list below the map has the biggest cities.`}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, v };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) setView({ for: fit, v: { ...d.v, tx: d.v.tx + e.clientX - d.x, ty: d.v.ty + e.clientY - d.y } });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <g className="grat" aria-hidden="true">
          {meridians.map((l) => (
            <g key={`m${l}`}>
              <line x1={X(l)} x2={X(l)} y1={0} y2={MAP_H} />
              <text className="ax" x={X(l) + 4} y={MAP_H - 6}>
                {deg(l, "E", "W")}
              </text>
            </g>
          ))}
          {parallels.map((l) => (
            <g key={`p${l}`}>
              <line x1={0} x2={w} y1={Y(l)} y2={Y(l)} />
              <text className="ax" x={6} y={Y(l) - 4}>
                {deg(l, "N", "S")}
              </text>
            </g>
          ))}
        </g>
        {scope === "near" || ringR < 4000 ? <circle className="ring" cx={X(home.lon)} cy={Y(home.lat)} r={ringR} aria-hidden="true" /> : null}
        <g aria-hidden="true">
          {[...shown].reverse().map((c) => (
            <circle key={`${c.city}|${c.cc}`} className="cdot" cx={X(c.lon)} cy={Y(c.lat)} r={rr(c.open)} data-tip={`${c.city}, ${c.cc}\n${fmt(c.open)} open · ${fmt(c.yourKind)} your kind${c.km < 2000 ? `\n${fmt(c.km)} km from home` : ""}`} />
          ))}
        </g>
        <g aria-hidden="true" className="lbls">
          {labels.map(({ c, x, y }) => (
            <text key={`${c.city}|${c.cc}`} x={x} y={y} textAnchor="middle">
              {c.city}
            </text>
          ))}
        </g>
        <g aria-hidden="true" className="homemark">
          <circle cx={X(home.lon)} cy={Y(home.lat)} r="8" className="halo" />
          <circle cx={X(home.lon)} cy={Y(home.lat)} r="4.5" className="core" />
          <text x={X(home.lon) - 12} y={Y(home.lat) + 4} textAnchor="end">
            home · {cityOf(home.place)}
          </text>
        </g>
        <g className="scalebar" aria-hidden="true">
          <path d={`M${w - 12 - barKm * pxPerKm},${MAP_H - 30}v5h${barKm * pxPerKm}v-5`} fill="none" />
          <text x={w - 12} y={MAP_H - 33} textAnchor="end">
            {fmt(barKm)} km
          </text>
        </g>
      </svg>
      <div className="zoom">
        <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.5)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.5)}>
          −
        </button>
        <button type="button" aria-label="Fit the map to the cities" onClick={() => setView(null)}>
          fit
        </button>
      </div>
      {shown.length === 0 ? <p className="mapnone">No city with open postings in this scope yet.</p> : null}
      <ul className="sr" aria-label="The biggest cities">
        {top.map((c) => (
          <li key={`${c.city}|${c.cc}`}>
            {c.city}, {c.cc}: {fmt(c.open)} open postings, {fmt(c.yourKind)} your kind
          </li>
        ))}
      </ul>
    </div>
  );
}
