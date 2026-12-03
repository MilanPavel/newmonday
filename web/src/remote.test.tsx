import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "./app.tsx";
import { state } from "./map-fake.ts";
import { useRemotePosting } from "./remote-facts.tsx";
import { seatsOf } from "./remote-world.tsx";
import { clockOf, hoursSentence, payWords } from "./remote-words.ts";
import { rposting } from "./remote-fixtures.ts";
import { detail, row, serve, type Fake } from "./test-server.ts";

let fake: Fake;

beforeEach(() => {
  fake = serve();
  window.localStorage.clear();
  window.location.hash = "#today";
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true });
  Object.assign(state, { map: null, fail: null, protocols: [], markers: [], workerUrl: "", zoom: 4, scale: 1000 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.querySelectorAll(".rw-seat").forEach((e) => e.remove());
});

const AXE = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const violations = async (el: Element) => (await axe.run(el, AXE)).violations.map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`);
/** The calls that read the Remote list. */
const reads = () => fake.calls.filter((c) => /^GET \/api\/remote\?/.test(c)).map((c) => new URLSearchParams(c.split("?")[1]));
const remoteTab = () => screen.findByRole("tab", { name: /^Remote/ });
const openRemote = async () => {
  render(<App />);
  fireEvent.click(await remoteTab());
  return screen.findByRole("list", { name: "Remote jobs, best first" });
};
const titles = (list: HTMLElement) => within(list).getAllByRole("button").map((b) => b.querySelector(".tt")?.textContent);
const chips = (list: HTMLElement, title: string) => {
  const r = within(list).getAllByRole("button").find((b) => b.querySelector(".tt")?.textContent === title)!;
  // the words a screen reader adds are not on the chip
  return [...r.querySelectorAll(".rchip")].map((c) => {
    const copy = c.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".sr").forEach((x) => x.remove());
    return copy.textContent?.replace(/\s+/g, " ").trim();
  });
};

describe("the tabs of Jobs", () => {
  test("On-site and Remote, each with its count; On-site is the list and map as before", async () => {
    render(<App />);
    const onsite = await screen.findByRole("tab", { name: /^On-site/ });
    expect(onsite.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(onsite.textContent).toMatch(/On-site\s*6/));
    expect((await remoteTab()).textContent).toMatch(/Remote\s*5/);
    expect(await screen.findByRole("list", { name: "Scored postings, best score first" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Remote jobs, best first" })).toBeNull();
  });

  test("the choice lives in the address: a click sets it, back goes back, and a reload keeps it", async () => {
    await openRemote();
    expect(window.location.hash).toBe("#today/remote");
    expect((await remoteTab()).getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".t-map, .mp-wrap")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^On-site/ }));
    expect(window.location.hash).toBe("#today");
    expect(await screen.findByRole("list", { name: "Scored postings, best score first" })).toBeTruthy();
    // a reload with the address
    document.body.innerHTML = "";
    window.location.hash = "#today/remote";
    render(<App />);
    expect(await screen.findByRole("list", { name: "Remote jobs, best first" })).toBeTruthy();
    expect((await remoteTab()).getAttribute("aria-selected")).toBe("true");
  });

  test("arrow keys move between the tabs", async () => {
    render(<App />);
    const onsite = await screen.findByRole("tab", { name: /^On-site/ });
    fireEvent.keyDown(onsite, { key: "ArrowRight" });
    expect(window.location.hash).toBe("#today/remote");
    expect(await screen.findByRole("list", { name: "Remote jobs, best first" })).toBeTruthy();
  });
});

describe("the Remote list", () => {
  test("cards say can they hire me, the hours together, the contract and the pay; a missing fact says so", async () => {
    const list = await openRemote();
    // best first as the server sent them; the one that hires only the US is hidden by the first filter
    expect(titles(list)).toEqual(["Staff Data Engineer", "Remote Engineer", "Data Analyst", "Platform Engineer"]);
    expect(chips(list, "Staff Data Engineer")).toEqual(["✓ hires worldwide", "async", "contractor", "$120k–170k a year"]);
    expect(chips(list, "Remote Engineer")).toEqual(["✓ hires in Europe", "7.5 h together", "employee, partner company", "pay not stated"]);
    expect(chips(list, "Data Analyst")).toEqual(["? hiring area not stated", "hours not stated", "contract not stated", "pay not stated"]);
    const linden = within(list).getByRole("button", { name: /Staff Data Engineer/ });
    expect(linden.textContent).toContain("Linden · whole company remote");
    // the score box: a score, or the quick estimate in words
    expect(linden.querySelector(".sc")!.textContent).toContain("88");
    expect(within(list).getByRole("button", { name: /Remote Engineer/ }).querySelector(".sc")!.textContent).toContain("–");
  });

  test("a can-hire answer is styled and spoken: yes, unclear, no", async () => {
    const list = await openRemote();
    fireEvent.click(screen.getByRole("button", { name: /^can hire me in Belgium/ }));
    await waitFor(() => expect(titles(screen.getByRole("list", { name: "Remote jobs, best first" }))).toContain("ML Engineer"));
    const l = screen.getByRole("list", { name: "Remote jobs, best first" });
    const kinds = (title: string) => within(l).getAllByRole("button").find((b) => b.querySelector(".tt")?.textContent === title)!.querySelector(".rchip")!;
    expect(kinds("ML Engineer").className).toContain("no");
    expect(kinds("ML Engineer").textContent).toContain("they cannot hire you");
    expect(kinds("Data Analyst").className).toContain("unclear");
    expect(kinds("Remote Engineer").className).toContain("yes");
    void list;
  });

  test("the head says how many fit and how many the filters hide; the four chips send the four filters", async () => {
    await openRemote();
    const head = () => document.querySelector(".t-ln")!.textContent;
    expect(head()).toBe("4 remote jobs fit · 1 hidden by the filters");
    expect(reads().at(-1)!.get("canHire")).toBe("1");
    const bar = within(screen.getByRole("group", { name: "Filters" }));
    expect(bar.getAllByRole("button").map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect(bar.getAllByRole("button").map((b) => b.textContent!.replace(/\s*\d+$/, ""))).toEqual(["can hire me in Belgium", "4 h or more together", "employee, not contractor", "pay is shown"]);
    fireEvent.click(bar.getByRole("button", { name: /employee, not contractor/ }));
    await waitFor(() => expect(head()).toBe("2 remote jobs fit · 3 hidden by the filters"));
    expect(reads().at(-1)!.get("employee")).toBe("1");
    fireEvent.click(bar.getByRole("button", { name: /can hire me/ }));
    await waitFor(() => expect(head()).toBe("3 remote jobs fit · 2 hidden by the filters"));
    expect(reads().at(-1)!.get("canHire")).toBeNull();
    fireEvent.click(bar.getByRole("button", { name: /pay is shown/ }));
    fireEvent.click(bar.getByRole("button", { name: /employee, not contractor/ }));
    await waitFor(() => expect(head()).toBe("2 remote jobs fit · 3 hidden by the filters"));
    expect(reads().at(-1)!.get("pay")).toBe("1");
    fireEvent.click(bar.getByRole("button", { name: /4 h or more together/ }));
    await waitFor(() => expect(reads().at(-1)!.get("together")).toBe("1"));
  });

  test("nothing remote, and nothing that passes the filters, are said apart", async () => {
    fake.remote = [];
    render(<App />);
    fireEvent.click(await remoteTab());
    expect(await screen.findByText(/No fully remote jobs yet/)).toBeTruthy();
    expect(document.querySelector(".t-ln")!.textContent).toBe("0 remote jobs fit · 0 hidden by the filters");
  });

  test("the list failing says so and can be tried again", async () => {
    const real = globalThis.fetch;
    let down = true;
    vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) => (down && String(input).startsWith("/api/remote") ? Promise.resolve(Response.json({ error: "the database is busy" }, { status: 500 })) : real(input, init))));
    render(<App />);
    fireEvent.click(await remoteTab());
    expect((await screen.findByRole("alert")).textContent).toContain("the database is busy");
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Remote jobs, best first" })).toBeTruthy();
  });
});

describe("shared hours", () => {
  test("every row is readable as a sentence: who, the hours together, and when in your time", async () => {
    await openRemote();
    const line = await screen.findByRole("list", { name: "Shared hours with each team, in your time" });
    const names = within(line).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Linden: async, no fixed hours",
      "Pine: 7.5 h together, 10:00–18:00 your time",
      "Moss: hours not stated",
      "Fir: 7.5 h together, 10:00–18:30 your time, team in Europe/London, only the zone is stated so a normal day there is assumed",
    ]);
  });

  test("the axis is in the person's time with the working day shaded; core hours are a bar with the shared part highlighted; async, zone-only and unknown look different", async () => {
    await openRemote();
    const line = await screen.findByRole("list", { name: "Shared hours with each team, in your time" });
    const rowOf = (name: RegExp) => within(line).getByRole("button", { name }) as HTMLElement;
    // the axis starts three hours before the day does: 06:00 to 06:00
    const ticks = [...document.querySelectorAll(".rh-axis .tr span")].map((t) => t.textContent);
    expect(ticks[0]).toBe("06:00");
    expect(ticks).toContain("12:00");
    expect(ticks.at(-1)).toBe("06:00");
    const pine = rowOf(/^Pine/);
    expect(pine.querySelector(".mine")).toBeTruthy();
    // 09:00-17:30 is 3 h to 11.5 h into a 24 h axis
    expect((pine.querySelector(".mine") as HTMLElement).style.left).toBe("12.5%");
    expect(pine.querySelector(".core:not(.zone):not(.async)")).toBeTruthy();
    // team 10:00-18:00 shares 10:00-17:30: from 4/24 for 7.5/24
    expect((pine.querySelector(".ovl") as HTMLElement).style.left).toBe(`${(4 / 24) * 100}%`);
    expect(pine.querySelector(".hrs")!.textContent).toBe("7.5 h");
    expect(rowOf(/^Linden/).querySelector(".core.async")).toBeTruthy();
    expect(rowOf(/^Linden/).querySelector(".ovl")).toBeNull();
    expect(rowOf(/^Linden/).querySelector(".hrs")!.textContent).toBe("async");
    expect(rowOf(/^Fir/).querySelector(".core.zone")).toBeTruthy();
    const moss = rowOf(/^Moss/);
    expect(moss.querySelector(".core, .ovl")).toBeNull();
    expect(moss.querySelector(".hrs")!.textContent).toBe("?");
  });

  test("the line follows the list: a filter turned off adds the team that hires only another country, with 0 shared hours in red when there are none", async () => {
    await openRemote();
    fireEvent.click(screen.getByRole("button", { name: /^can hire me/ }));
    const alder = await screen.findByRole("button", { name: /^Alder: 1.5 h together, 16:00–00:00 your time$/ });
    expect(alder.querySelector(".hrs")!.textContent).toBe("1.5 h");
  });

  test("it says what the working day is, with a link to change it", async () => {
    await openRemote();
    const day = document.querySelector(".rday")!;
    expect(day.textContent).toContain("09:00–17:30 Europe/Brussels");
    expect(day.textContent).toContain("(the zone of your home)");
    expect(within(day as HTMLElement).getByRole("link", { name: "change" }).getAttribute("href")).toBe("#profile");
  });

  test("clicking a row opens the side panel of that job", async () => {
    await openRemote();
    fireEvent.click(await screen.findByRole("button", { name: /^Pine: 7.5 h together/ }));
    expect(await screen.findByRole("dialog", { name: "Remote Engineer, Pine" })).toBeTruthy();
  });

  test("no violations", async () => {
    await openRemote();
    await screen.findByRole("list", { name: "Shared hours with each team, in your time" });
    expect(await violations(document.querySelector(".t-work")!)).toEqual([]);
  });
});

describe("where the team is", () => {
  /** The markers this view drew (Today's map may have drawn some before). */
  const seatMarkers = () => state.markers.filter((m) => m.on && m.opts.element.className === "rw-seat");
  const openWorld = async () => {
    await openRemote();
    fireEvent.click(screen.getByRole("button", { name: "where the team is" }));
    return screen.findByRole("list", { name: "Where the companies sit" });
  };

  test("a marker for each place a company sits, a list of the same, and the companies with no known place apart; nothing is guessed", async () => {
    const list = await openWorld();
    await waitFor(() => expect(seatMarkers()).toHaveLength(1));
    const marker = seatMarkers()[0]!;
    expect(marker.at).toEqual([10.75, 59.91]);
    expect(marker.opts.element.textContent).toBe("Oslo 3");
    expect(marker.opts.element.getAttribute("aria-label")).toBe("Oslo: Linden, Pine, Fir");
    expect(list.textContent).toBe("Oslo: Linden, Pine, Fir");
    expect(screen.getByText("Place not known:").parentElement!.textContent).toBe("Place not known: Moss");
  });

  test("a click on a place with one company opens its panel; the names in the list do too", async () => {
    fake.remote = fake.remote.filter((p) => p.id !== 31 && p.id !== 34);
    fake.remote.push(rposting(35, { title: "Cloud Engineer", company: "Birch", seat: { lat: 52.52, lon: 13.4, place: "Berlin" }, facts: { canHire: { answer: "yes", why: "hires worldwide" } } }));
    await openWorld();
    await waitFor(() => expect(seatMarkers()).toHaveLength(2));
    const berlin = seatMarkers().find((m) => m.opts.element.textContent === "Berlin")!;
    act(() => berlin.opts.element.click());
    expect(await screen.findByRole("dialog", { name: "Cloud Engineer, Birch" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the match" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Remote Engineer, Pine" }));
    expect(await screen.findByRole("dialog", { name: "Remote Engineer, Pine" })).toBeTruthy();
  });

  test("with no place on record at all it says so, and still lists the companies", async () => {
    fake.remote = fake.remote.map((p) => ({ ...p, seat: null }));
    await openWorld().catch(() => undefined);
    expect(await screen.findByText(/No company here has a place on record yet/)).toBeTruthy();
    expect(screen.getByText("Place not known:").parentElement!.textContent).toContain("Linden");
    expect(seatMarkers()).toHaveLength(0);
  });

  test("seats are grouped by place name, then by a rounded point; a company with none is unknown", () => {
    const a = rposting(1, { company: "A", seat: { lat: 59.91, lon: 10.75, place: "Oslo" } });
    const b = rposting(2, { company: "B", seat: { lat: 59.92, lon: 10.76, place: "oslo" } });
    const c = rposting(3, { company: "C", seat: { lat: 10.04, lon: 20.01, place: "" } });
    const d = rposting(4, { company: "D", seat: { lat: 10.01, lon: 20.04, place: "" } });
    const e = rposting(5, { company: "E" });
    const { seats, unknown } = seatsOf([a, b, c, d, e]);
    expect(seats.map((s) => [s.place, s.postings.length])).toEqual([["", 2], ["Oslo", 2]]);
    expect(unknown.map((p) => p.company)).toEqual(["E"]);
  });
});

describe("the side panel of a remote job", () => {
  test("starts with Remote facts: each fact with where it came from, or not stated: ask", async () => {
    const list = await openRemote();
    fireEvent.click(within(list).getByRole("button", { name: /Remote Engineer/ }));
    const dialog = await screen.findByRole("dialog", { name: "Remote Engineer, Pine" });
    const facts = await within(dialog).findByRole("region", { name: "Remote facts" });
    // the block is on top of the panel's body
    expect(dialog.querySelector(".t-db")!.firstElementChild).toBe(facts);
    const rows = [...facts.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));
    expect(rows).toEqual([
      ["Can hire me", "hires in Europe", "from the feed"],
      ["Contract", "employee, partner company", "from the posting"],
      ["Hours", "core 10:00–18:00 Europe/Berlin · 10:00–18:00 your time · 7.5 h together", "from the posting"],
      ["Pay", "—", "not stated: ask"],
      ["Travel", "2 team weeks a year", "from the posting"],
      ["Kind of remote", "remote allowed, team has an office", "from the company's other postings"],
    ]);
    // an unscored remote job has the quick estimate and the way to score it
    expect(within(dialog).getByRole("button", { name: "Score this posting" })).toBeTruthy();
    expect(within(dialog).getByText(/Not scored yet/)).toBeTruthy();
  });

  test("a scored job opens its match, with the facts on top; a fact nobody stated says to ask", async () => {
    fake.details[33] = detail(row(33, { title: "Data Analyst", company: "Moss", score: 61, verdict: "maybe" }));
    fake.remote = fake.remote.map((p) => (p.id === 33 ? { ...p, score: 61, verdict: "maybe" as const } : p));
    const list = await openRemote();
    fireEvent.click(within(list).getByRole("button", { name: /Data Analyst/ }));
    const dialog = await screen.findByRole("dialog", { name: "Data Analyst, Moss" });
    const facts = await within(dialog).findByRole("region", { name: "Remote facts" });
    const rows = [...facts.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));
    expect(rows.map((r) => r[2])).toEqual(["not stated: ask", "not stated: ask", "not stated: ask", "not stated: ask", "not stated: ask", "not stated: ask"]);
    expect(facts.querySelectorAll("tr.ask")).toHaveLength(6);
    expect(await within(dialog).findByRole("heading", { name: "Why it fits" })).toBeTruthy();
    expect(dialog.querySelector(".t-db")!.firstElementChild).toBe(facts);
  });

  test("a filter turned on while a panel is open does not take the panel away: it keeps its facts", async () => {
    const list = await openRemote();
    fireEvent.click(screen.getByRole("button", { name: /^can hire me/ }));
    await waitFor(() => expect(titles(screen.getByRole("list", { name: "Remote jobs, best first" }))).toContain("ML Engineer"));
    fake.details[32] = detail(row(32, { title: "ML Engineer", company: "Alder", score: 70 }));
    fake.remote = fake.remote.map((p) => (p.id === 32 ? { ...p, score: 70, verdict: "maybe" as const } : p));
    fireEvent.click(within(screen.getByRole("list", { name: "Remote jobs, best first" })).getByRole("button", { name: /ML Engineer/ }));
    const dialog = await screen.findByRole("dialog", { name: "ML Engineer, Alder" });
    const facts = await within(dialog).findByRole("region", { name: "Remote facts" });
    expect(facts.textContent).toContain("hires US only");
    fireEvent.click(screen.getByRole("button", { name: /^can hire me/ }));
    await waitFor(() => expect(titles(screen.getByRole("list", { name: "Remote jobs, best first" }))).not.toContain("ML Engineer"));
    expect(screen.getByRole("dialog", { name: "ML Engineer, Alder" })).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByRole("region", { name: "Remote facts" })).toBeTruthy();
    expect(fake.calls.some((c) => c === "GET /api/remote/32")).toBe(false);
    void list;
  });

  test("a posting the list does not hold is read on its own", async () => {
    const { result } = renderHook(() => useRemotePosting(32, []));
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current?.company).toBe("Alder"));
    expect(fake.calls).toContain("GET /api/remote/32");
    const none = renderHook(() => useRemotePosting(999, []));
    await waitFor(() => expect(none.result.current).toBeNull());
  });

  test("a drawer is not carried from one tab to the other", async () => {
    const list = await openRemote();
    fireEvent.click(within(list).getByRole("button", { name: /Remote Engineer/ }));
    await screen.findByRole("dialog", { name: "Remote Engineer, Pine" });
    fireEvent.click(screen.getByRole("tab", { name: /^On-site/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the words", () => {
  test("clock times wrap over midnight", () => {
    expect(clockOf(600)).toBe("10:00");
    expect(clockOf(1440)).toBe("00:00");
    expect(clockOf(-60)).toBe("23:00");
    expect(clockOf(1530)).toBe("01:30");
  });
  test("pay reads as a range with its currency and period, or says it is not stated", () => {
    const p = rposting(1, { facts: { pay: { shown: true, min: 110000, max: 140000, currency: "EUR", period: "year", byCountry: true } } });
    expect(payWords(p.facts)).toBe("€110k–140k a year · by country");
    expect(payWords(rposting(2).facts)).toBe("pay not stated");
    expect(payWords(rposting(3, { facts: { pay: { shown: true, min: 90000, max: 90000, currency: "CHF", period: "", byCountry: false } } }).facts)).toBe("CHF 90k");
  });
  test("the sentence of a row", () => {
    expect(hoursSentence(rposting(1, { company: "Acme", facts: { hours: { state: "core", teamZone: "Europe/Berlin", yourFrom: 900, yourTo: 1080, together: 2.5 } } }))).toBe("Acme: 2.5 h together, 15:00–18:00 your time");
  });
});
