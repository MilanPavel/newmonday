import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { openDb } from "../db.ts";
import { adapterOf } from "./adapters.ts";
import { adsOf, firstLink, parseAd, readJob, scrubContacts, threadsIn } from "./hn.ts";
import { DEFAULT_HOME } from "./home.ts";
import { ingest } from "./ingest.ts";
import { upsertPosting } from "./store.ts";
import { HttpError, type FeedPosting, type Http } from "./types.ts";

// Every comment in the fixtures is made up. No real ad, name, e-mail address or phone number is in them.
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

/** An Http that answers from fixtures by URL part, in order of the keys, and 404s the rest. Never touches the network. */
function fake(routes: [string, unknown][], seen: string[] = []): Http {
  return {
    async getJson(url) {
      seen.push(url);
      const hit = routes.find(([k]) => url.includes(k));
      if (!hit) throw new HttpError(404, url);
      return { json: hit[1] };
    },
  };
}
const routes = (): [string, unknown][] => [
  ["search_by_date?tags=story", fixture("hn-search")],
  ["items/9000", fixture("hn-thread-new")],
  ["items/8000", fixture("hn-thread-old")],
  ["jobstories.json", fixture("hn-jobstories")],
  ["tags=job", fixture("hn-jobs")],
];
const person = () => ({ ...DEFAULT_HOME, roles: [], isDefault: true });
const html = (line: string) => line;

describe("Hacker News: finding the threads", () => {
  test("takes the two newest Who is hiring threads, not Who wants to be hired or Freelancer", () => {
    expect(threadsIn(fixture("hn-search")).map((t) => t.id)).toEqual(["9000", "8000"]);
    expect(threadsIn({})).toEqual([]);
  });
});

describe("Hacker News: reading the first line", () => {
  test("company, roles, place and remote from the conventional line", () => {
    const a = parseAd(html("Harbor Labs (YC S21) | Senior Data Engineer, Platform Engineer, Data Scientist | Brno, Czechia | HYBRID | $90k | https://x.example"));
    expect(a).toMatchObject({ company: "Harbor Labs", note: "YC S21", title: "Senior Data Engineer, Platform Engineer, Data Scientist", place: { text: "Brno, Czechia", remote: false } });
  });

  test("several roles are joined: the first two and +N", () => {
    expect(parseAd("Distru | AI Product Engineer | AI Product Manager | VP of Product | REMOTE (US)")?.title).toBe("AI Product Engineer, AI Product Manager +1");
  });

  test("the order varies: a place before the company, the mode before the role", () => {
    expect(parseAd("Cologne, Germany | Umbra | Product Engineer | Full-time | ONSITE")).toMatchObject({ company: "Umbra", title: "Product Engineer", place: { text: "Cologne, Germany", remote: false } });
    expect(parseAd("Voluntas | Remote | Full Time | Software Engineer")).toMatchObject({ company: "Voluntas", title: "Software Engineer", place: { text: "Remote", remote: true } });
  });

  test("separators: ' - ' and ' · ' when there is no pipe", () => {
    expect(parseAd("Maple - ML Engineer - Prague, Czech Republic - Onsite")).toMatchObject({ company: "Maple", title: "ML Engineer", place: { text: "Prague, Czech Republic", remote: false } });
    expect(parseAd("Maple · ML Engineer · Remote (EU)")).toMatchObject({ company: "Maple", place: { remote: true } });
  });

  test("remote with its limit, and remote beside an office", () => {
    expect(parseAd("A Co | Dev | REMOTE (US only)")?.place).toEqual({ text: "REMOTE (US only)", remote: true });
    expect(parseAd("A Co | Dev | Remote EU")?.place).toEqual({ text: "Remote EU", remote: true });
    expect(parseAd("A Co | Dev | Remote worldwide")?.place).toEqual({ text: "Remote worldwide", remote: true });
    expect(parseAd("A Co | Dev | Berlin, Germany or REMOTE (Europe)")?.place.remote).toBeNull();
    expect(parseAd("A Co | Dev | REMOTE (US) or ONSITE in Reno, NV")?.place.remote).toBeNull();
    expect(parseAd("A Co | Dev | Austin, TX | REMOTE (US)")?.place).toEqual({ text: "Austin, TX; REMOTE (US)", remote: true });
  });

  test("'X is hiring' without separators, with the place after 'in'", () => {
    expect(parseAd("Birch (https://birch.example) is hiring a data analyst in Vienna, Austria. Remote possible.")).toMatchObject({
      company: "Birch",
      title: "data analyst",
      place: { text: "Vienna, Austria", remote: null },
    });
  });

  test("salary, employment and web addresses are not places or roles; NYC is read", () => {
    const a = parseAd("Willow | Software Engineer | NYC | Full-time | $150k - $200k + equity | https://willow.example");
    expect(a?.place).toEqual({ text: "New York", remote: null });
    expect(a?.title).toBe("Software Engineer");
  });

  test("a line with no company is not an ad", () => {
    expect(parseAd("I'm a full-stack engineer looking for work.")).toBeNull();
    expect(parseAd("UPDATE (Nov 13): We are no longer taking applications.")).toBeNull();
    expect(parseAd("")).toBeNull();
    expect(parseAd("A very long sentence about nothing that goes on and on and on and on and on and on and on and on and on | Dev")).toBeNull();
  });

  test("no role in the line: the posting says so", () => {
    expect(parseAd("Shepherd (Series B) | ONSITE | San Francisco, CA")).toMatchObject({ company: "Shepherd", title: "Open roles", place: { text: "San Francisco, CA", remote: false } });
  });
});

describe("Hacker News: the text of an ad", () => {
  test("the first link comes from the href, not from the cut text", () => {
    expect(firstLink('See <a href="https:&#x2F;&#x2F;a.example&#x2F;jobs&#x2F;1" rel="nofollow">https:&#x2F;&#x2F;a.example&#x2F;jo...</a>')).toBe("https://a.example/jobs/1");
    expect(firstLink("Apply at https://b.example/x now")).toBe("https://b.example/x");
    expect(firstLink("no link here")).toBe("");
    expect(firstLink('<a href="javascript:alert(1)">x</a>')).toBe("");
  });

  test("a line with an e-mail, a phone number or a person's profile is dropped, and the rest stays", () => {
    const t = scrubContacts("We build tools.\nQuestions: Jane Roe, jane@x.example\nCall +420 777 123 456\nSee linkedin.com/in/someone\nTeam of 120 since 2019-2024.");
    expect(t).toBe("We build tools.\nTeam of 120 since 2019-2024.");
  });

  test("stored as plain text: entities decoded once, tags gone, nothing that is HTML", () => {
    const ads = adsOf(fixture("hn-thread-new")).ads;
    const first = ads[0] as FeedPosting;
    expect(first.text).toContain('We value "plain" SQL & tests.');
    expect(first.text).toStartWith("Link: https://harbor.example/careers/data\n\nNote: YC S21\n\n");
    for (const a of ads) {
      expect(a.text).not.toMatch(/<[a-z/]/i);
      expect(a.text).not.toMatch(/@[\w-]+\.[a-z]/i);
      expect(a.text).not.toContain("linkedin.com/in");
      expect(a.text).not.toContain("777 123");
    }
    expect(first.text).not.toContain("Jane Roe");
  });
});

describe("Hacker News: the adapter, on fixtures", () => {
  test("reads two threads and the job stories in 5 requests, replies and deleted comments left out, unreadable ones counted", async () => {
    const seen: string[] = [];
    const r = await adapterOf("hn").fetch(undefined, fake(routes(), seen));
    expect(seen).toHaveLength(5);
    expect(seen[0]).toContain("hn.algolia.com/api/v1/search_by_date");
    const ids = r.postings.map((p) => p.feedId);
    expect(ids).toEqual(expect.arrayContaining(["9101", "9102", "9103", "9104", "9105", "9106", "9107", "9108", "9109", "8101", "8102", "9301", "9302"]));
    expect(ids).not.toContain("9201"); // a reply
    expect(ids).not.toContain("9111"); // deleted
    expect(ids).not.toContain("9110"); // no company in it
    expect(ids).not.toContain("9399"); // not on the jobs page any more
    expect(r.skipped).toBe(2); // the comment 9110 and the story 9303
    expect(r.truncated).toBe(false);
    const p = r.postings.find((x) => x.feedId === "9101") as FeedPosting;
    expect(p).toMatchObject({ feed: "hn", url: "https://news.ycombinator.com/item?id=9101", postedAt: "2026-11-03" });
  });

  test("YC job stories: company, batch note and role", () => {
    const j = readJob("9301", "Hazel (YC W24) Is Hiring a Product Designer", "https://hazel.example/jobs/designer", "", "2026-11-25T12:00:00Z");
    expect(j).toMatchObject({ company: "Hazel", title: "Product Designer", url: "https://news.ycombinator.com/item?id=9301", postedAt: "2026-11-25" });
    expect(j?.text).toContain("Note: YC job (YC W24)");
    expect(j?.text).toContain("Link: https://hazel.example/jobs/designer");
    expect(readJob("1", "Quill (YC S20) is hiring", "", "Mail jobs@quill.example", "2026-11-24T12:00:00Z")).toMatchObject({ title: "Open roles" });
    expect(readJob("1", "Quill (YC S20) is hiring", "", "Mail jobs@quill.example", "2026-11-24T12:00:00Z")?.text).not.toContain("jobs@");
    expect(readJob("2", "Head of Something - Sample Metals", "", "", "2026-11-23T12:00:00Z")).toBeNull();
  });

  test("a thread with more than 800 ads is cut and closes nothing", () => {
    const many = { children: Array.from({ length: 805 }, (_, i) => ({ id: i + 1, author: "a", text: `Co${i} | Engineer | Brno`, created_at: "2026-11-03T10:00:00Z" })) };
    const r = adsOf(many);
    expect(r.ads).toHaveLength(800);
    expect(r.cut).toBe(true);
  });

  test("no thread found is an error, so nothing is closed", async () => {
    await expect(adapterOf("hn").fetch(undefined, fake([["search_by_date?tags=story", { hits: [] }]]))).rejects.toThrow("no Who is hiring thread");
  });
});

describe("Hacker News: stored like the other feeds", () => {
  const at = "2026-11-30T10:00:00Z";

  test("place and remote scope go through the same classes and labels", async () => {
    const db = openDb(":memory:");
    const r = await adapterOf("hn").fetch(undefined, fake(routes()));
    for (const p of r.postings) upsertPosting(db, p, "", 1, at, person());
    const row = (id: string) => db.query("SELECT scope_class AS cls, place_label AS label, remote FROM postings WHERE feed = 'hn' AND feed_id = ?").get(id) as { cls: string; label: string; remote: number | null };
    expect(row("9101")).toMatchObject({ cls: "cz", remote: 0 }); // Brno, hybrid
    expect(row("9102")).toEqual({ cls: "rno", label: "Remote · US only", remote: 1 });
    expect(row("9103")).toMatchObject({ cls: "rok", label: "Remote · worldwide" });
    expect(row("9104")).toMatchObject({ cls: "rok" }); // Czechia is in the EU
    expect(row("9105").remote).toBeNull(); // Berlin or remote in Europe
  });

  test("one ad with several roles is one posting, and a hiring-system twin of the same company is a duplicate", () => {
    const db = openDb(":memory:");
    const hn = adsOf(fixture("hn-thread-old")).ads;
    const linden = hn.find((a) => a.company === "Linden Ltd") as FeedPosting;
    const gh: FeedPosting = { feed: "greenhouse", feedId: "g1", company: "Linden Ltd", title: "Data Engineer", url: "https://jobs.example.test/g1", postedAt: null, place: { text: "Brno, Czechia", remote: null } };
    expect(upsertPosting(db, gh, "linden", 1, at, person())).toBe("added");
    expect(upsertPosting(db, linden, "", 1, at, person())).toBe("duplicate");
    const multi = adsOf(fixture("hn-thread-new")).ads.find((a) => a.feedId === "9101") as FeedPosting;
    expect(upsertPosting(db, multi, "", 1, at, person())).toBe("added");
    expect((db.query("SELECT COUNT(*) AS n FROM postings WHERE feed = 'hn'").get() as { n: number }).n).toBe(1);
  });

  test("an ad gone from the thread, and a thread older than the previous month, close after 2 reads; the count of unread ads is kept", async () => {
    const db = openDb(":memory:");
    const only = [adapterOf("hn")];
    const first = await ingest(db, { http: fake(routes()), adapters: only });
    expect(first.feeds[0]).toMatchObject({ feed: "hn", added: 13, skipped: 2, requests: 5 });
    expect(db.query("SELECT skipped FROM feed_runs WHERE feed = 'hn'").get()).toEqual({ skipped: 2 });
    // The next month: the new thread is the old one now; the September thread is the previous one, the October ads are gone from the read.
    const next = fixture("hn-search") as { hits: { objectID: string }[] };
    const later: [string, unknown][] = [
      ["search_by_date?tags=story", { hits: next.hits.filter((h) => h.objectID === "9000" || h.objectID === "9001") }],
      ["items/9000", { children: (fixture("hn-thread-new") as { children: unknown[] }).children.slice(1) }], // 9101 deleted
      ["jobstories.json", []],
      ["tags=job", { hits: [] }],
    ];
    for (let i = 0; i < 2; i++) await ingest(db, { http: fake(later), adapters: only });
    const closed = (db.query("SELECT feed_id FROM postings WHERE feed = 'hn' AND closed_at IS NOT NULL").all() as { feed_id: string }[]).map((r) => r.feed_id);
    expect(closed).toEqual(expect.arrayContaining(["9101", "8101", "8102", "9301", "9302"]));
    expect(closed).not.toContain("9102");
  });
});
