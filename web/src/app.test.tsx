/// <reference types="node" />
import { act, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { readFileSync } from "node:fs";
import { ROUTES, matchOf, routeOf, todayMatchHash } from "./routes.ts";

const STATS = { read: 1234, inArea: 56, yourKind: 21, matches: 7, needsYou: 3, applications: 0, feeds: 4, snapshot: "2026-11-29T10:00:00Z", scope: "near" };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(STATS)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("routes", () => {
  test("a hash names a route, anything else is today", () => {
    expect(routeOf("#profile")).toBe("profile");
    expect(routeOf(todayMatchHash(12))).toBe("today");
    expect(matchOf(todayMatchHash(12))).toBe(12);
    expect(matchOf("#today")).toBeNull();
    expect(routeOf("#/profile")).toBe("profile");
    expect(routeOf("#today/matches")).toBe("today");
    expect(routeOf("#nope")).toBe("today");
    expect(routeOf("")).toBe("today");
  });

  test("the old #matches and #today/matches lead to Today: it holds the match list now", () => {
    expect(routeOf("#matches")).toBe("today");
    expect(routeOf("#today/matches")).toBe("today");
  });
});

describe("the shell", () => {
  test.each(ROUTES.map((r) => [r.key, r] as const))("renders the %s route under the header", async (key, route) => {
    window.location.hash = `#${key}`;
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(route.title);
    const links = screen.getAllByRole("link", { current: "page" });
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toContain(route.label);
    expect(links[0]!.closest("header")).toBeTruthy();
  });

  test("the header holds the wordmark, the nav, the sweep line, Sources and Profile", async () => {
    render(<App />);
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("link", { name: "newMonday, Today" })).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Screens" }));
    expect(nav.getAllByRole("link").map((a) => a.textContent?.replace(/\d+$/, ""))).toEqual(["Today", "Pipeline", "Interview prep"]);
    expect(within(screen.getByRole("navigation", { name: "Sources and profile" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Sources", "Profile"]);
    expect(within(header).getByText(/next sweep/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "run by golem" })).toBeTruthy();
  });

  test("the needs-you count sits on Today, and nothing of the old chrome is left", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTitle("3 need you").textContent).toBe("3"));
    expect(screen.getByTitle("3 need you").closest("a")!.getAttribute("href")).toBe("#today");
    for (const gone of [".stat", ".tty", ".tick", ".rail", ".foot", ".crumbline", ".prompt"]) expect(document.querySelector(gone)).toBeNull();
    expect(screen.queryByText(/job search/i)).toBeNull();
    expect(screen.queryByText(/nothing is sent without you/i)).toBeNull();
  });

  test("a failed feed puts a ! next to Sources", async () => {
    const feed = { feed: "a", name: "A", group: "boards", companies: 1, followed: 0, read: 0, near: 0, rok: 0, cz: 0, run: 0, lastRun: { asked: 1, answered: 0, postings: 0, error: "HTTP 500" }, lastGoodAt: null, ageHours: null, added: 0, closed: 0, warning: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.startsWith("/api/sources") ? Response.json({ feeds: [feed], funnel: {} }) : Response.json(STATS))),
    );
    render(<App />);
    expect((await screen.findByRole("img", { name: "1 feed needs a look" })).textContent).toBe("!");
  });

  test("follows the hash", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today");
    act(() => {
      window.location.hash = "#sources";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sources");
  });

  test("stays up when the server does not answer", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    expect(screen.getByRole("navigation", { name: "Screens" })).toBeTruthy();
    expect(screen.queryByTitle(/need/)).toBeNull();
  });

  test("passes an axe check", async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTitle("3 need you")).toBeTruthy());
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("the header", () => {
  test("the app box contains hidden text and cannot scroll, so the header never scrolls away", () => {
    const css = readFileSync(`${process.cwd()}/web/src/styles.css`, "utf8");
    const rule = /(?:^|\n)\.app\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/position:\s*relative/);
    expect(rule).toMatch(/overflow:\s*clip/);
  });
});
