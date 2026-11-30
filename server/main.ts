import { join, resolve } from "node:path";
import { createApp } from "./app.ts";
import { dataPath, openDb } from "./db.ts";
import { createHttp } from "./feeds/http.ts";
import { nominatim } from "./geocode.ts";
import { validatorStore } from "./feeds/store.ts";
import { attachStoredOffices } from "./offices.ts";
import { lazyHub } from "./golem/hub.ts";
import { openRuns, personUser } from "./golem/select.ts";
import { tilesPathFor } from "./map.ts";
import { PERSON } from "./profile.ts";

const port = Number(process.env["NEWMONDAY_PORT"] ?? 4747);
const file = dataPath();
const db = openDb(file);
// The offices stored before are attached to their postings once more, by place (no model, no geocoder; safe to run twice).
attachStoredOffices(db, new Date());
const webDir = resolve(import.meta.dir, "..", "web", "dist");

// golem is opened on first use: the app runs without it, and an intake then says plainly that golem is not there.
const golem = lazyHub(() => openRuns(process.env, personUser(PERSON)));
// idleTimeout: a run's events stay open while a model thinks.
const app = createApp(db, webDir, { http: createHttp({ validators: validatorStore(db) }), golem, geocoder: nominatim(), tilesFile: tilesPathFor(file) });
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 120, fetch: app });
// The night shift and the hourly read: the timers start here, never in createApp, so a test never has one running.
app.night.start();
app.hourly.start();
let closing = false;
const close = (): void => {
  if (closing) return;
  closing = true;
  app.night.stop();
  app.hourly.stop();
  void server.stop().then(() => {
    db.close();
    process.exit(0);
  });
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
console.log(`newMonday: http://${server.hostname}:${server.port}  data: ${file}  page: ${join(webDir, "index.html")}`);
