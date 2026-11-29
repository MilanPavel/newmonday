import { join, resolve } from "node:path";
import { createApp } from "./app.ts";
import { dataPath, openDb } from "./db.ts";
import { createHttp } from "./feeds/http.ts";
import { validatorStore } from "./feeds/store.ts";
import { lazyHub } from "./golem/hub.ts";
import { openRuns, personUser } from "./golem/select.ts";
import { PERSON } from "./profile.ts";

const port = Number(process.env["NEWMONDAY_PORT"] ?? 4747);
const file = dataPath();
const db = openDb(file);
const webDir = resolve(import.meta.dir, "..", "web", "dist");

// golem is opened on first use: the app runs without it, and an intake then says plainly that golem is not there.
const golem = lazyHub(() => openRuns(process.env, personUser(PERSON)));
// idleTimeout: a run's events stay open while a model thinks.
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 120, fetch: createApp(db, webDir, { http: createHttp({ validators: validatorStore(db) }), golem }) });
console.log(`newmonday: http://${server.hostname}:${server.port}  data: ${file}  page: ${join(webDir, "index.html")}`);
