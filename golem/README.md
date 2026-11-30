# newmonday / golem

The part of newmonday that golem runs: workflows and agents. In serve mode this folder is `/app`. At step 0 (one Mac, the socket) the daemon reads it where it is. No change to golem is needed.

| Path | What |
|---|---|
| `workflows/intake.py` | CV text and wishes in, a profile out. One model call. |
| `workflows/score_one.py` | A profile (with the dated CV, "what I want next", levels) and one posting in; out come the posting's requirements checked against the evidence, five judgments (must-haves, kind of work, level, place and mode, wishes and never) and `{score, verdict, reasons, gaps}` computed by code from them with fixed weights (35, 20, 15, 15, 15). The model gives no total and no verdict. One model call. |
| `workflows/nightly_scout.py` | A profile and the filtered postings in, a score for each and a brief of the top few out. Each posting is judged as in `score_one` (the same block of code, kept equal by a test); the workflow computes the score and sets `verdict` from it (70 and up strong, 40 and up maybe, else skip). A posting whose answer cannot be used is left out and its id is listed in `unscored`; the run fails only when no posting could be scored. |
| `workflows/mcp_scout.py` | Wanted roles, a home place and remote yes or no in; postings (id, title, company, link, place, text, source, posted) out, from the MCP servers of StartupJobs.cz and Hitprace.cz. Only `run.tool`: no agent, no model. A few searches per site, then the full text of the best few. A site that fails is named in `errors`; `searches_made` says per site how many search calls really reached it (a call golem refused or did not have counts zero), which is what the app counts against the day's cap. Not wired into the app yet; see `docs/sources.md` and `just try-mcp`. |
| `workflows/find_offices.py` | A company's name (and website, when known) in; its offices out (label, street address, city, country, source page), checked against a schema. The `researcher` agent reads the public pages, then one model call fits the answer to the schema. No person's data goes in. The app geocodes and keeps the offices, once for each company; see the README at the root. It answers `researcher: "refused"` and no offices when the researcher may not use the web ([below](#let-the-researcher-use-the-web)). |
| `workflows/prepare_application.py` | Research (an agent with web tools), CV changes, letter and form answers, then a review. |
| `workflows/rehearse_turn.py` | The interviewer's reply in an interview drill, over the socket: the briefing and the conversation in, the interviewer's next message out (the `interviewer` agent, no tools). Over `golem serve` the app uses chat completions instead. |
| `workflows/drill_feedback.py` | Feedback on one answer of the drill: the pack's briefing, the question and the answer in; structure, specifics and fit (each `strong`, `ok` or `thin` with a few words) and one strong and one thin point out, checked against the schema and asked again once. The `answer-coach` agent, no tools. The length is not rated: the app computes it. Both transports run it. |
| `workflows/prep_pack.py` | An interview prep pack: the `researcher` agent (public pages, never Glassdoor or LinkedIn), then the `prep-writer` agent writes it as JSON checked against the schema (asked again once). Facts with numbered sources, the process, ranked likely questions with why, a plan for each gap, questions for them, money lines. Notes and debriefs are data. The salary floor and the home town are not inputs. Research that fails leaves a partial pack that says so. Without a posting (`mode` usual) it writes the usual questions and researches nothing. |
| `workflows/draft_stories.py` | Stories (situation, task, action, result, one number) from the CV, and which story answers what a posting asks for, or none. One model call. |
| `workflows/thank_you.py` | A short thank-you note from a debrief, for the person to send themselves. One model call. |
| `agents/prep-writer.md` | Writes the prep pack as JSON. No tools. Called by `prep_pack`. |
| `agents/researcher.md` | Reads public pages with `web_search` and `web_fetch`. Nothing else. |
| `agents/interviewer.md` | The interviewer of the interview drill (`server/drill.ts`): chat only, no tools. It plays someone from the round and answers an answer in one or two sentences with one follow-up, no score. The app puts the pack in a `system` message. Over `golem serve` the app chats with it directly; over the socket it runs it through `workflows/rehearse_turn.py`, so the folder must be trusted (below). |
| `agents/answer-coach.md` | Rates one answer of the drill as JSON. No tools. Called by `drill_feedback`. |
| `agents/coach.md` | For later. Chat only, no tools. |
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
- Restart the daemon after editing the config. It rescans workflow files every few seconds. Check with `golem workflow list` or the Workflows page: eleven newMonday workflows with state `ok`: `intake`, `nightly_scout`, `score_one`, `mcp_scout`, `find_offices`, `prepare_application`, `prep_pack`, `draft_stories`, `thank_you`, `rehearse_turn` and `drill_feedback` (the drill needs the last two; without the trust, a turn of the drill says to trust the folder).

Gap: none that blocks step 0. The two settings above are the price of the folder being called `agents` and of the folder being trusted; a served golem (21.1) reads `/app` itself and needs neither.

## As `/app` of a served golem (step 1)

A served golem reads this folder as its definition (`GOLEM_APP`, mounted read-only at `/app` in a container) and needs neither of the two settings above:

| Path | Where golem expects it |
|---|---|
| `config.toml` | `$GOLEM_APP/config.toml`: `default_model`, the provider's `api_key_env` (the key is read from the environment, never written here) and `[serve] ask = "app"`, so a review waits as an interrupt for the app's person instead of being answered "reject". |
| `workflows/*.py` | `$GOLEM_APP/workflows/` |
| `agents/*.md` | `$GOLEM_APP/agents/` (the `[agents] extra_dirs` of step 0 is not needed) |

`golem serve check` with `GOLEM_APP` set to this folder (and the model's key variable set) prints `ok`, or one line for each problem. The `researcher` agent uses `web_search` and `web_fetch`, which serve mode has. At step 0 golem does not read `config.toml` here, only `~/.golem/config.toml`. The state golem writes goes to `GOLEM_HOME` (`/data` in a container), not to this folder.

The app's side of this is in the README at the root: `GOLEM_URL`, `GOLEM_KEY`, compose.

## Let the researcher use the web

Three workflows run the `researcher` agent, which reads the web with `web_search` and `web_fetch`: `find_offices` (a company's offices), `prepare_application` (the research of an application) and `prep_pack` (the research of a prep pack). Inside a workflow an agent cannot ask you for approval. When golem's rules would ask for `web_search` or `web_fetch`, the call is refused at once with `a helper cannot ask for approval: this call needs it`, and the researcher ends with nothing: either `agent researcher stopped (calls): stopped at 12 calls, no tools used`, or a short apology that its tools failed. Whether the rules ask depends on your permission mode (Careful asks for both; see golem's `docs/guide/permissions.md`).

The workflows say so instead of returning an empty result: `find_offices` and `prepare_application` answer `researcher: "refused"`, and `prep_pack` lists the research as missing with `kind: "refused"`. The app then shows "golem's researcher may not use the web: allow web_search and web_fetch in golem" where the research would be (the prep pack, the application studio, the places step of the night and Sources). The night stops reading offices after the first refusal and records nothing for that company, so the company is read once the web is allowed. The answer of `GET /api/health` and the `golem` object the pages read carry `researcher: "ok" | "refused" | "unknown"`, remembered (in the `meta` table) from the last run that used the researcher.

### A golem on a Mac (step 0)

Add two rules to `~/.golem/config.toml` (not the `.golem/config.toml` of this folder: a project's file cannot allow tools). They apply at the next tool call, no restart:

```toml
[[rule]]
tool = "web_search"
action = "allow"

[[rule]]
tool = "web_fetch"
action = "allow"
```

To allow only some sites, give `web_fetch` a `match` of hosts instead (`web_fetch` asks once for each host), and allow the search engine's host for `web_search`; golem's `docs/guide/permissions.md` shows both:

```toml
[[rule]]
tool = "web_search"
match = "html.duckduckgo.com"
action = "allow"

[[rule]]
tool = "web_fetch"
match = "acme.example|www.acme.example"
action = "allow"
```

The researcher reads a company's own pages, which are on hosts you cannot list in advance, so the first form is the practical one.

### A served golem (step 1)

In serve mode golem reads `$GOLEM_APP/config.toml` as its settings file (`GolemPaths.config_file`), and `[[rule]]` is a key of that file, so the same two rules go into this folder's `config.toml`, and `golem serve check` still validates it. I did not find a sentence in golem's docs (`docs/ops/app-folder.md` lists the keys serve mode needs, and `[[rule]]` is not among them) saying that a served golem applies `[[rule]]` from there, and I have not run a served golem with them, so check it: after the change run `find_offices` once (`just try find_offices ...`) and read `researcher` in its output. This folder's `config.toml` does not carry the rules, because they let the researcher read the web for every run of the app.

## The two job sites (MCP)

`config.toml` has `[mcp.startupjobs]` and `[mcp.hitprace]` with `approval = "read-only"`, and `.golem/config.toml` has the same two tables for a golem on a Mac (a trusted folder may add `[mcp.*]` there and nothing else). A test fails when the two lists differ. Each server lists only its two public tools (`tools.include`), so the others cannot be called. StartupJobs marks its tools read-only, so `read-only` is enough. Hitprace marks none, so it has `approval = "allow"` for those two tools; details in `docs/sources.md`. `just try-mcp` runs `mcp_scout` once against the real sites (a few requests, no model).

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

`server/golem/` has the one interface the rest of the app uses (`GolemRuns` in `types.ts`): `start(name, input, {user})`, `status`, `output`, `events`, `cancel`, `answer(id, interrupt, verdict, text)`. `socket.ts` implements it over the daemon's socket with `@golem/client`, `http.ts` over `golem serve`'s HTTP API with `fetch`; `select.ts` picks one from `GOLEM_URL`. `contract.ts` is the one test suite both pass. States are the serve API's: `submitted`, `working`, `input-required`, `completed`, `failed`, `canceled`. Over the socket golem has one person, so `user` is not sent; over HTTP it goes on every call.
