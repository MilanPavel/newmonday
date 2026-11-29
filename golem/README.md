# newmonday / golem

The part of newmonday that golem runs: workflows and agents. In serve mode this folder becomes `/app`. Until then (step 0, on one Mac) the daemon reads it where it is. No change to golem is needed.

| Path | What |
|---|---|
| `workflows/intake.py` | CV text and wishes in, a profile out. One model call. |
| `workflows/score_one.py` | A profile and one posting in, `{score, reasons, gaps, verdict}` out. One model call. |
| `workflows/nightly_scout.py` | A profile and the filtered postings in, a score for each and a brief of the top few out. |
| `workflows/prepare_application.py` | Research (an agent with web tools), CV changes, letter and form answers, then a review. |
| `agents/researcher.md` | Reads public pages with `web_search` and `web_fetch`. Nothing else. |
| `agents/coach.md`, `agents/interviewer.md` | For later. Chat only, no tools. |
| `schemas/<workflow>.input.json`, `.output.json` | JSON schemas of each workflow's input and output. They are written from the models in the workflow files: `NEWMONDAY_WRITE_SCHEMAS=1 just test-workflows` rewrites them. |

No workflow names a model (golem's default, or the run's choice, is used) and none has a shell or a file-write tool. The app removes email addresses, phone numbers and street addresses from the CV text first (`server/golem/strip.ts`); nothing the app does not send reaches golem.

## Let golem see it (step 0)

Two things, both in `~/.golem/config.toml`; use the absolute path of this folder:

```toml
trusted_projects = ["/Users/you/repos/newmonday/golem"]

[agents]
extra_dirs = ["/Users/you/repos/newmonday/golem/agents"]
```

- golem lists `<folder>/workflows/*.py` of every trusted project folder, and the app asks for this folder by name (`workflow.list` with `folders`). An untrusted folder is listed but never imported.
- golem reads a project's agents from `<folder>/.golem/agents`, not `<folder>/agents`. This folder keeps the plain name, so `[agents] extra_dirs` points at it. The run's folder is this one, so `researcher` is found for `run.agent`.
- Restart the daemon after editing the config. It rescans workflow files every few seconds. Check with `golem workflow list` or the Workflows page: four newmonday workflows with state `ok`.

Gap: none that blocks step 0. The two settings above are the price of the folder being called `agents` and of the folder being trusted; a served golem (21.1) reads `/app` itself and needs neither.

## Try it

The daemon must be running, with a model set up. From the repository root (a golem daemon is running):

```sh
just try intake cv-and-wishes.json          # {"cv": "...", "wishes": "remote, Python"}
just try score_one score.json               # {"profile": {...}, "posting": {"id": "1", "title": "...", ...}}
just try nightly_scout scout.json           # {"profile": {...}, "postings": [...], "top": 3}
just try prepare_application apply.json     # {"profile": {...}, "cv": "...", "posting": {...}, "questions": ["..."]}
```

It prints each step as it finishes, then the output as JSON. When `prepare_application` reaches its review the draft is printed and the terminal asks `approve`, `edit` or `reject`. For `edit`, the text you type is what you want different: the draft is revised once with it and the run ends (there is no second review). The same review shows in golem's Inbox.

A live run on a real model is a manual step. Do it on a small input first (one posting). The tests use a scripted model:

```sh
just test-workflows    # needs a golem checkout: GOLEM_REPO, default ../golem
bun test server/golem
```

## From the app

`server/golem/` has the one interface the rest of the app uses (`GolemRuns` in `types.ts`): `start(name, input, {user})`, `status`, `output`, `events`, `cancel`, `answer(id, interrupt, verdict, text)`. `socket.ts` implements it over the daemon's socket with `@golem/client`. States are the serve API's: `submitted`, `working`, `input-required`, `completed`, `failed`, `canceled`. Over the socket golem has one person, so `user` is not sent; the HTTP implementation (22.10) uses it.
