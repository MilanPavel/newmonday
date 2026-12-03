import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { setGoto } from "./map-goto.ts";
import { state } from "./map-fake.ts";
import { cityOnly, detail, GENT, mcpState, post, row, search, serve, site, type Fake } from "./test-server.ts";

let fake: Fake;
const width = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });

beforeEach(() => {
  fake = serve();
  window.localStorage.clear();
  window.location.hash = "#today";
  width(1440);
  Object.assign(state, { map: null, fail: null, protocols: [], markers: [], workerUrl: "", zoom: 4, scale: 1000, box: { west: 3.6, south: 50.98, east: 3.85, north: 51.12 } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.querySelectorAll(".mp-wrap, .mp-home").forEach((e) => e.remove());
});

const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const violations = async (el: Element) => (await axe.run(el, AXE)).violations.map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`);
/** The calls that read the postings of an area. */
const isList = (c: string) => /^GET \/api\/postings\/area(\?.*)?$/.test(c);
const shown = async () => {
  render(<App />);
  return screen.findByRole("list", { name: "Scored postings, best score first" });
};
const rowOf = (_list: HTMLElement, title: RegExp): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>(".t-rows .t-row")].filter((r) => title.test(r.textContent ?? "") || title.test(r.querySelector(".tt")?.textContent ?? ""));
  if (found.length !== 1) throw new Error(`${found.length} rows match ${title}`);
  return found[0]!;
};
const titles = (list: HTMLElement) => within(list).getAllByRole("button").map((r) => r.querySelector(".tt")?.textContent);
const split = () => document.querySelector(".t-split") as HTMLElement;
/** The link in the list head that shows the dismissed postings. */
const dismissedLink = () => screen.findByRole("button", { name: /^Show the \d+ dismissed posting/ });
const group = (name: string) => within(screen.getByRole("group", { name }));
/** The view switch's button for a layout. */
const view = (layout: "list" | "split" | "map") => document.querySelector(`[data-layout=${layout}]`) as HTMLButtonElement;
const searchBox = () => screen.getByText(/^Searching the job sites…$/).closest(".t-job") as HTMLElement;
/** The rows of the list, in order, by title. */
const all = () => [...document.querySelectorAll(".t-rows .t-row .tt")].map((e) => e.textContent);
/** The area reads so far, as their query. */
const reads = () => fake.calls.filter(isList).map((c) => new URLSearchParams(c.split("?")[1] ?? ""));

describe("the list follows the map", () => {
  test("the postings in the map area: scored first, best first, then the ones without a score by quick estimate", async () => {
    await shown();
    expect(all()).toEqual(["Senior Data Engineer", "Analytics Engineer", "Platform Engineer", "Data Analyst", "Junior Developer"]);
    expect(screen.getByRole("heading", { name: "Scored · best first" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Not scored yet · by quick estimate" })).toBeTruthy();
    // Antwerp lies outside the box the map shows
    expect(all()).not.toContain("Software Engineer");
  });

  test("the head says how many, how many are scored and how many wait", async () => {
    await shown();
    expect(screen.getByText("5 postings in this map area")).toBeTruthy();
    expect(screen.getByText(/^2 scored · 3 not scored yet/)).toBeTruthy();
  });

  test("a row with a score shows the box; one without shows a dash and the quick estimate in words", async () => {
    const list = await shown();
    const a = rowOf(list, /Senior Data Engineer/);
    expect(a.querySelector(".sc")!.textContent).toContain("91");
    expect(a.querySelector(".sc")!.className).toContain("strong");
    expect(a.textContent).toContain("Acme · Gent · 2 km");
    const words = [...document.querySelectorAll(".t-row .sc.none small")].map((e) => e.textContent);
    expect(words).toEqual(["looks close", "possible", "unlikely"]);
    expect(rowOf(list, /Data Analyst/).textContent).toContain("city only");
    expect(rowOf(list, /Platform Engineer/).querySelector(".sc")!.textContent).toMatch(/^–/);
  });

  test("an old score says so on its row", async () => {
    fake.postings = fake.postings.map((p) => (p.id === 3 ? { ...p, city: "Gent", lat: GENT.lat, lng: GENT.lng } : p));
    const list = await shown();
    expect(within(rowOf(list, /Software Engineer/)).getByText("old score")).toBeTruthy();
  });

  test("asks the server for the box the map shows, and again, after a moment, when the map stops moving", async () => {
    await shown();
    await waitFor(() => expect(reads().some((r) => r.get("west") === "3.6")).toBe(true));
    const first = reads().find((r) => r.get("west") === "3.6")!;
    expect(first.get("north")).toBe("51.12");
    expect(first.get("show")).toBeNull(); // the page filters nothing: the server's default is all
    await waitFor(() => expect(state.map).not.toBeNull());
    state.box = { west: 4.3, south: 50.8, east: 4.5, north: 50.9 };
    await act(async () => state.map!.fire("moveend"));
    await waitFor(() => expect(reads().at(-1)!.get("west")).toBe("4.3"));
    expect(await screen.findByText("No postings in this map area.")).toBeTruthy();
  });

  test("while the next answer is on its way the list stays as it is", async () => {
    await shown();
    await waitFor(() => expect(state.map).not.toBeNull());
    const real = globalThis.fetch;
    let release: () => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (String(input).startsWith("/api/postings/area")) await new Promise<void>((r) => (release = r));
      return real(input, init);
    }));
    state.box = { west: 4.3, south: 50.8, east: 4.5, north: 50.9 };
    await act(async () => state.map!.fire("moveend"));
    await waitFor(() => expect(document.querySelector(".t-rows")!.getAttribute("aria-busy")).toBe("true"));
    expect(all()).toHaveLength(5);
    release();
    await screen.findByText("No postings in this map area.");
  });

  test("an empty area says so and offers the nearest cities with their counts", async () => {
    fake.postings = [...fake.postings, post(40, { city: "Ghent North", lat: 51.5, lng: 3.7, estimate: 66 })].filter((p) => p.id >= 40);
    render(<App />);
    expect(await screen.findByText("No postings in this map area.")).toBeTruthy();
    const nearest = await screen.findByRole("button", { name: "Ghent North · 1" });
    fireEvent.click(nearest);
    await waitFor(() => expect(state.map!.camera.length).toBeGreaterThan(1));
  });

  test("with the box unticked the list is the best anywhere, whatever the map shows", async () => {
    fake.postings = [...fake.postings, post(41, { title: "Far Engineer", company: "Elsewhere", city: "Antwerp", lat: 51.2, lng: 4.4, score: 99, verdict: "strong" })];
    await shown();
    expect(all()).not.toContain("Far Engineer");
    fireEvent.click(screen.getByRole("checkbox", { name: /the list follows the map/ }));
    await screen.findByText(/^Best \d+ of \d+ anywhere$/);
    expect(all()[0]).toBe("Far Engineer");
    expect(window.localStorage.getItem("newmonday-follow")).toBe("0");
    expect(reads().some((r) => r.get("west") === null)).toBe(true);
  });

  test("the choice to follow the map is remembered", async () => {
    window.localStorage.setItem("newmonday-follow", "0");
    render(<App />);
    await screen.findByText(/anywhere$/);
    expect((screen.getByRole("checkbox", { name: /the list follows the map/ }) as HTMLInputElement).checked).toBe(false);
  });

  test("a long list shows the best 100 and says how many there are", async () => {
    fake.postings = Array.from({ length: 130 }, (_, i) => post(100 + i, { title: `Engineer ${100 + i}`, estimate: 40 + (i % 50), lat: GENT.lat, lng: GENT.lng + i / 10000 }));
    render(<App />);
    await screen.findByText("130 postings in this map area");
    expect(screen.getByText(/showing the best 100 of 130/)).toBeTruthy();
    expect(all()).toHaveLength(100);
  });

  test("far out the page asks for counts only; close in it also asks for every job of the box", async () => {
    await shown();
    await waitFor(() => expect(state.map).not.toBeNull());
    // the map starts at zoom 4: the cities' counts, no dots
    await waitFor(() => expect(reads().some((r) => r.get("west") === "3.6")).toBe(true));
    expect(reads().filter((r) => r.get("west") !== null).every((r) => r.get("dots") === null)).toBe(true);
    state.map!.zoom = 12;
    state.box = { west: 3.6, south: 50.98, east: 3.8, north: 51.1 };
    await act(async () => state.map!.fire("moveend"));
    await waitFor(() => expect(reads().at(-1)!.get("dots")).toBe("1"));
    expect(reads().at(-1)!.get("limit")).toBe("100");
    // the whole-country read for the area buttons never asks for dots
    expect(reads().filter((r) => r.get("west") === null).every((r) => r.get("dots") === null)).toBe(true);
  });

  test("there is no all / strong + maybe switch: the list and the map show every posting", async () => {
    await shown();
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
    expect(screen.queryByRole("button", { name: "strong + maybe" })).toBeNull();
    expect(reads().every((r) => r.get("show") === null)).toBe(true);
    expect(all()).toHaveLength(5);
  });

  test("remote too adds a section that is not on the map", async () => {
    await shown();
    expect(screen.queryByRole("heading", { name: /Remote/ })).toBeNull();
    expect(screen.getByText("(1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /remote too/ }));
    expect(await screen.findByRole("heading", { name: "Remote · not on the map" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Remote postings" }).textContent).toContain("Remote Engineer");
    expect(reads().at(-1)!.get("remote")).toBe("1");
  });

  test("the Places tab can send the person to one city: the map opens there", async () => {
    setGoto({ lat: 50.0755, lon: 14.4378, zoom: 11 });
    render(<App />);
    await waitFor(() => expect(state.map).not.toBeNull());
    await waitFor(() => expect(state.map!.calls.some((c) => c.startsWith("cameraForBounds") && JSON.parse(c.slice(16))[0][0] > 14)).toBe(true));
  });

  test("the jump chips only move the map: they name the home city and country, and nothing is filtered", async () => {
    await shown();
    const chips = group("Jump to").getAllByRole("button").map((b) => b.textContent);
    expect(chips).toEqual(["near me", "Gent", "Belgium", "Europe"]);
    await waitFor(() => expect(state.map).not.toBeNull());
    const before = state.map!.calls.filter((c) => c.startsWith("cameraForBounds")).length;
    fireEvent.click(group("Jump to").getByRole("button", { name: "Europe" }));
    await waitFor(() => expect(state.map!.calls.filter((c) => c.startsWith("cameraForBounds")).length).toBeGreaterThan(before));
    expect(state.map!.calls.at(-1)).toContain("[[-10,36],[30,58]]");
    expect(all()).toHaveLength(5);
  });

  test("without a home the chips are Europe only", async () => {
    fake.mapInfo = { tiles: "online", file: null, bytes: null, home: null };
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(group("Jump to").getAllByRole("button").map((b) => b.textContent)).toEqual(["Europe"]);
  });

  test("on a phone's list the chips still change the area the list shows", async () => {
    width(390);
    await shown();
    const before = reads().length;
    fireEvent.click(group("Jump to").getByRole("button", { name: "Europe" }));
    await waitFor(() => expect(reads().length).toBeGreaterThan(before));
    expect(Number(reads().at(-1)!.get("west"))).toBeLessThan(-5);
    expect(state.map).toBeNull();
  });

  test("a tag with several postings narrows the list to them; the link brings the others back", async () => {
    fake.postings = [...fake.postings, post(50, { title: "Second at the address", company: "Acme", lat: GENT.lat + 0.001, lng: GENT.lng + 0.001, estimate: 30 })];
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    state.scale = 60_000; // tags far enough apart not to merge
    await act(async () => state.map!.fire("moveend"));
    const tag = await waitFor(() => {
      const t = [...document.querySelectorAll<HTMLButtonElement>(".mp.tg")].find((b) => b.querySelector(".sc")?.textContent === "91" && b.querySelector(".x")?.textContent === "+1");
      if (!t) throw new Error("no tag");
      return t;
    });
    fireEvent.click(tag);
    await screen.findByText("2 postings at this address");
    expect(all()).toEqual(["Senior Data Engineer", "Second at the address"]);
    fireEvent.click(screen.getByRole("button", { name: /Show all the postings of this area again/ }));
    expect(await screen.findByText("6 postings in this map area")).toBeTruthy();
  });

  test("tags that overlap on the map: the best score keeps its room, the others stay dots; zooming in gives each its tag", async () => {
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    await act(async () => state.map!.fire("moveend"));
    const visible = () => [...document.querySelectorAll<HTMLElement>(".mp-wrap")].filter((w) => w.querySelector(".mp.tg")).map((w) => w.querySelector(".mp.tg .sc")!.textContent! + (w.querySelector(".mp.tg .x")?.textContent ?? ""));
    // the fixtures lie a few pixels apart: the 91 has the room, the rest are dots
    await waitFor(() => expect(visible()).toEqual(["91"]));
    const dots = () => (state.map!.getSource("dots")!.data as { features: unknown[] }).features.length;
    expect(dots()).toBe(3);
    // zoomed in the points are far apart on screen: each has a tag
    state.scale = 60_000;
    await act(async () => state.map!.fire("zoomend"));
    expect(visible().sort()).toEqual(["55", "91", "–"]);
    expect(dots()).toBe(3);
  });

  test("the dashed bubble of a city's postings without an address filters the list to them", async () => {
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    await act(async () => state.map!.fire("moveend"));
    const bubble = await waitFor(() => {
      const t = [...document.querySelectorAll<HTMLButtonElement>(".mp.na")][0];
      if (!t) throw new Error("no bubble");
      return t;
    });
    expect(bubble.textContent).toBe("Gent · 2 without address");
    fireEvent.click(bubble);
    await screen.findByText("2 postings in Gent without an address");
    expect(all()).toEqual(["Data Analyst", "Junior Developer"]);
  });

  test("a bubble that would sit on score tags stands as a chip at the top edge; a clear one stays at its city", async () => {
    // Tags a few pixels from the city centre (the fake map is flat, 1000 px a degree).
    fake.postings = [post(1, { score: 80, verdict: "strong", lat: GENT.lat + 0.002, lng: GENT.lng + 0.002 }), cityOnly(3), cityOnly(4)];
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    await act(async () => state.map!.fire("moveend"));
    const chip = await waitFor(() => {
      const c = document.querySelector<HTMLButtonElement>(".mp-chips .mp.na.chip");
      if (!c) throw new Error("no chip");
      return c;
    });
    expect(chip.textContent).toBe("Gent · 2 without address");
    expect((document.querySelector(".mp-wrap:has(.mp.na)") as HTMLElement).style.display).toBe("none");
    fireEvent.click(chip);
    await screen.findByText("2 postings in Gent without an address");
    // The tag moves far away: the chip goes and the bubble is back at its city.
    fake.postings = [post(1, { score: 80, verdict: "strong", lat: GENT.lat + 0.2, lng: GENT.lng + 0.2 }), cityOnly(3), cityOnly(4)];
    fireEvent.click(screen.getByRole("button", { name: /Show all the postings of this area again/ }));
    state.box = { west: 3, south: 50.5, east: 4.5, north: 51.5 };
    await act(async () => state.map!.fire("moveend"));
    await waitFor(() => expect(document.querySelector(".mp-chips .chip")).toBeNull());
    expect((document.querySelector(".mp-wrap:has(.mp.na)") as HTMLElement).style.display).toBe("");
  });

  test("zoomed out the map draws one circle per city with its count and best score; a click zooms in", async () => {
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 5;
    await act(async () => state.map!.fire("moveend"));
    const circle = await waitFor(() => {
      const c = document.querySelector<HTMLButtonElement>(".mp.cc");
      if (!c) throw new Error("no circle");
      return c;
    });
    expect(circle.textContent).toBe("5jobs · best 91");
    expect(document.querySelector(".mp.tg")).toBeNull();
    fireEvent.click(circle);
    expect(state.map!.camera.some((c) => "fly" in c)).toBe(true);
  });

  test("hovering a row lights its tag, and a tag lights its row", async () => {
    const list = await shown();
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    await act(async () => state.map!.fire("moveend"));
    const tag = await waitFor(() => {
      const t = [...document.querySelectorAll<HTMLButtonElement>(".mp.tg")].find((b) => b.querySelector(".sc")?.textContent === "91");
      if (!t) throw new Error("no tag");
      return t;
    });
    fireEvent.mouseOver(rowOf(list, /Senior Data Engineer/));
    await waitFor(() => expect(tag.className).toContain("hov"));
    fireEvent.mouseLeave(list);
    await waitFor(() => expect(tag.className).not.toContain("hov"));
    fireEvent.mouseEnter(tag);
    await waitFor(() => expect(rowOf(list, /Senior Data Engineer/).className).toContain("hov"));
  });
});

describe("scoring from the list", () => {
  test("Score the best N here asks for the area, and the rows being scored say so, then show their score", async () => {
    const events = [
      { kind: "batch", batch: { id: "b1", state: "running", startedAt: "x", total: 3, done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 20, title: "Platform Engineer", company: "Birch", status: "scoring" }, { posting: 21, title: "Data Analyst", company: "Elm", status: "queued" }, { posting: 22, title: "Junior Developer", company: "Oak", status: "queued" }] } },
    ];
    await shown();
    await screen.findByRole("button", { name: "Score the best 3 here" });
    await waitFor(() => expect(reads().some((r) => r.get("west") === "3.6")).toBe(true));
    fake.batchEvents = events;
    fireEvent.click(screen.getByRole("button", { name: "Score the best 3 here" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/postings/area/score"));
    const sent = fake.body("POST /api/postings/area/score") as { bounds: { west: number }; limit: number };
    expect(sent.limit).toBe(3);
    expect(sent.bounds.west).toBe(3.6);
    await waitFor(() => expect(document.querySelectorAll(".t-row .sc.work")).toHaveLength(3));
    expect(rowOf(document.body, /Platform Engineer/).textContent).toContain("scoring");
    expect(await screen.findByText("Scoring 0 of 3")).toBeTruthy();
  });

  test("when a posting is scored its box turns into the score as the batch goes on", async () => {
    const batch = (done: number) => ({ kind: "batch", batch: { id: "b1", state: done === 2 ? "done" : "running", startedAt: "x", total: 2, done, failed: 0, canceled: 0, error: null, items: [{ posting: 20, title: "Platform Engineer", company: "Birch", status: "done", score: 81, verdict: "strong" }, { posting: 21, title: "Data Analyst", company: "Elm", status: done === 2 ? "done" : "scoring", score: 60, verdict: "maybe" }] } });
    await shown();
    await screen.findByRole("button", { name: "Score the best 3 here" });
    fake.batchEvents = [batch(1), batch(2)];
    fireEvent.click(screen.getByRole("button", { name: "Score the best 3 here" }));
    fake.postings = fake.postings.map((p) => (p.id === 20 ? { ...p, score: 81, verdict: "strong" as const } : p));
    await waitFor(() => expect(rowOf(document.body, /Platform Engineer/).querySelector(".sc")!.textContent).toContain("81"));
    expect(all().indexOf("Platform Engineer")).toBeLessThan(2);
  });

  test("score on a row scores that posting", async () => {
    const list = await shown();
    fireEvent.click(screen.getByRole("button", { name: "Score Platform Engineer, Birch" }));
    await waitFor(() => expect(fake.body("POST /api/postings/area/score")).toEqual({ posting: 20 }));
    expect(list).toBeTruthy();
  });

  test("when nothing in the area is waiting the button says so and still answers when pressed", async () => {
    fake.postings = fake.postings.filter((p) => p.score !== null);
    render(<App />);
    await screen.findByText("2 postings in this map area");
    expect(screen.getByRole("button", { name: "All scored here" })).toBeTruthy();
  });

  test("with no posting in the area the button says there is nothing to score", async () => {
    fake.postings = [];
    render(<App />);
    expect(await screen.findByRole("button", { name: "Nothing to score here" })).toBeTruthy();
  });

  test("a batch that is already running when the page opens is followed, and a second click says so", async () => {
    fake.batchEvents = [{ kind: "batch", batch: { id: "b9", state: "running", startedAt: "x", total: 3, done: 1, failed: 0, canceled: 0, error: null, items: [{ posting: 20, title: "Platform Engineer", company: "Birch", status: "scoring" }] } }];
    await shown();
    expect(await screen.findByText("Scoring 1 of 3")).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Scoring…" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Postings are being scored already/);
    expect(fake.calls.filter((c) => c === "POST /api/postings/area/score")).toHaveLength(0);
  });

  test("Stop is there while the batch runs, and asks the server to cancel what is left", async () => {
    await shown();
    await screen.findByRole("button", { name: "Score the best 3 here" });
    fake.batchEvents = [{ kind: "batch", batch: { id: "b1", state: "running", startedAt: "x", total: 2, done: 0, failed: 0, canceled: 0, error: null, items: [{ posting: 20, title: "Platform Engineer", company: "Birch", status: "scoring" }] } }];
    fireEvent.click(screen.getByRole("button", { name: "Score the best 3 here" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/score/stop"));
  });

  test("without golem the button still tries and shows the server's sentence in place", async () => {
    fake.today = { ...fake.today, golem: { available: false, reason: "golem is not running here" } };
    fake.scoreStatus = 503;
    await shown();
    expect(screen.getByText(/golem is not available: golem is not running here\. Scoring and the job-site search wait for it/)).toBeTruthy();
    const button = (await screen.findByRole("button", { name: "Score the best 3 here" })) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/golem is not available: golem did not answer/);
  });

  test("without a confirmed profile it says so with a way to the profile, and the button stays", async () => {
    fake.today = { ...fake.today, confirmed: false };
    await shown();
    const note = await screen.findByText(/Nothing is scored until you confirm a profile/);
    expect(within(note.closest("p")!).getByRole("link", { name: "Open the profile" }).getAttribute("href")).toBe("#profile");
    expect((await screen.findByRole("button", { name: "Score the best 3 here" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("when the list does not follow the map the button scores the best anywhere", async () => {
    window.localStorage.setItem("newmonday-follow", "0");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^Score the best \d+$/ }));
    await waitFor(() => expect(fake.body("POST /api/postings/area/score")).toEqual({ limit: 3 }));
  });
});

describe("the brief card beside the map", () => {
  test("folds to its headline when the list and the map share the screen, and \"read the brief\" opens it", async () => {
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    const body = document.querySelector(".t-brief")!.parentElement as HTMLElement;
    expect(body.hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "read the brief" }));
    expect(body.hidden).toBe(false);
    expect(screen.getByRole("button", { name: "fold the brief" })).toBeTruthy();
  });

  test("on a list-only screen the whole brief is there, with no fold", async () => {
    width(1024);
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(screen.queryByRole("button", { name: "read the brief" })).toBeNull();
    expect((document.querySelector(".t-brief")!.parentElement as HTMLElement).hidden).toBe(false);
  });
});

describe("the dismissed ones", () => {
  test("show: dismissed lists what was sent away, and it can be brought back", async () => {
    await shown();
    fireEvent.click(await dismissedLink());
    const list = await screen.findByRole("list", { name: "Dismissed matches" });
    expect(titles(list)).toEqual(["Dismissed Engineer"]);
    fireEvent.click(rowOf(list, /Dismissed Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "Bring it back" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/4/restore"));
  });

  test("the dismissed link is in the list head with its count, and the way back is there; with nothing dismissed there is no link", async () => {
    await shown();
    const link = await dismissedLink();
    expect(link.textContent).toBe("1 dismissed");
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
    fireEvent.click(link);
    expect(await screen.findByText("1 dismissed posting")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "back to the jobs" }));
    expect(await screen.findByText("5 postings in this map area")).toBeTruthy();
    cleanup();
    fake.dismissed = [];
    await shown();
    await waitFor(() => expect(fake.calls).toContain("GET /api/postings/dismissed"));
    expect(screen.queryByRole("button", { name: /dismissed posting/ })).toBeNull();
  });
});

describe("the page when the server does not answer", () => {
  test("says so and offers to try again", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (String(input).startsWith("/api/postings/area") ? Response.json({ error: "database is locked" }, { status: 500 }) : real(input, init))));
    render(<App />);
    expect((await screen.findByText(/The postings could not be read: database is locked/)).textContent).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the view switch: list · list + map · map", () => {
  test("list on a narrow screen, list + map on a wide one", async () => {
    width(1024);
    const a = render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(split().className).toContain("l-list");
    expect(view("list").getAttribute("aria-pressed")).toBe("true");
    a.unmount();
    width(1440);
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(split().className).toContain("l-split");
    expect(view("split").getAttribute("aria-pressed")).toBe("true");
  });

  test("the choice is remembered on this machine", async () => {
    const a = render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    fireEvent.click(view("map"));
    expect(split().className).toContain("l-map");
    expect(window.localStorage.getItem("newmonday-layout")).toBe("map");
    a.unmount();
    width(1440);
    render(<App />);
    await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(split().className).toContain("l-map");
  });

  test("every mode has the same list, and a blocked storage does not break the switch", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const list = await shown();
    fireEvent.click(view("split"));
    expect(split().className).toContain("l-split");
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    set.mockRestore();
  });
});

const inGent = (id: number) => {
  fake.postings = fake.postings.map((p) => (p.id === id ? { ...p, city: "Gent", lat: GENT.lat, lng: GENT.lng } : p));
};

describe("the drawer", () => {
  test("opens a match with everything it holds, and the actions", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    await within(drawer).findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    expect(drawer.textContent).toContain("Acme · Gent · posted 3 d ago");
    expect(within(drawer).getByRole("group", { name: "Score 91 of 100, strong" })).toBeTruthy();
    expect(within(drawer).getByText("Uses SQL and Python every day")).toBeTruthy();
    expect(within(drawer).getByText(/Asks for Kafka/)).toBeTruthy();
    expect(within(drawer).getByRole("heading", { name: "Why it fits" })).toBeTruthy();
    expect(within(drawer).getByRole("heading", { name: "What is missing" })).toBeTruthy();
    expect(drawer.querySelector("pre")!.textContent).toBe("Build the nightly pipeline.\n\n- SQL\n- Python");
    expect(within(drawer).getByRole("link", { name: "Prepare application" }).getAttribute("href")).toBe("#studio/1");
    expect(within(drawer).getByRole("button", { name: "To pipeline" })).toBeTruthy();
    expect(within(drawer).getByRole("button", { name: "Not for me" })).toBeTruthy();
    const original = within(drawer).getByRole("link", { name: /Open the original/ });
    expect(original.getAttribute("href")).toBe("https://jobs.example.test/1");
    expect(original.getAttribute("rel")).toBe("noopener noreferrer");
    expect(original.getAttribute("target")).toBe("_blank");
    expect(within(drawer).getByText(/from/).textContent).toContain("Greenhouse, also on Lever");
  });

  test("takes focus when it opens, and opening it marks the match seen", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    expect(document.activeElement).toBe(drawer);
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/1/seen"));
  });

  test("Escape closes it and focus returns to the row", async () => {
    const list = await shown();
    const r = rowOf(list, /Analytics Engineer/);
    r.focus();
    fireEvent.click(r);
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(r.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(r);
    expect(r.getAttribute("aria-current")).toBeNull();
  });

  test("the close button closes it too, and focus returns to the row", async () => {
    const list = await shown();
    const r = rowOf(list, /Senior Data Engineer/);
    fireEvent.click(r);
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(r);
  });

  test("the list keeps its place: the same list, the same scroll position, open and closed", async () => {
    const list = await shown();
    const rows = list.closest(".t-rows") as HTMLElement;
    rows.scrollTop = 120;
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(screen.getByRole("list", { name: "Scored postings, best score first" })).toBe(list);
    expect(rows.scrollTop).toBe(120);
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    expect(screen.getByRole("list", { name: "Scored postings, best score first" })).toBe(list);
    expect(rows.scrollTop).toBe(120);
  });

  test("opening another match while one is open shows the other", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Analytics Engineer" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  test("the posting's text is data from the web: markup in it is shown as it is", async () => {
    fake.details[1] = { ...fake.details[1]!, text: '<img src=x onerror="alert(1)"> <b>bold</b>' };
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText(/bold/);
    expect(drawer.querySelector("pre")!.textContent).toBe('<img src=x onerror="alert(1)"> <b>bold</b>');
    expect(drawer.querySelector("pre img, pre b")).toBeNull();
  });

  test("a posting scored on its title only, with an old score, says both, and can be scored again", async () => {
    inGent(3);
    const list = await shown();
    fireEvent.click(rowOf(list, /Software Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText(/golem gave no reasons/);
    expect(within(drawer).getByText(/your profile changed since golem read this/)).toBeTruthy();
    expect(within(drawer).getByText(/golem scored the title, company and place only/)).toBeTruthy();
    expect(within(drawer).getByText(/newMonday has no text for this posting/)).toBeTruthy();
    expect(within(drawer).queryByRole("link", { name: /Open the original/ })).toBeNull();
    fireEvent.click(within(drawer).getByRole("button", { name: "score again" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/postings/area/score"));
    expect(fake.body("POST /api/postings/area/score")).toEqual({ posting: 3 });
  });

  test("score again says why when golem is not there, in the drawer", async () => {
    fake.scoreStatus = 503;
    inGent(3);
    const list = await shown();
    fireEvent.click(rowOf(list, /Software Engineer/));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "score again" }));
    expect((await within(drawer).findByRole("alert")).textContent).toMatch(/golem is not available: golem did not answer/);
  });

  test("an ad the feed closed says so", async () => {
    fake.details[1] = { ...fake.details[1]!, adClosed: true };
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText("ad closed");
    expect(within(drawer).getByText(/the feed no longer lists it/)).toBeTruthy();
  });

  test("a match that cannot be read says so, in the drawer", async () => {
    delete fake.details[1];
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    expect((await within(drawer).findByRole("alert")).textContent).toContain("not the answer expected");
    expect(within(drawer).getByRole("button", { name: "Close the match" })).toBeTruthy();
  });

  test("To pipeline moves the match, says so, closes the drawer and takes it off the list", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "To pipeline" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/1/pipeline"));
    expect(await screen.findByText("On the pipeline at “saved”.")).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Scored postings, best score first" })).queryByRole("button", { name: /Senior Data Engineer/ })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Not for me sends it to the dismissed filter", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Analytics Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "Not for me" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/2/dismiss"));
    expect(await screen.findByText(/Hidden\. The “dismissed” link above the list brings it back/)).toBeTruthy();
    fireEvent.click(await dismissedLink());
    const dismissed = await screen.findByRole("list", { name: "Dismissed matches" });
    expect(titles(dismissed)).toContain("Analytics Engineer");
  });

  test("an action that fails says why in the drawer and keeps it open", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (String(input).endsWith("/pipeline") ? Response.json({ error: "no such match" }, { status: 404 }) : real(input, init))));
    const list = await shown();
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    fireEvent.click(await screen.findByRole("button", { name: "To pipeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe("no such match");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("passes an axe check with the list, and with the drawer open", async () => {
    const a = render(<App />);
    const list = await screen.findByRole("list", { name: "Scored postings, best score first" });
    expect(await violations(a.container)).toEqual([]);
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    await screen.findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    expect(await violations(a.container)).toEqual([]);
    fireEvent.click(view("split"));
    expect(await violations(a.container)).toEqual([]);
  });

  test("the card says when the place is approximate: for a posting with a score and for one without", async () => {
    fake.postings = fake.postings.map((p) => (p.id === 20 ? { ...p, approx: true, placeHow: "office" } : p));
    fake.matches = fake.matches.map((m) => (m.posting === 1 ? { ...m, approx: true } : m));
    fake.details[1] = { ...fake.details[1]!, approx: true };
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    expect((await screen.findByRole("dialog", { name: "Platform Engineer, Birch" })).textContent).toContain("Gent (place is approximate)");
    fireEvent.click(rowOf(list, /Senior Data Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Senior Data Engineer, Acme" });
    await within(drawer).findByRole("heading", { level: 2, name: "Senior Data Engineer" });
    expect(drawer.textContent).toContain("place is approximate");
  });

  test("a posting without a score opens a drawer with the quick estimate and Score this posting", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    expect(within(drawer).getByRole("group", { name: "Not scored, the quick estimate says looks close" })).toBeTruthy();
    expect(drawer.textContent).toContain("Not scored yet.");
    expect(drawer.textContent).toContain("without the model");
    expect(fake.calls.some((c) => c.startsWith("GET /api/matches/20"))).toBe(false);
    fireEvent.click(within(drawer).getByRole("button", { name: "Score this posting" }));
    await waitFor(() => expect(fake.body("POST /api/postings/area/score")).toEqual({ posting: 20 }));
  });

  test("an unscored posting can be taken to the pipeline", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    fireEvent.click(within(drawer).getByRole("button", { name: "To pipeline" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/20/pipeline"));
    expect(await screen.findByText("On the pipeline at “saved”.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Not for me on an unscored posting hides it, the dismissed filter shows it, Bring it back undoes it", async () => {
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Not for me" }));
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/20/dismiss"));
    expect(await screen.findByText(/Hidden\. The “dismissed” link above the list brings it back/)).toBeTruthy();
    fireEvent.click(await dismissedLink());
    const gone = await screen.findByRole("list", { name: "Postings not scored yet, best estimate first" });
    expect(titles(gone)).toContain("Platform Engineer");
    fireEvent.click(rowOf(gone, /Platform Engineer/));
    const again = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    const back = await within(again).findByRole("button", { name: "Bring it back" });
    expect(within(again).queryByRole("button", { name: "Not for me" })).toBeNull();
    fireEvent.click(back);
    await waitFor(() => expect(fake.calls).toContain("POST /api/matches/20/restore"));
    expect(await screen.findByText("Back in the list.")).toBeTruthy();
  });

  test("the drawer of an unscored posting shows the posting: company, place, age, source, the text as plain text and the original link", async () => {
    fake.postingTexts[20] = "We build things.\n<b>not bold</b><img src=x onerror=alert(1)>";
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    await within(drawer).findByText("Read the posting's text");
    expect(fake.calls).toContain("GET /api/postings/20");
    const pre = drawer.querySelector("pre")!;
    expect(pre.textContent).toBe("We build things.\n<b>not bold</b><img src=x onerror=alert(1)>");
    expect(pre.querySelector("b, img")).toBeNull();
    expect(drawer.textContent).toContain("Birch");
    expect(drawer.textContent).toContain("posted 4 d ago");
    expect(drawer.textContent).toContain("from Lever");
    expect(drawer.textContent).toContain("Plain text, as the feed gave it.");
    const link = within(drawer).getByRole("link", { name: "Open the original ↗" });
    expect(link.getAttribute("href")).toBe("https://jobs.example.test/p/20");
    expect(within(drawer).getByRole("button", { name: "Score this posting" })).toBeTruthy();
  });

  test("when the posting cannot be read the drawer still scores and says so", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (/^\/api\/postings\/\d+$/.test(String(input)) ? Response.json({ error: "database is locked" }, { status: 500 }) : real(input, init))));
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    const drawer = await screen.findByRole("dialog", { name: "Platform Engineer, Birch" });
    await within(drawer).findByText(/database is locked/);
    expect(within(drawer).getByRole("button", { name: "Score this posting" })).toBeTruthy();
  });

  test("the drawer of an unscored posting says where the address came from, when the server says so", async () => {
    fake.postings = fake.postings.map((p) => (p.id === 20 ? { ...p, placeSource: "osm" } : p));
    const list = await shown();
    fireEvent.click(rowOf(list, /Platform Engineer/));
    expect((await screen.findByRole("dialog")).textContent).toContain("address from OpenStreetMap");
  });

  test("a place kind the page does not know reads as city only, and a district is still on the map, dashed", async () => {
    fake.postings = [...fake.postings, post(60, { title: "District Engineer", placeHow: "district", hasAddress: false, approx: true, estimate: 50 }), cityOnly(61, { title: "Odd Engineer", placeHow: "parcel" })];
    const list = await shown();
    expect(rowOf(list, /Odd Engineer/).textContent).toContain("city only");
    expect(rowOf(list, /District Engineer/).textContent).toContain("place is approximate");
    await waitFor(() => expect(state.map).not.toBeNull());
    state.map!.zoom = 12;
    await act(async () => state.map!.fire("moveend"));
    await waitFor(() => expect(document.querySelector(".mp.tg.approx")).toBeTruthy());
  });
});

describe("the line under the list: search", () => {
  test("Search more sources: running, then finished with the new finds, and the list is read again", async () => {
    const run = search("running", [site("startupjobs", { status: "running" }), site("hitprace", { status: "waiting" })]);
    fake.searchEvents = [run, search("done", [site("startupjobs"), site("hitprace", { added: 0, duplicates: 0 })])];
    await shown();
    const asked = fake.calls.filter(isList).length;
    const button = screen.getByRole("button", { name: "Search more sources" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(fake.calls).toContain("POST /api/mcp/search"));
    const head = await screen.findByText("Search finished: 3 new finds");
    const box = head.closest(".t-job") as HTMLElement;
    expect(within(box).getByText(/StartupJobs\.cz/).closest("li")!.textContent).toContain("3 new finds, 1 already known");
    expect(within(box).getByText(/Hitprace\.cz/).closest("li")!.textContent).toContain("nothing new");
    await waitFor(() => expect(fake.calls.filter(isList).length).toBeGreaterThan(asked));
    expect(screen.getByRole("button", { name: "Search more sources" })).toBeTruthy();
  });

  test("a search under way shows each site, and a second click says so instead of starting another", async () => {
    fake.mcp = { mcp: mcpState(), search: search("running", [site("startupjobs", { status: "running" }), site("hitprace", { status: "waiting" })]) };
    fake.searchEvents = [fake.mcp.search!];
    await shown();
    await screen.findByText("Searching the job sites…");
    expect(within(searchBox()).getByText(/StartupJobs\.cz/).closest("li")!.textContent).toContain("searching…");
    expect(within(searchBox()).getByText(/Hitprace\.cz/).closest("li")!.textContent).toContain("waiting");
    const button = screen.getByRole("button", { name: "Searching…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/A search of the job sites is running/);
    expect(fake.calls).not.toContain("POST /api/mcp/search");
  });

  test("one site that failed is red and says why; the other still counts", async () => {
    fake.searchEvents = [search("done", [site("startupjobs"), site("hitprace", { status: "failed", added: 0, reason: "Hitprace.cz did not answer within 180 seconds" })])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    const head = await screen.findByText("Search finished, Hitprace.cz failed · 3 new finds");
    const box = head.closest(".t-job") as HTMLElement;
    const failed = within(box).getByText("Hitprace.cz").closest("li")!;
    expect(failed.className).toBe("bad");
    expect(failed.textContent).toContain("failed: Hitprace.cz did not answer within 180 seconds");
    expect(within(box).getByText("StartupJobs.cz").closest("li")!.className).toBe("ok");
  });

  test("when today's cap is reached it says so before the click, and the click says it per site", async () => {
    fake.mcp = { mcp: mcpState({ sites: [{ id: "startupjobs", name: "StartupJobs.cz", enabled: true, remainingToday: 0, searchedToday: 6 }, { id: "hitprace", name: "Hitprace.cz", enabled: true, remainingToday: 0, searchedToday: 6 }] }), search: null };
    const capped = site("startupjobs", { status: "skipped", capped: true, searches: 0, added: 0, reason: "today's cap of 6 searches on this site is reached" });
    fake.searchEvents = [search("done", [capped, { ...capped, site: "hitprace", name: "Hitprace.cz" }])];
    await shown();
    expect(await screen.findByText(/Today's searches are used up on every job site \(6 a site\)/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Search more sources" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    const head = await screen.findByText("Nothing was searched");
    const box = head.closest(".t-job") as HTMLElement;
    expect(within(box).getAllByText(/today's cap of 6 searches on this site is reached/)).toHaveLength(2);
    expect(box.querySelector("li.warn")).toBeTruthy();
  });

  test("without golem the search says so, site by site", async () => {
    fake.today = { ...fake.today, golem: { available: false, reason: "golem is not running here" } };
    const why = "golem is not reachable (golem is not running here)";
    fake.searchEvents = [search("done", [site("startupjobs", { status: "skipped", added: 0, reason: why }), site("hitprace", { status: "skipped", added: 0, reason: why })])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    const head = await screen.findByText("Nothing was searched");
    expect(within(head.closest(".t-job") as HTMLElement).getAllByText(/not searched: golem is not reachable/)).toHaveLength(2);
  });

  test("when every job site is switched off it says so, with a way to Sources", async () => {
    fake.mcp = { mcp: mcpState({ sites: [{ id: "startupjobs", name: "StartupJobs.cz", enabled: false, remainingToday: 6, searchedToday: 0 }, { id: "hitprace", name: "Hitprace.cz", enabled: false, remainingToday: 6, searchedToday: 0 }] }), search: null };
    await shown();
    const note = await screen.findByText(/Every job site is switched off/);
    expect(within(note.closest("p")!).getByRole("link", { name: "Open Sources" }).getAttribute("href")).toBe("#admin/sources/sites");
  });

  test("a refused search says why", async () => {
    fake.searchStart = { status: 409, body: "a search of the job sites is already running" };
    fake.searchEvents = [search("running", [])];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Search more sources" }));
    expect((await screen.findByRole("alert")).textContent).toBe("a search of the job sites is already running");
  });
});

describe("fixtures", () => {
  test("detail() carries a match's reasons and gaps", () => {
    expect(detail(row(1)).reasons).toHaveLength(2);
  });
});
