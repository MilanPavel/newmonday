import type { Database } from "bun:sqlite";

/** Numbered migrations. Append only: a shipped migration never changes. */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
CREATE TABLE people (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  home_place TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'near',
  profile TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE postings (
  id INTEGER PRIMARY KEY,
  feed TEXT NOT NULL,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  posted_at TEXT,
  place_label TEXT NOT NULL DEFAULT '',
  scope_class TEXT NOT NULL DEFAULT 'unk',
  raw TEXT NOT NULL DEFAULT '{}',
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  UNIQUE (feed, url)
);
CREATE TABLE matches (
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  prescore REAL,
  score REAL,
  reasons TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'new',
  PRIMARY KEY (person, posting)
);
CREATE TABLE applications (
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  stage TEXT NOT NULL DEFAULT 'draft',
  documents TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (person, posting)
);
CREATE TABLE runs (
  golem_run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  person INTEGER REFERENCES people(id),
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
`,
  },
];

/** Run the migrations the file has not seen. A second call changes nothing. */
export function migrate(db: Database): number[] {
  db.run("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set(db.query("SELECT id FROM schema_migrations").all().map((r) => (r as { id: number }).id));
  const ran: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      db.run(m.sql);
      db.query("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(m.id, new Date().toISOString());
    })();
    ran.push(m.id);
  }
  return ran;
}
