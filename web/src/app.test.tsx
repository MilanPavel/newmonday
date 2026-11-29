import { act, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { ROUTES, routeOf } from "./routes.ts";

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
    expect(routeOf("#matches")).toBe("matches");
    expect(routeOf("#/profile")).toBe("profile");
    expect(routeOf("#nope")).toBe("today");
    expect(routeOf("")).toBe("today");
  });
});

describe("the shell", () => {
  test.each(ROUTES.map((r) => [r.key, r] as const))("renders the %s route", async (key, route) => {
    window.location.hash = `#${key}`;
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(route.title);
    expect(within(screen.getByRole("navigation")).getByRole("link", { name: route.label }).getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByRole("link", { current: "page" })).toHaveLength(1);
    // The footer prompt types the command of the screen.
    await waitFor(() => expect(screen.getByText(route.cmd, { selector: ".prompt span" })).toBeTruthy());
  });

  test("shows the six rail links, the badge and the counters from /api/stats", async () => {
    render(<App />);
    expect(screen.getAllByRole("link").filter((a) => a.closest(".nav"))).toHaveLength(6);
    expect(screen.getByRole("img", { name: "run by golem" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("1,234", { selector: ".stat b" })).toBeTruthy());
    expect(screen.getByText("56", { selector: ".stat b" })).toBeTruthy();
    // YOUR KIND is the count of postings with a title pre-score, not the matches table.
    expect(screen.getByText("21", { selector: ".stat b" })).toBeTruthy();
  });

  test("follows the hash", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(ROUTES[0].title);
    act(() => {
      window.location.hash = "#sources";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(ROUTES[4].title);
  });

  test("stays up with zeros when the server does not answer", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    expect(screen.getByText("waiting for the server")).toBeTruthy();
  });

  test("passes an axe check", async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByText("1,234", { selector: ".stat b" })).toBeTruthy());
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
