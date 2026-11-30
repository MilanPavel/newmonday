import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { FeedStatus, PlaceClass, Scope } from "./sources-api.ts";

export const fmt = (n: number): string => n.toLocaleString("en");

// ---- words -----------------------------------------------------------------------------------------------------------

const countryName = (cc: string): string => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(cc) ?? cc;
  } catch {
    return cc;
  }
};
/** "Prague, Czechia" -> "Prague". */
export const cityOf = (place: string): string => place.split(",")[0]?.trim() || place;

export const scopeLabel = (scope: Scope, cc: string): string => ({ near: "near me", country: countryName(cc), europe: "Europe", anywhere: "anywhere" })[scope];

/** The eight classes of a place, in the order the design draws them, with their words. */
export const CLASS_ORDER: PlaceClass[] = ["near", "rok", "cz", "eu", "world", "run", "rno", "unk"];
export const classLabel = (cls: PlaceClass | string, cc: string): string =>
  ({ near: "near you", rok: "remote, open to you", cz: `in ${countryName(cc)}`, eu: "in Europe", world: "elsewhere", run: "remote, unclear who may apply", rno: "remote, not open to you", unk: "place not read" })[cls as PlaceClass] ?? cls;
/** The classes a scope lets in (the screen's own copy of the server's rule, for words only). */
export const IN_SCOPE: PlaceClass[] = ["near", "rok", "cz"];

const p2 = (x: number) => String(x).padStart(2, "0");
export const hhmm = (iso: string): string => {
  const d = new Date(iso);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
};
export const dayLabel = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "last night" for a read in the last 30 hours, else "26 Nov". */
export const whenWords = (iso: string | null, now = new Date()): string => {
  if (!iso) return "never";
  const t = new Date(iso);
  return +now - +t < 30 * 3_600_000 ? "last night" : dayLabel(iso);
};

/** "tonight 02:00", "today 14:05", "yesterday 02:00", "26 Nov 02:00". */
export const readWords = (iso: string, now = new Date()): string => {
  const t = new Date(iso);
  const clock = hhmm(iso);
  if (sameDay(t, now)) return `${t.getHours() < 5 ? "tonight" : "today"} ${clock}`;
  if (sameDay(t, new Date(+now - 86_400_000))) return `yesterday ${clock}`;
  return `${dayLabel(iso)} ${clock}`;
};

export const took = (ms: number | null): string => {
  if (ms === null) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${p2(s % 60)} s`;
};
export const tookShort = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} m ${p2(s % 60)} s`;
};

// ---- loading ---------------------------------------------------------------------------------------------------------

export type Load<T> = { data: T | null; error: string | null; loading: boolean; reload: () => void; set: (v: T) => void };

/** Run `load` when `key` changes and keep the answer; `reload` asks again. The old answer stays on screen while a new one is on its way. */
export function useLoad<T>(load: () => Promise<T>, key: string): Load<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key, data: null, error: null });
  const [tick, setTick] = useState(0);
  const fn = useRef(load);
  useEffect(() => {
    fn.current = load;
  });
  useEffect(() => {
    let alive = true;
    fn.current().then(
      (data) => alive && setState({ key, data, error: null }),
      (e: unknown) => alive && setState((old) => ({ key, data: old.key === key ? old.data : null, error: e instanceof Error ? e.message : String(e) })),
    );
    return () => {
      alive = false;
    };
  }, [key, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const set = useCallback((data: T) => setState((old) => ({ ...old, data, error: null })), []);
  const fresh = state.key === key;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: !fresh || (state.data === null && state.error === null), reload, set };
}

/** The width of an element, for drawing a chart at its true size. */
export function useWidth(ref: RefObject<HTMLElement | null>, fallback: number): number {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const x = Math.round(el.getBoundingClientRect().width);
      if (x > 0) setW(x);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

// ---- small parts -----------------------------------------------------------------------------------------------------

export const STATUS_WORD: Record<FeedStatus, string> = { ok: "ok", warn: "look", bad: "failed", unread: "not read" };
const STATUS_ICON: Record<FeedStatus, string> = { ok: "✓", warn: "!", bad: "×", unread: "–" };

export function Status({ status }: { status: FeedStatus }) {
  return (
    <span className={`st ${status}`}>
      <i aria-hidden="true">{STATUS_ICON[status]}</i>
      {STATUS_WORD[status]}
    </span>
  );
}

/** A box that says it is loading: calm blocks, not a spinner. */
export function Skeleton({ rows = 4, label = "Reading…" }: { rows?: number; label?: string }) {
  return (
    <div className="skel" role="status" aria-live="polite">
      <span className="sr">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <i key={i} style={{ width: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

/** An answer that did not come: what was said and a way to ask again. Never a dead end. */
export function Failed({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  return (
    <div className="srcmsg bad" role="alert">
      <p>
        <b>{what} did not load.</b> {error.charAt(0).toUpperCase() + error.slice(1)}.
      </p>
      <button type="button" className="gbtn" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="srcmsg">{children}</div>;
}

/** The one tooltip: any element with `data-tip="Title\nmore"` shows it on hover and on keyboard focus. */
export function TipLayer({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const at = (target: EventTarget | null, x: number, y: number) => {
    const el = target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
    setTip(el?.dataset["tip"] ? { text: el.dataset["tip"], x, y } : null);
  };
  return (
    <div
      className="tiplayer"
      onMouseMove={(e) => at(e.target, e.clientX, e.clientY)}
      onMouseLeave={() => setTip(null)}
      onFocus={(e) => {
        const r = (e.target as HTMLElement).getBoundingClientRect();
        at(e.target, r.left + r.width / 2, r.bottom);
      }}
      onBlur={() => setTip(null)}
    >
      {children}
      {tip ? (
        <div className="tip" role="tooltip" style={{ left: Math.max(8, Math.min(tip.x + 14, window.innerWidth - 300)), top: tip.y + 16 }}>
          {tip.text.split("\n").map((line, i) => (i === 0 ? <b key={i}>{line}</b> : <span className="k" key={i}>{line}</span>))}
        </div>
      ) : null}
    </div>
  );
}
