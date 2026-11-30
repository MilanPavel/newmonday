/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/* The "run by golem" badge must be on top of every page and state: no layer may be above it, or the drawer hides it again (B.108). */
const dir = `${process.cwd()}/web/src`;
const all = readdirSync(dir).filter((f) => f.endsWith(".css")).map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");

const root = (name: string): number => Number(new RegExp(`${name}:\\s*(-?\\d+)(?:px)?\\s*;`).exec(all)?.[1] ?? NaN);

describe("the golem badge's layer", () => {
  test("it takes its z-index from --gb-z and that is above every z-index in every stylesheet", () => {
    const rule = /^\.gbadge\s*\{[^}]*\}/m.exec(all)?.[0] ?? "";
    expect(rule).toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/z-index:\s*var\(--gb-z\)/);
    const z = root("--gb-z");
    expect(z).toBeGreaterThan(0);
    const others = [...all.matchAll(/z-index:\s*(-?\d+)\s*;/g)].map((m) => Number(m[1]));
    expect(others.length).toBeGreaterThan(10);
    expect(Math.max(...others)).toBeLessThan(z);
  });

  test("no stylesheet sets a z-index from a variable or in a way this check cannot read above the badge", () => {
    const odd = [...all.matchAll(/z-index:\s*([^;]+);/g)].map((m) => m[1]!.trim()).filter((v) => !/^-?\d+$/.test(v) && v !== "var(--gb-z)");
    expect(odd).toEqual([]);
  });

  test("the panes that end at the bottom right keep --gb-clear of room under their last control", () => {
    expect(root("--gb-clear")).toBeGreaterThanOrEqual(56);
    expect(all).toMatch(/\.t-drawer \.t-db\s*\{[^}]*padding-bottom:\s*calc\(var\(--gb-clear\)/);
    expect(all).toMatch(/\.t-split\.l-list \.t-rows > ul\s*\{[^}]*padding-bottom:\s*var\(--gb-clear\)/);
    expect(all).toMatch(/\.maplibregl-ctrl-bottom-right\s*\{[^}]*bottom:\s*var\(--gb-clear\)/);
  });
});
