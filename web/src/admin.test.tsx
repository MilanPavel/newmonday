import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { adminSectionOf } from "./admin.tsx";
import { App } from "./app.tsx";
import { ListFoot } from "./list-foot.tsx";
import { RoleContext } from "./role.ts";
import { hashOf, parseRoute } from "./sources-route.ts";

const STATS = { role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", nightHour: 2, nextNight: null };
let people: { id: number; name: string; role: "admin" | "member"; you: boolean }[];
let puts: unknown[];

beforeEach(() => {
  puts = [];
  people = [
    { id: 1, name: "Dana Example", role: "admin", you: true },
    { id: 2, name: "", role: "member", you: false },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      if (url.pathname === "/api/stats") return Response.json(STATS);
      if (url.pathname === "/api/run") return Response.json({ running: false, run: null, stages: [], history: [], next: { at: "2026-12-02T01:00:00.000Z", hour: 2 }, settings: {} });
      if (url.pathname === "/api/people" && (init?.method ?? "GET") === "GET") return Response.json({ people });
      const one = /^\/api\/people\/(\d+)$/.exec(url.pathname);
      if (one && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { role: "admin" | "member" };
        puts.push([Number(one[1]), body.role]);
        const admins = people.filter((p) => p.role === "admin").length;
        const target = people.find((p) => p.id === Number(one[1]))!;
        if (target.role === "admin" && body.role === "member" && admins <= 1) return Response.json({ error: "this is the last admin. Make someone else admin first, then change this one." }, { status: 409 });
        target.role = body.role;
        return Response.json({ people });
      }
      return Response.json({ error: "not served here" }, { status: 500 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("the Admin hashes", () => {
  test("a hash opens one side entry; the old Sources tabs map onto them", () => {
    const want: [string, string][] = [
      ["#admin", "health"],
      ["#admin/health", "health"],
      ["#admin/people", "people"],
      ["#admin/sources/feeds", "sources"],
      ["#admin/companies/places", "companies"],
      ["#admin/run/12", "run"],
      ["#sources", "run"],
      ["#sources/run/12", "run"],
      ["#sources/overview", "sources"],
      ["#sources/feeds/greenhouse", "sources"],
      ["#sources/sites", "sources"],
      ["#sources/postings?q=data", "sources"],
      ["#sources/companies", "companies"],
      ["#sources/addresses", "companies"],
      ["#sources/places", "companies"],
      ["#admin/companies/followed", "companies"],
    ];
    for (const [hash, section] of want) expect(adminSectionOf(hash), hash).toBe(section);
  });

  test("old and new addresses read the same, and a tab is written under its side entry", () => {
    expect(parseRoute("#sources/feeds/greenhouse")).toEqual(parseRoute("#admin/sources/feeds/greenhouse"));
    expect(parseRoute("#sources").tab).toBe("run");
    expect(parseRoute("#admin/sources").tab).toBe("feeds");
    expect(parseRoute("#admin/companies").tab).toBe("companies");
    // the tabs that became the table of sources, and the one that became the directory
    for (const old of ["#sources/overview", "#sources/sites", "#sources/postings/42", "#admin/sources/overview", "#admin/sources/postings?q=data"]) expect(parseRoute(old).tab, old).toBe("feeds");
    for (const old of ["#sources/places", "#admin/companies/places", "#sources/companies"]) expect(parseRoute(old).tab, old).toBe("companies");
    expect(parseRoute("#admin/sources/feeds/site-startupjobs").id).toBe("site-startupjobs");
    for (const h of ["#admin/run", "#admin/run/7", "#admin/sources", "#admin/sources/feeds/greenhouse", "#admin/sources/feeds/site-startupjobs", "#admin/companies", "#admin/companies?q=ab", "#admin/companies/followed?q=ab", "#admin/companies/addresses"]) expect(hashOf(parseRoute(h)), h).toBe(h);
  });
});

describe("the Admin part", () => {
  test("Health is the page #admin opens and the side list lights it", async () => {
    window.location.hash = "#admin";
    render(<App />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Health");
    const side = screen.getByRole("navigation", { name: "Admin" });
    expect(within(side).getByRole("link", { name: "Health" }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByText("Needs you · 0")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Runs and log|all runs and the log/ })).toHaveLength(2);
  });

  test("People lists the people and their role; a role changes; the last admin stays and the page says why", async () => {
    window.location.hash = "#admin/people";
    render(<App />);
    expect(await screen.findByText("Dana Example")).toBeTruthy();
    expect(screen.getByText("Person 2")).toBeTruthy();
    expect(screen.getByText("(you)", { exact: false })).toBeTruthy();
    // the last admin: asked, refused in words, nothing changed
    fireEvent.click(screen.getByRole("button", { name: "Make member" }));
    expect((await screen.findByRole("alert")).textContent).toContain("last admin");
    expect(people[0]!.role).toBe("admin");
    fireEvent.click(screen.getByRole("button", { name: "Make admin" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Make admin" })).toBeNull());
    expect(puts).toEqual([[1, "member"], [2, "admin"]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("what a member does not see", () => {
  const off = { cap: 6, sites: [{ id: "a", name: "Site A", enabled: false, remainingToday: 6, searchedToday: 0 }] };
  const foot = (role: "admin" | "member") =>
    render(
      <RoleContext.Provider value={role}>
        <ListFoot confirmed golem={{ available: true, reason: null }} batch={null} onStop={() => undefined} onClearBatch={() => undefined} mcp={off} search={null} searchProblem={null} onSearch={() => undefined} onClearSearch={() => undefined} />
      </RoleContext.Provider>,
    );

  test("the note about switched-off job sites, and its link into Admin, are for an admin", () => {
    const { unmount } = foot("admin");
    expect(screen.getByRole("link", { name: "Open Sources" }).getAttribute("href")).toBe("#admin/sources/sites");
    unmount();
    foot("member");
    expect(screen.queryByText(/switched off/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Sources/ })).toBeNull();
  });
});
