import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";

const GOOD = (ageHours: number | null, added: number, closed: number, warning: string | null) => ({ lastGoodAt: ageHours === null ? null : "2026-11-29T05:00:00Z", ageHours, added, closed, warning });
const feeds = [
  { feed: "greenhouse", name: "Greenhouse", group: "boards", companies: 2, followed: 3, read: 100, near: 7, rok: 5, cz: 3, run: 1, lastRun: { asked: 3, answered: 2, postings: 100, error: "nobody: 404" }, ...GOOD(5, 12, 4, null) },
  { feed: "ashby", name: "Ashby", group: "boards", companies: 0, followed: 0, read: 0, near: 0, rok: 0, cz: 0, run: 0, lastRun: null, ...GOOD(null, 0, 0, null) },
  { feed: "remotive", name: "Remotive", group: "remote", companies: 0, followed: 0, read: 40, near: 0, rok: 9, cz: 0, run: 4, lastRun: { asked: 1, answered: 1, postings: 40, error: null }, ...GOOD(60, 0, 0, "failed 3 nights in a row: 403 from the feed") },
];
const SOURCES = (scope = "near") => ({
  home: { place: "Prague, Czechia", cc: "CZ", scope: "near", radiusKm: 30, isDefault: true },
  scope,
  funnel: { read: 140, inScope: scope === "near" ? 21 : 80, yourKind: 8, strong: 3 },
  feeds,
  unread: { distinct: 2, postings: 5, examples: [{ text: "Maslak", n: 3 }, { text: "Bosnia", n: 2 }] },
  unclear: { postings: 5, examples: [{ text: "Remote", n: 5 }] },
  lastRun: { id: 1, startedAt: "2026-11-29T10:00:00Z", finishedAt: "2026-11-29T10:02:00Z" },
  fresh: "Data is fresh: 2 sources read, the newest 5 h ago, the oldest 2 days ago.",
  companies: 3,
});
const ROW = { id: 1, title: "Senior Data Engineer", company: "Wolt", feed: "greenhouse", url: "https://example.test/1", postedAt: "2026-11-28", place: "Prague · 2 km", cls: "near", prescore: 93 };

const urls: string[] = [];
beforeEach(() => {
  urls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/sources")) return Response.json(SOURCES(new URL(url, "http://x").searchParams.get("scope") ?? "near"));
      if (url.startsWith("/api/postings")) return Response.json({ total: 1, postings: [ROW], next: null });
      if (url === "/api/companies") return Response.json({ found: true, steps: [{ ok: true, text: 'found on Lever as "pure-storage": public JSON feed, no key' }, { ok: true, text: "3 open roles right now" }], open: 3, near: 1, rok: 0 });
      return Response.json({ read: 140, inArea: 21, yourKind: 8, matches: 0, needsYou: 0, applications: 0, feeds: 2, snapshot: null, scope: "near" });
    }),
  );
  window.location.hash = "#sources";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("the Sources screen", () => {
  test("shows the funnel, a row per feed with its last run, and the strings not read", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("postings open in all feeds")).toBeTruthy());
    expect(screen.getByText(/the default, until you tell newmonday/)).toBeTruthy();
    const table = screen.getAllByRole("table")[0] as HTMLElement;
    const gh = within(table).getByText("Greenhouse").closest("tr") as HTMLElement;
    expect(within(gh).getByText("2 of 3")).toBeTruthy();
    expect(within(gh).getByText("2/3 answered, some failed")).toBeTruthy();
    expect(within(table).getByText("not read yet")).toBeTruthy();
    expect(screen.getByText("Maslak")).toBeTruthy();
    expect(document.body.textContent).toContain("2 distinct strings in 5 postings, and 5 remote postings");
    expect(screen.getAllByText("21").length).toBeGreaterThan(0);
  });

  test("keeps the numbers that left the header: read, in area, your kind, feeds", async () => {
    render(<App />);
    const box = await screen.findByRole("region", { name: "What was read" });
    const tiles = Object.fromEntries([...box.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(tiles).toEqual({ read: "140", "in area": "21", "your kind": "8", feeds: "2" });
    expect(within(box).getByText("140 ads from 2 feeds")).toBeTruthy();
  });

  test("shows for every source the last good read, its age, what was added and closed, and a warning", async () => {
    render(<App />);
    await screen.findByText("postings open in all feeds");
    const table = screen.getAllByRole("table")[0] as HTMLElement;
    const gh = within(table).getByText("Greenhouse").closest("tr") as HTMLElement;
    expect(within(gh).getByText("5 h ago")).toBeTruthy();
    expect(within(gh).getByText("+12 / −4")).toBeTruthy();
    expect(within(gh).queryByRole("status")).toBeNull();
    const ashby = within(table).getByText("Ashby").closest("tr") as HTMLElement;
    expect(within(ashby).getByText("never")).toBeTruthy();
    const rem = within(table).getByText("Remotive").closest("tr") as HTMLElement;
    expect(within(rem).getByText("2 days ago")).toBeTruthy();
    expect(within(rem).getByRole("status").textContent).toBe("failed 3 nights in a row: 403 from the feed");
    expect(screen.getByText(/Data is fresh: 2 sources read/)).toBeTruthy();
  });

  test("lists raw postings with a link, and searches", async () => {
    render(<App />);
    const link = await screen.findByRole("link", { name: "Senior Data Engineer" });
    expect(link.getAttribute("href")).toBe("https://example.test/1");
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.change(screen.getByLabelText("Search postings"), { target: { value: "wolt" } });
    await waitFor(() => expect(urls.some((u) => u.includes("q=wolt"))).toBe(true));
  });

  test("a scope changes the numbers", async () => {
    render(<App />);
    await screen.findByText("postings open in all feeds");
    fireEvent.click(screen.getByRole("button", { name: "anywhere" }));
    await waitFor(() => expect(screen.getAllByText("80").length).toBeGreaterThan(0));
    expect(screen.getByRole("button", { name: "anywhere" }).getAttribute("aria-pressed")).toBe("true");
    expect(urls.some((u) => u.includes("/api/sources?scope=anywhere"))).toBe(true);
  });

  test("follows a company and shows the steps", async () => {
    render(<App />);
    await screen.findByText("postings open in all feeds");
    fireEvent.change(screen.getByLabelText("Company name"), { target: { value: "Pure Storage" } });
    fireEvent.click(screen.getByRole("button", { name: "Follow" }));
    await screen.findByText("3 open roles right now");
    expect(urls).toContain("POST /api/companies");
  });

  test("says so when the server does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    render(<App />);
    await screen.findByText(/did not answer/);
  });

  test("passes an axe check", async () => {
    const { container } = render(<App />);
    await screen.findByRole("link", { name: "Senior Data Engineer" });
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
