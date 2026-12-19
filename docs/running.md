# Setup and running

How to install, run and test the app, and how to run it over HTTP against `golem serve`.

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
just try-mcp              # mcp_scout once against StartupJobs.cz and Hitprace.cz (no model); see docs/sources.md
just ingest           # read the feeds once into the database (see Feeds)
just test             # vitest + bun test
just test-workflows   # Python workflow tests, see below
just check            # typecheck, lint, test
```

Data lives in one SQLite file, `$NEWMONDAY_DATA` (default `~/.newmonday/newmonday.db`). Numbered migrations run at start. `NEWMONDAY_PORT` changes the port. Each person has a role, `admin` or `member` (`people.role`); the person who set the app up is admin and alone sees the Admin part (Health, Sources, Companies, Runs and log, People); the server answers 403 to a member on those routes (`server/people.ts`). Health groups the problems of the newest result of each run step by a stable cause key (`stages[].problems[].cause`, with `subject` and `fixes`): the same cause on several sources is one problem, and the header pill counts the ones that need a person. The server uses the first person; `NEWMONDAY_PERSON=<id>` makes it use another row, which is how a member is tried. `NEWMONDAY_GOLEM=off` starts the server with no golem connection at all: golem reads as "not reachable: switched off for this server", nothing opens the daemon's socket or `GOLEM_URL`, and every page works without it. Use it for a development or screenshot server, so it never connects to your own daemon by accident. Without it, a server started while the daemon is not running still starts, says golem is not reachable, tries again in the background (0.5 s, doubling to 30 s) and connects when the socket appears.

## Over HTTP: against `golem serve` (step 1)

Set two variables and the server runs its workflows on a served golem instead of the local daemon. `server/golem/select.ts` is the one place that chooses.

| Variable | Meaning |
|---|---|
| `GOLEM_URL` | Where `golem serve` listens, such as `http://127.0.0.1:8080` or `http://golem:8080`. Set, it selects HTTP. Unset, the socket is used. |
| `GOLEM_KEY` | A key from `golem serve keys create` (`gk_app_...`). Read from the environment, never logged. |
| `GOLEM_KEY_FILE` | A file that holds the key (a Docker or Kubernetes secret), used when `GOLEM_KEY` is empty. |

`server/golem/http.ts` implements the same `GolemRuns` as the socket, with `fetch` and a small server-sent-events reader, and no code from golem's repository. The person's id goes in `user` on every call: the row's id as a string (`person-1`), never a name or an email. Over HTTP:

- A problem document becomes a `GolemError` with `kind` (`unauthorized`, `not_found`, `invalid`, `conflict`, `gone`, `busy`, `server`, `unreachable`, `unsupported`), `code` and `requestId`. A `401` says the key is wrong.
- `429` and `503` are retried with back-off, honouring `Retry-After` (at most 60 s a wait, 4 tries). A spent budget (`budget_exceeded`) is not retried. Nothing else is.
- `start` sends an `Idempotency-Key`; a retry of it starts the same run.
- `events` follows the run's SSE stream and, after a dropped connection, asks again with `Last-Event-ID` (with back-off) until the final event.
- `answer` sends `POST /v1/runs/{id}/resume`. **It needs a golem with step 21.10** (answering a review); until then the call fails with `404`. golem wants every open review of a run answered in one call, so `answer` holds an answer until all the run's open reviews have one.

`chat` posts to `/v1/chat/completions` and reads the stream's `delta.content` pieces up to `[DONE]`; an error before the text is the problem document, one after it ends the stream with an error. `just try intake cv.json` works against either.

### Run it beside golem on a Mac

```sh
# 1. golem serve, with this app's golem/ folder as /app (needs a golem with the serve API, 21.9 and up)
export ANTHROPIC_API_KEY=...            # the model's key, from your shell; not in any file
GOLEM_APP=$PWD/golem GOLEM_HOME=/tmp/nm-golem GOLEM_RUN=/tmp/nm-run GOLEM_LISTEN=127.0.0.1:8080 \
  golem serve check                     # prints "ok" when /app is sound
GOLEM_APP=$PWD/golem GOLEM_HOME=/tmp/nm-golem GOLEM_RUN=/tmp/nm-run GOLEM_LISTEN=127.0.0.1:8080 \
  golem serve                           # keep it running
# 2. a key, once (same GOLEM_* as above); it is shown once
GOLEM_APP=$PWD/golem GOLEM_HOME=/tmp/nm-golem GOLEM_RUN=/tmp/nm-run golem serve keys create --name newmonday
# 3. the app
export GOLEM_URL=http://127.0.0.1:8080 GOLEM_KEY=gk_app_...
just run
```

Keep `GOLEM_HOME` and `GOLEM_RUN` short: a Unix socket path may be at most 104 bytes on a Mac.

**Manual check (once, by the maintainer, with a real model):** with the variables above set, run

```sh
just try score_one score.json            # one posting: prints each step, then {score, reasons, gaps, verdict}
just try prepare_application apply.json  # prints the draft at its review, asks approve/edit/reject, then the output
```

The second needs a golem with 21.10 for the answer to be accepted. Both need `ANTHROPIC_API_KEY` in golem's environment. The tests need none of this: they run against a fake `golem serve` (`server/golem/http.fake.ts`).

### Run it in compose

`compose.yaml` runs the app and golem on a private network; golem publishes no port. **It cannot run yet**: the golem image (`ghcr.io/milanpavel/golem`) is pushed only when golem is released with a version tag, and none has been. Then:

```sh
mkdir -p secrets && printf 'gk_app_...' > secrets/golem_key     # created with `golem serve keys create`, see compose.yaml
ANTHROPIC_API_KEY=... docker compose up --build
```

## Let golem see it (step 0)

Two lines in `~/.golem/config.toml`, with the absolute path of this repo's `golem/` folder:

```toml
trusted_projects = ["/Users/you/repos/newmonday/golem"]
[agents]
extra_dirs = ["/Users/you/repos/newmonday/golem/agents"]
```

Restart the daemon after editing. More in `golem/README.md`.
