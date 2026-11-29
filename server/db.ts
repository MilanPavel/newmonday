import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { migrate } from "./migrations.ts";

export function dataPath(env: Record<string, string | undefined> = process.env): string {
  return env["NEWMONDAY_DATA"] || join(homedir(), ".newmonday", "newmonday.db");
}

/** Open (and create) the database file, then migrate it. ":memory:" works too. */
export function openDb(path: string = dataPath()): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}
