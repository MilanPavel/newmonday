/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { classifyVia, type StoredPlace } from "./feeds/places.ts";
import { HYBRID_LABEL, OFFICE_DAYS, asksForOffice, settleRemote } from "./feeds/remoteWording.ts";
import { stored } from "./feeds/store.ts";
import { EUROPE } from "./feeds/places.ts";
import { canHire, coreHoursIn, readArea, readFacts, readHours, readPay, zoneIn } from "./remoteFacts.ts";
import { FACTS_VERSION, RemoteReader, pending, readAllPending, readPending, sharedHours } from "./remote.ts";
import { DEFAULT_END, DEFAULT_START, workingDay } from "./workingDay.ts";
import { zoneOfHome } from "./zones.ts";
import fixtures from "./fixtures/remote_postings.json";

const NOW = new Date("2026-12-01T09:00:00Z");
type Fixture = { id: string; title: string; place: string; text: string };
const FX = fixtures as Fixture[];
const fx = (id: string): Fixture => FX.find((f) => f.id === id) as Fixture;
const read = (id: string, feedCodes: string[] = [], companyAllRemote: boolean | null = null) => {
  const f = fx(id);
  return readFacts({ title: f.title, place: f.place, text: f.text, feedCodes, companyAllRemote });
};

describe("remote means fully remote", () => {
  const flagOf = (place: string, flag: boolean | null = null, title = "Engineer", text = "") => stored({ title, text, place: { text: place, remote: flag } }).sp.remote;

  test("a label that says hybrid is on-site, also when the feed says remote", () => {
    for (const place of ["Hybrid", "Hybrid - Brno", "Berlin (hybrid)", "Hybrid remote", "Remote / hybrid", "partly remote", "Remote, 2 days in the office", "3 days a week in office", "Praha, hybridní", "Brno, 2 dny v kanceláři", "Praha, 2 dny home office", "Home office 3 dny v týdnu"]) {
      expect(flagOf(place, null)).toBe(false);
      expect(flagOf(place, true)).toBe(false);
    }
    expect(flagOf("Remote", true, "Support Engineer (Hybrid)")).toBe(false);
  });

  test("hybrid is only a work word: a hybrid cloud job is not on-site", () => {
    expect(flagOf("Remote", null, "Hybrid Cloud Engineer (Remote)")).toBe(true);
    expect(asksForOffice("Remote Platform Engineer", "We run a hybrid cloud with two data centres.")).toBe(false);
  });

  test("a description that names office days is on-site; one that says it is optional, or no, is not", () => {
    expect(flagOf("Remote", true, "Engineer", "You will be in the office three days a week in Berlin.")).toBe(false);
    expect(flagOf("Remote", true, "Engineer", "This is a hybrid role with a team in Brno.")).toBe(false);
    expect(flagOf("Remote", true, "Engineer", "Nabízíme 2 dny v týdnu v kanceláři a zbytek z domova.")).toBe(false);
    expect(flagOf("Remote", true, "Engineer", "Come to the office 2 days a week if you want, it is optional.")).toBe(true);
    expect(flagOf("Remote", true, "Engineer", "There are no office days, we are fully remote.")).toBe(true);
    expect(flagOf("Fully remote", true, "Engineer", "Return to office is never required.")).toBe(true);
    expect(flagOf("Fully remote", true, "Engineer", "Our hybrid role in Berlin is another opening. 3 days a week in the office.")).toBe(true);
  });

  test("remote wording alone makes a null flag true, in English and Czech, unless a city is named", () => {
    expect(flagOf("Remote")).toBe(true);
    expect(flagOf("Remote (US only)")).toBe(true);
    expect(flagOf("Worldwide")).toBe(true);
    expect(flagOf("Z domova")).toBe(true);
    expect(flagOf("Práce na dálku")).toBe(true);
    expect(flagOf("", null, "Backend Engineer (Remote)")).toBe(true);
    expect(flagOf("", null, "Remote Sensing Analyst")).toBe(null);
  });

  test("remote or a city stays not known: it keeps its place on the map", () => {
    expect(flagOf("Remote or Berlin")).toBe(null);
    expect(flagOf("Brno or remote")).toBe(null);
    // And a bare "home office" (often one day a week) is not remote.
    expect(flagOf("Praha, home office možný")).toBe(null);
    expect(flagOf("Brno")).toBe(null);
  });

  test("a feed's own answer stands", () => {
    expect(settleRemote({ flag: true, place: "Brno", title: "Engineer", text: "", hasCity: true })).toBe(true);
    expect(settleRemote({ flag: false, place: "Remote", title: "Engineer", text: "", hasCity: false })).toBe(false);
  });

  test("the place class follows: hybrid is placed, not remote; remote or a city keeps both readings", () => {
    const home = { cc: "CZ", lat: 49.2, lon: 16.6 };
    const sp = (text: string, remote: boolean | null, title?: string): StoredPlace => ({ text, places: stored({ place: { text, remote } }).sp.places, remote, scopeHint: [], ccHint: null, ...(title ? { title } : {}) });
    expect(classifyVia(sp("Hybrid remote", true), home).cls).not.toMatch(/^r/);
    expect(classifyVia(sp("Remote, Brno (hybrid)", null), home).cls).toBe("near");
    expect(classifyVia(sp("Remote (US only)", true), home)).toMatchObject({ cls: "rno", label: "Remote · US only" });
    expect(classifyVia(sp("Remote", true), home)).toMatchObject({ cls: "run" });
    expect(classifyVia(sp("Remote or Brno", null), home).cls).toBe("near");
  });

  test("how many kinds of wording are handled", () => {
    expect(HYBRID_LABEL.length + OFFICE_DAYS.length).toBe(9 + 14);
  });
});

describe("facts read from the fixtures", () => {
  test("hiring area: the feed's field first, then the clause that names who may apply, then a worldwide wording", () => {
    expect(read("eu-eor").area).toMatchObject({ kind: "region", codes: ["EU"], source: "feed" });
    expect(read("us-contractor").area).toMatchObject({ kind: "countries", codes: ["US", "CA"], source: "posting" });
    expect(read("cz-employee").area).toMatchObject({ kind: "countries", codes: ["CZ", "SK"], source: "posting" });
    expect(read("worldwide-async").area).toMatchObject({ kind: "worldwide", source: "feed" });
    expect(read("us-only").area).toMatchObject({ kind: "country", codes: ["US"], source: "feed" });
    expect(read("eu-only-title").area).toMatchObject({ kind: "region", codes: ["EU"], source: "posting" });
    expect(read("silent").area).toMatchObject({ kind: "", source: "" });
    expect(read("worldwide-async", ["DE"]).area).toMatchObject({ kind: "worldwide" });
    expect(read("silent", ["BR"]).area).toMatchObject({ kind: "country", codes: ["BR"], source: "feed" });
  });

  test("a country named in a sentence that is not about who may apply says nothing", () => {
    const a = readArea({ title: "Engineer", place: "Remote", text: "We were founded in Germany. Our customers are in the US, Canada and Brazil.", feedCodes: [], companyAllRemote: null });
    expect(a.kind).toBe("");
    expect(readArea({ title: "Engineer", place: "Remote", text: "Candidates from Portugal or Spain are welcome.", feedCodes: [], companyAllRemote: null })).toMatchObject({ kind: "countries", codes: ["PT", "ES"] });
    expect(readArea({ title: "Engineer", place: "Remote", text: "Open to candidates in the UK and Ireland only.", feedCodes: [], companyAllRemote: null }).codes.sort()).toEqual(["GB", "IE"]);
  });

  test("contract: employee, employee through a partner, contractor; both named is not stated", () => {
    expect(read("eu-eor").contract).toMatchObject({ kind: "partner", source: "posting" });
    expect(read("us-contractor").contract).toMatchObject({ kind: "contractor", source: "posting" });
    expect(read("cz-employee").contract).toMatchObject({ kind: "employee", source: "posting" });
    expect(read("both-contracts").contract).toMatchObject({ kind: "", source: "" });
    expect(read("silent").contract).toMatchObject({ kind: "", source: "" });
  });

  test("hours: core hours with a zone, a zone only, async, or not stated", () => {
    expect(read("eu-eor").hours).toMatchObject({ kind: "core", zone: "Europe/Berlin", from: 600, to: 1080, source: "posting" });
    expect(read("us-contractor").hours).toMatchObject({ kind: "core", zone: "America/New_York", from: 540, to: 1020 });
    expect(read("zone-only").hours).toMatchObject({ kind: "zone", zone: "America/New_York", from: null, to: null });
    expect(read("worldwide-async").hours.kind).toBe("async");
    expect(read("cz-employee").hours.kind).toBe("async");
    expect(read("eu-only-title").hours).toMatchObject({ kind: "core", zone: "Etc/GMT-1", from: 480, to: 960 });
    expect(read("silent").hours).toMatchObject({ kind: "", source: "" });
  });

  test("core hours need a zone next to them; a year range is not a day", () => {
    expect(coreHoursIn("We were founded 2019-2023 CET.")).toBeNull();
    expect(coreHoursIn("Team call 10:00-11:00 CET")).toBeNull(); // an hour is not a working day
    expect(coreHoursIn("Core hours 10-18 and some more")).toBeNull();
    expect(coreHoursIn("Working hours 9-5 EST")).toMatchObject({ zone: "America/New_York", from: 540, to: 1020 });
    expect(coreHoursIn("14:00 – 22:00 UTC")).toMatchObject({ zone: "UTC", from: 840, to: 1320 });
    expect(coreHoursIn("Our day is (Europe/Prague) 9:00-17:30")).toMatchObject({ zone: "Europe/Prague", from: 540, to: 1050 });
    expect(zoneIn("UTC-5")).toMatchObject({ zone: "Etc/GMT+5" });
    expect(readHours("Overlap with European time zones is needed.", "").zone).toBe("Europe/Berlin");
    expect(readHours("Pracovní doba 9:00–17:00 CET.", "")).toMatchObject({ kind: "core", from: 540, to: 1020 });
  });

  test("pay: range, currency, period, depends on country; sums that are not pay are skipped", () => {
    expect(read("eu-eor").pay).toMatchObject({ min: 110000, max: 140000, currency: "EUR", period: "year", byCountry: true });
    expect(read("us-contractor").pay).toMatchObject({ min: 90, max: 110, currency: "USD", period: "hour" });
    expect(read("cz-employee").pay).toMatchObject({ min: 120000, max: 160000, currency: "CZK", period: "month" });
    expect(read("worldwide-async").pay).toMatchObject({ min: 120000, max: 170000, currency: "USD", period: "year" });
    expect(read("silent").pay).toMatchObject({ min: null, max: null, source: "" });
    expect(readPay("We raised $50 million. Our users are 3 million.").min).toBeNull();
    expect(readPay("Salary €110–140k").max).toBe(140000);
    expect(readPay("Salary €110–140k").min).toBe(110000);
    expect(readPay("up to $150k a year")).toMatchObject({ min: null, max: 150000 });
    expect(readPay("Mzda od 90 000 Kč").min).toBe(90000);
    expect(readPay("Founded in 2019, 120 people").min).toBeNull();
  });

  test("travel, kind of remote and extras", () => {
    expect(read("eu-eor").travel).toMatchObject({ count: 2, source: "posting" });
    expect(read("cz-employee").travel).toMatchObject({ count: 1 });
    expect(read("eu-only-title").travel.text).toContain("10%");
    expect(read("silent").travel).toMatchObject({ count: null, source: "" });
    expect(read("eu-eor").kind).toEqual({ value: "whole", source: "posting" });
    expect(read("silent", [], true).kind).toEqual({ value: "whole", source: "company" });
    expect(read("silent", [], false).kind).toEqual({ value: "allowed", source: "company" });
    expect(read("silent").kind).toEqual({ value: "", source: "" });
    expect(read("eu-eor").extras.map((e) => e.kind).sort()).toEqual(["equipment", "home office", "language"]);
    expect(read("cz-employee").extras.map((e) => e.kind).sort()).toEqual(["home office", "language"]);
  });

  test("every fact that is read says where it came from", () => {
    for (const f of FX) {
      const r = read(f.id);
      expect(r.area.kind === "" ? r.area.source === "" : r.area.source !== "").toBe(true);
      expect(r.hours.kind === "" ? r.hours.source === "" : r.hours.source !== "").toBe(true);
      expect(r.contract.kind === "" ? r.contract.source === "" : r.contract.source !== "").toBe(true);
    }
  });
});

describe("can hire in the home country", () => {
  const area = (kind: any, codes: string[] = []) => ({ kind, codes, source: "feed" as const, text: "" });
  test("yes, unclear and no; silence is unclear", () => {
    expect(canHire(area("worldwide"), "CZ", EUROPE)).toBe("yes");
    expect(canHire(area("region", ["EU"]), "CZ", EUROPE)).toBe("yes");
    expect(canHire(area("region", ["EU"]), "US", EUROPE)).toBe("no");
    expect(canHire(area("countries", ["CZ", "SK"]), "CZ", EUROPE)).toBe("yes");
    expect(canHire(area("country", ["US"]), "CZ", EUROPE)).toBe("no");
    expect(canHire(area("region", ["XX"]), "CZ", EUROPE)).toBe("no");
    expect(canHire(area(""), "CZ", EUROPE)).toBe("unclear");
  });
});

describe("hours shared with the person's day", () => {
  const prague = { start: DEFAULT_START, end: DEFAULT_END, zone: "Europe/Prague", zoneIsDefault: true };
  const day = (iso: string) => new Date(iso);

  test("a Berlin team and a Prague day share the whole core", () => {
    const t = sharedHours(prague, { kind: "core", zone: "Europe/Berlin", from: 600, to: 1080 }, NOW);
    expect(t).toMatchObject({ state: "core", yourFrom: 600, yourTo: 1080, together: 7.5, teamFrom: 600, teamTo: 1080 });
  });

  test("daylight saving moves the answer: New York is 5 hours behind for three weeks of March, 6 otherwise", () => {
    const ny = { kind: "core" as const, zone: "America/New_York", from: 540, to: 1050 };
    // 16 March 2026: the US has changed its clocks (8 March), Europe has not (29 March).
    expect(sharedHours(prague, ny, day("2026-03-16T08:00:00Z"))).toMatchObject({ yourFrom: 840, yourTo: 1350, together: 3.5 });
    // 1 April 2026: both have changed.
    expect(sharedHours(prague, ny, day("2026-04-01T08:00:00Z"))).toMatchObject({ yourFrom: 900, yourTo: 1410, together: 2.5 });
    // 1 December 2026: both on winter time.
    expect(sharedHours(prague, ny, day("2026-12-01T08:00:00Z"))).toMatchObject({ yourFrom: 900, yourTo: 1410, together: 2.5 });
  });

  test("a zone only means the same 9:00-17:30 day in that zone", () => {
    expect(sharedHours(prague, { kind: "zone", zone: "America/Los_Angeles", from: null, to: null }, NOW)).toMatchObject({ state: "zone", together: 0, yourFrom: 1080, teamFrom: null });
    expect(sharedHours(prague, { kind: "zone", zone: "Europe/London", from: null, to: null }, NOW).together).toBe(7.5);
  });

  test("a team on the other side of the date line is read on the right day", () => {
    const t = sharedHours(prague, { kind: "core", zone: "Australia/Sydney", from: 480, to: 960 }, NOW);
    // 8:00-16:00 in Sydney in December (UTC+11) is 22:00-06:00 in Prague: no overlap with 9:00-17:30.
    expect(t.together).toBe(0);
    expect(t.yourFrom).toBe(-120);
  });

  test("async and unknown have no hours to share", () => {
    expect(sharedHours(prague, { kind: "async", zone: "", from: null, to: null }, NOW)).toMatchObject({ state: "async", together: null, yourFrom: null });
    expect(sharedHours(prague, { kind: "", zone: "", from: null, to: null }, NOW)).toMatchObject({ state: "unknown", together: null });
    expect(sharedHours(prague, { kind: "core", zone: "Nowhere/Land", from: 1, to: 2 }, NOW).state).toBe("unknown");
  });

  test("a weekend is measured on the Monday after", () => {
    const sat = day("2026-03-14T12:00:00Z");
    const ny = { kind: "core" as const, zone: "America/New_York", from: 540, to: 1050 };
    expect(sharedHours(prague, ny, sat)).toMatchObject({ yourFrom: 840 });
  });

  test("zones of homes", () => {
    expect(zoneOfHome("CZ", 16.6)).toBe("Europe/Prague");
    expect(zoneOfHome("US", -122.4)).toBe("America/Los_Angeles");
    expect(zoneOfHome("US", -74)).toBe("America/New_York");
    expect(zoneOfHome("AU", 151.2)).toBe("Australia/Sydney");
    expect(zoneOfHome("ZZ", null)).toBe("UTC");
  });
});

function setup() {
  const db = openDb(":memory:");
  const app = createApp(db, "/nonexistent-web-dir", { now: () => NOW });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: json };
  };
  let n = 0;
  const add = (o: { company?: string; title: string; place: string; text?: string; remote?: boolean | null; places?: unknown[]; cc?: string | null; hint?: string[] }): number => {
    n++;
    return Number(
      db
        .query(`INSERT INTO postings (feed, feed_id, source, company, title, url, place_raw, places, remote, scope_hint, cc_hint, place_label, scope_class, prescore, text, first_seen, last_seen)
          VALUES ('remotive', ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 'Remote', 'run', 50, ?, '2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z')`)
        .run(`f${n}`, o.company ?? `Company ${n}`, o.title, `https://jobs.example.test/${n}`, o.place, JSON.stringify(o.places ?? []), o.remote === undefined ? null : o.remote === null ? null : o.remote ? 1 : 0, JSON.stringify(o.hint ?? []), o.cc ?? null, o.text ?? "").lastInsertRowid,
    );
  };
  const addFixtures = (): Record<string, number> => Object.fromEntries(FX.map((f) => [f.id, add({ company: `Co ${f.id}`, title: f.title, place: f.place, text: f.text })]));
  return { db, app, call, add, addFixtures };
}

describe("reading the stored postings", () => {
  test("a posting not read yet is read once; remote ones get facts, hybrid ones lose their remote flag", () => {
    const { db, addFixtures } = setup();
    const ids = addFixtures();
    expect(pending(db)).toBe(FX.length);
    const r = readAllPending(db, NOW);
    expect(r).toMatchObject({ read: FX.length, left: 0 });
    // Every posting is read once: a second pass finds nothing.
    expect(readPending(db, NOW)).toEqual({ read: 0, changed: 0, left: 0 });
    const flag = (id: number) => (db.query("SELECT remote FROM postings WHERE id = ?").get(id) as { remote: number | null }).remote;
    expect(flag(ids["eu-eor"] as number)).toBe(1);
    expect(flag(ids["hybrid-role"] as number)).toBe(0);
    const facts = db.query("SELECT COUNT(*) AS n FROM remote_facts").get() as { n: number };
    expect(facts.n).toBe(FX.length - 1);
    expect((db.query("SELECT COUNT(*) AS n FROM remote_facts WHERE posting = ?").get(ids["hybrid-role"] as number) as { n: number }).n).toBe(0);
    expect((db.query("SELECT version FROM remote_facts WHERE posting = ?").get(ids["eu-eor"] as number) as { version: number }).version).toBe(FACTS_VERSION);
    // The class follows the flag: a remote posting is classified as a remote one.
    expect((db.query("SELECT scope_class AS c FROM postings WHERE id = ?").get(ids["us-only"] as number) as { c: string }).c).toBe("rno");
  });

  test("a batch is small: the rest waits, and the server can answer between batches", async () => {
    const { db, addFixtures } = setup();
    addFixtures();
    const first = readPending(db, NOW, { limit: 3 });
    expect(first).toMatchObject({ read: 3, left: FX.length - 3 });
    const reader = new RemoteReader({ db, now: () => NOW, batch: 2, pauseMs: 0 });
    const total = await reader.run();
    expect(total.read).toBe(FX.length - 3);
    expect(pending(db)).toBe(0);
  });

  test("a posting whose text changed is read again; the old facts go with it", () => {
    const { db, add } = setup();
    const id = add({ title: "Engineer", place: "Remote", text: "We are hiring in Europe." });
    readAllPending(db, NOW);
    expect((db.query("SELECT area_kind AS k FROM remote_facts WHERE posting = ?").get(id) as { k: string }).k).toBe("region");
    db.query("UPDATE postings SET text = ?, remote_v = 0 WHERE id = ?").run("This is a hybrid role: 3 days a week in the office.", id);
    readAllPending(db, NOW);
    expect((db.query("SELECT remote FROM postings WHERE id = ?").get(id) as { remote: number }).remote).toBe(0);
    expect((db.query("SELECT COUNT(*) AS n FROM remote_facts WHERE posting = ?").get(id) as { n: number }).n).toBe(0);
  });

  test("closed postings are not read", () => {
    const { db, add } = setup();
    const id = add({ title: "Engineer", place: "Remote" });
    db.query("UPDATE postings SET closed_at = '2026-11-30T00:00:00Z' WHERE id = ?").run(id);
    expect(pending(db)).toBe(0);
  });

  test("a hybrid posting is placed after the reading: it loses its remote class and gets its city", () => {
    const { db, add } = setup();
    const brno = { city: "Brno", cc: "CZ", lat: 49.1951, lon: 16.6068 };
    const id = add({ title: "Engineer", place: "Brno (hybrid)", text: "", remote: true, places: [brno] });
    db.query("UPDATE postings SET scope_class = 'rok', place_how = '' WHERE id = ?").run(id);
    readAllPending(db, NOW);
    expect(db.query("SELECT remote, scope_class AS c, place_how AS how FROM postings WHERE id = ?").get(id)).toEqual({ remote: 0, c: "cz", how: "city" });
  });
});

describe("GET /api/remote", () => {
  test("lists the remote postings with their facts, in the answer the page needs", async () => {
    const { call, addFixtures } = setup();
    await call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere" });
    const ids = addFixtures();
    const r = await call("GET", "/api/remote");
    expect(r.status).toBe(200);
    // The hybrid posting is not in the Remote list.
    expect(r.body.counts).toMatchObject({ total: FX.length - 1, shown: FX.length - 1, hidden: 0, unread: 0 });
    expect(r.body.postings.map((p: any) => p.id)).not.toContain(ids["hybrid-role"]);
    expect(r.body.you).toEqual({ homeCc: "CZ", workingDay: { start: "09:00", end: "17:30", timeZone: "Europe/Prague", timeZoneIsDefault: true } });
    expect(r.body.togetherHours).toBe(4);
    const eu = r.body.postings.find((p: any) => p.id === ids["eu-eor"]);
    expect(eu).toMatchObject({ title: "Senior Backend Engineer", company: "Co eu-eor", companyKey: "co eu eor", hasLogo: false, score: null, verdict: null });
    expect(eu.facts.canHire).toEqual({ answer: "yes", why: "hires in Europe" });
    expect(eu.facts.hiring).toMatchObject({ kind: "region", name: "Europe", source: "feed" });
    expect(eu.facts.contract).toMatchObject({ kind: "partner", employee: true, source: "posting" });
    expect(eu.facts.hours).toMatchObject({ state: "core", teamZone: "Europe/Berlin", yourFrom: 600, yourTo: 1080, together: 7.5, source: "posting" });
    expect(eu.facts.pay).toMatchObject({ shown: true, min: 110000, max: 140000, currency: "EUR", period: "year", byCountry: true });
    expect(eu.facts.travel).toMatchObject({ count: 2 });
    expect(eu.facts.kind).toEqual({ value: "whole", source: "posting" });
    const silent = r.body.postings.find((p: any) => p.id === ids["silent"]);
    expect(silent.facts.canHire.answer).toBe("unclear");
    expect(silent.facts.hours).toMatchObject({ state: "unknown", together: null });
    expect(silent.facts.pay.shown).toBe(false);
    const us = r.body.postings.find((p: any) => p.id === ids["us-only"]);
    expect(us.facts.canHire).toEqual({ answer: "no", why: "hires US only" });
  });

  test("the four filters, with counts for each", async () => {
    const { call, addFixtures } = setup();
    await call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere" });
    const ids = addFixtures();
    const list = async (q: string) => (await call("GET", `/api/remote${q}`)).body;
    const total = FX.length - 1;
    const hire = await list("?canHire=1");
    // "No" is hidden; "unclear" is let through.
    expect(hire.postings.map((p: any) => p.id)).not.toContain(ids["us-only"]);
    expect(hire.postings.map((p: any) => p.id)).not.toContain(ids["us-contractor"]);
    expect(hire.postings.map((p: any) => p.id)).toContain(ids["silent"]);
    expect(hire.counts).toMatchObject({ total, shown: total - 2, hidden: 2 });
    const pay = await list("?pay=1");
    expect(pay.postings.map((p: any) => p.id).sort()).toEqual([ids["eu-eor"], ids["us-contractor"], ids["cz-employee"], ids["worldwide-async"]].sort());
    const employee = await list("?employee=1");
    expect(employee.postings.map((p: any) => p.id).sort()).toEqual([ids["eu-eor"], ids["cz-employee"]].sort());
    const together = await list("?together=1");
    const together1 = together.postings.map((p: any) => p.id);
    // 2.5 h with a New York day is out; 7.5 h with a Berlin one, async and unknown stay in.
    expect(together1).not.toContain(ids["us-contractor"]);
    expect(together1).not.toContain(ids["zone-only"]);
    expect(together1).toContain(ids["eu-eor"]);
    expect(together1).toContain(ids["worldwide-async"]);
    expect(together1).toContain(ids["silent"]);
    // Filters together, and what each filter does alone.
    const all = await list("?canHire=1&together=1&employee=1&pay=1");
    expect(all.postings.map((p: any) => p.id).sort()).toEqual([ids["eu-eor"], ids["cz-employee"]].sort());
    expect(all.filters).toEqual({ canHire: true, together: true, employee: true, pay: true });
    expect(all.counts.byFilter).toMatchObject({ pay: 4, employee: 2, canHire: total - 2 });
    expect(all.counts.hidden).toBe(total - 2);
  });

  test("the limit, and a bad one", async () => {
    const { call, addFixtures } = setup();
    addFixtures();
    const r = await call("GET", "/api/remote?limit=3");
    expect(r.body.postings).toHaveLength(3);
    expect(r.body.counts.shown).toBe(FX.length - 1);
    expect((await call("GET", "/api/remote?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/remote?limit=9999")).status).toBe(400);
  });

  test("scored postings come first, best first; a posting that does not hire the person comes last", async () => {
    const { db, call, addFixtures } = setup();
    await call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere" });
    const ids = addFixtures();
    const score = (id: number, s: number) => db.query("INSERT INTO matches (person, posting, score, verdict, reasons, gaps, profile_version, had_text, scored_at) VALUES (1, ?, ?, ?, '[]', '[]', (SELECT profile_version FROM people WHERE id = 1), 1, ?)").run(id, s, s >= 70 ? "strong" : "maybe", NOW.toISOString());
    score(ids["us-only"] as number, 95);
    score(ids["eu-eor"] as number, 80);
    score(ids["cz-employee"] as number, 91);
    const r = await call("GET", "/api/remote");
    const order = r.body.postings.map((p: any) => p.id);
    expect(order.slice(0, 2)).toEqual([ids["cz-employee"], ids["eu-eor"]]);
    expect(order.at(-1)).not.toBe(ids["silent"]);
    expect(r.body.postings.at(0)).toMatchObject({ score: 91, verdict: "strong" });
    // The two closed to the person's country are at the end, though one of them is the best scored.
    const tail = order.slice(-2);
    expect(tail).toContain(ids["us-only"]);
  });

  test("a dismissed posting is not listed", async () => {
    const { db, call, addFixtures } = setup();
    await call("PUT", "/api/profile", { home: "Brno, Czechia" });
    const ids = addFixtures();
    db.query("INSERT INTO posting_dismissals (person, posting, at) VALUES (1, ?, ?)").run(ids["eu-eor"] as number, NOW.toISOString());
    const r = await call("GET", "/api/remote");
    expect(r.body.postings.map((p: any) => p.id)).not.toContain(ids["eu-eor"]);
  });

  test("one posting's facts, for the side panel", async () => {
    const { call, addFixtures } = setup();
    const ids = addFixtures();
    const one = await call("GET", `/api/remote/${ids["eu-eor"]}`);
    expect(one.body.posting.facts.contract.kind).toBe("partner");
    expect((await call("GET", `/api/remote/${ids["hybrid-role"]}`)).status).toBe(404);
    expect((await call("GET", "/api/remote/99999")).status).toBe(404);
  });

  test("the company's other postings say whether the whole company is remote", async () => {
    const { call, add } = setup();
    const a = add({ company: "Wholly Remote Ltd", title: "A", place: "Remote" });
    add({ company: "Wholly Remote Ltd", title: "B", place: "Remote" });
    const c = add({ company: "Mixed Ltd", title: "C", place: "Remote" });
    add({ company: "Mixed Ltd", title: "D", place: "Brno", remote: false });
    const r = await call("GET", "/api/remote");
    const by = (id: number) => r.body.postings.find((p: any) => p.id === id).facts.kind;
    expect(by(a)).toEqual({ value: "whole", source: "company" });
    expect(by(c)).toEqual({ value: "allowed", source: "company" });
  });
});

describe("the seat of a company", () => {
  test("an office with a point first, else the seat Wikidata names, with the nearest city; none when no table knows a place", async () => {
    const { db, call, add } = setup();
    const a = add({ company: "Seated Ltd", title: "A", place: "Remote" });
    const b = add({ company: "Wiki Ltd", title: "B", place: "Remote" });
    const c = add({ company: "Nowhere Ltd", title: "C", place: "Remote" });
    db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, lat, lon, found_at, source) VALUES ('seated ltd', 'Seated Ltd', 'Office', '', 'Brno', 'brno', 'Czechia', '', 49.1951, 16.6068, '2026-11-30T00:00:00Z', 'page')").run();
    db.query("INSERT INTO company_offices (company_key, company, label, address, city, city_key, country, source_url, found_at, source) VALUES ('nowhere ltd', 'Nowhere Ltd', 'Office', '', 'Oslo', 'oslo', 'Norway', '', '2026-11-30T00:00:00Z', 'page')").run();
    db.query("INSERT INTO wikidata_seats (company_key, lat, lon) VALUES ('wiki ltd', 59.91, 10.75)").run();
    const r = await call("GET", "/api/remote");
    const seat = (id: number) => r.body.postings.find((p: any) => p.id === id).seat;
    expect(seat(a)).toEqual({ lat: 49.1951, lon: 16.6068, place: "Brno" });
    expect(seat(b)).toMatchObject({ lat: 59.91, lon: 10.75, place: "Oslo" });
    expect(seat(c)).toBeNull();
    expect((await call("GET", `/api/remote/${a}`)).body.posting.seat.place).toBe("Brno");
  });
});

describe("the working day in the profile API", () => {
  test("is 9:00-17:30 in the home's zone until it is set; a saved day and zone are kept and checked", async () => {
    const { db, call } = setup();
    const before = await call("GET", "/api/profile");
    // No profile yet: the default home is Prague.
    expect(before.body.workingDay).toEqual({ start: "09:00", end: "17:30", timeZone: "Europe/Prague", timeZoneIsDefault: true });
    const saved = await call("PUT", "/api/profile", { home: "Brno, Czechia" });
    expect(saved.body.workingDay).toEqual({ start: "09:00", end: "17:30", timeZone: "Europe/Prague", timeZoneIsDefault: true });
    const set = await call("PUT", "/api/profile", { workingDay: { start: "8:00", end: "16:30", timeZone: "Europe/London" } });
    expect(set.status).toBe(200);
    expect(set.body.workingDay).toEqual({ start: "08:00", end: "16:30", timeZone: "Europe/London", timeZoneIsDefault: false });
    expect(workingDay(db)).toMatchObject({ start: 480, end: 990, zone: "Europe/London", zoneIsDefault: false });
    // Only the part that is sent changes; an empty zone goes back to the home's.
    expect((await call("PUT", "/api/profile", { workingDay: { end: "18:00" } })).body.workingDay).toMatchObject({ start: "08:00", end: "18:00", timeZone: "Europe/London" });
    expect((await call("PUT", "/api/profile", { workingDay: { timeZone: "" } })).body.workingDay).toMatchObject({ timeZone: "Europe/Prague", timeZoneIsDefault: true });
    for (const bad of [{ start: "25:00" }, { end: "noon" }, { timeZone: "Mars/Olympus" }, { start: "18:00", end: "9:00" }, { end: "07:00" }, [], "9-5"]) {
      const r = await call("PUT", "/api/profile", { workingDay: bad });
      expect(r.status).toBe(400);
    }
    // A refused save changes nothing.
    expect(workingDay(db)).toMatchObject({ start: 480, end: 1080 });
  });

  test("the list follows the person's day", async () => {
    const { call, add } = setup();
    await call("PUT", "/api/profile", { home: "Brno, Czechia", scope: "anywhere" });
    const id = add({ title: "Engineer", place: "Remote", text: "Core hours 10:00-18:00 CET." });
    const wide = await call("GET", "/api/remote");
    expect(wide.body.postings[0].facts.hours.together).toBe(7.5);
    await call("PUT", "/api/profile", { workingDay: { start: "14:00", end: "22:00" } });
    const late = await call("GET", "/api/remote");
    expect(late.body.postings[0].id).toBe(id);
    expect(late.body.postings[0].facts.hours.together).toBe(4);
    expect(late.body.you.workingDay).toMatchObject({ start: "14:00", end: "22:00" });
  });
});

describe("a feed's postings at ingest", () => {
  test("stored() settles the flag from the label and the description", () => {
    expect(stored({ title: "Engineer", text: "3 days a week in the office", place: { text: "Remote", remote: true } }).sp.remote).toBe(false);
    expect(stored({ title: "Engineer", text: "We hire worldwide.", place: { text: "Remote", remote: true } }).sp.remote).toBe(true);
    expect(stored({ title: "Engineer", place: { text: "Brno", remote: false } }).sp.remote).toBe(false);
  });
});
