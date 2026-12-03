import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { linesOf } from "./admin-companies.tsx";
import type { DirCounts, DirRow } from "./directory-api.ts";

const COUNTS: DirCounts = { companies: 1412, shipped: 940, followed: 123, withAddress: 861, withLogo: 762, noAddress: 551, noLogo: 650, byHand: 14 };
const row = (name: string, o: Partial<DirRow> = {}): DirRow => ({ key: name.toLowerCase(), name, site: `${name.toLowerCase().replace(/\W/g, "")}.example.test`, jobs: { system: "ashby", slug: "x", followed: false }, offices: { count: 1, first: "Prague · Sample Road 1" }, hasAddress: true, logo: true, known: "shipped", from: "", checked: "2026-12-01", ...o });
const ROWS = [row("Birch Labs"), row("Fir Co", { known: "found", from: "OpenStreetMap", offices: { count: 0, first: "" }, hasAddress: false, logo: false }), row("Larch Works", { known: "hand", offices: { count: 3, first: "Brno · Mill Street 4" } })];

type Step = { step: string; name?: string; line?: string; link?: string };
let calls: { key: string; query: string; body: Step | undefined }[] = [];
let failing = new Set<string>();
let answers: Record<string, (b: Step) => unknown> = {};
let exported: unknown = { companies: 2, offices: 3, written: ["l.jsonl"], removed: [], files: ["l.jsonl"], dir: "data/companies" };

const SITE: Record<string, unknown> = {
  "Example Labs": { name: "Example Labs", key: "example labs", site: "examplelabs.test", link: "", how: "Wikidata" },
  "https://careers.big.test/jobs": { name: "Big", key: "big", site: "", link: "https://careers.big.test/jobs", how: "" },
  Mystery: { name: "Mystery", key: "mystery", site: "", link: "", how: "" },
};
const SYSTEM: Record<string, unknown> = {
  "Example Labs": { found: true, name: "Example Labs", feed: "greenhouse", slug: "examplelabs", system: "Greenhouse", boardName: "", open: 64, inCountry: 6, how: "the name on Greenhouse" },
  "Parent Group": { found: true, name: "Parent Group", feed: "ashby", slug: "brandx", system: "Ashby", boardName: "", open: 50, inCountry: 19, how: "its careers page", did: "read 2 pages, found 3 boards",
    boards: [{ feed: "ashby", slug: "brandx", boardName: "", open: 50, inCountry: 19 }, { feed: "ashby", slug: "brandy", boardName: "", open: 20, inCountry: 0 }, { feed: "ashby", slug: "brandz.test", boardName: "", open: 10, inCountry: 0 }] },
  Big: { found: false, name: "Big", system: "Workday", readable: false, known: true, url: "https://big.wd5.myworkdayjobs.com", tried: [], incomplete: false },
  Mystery: { found: false, name: "Mystery", system: "", readable: false, known: false, url: "", tried: [], incomplete: false },
};

beforeEach(() => {
  calls = [];
  failing = new Set();
  answers = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      const body = init?.body ? (JSON.parse(String(init.body)) as Step) : undefined;
      calls.push({ key, query: url.search, body });
      if (failing.has(url.pathname)) return Response.json({ error: "boom" }, { status: 500 });
      if (url.pathname === "/api/stats") return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near" });
      if (url.pathname === "/api/run") return Response.json({ running: false, run: null, stages: [], history: [], next: { at: "2026-12-02T01:00:00.000Z", hour: 2 }, settings: {} });
      if (url.pathname === "/api/directory") {
        const filter = url.searchParams.get("filter") ?? "";
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const off = Number(url.searchParams.get("offset") ?? 0);
        const hit = ROWS.filter((r) => (filter === "no-address" ? !r.hasAddress : filter === "by-hand" ? r.known === "hand" : true) && (!q || r.name.toLowerCase().includes(q)));
        // a long directory: the server pages it, 50 a page
        const total = filter || q ? hit.length : 120;
        return Response.json({ counts: COUNTS, total, rows: off > 0 ? [row("Second Page Co")] : hit });
      }
      if (url.pathname === "/api/directory/lookup" && body) {
        const mine = answers[body.step];
        if (mine) return Response.json(mine(body));
        if (body.step === "site") return Response.json(SITE[body.line ?? ""] ?? { name: body.line, key: "", site: "", link: "", how: "" });
        if (body.step === "system") return Response.json(SYSTEM[body.name ?? ""]);
        if (body.step === "offices") return Response.json(body.name === "Example Labs" ? { count: 1, first: "Prague · Sample Road 12", how: "site", note: "" } : { count: 0, first: "", how: "none", note: "no site to read" });
        return Response.json({ has: body.name === "Example Labs" });
      }
      if (url.pathname === "/api/directory/export") return Response.json(exported);
      if (key === "POST /api/companies") return Response.json({ found: true, reading: true, note: "Followed." });
      if (key === "POST /api/places/hand") return Response.json({ ok: true, address: "x" });
      return Response.json({ error: "not served here" }, { status: 500 });
    }),
  );
  window.location.hash = "#admin/companies";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const audit = async (container: HTMLElement) => {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
};
const lookupBox = () => screen.getByLabelText(/One per line/);
const look = (text: string) => {
  fireEvent.change(lookupBox(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Look up" }));
};
const lineRow = (text: string) => document.querySelector(`tr[data-line="${text}"]`) as HTMLElement;
const steps = () => calls.filter((c) => c.key === "POST /api/directory/lookup").map((c) => `${c.body?.step}:${c.body?.line ?? c.body?.name}`);

describe("Admin → Companies", () => {
  test("the counts are the server's numbers", async () => {
    const { container } = render(<App />);
    const tiles = await screen.findByLabelText("The directory in numbers");
    await waitFor(() => expect(within(tiles).getByText("1,412")).toBeTruthy());
    expect(within(tiles).getByText("123 followed")).toBeTruthy();
    expect(within(tiles).getByText("940")).toBeTruthy();
    expect(within(tiles).getByText("861")).toBeTruthy();
    expect(within(tiles).getByText("762")).toBeTruthy();
    expect(within(tiles).getByText("61 % of the companies")).toBeTruthy();
    await audit(container);
  });

  test("the lines of the box: one each, no empty ones, no repeats", () => {
    expect(linesOf("Kraken\n\n  sentinelone.com \nkraken\nhttps://x.test/careers\n")).toEqual(["Kraken", "sentinelone.com", "https://x.test/careers"]);
  });

  test("a lookup fills the cells step by step, then offers follow and fix; nothing is asked before Look up", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    expect(steps()).toEqual([]);
    look("Example Labs");
    const r = () => lineRow("Example Labs");
    await waitFor(() => expect(within(r()).getByRole("button", { name: "follow" })).toBeTruthy());
    expect(steps()).toEqual(["site:Example Labs", "system:Example Labs", "offices:Example Labs", "logo:Example Labs"]);
    expect(within(r()).getByText("examplelabs.test")).toBeTruthy();
    expect(within(r()).getByText("Greenhouse · 64 jobs")).toBeTruthy();
    expect(within(r()).getByText("1 · Prague · Sample Road 12")).toBeTruthy();
    expect(within(r()).getByRole("button", { name: "fix" })).toBeTruthy();
    fireEvent.click(within(r()).getByRole("button", { name: "follow" }));
    await waitFor(() => expect(within(r()).getByText("following")).toBeTruthy());
    expect(calls.find((c) => c.key === "POST /api/companies")?.body).toEqual({ name: "Example Labs", feed: "greenhouse", slug: "examplelabs" });
  });

  test("a company with several boards shows their count and jobs, and follow takes all of them", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    look("Parent Group");
    const r = () => lineRow("Parent Group");
    await waitFor(() => expect(within(r()).getByRole("button", { name: "follow" })).toBeTruthy());
    expect(within(r()).getByText("Ashby · 3 boards · 80 jobs").getAttribute("title")).toBe("read 2 pages, found 3 boards");
    fireEvent.click(within(r()).getByRole("button", { name: "follow" }));
    await waitFor(() => expect(within(r()).getByText("following")).toBeTruthy());
    expect(calls.find((c) => c.key === "POST /api/companies")?.body).toEqual({ name: "Parent Group", boards: [{ feed: "ashby", slug: "brandx" }, { feed: "ashby", slug: "brandy" }, { feed: "ashby", slug: "brandz.test" }] });
  });

  test("a hiring system that is known but not readable is said plainly; not found offers a link", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    look("https://careers.big.test/jobs\nMystery");
    await waitFor(() => expect(within(lineRow("Mystery")).getByRole("button", { name: "give a link" })).toBeTruthy());
    expect(within(lineRow("https://careers.big.test/jobs")).getByText("Workday · known, not readable yet")).toBeTruthy();
    expect(within(lineRow("Mystery")).getAllByText("not found")).toHaveLength(2);
    expect(within(lineRow("Mystery")).queryByRole("button", { name: "follow" })).toBeNull();
  });

  test("many lines wait their turn: one line finishes before the next starts", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    look("Example Labs\nMystery\nhttps://careers.big.test/jobs");
    await waitFor(() => expect(within(lineRow("https://careers.big.test/jobs")).getByRole("button", { name: "give a link" })).toBeTruthy());
    const order = steps();
    expect(order).toHaveLength(12);
    expect(order.slice(0, 4).every((s) => /Example Labs/.test(s))).toBe(true);
    expect(order.slice(4, 8).map((s) => s.split(":")[0])).toEqual(["site", "system", "offices", "logo"]);
    expect(order[8]).toBe("site:https://careers.big.test/jobs");
  });

  test("give a link: the line is looked up again under the same name", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    look("Mystery");
    fireEvent.click(await within(lineRow("Mystery")).findByRole("button", { name: "give a link" }));
    fireEvent.change(screen.getByLabelText("A link for Mystery"), { target: { value: "https://mystery.test/careers" } });
    fireEvent.click(screen.getByRole("button", { name: "Look up again" }));
    await waitFor(() => expect(calls.filter((c) => c.body?.step === "site")).toHaveLength(2));
    expect(calls.filter((c) => c.body?.step === "site")[1]?.body).toEqual({ step: "site", line: "https://mystery.test/careers", name: "Mystery" });
  });

  test("a step that fails shows in its cell, and the next steps still run", async () => {
    answers["system"] = () => ({ error: "x" });
    failing.add("/api/directory/lookup");
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    look("Example Labs");
    await waitFor(() => expect(within(lineRow("Example Labs")).getAllByText("did not answer")).toHaveLength(4));
    expect(steps()).toHaveLength(4);
  });

  test("an empty box says what to type; Stop leaves the rest alone", async () => {
    render(<App />);
    await screen.findByLabelText("The directory in numbers");
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Type a company name/);
    expect(steps()).toEqual([]);
  });

  test("the directory: rows, where each is known from, filters and search are asked of the server", async () => {
    const { container } = render(<App />);
    await screen.findByText("Birch Labs");
    expect(screen.getByText("shipped")).toBeTruthy();
    expect(screen.getByText("found · OpenStreetMap")).toBeTruthy();
    expect(screen.getByText("by hand")).toBeTruthy();
    expect(screen.getByText("no address")).toBeTruthy();
    expect(screen.getByText("Brno · Mill Street 4 · +2")).toBeTruthy();
    await audit(container);
    fireEvent.click(screen.getByRole("button", { name: /^no address/ }));
    await waitFor(() => expect(calls.some((c) => c.query.includes("filter=no-address"))).toBe(true));
    await waitFor(() => expect(screen.queryByText("Birch Labs")).toBeNull());
    expect(screen.getByText("Fir Co")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^fixed by hand/ }));
    expect(await screen.findByText("Larch Works")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "all" }));
    fireEvent.change(screen.getByLabelText("Find a company"), { target: { value: "fir" } });
    await waitFor(() => expect(calls.some((c) => c.query.includes("q=fir"))).toBe(true));
  });

  test("it pages: 50 a page, next asks the server for the next offset", async () => {
    render(<App />);
    await screen.findByText("Birch Labs");
    expect(screen.getByText("1–50 of 120")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Second Page Co")).toBeTruthy();
    expect(calls.some((c) => c.query.includes("offset=50"))).toBe(true);
    expect(screen.getByText("51–100 of 120")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("fix: an address typed by hand is one call, in place", async () => {
    render(<App />);
    const r = (await screen.findByText("Fir Co")).closest("tr") as HTMLElement;
    fireEvent.click(within(r).getByRole("button", { name: "fix" }));
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Type the city and the street/);
    fireEvent.change(screen.getByLabelText("City of Fir Co"), { target: { value: "Ostrava" } });
    fireEvent.change(screen.getByLabelText("Street and number of Fir Co"), { target: { value: "Mill Street 4" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/places/hand")?.body).toEqual({ company: "Fir Co", city: "Ostrava", address: "Mill Street 4" }));
  });

  test("export: it says what it will do, then what was written and what to do next", async () => {
    render(<App />);
    await screen.findByText("Birch Labs");
    fireEvent.click(screen.getByRole("button", { name: /Export to the app/ }));
    expect(screen.getByText(/It never pushes anything/)).toBeTruthy();
    expect(calls.some((c) => c.key === "POST /api/directory/export")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Write the files" }));
    expect(await screen.findByText(/Wrote 2 companies and 3 offices\./)).toBeTruthy();
    expect(screen.getByText(/Changed: l\.jsonl\./)).toBeTruthy();
    expect(screen.getByText(/commit these files and open a pull request/)).toBeTruthy();
    await act(async () => undefined);
    exported = { companies: 2, offices: 3, written: [], removed: [], files: ["l.jsonl"], dir: "data/companies" };
    fireEvent.click(screen.getByRole("button", { name: "Write the files" }));
    expect(await screen.findByText(/No file changed/)).toBeTruthy();
  });

  test("a failed export is said in place", async () => {
    failing.add("/api/directory/export");
    render(<App />);
    await screen.findByText("Birch Labs");
    fireEvent.click(screen.getByRole("button", { name: /Export to the app/ }));
    fireEvent.click(screen.getByRole("button", { name: "Write the files" }));
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
  });

  test("how the directory ships stays, folded", async () => {
    render(<App />);
    const how = (await screen.findByText("How the directory ships with the app")).closest("details") as HTMLDetailsElement;
    expect(how.open).toBe(false);
    expect(within(how).getByText(/Export writes only public facts/)).toBeTruthy();
  });

  test("the followed companies and the places stay one click away", async () => {
    render(<App />);
    const tabs = await screen.findByRole("navigation", { name: "Companies sections" });
    expect(within(tabs).getAllByRole("link").map((a) => a.textContent)).toEqual(["Directory", "Followed", "Places"]);
  });
});
