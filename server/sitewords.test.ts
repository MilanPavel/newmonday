import { expect, test } from "bun:test";
import { Activity, trackSearch } from "./activity.ts";
import { openDb } from "./db.ts";
import { emptyRun, golemRefused, MCP_SITES } from "./mcp.ts";
import { capNote, causeOf, plainFailure, siteTrouble, tagged } from "./notes.ts";
import { siteNotes, siteProblems, sitesStatus } from "./night.ts";

const [a, b] = MCP_SITES;
const capped = { ...emptyRun(b!, "skipped", "today's cap of 6 searches on this site is reached"), capped: true };
const off = emptyRun(b!, "skipped", "switched off on Sources");

test("an unknown tool or golem's own 'not connected' text is a site server that is not connected", () => {
  const raw = "sj search 1: unknown tool 'mcp__startupjobs__search_offers'; the tools are read_file, list_dir, glob, ... and 60 more";
  expect(siteTrouble({ site: "startupjobs", name: "StartupJobs.cz", reason: raw })).toEqual({
    text: "StartupJobs.cz: golem is not connected to this site's server right now.",
    action: "golem reconnects by itself; search again in a minute. If it stays, open golem → Settings → MCP servers and check 'startupjobs'",
    details: raw,
    cause: "sites/not-connected",
    subject: "StartupJobs.cz",
  });
  const own = siteTrouble({ site: "hitprace", name: "Hitprace.cz", reason: "MCP server 'hp-jobs' is not connected: process exited" });
  expect(own.text).toBe("Hitprace.cz: golem is not connected to this site's server right now.");
  expect(own.action).toContain("check 'hp-jobs'");
  expect(golemRefused("MCP server 'x' is not connected: down")).toBe(true);
  expect(plainFailure("MCP server 'x' is not connected: down")).toBe("golem is not connected to the server");
});

test("a rate limit is the site asking to slow down", () => {
  for (const raw of ["hp search 1: HTTP 429", "Too Many Requests", "rate limit exceeded"]) {
    expect(siteTrouble({ site: "hitprace", name: "Hitprace.cz", reason: raw })).toEqual({ text: "Hitprace.cz asked to slow down.", action: "nothing; it is tried again next run", details: raw, cause: "sites/slow-down", subject: "Hitprace.cz", fixes: "run" });
  }
  expect(siteTrouble({ site: "hitprace", name: "Hitprace.cz", reason: "503 from the site" }).text).toBe("Hitprace.cz: something went wrong.");
});

test("a reached cap is a neutral note, never a problem", () => {
  expect(capNote("Hitprace.cz", 6)).toBe("Hitprace.cz: today's 6 searches are used; the next ones run tomorrow. The limit is in the settings below.");
  expect(siteNotes([emptyRun(a!, "done"), capped], 6)).toEqual([capNote(b!.name, 6)]);
  expect(siteProblems([emptyRun(a!, "done"), capped])).toEqual([]);
});

test("the stage fails only when every site that is on failed; a cap alone never fails it", () => {
  const bad = emptyRun(a!, "failed", "unknown tool x");
  expect(sitesStatus([bad, capped])).toBe("done");
  expect(sitesStatus([bad, emptyRun(b!, "failed", "503")])).toBe("failed");
  expect(sitesStatus([bad, off])).toBe("failed");
  expect(sitesStatus([emptyRun(a!, "done"), bad])).toBe("done");
  expect(sitesStatus([capped, { ...capped, site: a!.id }])).toBe("skipped");
});

test("'Search more sources' at the cap says the cap sentence, not 'no site was searched', and is not failed", async () => {
  const db = openDb(":memory:");
  const activity = new Activity(db, () => new Date("2026-01-05T10:00:00Z"));
  const sites = [{ name: "Hitprace.cz", status: "skipped", found: 0, added: 0, capped: true }];
  trackSearch(activity, { async *watch() {}, done: async () => ({ sites }) }, 6);
  await new Promise((r) => setTimeout(r, 20));
  const job = activity.jobs(1)[0]!;
  expect(job.status).toBe("done");
  expect(job.result).toBe("Hitprace.cz: today's 6 searches are used; the next ones run tomorrow. The limit is in the settings below.");
});

test("every site that failed the same way has the same cause key, so Health can show one problem; a person must fix only some causes", () => {
  const raws = ["unknown tool 'mcp__startupjobs__search_offers'", "MCP server 'hp-jobs' is not connected: process exited", "tool search_jobs not found"];
  const keys = raws.map((raw, i) => siteTrouble({ site: `s${i}`, name: `Site ${i}`, reason: raw }).cause);
  expect(new Set(keys)).toEqual(new Set(["sites/not-connected"]));
  expect(siteTrouble({ site: "x", name: "X", reason: "unknown tool x" }).fixes).toBeUndefined();
  expect(siteTrouble({ site: "x", name: "X", reason: "503 from the site" })).toMatchObject({ cause: "sites/other", fixes: "run" });
});

test("causeOf reads the raw text, never the display words; tagged says who retries", () => {
  expect(causeOf("ECONNREFUSED /tmp/golem.sock")).toBe("golem-down");
  expect(causeOf("timed out after 30 seconds")).toBe("timeout");
  expect(causeOf("something odd")).toBe("other");
  expect(tagged("places", "timeout", "Reddit", true)).toEqual({ cause: "places/timeout", subject: "Reddit", fixes: "background" });
  expect(tagged("score", "golem-down")).toEqual({ cause: "score/golem-down" });
  expect(tagged("sites", "no-profile", "Site A")).toEqual({ cause: "sites/no-profile", subject: "Site A" });
});
