import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { haveLine, normaliseShares, pickByPlace, split, takenLine, type Counts, type Shares } from "./pick.ts";
import { saveProfile } from "./profile.ts";
import { saveSettings, settingsOf } from "./run.ts";

const S: Shares = { home: 50, remote: 25, elsewhere: 25 };
const have = (near: number, country: number, remote: number, elsewhere: number): Counts => ({ near, country, remote, elsewhere });

describe("the split of the night's limit", () => {
  test("with plenty everywhere: half near home and country (near first), a quarter each for the rest", () => {
    expect(split(20, S, have(50, 50, 50, 50))).toEqual({ near: 10, country: 0, remote: 5, elsewhere: 5 });
  });

  test("the country fills what near home leaves of its half", () => {
    expect(split(20, S, have(4, 50, 50, 50))).toEqual({ near: 4, country: 6, remote: 5, elsewhere: 5 });
  });

  test("a group with too few gives its unused share to the next group in the order", () => {
    // Remote has 2 of its 5: the 3 left go to elsewhere, the next group.
    expect(split(20, S, have(50, 50, 2, 50))).toEqual({ near: 10, country: 0, remote: 2, elsewhere: 8 });
    // Elsewhere has 1 of its 5: the 4 left go back to the start, near home.
    expect(split(20, S, have(50, 50, 50, 1))).toEqual({ near: 14, country: 0, remote: 5, elsewhere: 1 });
    // Nothing near or in the country: that half goes to remote, then elsewhere.
    expect(split(20, S, have(0, 0, 6, 50))).toEqual({ near: 0, country: 0, remote: 6, elsewhere: 14 });
  });

  test("the whole limit is used when enough postings exist, never more than exist", () => {
    for (const h of [have(0, 0, 0, 100), have(100, 0, 0, 0), have(1, 1, 1, 100), have(3, 0, 40, 2)]) {
      const t = split(20, S, h);
      const total = t.near + t.country + t.remote + t.elsewhere;
      expect(total).toBe(Math.min(20, h.near + h.country + h.remote + h.elsewhere));
      for (const g of ["near", "country", "remote", "elsewhere"] as const) expect(t[g]).toBeLessThanOrEqual(h[g]);
    }
    expect(split(20, S, have(2, 1, 1, 1))).toEqual(have(2, 1, 1, 1));
  });

  test("a limit of 0 picks nothing; shares that do not divide evenly still add up to the limit", () => {
    expect(split(0, S, have(9, 9, 9, 9))).toEqual(have(0, 0, 0, 0));
    const t = split(7, { home: 34, remote: 33, elsewhere: 33 }, have(9, 9, 9, 9));
    expect(t.near + t.country + t.remote + t.elsewhere).toBe(7);
  });
});

describe("shares that do not sum to 100", () => {
  test("a good set is kept as it is, with no note", () => {
    expect(normaliseShares({ home: 60, remote: 20, elsewhere: 20 })).toEqual({ shares: { home: 60, remote: 20, elsewhere: 20 }, note: "" });
  });

  test("any other set is scaled to 100 and the note says so", () => {
    const r = normaliseShares({ home: 50, remote: 50, elsewhere: 100 });
    expect(r.shares).toEqual({ home: 25, remote: 25, elsewhere: 50 });
    expect(r.note).toContain("did not add up to 100");
    const odd = normaliseShares({ home: 1, remote: 1, elsewhere: 1 }).shares;
    expect(odd.home + odd.remote + odd.elsewhere).toBe(100);
  });

  test("three zeros go back to the default", () => {
    expect(normaliseShares({ home: 0, remote: 0, elsewhere: 0 }).shares).toEqual(S);
  });
});

const PROFILE = { roles: ["data engineer"], skills: ["SQL"], years: 6, languages: ["English"], wishes: [], avoid: [] };
let n = 0;
function add(db: Database, cls: string, estimate = 0): number {
  n++;
  db.run("INSERT INTO postings (feed, feed_id, company, title, url, first_seen, last_seen, scope_class, prescore, text) VALUES ('f', ?, 'Acme', 'Data Engineer', ?, 'x', 'x', ?, 90, 't')", [`p${n}`, `https://jobs.example.test/${n}`, cls]);
  const id = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
  db.run("UPDATE postings SET estimate = ? WHERE id = ?", [estimate, id]);
  return id;
}

function seeded(home: string | null) {
  const db = openDb(":memory:");
  saveProfile(db, { ...(home ? { home } : {}), profile: PROFILE, scope: "anywhere" }, new Date("2026-01-05T09:00:00Z"));
  return db;
}

describe("picking by place", () => {
  test("groups by near home, the country, remote, the rest; best estimate first, newest on a tie", () => {
    const db = seeded("Prague, Czechia");
    // The first call stores the estimate signature; after it the estimates set by hand stay.
    pickByPlace(db, 4, S);
    const a = add(db, "near", 10);
    const b = add(db, "near", 70);
    const c = add(db, "near", 70);
    const d = add(db, "cz", 40);
    const e = add(db, "rok", 30);
    const f = add(db, "run", 80);
    const g = add(db, "eu", 20);
    const h = add(db, "world", 50);
    const all = pickByPlace(db, 20, S);
    expect(all.byPlace).toBe(true);
    expect(all.country).toBe("Czechia");
    expect(all.have).toEqual(have(3, 1, 2, 2));
    expect(all.ids).toEqual([c, b, a, d, f, e, h, g]);
    const few = pickByPlace(db, 4, S);
    // 2 near home, 1 remote, 1 elsewhere
    expect(few.taken).toEqual(have(2, 0, 1, 1));
    expect(few.ids).toEqual([c, b, f, h]);
    expect(haveLine(all.have, all.country)).toBe("3 near home, 1 in Czechia, 2 remote, 2 elsewhere");
    expect(takenLine(few.taken, few.country)).toBe("picked 2 near home, 1 remote, 1 elsewhere");
  });

  test("a posting that already has a score is not picked again", () => {
    const db = seeded("Prague, Czechia");
    pickByPlace(db, 1, S);
    const a = add(db, "near", 10);
    add(db, "near", 20);
    db.run("INSERT INTO matches (person, posting, score, verdict, state, profile_version, scored_at) SELECT 1, ?, 80, 'strong', 'new', profile_version, 'x' FROM people", [a]);
    expect(pickByPlace(db, 5, S).have.near).toBe(1);
  });

  test("a limit of 0 picks nothing", () => {
    const db = seeded("Prague, Czechia");
    add(db, "near", 10);
    expect(pickByPlace(db, 0, S).ids).toEqual([]);
  });

  test("without a home set the caller keeps picking by keywords", () => {
    const db = seeded(null);
    add(db, "near", 10);
    const r = pickByPlace(db, 5, S);
    expect(r.byPlace).toBe(false);
    expect(r.ids).toEqual([]);
  });
});

describe("the shares setting", () => {
  test("is stored with the run settings, and shares that do not sum to 100 are scaled and said", async () => {
    const db = seeded("Prague, Czechia");
    expect(settingsOf(db).shares).toEqual(S);
    const ok = saveSettings(db, { shares: { home: 60, remote: 30, elsewhere: 10 } });
    expect(ok.shares).toEqual({ home: 60, remote: 30, elsewhere: 10 });
    expect(ok.note).toBeUndefined();
    const scaled = saveSettings(db, { shares: { home: 30, remote: 30, elsewhere: 30 } });
    expect(scaled.shares.home + scaled.shares.remote + scaled.shares.elsewhere).toBe(100);
    expect(scaled.note).toContain("scaled");
    expect(() => saveSettings(db, { shares: { home: 101, remote: 0, elsewhere: 0 } })).toThrow("whole number from 0 to 100");
    expect(() => saveSettings(db, { shares: "x" })).toThrow();
    // A value left out stays.
    expect(saveSettings(db, { shares: { home: 100 } }).shares).toEqual(normaliseShares({ home: 100, remote: scaled.shares.remote, elsewhere: scaled.shares.elsewhere }).shares);
  });

  test("over the API: PUT answers with the settings and the note", async () => {
    const db = seeded("Prague, Czechia");
    const app = createApp(db, "/nonexistent", {});
    const put = async (body: unknown) => {
      const res = await app(new Request("http://x/api/run/settings", { method: "PUT", body: JSON.stringify(body) }));
      return { status: res.status, body: (await res.json()) as { settings: { shares: unknown }; note?: string } };
    };
    const r = await put({ shares: { home: 20, remote: 20, elsewhere: 20 } });
    expect(r.status).toBe(200);
    expect(r.body.settings.shares).toEqual({ home: 34, remote: 33, elsewhere: 33 });
    expect(r.body.note).toContain("did not add up to 100");
    expect((await put({ shares: { home: 50, remote: 25, elsewhere: 25 } })).body.note).toBeUndefined();
    expect((await put({ shares: { home: -1 } })).status).toBe(400);
  });
});
