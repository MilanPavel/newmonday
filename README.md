# newmonday

A job-search app built on golem. The agent reads every job ad overnight; you read the few that matter; nothing is sent without you. It is the reference application for `golem serve`.

## The three steps

0. **One user on a Mac, over golem's socket.** The Bun server talks to the local golem daemon with `@golem/client`. This step needs a golem checkout beside this repo.
1. **The same app against `golem serve`, over HTTP.** From here the app needs nothing from golem's source tree.
2. **Several users, hosted.**

Today the app is at step 0: the shell, the data, six screens, and golem's four workflows and three agents.

## Layout

- `server/`: the Bun server (`Bun.serve`, `bun:sqlite`), the JSON API under `/api`, and `server/golem/`, the socket client for golem.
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
just test             # vitest + bun test
just test-workflows   # Python workflow tests, see below
just check            # typecheck, lint, test
```

Data lives in one SQLite file, `$NEWMONDAY_DATA` (default `~/.newmonday/newmonday.db`). Numbered migrations run at start. `NEWMONDAY_PORT` changes the port.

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
