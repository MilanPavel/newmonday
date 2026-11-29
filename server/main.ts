import { join, resolve } from "node:path";
import { createApp } from "./app.ts";
import { dataPath, openDb } from "./db.ts";
import { createHttp } from "./feeds/http.ts";
import { validatorStore } from "./feeds/store.ts";

const port = Number(process.env["NEWMONDAY_PORT"] ?? 4747);
const file = dataPath();
const db = openDb(file);
const webDir = resolve(import.meta.dir, "..", "web", "dist");

const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: createApp(db, webDir, { http: createHttp({ validators: validatorStore(db) }) }) });
console.log(`newmonday: http://${server.hostname}:${server.port}  data: ${file}  page: ${join(webDir, "index.html")}`);
