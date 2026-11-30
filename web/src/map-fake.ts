/* A stand-in for maplibre-gl in tests (jsdom has no WebGL). It records what the page hands the map and lets a test fire the map's events. */
const Dict = globalThis.Map; // this module exports a `Map` of its own
type Cb = (e?: Record<string, unknown>) => void;
type Src = { spec: Record<string, unknown>; data: unknown; setData: (d: unknown) => void; getClusterLeaves: (id: number, limit: number, offset: number) => Promise<unknown[]> };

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
  rendered: null as null | (() => unknown[]),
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
  on(ev: string, cb: Cb) {
    this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), cb]);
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
    const src: Src = { spec, data: spec["data"], setData: (d) => (src.data = d), getClusterLeaves: async () => [] };
    this.sources.set(id, src);
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  addLayer(l: Record<string, unknown>) {
    this.layers.push(l);
  }
  getLayer(id: string) {
    return this.layers.find((l) => l["id"] === id);
  }
  /** The features a test wants "rendered": by default one point per pin of the source. */
  queryRenderedFeatures() {
    if (state.rendered) return state.rendered();
    const d = this.sources.get("jobs")?.data as { features: unknown[] } | undefined;
    return d?.features ?? [];
  }
  getZoom() {
    return this.zoom;
  }
  getBounds() {
    return { getWest: () => 14, getSouth: () => 49.9, getEast: () => 14.9, getNorth: () => 50.3 };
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
  project() {
    return { x: 100, y: 100 };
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
