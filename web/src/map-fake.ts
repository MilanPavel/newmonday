/* A stand-in for maplibre-gl in tests (jsdom has no WebGL). It records what the page hands the map and lets a test fire the map's events. */
const Dict = globalThis.Map; // this module exports a `Map` of its own
type Cb = (e?: Record<string, unknown>) => void;
type Src = { spec: Record<string, unknown>; data: unknown; setData: (d: unknown) => void };

export const state = {
  /** The newest map built. */
  map: null as FakeMap | null,
  /** Make the next map fail to start, as a browser without WebGL does. */
  fail: null as string | null,
  protocols: [] as string[],
  markers: [] as FakeMarker[],
  workerUrl: "",
  /** What the map says is in view; tests set it. */
  zoom: 4,
  /** Pixels a degree: tags closer than a tag's width merge, so a test that opens one tag spreads the map out first. */
  scale: 1000,
  /** The box the map says it shows: Gent and its surroundings. */
  box: { west: 3.6, south: 50.98, east: 3.85, north: 51.12 },
};

export class FakeMap {
  handlers = new Dict<string, Cb[]>();
  sources = new Dict<string, Src>();
  layers: Record<string, unknown>[] = [];
  calls: string[] = [];
  camera: Record<string, unknown>[] = [];
  zoom = state.zoom;
  removed = false;
  touchZoomRotate = { disableRotation: () => undefined };
  constructor(public opts: Record<string, unknown>) {
    if (state.fail) throw new Error(state.fail);
    state.map = this;
    queueMicrotask(() => this.fire("style.load"));
  }
  /** `on("click", cb)` or, like the real one, `on("click", "layer", cb)`: a layer's events are kept under "click:layer". */
  on(ev: string, a: string | Cb, b?: Cb) {
    const [name, cb] = typeof a === "string" ? [`${ev}:${a}`, b as Cb] : [ev, a];
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), cb]);
    return this;
  }
  once(ev: string, cb: Cb) {
    const wrap: Cb = (e) => {
      this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((h) => h !== wrap));
      cb(e);
    };
    return this.on(ev, wrap);
  }
  fire(ev: string, e: Record<string, unknown> = {}) {
    for (const h of this.handlers.get(ev) ?? []) h(e);
  }
  addSource(id: string, spec: Record<string, unknown>) {
    const src: Src = { spec, data: spec["data"], setData: (d) => (src.data = d) };
    this.sources.set(id, src);
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  addLayer(l: Record<string, unknown>) {
    this.layers.push(l);
  }
  filters: Record<string, unknown> = {};
  setFilter(id: string, f: unknown) {
    this.filters[id] = f;
  }
  getCanvas() {
    return { style: {} as Record<string, string> };
  }
  getLayer(id: string) {
    return this.layers.find((l) => l["id"] === id);
  }
  getZoom() {
    return this.zoom;
  }
  getBounds() {
    const b = state.box;
    return { getWest: () => b.west, getSouth: () => b.south, getEast: () => b.east, getNorth: () => b.north };
  }
  getContainer() {
    return { clientWidth: 1000 };
  }
  cameraForBounds(b: unknown, o: unknown) {
    this.calls.push(`cameraForBounds ${JSON.stringify(b)}`);
    void o;
    return { center: [15, 50], zoom: 6 };
  }
  easeTo(o: Record<string, unknown>) {
    this.camera.push({ ease: o });
  }
  jumpTo(o: Record<string, unknown>) {
    this.camera.push({ jump: o });
  }
  flyTo(o: Record<string, unknown>) {
    this.camera.push({ fly: o });
  }
  zoomIn(o?: unknown, e?: unknown) {
    this.calls.push("zoomIn");
    void o;
    void e;
  }
  zoomOut(o?: unknown, e?: unknown) {
    this.calls.push("zoomOut");
    void o;
    void e;
  }
  /** A flat map: 1000 px a degree, so two points in one place are at one pixel and a tenth of a degree is far apart. */
  project(ll: [number, number]) {
    return { x: ll[0] * state.scale, y: -ll[1] * state.scale };
  }
  unproject(p: [number, number]) {
    return { lng: p[0] / 10, lat: 50 };
  }
  resize() {
    this.calls.push("resize");
  }
  remove() {
    this.removed = true;
  }
}

export class FakeMarker {
  at: [number, number] | null = null;
  on = false;
  constructor(public opts: { element: HTMLElement; anchor?: string }) {
    state.markers.push(this);
  }
  setLngLat(ll: [number, number]) {
    this.at = ll;
    return this;
  }
  addTo(map: FakeMap) {
    this.on = true;
    // like the real one, the element lands in the map's container
    void map;
    document.body.appendChild(this.opts.element);
    return this;
  }
  remove() {
    this.on = false;
    this.opts.element.remove();
  }
}

export const Map = FakeMap;
export const Marker = FakeMarker;
export const addProtocol = (name: string) => void state.protocols.push(name);
export const setWorkerUrl = (u: string) => void (state.workerUrl = u);
