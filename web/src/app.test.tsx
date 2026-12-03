/// <reference types="node" />
import { act, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { readFileSync } from "node:fs";
import { ROUTES, matchOf, routeOf, todayMatchHash } from "./routes.ts";

const STATS = { role: "admin", read: 1234, inArea: 56, yourKind: 21, matches: 7, needsYou: 3, applications: 0, feeds: 4, snapshot: "2026-11-29T10:00:00Z", scope: "near" };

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

  test("#admin and the old #sources links name the Admin part", () => {
    for (const h of ["#admin", "#admin/health", "#admin/sources/feeds", "#sources", "#sources/feeds/greenhouse", "#sources?scope=europe", "#/admin/run/12"]) expect(routeOf(h), h).toBe("admin");
    expect(routeOf("#sourcesx")).toBe("today");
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

  test("the header holds the wordmark, the nav, the updated line, the Admin pill and Profile; no Sources link", async () => {
    render(<App />);
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("link", { name: "newMonday, Today" })).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Screens" }));
    expect(nav.getAllByRole("link").map((a) => a.textContent?.replace(/\d+$/, ""))).toEqual(["Today", "Pipeline", "Interview prep"]);
    expect(within(screen.getByRole("navigation", { name: "Profile" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Profile"]);
    await waitFor(() => expect(within(header).getByText(/^updated/).textContent).toMatch(/^updated .*\d\d:\d\d$/));
    expect(within(header).queryByText(/new for you/)).toBeNull();
    expect((await within(header).findByRole("link", { name: "Admin" })).getAttribute("href")).toBe("#admin/health");
    expect(within(header).queryByRole("link", { name: /Sources/ })).toBeNull();
    expect(screen.getByRole("img", { name: "run by golem" })).toBeTruthy();
  });

  test("a member sees the updated line with what is new for them, and nothing of Admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...STATS, role: "member" })));
    render(<App />);
    const header = screen.getByRole("banner");
    expect((await within(header).findByText(/7 new for you/)).textContent).toMatch(/^updated .* · 7 new for you$/);
    expect(within(header).queryByRole("link", { name: /Admin/ })).toBeNull();
    expect(within(header).queryByText(/sweep|Sources|problem|need.* you/i)).toBeNull();
  });

  test("the needs-you count sits on Today, and nothing of the old chrome is left", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTitle("3 need you").textContent).toBe("3"));
    expect(screen.getByTitle("3 need you").closest("a")!.getAttribute("href")).toBe("#today");
    for (const gone of [".stat", ".tty", ".tick", ".rail", ".foot", ".crumbline", ".prompt"]) expect(document.querySelector(gone)).toBeNull();
    expect(screen.queryByText(/job search/i)).toBeNull();
    expect(screen.queryByText(/nothing is sent without you/i)).toBeNull();
  });

  test("the Admin pill counts the problems that need a person, one per cause; what fixes itself is not counted", async () => {
    const prob = (cause: string, subject: string, fixes?: string) => ({ text: `${subject} failed.`, action: "", details: "", cause, subject, ...(fixes ? { fixes } : {}) });
    const run = (stages: unknown[]) =>
      vi.fn(async (url: string) => (url.startsWith("/api/run") ? Response.json({ running: false, run: null, stages, history: [], next: { at: "2026-12-02T01:00:00Z", hour: 2 }, settings: {} }) : Response.json(STATS)));
    // four sites, one cause: one problem; a feed that the next run retries: none
    vi.stubGlobal("fetch", run([{ key: "sites", problems: ["a", "b", "c", "d"].map((n) => prob("sites/not-connected", n)) }, { key: "feeds", problems: [prob("feeds/timeout", "f", "run")] }]));
    const { unmount } = render(<App />);
    expect((await screen.findByRole("link", { name: "Admin · 1 needs you" })).getAttribute("href")).toBe("#admin/health");
    unmount();
    vi.stubGlobal("fetch", run([{ key: "feeds", problems: [prob("feeds/timeout", "f", "run")] }]));
    render(<App />);
    expect((await screen.findByRole("link", { name: "Admin" })).textContent).toBe("Admin");
  });

  test("follows the hash into Admin; the old #sources lands on Runs and log", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (/^\/api\/(sources|run)/.test(url) ? Response.json({ error: "not served here" }, { status: 500 }) : Response.json(STATS))));
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today");
    act(() => {
      window.location.hash = "#admin/sources";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Sources");
    expect(within(screen.getByRole("navigation", { name: "Admin" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Health", "Sources", "Companies", "Runs and log", "People"]);
    act(() => {
      window.location.hash = "#sources";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Runs and log"));
  });

  test("a member who opens an Admin address is sent to Today and sees nothing of Admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...STATS, role: "member" })));
    window.location.hash = "#sources/feeds";
    render(<App />);
    expect(screen.queryByRole("navigation", { name: "Admin" })).toBeNull();
    await waitFor(() => expect(window.location.hash).toBe("#today"));
    expect(screen.queryByRole("navigation", { name: "Admin" })).toBeNull();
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
