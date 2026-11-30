import { useRef } from "react";
import { CLASS_ORDER, classLabel, fmt, useWidth } from "./sources-ui.tsx";
import type { Night, PlaceClass } from "./sources-api.ts";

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
