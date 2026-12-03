import { describe, expect, test } from "bun:test";
// mcp.ts first: the server files import each other in a ring that only loads from there.
import "./mcp.ts";
import { openDb } from "./db.ts";
import { canBeBoardId, guessRounds, likelySystems } from "./guess.ts";
import { variants } from "./resolver.ts";

describe("which ids can be a board", () => {
  test("an id a system cannot take is never asked", () => {
    expect(canBeBoardId("personio", "acme.test")).toBe(false);
    expect(canBeBoardId("greenhouse", "acme.test")).toBe(false);
    expect(canBeBoardId("lever", "acme.test")).toBe(false);
    expect(canBeBoardId("ashby", "acme.test")).toBe(true);
    expect(canBeBoardId("workable", "acme_works")).toBe(false);
    expect(canBeBoardId("greenhouse", "acme_works")).toBe(true);
    expect(canBeBoardId("lever", "a")).toBe(false);
    expect(canBeBoardId("lever", "acme-")).toBe(false);
  });
});

describe("the order of guesses", () => {
  test("the likeliest id on every system first, then the next id; no id twice on one system", () => {
    const systems = likelySystems(openDb(":memory:"));
    const rounds = guessRounds(systems, (f) => variants(f, "Acme Widgets s.r.o.", "acme-widgets.test"));
    expect(rounds[0]?.map((g) => g.slug)).toEqual(systems.map(() => "acmewidgets"));
    expect(rounds[0]?.map((g) => g.feed)).toEqual(systems);
    for (const f of systems) {
      const slugs = rounds.flat().filter((g) => g.feed === f).map((g) => g.slug);
      expect(new Set(slugs).size).toBe(slugs.length);
    }
    // The domain is a guess for Ashby only.
    expect(rounds.flat().filter((g) => g.slug === "acme-widgets.test").map((g) => g.feed)).toEqual(["ashby"]);
  });

  test("systems with more known boards go first; the default order holds without data", () => {
    const db = openDb(":memory:");
    expect(likelySystems(db)[0]).toBe("greenhouse");
    for (const slug of ["a", "b", "c"]) db.query("INSERT INTO companies (name, feed, slug) VALUES (?, 'lever', ?)").run(slug, slug);
    expect(likelySystems(db)[0]).toBe("lever");
  });

  test("how many requests a company with no board costs, before and after", () => {
    const systems = likelySystems(openDb(":memory:"));
    const names = ["Acme", "Acme Widgets", "Fennel Works Ltd", "Birch Alder Cedar Technologies", "Nordic Data Labs"];
    for (const name of names) {
      const all = systems.flatMap((f) => variants(f, name));
      const kept = guessRounds(systems, (f) => variants(f, name)).flat();
      expect(kept.length).toBeLessThanOrEqual(all.length);
      // Rounds: the wait for the slowest site, not the sum of all.
      expect(guessRounds(systems, (f) => variants(f, name)).length).toBeLessThanOrEqual(8);
    }
  });
});
