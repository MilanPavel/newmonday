# newmonday

A job-search app built on golem. The agent reads every job ad overnight; you read the few that matter; nothing is sent without you. It is the reference application for `golem serve`.

## The three steps

0. **One user on a Mac, over golem's socket.** The Bun server talks to the local golem daemon with `@golem/client`. This step needs a golem checkout beside this repo.
1. **The same app against `golem serve`, over HTTP.** From here the app needs nothing from golem's source tree.
2. **Several users, hosted.**

Today the app is at step 0: the shell, the data, six screens, golem's four workflows and three agents, and the feeds (below).

## Layout

- `server/`: the Bun server (`Bun.serve`, `bun:sqlite`), the JSON API under `/api`, and `server/golem/`, the socket client for golem.
- `server/feeds/`: the feed adapters, the place reader, ingest and the queries behind the Sources screen.
- `web/`: the React page (paper theme).
- `golem/`: workflows, agents and schemas that golem runs (see `golem/README.md`).
- `tests/workflows/`: Python tests of the workflows with a scripted model.

## Setup

`package.json` has `"@golem/client": "link:../golem/packages/client"`. `@golem/client` is not on npm, so clone golem next to this repo:

```
repos/
  golem/      # a checkout with its packages installed
  newmonday/     # this repo
```

```sh
pnpm install
```

## Run

```sh
just run      # build the page, serve it on http://127.0.0.1:4747
just dev      # Vite dev server, /api proxied to the Bun server (start `just run` first)
just try intake cv.json   # run one workflow on the running golem daemon
just ingest           # read the feeds once into the database (see Feeds)
just test             # vitest + bun test
just test-workflows   # Python workflow tests, see below
just check            # typecheck, lint, test
```

Data lives in one SQLite file, `$NEWMONDAY_DATA` (default `~/.newmonday/newmonday.db`). Numbered migrations run at start. `NEWMONDAY_PORT` changes the port.

## Pipeline

`#pipeline` is the board: saved, drafting, applied, interview, offer, closed. Drag a card, or press space on it, move it with the arrow keys and press space again. A card opens a side panel (note, next step and date, history, link). The header counter NEEDS YOU adds the cards whose next date is today or past to the matches waiting for review. API: `GET/POST /api/applications`, `POST /api/applications/:id/move`, `PATCH` and `DELETE /api/applications/:id`.

## Feeds

`just ingest` reads the public job feeds once, no model and no golem. Flags: `just ingest --companies 40` (only that many followed companies, spread over the feeds), `--feeds greenhouse,remotive`, `--pages 3` (page cap for the feeds with pages). Then open `#sources`.

| Feed | Read |
| --- | --- |
| Greenhouse, Lever, Ashby, SmartRecruiters, Workable | once per followed company (table `companies`, seeded with the 123 companies that answered on 2026-11-29; SmartRecruiters reads at most 500 postings of one company) |
| Remotive, Remote OK | the whole board, one request |
| Arbeitnow, Himalayas | the whole board, with paging (Arbeitnow follows `links.next`, 10 pages; Himalayas follows its cursor, 15 pages of 20, newest first) |

Úřad práce open data (MPSV, a 186 MB file) is a follow-up.

- **Polite.** One generic `User-Agent` (`job-feed-check/0.1`), at most 4 requests at once, a timeout, `If-None-Match`/`If-Modified-Since` where a feed sends validators (a `304` keeps what we hold open), back off on `429`/`503` (Retry-After, else 2, 4, 8 s). One failed feed or company never stops the others; the error is kept (`companies.last_error`, `feed_runs.error`) and shown.
- **Places.** The feed's structured fields first (coordinates, city and country), then the gazetteer, then the remote wording. What cannot be read is kept as written and counted (`postings.unread`); a model reads those strings in a later ticket.
- **Classes.** Each posting has one class relative to the home: `near` (within 30 km), `rok` (remote, open to the home country), `run` (remote, unclear who may apply), `cz` (same country), `eu`, `rno` (remote, not open), `world`, `unk`. The four scopes are fixed sets of classes (`server/feeds/home.ts`): near me = near, rok; my country adds cz; Europe adds eu; anywhere is all. One SQL filter per person. Changing the home or wanted roles classifies all postings again; nothing is fetched.
- **De-duplication.** By feed id, then by company + title + place against the other feeds. `first_seen`, `last_seen`; a posting not seen for 3 runs is closed (`closed_at`), not deleted, and opens again if seen. A feed that stopped at its page cap closes nothing.
- **Pre-score.** A keyword score from the title against the person's wanted roles (`profile.roles`, else a built-in list of software and data titles). It is a filter for what golem scores later, and the screen says so.
- **Follow a company.** `POST /api/companies {"name": "Pure Storage"}` tries the name on each company feed and keeps the one that answers.

API: `GET /api/sources?scope=` (the funnel, a row per feed, the strings not read), `GET /api/postings?q=&scope=&feed=&after=`, `GET /api/companies`, `POST /api/companies`.

### The default home

Until there is a row in `people`, newmonday measures from **Prague, Czechia** with scope **near** (`DEFAULT_HOME` in `server/feeds/home.ts`), so the Sources screen works before the profile exists. The screen says when it uses the default. A home place the gazetteer cannot read falls back to the same place.

## Let golem see it (step 0)

Two lines in `~/.golem/config.toml`, with the absolute path of this repo's `golem/` folder:

```toml
trusted_projects = ["/Users/you/repos/newmonday/golem"]
[agents]
extra_dirs = ["/Users/you/repos/newmonday/golem/agents"]
```

Restart the daemon after editing. More in `golem/README.md`.

## Workflow tests

`just test-workflows` runs `tests/workflows` with the Python of a golem checkout (`$GOLEM_REPO/.venv`, default `../golem`), importing its daemon and protocol packages through `PYTHONPATH`. It only reads that checkout. Not run in CI yet.

## Credits

Built on [golem](https://github.com/MilanPavel/golem) and its client, `@golem/client`.

Place names come from [GeoNames](https://www.geonames.org/) (`cities15000`, cut down to cities over 50,000 people and all Czech entries in `server/feeds/data/cities.tsv`), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Job postings belong to their feeds: Remotive, Remote OK and the others ask for a link back, and the Sources screen links every posting to its source.
