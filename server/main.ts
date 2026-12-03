import { join, resolve } from "node:path";
import { createApp } from "./app.ts";
import { dataPath, openDb } from "./db.ts";
import { createHttp } from "./feeds/http.ts";
import { nominatim } from "./geocode.ts";
import { validatorStore } from "./feeds/store.ts";
import { loadDirectory } from "./directory.ts";
import { attachStoredOffices } from "./offices.ts";
import { type GolemHub, lazyHub, offHub, socketHub } from "./golem/hub.ts";
import { chooseGolem, openRuns, personUser } from "./golem/select.ts";
import { connectRuns } from "./golem/socket.ts";
import { resolveSocketPath } from "@golem/client/node";
import { tilesPathFor } from "./map.ts";
import { PERSON } from "./profile.ts";
import { LogoFetcher } from "./logos.ts";
import { RemoteReader } from "./remote.ts";

const port = Number(process.env["NEWMONDAY_PORT"] ?? 4747);
const file = dataPath();
const db = openDb(file);
// The company directory that comes with the app: new or changed lines are added (offices as source "shipped"), a bad line is only reported.
try {
  const dir = loadDirectory(db, process.env["NEWMONDAY_DIRECTORY"] || undefined);
  if (dir.companies || dir.skipped.length) console.log(`directory: ${dir.companies} companies loaded, ${dir.skipped.length} lines skipped${dir.skipped.slice(0, 5).map((s) => `\n  ${s.file}:${s.line} ${s.reason}`).join("")}`);
} catch (e) {
  console.error(`directory: not loaded (${e instanceof Error ? e.message : String(e)})`);
}
// The offices stored before are attached to their postings once more, by place (no model, no geocoder; safe to run twice).
attachStoredOffices(db, new Date());
const webDir = resolve(import.meta.dir, "..", "web", "dist");

// The app runs without golem, and a page then says plainly that golem is not reachable.
// NEWMONDAY_GOLEM=off: no connection at all (a development or screenshot server). Over HTTP golem is opened on first use.
// Over the socket the server tries in the background (no daemon yet is fine) and connects when the daemon is there.
function openGolem(): GolemHub & { start?: () => void } {
  if (process.env["NEWMONDAY_GOLEM"]?.trim().toLowerCase() === "off") return offHub();
  try {
    if (chooseGolem(process.env).mode === "socket") {
      const socketPath = resolveSocketPath();
      return socketHub({ socketPath, connect: () => connectRuns({ socketPath }) });
    }
  } catch {
    // A bad GOLEM_URL or a missing key: the lazy hub says so on each use.
  }
  return lazyHub(() => openRuns(process.env, personUser(PERSON)));
}
const golem = openGolem();
golem.start?.();
// idleTimeout: a run's events stay open while a model thinks.
const person = Number(process.env["NEWMONDAY_PERSON"]);
const app = createApp(db, webDir, { ...(Number.isInteger(person) && person > 0 ? { person } : {}), http: createHttp({ validators: validatorStore(db) }), resolveFetch: fetch, golem, geocoder: nominatim(), tilesFile: tilesPathFor(file), ...(process.env["NEWMONDAY_OVERPASS_URL"] ? { overpassUrl: process.env["NEWMONDAY_OVERPASS_URL"] } : {}) });
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 120, fetch: app });
// The night shift and the hourly read: the timers start here, never in createApp, so a test never has one running.
app.night.start();
app.hourly.start();
// Company logos: one slow fetch at a time, only for companies with an address or a score.
const logos = new LogoFetcher({ db });
logos.start();
// Places in the background: a minute after the server is up. NEWMONDAY_PLACES_BACKGROUND=off keeps it from ever starting (a development or screenshot server).
if (process.env["NEWMONDAY_PLACES_BACKGROUND"]?.trim().toLowerCase() !== "off") app.background.start();
// Candidate employers resolved in the background (22.29.2): the same minute, the same kind of switch.
if (process.env["NEWMONDAY_EMPLOYERS_BACKGROUND"]?.trim().toLowerCase() !== "off") app.employers.start();
// The remote facts of the stored postings, read once in small batches so the server answers meanwhile; new postings are picked up every ten minutes.
const remoteReader = new RemoteReader({ db, now: () => new Date(), everyMs: 10 * 60_000 });
remoteReader.start();
let closing = false;
const close = (): void => {
  if (closing) return;
  closing = true;
  app.night.stop();
  app.hourly.stop();
  logos.stop();
  remoteReader.stop();
  void app.background.stop();
  void app.employers.stop();
  void server.stop().then(() => {
    db.close();
    process.exit(0);
  });
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
console.log(`newMonday: http://${server.hostname}:${server.port}  data: ${file}  page: ${join(webDir, "index.html")}`);
