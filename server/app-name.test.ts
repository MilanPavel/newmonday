import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

/** The app is spelled "newMonday" in every text a person reads. Paths, ids, file names and URLs keep the lower case. */
test("no text shown to the user spells the app in lower case", () => {
  const dirs = [join(import.meta.dir), join(import.meta.dir, "..", "web", "src")];
  const bad: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) {
        readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/^\s*(\/\*|\*|\/\/)/.test(line)) return;
          const code = line.replace(/[./~@-]newmonday|newmonday[.\-/]|"newmonday"|\/newmonday\b/g, "");
          if (/newmonday/.test(code)) bad.push(`${p}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  dirs.forEach(walk);
  expect(bad).toEqual([]);
});
