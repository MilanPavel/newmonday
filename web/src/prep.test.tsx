/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { InterviewPrep } from "./prep.tsx";
import type { Pack, PrepList, Story } from "./prep-api.ts";
import { prepRouteOf } from "./routes.ts";

const iv = { date: "2026-12-03", time: "10:00", minutes: 60, round: 2, rounds: 3, kind: "technical", place: "online" };
const q = (id: number, text: string, why: any[], o: any = {}) => ({ id, text, rank: id, why, addedBy: "golem", practised: 0, state: "new", lastPractised: null, ...o });
const QUESTIONS = Array.from({ length: 8 }, (_, i) => q(i + 1, `Question number ${i + 1}?`, [{ kind: i % 2 ? "gap" : "posting", text: `reason ${i + 1}`, sources: i === 0 ? [1] : [] }], i === 0 ? { practised: 2, state: "strong" } : {}));
const pack = (o: Partial<Pack> = {}): Pack => ({
  id: 1, kind: "posting", status: "ready", error: null, application: 10, posting: 7, title: "Data Engineer", company: "Acme", round: 2, interview: iv, daysTo: 3, steps: [], builtAt: "2026-11-29T10:00:00Z", missing: [],
  sources: [{ n: 1, url: "https://acme.example/about", title: "About Acme", date: "2026-09-01" }],
  facts: [{ text: "Acme makes route software.", sources: [1] }],
  process: [{ name: "Technical", detail: "Live SQL.", origin: "their page", sources: [1] }],
  questions: QUESTIONS, gaps: [{ gap: "Kafka is a plus", say: "I have not run Kafka.", study: ["Read the intro"], askBack: "Why streaming now?", done: false }],
  stories: [{ ask: "owning a pipeline", story: { id: 1, title: "The nightly move", number: "40 jobs" }, note: "", by: "golem" }, { ask: "streaming", story: null, note: "nothing in your CV", by: "golem" }],
  askThem: ["Does the team grow?"], money: { lines: [{ kind: "posting", text: "CZK 100,000", source: null }, { kind: "public", text: "CZK 90,000", source: 1 }], floorSet: false }, notes: "", debriefs: [],
  ready: { items: [{ key: "company", state: "ok", label: "company read", done: 1, total: 1 }, { key: "questions", state: "half", label: "1 of 8 questions practised", done: 1, total: 8 }, { key: "gaps", state: "no", label: "0 of 1 gaps prepared", done: 0, total: 1 }], percent: 50 }, ...o,
});
const STORY = (id: number, title: string, o: Partial<Story> = {}): Story => ({ id, title, situation: "S", task: "T", action: "A", result: "R", number: "40 jobs", draftedBy: "golem", createdAt: "", updatedAt: "", ...o });
const summary = (id: number, status: any = "ready") => ({ id, status, percent: 50, builtAt: null, missing: 0 });
const list = (o: Partial<PrepList> = {}): PrepList => ({
  today: "2026-11-30", upcoming: [{ application: 10, posting: 7, title: "Data Engineer", company: "Acme", stage: "interview", interview: iv, daysTo: 3, pack: summary(1) }], undated: [{ application: 11, posting: 8, title: "Analyst", company: "Birch", stage: "applied", since: "2026-11-26" }],
  usual: null, stories: 2, settings: { floor: null, floorSet: false, cap: 2 }, golem: { available: true, reason: null }, ...o,
});

let packs: Record<number, Pack>;
let L: PrepList;
let stories: Story[];
let debriefs: any[];
const calls: string[] = [];
const body = (i?: RequestInit) => (i?.body ? JSON.parse(String(i.body)) : {});

beforeEach(() => {
  packs = { 1: pack() };
  L = list();
  stories = [STORY(1, "The nightly move"), STORY(2, "Finance models", { draftedBy: "you" })];
  debriefs = [];
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url} ${init?.body ?? ""}`.trim());
    let m: RegExpExecArray | null;
    if (url === "/api/prep") return Response.json(L);
    if (url === "/api/prep/settings") { L.settings = { floor: body(init).floor, floorSet: body(init).floor !== null, cap: 2 }; return Response.json({ settings: L.settings }); }
    if ((m = /^\/api\/prep\/packs\/(\d+)\/events$/.exec(url))) return new Response(`data: ${JSON.stringify({ kind: "pack", pack: packs[+m[1]!] })}\n\n`);
    if ((m = /^\/api\/prep\/packs\/(\d+)\/refresh$/.exec(url))) { const p = packs[+m[1]!]!; packs[p.id] = { ...p, status: "waiting", error: "no golem" }; return Response.json({ pack: packs[p.id], golem: { available: false, reason: "no golem" } }); }
    if ((m = /^\/api\/prep\/packs\/(\d+)\/questions$/.exec(url))) { const p = packs[+m[1]!]!; packs[p.id] = { ...p, questions: [...p.questions, q(99, body(init).text, [], { addedBy: "you" })] }; return Response.json({ pack: packs[p.id] }); }
    if ((m = /^\/api\/prep\/packs\/(\d+)$/.exec(url))) {
      const p = packs[+m[1]!]!;
      if (method === "PATCH") {
        const b = body(init);
        packs[p.id] = { ...p, ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.gapsDone ? { gaps: p.gaps.map((g) => ({ ...g, done: b.gapsDone.includes(g.gap) })) } : {}), ...(b.storyMap ? { stories: p.stories.map((s) => (s.ask === b.storyMap[0].ask ? { ...s, story: b.storyMap[0].story === null ? null : { id: b.storyMap[0].story, title: stories.find((x) => x.id === b.storyMap[0].story)!.title, number: "" }, by: "you" as const } : s)) } : {}) };
      }
      return Response.json({ pack: packs[p.id] });
    }
    if (url === "/api/prep/packs/1/print") return Response.json({ print: { title: "Data Engineer", company: "Acme", round: 2, interview: iv, partial: [], facts: [{ text: "Acme makes route software.", sources: [1] }], process: [], questions: [], stories: [], gaps: [], askThem: [], money: ["CZK 100,000"], sources: [] } });
    if (url === "/api/stories" && method === "GET") return Response.json({ stories, draft: { state: "idle", error: null, added: 0, startedAt: null }, golem: { available: false, reason: "no golem" } });
    if (url === "/api/stories" && method === "POST") { const s = STORY(9, body(init).title, { draftedBy: "you" }); stories = [...stories, s]; return Response.json({ story: s }, { status: 201 });}
    if ((m = /^\/api\/stories\/(\d+)$/.exec(url))) { if (method === "DELETE") { stories = stories.filter((s) => s.id !== +m![1]!); return Response.json({ stories }); } const s = { ...stories.find((x) => x.id === +m![1]!)!, ...body(init), draftedBy: "you" as const }; stories = stories.map((x) => (x.id === s.id ? s : x)); return Response.json({ story: s }); }
    if (url === "/api/stories/draft") return Response.json({ draft: { state: "failed", error: "no golem", added: 0, startedAt: null }, golem: { available: false, reason: "no golem" } }, { status: 202 });
    if (url.startsWith("/api/prep/debriefs?")) return Response.json({ debriefs });
    if (url === "/api/prep/debriefs" && method === "POST") { const d = { id: 5, application: 10, company: "Acme", title: "Data Engineer", round: 2, kind: "", heldOn: "2026-12-03", body: body(init).body, questions: String(body(init).questions).split("\n"), thankYou: { status: "waiting", subject: "", body: "", error: "no golem" }, createdAt: "" }; debriefs = [d]; return Response.json({ debrief: d, golem: { available: false, reason: "no golem" } }, { status: 201 }); }
    if (url === "/api/prep/debriefs/5/thank-you") { debriefs = [{ ...debriefs[0], thankYou: { status: "ready", subject: "Thanks", body: "Thank you for your time.", error: null } }]; return Response.json({ debrief: debriefs[0], golem: { available: true, reason: null } }, { status: 202 }); }
    if (url === "/api/applications" && method === "PATCH") return Response.json({});
    if ((m = /^\/api\/applications\/(\d+)$/.exec(url)) && method === "PATCH") return Response.json({ today: "2026-11-30", applications: [] });
    if (url === "/api/applications") return Response.json({ today: "2026-11-30", applications: [] });
    return Response.json({ role: "admin", read: 0, inArea: 0, yourKind: 0, matches: 0, needsYou: 0, applications: 0, feeds: 0, snapshot: null, scope: "near", feedsList: [] });
  }));
  window.location.hash = "";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const open = (route: any = { kind: "card", application: 10 }) => render(<InterviewPrep route={route} onChange={() => undefined} />);
const card = (name: RegExp) => screen.getByRole("region", { name });
const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };

describe("routes", () => {
  test("names the pages of Interview prep", () => {
    expect(prepRouteOf("#prep")).toEqual({ kind: "list" });
    expect(prepRouteOf("#prep/a/12")).toEqual({ kind: "card", application: 12 });
    expect(prepRouteOf("#prep/usual").kind).toBe("usual");
    expect(prepRouteOf("#prep/stories").kind).toBe("stories");
    // the drill sits on a pack
    expect(prepRouteOf("#prep/a/12/drill")).toEqual({ kind: "card", application: 12, drill: { mode: "resume" } });
    expect(prepRouteOf("#prep/a/12/drill/new")).toEqual({ kind: "card", application: 12, drill: { mode: "new" } });
    expect(prepRouteOf("#prep/a/12/drill/q/45")).toEqual({ kind: "card", application: 12, drill: { mode: "question", question: 45 } });
    expect(prepRouteOf("#prep/usual/drill")).toEqual({ kind: "usual", drill: { mode: "resume" } });
    expect(prepRouteOf("#prep/usual/drill/q/3")).toEqual({ kind: "usual", drill: { mode: "question", question: 3 } });
    expect(prepRouteOf("#prep/a/12/drill/nonsense")).toEqual({ kind: "list" });
    // the old rehearsal's addresses are sent on
    expect(prepRouteOf("#prep/7")).toEqual({ kind: "legacy", posting: 7 });
    expect(prepRouteOf("#prep/rehearse")).toEqual({ kind: "legacy", posting: null });
  });
});

describe("the list", () => {
  test("shows coming up with days, no date yet, and the two without a posting", async () => {
    open({ kind: "list" });
    expect(await screen.findByText(/in 3 days/)).toBeTruthy();
    expect(screen.getByText("Applied, no date yet")).toBeTruthy();
    expect(screen.getByText(/Your stories · 2/)).toBeTruthy();
    expect(screen.getByText("The usual questions")).toBeTruthy();
    // with no pack picked, the first one opens beside the list
    expect(await screen.findByRole("heading", { name: "Acme, Data Engineer" })).toBeTruthy();
  });

  test("sets a date in place and goes to the pack", async () => {
    open({ kind: "list" });
    fireEvent.click(await screen.findByRole("button", { name: /set a date/ }));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-10" } });
    fireEvent.click(screen.getByRole("button", { name: "Set the date" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH /api/applications/11") && c.includes("2026-12-10"))).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe("#prep/a/11"));
  });

  test("has an empty state for no applications", async () => {
    L = list({ upcoming: [], undated: [] });
    open({ kind: "list" });
    expect(await screen.findByText("No interviews to prepare for yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the pipeline" })).toBeTruthy();
  });

  test("the nav opens it", async () => {
    window.location.hash = "#prep";
    render(<App />);
    expect(await screen.findByText("Coming up")).toBeTruthy();
  });
});

describe("a pack", () => {
  test("shows the header, the Ready bar and every section", async () => {
    const { container } = open();
    expect(await screen.findByRole("heading", { name: "Acme, Data Engineer" })).toBeTruthy();
    expect(screen.getByText(/Round 2 of 3: technical, 60 min/)).toBeTruthy();
    expect(screen.getByText(/10:00–11:00/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Rehearse 20 min" }).getAttribute("href")).toBe("#prep/a/10/drill/new");
    const ready = screen.getByRole("group", { name: "Ready" });
    expect(within(ready).getAllByRole("button")).toHaveLength(3);
    for (const name of [/What golem found/, /How they interview/, /Likely questions/, /The gap, honestly/, /Your stories for this one/, /Questions for them/, /Money/, /Your notes/, /After Thursday/]) expect(card(name)).toBeTruthy();
    expect(container.querySelectorAll(".pr-q")).toHaveLength(6);
  });

  test("a Ready item jumps to its section", async () => {
    open();
    await screen.findByRole("heading", { name: "Acme, Data Engineer" });
    fireEvent.click(screen.getByRole("button", { name: /company read/ }));
    expect(document.activeElement?.id).toBe("pk-co");
  });

  test("questions: filters, more, practise opens the drill with that question first, and your own", async () => {
    const { container } = open();
    const qs = await screen.findByRole("region", { name: /Likely questions/ });
    fireEvent.click(within(qs).getByRole("button", { name: "your gaps" }));
    expect(container.querySelectorAll(".pr-q")).toHaveLength(4);
    fireEvent.click(within(qs).getByRole("button", { name: "all" }));
    fireEvent.click(within(qs).getByRole("button", { name: "+ 2 more" }));
    expect(container.querySelectorAll(".pr-q")).toHaveLength(8);
    expect(within(qs).getByText("practised 2× · strong")).toBeTruthy();
    expect(within(qs).getByRole("link", { name: /practise: Question number 2\?/ }).getAttribute("href")).toBe("#prep/a/10/drill/q/2");
    fireEvent.click(within(qs).getByRole("button", { name: "add a question" }));
    fireEvent.change(within(qs).getByLabelText("Your question"), { target: { value: "My own?" } });
    fireEvent.click(within(qs).getByRole("button", { name: "Add" }));
    expect(await within(qs).findByText("My own?")).toBeTruthy();
  });

  test("the gap is ticked as prepared", async () => {
    open();
    const gap = await screen.findByRole("region", { name: /The gap/ });
    fireEvent.click(within(gap).getByRole("checkbox"));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH /api/prep/packs/1") && c.includes('"gapsDone":["Kafka is a plus"]'))).toBe(true));
  });

  test("another story can be picked for an ask, and no story links to the gap", async () => {
    open();
    const st = await screen.findByRole("region", { name: /Your stories for this one/ });
    expect(within(st).getByText("see the gap")).toBeTruthy();
    await waitFor(() => expect(calls).toContain("GET /api/stories"));
    fireEvent.click(within(st).getAllByRole("button", { name: /change/ })[0]!);
    fireEvent.change(within(st).getByLabelText("Story for: owning a pipeline"), { target: { value: "2" } });
    await waitFor(() => expect(calls.some((c) => c.includes('"storyMap":[{"ask":"owning a pipeline","story":2}]'))).toBe(true));
    expect(await within(st).findByText("your pick")).toBeTruthy();
  });

  test("money keeps your floor through the settings only", async () => {
    open();
    const money = await screen.findByRole("region", { name: /Money/ });
    expect(within(money).getByText("yours only, never sent")).toBeTruthy();
    const input = within(money).getByLabelText("your floor");
    fireEvent.change(input, { target: { value: "95,000" } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toContain('PUT /api/prep/settings {"floor":95000}'));
    fireEvent.change(input, { target: { value: "lots" } });
    fireEvent.blur(input);
    expect(await within(money).findByRole("alert")).toBeTruthy();
  });

  test("notes save, and Read my notes asks for a refresh that reuses the research", async () => {
    open();
    const notes = await screen.findByRole("region", { name: /Your notes/ });
    fireEvent.change(within(notes).getByLabelText("Your notes"), { target: { value: "a friend said SQL" } });
    fireEvent.click(within(notes).getByRole("button", { name: "Read my notes" }));
    await waitFor(() => expect(calls).toContain('POST /api/prep/packs/1/refresh {"reuseResearch":true}'));
    expect(calls.some((c) => c.startsWith("PATCH /api/prep/packs/1") && c.includes("a friend said SQL"))).toBe(true);
    expect(await within(notes).findByText(/golem is not available: no golem/)).toBeTruthy();
  });

  test("the debrief saves and the thank-you can be drafted and copied", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    open();
    const after = await screen.findByRole("region", { name: /After Thursday/ });
    fireEvent.click(within(after).getByRole("button", { name: "Debrief" }));
    fireEvent.change(within(after).getByLabelText(/What they asked/), { target: { value: "Why us?\nWhy now?" } });
    fireEvent.click(within(after).getByRole("button", { name: "Save the debrief" }));
    expect(await within(after).findByText(/golem is not available, so the note is not written yet/)).toBeTruthy();
    fireEvent.click(within(after).getByRole("button", { name: "Draft the note now" }));
    fireEvent.click(await within(after).findByRole("button", { name: "Copy the note" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("Subject: Thanks\n\nThank you for your time."));
    expect(within(after).getByText(/newMonday sends nothing/)).toBeTruthy();
  });

  test("the one-pager is fetched and handed to the browser's print", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    window.print = print;
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Print the one-pager" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(calls).toContain("GET /api/prep/packs/1/print");
    expect(screen.getByTestId("print-page").textContent).toContain("CZK 100,000");
  });

  test("passes an axe check", async () => {
    const { container } = open();
    await screen.findByRole("heading", { name: "Acme, Data Engineer" });
    const r = await axe.run(container, AXE);
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  });
});

describe("states", () => {
  test("waiting for golem says why, offers Build now and explains again", async () => {
    packs[1] = pack({ status: "waiting", error: "golem is not reachable", facts: [], questions: [], process: [], sources: [], gaps: [], stories: [], askThem: [], money: { lines: [], floorSet: false }, ready: { items: [], percent: 0 } });
    open();
    expect(await screen.findByText("This pack is waiting for golem")).toBeTruthy();
    expect(screen.getByText(/golem is not available: golem is not reachable/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Ready" })).toBeNull();
    expect(screen.getByRole("region", { name: /Your notes/ })).toBeTruthy();
    const b = screen.getByRole("button", { name: "Build now" });
    expect((b as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(b);
    expect(await screen.findByText(/Asked again: golem is still not available/)).toBeTruthy();
  });

  test("building shows the live steps", async () => {
    packs[1] = pack({ status: "building", facts: [], questions: [], process: [], sources: [], gaps: [], stories: [], askThem: [], steps: [{ key: "research", title: "Read about the company", status: "done" }, { key: "write", title: "Write the pack", status: "running" }] });
    open();
    expect(await screen.findByText("golem is building this pack")).toBeTruthy();
    expect(screen.getByText("Read about the company")).toBeTruthy();
    expect(screen.getByText("Write the pack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  test("a refresh keeps the old pack on screen", async () => {
    packs[1] = pack({ status: "building", steps: [{ key: "research", title: "Read about the company", status: "running" }] });
    open();
    expect(await screen.findByText("Refreshing the pack")).toBeTruthy();
    expect(screen.getByText("Acme makes route software.")).toBeTruthy();
  });

  test("a build time that is not a date shows no \"researched\" line, never undefined", async () => {
    packs[1] = pack({ builtAt: "x" });
    open();
    const co = await screen.findByRole("region", { name: /What golem found/ });
    expect(co.textContent).not.toContain("undefined");
    expect(co.textContent).not.toContain("researched");
  });

  test("a build time shows as researched 29 Nov", async () => {
    open();
    const co = await screen.findByRole("region", { name: /What golem found/ });
    expect(co.textContent).toContain("researched 29 Nov");
  });

  test("a part missing: the rest shows, with try again", async () => {
    packs[1] = pack({ missing: [{ part: "research", reason: "the site did not answer" }], facts: [], sources: [] });
    open();
    const co = await screen.findByRole("region", { name: /What golem found/ });
    expect(within(co).getByText(/golem could not read about the company/)).toBeTruthy();
    fireEvent.click(within(co).getByRole("button", { name: "try again" }));
    await waitFor(() => expect(calls).toContain('POST /api/prep/packs/1/refresh {"reuseResearch":false}'));
    expect(screen.getByRole("region", { name: /Likely questions/ })).toBeTruthy();
  });

  test("research golem's researcher was refused says why where the research would be, with what to add", async () => {
    packs[1] = pack({ missing: [{ part: "research", reason: "golem's researcher may not use the web: allow web_search and web_fetch in golem", kind: "refused" }], facts: [], sources: [] });
    open();
    const co = await screen.findByRole("region", { name: /What golem found/ });
    expect(within(co).getByText(/golem refused the researcher's web tools, so no offices were read\./)).toBeTruthy();
    expect(within(co).queryByText(/golem could not read about the company/)).toBeNull();
    expect(within(co).getByText("Add two rules to golem's config: Settings, Config file, in the golem app.")).toBeTruthy();
    expect(within(co).getByRole("button", { name: "copy the rules" })).toBeTruthy();
    expect(within(co).getByRole("button", { name: "try again" })).toBeTruthy();
  });

  test("failed and canceled say so and offer a new try", async () => {
    packs[1] = pack({ status: "failed", error: "it broke" });
    const { unmount } = open();
    expect(await screen.findByText("The build failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    unmount();
    packs[1] = pack({ status: "canceled" });
    open();
    expect(await screen.findByText("You stopped the build")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Build again" })).toBeTruthy();
  });

  test("a card without a date asks for one", async () => {
    open({ kind: "card", application: 11 });
    expect(await screen.findByText("No interview date yet")).toBeTruthy();
    expect(screen.getAllByLabelText("Date").length).toBeGreaterThan(0);
  });
});

describe("the story bank", () => {
  test("adds, edits and deletes with a confirm, and drafting explains when golem is away", async () => {
    render(<InterviewPrep route={{ kind: "stories" }} onChange={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "The nightly move" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a story" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "A new one" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the story" }));
    expect(await screen.findByRole("heading", { name: "A new one" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /edit The nightly move/ }));
    fireEvent.change(screen.getByLabelText(/Result/), { target: { value: "Fewer failures" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the story" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH /api/stories/1") && c.includes("Fewer failures"))).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: /delete Finance models/ }));
    expect(screen.getByText(/Packs that used it say "no story"/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete it" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Finance models" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Draft from my CV" }));
    expect(await screen.findByText(/golem could not draft your stories/)).toBeTruthy();
  });

  test("passes an axe check, also while editing", async () => {
    const { container } = render(<InterviewPrep route={{ kind: "stories" }} onChange={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a story" }));
    const r = await axe.run(container, AXE);
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  });
});
