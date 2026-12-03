/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { STAGES, type Application, type PrepStatus, type PrepView, type StudioInfo } from "./api.ts";
import { App } from "./app.tsx";
import { safeHref } from "./studio.tsx";

const STATS = { role: "admin", read: 900, inArea: 120, yourKind: 40, matches: 3, needsYou: 1, applications: 1, feeds: 9, snapshot: "2026-11-30T10:00:00Z", scope: "near", home: "Brno, Czechia" };
const ONBOARDED = { onboarded: true, home: { place: "Brno, Czechia", scope: "near", radiusKm: 30, readable: true }, profile: { roles: [], skills: [], years: 0, languages: [], wishes: [], avoid: [] }, cv: { name: "cv.txt", chars: 400 }, wishes: "" };

const DRAFT = {
  cvChanges: [
    { section: "Summary", before: "Data engineer with six years of SQL.", after: "Data engineer, six years of SQL and pipelines.", reason: "The posting leads with pipelines" },
    { section: "Experience", before: "Built nightly pipelines.", after: "Built and ran nightly pipelines in SQL.", reason: "It asks for SQL" },
  ],
  letter: "Dear Acme team,\n\nI build quiet pipelines.",
  answers: [{ question: "Why Acme?", answer: "Because of the anvils." }],
};
const RESEARCH = "Acme makes anvils. <b>not bold</b> Read https://acme.example.test/about and javascript:alert(1).";

const view = (status: PrepStatus, o: Partial<PrepView> = {}): PrepView => ({
  id: 5,
  posting: 7,
  title: "Senior Data Engineer",
  company: "Acme",
  status,
  error: null,
  questions: ["Why Acme?"],
  steps: [
    { key: "research", title: "Research the company", status: "done" },
    { key: "draft", title: "Write the draft", status: "done" },
  ],
  research: RESEARCH,
  links: ["https://acme.example.test/about", "javascript:alert(1)", "ftp://files.example.test/x"],
  draft: DRAFT,
  changedCv: null,
  startedAt: "2026-12-01T09:00:00Z",
  finishedAt: null,
  ...o,
});
const kept = (o: Partial<PrepView> = {}) =>
  view("kept", { finishedAt: "2026-12-01T09:10:00Z", changedCv: { text: "Alex Sample | alex.sample@example.test\n\nData engineer, six years of SQL and pipelines.\n", unplaced: [1] }, ...o });

type Server = { info: StudioInfo; apps: Application[]; events: PrepView[]; open: ReadableStreamDefaultController<Uint8Array> | null; startStatus: number; answerStatus: number; adCheck?: { state: string; notice: string | null } };
let server: Server;
let calls: { method: string; url: string; body: any }[];
const enc = new TextEncoder();

const info = (o: Partial<StudioInfo> = {}): StudioInfo => ({
  posting: { id: 7, title: "Senior Data Engineer", company: "Acme", place: "Brno", url: "https://jobs.example.test/7", hasText: true },
  hasCv: true,
  confirmed: true,
  preparation: null,
  golem: { available: true, reason: null },
  ...o,
});

const push = (v: PrepView) => server.open?.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "view", view: v })}\n\n`));

beforeEach(() => {
  calls = [];
  server = { info: info(), apps: [], events: [], open: null, startStatus: 201, answerStatus: 200 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/api/stats") return Response.json(STATS);
      if (url === "/api/profile") return Response.json(ONBOARDED);
      if (url === "/api/applications") return Response.json({ today: "2026-12-01", stages: STAGES, applications: server.apps });
      if (url === "/api/studio/7" && method === "GET") return Response.json(server.info);
      if (url === "/api/studio/7/prepare") {
        if (server.startStatus !== 201) return Response.json({ error: "golem could not start the run: daemon refused", golem: false }, { status: server.startStatus });
        return Response.json({ preparation: { ...view("running", { steps: [], draft: null, research: "", links: [] }), ...(server.adCheck ? { adCheck: server.adCheck } : {}) } }, { status: 201 });
      }
      if (url === "/api/preparations/5/events") {
        return new Response(
          new ReadableStream<Uint8Array>({
            start: (c) => {
              server.open = c;
              for (const e of server.events) c.enqueue(enc.encode(`data: ${JSON.stringify({ kind: "view", view: e })}\n\n`));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url === "/api/preparations/5/answer") {
        if (server.answerStatus !== 200) return Response.json({ error: "this draft is not waiting for you" }, { status: server.answerStatus });
        return Response.json({ preparation: view("running") });
      }
      if (url === "/api/preparations/5/cancel") return Response.json({ canceled: true });
      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
  window.location.hash = "#studio/7";
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const shown = async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Senior Data Engineer" });
};
const axeOk = async () => {
  const { violations } = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
};

describe("the studio before a draft", () => {
  test("asks for the form's questions and starts the preparation", async () => {
    await shown();
    expect(screen.getByRole("heading", { name: "Application studio" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/The form's questions/), { target: { value: "Why Acme?\nNotice period?" } });
    fireEvent.click(screen.getByRole("button", { name: "Prepare the application" }));
    await screen.findByText("golem is working on it");
    expect(calls.find((c) => c.url === "/api/studio/7/prepare")?.body).toEqual({ questions: "Why Acme?\nNotice period?" });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    await axeOk();
  });

  test("a closed ad gives a notice and the draft goes on all the same", async () => {
    server.adCheck = { state: "closed", notice: "The ad's page says it is gone. It may be closed. You can still prepare an application." };
    await shown();
    expect(screen.queryByText(/may be closed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Prepare the application" }));
    await screen.findByText("golem is working on it");
    expect(screen.getByText(/The ad's page says it is gone/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("an ad the feed dropped is said at once, and the button is not disabled", async () => {
    server.info = info({ posting: { ...info().posting, closed: true } });
    await shown();
    expect(screen.getByText(/The feed no longer lists this ad/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Prepare the application" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("without a stored CV it says so and links to the profile", async () => {
    server.info = info({ hasCv: false });
    await shown();
    expect(screen.getByText(/No CV is stored/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "add it on the profile screen" }).getAttribute("href")).toBe("#profile");
    const button = screen.getByRole("button", { name: "Prepare the application" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    server.startStatus = 409;
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain("daemon refused");
    expect(calls.some((c) => c.method === "POST" && /prepare|studio/.test(c.url))).toBe(true);
  });

  test("without golem it says so and shows the reason when the start fails", async () => {
    server.info = info({ golem: { available: false, reason: "this server was started without golem" } });
    server.startStatus = 503;
    await shown();
    expect(screen.getByText(/golem is not available: this server was started without golem/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Prepare the application" }));
    expect((await screen.findByRole("alert")).textContent).toContain("golem is not available: golem could not start the run: daemon refused");
  });
});

describe("a running preparation", () => {
  test("shows the steps and follows the run until it waits", async () => {
    server.info = info({ preparation: view("running", { draft: null, research: "", links: [], steps: [{ key: "research", title: "Research the company", status: "running" }] }) });
    await shown();
    expect(screen.getByText("golem is writing the draft")).toBeTruthy();
    expect(screen.getByText("Research the company")).toBeTruthy();
    await waitFor(() => expect(server.open).not.toBeNull());
    await axeOk();
    push(view("waiting"));
    await screen.findByRole("button", { name: "Keep it" });
    expect(screen.getByText("the draft waits for you")).toBeTruthy();
  });

  test("cancel asks the server to stop the run", async () => {
    server.info = info({ preparation: view("running", { draft: null, steps: [] }) });
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/preparations/5/cancel" && c.method === "POST")).toBe(true));
  });
});

describe("a draft that waits for the person", () => {
  beforeEach(() => {
    server.info = info({ preparation: view("waiting") });
  });

  test("shows every CV change as before and after with its reason", async () => {
    await shown();
    const first = screen.getByText("Summary").closest("li") as HTMLElement;
    expect(within(first).getByText("Data engineer with six years of SQL.").tagName).toBe("DEL");
    expect(within(first).getByText("Data engineer, six years of SQL and pipelines.").tagName).toBe("INS");
    expect(within(first).getByText("// The posting leads with pipelines")).toBeTruthy();
    expect(screen.getByText("Experience")).toBeTruthy();
  });

  test("the letter, the answers and the research are on their tabs", async () => {
    await shown();
    fireEvent.click(screen.getByRole("tab", { name: "Letter" }));
    expect(screen.getByText("I build quiet pipelines.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Answers" }));
    expect(screen.getByText("Why Acme?")).toBeTruthy();
    expect(screen.getByText("Because of the anvils.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Research" }));
    expect(screen.getByText(/Acme makes anvils/)).toBeTruthy();
  });

  test("a draft written without research says golem refused the web tools and what to add, with the copy control", async () => {
    server.info = info({ preparation: view("waiting", { research: "", links: [], researcher: "refused" }) });
    await shown();
    fireEvent.click(screen.getByRole("tab", { name: "Research" }));
    expect(screen.getByText(/golem refused the researcher's web tools, so no offices were read\./)).toBeTruthy();
    expect(screen.getByText("Add two rules to golem's config: Settings, Config file, in the golem app.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "copy the rules" })).toBeTruthy();
    expect(screen.queryByText("golem gave no research.")).toBeNull();
  });

  test("research is text, and only http and https addresses are links, opened in a new tab", async () => {
    await shown();
    fireEvent.click(screen.getByRole("tab", { name: "Research" }));
    // markup in the research is shown as the characters it is
    const text = screen.getByText(/Acme makes anvils/);
    expect(text.textContent).toContain("<b>not bold</b>");
    expect(text.querySelector("b")).toBeNull();
    const links = screen.getAllByRole("link").filter((l) => l.closest(".doc"));
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://acme.example.test/about"]);
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(document.querySelector('a[href^="javascript:"], a[href^="ftp:"]')).toBeNull();
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
    expect(safeHref("not an address")).toBeNull();
    expect(safeHref("https://a.example.test/x")).toBe("https://a.example.test/x");
  });

  test("a draft from golem with markup in it is text too", async () => {
    server.info = info({ preparation: view("waiting", { draft: { ...DRAFT, letter: "Hello <img src=x onerror=alert(1)> there" } }) });
    await shown();
    fireEvent.click(screen.getByRole("tab", { name: "Letter" }));
    expect(screen.getByText(/Hello <img src=x onerror=alert\(1\)> there/)).toBeTruthy();
    expect(document.querySelector(".letter img")).toBeNull();
  });

  test("Keep it answers approve", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/preparations/5/answer")?.body).toEqual({ verdict: "approve" }));
    await screen.findByText("golem is working on it");
  });

  test("Change it asks what, and sends the person's words", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    const send = screen.getByRole("button", { name: "Ask for the change" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "  A shorter letter  " } });
    fireEvent.click(send);
    await waitFor(() => expect(calls.find((c) => c.url === "/api/preparations/5/answer")?.body).toEqual({ verdict: "edit", text: "A shorter letter" }));
  });

  test("Drop it answers reject", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Drop it" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/preparations/5/answer")?.body).toEqual({ verdict: "reject" }));
  });

  test("an answer the server refuses is shown, and the draft stays", async () => {
    server.answerStatus = 409;
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("this draft is not waiting for you");
    expect(screen.getByRole("button", { name: "Keep it" })).toBeTruthy();
  });

  test("the run ends under the page: the revised draft is the result", async () => {
    await shown();
    await waitFor(() => expect(server.open).not.toBeNull());
    push(view("revised", { draft: { ...DRAFT, letter: "Dear Acme, short." }, finishedAt: "2026-12-01T09:20:00Z", changedCv: { text: "cv", unplaced: [] } }));
    await screen.findByText("you kept the draft after one change");
    expect(screen.queryByRole("button", { name: "Keep it" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Letter" }));
    expect(screen.getByText("Dear Acme, short.")).toBeTruthy();
  });

  test("passes an axe check", async () => {
    await shown();
    await axeOk();
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    await axeOk();
  });
});

describe("a kept draft", () => {
  let clip: ReturnType<typeof vi.fn>;
  let saved: { name: string; text: string }[];
  beforeEach(() => {
    server.info = info({ preparation: kept() });
    clip = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: clip }, configurable: true });
    saved = [];
    let blob = "";
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: (b: Blob) => {
          blob = String((b as any).__text ?? "");
          return "blob:test";
        },
        revokeObjectURL: () => undefined,
      }),
    );
    vi.stubGlobal(
      "Blob",
      class {
        constructor(readonly parts: string[]) {
          (this as any).__text = parts.join("");
        }
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, text: blob });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  test("says it was kept, nothing was sent, and has no answer buttons", async () => {
    await shown();
    expect(screen.getByText("you kept the draft")).toBeTruthy();
    expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep it" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open the posting ↗" }).getAttribute("href")).toBe("https://jobs.example.test/7");
  });

  test("each part has a Copy button that puts its text on the clipboard", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Copy the change to Summary" }));
    await waitFor(() => expect(clip).toHaveBeenLastCalledWith("Data engineer, six years of SQL and pipelines."));
    expect((await screen.findAllByText("copied")).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy the changed CV" }));
    await waitFor(() => expect(clip.mock.calls.at(-1)?.[0]).toContain("alex.sample@example.test"));
    fireEvent.click(screen.getByRole("tab", { name: "Letter" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy the letter" }));
    await waitFor(() => expect(clip).toHaveBeenLastCalledWith("Dear Acme team,\n\nI build quiet pipelines."));
    fireEvent.click(screen.getByRole("tab", { name: "Answers" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy the answer to Why Acme?" }));
    await waitFor(() => expect(clip).toHaveBeenLastCalledWith("Because of the anvils."));
    fireEvent.click(screen.getByRole("tab", { name: "Research" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy the research" }));
    await waitFor(() => expect(clip).toHaveBeenLastCalledWith(RESEARCH));
  });

  test("a clipboard that refuses is said plainly", async () => {
    clip.mockRejectedValueOnce(new Error("denied"));
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Copy the changed CV" }));
    await screen.findByText("could not copy");
  });

  test("the letter and the changed CV save as .txt and .md", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Save the changed CV as a .md file" }));
    fireEvent.click(screen.getByRole("button", { name: "Save the changed CV as a .txt file" }));
    fireEvent.click(screen.getByRole("tab", { name: "Letter" }));
    fireEvent.click(screen.getByRole("button", { name: "Save the letter as a .txt file" }));
    fireEvent.click(screen.getByRole("button", { name: "Save the letter as a .md file" }));
    expect(saved.map((s) => s.name)).toEqual(["cv-acme.md", "cv-acme.txt", "letter-acme.txt", "letter-acme.md"]);
    expect(saved[0]?.text).toContain("Data engineer, six years of SQL and pipelines.");
    expect(saved[2]?.text).toBe("Dear Acme team,\n\nI build quiet pipelines.");
  });

  test("shows the changed CV with the person's details, and says a change that was not found", async () => {
    await shown();
    expect(screen.getByText(/alex\.sample@example\.test/)).toBeTruthy();
    expect(screen.getByText(/This change was not found in your stored CV/)).toBeTruthy();
    await axeOk();
  });

  test("Prepare it again goes back to the form", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Prepare it again" }));
    expect(screen.getByRole("button", { name: "Prepare the application" })).toBeTruthy();
  });
});

describe("a draft that was dropped, failed or canceled", () => {
  test("dropped: no draft, the research stays, and it can be prepared again", async () => {
    server.info = info({ preparation: view("dropped", { draft: null, finishedAt: "2026-12-01T09:10:00Z" }) });
    await shown();
    expect(screen.getByText("you dropped the draft")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Letter" })).toBeNull();
    expect(screen.getByText(/Acme makes anvils/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prepare it again" })).toBeTruthy();
    await axeOk();
  });

  test("failed: says why and offers to try again", async () => {
    server.info = info({ preparation: view("failed", { draft: null, error: "the model did not answer", research: "" }) });
    await shown();
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent).join(" ")).toContain("the model did not answer");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("canceled: says so", async () => {
    server.info = info({ preparation: view("canceled", { draft: null, error: "the run was canceled", research: "" }) });
    await shown();
    expect(screen.getByText("The run was canceled. No draft was kept.")).toBeTruthy();
  });
});

describe("the pipeline card", () => {
  const card = (studio: Application["studio"]): Application => ({
    id: 1,
    posting: 7,
    title: "Senior Data Engineer",
    company: "Acme",
    place: "Brno",
    url: "https://jobs.example.test/7",
    stage: "saved",
    position: 0,
    note: "",
    nextStep: "",
    nextDate: null,
    stageSince: "2026-12-01T09:00:00Z",
    days: 0,
    history: [{ from: null, to: "saved", at: "2026-12-01T09:00:00Z" }],
    studio,
  });

  test("says draft ready on a card with a kept draft, and the panel opens the studio", async () => {
    server.apps = [card({ id: 5, status: "kept" })];
    window.location.hash = "#pipeline";
    render(<App />);
    const button = await screen.findByRole("button", { name: /Senior Data Engineer/ });
    expect(button.textContent).toContain("draft ready");
    fireEvent.click(button);
    expect(screen.getByRole("link", { name: "Open the draft" }).getAttribute("href")).toBe("#studio/7");
  });

  test("a waiting draft says so, a card with none offers to prepare one", async () => {
    server.apps = [card({ id: 5, status: "waiting" })];
    window.location.hash = "#pipeline";
    const { unmount } = render(<App />);
    expect((await screen.findByRole("button", { name: /Senior Data Engineer/ })).textContent).toContain("draft: waiting for you");
    unmount();
    server.apps = [card(null)];
    render(<App />);
    const button = await screen.findByRole("button", { name: /Senior Data Engineer/ });
    expect(button.textContent).not.toContain("draft");
    fireEvent.click(button);
    expect(screen.getByRole("link", { name: "Prepare the application" }).getAttribute("href")).toBe("#studio/7");
  });
});
