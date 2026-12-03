import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";

const STATS = { role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", home: "" };
const EMPTY = { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [], next: "", levels: [], belowLevel: true };
const BLANK = { onboarded: false, home: { place: "", scope: "near", radiusKm: 30, readable: false }, profile: EMPTY, cv: null, wishes: "", night: { budget: 20, hour: 2, mcpSearches: 6 }, version: { n: 0, savedAt: null, old: 0 } };
const READ = { roles: ["Data Engineer"], skills: ["SQL", "Python"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call"], next: "Hands-on data work in a small team. No pure management.", levels: ["hands-on senior"], belowLevel: true };
// What the server answers for a saved profile: the plain skills are the names of the rows.
const ROWS = [
  { name: "SQL", depth: "daily", last: 2026, edited: false },
  { name: "Python", depth: "daily", last: 2026, edited: false },
];

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let view: Record<string, unknown>;
let events: string[];
let intakeStatus: number;
let impacts: { roles: string[]; scope: string; radiusKm: number }[];
let deleteStatus: number;
let firstRun: { started: boolean; why: string } = { started: true, why: "" };
let runModel: string | null = null;
let mapTiles: "online" | "offline" = "online";

const sse = (outs: unknown[]) => new Response(new ReadableStream({ start: (c) => (outs.forEach((o) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`))), c.close()) }), { headers: { "content-type": "text/event-stream" } });

beforeEach(() => {
  calls = [];
  view = BLANK;
  intakeStatus = 201;
  firstRun = { started: true, why: "" };
  runModel = null;
  deleteStatus = 200;
  impacts = [];
  events = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/api/profile" && method === "GET") return Response.json(view);
      if (url === "/api/profile" && method === "PUT") {
        const b = body as Record<string, never>;
        const day = b["workingDay"] as { start?: string; end?: string; timeZone?: string } | undefined;
        view = { ...view, ...(day ? { workingDay: { start: day.start ?? "09:00", end: day.end ?? "17:30", timeZone: day.timeZone || "Europe/Prague", timeZoneIsDefault: !day.timeZone } } : {}), ...(b["experience"] ? { experience: b["experience"] } : {}), onboarded: b["profile"] ? true : view["onboarded"], profile: b["profile"] ?? view["profile"], home: { ...(view["home"] as object), ...(b["home"] !== undefined ? { place: b["home"], readable: true } : {}), ...(b["scope"] ? { scope: b["scope"] } : {}), ...(b["radiusKm"] ? { radiusKm: b["radiusKm"] } : {}) } };
        return Response.json({ ...view, reclassified: b["home"] !== undefined || b["radiusKm"] !== undefined || b["profile"] !== undefined, ...(b["startFirstRun"] ? { firstRun } : {}) });
      }
      if (url.startsWith("/api/sources")) return Response.json({ error: "the test serves no Sources" }, { status: 500 });
      if (url === "/api/run/settings") return Response.json({ settings: { hour: 2, budget: 20, searches: 6, offices: 5 } });
      if (url === "/api/run") return Response.json({ running: false, run: null, stages: [{ key: "score", model: runModel }], next: { at: "2026-12-02T01:00:00.000Z", hour: 2 }, missed: null, settings: { hour: 2, budget: 20, searches: 6, offices: 5 } });
      if (url === "/api/profile/impact") {
        const b = body as { roles: string[]; scope: string; radiusKm: number };
        impacts.push(b);
        return Response.json({ open: 100, edited: { inArea: 80, yourKind: b.roles.length * 10, near: Math.round(b.radiusKm / 5), nearKind: 1 }, saved: { inArea: 80, yourKind: 10, near: 6, nearKind: 1 }, scopes: { near: 20, country: 50, europe: 80, anywhere: 100 }, homeKnown: true, home: { lat: 49.2, lon: 16.6 } });
      }
      if (url === "/api/profile/cities") return Response.json({ cities: [{ city: "Blansko", cc: "CZ", lat: 49.36, lon: 16.64, open: 3, yourKind: 1 }], total: 3 });
      if (url === "/api/cv") return Response.json({ cv: { name: "cv.txt", chars: 40, bytes: 40, storedAt: null, readAt: null, seen: "Dana Example\n[removed] · [removed]\nData engineer.", removed: 2 } });
      if (url === "/api/map") return Response.json({ tiles: mapTiles, file: mapTiles === "offline" ? "/api/map/tiles.pmtiles" : null, bytes: null, home: null });
      if (url === "/api/data" ) return Response.json({ path: "~/.newmonday/newmonday.db", bytes: 14_200_000, version: "0.2.0", geocoder: "nominatim", goes: { profile: true, cv: true, matches: 3, applications: 1, drafts: 0, prepPacks: 0, stories: 0, debriefs: 0, rehearsals: 2, finds: 0 } });
      if (url === "/api/geocoder" && method === "POST") return Response.json({ geocoder: (body as { geocoder: string }).geocoder });
      if (url === "/api/export") return new Response('{"app":{}}', { headers: { "content-disposition": 'attachment; filename="newmonday-export-2026-12-01.json"' } });
      if (url === "/api/data/delete") return deleteStatus === 200 ? Response.json({ deleted: true, gone: {} }) : Response.json({ error: "type delete everything to confirm" }, { status: 400 });
      if (url.startsWith("/api/places")) return Response.json({ places: [{ city: "Brno", cc: "CZ", country: "Czechia", place: "Brno, Czechia" }] });
      if (url === "/api/intake") return intakeStatus === 201 ? Response.json({ run: "run_1" }, { status: 201 }) : Response.json({ error: "golem is not set up on this machine", golem: false }, { status: 503 });
      if (url === "/api/runs/run_1/events") return sse(events.map((e) => JSON.parse(e) as unknown));
      return Response.json(STATS);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const fillStart = async () => {
  fireEvent.change(screen.getByLabelText("Where do you live?"), { target: { value: "Brn" } });
  fireEvent.click(await screen.findByRole("button", { name: /Brno/ }));
  fireEvent.change(screen.getByLabelText("What kind of role do you want?"), { target: { value: "data, remote" } });
  fireEvent.change(screen.getByLabelText("Your CV"), { target: { value: "Dana Example. Data engineer, 9 years. SQL, Python." } });
};

describe("the first run", () => {
  test("a person without a profile is sent to #start, once", async () => {
    render(<App />);
    await waitFor(() => expect(window.location.hash).toBe("#start"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Start with your CV");
  });

  test("the review shows the skills as rows, asks what you want next and the level, and a removed skill stays removed", async () => {
    window.location.hash = "#start";
    const experience = { entries: [], skills: [{ name: "SQL", depth: "daily", last: 2026, edited: false }, { name: "Python", depth: "worked", last: 2024, edited: false }] };
    events = [JSON.stringify({ kind: "result", profile: READ, homePlace: "Brno, Czechia", experience })];
    render(<App />);
    await fillStart();
    fireEvent.click(screen.getByRole("button", { name: "Read my CV" }));
    await screen.findByText("3 · Does this look like you?");
    // no separate chips for the skills: the rows are the one list
    expect(screen.queryByRole("button", { name: "remove SQL" })).toBeNull();
    expect((screen.getByLabelText("Depth of SQL") as HTMLSelectElement).value).toBe("daily");
    expect((screen.getByLabelText("Last year Python was used") as HTMLInputElement).value).toBe("2024");
    expect(screen.getByText(/not sent to golem/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/What I want next/), { target: { value: "AI products." } });
    fireEvent.click(screen.getByRole("button", { name: "staff or principal" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    fireEvent.click(screen.getByRole("button", { name: "Looks right, go on" }));
    await screen.findByRole("heading", { name: "Ready to look for your first jobs" });
    fireEvent.click(screen.getByRole("button", { name: "Save only, I will start it later" }));
    await waitFor(() => expect(window.location.hash).toBe("#today"));
    const put = calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: { skills: string[]; next: string; levels: string[] }; experience: { skills: { name: string }[]; hidden: { skills: { name: string }[] } } };
    expect(put.profile).toMatchObject({ skills: ["Python"], next: "AI products.", levels: ["hands-on senior", "staff or principal"] });
    expect(put.experience.skills.map((r) => r.name)).toEqual(["Python"]);
    expect(put.experience.hidden.skills.map((r) => r.name)).toEqual(["SQL"]);
  });

  test("a person with a profile is left on today", async () => {
    view = { ...BLANK, onboarded: true };
    render(<App />);
    await waitFor(() => expect(calls.some((c) => c.url === "/api/profile")).toBe(true));
    expect(window.location.hash).toBe("");
  });

  test("home, CV, live steps, review, confirm", async () => {
    window.location.hash = "#start";
    events = [
      JSON.stringify({ kind: "state", state: "working", error: null }),
      JSON.stringify({ kind: "step", key: "profile", title: "Write the profile", status: "done" }),
      JSON.stringify({ kind: "result", profile: READ, homePlace: "Brno, Czechia" }),
    ];
    render(<App />);
    await fillStart();
    fireEvent.click(screen.getByRole("button", { name: "Read my CV" }));
    await screen.findByText("Write the profile");
    await screen.findByText("3 · Does this look like you?");
    const intake = calls.find((c) => c.url === "/api/intake");
    expect(intake?.body).toMatchObject({ wishes: "data, remote" });
    // The home was saved before the run; the profile is not saved until the button.
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ home: "Brno, Czechia", scope: "near" });
    expect(calls.filter((c) => c.method === "PUT" && (c.body as Record<string, unknown>)["profile"])).toHaveLength(0);
    // The person corrects it.
    expect(screen.getByText("Data Engineer")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Roles you want"), { target: { value: "Analytics Engineer" } });
    fireEvent.keyDown(screen.getByLabelText("Roles you want"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "remove on-call" }));
    fireEvent.click(screen.getByRole("button", { name: "Looks right, go on" }));
    // The last step: nothing is saved yet; it says what the first search uses, from the limits.
    await screen.findByRole("heading", { name: "Ready to look for your first jobs" });
    expect(calls.filter((c) => c.method === "PUT" && (c.body as Record<string, unknown>)["profile"])).toHaveLength(0);
    const uses = await screen.findByText(/What this uses:/);
    await waitFor(() => expect(uses.parentElement!.textContent).toContain("up to 5 company pages read for office addresses"));
    expect(uses.parentElement!.textContent).toContain("about 21 model calls");
    expect(uses.parentElement!.textContent).not.toContain(" on ");
    expect(screen.getByText(/has golem score the best 20 postings/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save my profile and start the first search" }));
    await waitFor(() => expect(window.location.hash).toBe("#admin/run"));
    const put = calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: typeof READ; startFirstRun?: boolean };
    expect(put.startFirstRun).toBe(true);
    expect(put.profile.roles).toEqual(["Data Engineer", "Analytics Engineer"]);
    expect(put.profile.avoid).toEqual([]);
  });

  const readIt = async () => {
    window.location.hash = "#start";
    events = [JSON.stringify({ kind: "state", state: "working", error: null }), JSON.stringify({ kind: "result", profile: READ, homePlace: "Brno, Czechia" })];
    render(<App />);
    await fillStart();
    fireEvent.click(screen.getByRole("button", { name: "Read my CV" }));
    await screen.findByText("3 · Does this look like you?");
    fireEvent.click(screen.getByRole("button", { name: "Looks right, go on" }));
    await screen.findByRole("heading", { name: "Ready to look for your first jobs" });
  };

  test("the last step names the model when the server knows it", async () => {
    runModel = "provider/model-x";
    await readIt();
    await waitFor(() => expect(screen.getByText(/What this uses:/).parentElement!.textContent).toContain("about 21 model calls on provider/model-x"));
  });

  test("Save only saves the profile, starts nothing and goes to Today", async () => {
    await readIt();
    fireEvent.click(screen.getByRole("button", { name: "Save only, I will start it later" }));
    await waitFor(() => expect(window.location.hash).toBe("#today"));
    const put = calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: typeof READ; startFirstRun?: boolean };
    expect(put.profile.roles).toEqual(["Data Engineer"]);
    expect(put.startFirstRun).toBeUndefined();
  });

  test("when the first search does not start, the profile is saved and the reason is said in words", async () => {
    firstRun = { started: false, why: "golem is not reachable, so no search was started" };
    await readIt();
    fireEvent.click(screen.getByRole("button", { name: "Save my profile and start the first search" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Your profile is saved. The first search did not start: golem is not reachable, so no search was started");
    expect(window.location.hash).toBe("#start");
    expect(calls.filter((c) => c.method === "PUT" && (c.body as Record<string, unknown>)["profile"])).toHaveLength(1);
    // the buttons stay: nothing is disabled or refused
    expect((screen.getByRole("button", { name: "Save only, I will start it later" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a failed run says why and keeps the form", async () => {
    window.location.hash = "#start";
    events = [JSON.stringify({ kind: "state", state: "working", error: null }), JSON.stringify({ kind: "error", message: "the model refused" })];
    render(<App />);
    await fillStart();
    fireEvent.click(screen.getByRole("button", { name: "Read my CV" }));
    await screen.findByText(/the model refused/);
    expect((screen.getByLabelText("Your CV") as HTMLTextAreaElement).value).toContain("Data engineer, 9 years");
    expect((screen.getByLabelText("What kind of role do you want?") as HTMLInputElement).value).toBe("data, remote");
    expect(screen.queryByText("3 · Does this look like you?")).toBeNull();
    expect(calls.filter((c) => c.method === "PUT" && (c.body as Record<string, unknown>)["profile"])).toHaveLength(0);
  });

  test("with no golem the screen says so and the profile can be filled by hand", async () => {
    window.location.hash = "#start";
    intakeStatus = 503;
    render(<App />);
    await fillStart();
    fireEvent.click(screen.getByRole("button", { name: "Read my CV" }));
    await screen.findByText(/golem is not reachable/);
    expect(screen.getByText(/golem is not set up on this machine/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fill it in by hand" }));
    await screen.findByText("3 · Your profile, by hand");
    fireEvent.change(screen.getByLabelText("Roles you want"), { target: { value: "Backend Engineer" } });
    fireEvent.keyDown(screen.getByLabelText("Roles you want"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Looks right, go on" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save only, I will start it later" }));
    await waitFor(() => expect(window.location.hash).toBe("#today"));
    expect((calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: { roles: string[] } }).profile.roles).toEqual(["Backend Engineer"]);
  });

  test("a PDF is refused with the reason, a text file is read", async () => {
    window.location.hash = "#start";
    render(<App />);
    const input = await waitFor(() => document.querySelector("input[type=file]") as HTMLInputElement);
    fireEvent.change(input, { target: { files: [new File(["%PDF"], "cv.pdf", { type: "application/pdf" })] } });
    expect((await screen.findByRole("alert")).textContent).toContain("PDF comes later");
    fireEvent.change(input, { target: { files: [new File(["Data engineer, 9 years"], "cv.md", { type: "text/markdown" })] } });
    await waitFor(() => expect((screen.getByLabelText("Your CV") as HTMLTextAreaElement).value).toBe("Data engineer, 9 years"));
    expect(screen.getByText("cv.md")).toBeTruthy();
  });

  test("passes an axe check", async () => {
    window.location.hash = "#start";
    const { container } = render(<App />);
    await screen.findByLabelText("Your CV");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

const SAVED = { onboarded: true, home: { place: "Prague, Czechia", scope: "near", radiusKm: 30, readable: true, lat: 50.08, lon: 14.44 }, profile: READ, experience: { entries: [], skills: ROWS }, cv: { name: "cv.txt", chars: 40, bytes: 40, storedAt: "2026-11-26T10:00:00Z", readAt: null }, wishes: "", night: { budget: 20, hour: 2, mcpSearches: 6 }, version: { n: 4, savedAt: "2026-11-28T09:00:00Z", old: 0 } };
const puts = () => calls.filter((c) => c.method === "PUT");
const unsaved = () => screen.queryByRole("region", { name: "Unsaved changes" });

describe("the Profile screen", () => {
  beforeEach(() => {
    view = SAVED;
    window.location.hash = "#profile";
  });

  test("Night shift leads an admin to Runs and log in Admin, and a member to nothing of Admin", async () => {
    const { unmount } = render(<App />);
    const section = await screen.findByRole("region", { name: "Night shift" });
    await waitFor(() => expect(within(section).getByRole("link", { name: "Admin, Runs and log" }).getAttribute("href")).toBe("#admin/run"));
    unmount();
    const was = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (input === "/api/stats" ? Response.json({ ...STATS, role: "member" }) : was(input, init))));
    render(<App />);
    const again = await screen.findByRole("region", { name: "Night shift" });
    await waitFor(() => expect(screen.getByText("Runs at")).toBeTruthy());
    expect(within(again).queryByRole("link", { name: /Runs and log/ })).toBeNull();
  });

  test("shows the sections, the version and golem's reading, built by code", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    expect(screen.getByText(/saved 28 Nov/)).toBeTruthy();
    for (const name of ["About you", "Where and how far", "Your CV", "Night shift", "Privacy and data"]) expect(screen.getByRole("region", { name })).toBeTruthy();
    const reads = screen.getByLabelText("golem's reading of you");
    expect(reads.textContent).toContain("Looking for Data Engineer roles at hands-on senior level. Works daily with SQL and Python. Wants next: Hands-on data work in a small team.");
    expect(reads.textContent).toContain("Not: on-call.");
    expect(unsaved()).toBeNull();
  });

  test("an edit shows the bar with its count and what saving does; Discard restores", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    const bar = await screen.findByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByText("1 unsaved change")).toBeTruthy();
    expect(bar.textContent).toContain("marks older scores “old”");
    expect(bar.textContent).not.toContain("sorts every posting");
    fireEvent.change(screen.getByLabelText("Years of work"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "remove Data Engineer" }));
    expect(within(unsaved()!).getByText("3 unsaved changes")).toBeTruthy();
    expect(unsaved()!.textContent).toContain("sorts every posting again and marks older scores “old”");
    // The reading is of what is saved until it is saved.
    expect(screen.getByLabelText("golem's reading of you").textContent).toContain("Looking for Data Engineer roles");
    expect(puts()).toHaveLength(0);
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Discard" }));
    expect(unsaved()).toBeNull();
    expect(screen.getByRole("button", { name: "Remove SQL" })).toBeTruthy();
    expect((screen.getByLabelText("Years of work") as HTMLInputElement).value).toBe("9");
  });

  test("only the night shift changed says it sets the next night", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.change(screen.getByLabelText("Runs at"), { target: { value: "23" } });
    fireEvent.change(screen.getByLabelText("Scores at most"), { target: { value: "0" } });
    expect(unsaved()!.textContent).toContain("2 unsaved changes");
    expect(unsaved()!.textContent).toContain("saving sets the next night shift");
    expect(unsaved()!.textContent).not.toContain("sorts");
    expect(screen.getAllByText("scoring off").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole("region", { name: "About you" }).textContent).toContain("Scoring is off"));
  });

  test("Save profile sends every change in one request, and says what it did", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    fireEvent.change(screen.getByLabelText("Roles you want"), { target: { value: "Analytics Engineer" } });
    fireEvent.keyDown(screen.getByLabelText("Roles you want"), { key: "Enter" });
    fireEvent.change(screen.getByLabelText("“Near” means"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Scores at most"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Searches a day"), { target: { value: "2" } });
    fireEvent.click(within(screen.getByRole("group", { name: "The default look for Today and Sources" })).getByRole("button", { name: /Europe/ }));
    expect(unsaved()!.textContent).toContain("6 unsaved changes");
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved\./);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]?.body).toEqual({ profile: { ...READ, skills: ["Python"], roles: ["Data Engineer", "Analytics Engineer"] }, experience: { entries: [], skills: [ROWS[1]], hidden: { entries: [], skills: [ROWS[0]] } }, scope: "europe", radiusKm: 60, nightBudget: 30, mcpSearches: 2 });
    expect(unsaved()).toBeNull();
  });

  test("the working day: 09:00 to 17:30 in the home's zone until it is changed; saved with the other changes, and an empty zone goes back to the home's", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    expect((screen.getByLabelText("Starts at") as HTMLInputElement).value).toBe("09:00");
    expect((screen.getByLabelText("Ends at") as HTMLInputElement).value).toBe("17:30");
    expect((screen.getByLabelText("Time zone") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Starts at"), { target: { value: "08:30" } });
    fireEvent.change(screen.getByLabelText("Time zone"), { target: { value: "Europe/Lisbon" } });
    expect(unsaved()!.textContent).toContain("1 unsaved change");
    expect(unsaved()!.textContent).toContain("saving changes the hours you share with remote teams");
    expect(unsaved()!.textContent).not.toContain("sorts");
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved\./);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]?.body).toEqual({ workingDay: { start: "08:30", end: "17:30", timeZone: "Europe/Lisbon" } });
    expect((screen.getByLabelText("Time zone") as HTMLInputElement).value).toBe("Europe/Lisbon");
    expect(unsaved()).toBeNull();
    fireEvent.change(screen.getByLabelText("Time zone"), { target: { value: "" } });
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]?.body).toEqual({ workingDay: { start: "08:30", end: "17:30", timeZone: "" } });
    await waitFor(() => expect(screen.getByText(/empty: the zone of your home \(Europe\/Prague\)/)).toBeTruthy());
  });

  test("Your CV lists the experience and the skill rows; a correction is marked as yours and saved with the privacy switch", async () => {
    const line = { what: "Built the booking API", employer: "Birchfield Example s.r.o.", tech: ["Python", "SQL"], from: 2019, to: null, kind: "hands-on", edited: false };
    view = { ...SAVED, experience: { entries: [line], skills: [{ name: "Python", depth: "daily", last: 2026, edited: false }, { name: "PHP", depth: "worked", last: 2013, edited: false }] }, sendEmployers: false };
    render(<App />);
    await screen.findByText("Version 4");
    const cv = screen.getByRole("region", { name: "Your CV" });
    expect((within(cv).getByLabelText("What you did, line 1") as HTMLInputElement).value).toBe("Built the booking API");
    expect((within(cv).getByLabelText("Technologies, line 1") as HTMLInputElement).value).toBe("Python, SQL");
    expect(within(cv).getAllByText("CV")[0]).toBeTruthy();
    expect(unsaved()).toBeNull();

    // the skills are in About you, not in Your CV
    expect(within(cv).queryByLabelText("Depth of PHP")).toBeNull();
    expect(cv.textContent).toContain("About you");
    const you = screen.getByRole("region", { name: "About you" });
    fireEvent.change(within(you).getByLabelText("Depth of PHP"), { target: { value: "basics" } });
    const last = within(you).getByLabelText("Last year PHP was used");
    fireEvent.change(last, { target: { value: "2011" } });
    fireEvent.blur(last);
    fireEvent.change(within(you).getByLabelText("Add a skill"), { target: { value: "Machine learning theory" } });
    fireEvent.click(within(you).getByRole("button", { name: "Add" }));
    expect(within(unsaved()!).getByText("1 unsaved change")).toBeTruthy();
    expect(unsaved()!.textContent).toContain("marks older scores “old”");
    // a profile edit that is not about the CV lines does not touch them
    fireEvent.click(within(screen.getByRole("group", { name: "Employer names in the CV lines golem gets" })).getByRole("button", { name: "kept" }));
    expect(within(unsaved()!).getByText("2 unsaved changes")).toBeTruthy();
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved/);
    const body = puts()[0]?.body as { experience: { entries: unknown[]; skills: { name: string; depth: string; last: number | null; edited: boolean }[] }; sendEmployers: boolean; profile?: unknown };
    expect(body.sendEmployers).toBe(true);
    expect((body.profile as { skills: string[] }).skills).toEqual(["Python", "PHP", "Machine learning theory"]);
    expect(body.experience.entries).toEqual([line]);
    expect(body.experience.skills).toEqual([
      { name: "Python", depth: "daily", last: 2026, edited: false },
      { name: "PHP", depth: "basics", last: 2011, edited: true },
      { name: "Machine learning theory", depth: "basics", last: null, edited: true },
    ]);
  });

  test("a removed CV line is hidden with a quiet control that brings it back; a line of the person's own is just dropped", async () => {
    const line = { what: "Built the booking API", employer: "", tech: [], from: 2019, to: null, kind: "hands-on", edited: false };
    view = { ...SAVED, experience: { entries: [line], skills: [{ name: "PHP", depth: "worked", last: 2013, edited: false }, { name: "Mine", depth: "basics", last: null, edited: true }] } };
    render(<App />);
    await screen.findByText("Version 4");
    const cv = screen.getByRole("region", { name: "Your CV" });
    const you = screen.getByRole("region", { name: "About you" });
    fireEvent.click(within(you).getByRole("button", { name: "Remove PHP" }));
    fireEvent.click(within(you).getByRole("button", { name: "Remove Mine" }));
    fireEvent.click(within(cv).getByRole("button", { name: /^Remove the line/ }));
    expect(within(you).getByText(/1 skill you removed/)).toBeTruthy();
    expect(within(cv).getByText(/1 line you removed/)).toBeTruthy();
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved/);
    expect((puts()[0]?.body as { experience: unknown }).experience).toEqual({ entries: [], skills: [], hidden: { entries: [line], skills: [{ name: "PHP", depth: "worked", last: 2013, edited: false }] } });
    expect((puts()[0]?.body as { profile: { skills: string[] } }).profile.skills).toEqual([]);
    fireEvent.click(within(cv).getByRole("button", { name: "show them" }));
    fireEvent.click(within(you).getByRole("button", { name: "show them" }));
    expect((within(cv).getByLabelText("What you did, line 1") as HTMLInputElement).value).toBe("Built the booking API");
    expect(within(you).getByLabelText("Skill 1")).toBeTruthy();
    expect(screen.queryByText(/lines? you removed/)).toBeNull();
  });

  test("About you asks what you want next and at which level, and says the years stay here", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    const you = screen.getByRole("region", { name: "About you" });
    expect((within(you).getByLabelText("What I want next") as HTMLTextAreaElement).value).toContain("Hands-on data work");
    const levels = within(you).getByRole("group", { name: "The levels you look for" });
    expect(within(levels).getAllByRole("button").map((b) => b.textContent)).toEqual(["hands-on senior", "staff or principal", "lead", "manager"]);
    expect(within(levels).getByRole("button", { name: "hands-on senior" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(you).getByRole("checkbox", { name: "also show roles below my level" }) as HTMLInputElement).checked).toBe(true);
    expect(you.textContent).toContain("not sent to golem");
    expect(within(you).getByLabelText("Years of work")).toBeTruthy();
    // the impact line says what the level does
    await waitFor(() => expect(you.textContent).toContain("roles below it stay in, with a note"));
    // the plain skills tag list is gone: the skills are rows
    expect(within(you).queryByRole("button", { name: "remove SQL" })).toBeNull();
    expect(within(you).getByRole("table", { name: "Skills with depth and last year used" })).toBeTruthy();
    expect(screen.getByLabelText("golem's reading of you").textContent).toContain("Works daily with SQL and Python");
  });

  test("a level, the switch and the text are saved with the profile, and the old scores turn old", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    const you = screen.getByRole("region", { name: "About you" });
    fireEvent.click(within(you).getByRole("button", { name: "lead" }));
    fireEvent.click(within(you).getByRole("button", { name: "hands-on senior" }));
    fireEvent.click(within(you).getByRole("checkbox", { name: "also show roles below my level" }));
    fireEvent.change(within(you).getByLabelText("What I want next"), { target: { value: "AI products. No labelling jobs." } });
    expect(within(unsaved()!).getByText("3 unsaved changes")).toBeTruthy();
    expect(unsaved()!.textContent).toContain("marks older scores “old”");
    expect(unsaved()!.textContent).not.toContain("sorts every posting");
    await waitFor(() => expect(you.textContent).toContain("roles below it are left out of the brief"));
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved/);
    expect(puts()[0]?.body).toEqual({ profile: { ...READ, next: "AI products. No labelling jobs.", levels: ["lead"], belowLevel: false } });
  });

  test("a skill typed in About you is a row with the depth basics, and the profile's list follows the rows", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    const you = screen.getByRole("region", { name: "About you" });
    fireEvent.change(within(you).getByLabelText("Add a skill"), { target: { value: "Rust" } });
    fireEvent.submit(within(you).getByLabelText("Add a skill").closest("form")!);
    expect((within(you).getByLabelText("Depth of Rust") as HTMLSelectElement).value).toBe("basics");
    fireEvent.change(within(you).getByLabelText("Depth of Rust"), { target: { value: "worked" } });
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    await screen.findByText(/Saved/);
    const body = puts()[0]?.body as { profile: { skills: string[] }; experience: { skills: { name: string; depth: string; edited: boolean }[] } };
    expect(body.profile.skills).toEqual(["SQL", "Python", "Rust"]);
    expect(body.experience.skills.at(-1)).toEqual({ name: "Rust", depth: "worked", last: null, edited: true });
  });

  test("an older profile without experience shows the empty note and Add a line", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    const cv = screen.getByRole("region", { name: "Your CV" });
    expect(cv.textContent).toContain("Press “Read it again”");
    fireEvent.click(within(cv).getByRole("button", { name: "Add a line" }));
    expect(within(cv).getByLabelText("What you did, line 1")).toBeTruthy();
    expect(unsaved()).not.toBeNull();
  });

  test("a failed save keeps the edits and says why", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    const f = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const orig = f.getMockImplementation() as (u: string, i?: RequestInit) => Promise<Response>;
    f.mockImplementation(async (url: string, init?: RequestInit) => (init?.method === "PUT" ? Response.json({ error: "roles holds more than 60 entries" }, { status: 400 }) : orig(url, init)));
    fireEvent.click(within(unsaved()!).getByRole("button", { name: "Save profile" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Not saved: roles holds more than 60 entries");
    expect(unsaved()).not.toBeNull();
  });

  test("the impact line counts the edited roles without saving, and the ring shows the count inside", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    await waitFor(() => expect(screen.getByRole("region", { name: "About you" }).textContent).toContain("Your roles make 10 of the 80 postings near you “your kind”"));
    fireEvent.change(screen.getByLabelText("Roles you want"), { target: { value: "Analytics Engineer" } });
    fireEvent.keyDown(screen.getByLabelText("Roles you want"), { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("region", { name: "About you" }).textContent).toContain("Your roles make 20 of the 80"));
    expect(screen.getByRole("region", { name: "About you" }).textContent).toContain("Saved now: 10 (+10 with this edit)");
    expect(impacts.at(-1)).toMatchObject({ roles: ["Data Engineer", "Analytics Engineer"], scope: "near", radiusKm: 30 });
    fireEvent.change(screen.getByLabelText("“Near” means"), { target: { value: "50" } });
    await waitFor(() => expect(screen.getByText(/within/).textContent).toContain("50 km"));
    await waitFor(() => expect(screen.getByRole("region", { name: "Where and how far" }).textContent).toContain("10 open postings"));
    expect(puts()).toHaveLength(0);
    expect(screen.getByRole("img", { name: /within 50 kilometres of home/ })).toBeTruthy();
  });

  test("What golem sees shows the CV with the contact details blacked out", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "What golem sees" }));
    const pre = await screen.findByLabelText("The CV as golem sees it");
    expect(pre.querySelectorAll("s")).toHaveLength(2);
    expect(pre.textContent).toContain("Data engineer.");
    expect(screen.getByText(/2 contact details blacked out/)).toBeTruthy();
  });

  test("read it again: the proposal goes into the fields, saved only by the bar", async () => {
    events = [JSON.stringify({ kind: "step", key: "profile", title: "Write the profile", status: "done" }), JSON.stringify({ kind: "result", profile: { ...READ, roles: ["Analytics Engineer"] }, homePlace: "" })];
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Read it again" }));
    await screen.findByText("What golem read this time");
    expect(calls.find((c) => c.url === "/api/intake")?.body).toEqual({});
    expect(puts()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Use these in my profile" }));
    expect(within(unsaved()!).getByText("1 unsaved change")).toBeTruthy();
    expect(screen.getByRole("button", { name: "remove Analytics Engineer" })).toBeTruthy();
    // what golem read never replaces what the person says they want next
    expect((screen.getByLabelText("What I want next") as HTMLTextAreaElement).value).toBe(READ.next);
    expect(puts()).toHaveLength(0);
  });

  test("no golem: the failure is said in place and the button is not disabled", async () => {
    intakeStatus = 503;
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Read it again" }));
    await screen.findByText(/golem is not reachable/);
    expect((screen.getByRole("button", { name: "Read it again" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Remove SQL" })).toBeTruthy();
  });

  test("Replace opens the paste box; Read it again then sends the new CV", async () => {
    events = [JSON.stringify({ kind: "result", profile: READ, homePlace: "" })];
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Your CV" }), { target: { value: "Dana Example. Data engineer." } });
    fireEvent.click(screen.getByRole("button", { name: "Read it again" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/intake")?.body).toEqual({ cv: "Dana Example. Data engineer.", cvName: "" }));
  });

  test("leaving with unsaved changes asks once; Stay keeps them, Leave goes", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    fireEvent.click(screen.getByRole("link", { name: "Pipeline" }));
    const dlg = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(window.location.hash).toBe("#profile");
    fireEvent.click(within(dlg).getByRole("button", { name: "Stay and keep editing" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(unsaved()).not.toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Pipeline" }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Pipeline" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Leave and discard" }));
    await waitFor(() => expect(window.location.hash).toBe("#pipeline"));
  });

  test("with nothing unsaved the links go straight away", async () => {
    render(<App />);
    await screen.findByText("Version 4");
    // jsdom would follow the link; what matters is that the page did not stop it.
    let stopped = false;
    const watch = (e: Event) => ((stopped = e.defaultPrevented), e.preventDefault());
    document.addEventListener("click", watch);
    fireEvent.click(screen.getByRole("link", { name: "Pipeline" }));
    document.removeEventListener("click", watch);
    expect(stopped).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("with no profile it says so and offers the first run", async () => {
    view = BLANK;
    render(<App />);
    await screen.findByText(/Nothing here yet/);
    expect(screen.getByRole("link", { name: "Start with your CV" }).getAttribute("href")).toBe("#start");
    expect(screen.getByText("Not saved yet.")).toBeTruthy();
    expect(screen.getByText(/Nothing to read yet/)).toBeTruthy();
    expect(screen.getByText(/No CV stored yet/)).toBeTruthy();
  });

  test("passes an axe check, with the bar open too", async () => {
    const { container } = render(<App />);
    await screen.findByText("Version 4");
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL" }));
    await screen.findByRole("region", { name: "Unsaved changes" });
    fireEvent.click(screen.getByRole("button", { name: "What golem sees" }));
    await screen.findByLabelText("The CV as golem sees it");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("privacy and data", () => {
  beforeEach(() => {
    view = SAVED;
    window.location.hash = "#profile";
  });

  test("the file, its size, the two lists, the tiles and the version line", async () => {
    render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    await within(data).findByText("~/.newmonday/newmonday.db");
    expect(data.textContent).toContain("14.2 MB");
    expect(data.textContent).toContain("never goes: your home place");
    expect(data.textContent).toContain("Online, from OpenFreeMap");
    await waitFor(() => expect(data.textContent).toContain("newMonday v0.2.0 · run by golem"));
  });

  test("the Map tiles line follows /api/map: offline says the file, not OpenFreeMap", async () => {
    mapTiles = "offline";
    try {
      render(<App />);
      const data = await screen.findByRole("region", { name: "Privacy and data" });
      await waitFor(() => expect(data.textContent).toContain("Offline, from the file map.pmtiles"));
      expect(data.textContent).not.toContain("Online, from OpenFreeMap");
    } finally {
      mapTiles = "online";
    }
  });

  test("the geocoder switch saves at once", async () => {
    render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    await within(data).findByText("~/.newmonday/newmonday.db");
    fireEvent.click(within(data).getByRole("button", { name: "off" }));
    await within(data).findByText(/No address is looked up now/);
    expect(calls.find((c) => c.url === "/api/geocoder")?.body).toEqual({ geocoder: "off" });
    expect(within(data).getByRole("button", { name: "off" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("Export everything hands the browser one file", async () => {
    const create = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    fireEvent.click(within(data).getByRole("button", { name: "Export everything" }));
    await within(data).findByText(/Saved newmonday-export-2026-12-01\.json/);
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("Delete everything says what goes, asks for the words, then returns to the first run", async () => {
    render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    await within(data).findByText("~/.newmonday/newmonday.db");
    fireEvent.click(within(data).getByRole("button", { name: "Delete everything" }));
    const dlg = await screen.findByRole("dialog", { name: "Delete everything?" });
    expect(dlg.textContent).toContain("3 scored matches");
    expect(dlg.textContent).toContain("2 rehearsals");
    expect(dlg.textContent).toContain("The public job postings the feeds read");
    expect(document.activeElement?.textContent).toBe("Cancel");
    fireEvent.click(within(dlg).getByRole("button", { name: "Delete everything" }));
    expect((await within(dlg).findByRole("alert")).textContent).toContain("Type delete everything");
    expect(calls.some((c) => c.url === "/api/data/delete")).toBe(false);
    fireEvent.change(within(dlg).getByLabelText(/Type delete everything/), { target: { value: "delete everything" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Delete everything" }));
    await waitFor(() => expect(window.location.hash).toBe("#start"));
    expect(calls.find((c) => c.url === "/api/data/delete")?.body).toEqual({ confirm: "delete everything" });
  });

  test("Cancel and Escape leave everything as it was", async () => {
    render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    fireEvent.click(within(data).getByRole("button", { name: "Delete everything" }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.url === "/api/data/delete")).toBe(false);
  });

  test("the dialog passes an axe check", async () => {
    const { container } = render(<App />);
    const data = await screen.findByRole("region", { name: "Privacy and data" });
    fireEvent.click(within(data).getByRole("button", { name: "Delete everything" }));
    await screen.findByRole("dialog");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
