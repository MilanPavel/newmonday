import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { setGoto, takeGoto } from "./map-goto.ts";
import { takes } from "./places-tab.tsx";

const IDLE: Record<string, unknown> = { running: false, phase: "", total: 0, done: 0, found: 0, notFound: 0, waiting: 0, current: null, pending: 0, error: "" };
const STATS = { postings: { total: 300, text: 96, osm: 40, page: 12, hand: 1, site: 0, wikidata: 0, register: 0, cityOnly: 151, noPlace: 0, district: 3 }, addresses: { page: 2, osm: 30, hand: 1, osmAsked: 40, osmFound: 30, osmNotFound: 10 } };
const row = (company: string, o: Partial<Record<string, unknown>> = {}) => ({ company, city: "Prague", lat: 50.08, lon: 14.43, address: "", source: "", how: "city", postings: 2, strong: false, notFound: false, approx: false, ...o });
const COMPANIES = [
  row("Harbor Labs", { address: "Sample Road 34", source: "text", how: "address" }),
  row("Quay Works", { address: "Other Street 5", source: "osm", how: "office", approx: true }),
  row("Wexel Ltd", { notFound: true }),
  row("Moorland Co"),
  row("Ironbark Co"),
];
const BG = (): Record<string, unknown> => ({ state: "running", why: "", paused: false, waiting: 2902, today: { requests: 340, pairs: 61, hits: 9 }, cap: 1500, rates: [{ step: "overpass", label: "OpenStreetMap, whole city", tried: 40, hits: 10 }, { step: "osm", label: "OpenStreetMap, by name", tried: 40, hits: 8 }, { step: "wikidata", label: "Wikidata headquarters", tried: 0, hits: 0 }, { step: "site", label: "the company's site", tried: 0, hits: 0 }, { step: "register", label: "registered seat (ARES)", tried: 0, hits: 0 }], current: { company: "Harbor Labs", city: "Prague", step: "wikidata", label: "Wikidata headquarters" }, errors: [{ service: "overpass", message: "HTTP 429", at: "2026-12-10T10:00:00Z", until: null }] });
let calls: { key: string; body: unknown }[] = [];
let queue: Record<string, unknown> = IDLE;
let hand: { status: number; body: unknown } = { status: 200, body: { ok: true, address: "x" } };

beforeEach(() => {
  calls = [];
  queue = IDLE;
  hand = { status: 200, body: { ok: true, address: "x" } };
  window.location.hash = "#admin/companies/addresses";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.pathname === "/api/stats") return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" });
      if (url.pathname === "/api/places/stats") return Response.json(STATS);
      if (url.pathname === "/api/places/companies") return Response.json({ companies: COMPANIES });
      if (key === "GET /api/places/queue") return Response.json(queue);
      if (key === "POST /api/places/queue" || key === "POST /api/places/model") {
        if (queue["total"] === 1) return Response.json({ id: 1, companies: 1, progress: { ...queue, pending: 1 } }, { status: 202 });
        queue = { ...IDLE, running: true, phase: "requests", total: 2, done: 1, found: 1, current: { company: "Moorland Co", city: "Prague", how: "osm" } };
        return Response.json({ id: 1, companies: 2, progress: queue }, { status: 202 });
      }
      if (url.pathname === "/api/places/background") return Response.json(BG());
      if (url.pathname === "/api/places/hand") return Response.json(hand.body, { status: hand.status });
      if (url.pathname === "/api/sources/overview") return Response.json({ home: { place: "Prague, Czechia", cc: "CZ", lat: 50, lon: 14, radiusKm: 30, scope: "near", isDefault: true }, scope: "anywhere", header: { feeds: 0, followed: 0, open: 0, lastRun: null, failed: 0, needLook: 0, fresh: "" }, funnel: [], nights: [], map: { cities: [{ city: "Prague", cc: "CZ", lat: 50.08, lon: 14.43, open: 40, yourKind: 1, km: 0, eu: true }], placed: 40, remote: 0, notRead: 0, classes: {} }, feeds: [], mcp: { sites: [] } });
      return Response.json({ error: "not in this test" }, { status: 500 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("Sources, the Places tab", () => {
  test("is the second tab and shows the steps with live counts", async () => {
    render(<App />);
    const tabs = await screen.findByRole("navigation", { name: "Companies sections" });
    expect(within(tabs).getAllByRole("link")[1]?.textContent).toBe("Places");
    expect(await screen.findByText("2 · OpenStreetMap")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("151")).toBeTruthy());
    expect(screen.getByText("96")).toBeTruthy();
    expect(screen.getByText("1 · posting text")).toBeTruthy();
    expect(screen.getByText("7 · city only")).toBeTruthy();
    expect(screen.getByText("5 · registered seat")).toBeTruthy();
  });

  test("the companies say where each address came from, and the map failing does not stop them", async () => {
    render(<App />);
    expect(await screen.findByText("Harbor Labs")).toBeTruthy();
    expect(screen.getByText("posting text")).toBeTruthy();
    expect(screen.getByText(/OpenStreetMap · one of several offices here/)).toBeTruthy();
    expect(screen.getByText("not found")).toBeTruthy();
    expect(screen.getAllByText("not looked up yet")).toHaveLength(2);
    expect(await screen.findByText(/The map could not be loaded/)).toBeTruthy();
    expect(calls.find((c) => c.key === "GET /api/places/companies")).toBeTruthy();
  });

  test("Find addresses asks for the area, says what it costs, and shows progress", async () => {
    render(<App />);
    const go = await screen.findByRole("button", { name: "Find addresses for the other 2" });
    expect(screen.getByText(/about 2 seconds \(about one company a second\) · no model cost/)).toBeTruthy();
    fireEvent.click(go);
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/places/queue")?.body).toEqual({ bounds: [-180, -85, 180, 85] }));
    expect(await screen.findByText(/asking OpenStreetMap about Moorland Co in Prague/)).toBeTruthy();
    expect(screen.getByText(/1 found · 0 not found/)).toBeTruthy();
  });

  test("a row can be looked up, and ask golem reads the page", async () => {
    render(<App />);
    const r = (await screen.findByText("Moorland Co")).closest("tr") as HTMLElement;
    fireEvent.click(within(r).getByRole("button", { name: "look up" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/places/queue")?.body).toEqual({ company: "Moorland Co", city: "Prague" }));
    fireEvent.click(within(r).getByRole("button", { name: "ask golem to read the company page" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/places/model")?.body).toEqual({ company: "Moorland Co" }));
  });

  test("type it sends the address; a refusal is said in place, nothing is disabled", async () => {
    render(<App />);
    const r = (await screen.findByText("Ironbark Co")).closest("tr") as HTMLElement;
    fireEvent.click(within(r).getByRole("button", { name: "type it" }));
    hand = { status: 422, body: { error: "that address was not found: check it, or give a point (lat and lon)" } };
    fireEvent.change(within(r).getByPlaceholderText(/Street and number in Prague/), { target: { value: "Nowhere Lane 1" } });
    fireEvent.click(within(r).getByRole("button", { name: "save" }));
    expect(await within(r).findByRole("alert")).toHaveProperty("textContent", "that address was not found: check it, or give a point (lat and lon)");
    expect(calls.find((c) => c.key === "POST /api/places/hand")?.body).toEqual({ company: "Ironbark Co", city: "Prague", address: "Nowhere Lane 1" });
    expect((within(r).getByRole("button", { name: "save" }) as HTMLButtonElement).disabled).toBe(false);
    // and the fix works the second time
    hand = { status: 200, body: { ok: true, address: "Real Road 2" } };
    fireEvent.click(within(r).getByRole("button", { name: "save" }));
    await waitFor(() => expect(within(r).queryByRole("alert")).toBeNull());
  });

  test("a row whose address was found but not put on the map says so, and a request that ends before the first look re-reads the table", async () => {
    COMPANIES.push(row("Lakeside Co", { unmapped: "Sample Road 9" }));
    render(<App />);
    const r = (await screen.findByText("Lakeside Co")).closest("tr") as HTMLElement;
    expect(within(r).getByText("address found, not on the map: Sample Road 9")).toBeTruthy();
    const reads = () => calls.filter((c) => c.key === "GET /api/places/companies").length;
    const before = reads();
    // The run ends at once: the answer to the request already says idle with nothing waiting.
    queue = { ...IDLE, total: 1, done: 1, found: 1 };
    fireEvent.click(within(r).getByRole("button", { name: "ask golem to read the company page" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4000 });
    COMPANIES.pop();
  });

  test("the estimate is about a second a company", () => {
    expect(takes(1)).toBe("about 1 second");
    expect(takes(47)).toBe("about 47 seconds");
    expect(takes(120)).toBe("about 2 min");
  });

  test("a click on a city asks Today to open there, once", () => {
    setGoto({ lat: 50, lon: 14, zoom: 11 });
    expect(takeGoto()).toEqual({ lat: 50, lon: 14, zoom: 11 });
    expect(takeGoto()).toBeNull();
  });

  test("the background block says what runs, the hit rate of each source, and pauses and sets the cap", async () => {
    render(<App />);
    const block = (await screen.findByText("Filling the map in the background")).closest("section") as HTMLElement;
    expect(await within(block).findByText(/2,902|2 902|2902/)).toBeTruthy();
    expect(within(block).getByText(/340 of 1,500 requests used today|340 of 1 500 requests used today|340 of 1500 requests used today/)).toBeTruthy();
    expect(within(block).getByText(/now: Wikidata headquarters, Harbor Labs in Prague/)).toBeTruthy();
    expect(within(block).getByText("25%")).toBeTruthy();
    expect(within(block).getByText(/overpass: HTTP 429/)).toBeTruthy();
    fireEvent.click(within(block).getByRole("button", { name: "pause" }));
    await waitFor(() => expect(calls.find((c) => c.key === "PUT /api/places/background")?.body).toEqual({ paused: true }));
    fireEvent.change(within(block).getByLabelText(/Requests a day/), { target: { value: "500" } });
    fireEvent.click(within(block).getByRole("button", { name: "save" }));
    await waitFor(() => expect(calls.filter((c) => c.key === "PUT /api/places/background")[1]?.body).toEqual({ cap: 500 }));
    await waitFor(() => expect((within(block).getByLabelText(/Requests a day/) as HTMLInputElement).value).toBe(""));
    fireEvent.change(within(block).getByLabelText(/Requests a day/), { target: { value: "-3" } });
    expect((within(block).getByLabelText(/Requests a day/) as HTMLInputElement).value).toBe("-3");
    fireEvent.submit(within(block).getByLabelText(/Requests a day/).closest("form") as HTMLFormElement);
    expect(await within(block).findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("whole number"));
  });
});
