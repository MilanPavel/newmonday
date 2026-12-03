import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import type { Area } from "./api.ts";
import { mapTilesText, type MapInfo } from "./map-api.ts";
import { circlePolygon, CITY_ZOOM, clampBox, estimateWord, fittedBox, fromMatch, jumpBounds, marksFor, nameMax, placeTags, tagWidth, scopeBounds, viewOf } from "./map-data.ts";
import { state } from "./map-fake.ts";
import { offlineStyle, paperize, type Style } from "./map-style.ts";
import { areaOf, cityOnly, GENT, post, row, serve } from "./test-server.ts";

const HOME: NonNullable<MapInfo["home"]> = { lat: 51.0543, lon: 3.7174, radiusKm: 30, countryBounds: [2.5, 49.5, 6.4, 51.5] };
const ONLINE: MapInfo = { tiles: "online", file: null, bytes: null, home: HOME };

const area = (postings = [post(1, { score: 91, verdict: "strong" as const }), post(2, { score: 55, verdict: "maybe" as const, lat: GENT.lat + 0.0005, lng: GENT.lng + 0.0005 }), cityOnly(3), cityOnly(4)]): Area => ({ ...areaOf(postings, [], { bounds: null, show: "all", remote: false, limit: 100 }), dots: postings });

describe("what the map draws", () => {
  test("zoomed out: one circle per city, counted by the server: how many jobs and the best score", () => {
    const marks = marksFor(area(), CITY_ZOOM - 1);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ kind: "circle", text: "4", sub: "jobs · best 91", city: "Gent" });
    expect(marks[0]!.size).toBeGreaterThan(60);
    expect(marksFor(area([cityOnly(3)]), 5)[0]).toMatchObject({ text: "1", sub: "job · no score" });
  });

  test("zoomed in: a tag per address with the best score, +N when several, and one dashed bubble per city for the rest", () => {
    const same = [post(1, { score: 91, verdict: "strong" as const }), post(2, { score: 40, verdict: "maybe" as const, lat: post(1).lat, lng: post(1).lng }), post(5, { estimate: 70 }), cityOnly(3), cityOnly(4)];
    const marks = marksFor(area(same), CITY_ZOOM + 1);
    const tags = marks.filter((m) => m.kind === "tag");
    expect(tags.map((t) => `${t.text}${t.sub}`)).toEqual(["91+1", "–"]);
    expect(tags[0]).toMatchObject({ verdict: "strong", more: 1, ids: [1, 2] });
    expect(tags[1]).toMatchObject({ verdict: "none" });
    const bubble = marks.find((m) => m.kind === "bubble")!;
    expect(bubble).toMatchObject({ text: "Gent · 2 without address", ids: [4, 3] });
  });

  test("close in, every job of the box is drawn, not only the best of the list", () => {
    const many = Array.from({ length: 40 }, (_, i) => post(100 + i, { estimate: 10 + i }));
    const a = { ...area(many), postings: many.slice(0, 5) };
    expect(marksFor(a, CITY_ZOOM + 2).filter((m) => m.kind === "tag")).toHaveLength(40);
    // an answer without dots (an older server) draws what it has
    expect(marksFor({ ...a, dots: undefined }, CITY_ZOOM + 2).filter((m) => m.kind === "tag")).toHaveLength(5);
  });

  test("the best scores take room first; a tag that would overlap stays a dot; far ones all get room", () => {
    const spot = (key: string, x: number, y: number, rank: number) => ({ key, x, y, w: 80, h: 26, rank });
    // b (90) is placed first; a (40) is 20 px away and would sit on it; c is far; d (not scored) is under b's neighbour c? no: far
    const room = placeTags([spot("a", 100, 100, 40), spot("b", 120, 110, 90), spot("c", 400, 100, 70), spot("d", 130, 300, -1)]);
    expect([...room].sort()).toEqual(["b", "c", "d"]);
    // the order of the list does not matter: the scores decide
    expect([...placeTags([spot("b", 120, 110, 90), spot("a", 100, 100, 40)])]).toEqual(["b"]);
    // a tag stands above its point: another point straight below it is not under it
    expect(placeTags([spot("a", 100, 100, 50), spot("b", 100, 140, 40)]).size).toBe(2);
    expect(placeTags([spot("a", 100, 100, 50), spot("b", 100, 120, 40)]).size).toBe(1);
    // a cap on how many are drawn keeps the best
    expect([...placeTags([spot("a", 0, 100, 1), spot("b", 300, 100, 3), spot("c", 600, 100, 2)], 2)].sort()).toEqual(["b", "c"]);
  });

  test("every address tag names its company: score, name, and +N for the others", () => {
    const at = { lat: post(1).lat, lng: post(1).lng };
    const one = area([post(1, { score: 80, verdict: "strong" as const, company: "Harbor Labs" })]);
    expect(marksFor(one, 10)[0]).toMatchObject({ text: "80", name: "Harbor Labs", sub: "", logoKey: "harbor labs" });
    // several postings of one company at one address: its name and +N
    const same = area([post(1, { score: 86, verdict: "strong" as const, company: "Apify" }), post(2, { score: 40, company: "Apify", ...at }), post(3, { company: "Apify", ...at })]);
    expect(marksFor(same, 12)[0]).toMatchObject({ text: "86", name: "Apify", sub: "+2" });
    // several companies at one address: the best posting's company
    const mixed = area([post(1, { score: 30, company: "Low Co" }), post(2, { score: 77, verdict: "strong" as const, company: "Top Co", ...at })]);
    expect(marksFor(mixed, 12)[0]).toMatchObject({ text: "77", name: "Top Co", sub: "+1" });
    // not scored: a dash and the name
    expect(marksFor(area([post(1, { company: "Quiet Co" })]), 12)[0]).toMatchObject({ text: "–", name: "Quiet Co" });
    // the server's word on logos decides what the page asks for
    expect(marksFor(area([post(1, { company: "A", hasLogo: false })]), 12)[0]!.hasLogo).toBe(false);
    expect(marksFor(area([post(1, { company: "A", hasLogo: true })]), 12)[0]!.hasLogo).toBe(true);
  });

  test("names are cut shorter when zoomed out, and the tag width follows what is shown", () => {
    expect(nameMax(9)).toBeLessThan(nameMax(12));
    expect(nameMax(12)).toBeLessThan(nameMax(15));
    const long = { text: "86", name: "Extraordinarily Long Company Name", sub: "+11" };
    expect(tagWidth(long, 9)).toBeLessThan(tagWidth(long, 15));
    expect(tagWidth({ ...long, name: "Ab" }, 15)).toBeLessThan(tagWidth(long, 15));
    expect(tagWidth(long, 12)).toBeGreaterThan(tagWidth({ text: "86", name: "", sub: "" }, 12));
    // a long name and a short one at 90 px apart: the long tag reaches the short one, so only the better one is drawn
    const spot = (key: string, x: number, w: number, rank: number) => ({ key, x, y: 100, w, h: 26, rank });
    expect(placeTags([spot("a", 100, tagWidth(long, 13), 50), spot("b", 190, tagWidth({ text: "50", name: "Ab", sub: "" }, 13), 40)]).size).toBe(1);
    expect(placeTags([spot("a", 100, tagWidth({ text: "50", name: "Ab", sub: "" }, 13), 50), spot("b", 190, tagWidth({ text: "50", name: "Ab", sub: "" }, 13), 40)]).size).toBe(2);
  });

  test("a district or an office or seat is drawn dashed (place is approximate); a place kind nobody knows is the city's bubble; remote postings are not drawn", () => {
    const a = area([post(1, { placeHow: "district", hasAddress: false, approx: true, score: 60, verdict: "maybe" as const }), post(4, { placeHow: "office", approx: true, lat: GENT.lat + 0.5 }), post(5, { lat: GENT.lat + 1 }), cityOnly(2, { placeHow: "parcel" }), post(3, { remote: true })]);
    const marks = marksFor(a, 12);
    expect(marks.filter((m) => m.kind === "tag").map((m) => [m.ids[0], m.approx])).toEqual([[1, true], [4, true], [5, false]]);
    expect(marks.find((m) => m.kind === "bubble")).toMatchObject({ ids: [2] });
    expect(marks).toHaveLength(4);
    // a server that does not say "approx" still draws a district dashed
    expect(marksFor(area([post(1, { placeHow: "district", hasAddress: false })]), 12)[0]!.approx).toBe(true);
  });

  test("the map starts fitted to the jobs around home, never tighter than a few kilometres; with none it has no box", () => {
    expect(fittedBox(HOME)).toBeNull();
    expect(fittedBox({ ...HOME, jobsBox: null })).toBeNull();
    const wide = fittedBox({ ...HOME, jobsBox: [3.4, 50.9, 4.2, 51.3] })!;
    expect(wide).toEqual([[3.4, 50.9], [4.2, 51.3]]);
    const one = fittedBox({ ...HOME, jobsBox: [3.7, 51.05, 3.7, 51.05] })!;
    expect(one[1][0] - one[0][0]).toBeCloseTo(0.08, 5);
    expect(one[1][1] - one[0][1]).toBeCloseTo(0.05, 5);
  });

  test("a dismissed match reads as a posting; an estimate is a word", () => {
    const p = fromMatch(row(4, { placeHow: "address", lat: 51, lon: 4, place: "Gent, BE", score: 61, verdict: "maybe" }));
    expect(p).toMatchObject({ id: 4, city: "Gent", hasAddress: true, lat: 51, lng: 4, score: 61 });
    expect([estimateWord(70), estimateWord(48), estimateWord(47)]).toEqual(["looks close", "possible", "unlikely"]);
  });

  test("the view of a map can run past the globe; the server is asked for a box that fits", () => {
    expect(clampBox({ west: -250, east: 260, south: -90, north: 90 })).toEqual({ west: -180, east: 180, south: -85, north: 85 });
    expect(clampBox({ west: 3, east: 4, south: 50, north: 51 })).toEqual({ west: 3, east: 4, south: 50, north: 51 });
  });

  test("a box framed in a map of some size is what a list asks for when no map is on screen", () => {
    const v = viewOf(scopeBounds("europe", null));
    expect(v.west).toBeLessThanOrEqual(-10);
    expect(v.east).toBeGreaterThanOrEqual(30);
    expect(v.south).toBeLessThanOrEqual(36);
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

  test("the jump chips frame the home, its city, its country and Europe; without a home only Europe", () => {
    expect(jumpBounds("europe", null)).toEqual([[-10, 36], [30, 58]]);
    expect(jumpBounds("near", null)).toBeNull();
    expect(jumpBounds("city", HOME)![0][0]).toBeLessThan(HOME.lon);
    expect(jumpBounds("country", HOME)).toEqual(scopeBounds("country", HOME));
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

let info: MapInfo | Error;
const POSITRON = { version: 8, glyphs: "https://x/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "rgb(242,243,240)" } }] };
const width = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });
const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };

beforeEach(() => {
  serve();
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
  Object.assign(state, { map: null, fail: null, protocols: [], markers: [], workerUrl: "", zoom: 4, scale: 1000, rendered: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.querySelectorAll(".mp-wrap, .mp-home").forEach((e) => e.remove());
});

const places = () => undefined;
const open = async () => {
  render(<App />);
  await screen.findByRole("list", { name: "Scored postings, best score first" });
  await waitFor(() => expect(state.map).not.toBeNull());
  await waitFor(() => expect(state.map!.sources.get("ring")).toBeTruthy());
  return state.map!;
};

describe("the map on the Today page", () => {
  test("the map has the ring around home and a HOME marker, drawn from the server's own data, and opens on the home's city", async () => {
    const m = await open();
    expect(m.layers.map((l) => l["id"])).toEqual(["ring-fill", "ring-line", "dots", "dots-hi"]);
    expect(state.markers.some((k) => k.opts.element.className === "mp-home" && k.at?.[0] === HOME.lon && k.at?.[1] === HOME.lat)).toBe(true);
    // no jobs known around home: the home's city
    expect(m.opts["bounds"]).toEqual(jumpBounds("city", HOME));
  });

  test("with jobs around home the map starts fitted to them, and \"around home\" goes back to that box", async () => {
    info = { ...ONLINE, home: { ...HOME, jobsBox: [3.5, 50.95, 3.95, 51.15] } };
    const m = await open();
    expect(m.opts["bounds"]).toEqual([[3.5, 50.95], [3.95, 51.15]]);
    const pane = screen.getByRole("region", { name: "Map of the postings" });
    const areas = await within(pane).findByRole("group", { name: "Areas" });
    expect(within(areas).getAllByRole("button").map((b) => b.textContent)).toEqual(["around home", "Gent 5", "Antwerp 1"]);
    m.camera.length = 0;
    fireEvent.click(within(areas).getByRole("button", { name: "Gent 5" }));
    await waitFor(() => expect(m.calls.at(-1)).toContain("cameraForBounds"));
    expect(m.calls.at(-1)).not.toContain(JSON.stringify([[3.5, 50.95], [3.95, 51.15]]));
    fireEvent.click(within(areas).getByRole("button", { name: "around home" }));
    await waitFor(() => expect(m.calls.at(-1)).toContain(JSON.stringify([[3.5, 50.95], [3.95, 51.15]])));
  });

  test("every job is a dot on the map, a name tag only where there is room, and a click on a dot opens the job", async () => {
    const m = await open();
    m.zoom = 12;
    state.scale = 60_000; // far apart: every tag has room
    await act(async () => m.fire("moveend"));
    await waitFor(() => expect(((m.getSource("dots")!.data as { features: unknown[] }).features).length).toBeGreaterThan(0));
    const dots = (m.getSource("dots")!.data as { features: { properties: { key: string; k: string; approx: boolean } }[] }).features;
    // the city-only postings (Antwerp, two in Gent) are bubbles, not dots
    expect(dots.map((d) => d.properties.k).sort()).toEqual(["maybe", "none", "strong"]);
    const strong = dots.find((d) => d.properties.k === "strong")!;
    await act(async () => m.fire("click:dots", { features: [{ properties: strong.properties }] }));
    await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    // the ring round its dot marks the open job
    await waitFor(() => expect(JSON.stringify(m.filters["dots-hi"])).toContain(strong.properties.key));
  });

  test("tags that overlap are not all drawn: the best score keeps its room, the other stays a dot", async () => {
    const m = await open();
    m.zoom = 12;
    state.scale = 1; // everything is on one spot
    await act(async () => m.fire("moveend"));
    await waitFor(() => expect(((m.getSource("dots")!.data as { features: unknown[] }).features).length).toBeGreaterThan(1));
    const tags = [...document.querySelectorAll<HTMLButtonElement>(".mp.tg")];
    expect(tags.map((t) => t.querySelector(".sc")?.textContent)).toEqual(["91"]);
  });

  test("the zoom buttons are real buttons and the map has a name", async () => {
    const m = await open();
    const pane = screen.getByRole("region", { name: "Map of the postings" });
    fireEvent.click(within(pane).getByRole("button", { name: "Zoom in" }));
    fireEvent.click(within(pane).getByRole("button", { name: "Zoom out" }));
    expect(m.calls).toEqual(expect.arrayContaining(["zoomIn", "zoomOut"]));
    expect((await axe.run(pane, AXE)).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("a posting opened in the drawer is marked on its tag, and the mark clears when it closes", async () => {
    const m = await open();
    m.zoom = 12;
    state.scale = 60_000; // tags far enough apart not to merge
    await act(async () => m.fire("moveend"));
    const tag = await waitFor(() => {
      const t = [...document.querySelectorAll<HTMLButtonElement>(".mp.tg")].find((b) => b.querySelector(".sc")?.textContent === "91");
      if (!t) throw new Error("no tag");
      return t;
    });
    fireEvent.click(tag);
    await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    await waitFor(() => expect(tag.className).toContain("sel"));
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    await waitFor(() => expect(tag.className).not.toContain("sel"));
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
    const list = await screen.findByRole("list", { name: "Scored postings, best score first" });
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
    await screen.findByRole("list", { name: "Scored postings, best score first" });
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
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(state.map).toBeNull();
  });
});
