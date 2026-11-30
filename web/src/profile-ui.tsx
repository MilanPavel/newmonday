import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { searchPlaces, type PlaceHit, type Profile } from "./api.ts";
import type { City } from "./profile-api.ts";
import { routeOf } from "./routes.ts";

// ---- small helpers ---------------------------------------------------------------------------------------------------

export const fmt = (n: number): string => n.toLocaleString("en");

/** "28 Nov". */
export function shortDate(iso: string | null): string | null {
  const d = iso ? new Date(iso) : null;
  return d && Number.isFinite(+d) ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;
}

/** "3.1 kB", "14.2 MB". */
export function bytesOf(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${(n / 1_000_000_000).toFixed(1)} GB`;
}

export const hh = (h: number): string => `${String(h).padStart(2, "0")}:00`;

/** When the night shift next starts for an hour: today when it is still ahead, else tomorrow. */
export function nextRun(hour: number, now: Date = new Date()): string {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  return at > now ? `today at ${hh(hour)}` : `tomorrow at ${hh(hour)}`;
}

// ---- golem's one-line reading of the profile -------------------------------------------------------------------------

export type Seg = { text: string; b?: boolean };

/** The first sentence of a free text, without its closing stop; "" for none. */
export const firstSentence = (t: string): string => (t.trim().split(/(?<=[.!?])\s+|\n/)[0] ?? "").replace(/[.!?]+$/, "").trim();

const boldList = (xs: string[], last: "and" | "or"): Seg[] => xs.flatMap((x, i): Seg[] => [...(i === 0 ? [] : [{ text: i === xs.length - 1 ? ` ${last} ` : ", " }]), { text: x, b: true }]);

/**
 * The sentence golem's scorer can be said to read, built from the fields by code (no model): the roles looked for and at which
 * level, the skills of daily work, what they want next (its first sentence), the languages, the wishes and what they never want.
 * Each value is a bold segment. The years of work are not in it (golem is not sent them), and neither is the home.
 */
export function reading(p: Profile, rows: { name: string; depth: string }[] = []): Seg[] {
  const out: Seg[] = [];
  const say = (...s: Seg[]) => out.push(...s);
  if (p.roles.length) {
    say({ text: "Looking for " }, ...boldList(p.roles, "or"), { text: " roles" });
    if (p.levels.length) say({ text: " at " }, ...boldList(p.levels, "or"), { text: " level" });
    say({ text: ". " });
  } else if (p.levels.length) {
    say({ text: "Level: " }, ...boldList(p.levels, "or"), { text: ". " });
  }
  const daily = rows.filter((r) => r.depth === "daily").map((r) => r.name);
  if (daily.length) say({ text: "Works daily with " }, ...boldList(daily.slice(0, 4), "and"), { text: ". " });
  else if (!rows.length && p.skills.length) say({ text: "Skills: " }, ...boldList(p.skills.slice(0, 3), "and"), { text: ". " });
  const next = firstSentence(p.next);
  if (next) say({ text: "Wants next: " }, { text: next, b: true }, { text: ". " });
  if (p.wishes.length) say({ text: "Wishes: " }, ...boldList(p.wishes, "and"), { text: ". " });
  if (p.languages.length) say({ text: "Speaks " }, ...boldList(p.languages, "and"), { text: ". " });
  if (p.avoid.length) say({ text: "Not: " }, ...boldList(p.avoid, "and"), { text: "." });
  if (out.length && out.at(-1)?.text.endsWith(" ")) out[out.length - 1] = { text: out.at(-1)!.text.trimEnd() };
  return out;
}

// ---- a dialog --------------------------------------------------------------------------------------------------------

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** A modal dialog: it takes the focus, keeps Tab inside, closes on Escape and gives the focus back. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current;
    (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    return () => before?.focus?.();
  }, []);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.hasAttribute("disabled"));
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="pf-veil" onMouseDown={(e) => e.target === e.currentTarget && close.current()}>
      <div className="pf-dialog" role="dialog" aria-modal="true" aria-labelledby={id} ref={box} onKeyDown={key}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

// ---- leaving the page with unsaved changes ---------------------------------------------------------------------------

/**
 * Ask once before the person leaves with unsaved changes: a click on a link to another page, the Back button and closing the tab.
 * `pending` is the place they tried to go; `leave` goes there, `stay` drops the question.
 */
export function useLeaveGuard(dirty: boolean): { pending: string | null; stay: () => void; leave: () => void } {
  const [pending, setPending] = useState<string | null>(null);
  const leaving = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      const href = a?.getAttribute("href") ?? "";
      if (!href.startsWith("#") || routeOf(href) === "profile") return;
      e.preventDefault();
      setPending(href);
    };
    const hash = (e: HashChangeEvent) => {
      if (leaving.current) return;
      const to = new URL(e.newURL).hash;
      if (routeOf(to) === "profile") return;
      // Back or forward: put the page back where it was, and ask.
      history.replaceState(null, "", e.oldURL);
      window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: e.newURL, newURL: e.oldURL }));
      setPending(to);
    };
    const unload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    document.addEventListener("click", click, true);
    window.addEventListener("hashchange", hash);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("click", click, true);
      window.removeEventListener("hashchange", hash);
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty]);
  return {
    pending,
    stay: () => setPending(null),
    leave: () => {
      leaving.current = true;
      const to = pending;
      setPending(null);
      if (to) window.location.hash = to;
    },
  };
}

// ---- fields ----------------------------------------------------------------------------------------------------------

/** A row of the page: the small label at the left, the control at the right. */
export function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="pf-row">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span className="pf-lab">{label}</span>}
      <div className="pf-ctl">{children}</div>
    </div>
  );
}

/** Short phrases as chips: type one and press Enter (or leave the box), remove one with its ×, or press Backspace in the empty box. */
export function ChipRow({ label, items, onChange, hint, negative }: { label: string; items: string[]; onChange: (items: string[]) => void; hint: string; negative?: boolean }) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const add = () => {
    const t = draft.trim().replace(/\s+/g, " ").slice(0, 120);
    if (t && !items.some((x) => x.toLowerCase() === t.toLowerCase()) && items.length < 60) onChange([...items, t]);
    setDraft("");
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && items.length) onChange(items.slice(0, -1));
  };
  return (
    <Row label={label} htmlFor={id}>
      <div className={negative ? "pf-chips neg" : "pf-chips"}>
        {items.map((x) => (
          <span className="pf-chip" key={x}>
            {x}
            <button type="button" aria-label={`remove ${x}`} onClick={() => onChange(items.filter((y) => y !== x))}>
              ×
            </button>
          </span>
        ))}
        <input id={id} value={draft} placeholder={hint} onChange={(e) => setDraft(e.target.value)} onKeyDown={key} onBlur={add} autoComplete="off" />
      </div>
    </Row>
  );
}

/** The home: a search box over the bundled list of places, as a combobox (arrow keys, Enter, Escape). */
export function PlaceBox({ value, onChange }: { value: string; onChange: (place: string) => void }) {
  const id = useId();
  const list = `${id}-list`;
  const [hits, setHits] = useState<PlaceHit[]>([]);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    if (!open || value.trim().length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      searchPlaces(value).then(
        (h) => {
          if (!alive) return;
          setHits(h);
          setAt(-1);
        },
        () => alive && setHits([]),
      );
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [value, open]);
  const shown = open && value.trim().length >= 2 ? hits : [];
  const pick = (h: PlaceHit) => {
    onChange(h.place);
    setOpen(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" && shown.length) {
      e.preventDefault();
      setAt((at + 1) % shown.length);
    } else if (e.key === "ArrowUp" && shown.length) {
      e.preventDefault();
      setAt((at - 1 + shown.length) % shown.length);
    } else if (e.key === "Enter" && at >= 0 && shown[at]) {
      e.preventDefault();
      pick(shown[at]);
    } else if (e.key === "Escape" && shown.length) {
      e.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <Row label="Home" htmlFor={id}>
      <div className="pf-place">
        <input
          id={id}
          className="pf-in"
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
          autoComplete="off"
          placeholder="Brno, Prague, Vienna…"
          value={value}
          onChange={(e) => {
            setOpen(true);
            onChange(e.target.value);
          }}
          onKeyDown={key}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
        />
        {shown.length ? (
          <ul className="pf-sugg" id={list} role="listbox" aria-label="Places">
            {shown.map((h, i) => (
              <li key={h.place} id={`${id}-${i}`} role="option" aria-selected={i === at}>
                <button type="button" tabIndex={-1} className={i === at ? "on" : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
                  {h.city} <span>{h.country ?? h.cc}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Row>
  );
}

/** A slider with a filled track. `text` is what a screen reader hears for the value. */
export function Range({ id, min, max, step, value, onChange, text, describedBy }: { id: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void; text: string; describedBy?: string }) {
  const clamped = Math.min(max, Math.max(min, value));
  return <input id={id} className="pf-range" type="range" min={min} max={max} step={step} value={clamped} style={{ ["--p" as string]: `${((clamped - min) / (max - min)) * 100}%` }} aria-valuetext={text} {...(describedBy ? { "aria-describedby": describedBy } : {})} onChange={(e) => onChange(Number(e.target.value))} />;
}

// ---- the small map ---------------------------------------------------------------------------------------------------

const W = 300;
const H = 220;
const R_PX = 84;
const NICE = [1, 2, 5, 10, 20, 50, 100, 200];
const RAD = Math.PI / 180;

/** The distance in km between two points on the earth. */
export function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * The home, the ring of "near" and the cities that hold open postings, as plain SVG: no tiles, no library. The scale follows the
 * radius so the ring always fills the same space; a dot inside it is dark, one outside it is light.
 */
export function RadiusMap({ home, place, radiusKm, cities, count }: { home: { lat: number; lon: number } | null; place: string; radiusKm: number; cities: City[] | null; count: number | null }) {
  if (!home) {
    return (
      <div className="pf-map empty" role="img" aria-label="The map waits for a home">
        <p>Pick a city from the list and the ring of “near” appears here.</p>
      </div>
    );
  }
  const s = R_PX / radiusKm;
  const cos = Math.cos(home.lat * RAD);
  const at = (lat: number, lon: number): [number, number] => [W / 2 + (lon - home.lon) * 111.32 * cos * s, H / 2 - (lat - home.lat) * 110.57 * s];
  const step = NICE.find((n) => n * s >= 26) ?? 200;
  const shown = (cities ?? [])
    .map((c) => ({ ...c, d: kmBetween(home.lat, home.lon, c.lat, c.lon), xy: at(c.lat, c.lon) }))
    .filter((c) => c.xy[0] > 6 && c.xy[0] < W - 6 && c.xy[1] > 6 && c.xy[1] < H - 6 && c.d > 0.4)
    .sort((a, b) => b.open - a.open);
  // Labels for the biggest places, each only where it does not run into another.
  const taken: [number, number, number, number][] = [[W / 2 - 56, H / 2 - 12, W / 2 + 12, H / 2 + 12]];
  const labels = shown.slice(0, 40).flatMap((c) => {
    if (taken.length > 7) return [];
    const w = c.city.length * 5.8 + 4;
    const right = c.xy[0] + 6 + w < W - 3;
    const box: [number, number, number, number] = right ? [c.xy[0] + 5, c.xy[1] - 7, c.xy[0] + 7 + w, c.xy[1] + 5] : [c.xy[0] - 7 - w, c.xy[1] - 7, c.xy[0] - 5, c.xy[1] + 5];
    if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) return [];
    taken.push(box);
    return [{ ...c, right }];
  });
  const grid = [];
  for (let k = step; k * s < 160; k += step) grid.push(k * s);
  const town = place.split(",")[0]?.trim().toUpperCase() ?? "";
  return (
    <figure className="pf-map">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Map of ${count ?? "the"} open postings within ${radiusKm} kilometres of home`}>
        <rect width={W} height={H} className="m-sea" />
        {grid.flatMap((g) => [<line key={`v${g}`} x1={W / 2 + g} x2={W / 2 + g} y1="0" y2={H} className="m-grid" />, <line key={`w${g}`} x1={W / 2 - g} x2={W / 2 - g} y1="0" y2={H} className="m-grid" />, <line key={`h${g}`} y1={H / 2 + g} y2={H / 2 + g} x1="0" x2={W} className="m-grid" />, <line key={`i${g}`} y1={H / 2 - g} y2={H / 2 - g} x1="0" x2={W} className="m-grid" />])}
        <circle cx={W / 2} cy={H / 2} r={R_PX} className="m-ring" />
        {shown.map((c) => (
          <circle key={`${c.city}${c.lat}${c.lon}`} cx={c.xy[0]} cy={c.xy[1]} r={2 + Math.min(3, Math.log10(c.open + 1) * 1.1)} className={c.d <= radiusKm ? "m-dot in" : "m-dot"} />
        ))}
        {labels.map((c) => (
          <text key={`t${c.city}${c.lat}`} x={c.xy[0] + (c.right ? 7 : -7)} y={c.xy[1] + 3} textAnchor={c.right ? "start" : "end"} className={c.d <= radiusKm ? "m-lbl in" : "m-lbl"}>
            {c.city}
          </text>
        ))}
        <circle cx={W / 2} cy={H / 2} r="8" className="m-halo" />
        <circle cx={W / 2} cy={H / 2} r="4.6" className="m-home" />
        {town ? (
          <text x={W / 2 - 13} y={H / 2 + 3.5} textAnchor="end" className="m-homelbl">
            {town}
          </text>
        ) : null}
        <g className="m-scale" transform={`translate(8 ${H - 12})`}>
          <path d={`M0 -3V3M0 0H${step * s}M${step * s} -3V3`} />
          <text x={step * s + 6} y="3.5">
            {step} km
          </text>
        </g>
      </svg>
      {cities === null ? <figcaption>Places of the postings are loading.</figcaption> : cities.length === 0 ? <figcaption>No postings with a known city yet.</figcaption> : null}
    </figure>
  );
}
