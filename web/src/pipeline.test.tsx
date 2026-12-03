/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { STAGES, type Application, type Stage } from "./api.ts";
import { App } from "./app.tsx";
import { dueOf, laneOf, moveIn, shortDate } from "./pipeline.tsx";

const card = (id: number, title: string, stage: Stage, position: number, extra: Partial<Application> = {}): Application => ({
  id,
  posting: id,
  title,
  company: `Co ${id}`,
  place: "Prague",
  url: `https://example.test/${id}`,
  stage,
  position,
  note: "",
  nextStep: "",
  nextDate: null,
  stageSince: "2026-11-20T10:00:00Z",
  days: 3,
  history: [{ from: null, to: stage, at: "2026-11-20T10:00:00Z" }],
  ...extra,
});
const START = (): Application[] => [
  card(1, "Data Engineer", "saved", 0, { nextStep: "Send CV", nextDate: "2026-11-20" }),
  card(2, "Analytics Engineer", "saved", 1, { nextStep: "Call Jana", nextDate: "2026-11-29", days: 1 }),
  card(3, "Platform Engineer", "applied", 0, { nextDate: "2026-12-10", nextStep: "Wait" }),
  card(4, "Staff Engineer", "interview", 0, { days: 0 }),
];

let apps: Application[] = [];
const calls: string[] = [];
const bodyOf = (init?: RequestInit) => (init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : {});

beforeEach(() => {
  apps = START();
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url} ${init?.body ?? ""}`.trim());
      const board = () => Response.json({ today: "2026-11-29", stages: STAGES, applications: apps });
      if (url === "/api/applications" && method === "GET") return board();
      if (url === "/api/applications" && method === "POST") {
        const b = bodyOf(init);
        apps = [...apps, card(50, b["title"], "saved", apps.filter((a) => a.stage === "saved").length, { company: b["company"], url: b["url"] ?? null, days: 0 })];
        return board();
      }
      const m = /^\/api\/applications\/(\d+)(\/move)?$/.exec(url);
      if (m) {
        const id = Number(m[1]);
        if (m[2]) apps = moveIn(apps, id, bodyOf(init)["stage"], bodyOf(init)["index"]);
        else if (method === "PATCH") apps = apps.map((a) => (a.id === id ? { ...a, ...bodyOf(init) } : a));
        else if (method === "DELETE") apps = apps.filter((a) => a.id !== id);
        return board();
      }
      return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 2, applications: apps.length, feeds: 0, snapshot: null, scope: "near" });
    }),
  );
  window.location.hash = "#pipeline";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const lane = (stage: string) => screen.getByRole("region", { name: new RegExp(`^${stage}`, "i") });
const titles = (stage: string) => within(lane(stage)).queryAllByRole("button").map((b) => within(b).getByText(/Engineer/).textContent);
const dnd = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: "", dropEffect: "" } });
/** jsdom has no DragEvent, so the pointer position goes onto the event by hand. */
const dragAt = (type: "dragOver" | "drop", el: Element, y: number) => {
  const ev = createEvent[type](el, dnd());
  Object.defineProperty(ev, "clientY", { value: y });
  fireEvent(el, ev);
};
const ready = async () => await screen.findByText("Data Engineer");

describe("the board helpers", () => {
  test("moveIn keeps positions dense within and between lanes", () => {
    const a = [card(1, "A", "saved", 0), card(2, "B", "saved", 1), card(3, "C", "saved", 2), card(4, "X", "applied", 0)];
    const within_ = moveIn(a, 3, "saved", 0);
    expect(laneOf(within_, "saved").map((c) => [c.title, c.position])).toEqual([["C", 0], ["A", 1], ["B", 2]]);
    const between = moveIn(a, 1, "applied", 1);
    expect(laneOf(between, "saved").map((c) => [c.title, c.position])).toEqual([["B", 0], ["C", 1]]);
    expect(laneOf(between, "applied").map((c) => [c.title, c.position, c.stage])).toEqual([["X", 0, "applied"], ["A", 1, "applied"]]);
    expect(laneOf(moveIn(a, 4, "applied", 99), "applied").map((c) => c.title)).toEqual(["X"]);
    expect(between).toHaveLength(4);
  });

  test("dates", () => {
    expect(shortDate("2026-12-01")).toBe("1 Dec");
    expect(dueOf(card(1, "A", "saved", 0, { nextDate: "2026-11-28" }), "2026-11-29")).toBe("late");
    expect(dueOf(card(1, "A", "saved", 0, { nextDate: "2026-11-29" }), "2026-11-29")).toBe("today");
    expect(dueOf(card(1, "A", "saved", 0, { nextDate: "2026-11-30" }), "2026-11-29")).toBeNull();
    expect(dueOf(card(1, "A", "closed", 0, { nextDate: "2026-11-01" }), "2026-11-29")).toBeNull();
  });
});

describe("the Pipeline screen", () => {
  test("shows six columns, each card with company, place, next step, days in the stage, and marks the overdue ones", async () => {
    render(<App />);
    await ready();
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby")).filter((l) => l?.startsWith("lane-"))).toEqual(STAGES.map((s) => `lane-${s}`));
    const first = screen.getByRole("button", { name: /Data Engineer/ });
    expect(first.textContent).toContain("Co 1 · Prague");
    expect(first.textContent).toContain("Send CV · 20 Nov");
    expect(first.textContent).toContain("overdue");
    expect(first.textContent).toContain("3 days in saved");
    expect(screen.getByRole("button", { name: /Analytics Engineer/ }).textContent).toContain("due today");
    expect(screen.getByRole("button", { name: /Analytics Engineer/ }).textContent).toContain("1 day in saved");
    expect(screen.getByRole("button", { name: /Platform Engineer/ }).textContent).not.toMatch(/overdue|due today/);
    expect(screen.getByRole("button", { name: /Staff Engineer/ }).textContent).toContain("new in interview today");
    expect(screen.getByText("// champagne goes here")).toBeTruthy();
    expect(titles("saved")).toEqual(["Data Engineer", "Analytics Engineer"]);
    // the header counter is the server's
    expect(screen.getByTitle("2 need you").textContent).toBe("2");
  });

  test("a card taken to the board without a score says \"not scored\"; a scored one shows its score", async () => {
    apps = START().map((a) => (a.id === 3 ? { ...a, score: 72, verdict: "strong" } : { ...a, score: null, verdict: null }));
    render(<App />);
    await ready();
    expect(screen.getByRole("button", { name: /Platform Engineer/ }).textContent).toContain("score 72");
    expect(screen.getByRole("button", { name: /Data Engineer/ }).textContent).toContain("not scored");
  });

  test("a card whose ad closed stays on the board and says so", async () => {
    apps = START().map((a) => (a.id === 3 ? { ...a, adClosed: true } : a));
    render(<App />);
    await ready();
    expect(screen.getByRole("button", { name: /Platform Engineer/ }).textContent).toContain("ad closed");
    expect(screen.getByRole("button", { name: /Data Engineer/ }).textContent).not.toContain("ad closed");
    fireEvent.click(screen.getByRole("button", { name: /Platform Engineer/ }));
    const side = screen.getByRole("complementary", { name: /Platform Engineer at Co 3/ });
    expect(within(side).getByText("the feed no longer lists it")).toBeTruthy();
  });

  test("an empty board says so, in the tone of the mock", async () => {
    apps = [];
    render(<App />);
    await screen.findByText(/Nothing in the pipeline yet/);
    expect(screen.getAllByText("// empty").length).toBe(5);
  });

  test("a server that does not answer shows the error and no board crash", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("500");
  });

  test("dragging a card to another column moves it there, at the place it was dropped", async () => {
    render(<App />);
    await ready();
    const li = screen.getByRole("button", { name: /Data Engineer/ }).closest("li") as HTMLElement;
    const dt = dnd();
    fireEvent.dragStart(li, dt);
    dragAt("dragOver", lane("applied"), 0);
    expect(lane("applied").className).toContain("over");
    dragAt("drop", lane("applied"), 0);
    await waitFor(() => expect(titles("applied")).toEqual(["Data Engineer", "Platform Engineer"]));
    expect(titles("saved")).toEqual(["Analytics Engineer"]);
    expect(calls).toContain('POST /api/applications/1/move {"stage":"applied","index":0}');
  });

  test("dragging within a column reorders, and a drop at the bottom goes last", async () => {
    render(<App />);
    await ready();
    const li = screen.getByRole("button", { name: /Data Engineer/ }).closest("li") as HTMLElement;
    const dt = dnd();
    fireEvent.dragStart(li, dt);
    dragAt("dragOver", lane("saved"), 50);
    dragAt("drop", lane("saved"), 50);
    await waitFor(() => expect(titles("saved")).toEqual(["Analytics Engineer", "Data Engineer"]));
    expect(calls).toContain('POST /api/applications/1/move {"stage":"saved","index":1}');
  });

  test("a drag that is not a card is left alone", async () => {
    render(<App />);
    await ready();
    fireEvent.dragOver(lane("offer"), dnd());
    fireEvent.drop(lane("offer"), dnd());
    expect(calls.filter((c) => c.includes("move"))).toEqual([]);
  });

  test("keyboard: space lifts, arrows move between columns and places, space drops, the focus stays on the card", async () => {
    render(<App />);
    await ready();
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
    screen.getByRole("button", { name: /Data Engineer/ }).focus();
    press(" ");
    expect(screen.getByRole("button", { name: /Data Engineer/ }).getAttribute("aria-pressed")).toBe("true");
    press("ArrowRight");
    press("ArrowRight");
    expect(screen.getByText(/Data Engineer: Applied, place 1 of 2/)).toBeTruthy();
    press("ArrowDown");
    expect(screen.getByText(/Data Engineer: Applied, place 2 of 2/)).toBeTruthy();
    expect(calls.filter((c) => c.includes("move"))).toEqual([]);
    press(" ");
    await waitFor(() => expect(titles("applied")).toEqual(["Platform Engineer", "Data Engineer"]));
    expect(calls).toContain('POST /api/applications/1/move {"stage":"applied","index":1}');
    await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toContain("Data Engineer"));
    expect(screen.getByText(/Dropped\. Data Engineer: Applied/)).toBeTruthy();
  });

  test("keyboard: the first and last column are walls, up and down stay in the column, escape puts the card back", async () => {
    render(<App />);
    await ready();
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
    screen.getByRole("button", { name: /Data Engineer/ }).focus();
    press(" ");
    press("ArrowLeft");
    press("ArrowUp");
    expect(screen.getByText(/Data Engineer: Saved, place 1 of 2/)).toBeTruthy();
    press("ArrowDown");
    press("ArrowDown");
    expect(screen.getByText(/Data Engineer: Saved, place 2 of 2/)).toBeTruthy();
    press("ArrowRight");
    press("Escape");
    expect(titles("saved")).toEqual(["Data Engineer", "Analytics Engineer"]);
    expect(screen.getByText("Put Data Engineer back.")).toBeTruthy();
    expect(calls.filter((c) => c.includes("move"))).toEqual([]);
  });

  test("a card opens a side panel with the link, the history, the note, and moves from its menu", async () => {
    apps = START().map((a) => (a.id === 3 ? { ...a, history: [...a.history, { from: "saved" as Stage, to: "applied" as Stage, at: "2026-11-22T09:00:00Z" }] } : a));
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Platform Engineer/ }));
    const side = screen.getByRole("complementary", { name: /Platform Engineer at Co 3/ });
    expect(within(side).getByRole("link", { name: "the posting" }).getAttribute("href")).toBe("https://example.test/3");
    expect(within(side).getByText(/Saved → Applied/)).toBeTruthy();
    expect(within(side).getByText(/added to Applied/)).toBeTruthy();
    expect(document.activeElement).toBe(within(side).getByRole("heading", { name: "Platform Engineer" }));
    fireEvent.change(within(side).getByLabelText("Move to"), { target: { value: "interview" } });
    await waitFor(() => expect(titles("interview")).toEqual(["Staff Engineer", "Platform Engineer"]));
    expect(calls).toContain(`POST /api/applications/3/move {"stage":"interview","index":${Number.MAX_SAFE_INTEGER}}`);
  });

  test("saves the note, the next step and the next date", async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Staff Engineer/ }));
    const side = screen.getByRole("complementary", { name: /Engineer at Co/ });
    const save = within(side).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(side).getByLabelText("Note"), { target: { value: "Ask about the team" } });
    fireEvent.change(within(side).getByLabelText("Next step"), { target: { value: "Prepare" } });
    fireEvent.change(within(side).getByLabelText("Next date"), { target: { value: "2026-12-03" } });
    fireEvent.click(save);
    await waitFor(() => expect(calls).toContain('PATCH /api/applications/4 {"note":"Ask about the team","nextStep":"Prepare","nextDate":"2026-12-03"}'));
    await waitFor(() => expect(within(side).getByText("saved")).toBeTruthy());
    expect(screen.getByRole("button", { name: /Staff Engineer/ }).textContent).toContain("Prepare · 3 Dec");
  });

  test("escape and close hide the panel and the focus goes back to the card", async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Staff Engineer/ }));
    fireEvent.keyDown(screen.getByRole("complementary", { name: /Engineer at Co/ }), { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: /Engineer at Co/ })).toBeNull();
    expect(document.activeElement?.textContent).toContain("Staff Engineer");
  });

  test("deleting asks twice", async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Staff Engineer/ }));
    fireEvent.click(screen.getByRole("button", { name: "delete this card" }));
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete it" }));
    await waitFor(() => expect(screen.queryByText("Staff Engineer")).toBeNull());
    expect(calls).toContain("DELETE /api/applications/4");
  });

  test("adds a posting by hand to Saved", async () => {
    render(<App />);
    await ready();
    const add = screen.getByRole("button", { name: "Add to saved" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Backend Engineer" } });
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Wolt" } });
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: "https://wolt.test/9" } });
    fireEvent.click(add);
    await waitFor(() => expect(titles("saved")).toEqual(["Data Engineer", "Analytics Engineer", "Backend Engineer"]));
    expect(calls).toContain('POST /api/applications {"title":"Backend Engineer","company":"Wolt","url":"https://wolt.test/9"}');
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
  });

  test("passes an axe check, with a panel open and a card lifted", async () => {
    const { container } = render(<App />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Analytics Engineer/ }));
    fireEvent.keyDown(screen.getByRole("button", { name: /Data Engineer/ }), { key: " " });
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("passes an axe check when empty", async () => {
    apps = [];
    const { container } = render(<App />);
    await screen.findByText(/Nothing in the pipeline yet/);
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("the interview of a card", () => {
  test("a card with a date links to its pack, and the panel saves the interview fields", async () => {
    apps = [card(1, "Data Engineer", "interview", 0, { interview: { date: "2026-12-03", time: "10:00", minutes: 60, round: 2, rounds: 3, kind: "technical", place: "online" } }), card(2, "Analyst", "applied", 0)];
    const { container } = render(<App />);
    await ready();
    const prep = screen.getAllByRole("link", { name: /^prep/ });
    expect(prep).toHaveLength(1);
    expect(prep[0]?.getAttribute("href")).toBe("#prep/a/1");
    fireEvent.click(screen.getByRole("button", { name: /Analyst/ }));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-09" } });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "technical" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the interview" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH /api/applications/2") && c.includes('"interviewDate":"2026-12-09"') && c.includes('"interviewKind":"technical"'))).toBe(true));
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
