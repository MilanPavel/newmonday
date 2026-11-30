import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";

const STATS = { read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", home: "" };
const EMPTY = { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] };
const BLANK = { onboarded: false, home: { place: "", scope: "near", radiusKm: 30, readable: false }, profile: EMPTY, cv: null, wishes: "", night: { budget: 20, hour: 2 } };
const READ = { roles: ["Data Engineer"], skills: ["SQL", "Python"], years: 9, languages: ["English"], wishes: ["remote"], avoid: ["on-call"] };

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let view: Record<string, unknown>;
let events: string[];
let intakeStatus: number;

const sse = (outs: unknown[]) => new Response(new ReadableStream({ start: (c) => (outs.forEach((o) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`))), c.close()) }), { headers: { "content-type": "text/event-stream" } });

beforeEach(() => {
  calls = [];
  view = BLANK;
  intakeStatus = 201;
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
        view = { ...view, onboarded: b["profile"] ? true : view["onboarded"], profile: b["profile"] ?? view["profile"], home: { ...(view["home"] as object), ...(b["home"] !== undefined ? { place: b["home"], readable: true } : {}), ...(b["scope"] ? { scope: b["scope"] } : {}), ...(b["radiusKm"] ? { radiusKm: b["radiusKm"] } : {}) } };
        return Response.json({ ...view, reclassified: b["home"] !== undefined || b["radiusKm"] !== undefined || b["profile"] !== undefined });
      }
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
    fireEvent.click(screen.getByRole("button", { name: "Looks right, save it" }));
    await screen.findByText("I'm on it.");
    const put = calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: typeof READ };
    expect(put.profile.roles).toEqual(["Data Engineer", "Analytics Engineer"]);
    expect(put.profile.avoid).toEqual([]);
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
    fireEvent.click(screen.getByRole("button", { name: "Looks right, save it" }));
    await screen.findByText("I'm on it.");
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

describe("the Profile screen", () => {
  beforeEach(() => {
    view = { onboarded: true, home: { place: "Prague, Czechia", scope: "near", radiusKm: 30, readable: true }, profile: READ, cv: { name: "cv.txt", chars: 1234 }, wishes: "", night: { budget: 20, hour: 2 } };
    window.location.hash = "#profile";
  });

  test("shows the profile, every field editable, saved by hand", async () => {
    render(<App />);
    await screen.findByText("Data Engineer");
    expect(screen.getByText(/Stored on this machine: cv.txt/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "remove SQL" }));
    fireEvent.change(screen.getByLabelText("Years of work"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText(/The title filter follows your roles/);
    expect((calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: typeof READ }).profile).toMatchObject({ skills: ["Python"], years: 11 });
  });

  test("holds the night-shift box and the data lines that left the chrome", async () => {
    render(<App />);
    const night = await screen.findByRole("region", { name: "Night shift" });
    expect(within(night).getByText("02:00")).toBeTruthy();
    expect(within(night).getByText("near me")).toBeTruthy();
    const data = screen.getByRole("region", { name: "Privacy and data" });
    expect(within(data).getByText("this machine")).toBeTruthy();
    expect(within(data).getByText("newmonday v0.1")).toBeTruthy();
  });

  test("a new home and radius are saved and the postings sorted again", async () => {
    render(<App />);
    await screen.findByText("Data Engineer");
    fireEvent.change(screen.getByLabelText("Home place"), { target: { value: "Brn" } });
    fireEvent.click(await screen.findByRole("button", { name: /Brno/ }));
    fireEvent.change(screen.getByLabelText("“Near” means within (km)"), { target: { value: "50" } });
    fireEvent.click(within(screen.getByRole("group", { name: "How far should newmonday look?" })).getByRole("button", { name: "Europe" }));
    fireEvent.click(screen.getByRole("button", { name: "Save home" }));
    await screen.findByText(/sorted again for the new home/);
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({ home: "Brno, Czechia", scope: "europe", radiusKm: 50, nightBudget: 20, nightHour: 2 });
  });

  test("read my CV again shows the steps and the proposal; the profile changes only on Replace", async () => {
    events = [JSON.stringify({ kind: "step", key: "profile", title: "Write the profile", status: "done" }), JSON.stringify({ kind: "result", profile: { ...READ, roles: ["Analytics Engineer"] }, homePlace: "" })];
    render(<App />);
    await screen.findByText("Data Engineer");
    fireEvent.click(screen.getByRole("button", { name: "Read my CV again" }));
    await screen.findByText("What golem read, to review");
    expect(calls.find((c) => c.url === "/api/intake")?.body).toEqual({});
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Replace my profile with this" }));
    await screen.findByText(/Replaced/);
    expect((calls.filter((c) => c.method === "PUT").at(-1)?.body as { profile: typeof READ }).profile.roles).toEqual(["Analytics Engineer"]);
  });

  test("no golem: the failure is plain and the profile stays as it was", async () => {
    intakeStatus = 503;
    render(<App />);
    await screen.findByText("Data Engineer");
    fireEvent.click(screen.getByRole("button", { name: "Read my CV again" }));
    await screen.findByText(/golem is not reachable/);
    expect(screen.getByText("Data Engineer")).toBeTruthy();
  });

  test("with no profile it says so and offers the first run", async () => {
    view = BLANK;
    render(<App />);
    await screen.findByText(/Nothing here yet/);
    expect(screen.getByRole("link", { name: "Start with your CV" }).getAttribute("href")).toBe("#start");
  });

  test("passes an axe check", async () => {
    const { container } = render(<App />);
    await screen.findByText("Data Engineer");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("the night shift settings", () => {
  test("the budget and the hour sit next to the scope and are saved with the home", async () => {
    view = { ...BLANK, onboarded: true, home: { place: "Brno, Czechia", scope: "near", radiusKm: 30, readable: true } };
    window.location.hash = "#profile";
    render(<App />);
    const budget = (await screen.findByLabelText("Postings golem scores a night")) as HTMLInputElement;
    expect(budget.value).toBe("20");
    expect((screen.getByLabelText("The night shift starts at") as HTMLSelectElement).value).toBe("2");
    fireEvent.change(budget, { target: { value: "80" } });
    expect(budget.value).toBe("60");
    fireEvent.change(budget, { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("The night shift starts at"), { target: { value: "23" } });
    fireEvent.click(screen.getByRole("button", { name: "Save home" }));
    await screen.findByText(/^Saved/);
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toMatchObject({ nightBudget: 0, nightHour: 23 });
  });
});
