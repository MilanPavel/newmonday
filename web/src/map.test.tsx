import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import type { MatchRow } from "./api.ts";
import { mapTilesText, type MapInfo } from "./map-api.ts";
import { circlePolygon, CITY_ZOOM, onTheMap, placePins, pinsBounds, pointOf, scopeBounds, scopeForSpan } from "./map-data.ts";
import { state } from "./map-fake.ts";
import { offlineStyle, paperize, type Style } from "./map-style.ts";
import { row, serve, type Fake } from "./test-server.ts";

const HOME: NonNullable<MapInfo["home"]> = { lat: 50.85, lon: 4.35, radiusKm: 30, countryBounds: [2.5, 49.5, 6.4, 51.5] };
const ONLINE: MapInfo = { tiles: "online", file: null, bytes: null, home: HOME };

const place = (posting: number, o: Partial<MatchRow>): MatchRow => row(posting, { company: `Co ${posting}`, ...o });
const at = (posting: number, lat: number, lon: number, o: Partial<MatchRow> = {}) => place(posting, { lat, lon, placeHow: "address", cityLat: lat, cityLon: lon, ...o });
const cityOnly = (posting: number, o: Partial<MatchRow> = {}) => place(posting, { placeHow: "city", cityLat: 50.8503, cityLon: 4.3517, place: "Brussels, BE", ...o });

describe("where a match is drawn", () => {
  test("an address or an office is a point of its own, a city is only its city, nothing is nowhere", () => {
    expect(pointOf(at(1, 50.1, 14.4))).toEqual({ kind: "place", lat: 50.1, lon: 14.4 });
    expect(pointOf(at(1, 50.1, 14.4, { placeHow: "office" }))).toEqual({ kind: "place", lat: 50.1, lon: 14.4 });
    expect(pointOf(cityOnly(2))).toEqual({ kind: "city", lat: 50.8503, lon: 4.3517 });
    expect(pointOf(row(3))).toBeNull();
    // an address without coordinates falls back to its city, and never to a made-up point
    expect(pointOf(place(4, { placeHow: "address", lat: null, lon: null, cityLat: 51, cityLon: 5 }))).toEqual({ kind: "city", lat: 51, lon: 5 });
    expect(pointOf(place(5, { placeHow: "address", lat: null, lon: null }))).toBeNull();
  });

  test("jobs at one office are one pin: the best score, the count and the company", () => {
    const { pins, unplaced } = placePins([at(1, 50.1, 14.4, { score: 70, company: "Corvid", office: "Karlin 34" }), at(2, 50.1, 14.4, { score: 88, company: "Corvid", office: "Karlin 34" }), at(3, 50.2, 14.5, { score: 60 }), cityOnly(4, { score: 75 }), row(5, { score: 30 })]);
    expect(unplaced.map((m) => m.posting)).toEqual([5]);
    const office = pins.find((p) => p.rows.length === 2)!;
    expect(office).toMatchObject({ kind: "place", best: 88, company: "Corvid", label: "Karlin 34", verdict: "strong" });
    expect(office.rows.map((r) => r.posting)).toEqual([2, 1]);
    expect(pins.map((p) => p.best)).toEqual([88, 75, 60]);
    expect(pins.find((p) => p.kind === "city")!.label).toBe("Brussels, no address");
  });

  test("two companies at one address share a pin without naming one", () => {
    const { pins } = placePins([at(1, 50, 14, { company: "A" }), at(2, 50, 14, { company: "B" })]);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.company).toBeNull();
  });

  test("from city zoom on, no-address jobs leave the map for the tray, while the view is on their city", () => {
    const { pins } = placePins([at(1, 50.85, 4.35), cityOnly(2), cityOnly(3, { score: 50 })]);
    const near = { west: 4.3, south: 50.8, east: 4.4, north: 50.9 };
    const far = { west: 14, south: 50, east: 14.1, north: 50.1 };
    expect(onTheMap(pins, CITY_ZOOM - 1, near).shown).toHaveLength(2);
    expect(onTheMap(pins, CITY_ZOOM - 1, near).tray).toEqual([]);
    const city = onTheMap(pins, CITY_ZOOM, near);
    expect(city.shown.map((p) => p.kind)).toEqual(["place"]);
    expect(city.tray.map((m) => m.posting)).toEqual([2, 3]);
    expect(onTheMap(pins, CITY_ZOOM, far).tray).toEqual([]);
  });

  test("several jobs of one company at one office are one pin; companies with only a city are one pin for the city", () => {
    const { pins } = placePins([at(1, 50.0863, 14.4264, { company: "Quillbrook", office: "HQ" }), at(2, 50.0863, 14.4264, { company: "Quillbrook", office: "HQ" }), at(3, 50.0863, 14.4264, { company: "Quillbrook", office: "HQ" }), cityOnly(4, { company: "A" }), cityOnly(5, { company: "B" }), cityOnly(6, { company: "C" })]);
    expect(pins.map((p) => `${p.kind}:${p.rows.length}`).sort()).toEqual(["city:3", "place:3"]);
    expect(pins.find((p) => p.kind === "place")!.company).toBe("Quillbrook");
    expect(pins.find((p) => p.kind === "city")!.company).toBeNull();
  });

  test("the box of the pins is the places when there are any, a few hundred metres for one, and none without pins", () => {
    expect(pinsBounds([])).toBeNull();
    const six = placePins([at(1, 50.0863, 14.4264), at(2, 50.0959, 14.4574), at(3, 50.0755, 14.4378), at(4, 50.09, 14.43), at(5, 50.08, 14.41), at(6, 50.1, 14.45), cityOnly(7, { cityLat: 49, cityLon: 16 })]).pins;
    const b = pinsBounds(six)!;
    expect(b[0][0]).toBeCloseTo(14.41, 5);
    expect(b[1][1]).toBeCloseTo(50.1, 5);
    const one = pinsBounds(placePins([at(1, 50.0863, 14.4264)]).pins)!;
    expect(one[1][0] - one[0][0]).toBeLessThan(0.02);
    expect(one[0][0]).toBeLessThan(14.4264);
    // a city only: the city's own pin
    expect(pinsBounds(placePins([cityOnly(1)]).pins)).not.toBeNull();
  });

  test("the ring is a circle of the radius around home", () => {
    const f = circlePolygon(HOME.lat, HOME.lon, 30);
    const ring = f.geometry.coordinates[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    const north = Math.max(...ring.map((p) => p[1]));
    expect((north - HOME.lat) * 111.2).toBeCloseTo(30, 0);
  });
});

describe("scope and zoom", () => {
  test("each scope frames its own box", () => {
    const near = scopeBounds("near", HOME);
    expect(near[0][0]).toBeLessThan(HOME.lon);
    expect(near[1][1] - HOME.lat).toBeCloseTo((30 / 111.2) * 1.2, 3);
    const country = scopeBounds("country", HOME);
    expect(country[0][0]).toBeLessThan(2.5);
    expect(country[1][1]).toBeGreaterThan(51.5);
    expect(scopeBounds("europe", HOME)[0]).toEqual([-10, 36]);
    expect(scopeBounds("anywhere", null)[1][0]).toBeGreaterThan(100);
    // without a home the near scope shows Europe, not a made-up place
    expect(scopeBounds("near", null)).toEqual(scopeBounds("europe", null));
  });

  test("zooming out widens the scope when the view is wider than it; the view of a scope keeps it", () => {
    expect(scopeForSpan("near", 1, HOME)).toBe("near");
    expect(scopeForSpan("near", 5, HOME)).toBe("country");
    expect(scopeForSpan("near", 30, HOME)).toBe("europe");
    expect(scopeForSpan("near", 120, HOME)).toBe("anywhere");
    expect(scopeForSpan("europe", 1, HOME)).toBe("europe");
    // never narrower than the scope the person picked
    expect(scopeForSpan("country", 0.2, HOME)).toBe("country");
  });
});

describe("the map's looks", () => {
  const style: Style = { version: 8, layers: [{ id: "background", type: "background", paint: { "background-color": "#fff" } }, { id: "water", type: "fill", paint: { "fill-color": "#00f" } }, { id: "label_city", type: "symbol", layout: { "text-field": "{name}" }, paint: { "text-color": "#000" } }] };
  test("positron's greys become paper, on a copy", () => {
    const out = paperize(style);
    expect(out.layers[0]!.paint!["background-color"]).toBe("#efefea");
    expect(out.layers[1]!.paint!["fill-color"]).toBe("#d5dbdc");
    expect(out.layers[2]!.paint!["text-color"]).toBe("#5d605a");
    expect(style.layers[0]!.paint!["background-color"]).toBe("#fff");
  });
  test("the offline style reads the file through pmtiles and has no text", () => {
    const o = offlineStyle("http://x/api/map/tiles.pmtiles");
    expect(JSON.stringify(o.sources)).toContain("pmtiles://http://x/api/map/tiles.pmtiles");
    expect(o.layers.some((l) => l.type === "symbol")).toBe(false);
    expect(o["glyphs"]).toBeUndefined();
  });
});

let fake: Fake;
let info: MapInfo | Error;
const POSITRON = { version: 8, glyphs: "https://x/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "rgb(242,243,240)" } }] };
const width = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });
const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };

beforeEach(() => {
  fake = serve();
  info = ONLINE;
  const base = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/map") return info instanceof Error ? Response.json({ error: "no" }, { status: 500 }) : Response.json(info);
      if (url.startsWith("https://tiles.openfreemap.org/styles/")) return Response.json(POSITRON);
      return base(input, init);
    }),
  );
  window.localStorage.clear();
  window.localStorage.setItem("newmonday-layout", "split");
  window.location.hash = "#today";
  width(1440);
  Object.assign(state, { map: null, fail: null, protocols: [], markers: [], workerUrl: "", zoom: 4, rendered: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.querySelectorAll(".mp-wrap, .mp-home").forEach((e) => e.remove());
});

const places = () => {
  fake.matches = [
    at(1, 50.8466, 4.3528, { title: "Senior Data Engineer", company: "Acme", office: "Rue Neuve 1", score: 91 }),
    at(2, 50.8466, 4.3528, { title: "Platform Engineer", company: "Acme", office: "Rue Neuve 1", score: 74, verdict: "strong" }),
    at(3, 50.8, 4.4, { title: "Analytics Engineer", company: "Fjord Labs", score: 55, verdict: "maybe" }),
    cityOnly(4, { title: "BI Developer", company: "Larch", score: 62, verdict: "maybe" }),
    row(5, { title: "Remote Engineer", company: "Birch", place: "Remote, Europe", score: 84, cls: "rok" }),
  ];
};
const open = async () => {
  render(<App />);
  await screen.findByRole("list", { name: /Matches/ });
  await waitFor(() => expect(state.map).not.toBeNull());
  await waitFor(() => expect(state.map!.sources.get("jobs")?.data).toBeTruthy());
  return state.map!;
};
const source = (m: NonNullable<typeof state.map>) => (m.sources.get("jobs")!.data as { features: { properties: Record<string, unknown> }[] }).features;
const settle = async (m: NonNullable<typeof state.map>, zoom?: number) => {
  if (zoom !== undefined) m.zoom = zoom;
  await act(async () => {
    m.fire("moveend");
    m.fire("sourcedata", { sourceId: "jobs", isSourceLoaded: true });
  });
};
const markers = () => [...document.querySelectorAll<HTMLButtonElement>(".mp")];

describe("the map on the Today page", () => {
  test("hands the map one clustering source: a pin for each office, city and place, the ring and the home", async () => {
    places();
    const m = await open();
    expect(m.sources.get("jobs")!.spec).toMatchObject({ type: "geojson", cluster: true });
    expect(m.sources.get("ring")).toBeTruthy();
    expect(m.layers.map((l) => l["id"])).toEqual(["ring-fill", "ring-line", "jobs-cluster", "jobs-pin"]);
    await waitFor(() => expect(source(m)).toHaveLength(3));
    const kinds = source(m).map((f) => `${f.properties["kind"]}:${f.properties["n"]}:${f.properties["best"]}`);
    expect(kinds.sort()).toEqual(["city:1:62", "place:1:55", "place:2:91"]);
    // the home is drawn from the server's own data
    expect(state.markers.some((k) => k.opts.element.className === "mp-home" && k.at?.[0] === HOME.lon && k.at?.[1] === HOME.lat)).toBe(true);
  });

  test("markers show the best score, ×N and the company, the dashed city pin, and several jobs as a cluster", async () => {
    places();
    const m = await open();
    await settle(m, 12);
    const labels = markers().map((b) => b.textContent);
    expect(labels).toContain("91×2Acme");
    expect(labels).toContain("55Fjord Labs");
    const city = markers().find((b) => b.classList.contains("city"))!;
    expect(city.textContent).toBe("62Brussels, no address");
    state.rendered = () => [{ geometry: { type: "Point", coordinates: [4.35, 50.85] }, properties: { cluster: true, cluster_id: 7, point_count: 4, jobs: 31, best: 88 } }];
    await settle(m);
    expect(markers().map((b) => b.textContent)).toEqual(["31 jobsbest 88"]);
    expect(markers()[0]!.classList.contains("cl")).toBe(true);
  });

  test("from city zoom on the no-address jobs leave the map for the tray; remote ones are in the tray all along", async () => {
    places();
    const m = await open();
    const remote = screen.getByRole("group", { name: "Remote or no place" });
    expect(within(remote).getByText("Birch")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "No address in the posting" })).toBeNull();
    // the view is centred on Brussels (the fake's box is not): move it there
    m.getBounds = () => ({ getWest: () => 4.3, getSouth: () => 50.8, getEast: () => 4.4, getNorth: () => 50.9 });
    await settle(m, CITY_ZOOM + 1);
    const tray = await screen.findByRole("group", { name: "No address in the posting" });
    expect(within(tray).getByText("Larch")).toBeTruthy();
    await waitFor(() => expect(source(m)).toHaveLength(2));
    expect(source(m).some((f) => f.properties["kind"] === "city")).toBe(false);
    // a tray button opens the match without moving the map
    const before = m.camera.length;
    fireEvent.click(within(tray).getByRole("button", { name: /Larch/ }));
    expect(await screen.findByRole("dialog", { name: /BI Developer, Larch/ })).toBeTruthy();
    expect(m.camera.length).toBe(before);
  });

  test("a pin with one job opens it in the drawer over the map and the row is selected; selection survives the view switch", async () => {
    places();
    const m = await open();
    await settle(m, 12);
    fireEvent.click(markers().find((b) => b.textContent === "55Fjord Labs")!);
    expect(await screen.findByRole("dialog", { name: /Analytics Engineer, Fjord Labs/ })).toBeTruthy();
    expect(document.querySelector(".t-row.sel")!.textContent).toContain("Analytics Engineer");
    expect(m.camera.some((c) => "fly" in c)).toBe(true);
    await waitFor(() => expect(markers().find((b) => b.textContent === "55Fjord Labs")!.classList.contains("sel")).toBe(true));
    fireEvent.click(document.querySelector("[data-layout=list]")!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(document.querySelector("[data-layout=map]")!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(state.map).toBe(m);
    expect(m.removed).toBe(false);
  });

  test("an office with several jobs narrows the list to them, with a chip that undoes it", async () => {
    places();
    const m = await open();
    await settle(m, 12);
    fireEvent.click(markers().find((b) => b.textContent === "91×2Acme")!);
    const chip = await screen.findByText("showing 2 at Rue Neuve 1");
    const list = screen.getByRole("list", { name: /Matches/ });
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    // the map shows that office only
    await waitFor(() => expect(source(m)).toHaveLength(1));
    fireEvent.click(within(chip.closest(".t-chip") as HTMLElement).getByRole("button", { name: "Show all the matches again" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: /Matches/ })).getAllByRole("button").length).toBeGreaterThan(2));
    expect(screen.queryByText(/showing/)).toBeNull();
  });

  test("hovering a row lights its pin, and a pin lights its rows", async () => {
    places();
    const m = await open();
    await settle(m, 12);
    const r = document.querySelector<HTMLElement>('.t-row[data-id="3"]')!;
    fireEvent.mouseOver(r);
    await waitFor(() => expect(markers().find((b) => b.textContent === "55Fjord Labs")!.classList.contains("hov")).toBe(true));
    fireEvent.mouseLeave(r.closest("ul")!);
    await waitFor(() => expect(markers().some((b) => b.classList.contains("hov"))).toBe(false));
    fireEvent.mouseEnter(markers().find((b) => b.textContent === "91×2Acme")!);
    await waitFor(() => expect(document.querySelectorAll(".t-row.hov")).toHaveLength(2));
    fireEvent.mouseLeave(markers().find((b) => b.textContent === "91×2Acme")!);
    await waitFor(() => expect(document.querySelectorAll(".t-row.hov")).toHaveLength(0));
  });

  test("the map opens on the pins of the scope, and the fit to matches control brings that view back", async () => {
    places();
    const m = await open();
    const pins = placePins(fake.matches.filter((r) => r.lat !== null).map((r) => r)).pins;
    await waitFor(() => expect(m.calls).toContain(`cameraForBounds ${JSON.stringify(pinsBounds(pins))}`));
    expect(m.camera.at(-1)).toHaveProperty("jump");
    const before = m.camera.length;
    fireEvent.click(screen.getByRole("button", { name: "Fit to matches" }));
    expect(m.camera.length).toBe(before + 1);
    expect(m.camera.at(-1)).toHaveProperty("ease");
  });

  test("a scope button frames its box; zooming out by hand widens the scope; zooming in leaves it", async () => {
    places();
    const m = await open();
    expect(m.camera.at(-1)).toHaveProperty("jump"); // the first fit does not animate
    fireEvent.click(screen.getByRole("button", { name: "near me" }));
    await waitFor(() => expect(m.camera.at(-1)).toHaveProperty("ease"));
    expect(m.calls).toContain(`cameraForBounds ${JSON.stringify(scopeBounds("near", HOME))}`);
    // the person zooms out by hand: 1000 px of map at 10 px a degree is 100 degrees wide
    m.fire("zoomstart");
    m.zoom = 1;
    await act(async () => m.fire("zoomend", { originalEvent: {} }));
    await waitFor(() => expect(screen.getByRole("button", { name: "anywhere" }).getAttribute("aria-pressed")).toBe("true"));
    // and zooming in does not narrow it again
    m.fire("zoomstart");
    m.zoom = 15;
    await act(async () => m.fire("zoomend", { originalEvent: {} }));
    expect(screen.getByRole("button", { name: "anywhere" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("the zoom buttons are real buttons and the map has a name", async () => {
    places();
    const m = await open();
    const pane = screen.getByRole("region", { name: "Map of the matches" });
    fireEvent.click(within(pane).getByRole("button", { name: "Zoom in" }));
    fireEvent.click(within(pane).getByRole("button", { name: "Zoom out" }));
    expect(m.calls).toEqual(expect.arrayContaining(["zoomIn", "zoomOut"]));
    fireEvent.click(within(pane).getByRole("button", { name: "Fit the scope" }));
    expect(m.camera.at(-1)).toHaveProperty("ease");
    expect(within(pane).getByText(/of 5 matches are on the map; the list has all of them/)).toBeTruthy();
    expect((await axe.run(pane, AXE)).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("the tiles", () => {
  test("online: the style is OpenFreeMap's, in paper, and the home is not in any request", async () => {
    places();
    const m = await open();
    expect((m.opts["style"] as Style).layers[0]!.paint!["background-color"]).toBe("#efefea");
    const asked = (globalThis.fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => String(c[0]));
    expect(asked.filter((u) => u.startsWith("http"))).toEqual(["https://tiles.openfreemap.org/styles/positron"]);
    expect(asked.join(" ")).not.toContain(String(HOME.lat));
    expect(state.protocols).toEqual([]);
    expect(screen.getByText(/tiles from OpenFreeMap/)).toBeTruthy();
  });

  test("the Privacy line says which tiles, and that the home goes nowhere", () => {
    expect(mapTilesText("online")).toMatch(/OpenFreeMap.*never your home/);
    expect(mapTilesText("offline")).toMatch(/map\.pmtiles.*No tile request leaves this machine/);
  });

  test("offline: the file is read through the pmtiles protocol and no outside address is asked for", async () => {
    info = { tiles: "offline", file: "/api/map/tiles.pmtiles", bytes: 1000, home: HOME };
    places();
    const m = await open();
    expect(state.protocols).toEqual(["pmtiles"]);
    expect(JSON.stringify((m.opts["style"] as Style).sources)).toContain("pmtiles://http://localhost:3000/api/map/tiles.pmtiles");
    const asked = (globalThis.fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => String(c[0]));
    expect(asked.some((u) => u.startsWith("http"))).toBe(false);
    expect(screen.getByText(/no tile request leaves this machine/)).toBeTruthy();
  });
});

describe("when the map cannot load", () => {
  test("a browser without WebGL: a calm notice, the list still works, and Try again builds the map", async () => {
    places();
    state.fail = "no webgl";
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "The map could not be loaded" })).toBeTruthy();
    expect(screen.getByText(/This browser could not start the map\. The list still works/)).toBeTruthy();
    const list = screen.getByRole("list", { name: /Matches/ });
    fireEvent.click(within(list).getByRole("button", { name: /Senior Data Engineer/ }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    state.fail = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(state.map).not.toBeNull());
    await waitFor(() => expect(screen.queryByRole("heading", { name: "The map could not be loaded" })).toBeNull());
  });

  test("the server does not say which map: the same notice, never a broken pane", async () => {
    info = new Error("down");
    places();
    render(<App />);
    expect(await screen.findByText(/The server did not say which map to use\. The list still works/)).toBeTruthy();
    expect(state.map).toBeNull();
  });

  test("in the map-only view the notice offers the way back to the list", async () => {
    window.localStorage.setItem("newmonday-layout", "map");
    state.fail = "no webgl";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    expect(document.querySelector(".t-split")!.className).toContain("l-list");
  });
});

describe("the map is loaded when it is wanted", () => {
  test("the list paints first; list view never builds the map, and switching to the map builds it once", async () => {
    places();
    window.localStorage.setItem("newmonday-layout", "list");
    render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    expect(state.map).toBeNull();
    fireEvent.click(document.querySelector("[data-layout=map]")!);
    await waitFor(() => expect(state.map).not.toBeNull());
    const m = state.map;
    fireEvent.click(document.querySelector("[data-layout=list]")!);
    fireEvent.click(document.querySelector("[data-layout=split]")!);
    expect(state.map).toBe(m);
  });

  test("on a phone, list + map is not a layout there: the map stays unbuilt until the map view", async () => {
    width(390);
    places();
    render(<App />);
    await screen.findByRole("list", { name: /Matches/ });
    expect(state.map).toBeNull();
  });
});
