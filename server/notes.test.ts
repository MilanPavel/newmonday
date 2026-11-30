import { expect, test } from "bun:test";
import { cleanHeadline, firstSentence, madeHeadline, plainReason, shortNote, siteShort } from "./notes.ts";
import { emptyRun, MCP_SITES } from "./mcp.ts";

test("the first sentence, on one line, cut at a word when it is longer than the limit", () => {
  expect(firstSentence("Three feeds answered.  Two did not.")).toBe("Three feeds answered.");
  expect(firstSentence("StartupJobs.cz: failed, no answer")).toBe("StartupJobs.cz: failed, no answer");
  expect(firstSentence("a\nb\nc")).toBe("a b c");
  const cut = firstSentence(`${"word ".repeat(60)}end.`);
  expect(cut.length).toBeLessThanOrEqual(160);
  expect(cut.endsWith("…")).toBe(true);
  expect(cut).not.toContain("  ");
  expect(firstSentence("")).toBe("");
});

test("known golem errors are said in plain words, an unknown one by its first sentence", () => {
  expect(plainReason('unknown tool "x"; available tools: a, b, c')).toBe("golem does not have this site's tools (check the MCP servers in golem)");
  expect(plainReason("the call was denied by policy")).toBe("golem did not allow the call");
  expect(plainReason("Hitprace.cz did not answer within 1 seconds")).toBe("no answer in time");
  expect(plainReason("request timed out")).toBe("no answer in time");
  expect(plainReason("503 from the site. Retry later.")).toBe("503 from the site.");
});

test("a site in a few words, and the job-site step as one line per site", () => {
  const [a, b] = MCP_SITES;
  const failed = { ...emptyRun(a!, "failed", "unknown tool x; available tools: y") };
  const done = { ...emptyRun(b!, "done"), added: 2 };
  expect(siteShort(failed)).toBe(`${a!.name}: golem does not have this site's tools (check the MCP servers in golem)`);
  expect(siteShort(done)).toBe(`${b!.name}: 2 new finds`);
  expect(shortNote("mcp", "raw", [failed, done])).toBe(`${siteShort(failed)}; ${siteShort(done)}`);
  expect(shortNote("mcp", "Only the note. More.", [])).toBe("Only the note.");
  expect(shortNote("ingest", "9 of 9 feeds answered. Next.", [failed])).toBe("9 of 9 feeds answered.");
});

test("a headline is kept only when it is short, one line and has no score", () => {
  expect(cleanHeadline("  Three roles stand out. ")).toBe("Three roles stand out.");
  expect(cleanHeadline("x".repeat(60))).toBe("x".repeat(60));
  for (const bad of ["x".repeat(61), "", "a\nb", "Role one scores 85.", "85/100 for Harbor", "A 90% fit", null, 4]) expect(cleanHeadline(bad), String(bad)).toBe("");
});

test("the headline the code makes", () => {
  expect(madeHeadline(0)).toBe("Nothing stood out last night.");
  expect(madeHeadline(1)).toBe("One role stands out.");
  expect(madeHeadline(3)).toBe("Three roles stand out.");
  expect(madeHeadline(12)).toBe("12 roles stand out.");
});
