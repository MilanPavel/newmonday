/* eslint-disable @typescript-eslint/no-explicit-any -- the API answers are checked field by field */
import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { freshLine, health } from "./feeds/fresh.ts";
import { createHttp, USER_AGENT } from "./feeds/http.ts";
import { ingest } from "./feeds/ingest.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import type { Adapter, FeedId, FeedPosting, Http } from "./feeds/types.ts";
import { GolemUnavailable, type GolemHub } from "./golem/hub.ts";
import { DAY_FROM, DAY_TO, HourlyRead, nextHour } from "./hourly.ts";
import type { Timer } from "./night.ts";
import { checkAd } from "./studio.ts";

/** Local time, so the tests mean the same in every time zone. */
const at = (day: number, h: number, min = 0) => new Date(2026, 11, day, h, min, 0, 0);
const HOUR = 3_600_000;

class FakeTimer implements Timer {
  pending: { fn: () => void; ms: number; id: number }[] = [];
  private n = 0;
  set(fn: () => void, ms: number) {
    const id = ++this.n;
    this.pending.push({ fn, ms, id });
    return id;
  }
  clear(h: unknown) {
    this.pending = this.pending.filter((p) => p.id !== h);
  }
  fire() {
    const p = this.pending.shift();
    if (!p) throw new Error("no timer is set");
    p.fn();
  }
}

const NO_HTTP: Http = { getJson: async () => ({ notModified: true }) };

/** A board feed that answers from a list a test changes: ids, a failure, or "unchanged" (a 304). */
type Answer = string[] | Error | "304";
function feed(id: FeedId, o: { validators?: true } = {}) {
  const state = { answer: [] as Answer, asked: 0 };
  const adapter: Adapter = {
    feed: id,
    name: id,
    group: "remote",
    ...(o.validators ? { validators: true as const } : {}),
    async fetch() {
      state.asked++;
      const a = state.answer;
      if (a instanceof Error) throw a;
      if (a === "304") return { postings: [], notModified: true };
      const postings: FeedPosting[] = a.map((n) => ({
        feed: id,
        feedId: n,
        company: `Company ${id} ${n}`,
        title: `Data Engineer ${n}`,
        url: `https://jobs.example.test/${id}/${n}`,
        postedAt: "2026-11-29",
        place: { text: "Prague, Czechia", remote: false },
      }));
      return { postings };
    },
  };
  return { adapter, state };
}
const ids = (n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => String(from + i));
const ads = (db: Database, where = "1") => (db.query(`SELECT COUNT(*) AS n FROM postings WHERE ${where}`).get() as { n: number }).n;

class Clock {
  constructor(public t: Date) {}
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t = new Date(+this.t + ms);
  }
}

describe("closing an ad", () => {
  test("a read that failed is not a read without the ad; two reads in a row that answered without it close it", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const read = () => ingest(db, { http: NO_HTTP, adapters: [f.adapter] });
    f.state.answer = ids(4);
    await read();
    f.state.answer = new Error("503 from the feed");
    await read();
    await read();
    expect(ads(db, "closed_at IS NULL AND missed = 0")).toBe(4);
    f.state.answer = ids(3);
    await read();
    expect(db.query("SELECT missed, closed_at AS c FROM postings WHERE feed_id = '4'").get()).toEqual({ missed: 1, c: null });
    f.state.answer = new Error("timeout");
    await read();
    expect(ads(db, "closed_at IS NOT NULL")).toBe(0);
    f.state.answer = ids(3);
    await read();
    expect(db.query("SELECT missed, closed_at IS NOT NULL AS closed FROM postings WHERE feed_id = '4'").get()).toEqual({ missed: 2, closed: 1 });
    expect(ads(db)).toBe(4);
  });

  test("an ad that was missed once and is listed again starts over", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const read = () => ingest(db, { http: NO_HTTP, adapters: [f.adapter] });
    f.state.answer = ids(3);
    await read();
    f.state.answer = ids(2);
    await read();
    f.state.answer = ids(3);
    await read();
    f.state.answer = ids(2);
    await read();
    expect(ads(db, "closed_at IS NOT NULL")).toBe(0);
  });

  test("a closed ad that comes back opens again and keeps its first_seen", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const clock = new Clock(at(1, 9));
    const read = () => ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    f.state.answer = ids(3);
    await read();
    f.state.answer = ids(2);
    for (let i = 0; i < 2; i++) {
      clock.advance(24 * HOUR);
      await read();
    }
    const closed = db.query("SELECT first_seen AS f, closed_at AS c FROM postings WHERE feed_id = '3'").get() as { f: string; c: string };
    expect(closed.c).toBe(at(3, 9).toISOString());
    f.state.answer = ids(3);
    clock.advance(24 * HOUR);
    await read();
    expect(db.query("SELECT first_seen AS f, last_seen AS l, closed_at AS c, missed FROM postings WHERE feed_id = '3'").get()).toEqual({ f: closed.f, l: at(4, 9).toISOString(), c: null, missed: 0 });
  });

  test("a source that holds many ads and answers with none is doubted: nothing closes", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const read = () => ingest(db, { http: NO_HTTP, adapters: [f.adapter] });
    f.state.answer = ids(12);
    await read();
    f.state.answer = [];
    for (let i = 0; i < 3; i++) await read();
    expect(ads(db, "closed_at IS NOT NULL")).toBe(0);
    expect(ads(db, "missed > 0")).toBe(0);
    // A small source that empties is believed.
    const small = feed("remoteok");
    small.state.answer = ids(3);
    await ingest(db, { http: NO_HTTP, adapters: [small.adapter] });
    small.state.answer = [];
    for (let i = 0; i < 2; i++) await ingest(db, { http: NO_HTTP, adapters: [small.adapter] });
    expect(ads(db, "feed = 'remoteok' AND closed_at IS NOT NULL")).toBe(3);
  });

  test("a 304 counts as seen: the ads stay and their count starts over", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive", { validators: true });
    const read = (kind?: "hourly") => ingest(db, { http: NO_HTTP, adapters: [f.adapter], ...(kind ? { kind } : {}) });
    f.state.answer = ids(3);
    await read();
    f.state.answer = ids(2);
    await read();
    expect(ads(db, "missed = 1")).toBe(1);
    f.state.answer = "304";
    for (let i = 0; i < 3; i++) await read("hourly");
    expect(ads(db, "closed_at IS NULL AND missed = 0")).toBe(3);
  });
});

describe("what each source tells", () => {
  test("a source that failed three nights in a row gets a warning; hourly reads are not nights", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive", { validators: true });
    const clock = new Clock(at(1, 2));
    const read = (kind?: "hourly") => ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now, ...(kind ? { kind } : {}) });
    f.state.answer = ids(3);
    await read();
    f.state.answer = new Error("403 from the feed");
    for (let i = 0; i < 2; i++) {
      clock.advance(24 * HOUR);
      await read();
    }
    for (let i = 0; i < 5; i++) await read("hourly");
    const warn = () => health(db, clock.now()).find((h) => h.feed === "remotive")?.warning;
    expect(warn()).toBeNull();
    clock.advance(24 * HOUR);
    await read();
    expect(warn()).toContain("failed 3 nights in a row");
    expect(warn()).toContain("403 from the feed");
    f.state.answer = ids(3);
    clock.advance(24 * HOUR);
    await read();
    expect(warn()).toBeNull();
  });

  test("a source that returns no ads after it returned many gets a warning", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const clock = new Clock(at(1, 2));
    f.state.answer = ids(15);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    f.state.answer = [];
    clock.advance(24 * HOUR);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    expect(health(db, clock.now()).find((h) => h.feed === "remotive")?.warning).toBe("returned no ads, and it used to return 15");
    // A source that never gave many has nothing to compare with.
    const small = feed("remoteok");
    small.state.answer = ids(3);
    await ingest(db, { http: NO_HTTP, adapters: [small.adapter], now: clock.now });
    small.state.answer = [];
    await ingest(db, { http: NO_HTTP, adapters: [small.adapter], now: clock.now });
    expect(health(db, clock.now()).find((h) => h.feed === "remoteok")?.warning).toBeNull();
  });

  test("last good read, its age, and the ads added and closed since the last night read", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    const clock = new Clock(at(1, 2));
    f.state.answer = ids(3);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    f.state.answer = ids(2, 2);
    clock.advance(24 * HOUR);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    clock.advance(5 * HOUR);
    const h = health(db, clock.now()).find((x) => x.feed === "remotive");
    expect(h).toMatchObject({ lastGoodAt: at(2, 2).toISOString(), ageHours: 5, added: 0, closed: 1, warning: null });
    f.state.answer = ids(3, 2);
    clock.advance(19 * HOUR);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    expect(health(db, clock.now()).find((x) => x.feed === "remotive")).toMatchObject({ added: 1, closed: 0, ageHours: 0 });
    // A feed never read says so.
    expect(health(db, clock.now()).find((x) => x.feed === "lever")).toMatchObject({ lastGoodAt: null, ageHours: null, added: 0, closed: 0 });
  });

  test("one line on how fresh the data is", async () => {
    const db = openDb(":memory:");
    const clock = new Clock(at(1, 2));
    expect(freshLine(db, clock.now())).toBe("No feed has been read yet.");
    const f = feed("remotive");
    f.state.answer = ids(3);
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    clock.advance(3 * HOUR);
    expect(freshLine(db, clock.now())).toBe("Data is fresh: 1 source read, the newest 3 h ago, the oldest 3 h ago.");
    clock.advance(40 * HOUR);
    expect(freshLine(db, clock.now())).toBe("1 of 1 sources are older than 30 hours (the oldest 43 h).");
  });

  test("the Sources and Today answers carry it", async () => {
    const db = openDb(":memory:");
    const f = feed("remotive");
    f.state.answer = ids(3);
    const clock = new Clock(at(1, 2));
    await ingest(db, { http: NO_HTTP, adapters: [f.adapter], now: clock.now });
    clock.advance(2 * HOUR);
    const app = createApp(db, "/nonexistent", { now: clock.now, timer: new FakeTimer() });
    const src = (await (await app(new Request("http://x/api/sources"))).json()) as any;
    expect(src.fresh).toContain("Data is fresh");
    expect(src.feeds.find((x: any) => x.feed === "remotive")).toMatchObject({ ageHours: 2, added: 3, closed: 0, warning: null });
    const today = (await (await app(new Request("http://x/api/today"))).json()) as any;
    expect(today.fresh).toBe(src.fresh);
  });
});

describe("the hourly read", () => {
  const setup = (o: { http?: Http | undefined; nightRunning?: () => boolean; start?: Date; adapters?: Adapter[] } = {}) => {
    const db = openDb(":memory:");
    const clock = new Clock(o.start ?? at(1, 10));
    const timer = new FakeTimer();
    const withV = feed("remotive", { validators: true });
    const without = feed("arbeitnow");
    withV.state.answer = ids(3);
    without.state.answer = ids(3);
    const read = new HourlyRead({
      db,
      http: "http" in o ? o.http : NO_HTTP,
      now: clock.now,
      nightRunning: o.nightRunning ?? (() => false),
      timer,
      adapters: o.adapters ?? [withV.adapter, without.adapter],
    });
    return { db, clock, timer, read, withV, without };
  };

  test("asks only the feeds that give validators, and records an hourly read", async () => {
    const { db, read, withV, without } = setup();
    const out = await read.read();
    expect(out.read).toBe(true);
    expect(withV.state.asked).toBe(1);
    expect(without.state.asked).toBe(0);
    expect(db.query("SELECT kind FROM ingest_runs").all()).toEqual([{ kind: "hourly" }]);
    expect(ads(db)).toBe(3);
  });

  test("a 304 costs one answer and keeps what we hold", async () => {
    const { db, read, withV } = setup();
    await read.read();
    withV.state.answer = "304";
    await read.read();
    expect(ads(db, "closed_at IS NULL")).toBe(3);
    expect(db.query("SELECT answered, unchanged, postings FROM feed_runs ORDER BY run DESC LIMIT 1").get()).toEqual({ answered: 1, unchanged: 1, postings: 0 });
  });

  test("by the real list: every feed that sends a validator is in, and the paged boards are out", () => {
    expect(ADAPTERS.filter((a) => a.validators).map((a) => a.feed)).toEqual(["greenhouse", "lever", "ashby", "workable", "personio", "remotive", "remoteok"]);
  });

  test("not at night, not while the night shift runs, not without a network, not twice at once", async () => {
    expect((await setup({ start: at(1, DAY_FROM - 1, 59) }).read.read()).read).toBe(false);
    expect((await setup({ start: at(1, DAY_TO, 0) }).read.read()).read).toBe(false);
    expect((await setup({ start: at(1, DAY_FROM, 0) }).read.read()).read).toBe(true);
    const busy = setup({ nightRunning: () => true });
    expect(await busy.read.read()).toEqual({ read: false, why: "the night shift is running" });
    expect(busy.withV.state.asked).toBe(0);
    expect(await setup({ http: undefined }).read.read()).toMatchObject({ read: false });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow = setup();
    const orig = slow.withV.adapter.fetch;
    slow.withV.adapter.fetch = async (...a) => {
      await gate;
      return orig(...a);
    };
    const first = slow.read.read();
    expect(slow.read.running()).toBe(true);
    expect(await slow.read.read()).toMatchObject({ read: false });
    release();
    expect((await first).read).toBe(true);
    expect(slow.read.running()).toBe(false);
  });

  test("the timer asks at the top of each hour, reads, and asks again", async () => {
    const { timer, read, clock, withV } = setup({ start: at(1, 9, 20) });
    read.start();
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(40 * 60_000);
    expect(+nextHour(at(1, 23, 59))).toBe(+at(2, 0));
    clock.advance(40 * 60_000);
    timer.fire();
    await read.idle();
    expect(withV.state.asked).toBe(1);
    expect(timer.pending).toHaveLength(1);
    expect(timer.pending[0]!.ms).toBe(HOUR);
    read.stop();
    expect(timer.pending).toHaveLength(0);
  });

  test("in the app: it calls no golem, uses the night's HTTP client, and a night waits for it", async () => {
    const db = openDb(":memory:");
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const http: Http = { getJson: async (url) => (calls.push(url), { notModified: true }) };
    const v = feed("remotive", { validators: true });
    v.state.answer = ids(2);
    const orig = v.adapter.fetch;
    v.adapter.fetch = async (c, h, o) => {
      calls.push("hourly fetch");
      await gate;
      return orig(c, h, o);
    };
    let golemAsked = 0;
    const hub: GolemHub = { get: () => (golemAsked++, Promise.reject(new GolemUnavailable("no golem"))) };
    const timer = new FakeTimer();
    const app = createApp(db, "/nonexistent", { now: () => at(1, 10), golem: hub, http, adapters: [v.adapter], timer });
    const job = app.hourly.read();
    expect(app.hourly.running()).toBe(true);
    await expect(app.night.runNow()).rejects.toThrow("the hourly read of the feeds is running");
    release();
    expect((await job).read).toBe(true);
    expect(golemAsked).toBe(0);
    // Free again: the night may start, and while it runs the hourly read steps aside.
    const night = await app.night.runNow();
    expect(night.status).toBe("running");
    expect(await app.hourly.read()).toEqual({ read: false, why: "the night shift is running" });
    await app.night.idle();
  });
});

describe("is the ad still there", () => {
  const seed = (db: Database, o: { url?: string; closed?: boolean; feed?: string } = {}): number =>
    Number(
      db
        .query("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen, closed_at) VALUES (?, 'x', 'Acme', 'Data Engineer', ?, 't', 't', ?)")
        .run(o.feed ?? "remotive", o.url ?? "https://jobs.example.test/1", o.closed ? "t" : null).lastInsertRowid,
    );
  const http = (answer: { status: number; url?: string } | Error, seen: string[] = []): Http => ({
    getJson: async () => ({ notModified: true }),
    check: async (url) => {
      seen.push(url);
      if (answer instanceof Error) throw answer;
      return { status: answer.status, url: answer.url ?? url };
    },
  });

  test("one request; a 404, a 410 or a redirect to an error page says closed", async () => {
    const db = openDb(":memory:");
    const id = seed(db);
    const seen: string[] = [];
    const closed = await checkAd(db, http({ status: 404 }, seen), id);
    expect(closed.state).toBe("closed");
    expect(closed.notice).toContain("You can still prepare an application");
    expect(seen).toEqual(["https://jobs.example.test/1"]);
    expect((await checkAd(db, http({ status: 410 }), id)).state).toBe("closed");
    expect((await checkAd(db, http({ status: 200, url: "https://boards.example.test/acme?error=true" }), id)).state).toBe("closed");
  });

  test("an open page, a page that does not answer and a server without a client say nothing", async () => {
    const db = openDb(":memory:");
    const id = seed(db);
    expect(await checkAd(db, http({ status: 200 }), id)).toEqual({ state: "open", notice: null });
    expect(await checkAd(db, http({ status: 503 }), id)).toEqual({ state: "unknown", notice: null });
    expect(await checkAd(db, http({ status: 403 }), id)).toEqual({ state: "unknown", notice: null });
    expect(await checkAd(db, http(new Error("timeout")), id)).toEqual({ state: "unknown", notice: null });
    expect(await checkAd(db, undefined, id)).toEqual({ state: "unknown", notice: null });
    expect(await checkAd(db, NO_HTTP, id)).toEqual({ state: "unknown", notice: null });
  });

  test("an ad the feed dropped is closed without a request; a card made by hand is never checked", async () => {
    const db = openDb(":memory:");
    const seen: string[] = [];
    const gone = seed(db, { closed: true });
    expect((await checkAd(db, http({ status: 200 }, seen), gone)).state).toBe("closed");
    const hand = seed(db, { feed: "manual", closed: true, url: "manual:abc" });
    expect(await checkAd(db, http({ status: 404 }, seen), hand)).toEqual({ state: "unknown", notice: null });
    expect(seen).toEqual([]);
  });

  test("the HTTP client's check is one request with the generic agent, through the limiter", async () => {
    const seen: { url: string; ua: string | null }[] = [];
    const client = createHttp({
      fetch: async (url, init) => {
        seen.push({ url, ua: new Headers(init?.headers).get("user-agent") });
        return new Response("<html>gone</html>", { status: 404 });
      },
    });
    expect(await client.check?.("https://jobs.example.test/9")).toEqual({ status: 404, url: "https://jobs.example.test/9" });
    expect(seen).toEqual([{ url: "https://jobs.example.test/9", ua: USER_AGENT }]);
  });
});

describe("the hourly read asks only sources with a stored validator", () => {
  const only = ADAPTERS.filter((a) => a.feed === "greenhouse");
  const body = (url: string) => ({ jobs: [{ id: url.includes("acme") ? 1 : 2, title: url.includes("acme") ? "Data Engineer" : "Backend Developer", absolute_url: `https://jobs.example.test/${url.includes("acme") ? 1 : 2}`, location: { name: "Prague, Czechia" } }] });
  const client = (known: Set<string>, seen: string[], answer: "304" | "list"): Http => ({
    known: (url) => known.has(url),
    getJson: async (url) => {
      seen.push(url);
      return answer === "304" ? { notModified: true } : { json: body(url) };
    },
  });
  const setup = async () => {
    const db = openDb(":memory:");
    db.run("INSERT INTO companies (name, feed, slug) VALUES ('Acme', 'greenhouse', 'acme'), ('Beta', 'greenhouse', 'beta')");
    await ingest(db, { http: client(new Set(), [], "list"), adapters: only });
    return db;
  };
  const acme = "https://boards-api.greenhouse.io/v1/boards/acme/jobs";

  test("a source with a stored validator is asked, and a 304 keeps its ads", async () => {
    const db = await setup();
    const seen: string[] = [];
    await ingest(db, { http: client(new Set([acme]), seen, "304"), adapters: only, kind: "hourly" });
    expect(seen).toEqual([acme]);
    expect(ads(db, "closed_at IS NULL AND missed = 0")).toBe(2);
    expect(db.query("SELECT asked, answered, unchanged FROM feed_runs ORDER BY run DESC LIMIT 1").get()).toEqual({ asked: 1, answered: 1, unchanged: 1 });
  });

  test("a source without one causes no request, and nothing about it moves", async () => {
    const db = await setup();
    const before = db.query("SELECT last_seen AS l, last_run AS r, missed FROM postings ORDER BY id").all();
    const seen: string[] = [];
    await ingest(db, { http: client(new Set(), seen, "304"), adapters: only, kind: "hourly", now: () => at(5, 12) });
    await ingest(db, { http: { getJson: async (u) => (seen.push(u), { notModified: true }) }, adapters: only, kind: "hourly" });
    expect(seen).toEqual([]);
    expect(db.query("SELECT last_seen AS l, last_run AS r, missed FROM postings ORDER BY id").all()).toEqual(before);
    expect(db.query("SELECT asked, answered, unchanged FROM feed_runs ORDER BY run DESC LIMIT 1").get()).toEqual({ asked: 0, answered: 0, unchanged: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM companies WHERE last_error IS NOT NULL").get()).toEqual({ n: 0 });
    expect(health(db, at(5, 12)).find((h) => h.feed === "greenhouse")?.lastGoodAt).not.toBe(at(5, 12).toISOString());
  });

  test("a full read still asks everything", async () => {
    const db = await setup();
    const seen: string[] = [];
    await ingest(db, { http: client(new Set(), seen, "list"), adapters: only });
    expect(seen).toHaveLength(2);
  });

  test("the HTTP client knows a validator once a read stored one", async () => {
    const store = new Map<string, { etag?: string | null; lastModified?: string | null }>();
    const c = createHttp({ validators: { get: (u) => store.get(u), set: (u, v) => void store.set(u, v) }, fetch: async () => new Response("{}", { headers: { etag: '"a"' } }) });
    expect(c.known?.("https://x.test/a")).toBe(false);
    await c.getJson("https://x.test/a", { conditional: true });
    expect(c.known?.("https://x.test/a")).toBe(true);
  });
});

describe("the link check has its own short timeout", () => {
  test("a page that hangs gives unknown, with no notice, and no retry", async () => {
    let calls = 0;
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        calls++;
        init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
      });
    const client = createHttp({ fetch: hang, checkTimeoutMs: 20, timeoutMs: 30_000 });
    const db = openDb(":memory:");
    const id = Number(db.query("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen) VALUES ('remotive', 'x', 'A', 'T', 'https://jobs.example.test/1', 't', 't')").run().lastInsertRowid);
    const t = Date.now();
    expect(await checkAd(db, client, id)).toEqual({ state: "unknown", notice: null });
    expect(Date.now() - t).toBeLessThan(2000);
    expect(calls).toBe(1);
  });
});
