/* The imperative part of the map: MapLibre, the marks as markers, the ring, the camera.
   React (map-pane.tsx) owns the state; this class draws it. The library is passed in, so tests can hand it a fake. */
import type * as MapLibre from "maplibre-gl";
import type { MapInfo } from "./map-api.ts";
import { circlePolygon, clampBox, nameMax, placeTags, tagWidth, type Bounds, type Box, type Mark } from "./map-data.ts";
import { logoSquare } from "./logo-dom.ts";
import { offlineStyle, paperize, type Style } from "./map-style.ts";

export type Lib = typeof MapLibre;

export const ONLINE_STYLE = "https://tiles.openfreemap.org/styles/positron";
/** More circles and bubbles than this are not drawn: the biggest are, and zooming in shows the rest. */
const MAX_MARKS = 300;
/** Name tags are real page elements, so only this many are drawn at once (the best first); every job still has its dot, which is cheap. */
const MAX_TAGS = 250;
/** A tag stands this many pixels above its dot, so the dot stays in view. */
const TAG_LIFT = 8;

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

type Entry = { marker: MapLibre.Marker; el: HTMLElement; btn: HTMLButtonElement; mark: Mark; sig: string; /** The city bubble, shown in the row at the top edge because tags lie where it would be. */ chip?: HTMLButtonElement };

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
  /** Everything the page asked to draw: the tags are drawn only where they have room, but each has its dot. */
  private marks: Mark[] = [];
  private overKey: string | null = null;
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
    // A dot for every job (a tag stands over it where there is room). Cheap to draw even for thousands.
    m.addSource("dots", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    m.addLayer({
      id: "dots",
      type: "circle",
      source: "dots",
      paint: {
        "circle-radius": ["case", ["==", ["get", "k"], "none"], 4.5, 6.5],
        "circle-color": ["case", ["get", "approx"], "#ffffff", ["==", ["get", "k"], "strong"], "#2747e6", ["==", ["get", "k"], "maybe"], "#ffffff", "#9a9c95"],
        "circle-stroke-width": ["case", ["get", "approx"], 1.5, 2],
        "circle-stroke-color": ["case", ["==", ["get", "k"], "strong"], "#2747e6", ["==", ["get", "k"], "maybe"], "#b4601a", "#6b6e68"],
      },
    });
    m.addLayer({ id: "dots-hi", type: "circle", source: "dots", filter: ["in", ["get", "key"], ["literal", []]], paint: { "circle-radius": 11, "circle-color": "#ffffff", "circle-opacity": 0, "circle-stroke-width": 2.5, "circle-stroke-color": "#1a1a18" } });
    const markOf = (e: { features?: { properties?: Record<string, unknown> }[] }): Mark | undefined => {
      const key = e.features?.[0]?.properties?.["key"];
      return this.marks.find((x) => x.key === key);
    };
    m.on("click", "dots", (e) => {
      const mark = markOf(e);
      if (mark) this.opts.handlers.onMark(mark);
    });
    m.on("mousemove", "dots", (e) => {
      const mark = markOf(e);
      m.getCanvas().style.cursor = "pointer";
      if ((mark?.key ?? null) === this.overKey) return;
      this.overKey = mark?.key ?? null;
      this.opts.handlers.onHover(mark && mark.ids.length ? mark.ids : null);
    });
    m.on("mouseleave", "dots", () => {
      m.getCanvas().style.cursor = "";
      this.overKey = null;
      this.opts.handlers.onHover(null);
    });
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

  /** The marks to draw. The dots are set at once; the circles, bubbles and the tags that have room are made page elements in `arrange`. */
  setMarks(marks: Mark[]): void {
    if (this.dead) return;
    this.marks = marks;
    const features = marks
      .filter((m) => m.kind === "tag")
      .map((m) => ({ type: "Feature" as const, properties: { key: m.key, k: m.verdict, approx: m.approx }, geometry: { type: "Point" as const, coordinates: [m.lng, m.lat] } }));
    (this.map.getSource("dots") as MapLibre.GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
    this.arrange();
  }

  /** A page element for a mark: made once, moved when the mark changes. */
  private entryFor(mark: Mark): Entry {
    let e = this.entries.get(mark.key);
    if (!e) {
      const wrap = el("div", "mp-wrap");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1; // the list is the way to every posting; the marks are for the eye and the mouse
      wrap.appendChild(btn);
      const marker = new this.lib.Marker({ element: wrap, anchor: mark.kind === "circle" ? "center" : "bottom", ...(mark.kind === "tag" ? { offset: [0, -TAG_LIFT] as [number, number] } : {}) }).setLngLat([mark.lng, mark.lat]).addTo(this.map);
      e = { marker, el: wrap, btn, mark, sig: "" };
      this.entries.set(mark.key, e);
      this.wire(e);
    }
    e.mark = mark;
    return e;
  }

  /**
   * Decide what has room. Tags go best score first (`placeTags`); one that would overlap a tag already placed stays a dot, until the person
   * zooms in. The dashed "City · N without address" bubble would sit on the tags in a dense centre: when a tag is where the bubble
   * would be, the bubble leaves the map and stands as a chip in a row at the top edge. Tags are never covered.
   */
  private arrange(): void {
    if (this.dead) return;
    const zoom = this.map.getZoom();
    const tagMarks = this.marks.filter((m) => m.kind === "tag");
    const spots = tagMarks.map((m) => {
      const p = this.map.project([m.lng, m.lat]);
      return { key: m.key, x: p.x, y: p.y - TAG_LIFT, w: tagWidth(m, zoom), h: TAG_H, rank: m.rank };
    });
    const room = placeTags(spots, MAX_TAGS);
    const wanted = [...this.marks.filter((m) => m.kind !== "tag").slice(0, MAX_MARKS), ...tagMarks.filter((m) => room.has(m.key))];
    const keep = new Set(wanted.map((m) => m.key));
    for (const [key, e] of this.entries) {
      if (keep.has(key)) continue;
      e.marker.remove();
      e.chip?.remove();
      this.entries.delete(key);
    }
    for (const m of wanted) {
      const e = this.entryFor(m);
      const sig = `${m.kind}|${m.verdict}|${m.text}|${m.sub}|${m.size}|${m.more}|${m.approx}|${m.label}|${m.name}|${m.logoKey}|${m.hasLogo}|${nameMax(zoom)}`;
      if (e.sig !== sig) {
        e.sig = sig;
        this.draw(e, zoom);
      }
    }
    const tags = spots.filter((s) => room.has(s.key)).map((s) => ({ x: s.x, y: s.y + TAG_LIFT }));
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
    this.highlight();
  }

  private draw(e: Entry, zoom: number): void {
    const m = e.mark;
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
      e.btn.className = `mp tg ${m.verdict}${m.approx ? " approx" : ""}`;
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
      this.opts.handlers.onMark(e.mark);
    });
    btn.addEventListener("mouseenter", () => this.opts.handlers.onHover(e.mark.ids.length ? e.mark.ids : null));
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

  /** Mark the tags and the dots of the selected and hovered postings. */
  private highlight(): void {
    const has = (m: Mark, id: number) => m.ids.includes(id);
    for (const e of this.entries.values()) {
      const hov = [...this.hover].some((id) => has(e.mark, id));
      const sel = this.selected !== null && has(e.mark, this.selected);
      e.btn.classList.toggle("hov", hov);
      e.btn.classList.toggle("sel", sel);
      e.chip?.classList.toggle("hov", hov);
      e.chip?.classList.toggle("sel", sel);
      e.el.style.zIndex = String(sel ? 1000 : hov ? 900 : e.mark.verdict === "none" ? 1 : 10);
    }
    // A job with no tag (no room yet) is found by the ring round its dot.
    const keys = this.marks.filter((m) => m.kind === "tag" && ((this.selected !== null && has(m, this.selected)) || [...this.hover].some((id) => has(m, id)))).map((m) => m.key);
    if (this.map.getLayer("dots-hi")) this.map.setFilter("dots-hi", ["in", ["get", "key"], ["literal", keys]]);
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
