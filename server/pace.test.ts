import { describe, expect, test } from "bun:test";
import { createPacer, siteOf } from "./pace.ts";

/** A clock whose time moves only when every sleeper is waiting: sleeps run side by side, as they do in real life. */
function clock() {
  let t = 0;
  const q: { at: number; wake: () => void }[] = [];
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((wake) => q.push({ at: t + ms, wake })),
    async run(): Promise<void> {
      for (;;) {
        await new Promise((r) => setTimeout(r, 0));
        const next = q.sort((x, y) => x.at - y.at).shift();
        if (!next) return;
        t = next.at;
        next.wake();
      }
    },
  };
}

describe("the site of an address", () => {
  test("the registrable part: sub-domains share a site", () => {
    expect(siteOf("https://boards-api.greenhouse.io/v1/boards/x/jobs")).toBe("greenhouse.io");
    expect(siteOf("https://boards.greenhouse.io/x")).toBe("greenhouse.io");
    expect(siteOf("https://acme.jobs.personio.de/xml")).toBe("personio.de");
    expect(siteOf("https://beta.jobs.personio.de/xml")).toBe("personio.de");
    expect(siteOf("https://careers.example.co.uk/jobs")).toBe("example.co.uk");
    expect(siteOf("https://example.test")).toBe("example.test");
    expect(siteOf("not a url")).toBe("");
  });
});

describe("the pace per site", () => {
  test("two requests to one site are a gap apart; different sites do not wait for each other", async () => {
    const c = clock();
    const p = createPacer(c, 2000);
    const at: Record<string, number[]> = {};
    const hit = async (url: string) => {
      await p.wait(url);
      (at[siteOf(url)] ??= []).push(c.now());
    };
    const all = Promise.all([hit("https://a.test/1"), hit("https://b.test/1"), hit("https://c.test/1"), hit("https://a.test/2"), hit("https://a.test/3")]);
    await c.run();
    await all;
    // The first request of every site goes at once.
    expect(at["b.test"]).toEqual([0]);
    expect(at["c.test"]).toEqual([0]);
    const a = at["a.test"] as number[];
    expect(a).toEqual([0, 2000, 4000]);
    for (let i = 1; i < a.length; i++) expect((a[i] as number) - (a[i - 1] as number)).toBeGreaterThanOrEqual(2000);
  });

  test("callers that arrive together never get the same place in the line", async () => {
    const c = clock();
    const p = createPacer(c, 1000);
    const slots: number[] = [];
    const all = Promise.all(Array.from({ length: 5 }, async () => (await p.wait("https://x.test/"), slots.push(c.now()))));
    await c.run();
    await all;
    expect(slots.sort((x, y) => x - y)).toEqual([0, 1000, 2000, 3000, 4000]);
  });
});
