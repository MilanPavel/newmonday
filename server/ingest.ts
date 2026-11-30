import { dataPath, openDb } from "./db.ts";
import { ADAPTERS } from "./feeds/adapters.ts";
import { createHttp } from "./feeds/http.ts";
import { ingest } from "./feeds/ingest.ts";
import { validatorStore } from "./feeds/store.ts";
import type { FeedId } from "./feeds/types.ts";

// bun server/ingest.ts [--companies N] [--feeds greenhouse,remotive] [--pages N] [--hourly]
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const companies = flag("companies");
const pages = flag("pages");
const feeds = flag("feeds")?.split(",").filter(Boolean) as FeedId[] | undefined;
for (const f of feeds ?? []) if (!ADAPTERS.some((a) => a.feed === f)) throw new Error(`unknown feed "${f}"; feeds are ${ADAPTERS.map((a) => a.feed).join(", ")}`);

const file = dataPath();
const db = openDb(file);
const started = Date.now();
const result = await ingest(db, {
  http: createHttp({ validators: validatorStore(db) }),
  maxCompanies: companies ? Number(companies) : undefined,
  maxPages: pages ? Number(pages) : undefined,
  only: feeds,
  kind: args.includes("--hourly") ? "hourly" : "full",
  log: (l) => console.error(l),
});

const open = (db.query("SELECT COUNT(*) AS n FROM postings WHERE closed_at IS NULL AND owner IS NULL").get() as { n: number }).n;
const area = (db.query("SELECT COUNT(*) AS n FROM postings WHERE closed_at IS NULL AND owner IS NULL AND scope_class IN ('near','rok')").get() as { n: number }).n;
const unread = (db.query("SELECT COUNT(DISTINCT j.value) AS n FROM postings p, json_each(p.unread) j WHERE p.closed_at IS NULL AND p.owner IS NULL").get() as { n: number }).n;
console.log(`run ${result.run} in ${Math.round((Date.now() - started) / 1000)} s, data ${file}, home ${result.person.place}${result.person.isDefault ? " (the default home)" : ""}`);
for (const f of result.feeds) console.log(`${f.feed.padEnd(16)} asked ${String(f.asked).padStart(3)}  answered ${String(f.answered).padStart(3)}  postings ${String(f.postings).padStart(6)}  new ${String(f.added).padStart(6)}  duplicates ${String(f.duplicates).padStart(4)}${f.error ? `  first error: ${f.error}` : ""}`);
console.log(`open postings ${open}, near or remote you can take ${area}, place strings not read ${unread}`);
db.close();
