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
  {
    id: 2,
    sql: `
ALTER TABLE postings ADD COLUMN feed_id TEXT;
ALTER TABLE postings ADD COLUMN source TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN place_raw TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN places TEXT NOT NULL DEFAULT '[]';
ALTER TABLE postings ADD COLUMN remote INTEGER;
ALTER TABLE postings ADD COLUMN scope_hint TEXT NOT NULL DEFAULT '[]';
ALTER TABLE postings ADD COLUMN cc_hint TEXT;
ALTER TABLE postings ADD COLUMN unread TEXT NOT NULL DEFAULT '[]';
ALTER TABLE postings ADD COLUMN prescore INTEGER NOT NULL DEFAULT 0;
ALTER TABLE postings ADD COLUMN dedup_key TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN last_run INTEGER NOT NULL DEFAULT 0;
ALTER TABLE postings ADD COLUMN closed_at TEXT;
CREATE UNIQUE INDEX postings_feed_id ON postings(feed, feed_id) WHERE feed_id IS NOT NULL;
CREATE INDEX postings_dedup ON postings(dedup_key);
CREATE INDEX postings_scope ON postings(closed_at, scope_class, prescore);
CREATE TABLE companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  feed TEXT NOT NULL,
  slug TEXT NOT NULL,
  last_ok TEXT,
  last_error TEXT,
  UNIQUE (feed, slug)
);
CREATE TABLE ingest_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE feed_runs (
  run INTEGER NOT NULL REFERENCES ingest_runs(id),
  feed TEXT NOT NULL,
  asked INTEGER NOT NULL DEFAULT 0,
  answered INTEGER NOT NULL DEFAULT 0,
  postings INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (run, feed)
);
CREATE TABLE http_cache (
  url TEXT PRIMARY KEY,
  etag TEXT,
  last_modified TEXT
);
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    id: 3,
    sql: `
CREATE TABLE applications_new (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  stage TEXT NOT NULL DEFAULT 'saved',
  position INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  next_step TEXT NOT NULL DEFAULT '',
  next_date TEXT,
  documents TEXT NOT NULL DEFAULT '{}',
  stage_since TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (person, posting)
);
INSERT INTO applications_new (person, posting, stage, position, documents, stage_since, created_at, updated_at)
SELECT person, posting, stage, ROW_NUMBER() OVER (PARTITION BY stage ORDER BY updated_at, posting) - 1, documents, updated_at, updated_at, updated_at
FROM (
  SELECT person, posting, documents, updated_at,
    CASE WHEN stage = 'draft' THEN 'drafting' WHEN stage IN ('saved','drafting','applied','interview','offer','closed') THEN stage ELSE 'saved' END AS stage
  FROM applications
);
DROP TABLE applications;
ALTER TABLE applications_new RENAME TO applications;
CREATE INDEX applications_board ON applications(person, stage, position);
CREATE TABLE application_history (
  id INTEGER PRIMARY KEY,
  application INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_stage TEXT,
  to_stage TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX application_history_app ON application_history(application, id);
`,
  },
  {
    id: 4,
    sql: `
ALTER TABLE people ADD COLUMN radius_km INTEGER NOT NULL DEFAULT 30;
ALTER TABLE people ADD COLUMN cv TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN cv_name TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN wishes TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN confirmed_at TEXT;
ALTER TABLE runs ADD COLUMN cost REAL;
ALTER TABLE runs ADD COLUMN error TEXT;
ALTER TABLE runs ADD COLUMN result TEXT;
`,
  },
  {
    id: 5,
    sql: `
ALTER TABLE postings ADD COLUMN text TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN text_from TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 0;
DROP TABLE matches;
CREATE TABLE matches (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  score INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  gaps TEXT NOT NULL DEFAULT '[]',
  profile_version INTEGER NOT NULL,
  had_text INTEGER NOT NULL DEFAULT 0,
  run TEXT,
  scored_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new',
  UNIQUE (person, posting)
);
CREATE INDEX matches_list ON matches(person, state, score);
`,
  },
  {
    id: 6,
    sql: `
CREATE TABLE preparations (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  run TEXT NOT NULL UNIQUE,
  questions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  error TEXT,
  interrupt TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  research TEXT NOT NULL DEFAULT '',
  draft TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX preparations_posting ON preparations(posting, id);
CREATE UNIQUE INDEX preparations_open ON preparations(posting) WHERE status IN ('running', 'waiting');
`,
  },
  {
    id: 7,
    sql: `
ALTER TABLE people ADD COLUMN night_budget INTEGER NOT NULL DEFAULT 20;
ALTER TABLE people ADD COLUMN night_hour INTEGER NOT NULL DEFAULT 2;
CREATE TABLE nights (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  feeds INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  picked INTEGER NOT NULL DEFAULT 0,
  scored INTEGER NOT NULL DEFAULT 0,
  cost REAL,
  run TEXT,
  brief TEXT NOT NULL DEFAULT '',
  top TEXT NOT NULL DEFAULT '[]',
  error TEXT
);
CREATE INDEX nights_started ON nights(person, started_at);
`,
  },
  {
    id: 8,
    sql: `
CREATE TABLE rehearsals (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  status TEXT NOT NULL DEFAULT 'open',
  briefing TEXT NOT NULL,
  summary TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX rehearsals_posting ON rehearsals(posting, id);
CREATE TABLE rehearsal_messages (
  id INTEGER PRIMARY KEY,
  rehearsal INTEGER NOT NULL REFERENCES rehearsals(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  stopped INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX rehearsal_messages_rehearsal ON rehearsal_messages(rehearsal, id);
`,
  },
  {
    id: 9,
    sql: `
ALTER TABLE postings ADD COLUMN missed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingest_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'full';
ALTER TABLE feed_runs ADD COLUMN unchanged INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 10,
    sql: `
-- Finds of a person's own search of job sites (feed "mcp:<site>") carry an owner; feed postings keep it NULL and stay shared.
ALTER TABLE postings ADD COLUMN owner INTEGER REFERENCES people(id);
CREATE INDEX postings_owner ON postings(owner) WHERE owner IS NOT NULL;
-- The second source of an ad a person's search found that a feed (or another site) holds already. Per person: no one else sees it.
CREATE TABLE posting_sources (
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (person, posting, source)
);
ALTER TABLE people ADD COLUMN mcp_searches INTEGER NOT NULL DEFAULT 6;
CREATE TABLE mcp_sites (
  person INTEGER NOT NULL REFERENCES people(id),
  site TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (person, site)
);
-- One row per site and search run (a night's, or "Search more sources"); the day's searches are summed from it for the cap.
CREATE TABLE mcp_runs (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  site TEXT NOT NULL,
  day TEXT NOT NULL,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  searches INTEGER NOT NULL DEFAULT 0,
  found INTEGER NOT NULL DEFAULT 0,
  stored INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX mcp_runs_day ON mcp_runs(person, site, day);
ALTER TABLE nights ADD COLUMN mcp TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 11,
    sql: `
-- Sources, the whole pipeline (22.23.5). A feed's read now keeps what it closed, its requests and retries, how long it took and whether a page cap cut it.
-- (How many answers were "not modified" is feed_runs.unchanged since migration 9.)
ALTER TABLE feed_runs ADD COLUMN closed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_runs ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_runs ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_runs ADD COLUMN took_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_runs ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0;
-- What each earlier read closed is known from the ads' own closing time.
UPDATE feed_runs SET closed = (
  SELECT COUNT(*) FROM postings p JOIN ingest_runs r ON r.id = feed_runs.run
  WHERE p.feed = feed_runs.feed AND p.closed_at >= r.started_at AND p.closed_at <= COALESCE(r.finished_at, '9999')
);
CREATE INDEX feed_runs_feed ON feed_runs(feed, run);
-- One row per followed company and read: when it last answered, and what went wrong when it did not.
CREATE TABLE company_runs (
  run INTEGER NOT NULL REFERENCES ingest_runs(id),
  feed TEXT NOT NULL,
  source TEXT NOT NULL,
  at TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  not_modified INTEGER NOT NULL DEFAULT 0,
  postings INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  took_ms INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (run, feed, source)
);
CREATE INDEX company_runs_source ON company_runs(feed, source, run);
-- Which reader step decided a posting's place: "feed" (its own fields), "gazetteer", "remote" (the wording) or "none". Empty until the posting is classified; the next start classifies every posting again.
ALTER TABLE postings ADD COLUMN place_step TEXT NOT NULL DEFAULT '';
DELETE FROM meta WHERE key = 'home';
-- "Ads first seen / closed since the last night" per feed (fresh.ts), without a scan of the table for each of the feeds.
CREATE INDEX postings_feed_seen ON postings(feed, first_seen);
CREATE INDEX postings_feed_closed ON postings(feed, closed_at) WHERE closed_at IS NOT NULL;
-- The copy of an ad that was dropped because another feed held it: kept so the posting can say where else it was.
CREATE TABLE posting_dupes (
  posting INTEGER NOT NULL REFERENCES postings(id) ON DELETE CASCADE,
  feed TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  url TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (posting, feed, feed_id)
);
`,
  },
  {
    id: 12,
    sql: `
-- Places for the map (22.23.3). A posting is placed by the most exact place known: an address in the posting ("address"), the company's office in the posting's city ("office"), or only its city ("city", no point of its own). Empty: nothing to place.
-- place_address is the street address the feed gave or the place text holds; place_step (migration 11) is something else: which reader step read the place.
ALTER TABLE postings ADD COLUMN lat REAL;
ALTER TABLE postings ADD COLUMN lon REAL;
ALTER TABLE postings ADD COLUMN place_how TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN place_address TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN office_id INTEGER;
-- The offices of a company, read once from its public pages by golem's find_offices. company_key is the company's name folded (norm), city_key its city as the gazetteer names it, folded.
CREATE TABLE company_offices (
  id INTEGER PRIMARY KEY,
  company_key TEXT NOT NULL,
  company TEXT NOT NULL,
  label TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  city_key TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  lat REAL,
  lon REAL,
  found_at TEXT NOT NULL,
  UNIQUE (company_key, address, city_key)
);
CREATE INDEX company_offices_company ON company_offices(company_key);
-- One row per company that find_offices was asked about: when, how many offices it found, what went wrong, and whether the person asked for it again (requested_at).
CREATE TABLE company_office_runs (
  company_key TEXT PRIMARY KEY,
  company TEXT NOT NULL,
  ran_at TEXT,
  found INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  requested_at TEXT
);
-- Every answer of the geocoder, kept for good: found = 0 is a negative answer, tried again after a retry age. query is the folded address string that was sent.
CREATE TABLE geocode_cache (
  query TEXT PRIMARY KEY,
  found INTEGER NOT NULL,
  lat REAL,
  lon REAL,
  place_rank INTEGER,
  display TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL
);
`,
  },
  {
    id: 13,
    sql: `
-- Today (22.23.2): a strong match the person has not opened yet shows a blue dot. NULL is unseen; every score that exists now counts as seen.
ALTER TABLE matches ADD COLUMN seen_at TEXT;
UPDATE matches SET seen_at = scored_at;
`,
  },
  {
    id: 14,
    sql: `
-- Interview prep packs (22.23.8). The card's interview: date (YYYY-MM-DD), time (HH:MM), length in minutes, round and total, kind and place (free text; the place never goes to golem).
ALTER TABLE applications ADD COLUMN interview_date TEXT;
ALTER TABLE applications ADD COLUMN interview_time TEXT;
ALTER TABLE applications ADD COLUMN interview_minutes INTEGER;
ALTER TABLE applications ADD COLUMN interview_round INTEGER;
ALTER TABLE applications ADD COLUMN interview_rounds INTEGER;
ALTER TABLE applications ADD COLUMN interview_kind TEXT NOT NULL DEFAULT '';
ALTER TABLE applications ADD COLUMN interview_place TEXT NOT NULL DEFAULT '';
-- The person's own number: never an input to golem. prep_cap: packs the night shift refreshes before an interview day (0 is off).
ALTER TABLE people ADD COLUMN salary_floor INTEGER;
ALTER TABLE people ADD COLUMN prep_cap INTEGER NOT NULL DEFAULT 2;
ALTER TABLE nights ADD COLUMN prep TEXT NOT NULL DEFAULT '{}';
-- One pack for each card and round, and one without a posting ("the usual questions").
CREATE TABLE prep_packs (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  application INTEGER REFERENCES applications(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'posting',
  round INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT,
  run TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  content TEXT,
  research TEXT NOT NULL DEFAULT '',
  missing TEXT NOT NULL DEFAULT '[]',
  story_map TEXT NOT NULL DEFAULT '[]',
  gaps_done TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  day_refreshed TEXT,
  built_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX prep_packs_round ON prep_packs(application, round) WHERE application IS NOT NULL;
CREATE UNIQUE INDEX prep_packs_usual ON prep_packs(person) WHERE kind = 'usual';
-- The likely questions of a pack, with how far each is practised. golem's questions are rewritten by a refresh, the person's are kept, and practice carries over to a question with the same text.
CREATE TABLE prep_questions (
  id INTEGER PRIMARY KEY,
  pack INTEGER NOT NULL REFERENCES prep_packs(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  text TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '[]',
  added_by TEXT NOT NULL DEFAULT 'golem',
  practised INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',
  last_practised TEXT
);
CREATE INDEX prep_questions_pack ON prep_questions(pack, rank);
-- The story bank: per person, used by every pack.
CREATE TABLE stories (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  title TEXT NOT NULL,
  situation TEXT NOT NULL DEFAULT '',
  task TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',
  number TEXT NOT NULL DEFAULT '',
  drafted_by TEXT NOT NULL DEFAULT 'you',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- What the person wrote after an interview, the questions they were asked (the company's question bank) and the thank-you draft golem wrote. company_key outlives the card.
CREATE TABLE debriefs (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  application INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  company_key TEXT NOT NULL,
  company TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  round INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL DEFAULT '',
  held_on TEXT,
  body TEXT NOT NULL DEFAULT '',
  thank_you_status TEXT NOT NULL DEFAULT 'none',
  thank_you_subject TEXT NOT NULL DEFAULT '',
  thank_you TEXT NOT NULL DEFAULT '',
  thank_you_error TEXT,
  thank_you_run TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX debriefs_company ON debriefs(person, company_key, id);
CREATE TABLE debrief_questions (
  id INTEGER PRIMARY KEY,
  debrief INTEGER NOT NULL REFERENCES debriefs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX debrief_questions_debrief ON debrief_questions(debrief, position);
`,
  },
  {
    id: 15,
    sql: `
-- The Profile page (22.23.7). When the profile last became a new version, and when the CV was stored and last read by golem.
ALTER TABLE people ADD COLUMN profile_saved_at TEXT;
ALTER TABLE people ADD COLUMN cv_stored_at TEXT;
ALTER TABLE people ADD COLUMN cv_read_at TEXT;
UPDATE people SET profile_saved_at = confirmed_at WHERE profile_version > 0;
UPDATE people SET cv_stored_at = confirmed_at WHERE cv <> '';
`,
  },
  {
    id: 16,
    sql: `
-- The drill (22.23.10): a rehearsal session over a pack's questions, and the answers given in it. The old rehearsals tables stay as they are (the person's earlier rehearsals are still theirs, in the export).
-- plan is the questions of the session in order, as JSON [{id, text}]: a refresh of the pack gives its questions new ids, the text stays.
CREATE TABLE drills (
  id INTEGER PRIMARY KEY,
  person INTEGER NOT NULL REFERENCES people(id),
  pack INTEGER NOT NULL REFERENCES prep_packs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open',
  minutes INTEGER NOT NULL DEFAULT 20,
  plan TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX drills_pack ON drills(pack, id);
-- One row per question of the session that was answered, marked practised by the person, or skipped. feedback is the checked JSON of the
-- four lines and the two points (NULL when golem gave none: feedback_note says why). counted is 1 once the question's practised count took it.
CREATE TABLE drill_answers (
  id INTEGER PRIMARY KEY,
  drill INTEGER NOT NULL REFERENCES drills(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL,
  question INTEGER,
  text TEXT NOT NULL,
  outcome TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  reply TEXT NOT NULL DEFAULT '',
  reply_error TEXT,
  feedback TEXT,
  feedback_note TEXT,
  words INTEGER NOT NULL DEFAULT 0,
  state TEXT,
  counted INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL,
  UNIQUE (drill, slot)
);
`,
  },
  {
    id: 17,
    sql: `
-- B.99. The one-line headline golem wrote with the brief (at most 60 characters); empty when it gave none or an unfit one, then the page makes it.
ALTER TABLE nights ADD COLUMN headline TEXT NOT NULL DEFAULT '';
`,
  },
  {
    // 22.25.1 (id 18 is another change's). The CV read as dated experience and the skill rows (JSON, empty until the CV is read again), and the Privacy switch that keeps employer names in what golem gets.
    id: 19,
    sql: `
ALTER TABLE people ADD COLUMN cv_evidence TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN send_employers INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 18,
    sql: `
-- 22.24.1. A run is six stages: each stores its status, times, counts, problems and golem's run ids (JSON in \`stages\`).
-- started_by: "person", "night" or "first"; only_stage: the one stage a run was asked for, else NULL; calls: model calls golem reported.
ALTER TABLE nights ADD COLUMN stages TEXT NOT NULL DEFAULT '[]';
ALTER TABLE nights ADD COLUMN started_by TEXT NOT NULL DEFAULT '';
ALTER TABLE nights ADD COLUMN only_stage TEXT;
ALTER TABLE nights ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nights ADD COLUMN calls INTEGER;
-- The companies a run may read for offices (0 turns it off); the settings screen of the run sets it.
ALTER TABLE people ADD COLUMN offices_cap INTEGER NOT NULL DEFAULT 5;
`,
  },
  {
    // 22.25.3 (ids 18 and 19 are other changes'). How a match was scored: "old" for the one number and two lists, "new" for the five judgments, which are kept as JSON for the drawer. Every match there is today is "old"; none is scored again by itself.
    id: 20,
    sql: `
ALTER TABLE matches ADD COLUMN scoring TEXT NOT NULL DEFAULT 'old';
ALTER TABLE matches ADD COLUMN judged TEXT NOT NULL DEFAULT '';
`,
  },
  {
    // 22.26.1 (ids 22 and 23 are other changes'). The quick estimate (0 to 100) by code for every open posting; NULL until it is worked out (a new posting, or a changed profile).
    id: 21,
    sql: `
ALTER TABLE postings ADD COLUMN estimate INTEGER;
CREATE INDEX postings_estimate ON postings(closed_at, estimate);
`,
  },
  {
    // 22.26.4 (21 and 23 are other changes'). Places by code: where an address came from, what was read from a posting's text, what OpenStreetMap said, and the queue of areas and companies the person asked for.
    id: 22,
    sql: `
-- Where an office came from: "page" (golem read the company's site), "osm" (OpenStreetMap), "hand" (the person typed it).
ALTER TABLE company_offices ADD COLUMN source TEXT NOT NULL DEFAULT 'page';
-- Where a posting's point came from: "text" (an address or district in the posting), "osm", "page", "hand"; empty when it has no point.
ALTER TABLE postings ADD COLUMN place_source TEXT NOT NULL DEFAULT '';
-- What the posting's text holds, read by code once per text (text_read is the length of the text that was read).
ALTER TABLE postings ADD COLUMN text_address TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN text_district TEXT NOT NULL DEFAULT '';
ALTER TABLE postings ADD COLUMN text_read INTEGER NOT NULL DEFAULT 0;
-- Every OpenStreetMap lookup of a company in a city, kept for good: found = 0 is "not found", asked again after 30 days.
CREATE TABLE osm_lookups (
  company_key TEXT NOT NULL,
  city_key TEXT NOT NULL,
  company TEXT NOT NULL,
  city TEXT NOT NULL,
  found INTEGER NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL,
  lon REAL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (company_key, city_key)
);
-- What the person asked to be looked up now: an area (the four bounds), a company (with a city, or a posting), or a company for golem to read.
CREATE TABLE places_queue (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  company_key TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  city_key TEXT NOT NULL DEFAULT '',
  posting INTEGER,
  west REAL, south REAL, east REAL, north REAL,
  requested_at TEXT NOT NULL,
  done_at TEXT,
  note TEXT NOT NULL DEFAULT ''
);
-- OpenStreetMap lookups one night may send (0 turns them off).
ALTER TABLE people ADD COLUMN places_cap INTEGER NOT NULL DEFAULT 40;
`,
  },
  {
    // 22.26.5 (ids 21 and 22 are other changes'). The activity log of a run or a smaller job (one plain line each), and the smaller jobs themselves (score N from Today, "Search more sources", an offices request).
    id: 23,
    sql: `
CREATE TABLE activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run INTEGER,
  job INTEGER,
  at TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL
);
CREATE INDEX activity_log_run ON activity_log (run, id);
CREATE INDEX activity_log_job ON activity_log (job, id);
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  result TEXT NOT NULL DEFAULT '',
  line TEXT NOT NULL DEFAULT '',
  done INTEGER,
  total INTEGER
);
`,
  },
  {
    // 22.26.3. How the night's limit is shared between places: near home plus the country, remote, everywhere else (three numbers that sum to 100).
    id: 24,
    sql: `
ALTER TABLE people ADD COLUMN pick_home INTEGER NOT NULL DEFAULT 50;
ALTER TABLE people ADD COLUMN pick_remote INTEGER NOT NULL DEFAULT 25;
ALTER TABLE people ADD COLUMN pick_elsewhere INTEGER NOT NULL DEFAULT 25;
`,
  },
  {
    // B.114. "Not for me" on a posting that has no score: the mark lives on the posting, so no match row without a score is needed.
    id: 25,
    sql: `
CREATE TABLE posting_dismissals (
  person INTEGER NOT NULL REFERENCES people(id),
  posting INTEGER NOT NULL REFERENCES postings(id),
  at TEXT NOT NULL,
  PRIMARY KEY (person, posting)
);
`,
  },
  {
    // 22.28.2. A small logo per company, served by the app itself: the feed's own URL when it gives one, else the icon of the company's website.
    // image is NULL while none is known; tried_at says when the last try found none (it is tried again after 30 days).
    id: 27,
    sql: `
CREATE TABLE company_logos (
  company_key TEXT PRIMARY KEY,
  feed_url TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT '',
  image BLOB,
  tried_at TEXT,
  fetched_at TEXT
);
`,
  },
  {
    // 22.28.1 (id 27 is another change's). Places in the background: what each step tried, the facts about a company (shape kept simple for the map's logos),
    // the headquarters Wikidata names, the cities Overpass answered, the cities the owner looked at on the map, and the day's request count.
    id: 26,
    sql: `
CREATE TABLE company_facts (
  company_key TEXT PRIMARY KEY,
  website TEXT NOT NULL DEFAULT '',
  logo TEXT NOT NULL DEFAULT '',
  wikidata_id TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL
);
CREATE TABLE wikidata_seats (
  company_key TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE INDEX wikidata_seats_company ON wikidata_seats(company_key);
CREATE TABLE overpass_cities (
  city_key TEXT NOT NULL,
  cc TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  offices INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (city_key, cc)
);
CREATE TABLE overpass_offices (
  id INTEGER PRIMARY KEY,
  city_key TEXT NOT NULL,
  cc TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  names TEXT NOT NULL DEFAULT '[]',
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE INDEX overpass_offices_city ON overpass_offices(city_key, cc);
CREATE TABLE place_steps (
  company_key TEXT NOT NULL,
  city_key TEXT NOT NULL,
  step TEXT NOT NULL,
  result TEXT NOT NULL,
  tried_at TEXT NOT NULL,
  PRIMARY KEY (company_key, city_key, step)
);
CREATE TABLE map_views (
  spot TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
);
CREATE TABLE places_bg_days (
  day TEXT PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  pairs INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0
);
-- Outside requests the background worker may send a day (0 turns it off).
ALTER TABLE people ADD COLUMN places_bg_cap INTEGER NOT NULL DEFAULT 1500;
`,
  },
  {
    // 22.29.1 (ids 29 and 30 are other changes'). The company resolver keeps everything it asked: per (system, slug) the board's answer, per company the
    // result it came to, the careers pages it read and the robots.txt files, so nothing is asked twice within 30 days.
    id: 28,
    sql: `
CREATE TABLE board_probes (
  feed TEXT NOT NULL,
  slug TEXT NOT NULL,
  found INTEGER NOT NULL,
  board_name TEXT NOT NULL DEFAULT '',
  open INTEGER NOT NULL DEFAULT 0,
  in_country INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  home_cc TEXT NOT NULL DEFAULT '',
  sample TEXT NOT NULL DEFAULT '',
  asked_at TEXT NOT NULL,
  PRIMARY KEY (feed, slug)
);
CREATE TABLE company_resolutions (
  company_key TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  result TEXT NOT NULL,
  found INTEGER NOT NULL,
  system TEXT NOT NULL DEFAULT '',
  resolved_at TEXT NOT NULL,
  PRIMARY KEY (company_key, link)
);
CREATE TABLE careers_pages (
  url TEXT PRIMARY KEY,
  status INTEGER NOT NULL,
  systems TEXT NOT NULL DEFAULT '[]',
  fetched_at TEXT NOT NULL
);
CREATE TABLE robots_files (
  origin TEXT PRIMARY KEY,
  body TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL
);
`,
  },
  {
    // 22.30 (ids 28 and 29 are other changes'). Hacker News ads are free text: a read counts the ads it could not find a company in.
    id: 30,
    sql: `
ALTER TABLE feed_runs ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    // 22.29.2 (ids 28 and 30 are other changes'). Candidate employers: companies near the owner or in postings that are not followed, what the resolver
    // found for each, and what became of it. `auto` = followed by newMonday itself. Overpass offices keep their OpenStreetMap kind (noise filter), a board
    // probe keeps how many of its home-country jobs fit the owner's roles (-1 = not counted), and the worker has a day count and a cap of its own.
    id: 29,
    sql: `
CREATE TABLE candidates (
  company_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  sources INTEGER NOT NULL DEFAULT 1,
  value INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'waiting',
  feed TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL DEFAULT '',
  system TEXT NOT NULL DEFAULT '',
  open INTEGER NOT NULL DEFAULT 0,
  in_country INTEGER NOT NULL DEFAULT 0,
  fit INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  auto INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  tried_at TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX candidates_state ON candidates(state, value);
CREATE TABLE employers_bg_days (
  day TEXT PRIMARY KEY,
  resolved INTEGER NOT NULL DEFAULT 0,
  followed INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE overpass_offices ADD COLUMN kind TEXT NOT NULL DEFAULT '';
ALTER TABLE board_probes ADD COLUMN in_country_fit INTEGER NOT NULL DEFAULT -1;
-- Candidates the worker may resolve a day (0 turns it off).
ALTER TABLE people ADD COLUMN employers_bg_cap INTEGER NOT NULL DEFAULT 300;
`,
  },
  {
    // 22.31.1 (ids 32 and 33 are other changes'). A role per person: the one who set the app up is admin and sees the Admin part; the others are members.
    // Whoever is the only person in the table when a row is added is made admin by the trigger, so the first person of a new file is admin too.
    id: 31,
    sql: `
ALTER TABLE people ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'));
UPDATE people SET role = 'admin' WHERE id = (SELECT MIN(id) FROM people);
CREATE TRIGGER people_first_admin AFTER INSERT ON people WHEN (SELECT COUNT(*) FROM people) = 1
BEGIN
  UPDATE people SET role = 'admin' WHERE id = NEW.id;
END;
`,
  },
  {
    // 22.31.3 (ids 31 and 33 are other changes'). Remote facts read from each fully remote posting by patterns (no model), each fact with where it came
    // from ("posting", "feed", "company", or empty when not stated). `postings.remote_v` is the version of the reading a posting has had (0 = not read yet:
    // the server reads those in small batches after it starts). Hours are kept as the team's own zone and local minutes, so daylight saving is the platform's.
    // The person's working day: minutes from midnight, in `work_zone` (empty = the time zone of the home place).
    id: 32,
    sql: `
ALTER TABLE postings ADD COLUMN remote_v INTEGER NOT NULL DEFAULT 0;
CREATE TABLE remote_facts (
  posting INTEGER PRIMARY KEY REFERENCES postings(id),
  version INTEGER NOT NULL,
  read_at TEXT NOT NULL,
  area_kind TEXT NOT NULL DEFAULT '',
  area_codes TEXT NOT NULL DEFAULT '[]',
  area_source TEXT NOT NULL DEFAULT '',
  area_text TEXT NOT NULL DEFAULT '',
  contract TEXT NOT NULL DEFAULT '',
  contract_source TEXT NOT NULL DEFAULT '',
  contract_text TEXT NOT NULL DEFAULT '',
  hours_kind TEXT NOT NULL DEFAULT '',
  hours_zone TEXT NOT NULL DEFAULT '',
  hours_from INTEGER,
  hours_to INTEGER,
  hours_source TEXT NOT NULL DEFAULT '',
  hours_text TEXT NOT NULL DEFAULT '',
  pay_min INTEGER,
  pay_max INTEGER,
  pay_currency TEXT NOT NULL DEFAULT '',
  pay_period TEXT NOT NULL DEFAULT '',
  pay_by_country INTEGER NOT NULL DEFAULT 0,
  pay_source TEXT NOT NULL DEFAULT '',
  pay_text TEXT NOT NULL DEFAULT '',
  travel_count INTEGER,
  travel_source TEXT NOT NULL DEFAULT '',
  travel_text TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  kind_source TEXT NOT NULL DEFAULT '',
  extras TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX postings_remote_v ON postings(remote_v) WHERE closed_at IS NULL;
ALTER TABLE people ADD COLUMN work_start INTEGER NOT NULL DEFAULT 540;
ALTER TABLE people ADD COLUMN work_end INTEGER NOT NULL DEFAULT 1050;
ALTER TABLE people ADD COLUMN work_zone TEXT NOT NULL DEFAULT '';
`,
  },
  {
    // The company directory that ships with the app (22.31.6): the facts of the files in data/companies, kept apart from what the app found itself.
    id: 33,
    sql: `
CREATE TABLE company_directory (
  company_key TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  site TEXT NOT NULL DEFAULT '',
  jobs_system TEXT NOT NULL DEFAULT '',
  jobs_slug TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  logo_sha TEXT NOT NULL DEFAULT '',
  line_sha TEXT NOT NULL DEFAULT ''
);
CREATE TABLE directory_files (
  file TEXT PRIMARY KEY,
  sha TEXT NOT NULL,
  loaded_at TEXT NOT NULL,
  lines INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0
);
-- An office that came with the app has source 'shipped'; shipped_from keeps where the file said it came from (the licence).
ALTER TABLE company_offices ADD COLUMN shipped_from TEXT NOT NULL DEFAULT '';
`,
  },
  {
    // 22.32.2 (id 34 is another change's). A board's jobs "at home" now include fully remote jobs open to the home country, so the old counts are stale:
    // found boards are asked again (their kept answers are dropped), suggestions with no job at home wait again. A "not found" keeps the version of the
    // resolver's way that said it; the ones kept so far count as the current version, so only a later change of the way asks them again.
    id: 35,
    sql: `
ALTER TABLE candidates ADD COLUMN verdict_v INTEGER NOT NULL DEFAULT 0;
UPDATE candidates SET verdict_v = 1 WHERE state = 'not_found';
UPDATE board_probes SET in_country_fit = -1 WHERE found = 1;
DELETE FROM company_resolutions WHERE found = 1;
UPDATE candidates SET state = 'waiting' WHERE state = 'suggested' AND in_country = 0;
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
