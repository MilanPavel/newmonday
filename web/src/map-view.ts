/* The imperative part of the map: MapLibre, the marks as markers, the ring, the camera.
   React (map-pane.tsx) owns the state; this class draws it. The library is passed in, so tests can hand it a fake. */
import type * as MapLibre from "maplibre-gl";
import type { MapInfo } from "./map-api.ts";
import { circlePolygon, clampBox, clusterTags, mergeMarks, nameMax, tagWidth, type Bounds, type Box, type Mark } from "./map-data.ts";
import { logoSquare } from "./logo-dom.ts";
import { offlineStyle, paperize, type Style } from "./map-style.ts";

export type Lib = typeof MapLibre;

export const ONLINE_STYLE = "https://tiles.openfreemap.org/styles/positron";
/** More markers than this are not drawn: the best scores are, and zooming in shows the rest. */
const MAX_MARKS = 260;

export type Handlers = {
  /** A mark was clicked. */
  onMark: (mark: Mark) => void;
  /** The postings under the pointer, or null. */
  onHover: (ids: number[] | null) => void;
  /** The map stopped moving: how far it is zoomed and what it shows. */
  onView: (v: { zoom: number; box: Box }) => void;
  /** The basemap's tiles do not arrive; the marks still work. */
  onTiles: () => void;
};

export type Options = { info: MapInfo; handlers: Handlers; start?: Bounds; style?: Style };

type Entry = { marker: MapLibre.Marker; el: HTMLElement; btn: HTMLButtonElement; mark: Mark; /** What is drawn: the mark, or the one it was merged into when tags overlap (`mark` stays its own). */ shown: Mark; sig: string; /** The city bubble, shown in the row at the top edge because tags lie where it would be. */ chip?: HTMLButtonElement };

/** A "without address" bubble (about 150 px wide) and a tag (about 40 px wide) both stand above their point: they overlap when the points are this close. */
const CLASH_X = 95;
const CLASH_Y = 28;
/** A tag's height; its width comes from what it shows (`tagWidth`). */
const TAG_H = 26;

/** The style for the map: the offline file's, else OpenFreeMap's positron in paper. Throws when it cannot be had. */
export async function styleFor(info: MapInfo, fetcher: typeof fetch = fetch): Promise<Style> {
  if (info.tiles === "offline" && info.file) return offlineStyle(new URL(info.file, window.location.origin).href);
  const res = await fetcher(ONLINE_STYLE);
  if (!res.ok) throw new Error(`the style answered ${res.status}`);
  return paperize((await res.json()) as Style);
}

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** A camera move lasts `n` ms, or none when the person asked for reduced motion. */
const ms = (n: number): number => (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : n);

export class MapView {
  private map: MapLibre.Map;
  private entries = new Map<string, Entry>();
  private home: MapInfo["home"];
  private homeMarker: MapLibre.Marker | null = null;
  private selected: number | null = null;
  private hover = new Set<number>();
  private drawer = false;
  private chips: HTMLElement;
  private tileErrors = 0;
  private dead = false;
  private ready: Promise<void>;

  constructor(
    private lib: Lib,
    container: HTMLElement,
    style: Style,
    private opts: Options,
  ) {
    this.home = opts.info.home;
    this.map = new lib.Map({
      container,
      style: style as unknown as MapLibre.StyleSpecification,
      bounds: opts.start ?? [[-10, 36], [30, 58]],
      fitBoundsOptions: { padding: 30 },
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      maxZoom: 18,
      minZoom: 1,
      renderWorldCopies: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.chips = el("div", "mp-chips");
    container.appendChild(this.chips);
    this.map.on("zoomend", () => this.arrange());
    this.ready = new Promise((resolve) => this.map.once("style.load", () => (this.addLayers(), resolve())));
    this.map.on("moveend", () => this.opts.handlers.onView({ zoom: this.map.getZoom(), box: this.box() }));
    this.map.on("error", (e: { sourceId?: string; error?: unknown }) => {
      // A tile or the style's sprite that did not come: the marks stay, and the pane says the tiles are missing.
      void e;
      if (++this.tileErrors === 4) opts.handlers.onTiles();
    });
  }

  /** Resolves when the style is in and the ring layers exist. */
  whenReady(): Promise<void> {
    return this.ready;
  }

  private addLayers(): void {
    const m = this.map;
    if (this.dead) return;
    m.addSource("ring", { type: "geojson", data: this.ringData() });
    m.addLayer({ id: "ring-fill", type: "fill", source: "ring", paint: { "fill-color": "#2747e6", "fill-opacity": 0.05 } });
    m.addLayer({ id: "ring-line", type: "line", source: "ring", paint: { "line-color": "#2747e6", "line-width": 1.2, "line-dasharray": [3, 2] } });
    this.setHome(this.home);
  }

  private ringData(): never {
    const h = this.home;
    return (h ? circlePolygon(h.lat, h.lon, h.radiusKm) : { type: "Feature", geometry: { type: "Polygon", coordinates: [] }, properties: {} }) as never;
  }

  /** The home point (a marker) and the radius ring. Both are drawn here from data the page has; nothing is sent anywhere. */
  setHome(home: MapInfo["home"]): void {
    this.home = home;
    (this.map.getSource("ring") as MapLibre.GeoJSONSource | undefined)?.setData(this.ringData());
    this.homeMarker?.remove();
    this.homeMarker = null;
    if (!home) return;
    const e = el("div", "mp-home");
    e.appendChild(el("span", "mp-home-l", "HOME"));
    e.setAttribute("aria-hidden", "true");
    this.homeMarker = new this.lib.Marker({ element: e }).setLngLat([home.lon, home.lat]).addTo(this.map);
  }

  /** The marks to draw: what is new is added, what changed is redrawn, what is gone is taken away. */
  setMarks(marks: Mark[]): void {
    if (this.dead) return;
    const keep = new Set<string>();
    for (const mark of marks.slice(0, MAX_MARKS)) {
      keep.add(mark.key);
      let e = this.entries.get(mark.key);
      if (!e) {
        const wrap = el("div", "mp-wrap");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.tabIndex = -1; // the list is the way to every posting; the marks are for the eye and the mouse
        wrap.appendChild(btn);
        const marker = new this.lib.Marker({ element: wrap, anchor: mark.kind === "circle" ? "center" : "bottom" }).setLngLat([mark.lng, mark.lat]).addTo(this.map);
        e = { marker, el: wrap, btn, mark, shown: mark, sig: "" };
        this.entries.set(mark.key, e);
        this.wire(e);
      }
      e.mark = mark;
      e.shown = mark;
    }
    for (const [key, e] of this.entries) {
      if (keep.has(key)) continue;
      e.marker.remove();
      e.chip?.remove();
      this.entries.delete(key);
    }
    this.arrange();
    this.highlight();
  }

  /**
   * In a dense centre the dashed "City · N without address" bubble would sit on the score tags. When a tag is where the bubble would be,
   * the bubble leaves the map and stands as a chip in a row at the top edge; otherwise it stays at its city. Tags are never covered.
   */
  private arrange(): void {
    if (this.dead) return;
    // Tags that overlap on screen become one tag (the best score, "+N"); each is its own again once zoomed in far enough.
    const tagEntries = [...this.entries.values()].filter((e) => e.mark.kind === "tag");
    for (const e of tagEntries) e.el.style.display = "";
    const zoom = this.map.getZoom();
    const spots = tagEntries.map((e) => {
      const p = this.map.project([e.mark.lng, e.mark.lat]);
      const best = e.mark.text === "–" ? -1 : Number(e.mark.text);
      return { key: e.mark.key, x: p.x, y: p.y, w: tagWidth(e.mark, zoom), h: TAG_H, best: Number.isFinite(best) ? best : -1, e };
    });
    const hidden = new Set<string>();
    for (const g of clusterTags(spots)) {
      const lead = g[0]!;
      lead.e.shown = g.length > 1 ? mergeMarks(g.map((s) => s.e.mark)) : lead.e.mark;
      for (const s of g.slice(1)) {
        s.e.shown = s.e.mark;
        s.e.el.style.display = "none";
        hidden.add(s.key);
      }
    }
    for (const e of this.entries.values()) {
      const sig = `${e.shown.kind}|${e.shown.verdict}|${e.shown.text}|${e.shown.sub}|${e.shown.size}|${e.shown.more}|${e.shown.rough}|${e.shown.label}|${e.shown.name}|${e.shown.logoKey}|${e.shown.hasLogo}|${nameMax(zoom)}`;
      if (e.sig !== sig) {
        e.sig = sig;
        this.draw(e, zoom);
      }
    }
    const tags = spots.filter((s) => !hidden.has(s.key)).map((s) => ({ x: s.x, y: s.y }));
    for (const e of this.entries.values()) {
      if (e.mark.kind !== "bubble") continue;
      const p = this.map.project([e.mark.lng, e.mark.lat]);
      const clash = tags.some((t) => Math.abs(t.x - p.x) < CLASH_X && Math.abs(t.y - p.y) < CLASH_Y);
      e.el.style.display = clash ? "none" : "";
      if (!clash) {
        e.chip?.remove();
        e.chip = undefined;
        continue;
      }
      if (!e.chip) {
        e.chip = document.createElement("button");
        e.chip.type = "button";
        e.chip.tabIndex = -1;
        this.wire(e, e.chip);
        this.chips.appendChild(e.chip);
      }
      e.chip.className = "mp na chip";
      e.chip.textContent = e.mark.text;
      e.chip.setAttribute("aria-label", e.mark.label);
      e.chip.title = e.mark.label;
    }
  }

  private draw(e: Entry, zoom: number): void {
    const m = e.shown;
    e.btn.setAttribute("aria-label", m.label);
    e.btn.title = m.label;
    if (m.kind === "circle") {
      e.btn.className = "mp cc";
      e.btn.style.width = e.btn.style.height = `${m.size}px`;
      e.btn.replaceChildren(el("b", "", m.text), el("small", "", m.sub));
    } else if (m.kind === "bubble") {
      e.btn.className = "mp na";
      e.btn.replaceChildren(document.createTextNode(m.text));
    } else {
      e.btn.className = `mp tg ${m.verdict}${m.rough ? " rough" : ""}`;
      e.btn.style.setProperty("--nm", `${nameMax(zoom)}px`);
      const nodes: Node[] = [logoSquare(m.logoKey, m.name, m.hasLogo), el("b", "sc", m.text)];
      if (m.name) nodes.push(el("span", "c", m.name));
      if (m.sub) nodes.push(el("span", "x", m.sub));
      e.btn.replaceChildren(...nodes);
    }
  }

  private wire(e: Entry, btn: HTMLButtonElement = e.btn): void {
    const stop = (ev: Event) => ev.stopPropagation();
    btn.addEventListener("pointerdown", stop);
    btn.addEventListener("dblclick", stop);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.opts.handlers.onMark(e.shown);
    });
    btn.addEventListener("mouseenter", () => this.opts.handlers.onHover(e.shown.ids.length ? e.shown.ids : null));
    btn.addEventListener("mouseleave", () => this.opts.handlers.onHover(null));
  }

  setSelected(id: number | null, drawer: boolean): void {
    this.selected = id;
    this.drawer = drawer;
    this.highlight();
  }

  setHover(ids: number[] | null): void {
    this.hover = new Set(ids ?? []);
    this.highlight();
  }

  /** Mark the tags of the selected and hovered postings. */
  private highlight(): void {
    for (const e of this.entries.values()) {
      const has = (id: number) => e.shown.ids.includes(id);
      const hov = [...this.hover].some(has);
      const sel = this.selected !== null && has(this.selected);
      e.btn.classList.toggle("hov", hov);
      e.btn.classList.toggle("sel", sel);
      e.chip?.classList.toggle("hov", hov);
      e.chip?.classList.toggle("sel", sel);
      e.el.style.zIndex = String(sel ? 1000 : hov ? 900 : e.mark.verdict === "none" ? 1 : 10);
    }
  }

  zoom(): number {
    return this.map.getZoom();
  }

  box(): Box {
    const b = this.map.getBounds();
    return clampBox({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
  }

  resize(): void {
    this.map.resize();
  }

  zoomIn(): void {
    this.map.zoomIn(undefined, { userAction: true });
  }
  zoomOut(): void {
    this.map.zoomOut(undefined, { userAction: true });
  }

  private pad(drawer: boolean): MapLibre.PaddingOptions {
    return { top: 50, bottom: 60, left: 40, right: drawer && window.innerWidth > 720 ? 500 : 50 };
  }

  /** Frame a box. */
  fit(b: Bounds, animate: boolean): void {
    const cam = this.map.cameraForBounds(b, { padding: this.pad(this.drawer), maxZoom: 16 });
    if (!cam || !cam.center) return;
    const o = { center: cam.center, zoom: cam.zoom ?? 4, duration: animate ? ms(800) : 0 };
    if (animate) this.map.easeTo(o);
    else this.map.jumpTo(o);
  }

  /** Fly to a point at a zoom (a city's circle was clicked), keeping it clear of the drawer. */
  flyTo(lat: number, lng: number, zoom: number): void {
    const side = this.drawer && window.innerWidth > 720 ? -240 : 0;
    this.map.flyTo({ center: [lng, lat], zoom, offset: [side, 0], duration: ms(900) });
  }

  destroy(): void {
    this.dead = true;
    for (const e of this.entries.values()) e.marker.remove();
    this.entries.clear();
    this.homeMarker?.remove();
    this.map.remove();
  }
}
