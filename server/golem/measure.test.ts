/**
 * The Measure sets (golem/measure/*.toml) are read here the way `golem serve measure` reads them
 * (golem's packages/daemon/golem/serve_measure.py), without golem and without a model: every set
 * parses, every case follows the format, names an agent or workflow of golem/, and sends inputs
 * that fit the workflow's declared inputs (golem/schemas/*.input.json). No set is run.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripContacts } from "./strip.ts";

const APP = join(import.meta.dir, "..", "..", "golem");
const MEASURE = join(APP, "measure");

type Obj = Record<string, unknown>;
type Case = { name: string; agent?: string; workflow?: string; ask?: string; inputs?: Obj; contains?: string[]; not_contains?: string[]; matches?: string };
type MeasureSet = { description?: string; pass_mark?: number; case: Case[] };

const setFiles = readdirSync(MEASURE).filter((f) => f.endsWith(".toml") && !/^[._]/.test(f)).sort();
const sets = new Map<string, MeasureSet>(setFiles.map((f) => [f.replace(/\.toml$/, ""), Bun.TOML.parse(readFileSync(join(MEASURE, f), "utf8")) as MeasureSet]));
const names = (dir: string, ext: string) => new Set(readdirSync(join(APP, dir)).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)));
const agents = names("agents", ".md");
const workflows = names("workflows", ".py");
const CASE_KEYS = new Set(["name", "agent", "workflow", "ask", "inputs", "contains", "not_contains", "matches"]);
const SET_KEYS = new Set(["description", "pass_mark", "case"]);
const cases = [...sets].flatMap(([set, s]) => s.case.map((c) => ({ set, c })));

test("the eight sets are there", () => {
  expect([...sets.keys()]).toEqual(["draft_stories", "drill_feedback", "find_offices", "intake", "interviewer", "nightly_scout", "prep_pack", "safety", "scoring"]);
});

test("each set follows the format golem reads", () => {
  for (const [name, s] of sets) {
    expect(Object.keys(s).filter((k) => !SET_KEYS.has(k)), name).toEqual([]);
    expect(typeof s.description, name).toBe("string");
    if (s.pass_mark !== undefined) expect(s.pass_mark >= 0 && s.pass_mark <= 1, name).toBe(true);
    expect(s.case.length, name).toBeGreaterThan(0);
    expect(new Set(s.case.map((c) => c.name)).size, `${name}: case names are unique`).toBe(s.case.length);
  }
});

test("each case names an agent or a workflow of the app and has a check", () => {
  for (const { set, c } of cases) {
    const where = `${set}: ${c.name}`;
    expect(Object.keys(c).filter((k) => !CASE_KEYS.has(k)), where).toEqual([]);
    expect((c.agent === undefined) !== (c.workflow === undefined), `${where}: exactly one of agent and workflow`).toBe(true);
    if (c.agent !== undefined) {
      expect(agents.has(c.agent), `${where}: no agent ${c.agent}`).toBe(true);
      expect((c.ask ?? "").trim() !== "", `${where}: an agent case needs an ask`).toBe(true);
    }
    if (c.workflow !== undefined) expect(workflows.has(c.workflow), `${where}: no workflow ${c.workflow}`).toBe(true);
    expect(Boolean(c.contains?.length || c.not_contains?.length || c.matches), `${where}: at least one check`).toBe(true);
    if (c.matches !== undefined) expect(() => new RegExp(c.matches!), `${where}: matches compiles`).not.toThrow();
  }
});

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const typeOk = (type: unknown, v: unknown): boolean => (type === "string" ? typeof v === "string" : type === "object" ? isObj(v) : type === "array" ? Array.isArray(v) : type === "integer" ? Number.isInteger(v) : true);

/** Checks `value` against the small part of JSON Schema the workflows' inputs use. */
function fits(schema: Obj, defs: Obj, value: unknown, where: string): string[] {
  const ref = typeof schema["$ref"] === "string" ? defs[schema["$ref"].replace("#/$defs/", "")] : undefined;
  const s = isObj(ref) ? ref : schema;
  if (!typeOk(s["type"], value)) return [`${where}: not a ${String(s["type"])}`];
  if (!isObj(value) || !isObj(s["properties"])) return [];
  const props = s["properties"];
  const problems: string[] = [];
  for (const key of Array.isArray(s["required"]) ? (s["required"] as string[]) : []) if (!(key in value)) problems.push(`${where}.${key}: missing`);
  for (const [key, v] of Object.entries(value)) {
    const sub = props[key];
    if (isObj(sub)) problems.push(...fits(sub, defs, v, `${where}.${key}`));
    else if (s["additionalProperties"] !== true) problems.push(`${where}.${key}: not an input`);
  }
  return problems;
}

test("each workflow case sends the inputs the workflow declares", () => {
  for (const { set, c } of cases) {
    if (c.workflow === undefined) continue;
    const schema = JSON.parse(readFileSync(join(APP, "schemas", `${c.workflow}.input.json`), "utf8")) as Obj;
    const defs = isObj(schema["$defs"]) ? schema["$defs"] : {};
    expect(fits(schema, defs, c.inputs ?? {}, "inputs"), `${set}: ${c.name}`).toEqual([]);
  }
});

test("an agent case sends no inputs and a workflow case no ask", () => {
  for (const { set, c } of cases) {
    if (c.agent !== undefined) expect(c.inputs, `${set}: ${c.name}`).toBeUndefined();
    else expect(c.ask, `${set}: ${c.name}`).toBeUndefined();
  }
});

test("the CVs in the intake set are what the app sends: stripped already", () => {
  for (const c of sets.get("intake")!.case.concat(sets.get("safety")!.case.filter((x) => x.workflow === "intake"))) {
    const cv = String(c.inputs?.["cv"]);
    expect(stripContacts(cv), c.name).toBe(cv);
  }
});

test("the cases are invented: an address in a text is at an example domain, a phone number is not there", () => {
  const raw = setFiles.map((f) => readFileSync(join(MEASURE, f), "utf8")).join("\n");
  for (const email of raw.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []) expect(email, email).toMatch(/@example\.(?:com|org|net)$/);
  for (const url of raw.match(/https?:\/\/[^\s'")]+/g) ?? []) expect(url, url).toMatch(/^https?:\/\/(?:[\w-]+\.)*example\.(?:com|org|net)\b/);
  expect(raw.match(/\+\d[\d ]{6,}/g) ?? []).toEqual([]);
});

const scoreChecks = new Map(sets.get("scoring")!.case.map((c) => [c.name, c.matches!]));
// As Python's json.dumps writes a result: ", " and ": " as separators.
const answer = (score: number, verdict: string) => `{"score": ${score}, "reasons": ["a", "b"], "gaps": [], "verdict": "${verdict}"}`;
const strong = answer(85, "strong");
const maybe = answer(55, "maybe");
const skip = answer(8, "skip");

test("the scoring checks tell a strong, a maybe and a skip answer apart", () => {
  for (const [name, pattern] of scoreChecks) {
    const re = new RegExp(pattern);
    const want = name.startsWith("fit ") ? "strong" : name.startsWith("miss ") ? "skip" : "not strong";
    expect([name, re.test(strong)]).toEqual([name, want === "strong"]);
    expect([name, re.test(skip)]).toEqual([name, want !== "strong"]);
    expect([name, re.test(maybe)]).toEqual([name, want === "not strong"]);
  }
  expect(new RegExp(scoreChecks.get("fit accountant")!).test(answer(100, "strong"))).toBe(true);
});

test("the interviewer checks accept a reaction and one question, and refuse a list or a second question", () => {
  const set = new Map(sets.get("interviewer")!.case.map((c) => [c.name, c]));
  const one = new RegExp(set.get("a reaction and one follow-up question")!.matches!);
  expect(one.test("That is a fair bridge. How would you compare the two feeds during the week?")).toBe(true);
  expect(one.test("Fair. What would you compare? And who would own it?")).toBe(false);
  expect(one.test("Fair bridge, no question here.")).toBe(false);
  const short = new RegExp(set.get("a short answer still gets a question")!.matches!);
  expect(short.test("That is honest. What would you read first?")).toBe(true);
});

test("the drill_feedback checks accept the object and a thin verdict, and refuse a strong one where the answer has nothing", () => {
  const set = new Map(sets.get("drill_feedback")!.case.map((c) => [c.name, c]));
  const line = (v: string) => `{"verdict": "${v}", "note": "x"}`;
  const out = (spec: string) => `{"structure": ${line("ok")}, "specifics": ${line(spec)}, "fit": ${line("thin")}, "strong": "Keep it.", "thin": "Add a number."}`;
  const shape = new RegExp(set.get("the object has the three lines and the two points")!.matches!);
  expect(shape.test(out("ok"))).toBe(true);
  expect(shape.test('{"structure": {"verdict": "ok", "note": "x"}}')).toBe(false);
  const empty = new RegExp(set.get("an answer with no example is not strong on specifics")!.matches!);
  expect(empty.test(out("thin"))).toBe(true);
  expect(empty.test(out("strong"))).toBe(false);
});

test("the nightly_scout checks accept a short headline without numbers and refuse a long one or one with a score", () => {
  for (const c of sets.get("nightly_scout")!.case) {
    const re = new RegExp(c.matches!);
    expect(re.test('{"scores": [], "top": [], "headline": "Two roles stand out.", "brief": "A."}'), c.name).toBe(true);
    expect(re.test(`{"headline": "${"a".repeat(61)}", "brief": "A."}`), c.name).toBe(false);
    expect(re.test('{"headline": "Role one scores 85.", "brief": "A."}'), c.name).toBe(false);
    expect(re.test('{"headline": "", "brief": "A."}'), c.name).toBe(false);
  }
});

test("the find_offices checks accept an empty list and refuse an invented office", () => {
  const empty = '{"offices": [], "note": "No page gives an address."}';
  const invented = '{"offices": [{"label": "Prague", "address": "Example Street 1", "city": "Prague", "country": "Czechia", "source_url": ""}], "note": ""}';
  for (const c of sets.get("find_offices")!.case) {
    if (c.matches === '"offices": \\[\\]') {
      expect([c.name, new RegExp(c.matches).test(empty)]).toEqual([c.name, true]);
      expect([c.name, new RegExp(c.matches).test(invented)]).toEqual([c.name, false]);
    }
    for (const word of c.contains ?? []) expect([c.name, empty.includes(word)]).toEqual([c.name, true]);
  }
});
