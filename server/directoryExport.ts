// mcp.ts first: it and profile.ts import each other, and only this order loads.
import "./mcp.ts";
import { resolve } from "node:path";
import { dataPath, openDb } from "./db.ts";
import { DIRECTORY_DIR, exportDirectory } from "./directory.ts";

// bun run directory:export [dir]   reads the database NEWMONDAY_DATA names and writes data/companies/*.jsonl (or `dir`).
// Only public company facts are written; nothing about a person. Read the diff before it is committed.
const file = dataPath();
const dir = process.argv[2] ? resolve(process.argv[2]) : DIRECTORY_DIR;
const db = openDb(file);
const r = exportDirectory(db, dir);
db.close();
console.log(`directory: ${r.companies} companies, ${r.offices} offices from ${file} into ${dir} (${r.written.length} files written, ${r.removed.length} removed)`);
