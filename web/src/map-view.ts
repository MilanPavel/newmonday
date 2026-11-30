/* The imperative part of the map: MapLibre, the pins as markers over a clustering GeoJSON source, the ring, the camera.
   React (map-pane.tsx) owns the state; this class draws it. The library is passed in, so tests can hand it a fake. */
import type * as MapLibre from "maplibre-gl";
import type { Scope } from "./api.ts";
import type { MapInfo } from "./map-api.ts";
import { circlePolygon, NAME_ZOOM, pinFeatures, pinsBounds, scopeBounds, scopeForSpan, type Box, type Pin } from "./map-data.ts";
import { offlineStyle, paperize, type Style } from "./map-style.ts";

export type Lib = typeof MapLibre;

export const ONLINE_STYLE = "https://tiles.openfreemap.org/styles/positron";
const SOURCE = "jobs";
const MAX_MARKERS = 220;

export type Handlers = {
  /** A pin was clicked (one office, one city, or one job). */
  onPin: (pin: Pin) => void;
  /** The pins under the pointer, or null. Clusters tell the list too, once their members are known. */
  onHover: (ids: number[] | null) => void;
  /** The map stopped moving: how far it is zoomed and what it shows. */
  onView: (v: { zoom: number; box: Box }) => void;
  /** The person zoomed out by hand and the view is wider than the scope: the scope grows to match. */
  onScope: (s: Scope) => void;
  /** The basemap's tiles do not arrive; the pins still work. */
  onTiles: () => void;
};

export type Options = { info: MapInfo; handlers: Handlers; style?: Style; fetchStyle?: typeof fetch };

type Feature = { geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> | null };
type Entry = { marker: MapLibre.Marker; el: HTMLElement; btn: HTMLButtonElement; sig: string; id: string; coords: [number, number]; cluster: boolean; key: string; best: number };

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
  private pins = new Map<string, Pin>();
  private idToKey = new Map<number, string>();
  private home: MapInfo["home"];
  private homeMarker: MapLibre.Marker | null = null;
  private selected: number | null = null;
  private hover = new Set<number>();
  private drawer = false;
  private raf = 0;
  private lastSync = 0;
  private tileErrors = 0;
  private dead = false;
  private hoverToken = 0;
  private ready: Promise<void>;
  private zoomBefore = 0;
  private scope: Scope = "europe";

  constructor(
    private lib: Lib,
    container: HTMLElement,
    style: Style,
    private opts: Options,
  ) {
    this.home = opts.info.home;
    const start = scopeBounds("europe", this.home);
    this.map = new lib.Map({
      container,
      style: style as unknown as MapLibre.StyleSpecification,
      bounds: start,
      fitBoundsOptions: { padding: 40 },
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      maxZoom: 18,
      minZoom: 1,
      renderWorldCopies: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.ready = new Promise((resolve) => this.map.once("style.load", () => (this.addLayers(), resolve())));
    this.map.on("moveend", () => this.moved());
    this.map.on("zoomstart", () => (this.zoomBefore = this.map.getZoom()));
    this.map.on("zoomend", (e: { originalEvent?: unknown; userAction?: boolean }) => this.zoomed(!!(e.originalEvent || e.userAction)));
    this.map.on("move", () => this.soon());
    this.map.on("sourcedata", (e: { sourceId?: string; isSourceLoaded?: boolean }) => {
      if (e.sourceId === SOURCE && e.isSourceLoaded) this.sync();
    });
    this.map.on("error", (e: { sourceId?: string; error?: unknown }) => {
      // A tile or the style's sprite that did not come: the pins stay, and the pane says the tiles are missing.
      if (e.sourceId === SOURCE) return;
      if (++this.tileErrors === 4) opts.handlers.onTiles();
    });
  }

  /** Resolves when the style is in and the pin layers exist. */
  whenReady(): Promise<void> {
    return this.ready;
  }

  private addLayers(): void {
    const m = this.map;
    if (this.dead) return;
    m.addSource("ring", { type: "geojson", data: this.ringData() });
    m.addLayer({ id: "ring-fill", type: "fill", source: "ring", paint: { "fill-color": "#2747e6", "fill-opacity": 0.05 } });
    m.addLayer({ id: "ring-line", type: "line", source: "ring", paint: { "line-color": "#2747e6", "line-width": 1.2, "line-dasharray": [3, 2] } });
    m.addSource(SOURCE, {
      type: "geojson",
      data: pinFeatures([]) as never,
      cluster: true,
      clusterRadius: 44,
      clusterMaxZoom: 14,
      clusterProperties: { jobs: ["+", ["get", "n"]], best: ["max", ["get", "best"]] },
    });
    // The dot at the foot of each pin or cluster; the labels are markers above them.
    m.addLayer({ id: "jobs-cluster", type: "circle", source: SOURCE, filter: ["has", "point_count"], paint: { "circle-radius": 3.6, "circle-color": "#111311", "circle-stroke-color": "#f6f6f3", "circle-stroke-width": 1.2 } });
    m.addLayer({
      id: "jobs-pin",
      type: "circle",
      source: SOURCE,
      filter: ["!", ["has", "point_count"]],
      paint: { "circle-radius": 3.4, "circle-color": ["match", ["get", "verdict"], "strong", "#2747e6", "maybe", "#b45309", "#666962"], "circle-stroke-color": "#f6f6f3", "circle-stroke-width": 1.2 },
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

  /** The pins to draw. Clustering happens in the source; the markers follow it. */
  async setPins(pins: Pin[]): Promise<void> {
    await this.ready;
    if (this.dead) return;
    this.pins = new Map(pins.map((p) => [p.key, p]));
    this.idToKey = new Map(pins.flatMap((p) => p.rows.map((r) => [r.posting, p.key] as const)));
    (this.map.getSource(SOURCE) as MapLibre.GeoJSONSource).setData(pinFeatures(pins) as never);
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

  setScope(scope: Scope): void {
    this.scope = scope;
  }

  zoom(): number {
    return this.map.getZoom();
  }

  box(): Box {
    const b = this.map.getBounds();
    return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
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
    return { top: 70, bottom: 90, left: 50, right: drawer && window.innerWidth > 720 ? 530 : 60 };
  }

  /** Frame a scope: the radius around home, the country, Europe, the world. */
  fitScope(scope: Scope, animate: boolean): void {
    const cam = this.map.cameraForBounds(scopeBounds(scope, this.home), { padding: this.pad(this.drawer), maxZoom: 16 });
    if (!cam || !cam.center) return;
    const o = { center: cam.center, zoom: cam.zoom ?? 4, duration: animate ? ms(800) : 0 };
    if (animate) this.map.easeTo(o);
    else this.map.jumpTo(o);
  }

  /** Frame the pins of the current scope (street level when they are close together). False when there is no pin to frame. */
  fitPins(pins: Pin[], animate: boolean): boolean {
    const b = pinsBounds(pins);
    if (!b) return false;
    // Clear of the legend above and the trays below: a pin framed here is never under them.
    const cam = this.map.cameraForBounds(b, { padding: { ...this.pad(this.drawer), top: 76, bottom: 112 }, maxZoom: 16 });
    if (!cam || !cam.center) return false;
    const o = { center: cam.center, zoom: cam.zoom ?? 4, duration: animate ? ms(800) : 0 };
    if (animate) this.map.easeTo(o);
    else this.map.jumpTo(o);
    return true;
  }

  /** Open on a point, as the Places tab asks. */
  jumpToPoint(lat: number, lon: number, zoom: number): void {
    this.map.jumpTo({ center: [lon, lat], zoom });
  }

  /** Fly to a pin, keeping it clear of the drawer. Never zooms out of where the person already is. */
  flyToPin(pin: Pin): void {
    const target = pin.kind === "place" ? 15.5 : 11;
    const side = this.drawer && window.innerWidth > 720 ? -240 : 0;
    this.map.flyTo({ center: [pin.lon, pin.lat], zoom: Math.max(this.map.getZoom(), target), offset: [side, 0], duration: ms(1100) });
  }

  /** Frame some pins (a cluster's leaves). */
  private fitPoints(points: [number, number][]): void {
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    const b: [[number, number], [number, number]] = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
    if (Math.abs(b[1][0] - b[0][0]) < 1e-4 && Math.abs(b[1][1] - b[0][1]) < 1e-4) {
      this.map.easeTo({ center: b[0], zoom: this.map.getZoom() + 2, duration: ms(700) });
      return;
    }
    const cam = this.map.cameraForBounds(b, { padding: this.pad(this.drawer), maxZoom: 17 });
    if (cam?.center) this.map.easeTo({ center: cam.center, zoom: cam.zoom ?? this.map.getZoom() + 1, duration: ms(900) });
  }

  private zoomed(user: boolean): void {
    if (!user || this.map.getZoom() >= this.zoomBefore) return;
    const w = this.map.getContainer().clientWidth - (this.drawer && window.innerWidth > 720 ? 480 : 0);
    const span = this.map.unproject([Math.max(1, w), 0]).lng - this.map.unproject([0, 0]).lng;
    const next = scopeForSpan(this.scope, span, this.home);
    if (next !== this.scope) this.opts.handlers.onScope(next);
  }

  private moved(): void {
    this.sync();
    this.opts.handlers.onView({ zoom: this.map.getZoom(), box: this.box() });
  }

  private soon(): void {
    if (this.raf) return;
    const wait = Math.max(0, 160 - (performance.now() - this.lastSync));
    this.raf = window.setTimeout(() => {
      this.raf = 0;
      this.sync();
    }, wait);
  }

  /** Put a marker on every pin or cluster the source renders in view; take away those that left. */
  sync(): void {
    if (this.dead || !this.map.getLayer("jobs-pin")) return;
    this.lastSync = performance.now();
    const found = this.map.queryRenderedFeatures({ layers: ["jobs-cluster", "jobs-pin"] }) as unknown as Feature[];
    const want = new Map<string, Feature>();
    for (const f of found) {
      const p = f.properties ?? {};
      const id = p["cluster"] ? `k${String(p["cluster_id"])}` : `p${String(p["key"])}`;
      if (!want.has(id)) want.set(id, f);
    }
    const ranked = [...want.entries()].sort((a, b) => Number(b[1].properties?.["best"] ?? 0) - Number(a[1].properties?.["best"] ?? 0)).slice(0, MAX_MARKERS);
    const keep = new Set(ranked.map(([id]) => id));
    for (const [id, e] of this.entries) {
      if (keep.has(id)) continue;
      e.marker.remove();
      this.entries.delete(id);
    }
    const z = this.map.getZoom();
    for (const [id, f] of ranked) {
      const props = f.properties ?? {};
      const cluster = !!props["cluster"];
      const coords = f.geometry.coordinates as [number, number];
      const pin = cluster ? undefined : this.pins.get(String(props["key"]));
      if (!cluster && !pin) continue;
      const desc = cluster ? this.clusterDesc(props) : this.pinDesc(pin!, z);
      let e = this.entries.get(id);
      if (!e) {
        const wrap = el("div", "mp-wrap");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.tabIndex = -1; // the list is the way to every match; the pins are for the eye and the mouse
        wrap.appendChild(btn);
        const marker = new this.lib.Marker({ element: wrap, anchor: "bottom" }).setLngLat(coords).addTo(this.map);
        e = { marker, el: wrap, btn, sig: "", id, coords, cluster, key: String(props["key"] ?? ""), best: Number(props["best"] ?? 0) };
        this.entries.set(id, e);
        this.wire(e, props);
      }
      e.best = Number(props["best"] ?? 0);
      if (e.sig !== desc.sig) {
        e.sig = desc.sig;
        e.btn.className = desc.cls;
        e.btn.replaceChildren(...desc.nodes);
        e.btn.setAttribute("aria-label", desc.label);
      }
      if (e.coords[0] !== coords[0] || e.coords[1] !== coords[1]) {
        e.coords = coords;
        e.marker.setLngLat(coords);
      }
    }
    this.highlight();
  }

  private clusterDesc(p: Record<string, unknown>) {
    const jobs = Number(p["jobs"] ?? p["point_count"] ?? 0);
    const best = Number(p["best"] ?? 0);
    const nodes = [document.createTextNode(`${jobs} jobs`), el("span", "x", `best ${best}`)];
    return { sig: `k|${jobs}|${best}`, cls: "mp cl", nodes, label: `${jobs} jobs here, best ${best}. Zoom in.` };
  }

  private pinDesc(pin: Pin, z: number) {
    const n = pin.rows.length;
    const nodes: Node[] = [];
    const named = z >= NAME_ZOOM;
    if (pin.kind === "city") {
      nodes.push(el("b", "", String(pin.best)));
      if (n > 1) nodes.push(el("span", "x", `×${n}`));
      nodes.push(el("span", "c", z >= 9 ? pin.label : "no address"));
    } else {
      nodes.push(document.createTextNode(String(pin.best)));
      if (n > 1) nodes.push(el("span", "x", `×${n}`));
      if (named && pin.company) nodes.push(el("span", "c", pin.company));
    }
    const text = n === 1 ? `${pin.rows[0]!.title}, ${pin.rows[0]!.company}` : `${n} jobs at ${pin.label}`;
    return { sig: `p|${pin.key}|${pin.best}|${n}|${pin.verdict}|${z >= 9}|${named}|${pin.company ?? ""}`, cls: `mp ${pin.kind === "city" ? "city " : ""}${pin.verdict}`, nodes, label: `${pin.best}: ${text}` };
  }

  private wire(e: Entry, props: Record<string, unknown>): void {
    const stop = (ev: Event) => ev.stopPropagation();
    e.btn.addEventListener("pointerdown", stop);
    e.btn.addEventListener("dblclick", stop);
    e.btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (e.cluster) void this.openCluster(Number(props["cluster_id"]));
      else {
        const pin = this.pins.get(e.key);
        if (pin) this.opts.handlers.onPin(pin);
      }
    });
    e.btn.addEventListener("mouseenter", () => {
      if (!e.cluster) {
        const pin = this.pins.get(e.key);
        this.opts.handlers.onHover(pin ? pin.rows.map((r) => r.posting) : null);
      } else void this.hoverCluster(Number(props["cluster_id"]));
    });
    e.btn.addEventListener("mouseleave", () => {
      this.hoverToken++;
      this.opts.handlers.onHover(null);
    });
  }

  private async leaves(clusterId: number): Promise<Feature[]> {
    const src = this.map.getSource(SOURCE) as MapLibre.GeoJSONSource;
    return (await src.getClusterLeaves(clusterId, 400, 0)) as unknown as Feature[];
  }

  private async openCluster(clusterId: number): Promise<void> {
    try {
      const leaves = await this.leaves(clusterId);
      this.fitPoints(leaves.map((f) => f.geometry.coordinates as [number, number]));
    } catch {
      // the source changed under the click; the next click works
    }
  }

  private async hoverCluster(clusterId: number): Promise<void> {
    const token = ++this.hoverToken;
    try {
      const leaves = await this.leaves(clusterId);
      if (token !== this.hoverToken) return;
      const ids = leaves.flatMap((f) => this.pins.get(String(f.properties?.["key"]))?.rows.map((r) => r.posting) ?? []);
      this.opts.handlers.onHover(ids);
    } catch {
      // nothing to say about a cluster that moved
    }
  }

  /** Mark the pins of the selected and hovered matches; one inside a cluster marks the cluster that holds it. */
  private highlight(): void {
    const hov = new Set<string>();
    const sel = new Set<string>();
    const mark = (id: number, into: Set<string>) => {
      const key = this.idToKey.get(id);
      if (!key) return;
      const direct = [...this.entries.values()].find((e) => !e.cluster && e.key === key);
      if (direct) return void into.add(direct.id);
      const pin = this.pins.get(key);
      if (!pin) return;
      const at = this.map.project([pin.lon, pin.lat]);
      let best: Entry | null = null;
      let bd = 110;
      for (const e of this.entries.values()) {
        if (!e.cluster) continue;
        const p = this.map.project(e.coords);
        const d = Math.hypot(p.x - at.x, p.y - at.y);
        if (d < bd) [best, bd] = [e, d];
      }
      if (best) into.add(best.id);
    };
    for (const id of this.hover) mark(id, hov);
    if (this.selected !== null) mark(this.selected, sel);
    for (const e of this.entries.values()) {
      e.btn.classList.toggle("hov", hov.has(e.id));
      e.btn.classList.toggle("sel", sel.has(e.id));
      e.el.style.zIndex = String(sel.has(e.id) ? 1000 : hov.has(e.id) ? 900 : e.best);
    }
  }

  destroy(): void {
    this.dead = true;
    window.clearTimeout(this.raf);
    for (const e of this.entries.values()) e.marker.remove();
    this.entries.clear();
    this.homeMarker?.remove();
    this.map.remove();
  }
}
