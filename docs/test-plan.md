# newMonday: the owner's test plan

A cookbook for testing the whole app by hand, from an empty database, after the redesign. Every button name below is the text in the code. Where a step costs money (it calls a real model through golem), it is marked **$**. Skip those steps, or do them once, as you decide.

All names, companies and CVs here are invented. Use invented data too: do not paste a real CV into a test run unless you want it in the test database.

## How to use this

- Do the scenarios in order. Each one needs what the one before it left behind.
- Each scenario is a table: **Set up**, **Do**, **You should see**, **Check afterwards**.
- Tick the checklist at the end (section 10) as you go.
- Pages are addressed by their hash: `#today`, `#pipeline`, `#prep`, `#sources`, `#profile`, `#start`, `#studio/<posting id>`.

Where the model is called, from the code:

| Where | Calls to the model | Notes |
| --- | --- | --- |
| Start: **Read my CV**, Profile: **Read it again** | 1 (`intake`) | |
| A night: feeds, job sites | 0 | Plain HTTP and MCP calls, no model. |
| A night: "golem scores and writes the brief" | 1 for each posting picked, plus 1 for the brief | Picked = at most the budget (20 by default, 0 to 60). Postings are scored in parallel. |
| A night: "Find offices and place the jobs" | for each company read (at most 5 a night): the `researcher` agent (several web calls) plus 1 | Only for followed companies and companies with a strong match, once each, again after 90 days. Address lookups go to OpenStreetMap, not a model. |
| A night: prep packs | for each pack (at most 2 a night, 0 turns it off): `researcher` plus `prep-writer`, the writer again once if its answer is bad | Only for interviews on the day the night leads into. Not shown as a step on Today. |
| **Score the best N** | 1 for each posting (N is at most 10 here) | 2 at a time. |
| **Search more sources** | 0 | Uses the day's cap of searches. |
| **Prepare the application** | `researcher` plus 1 draft; **Change it** adds 1 | |
| Prep pack, **Build it now**, **Build now**, refresh | `researcher` plus `prep-writer` (the usual questions: no research, writer only) | |
| **Draft from my CV** (stories) | 1, a second one if the first answer is bad | |
| **Draft a thank-you note** | 1 | |
| A drill turn (**Send**) | 2: the interviewer and the answer coach (the coach again if its answer is malformed) | |

Rough cost of a full run of this plan: a night at the default budget is about 21 scoring calls plus offices and packs; everything else is a handful of calls. golem reports no cost yet, so the app shows none (the first-start box names a model only when golem has said one). Check the model provider's usage page before and after to see what you spent. `just measure` (README, "Measure") is a separate paid check of the prompts and is not part of this plan.

---

## 1. Setup from scratch

### 1.1 Prerequisites

| Need | Why |
| --- | --- |
| A golem checkout next to this repo (`../golem`) with its packages installed | `package.json` links `@golem/client` to `../golem/packages/client`. |
| `pnpm install` run in this repo | The page and its tools. |
| `bun`, `just` | `just run` builds the page and starts the Bun server. |
| A running golem daemon with a working model and key | Every **$** step. The workflows name no model: golem's default is used. The `default_model` in `golem/config.toml` is only for a served golem. |
| Internet | Feeds, the two job sites, OpenStreetMap lookups, map tiles. |

### 1.2 What golem needs (`~/.golem/config.toml`)

Source: `golem/README.md` and the root README, "Let golem see it".

| Setting | What to write | Why |
| --- | --- | --- |
| Trusted project | `trusted_projects = ["/abs/path/to/newmonday/golem"]` | golem only runs the workflows of a trusted folder. Without it a drill turn says to trust the folder. |
| Agents folder | `[agents]` then `extra_dirs = ["/abs/path/to/newmonday/golem/agents"]` | golem reads agents from `.golem/agents`; this folder is called `agents`. |
| Job-site MCP servers | Nothing to add by hand. `golem/.golem/config.toml` has `[mcp.startupjobs]`, `[mcp.hitprace]`, `[mcp.jobicy]` and `[mcp.himalayas]`, and golem reads them because the folder is trusted | Only the two public tools of each site are callable. |
| Web rules for the researcher | Two `[[rule]]` tables: `tool = "web_search"` with `action = "allow"`, and `tool = "web_fetch"` with `action = "allow"` | The office search, the application research and the prep pack research read the web. Inside a workflow golem cannot ask you, so without the rules the call is refused. golem re-reads the file when it changes. |
| Model | golem's own default model and key | Not set by newMonday. |

golem re-reads `[[rule]]`, `trusted_projects`, `[mcp.*]` and models when the file changes, so no restart is needed for them. Only `log_level`, `session_titles` and `[ollama]` need a daemon restart, and so does new golem code after a `git pull`. Then check:

| Do | You should see |
| --- | --- |
| `golem workflow list` (or golem's Workflows page) | The newMonday workflows with state `ok`. There are 11 workflow files in `golem/workflows/`. |
| `golem mcp list` | `startupjobs`, `hitprace`, `jobicy` and `himalayas`. Each server shows the 2 tools newMonday uses (a search and a read). |
| `just try-mcp` | Calls no model. A few polite requests to each job site; prints finds for both. Skip if you want to keep the sites quiet. |

### 1.3 Start, reset

| Do | You should see |
| --- | --- |
| Stop any running newMonday server (Ctrl-C). | The server closes. |
| Move the old data aside: `mv ~/.newmonday ~/.newmonday-aside`. Or leave it and set `NEWMONDAY_DATA=/some/folder/test.db` for the run. | The next start creates a fresh file. The map file `map.pmtiles`, if any, is looked up next to the database. |
| `just run` | The line `newmonday: http://127.0.0.1:4747  data: <file>  page: ...`. Use `NEWMONDAY_PORT=<n>` to change the port. |
| Open `http://127.0.0.1:4747` | You land on `#start` (the first run), once, because there is no confirmed profile. |

Check afterwards:

- `GET /api/health` answers `{"ok":true,"researcher":"unknown"}` (`researcher` becomes `ok` or `refused` after a run that used it).
- `GET /api/stats` shows `home` empty, `needsYou` 0 and `nextNight` set.
- Header: **Today**, **Pipeline**, **Interview prep**, "next sweep HH:MM · in H:MM", **Sources**, **Profile**, and the "run by golem" badge bottom right.
- Profile, "Privacy and data" shows the data file path and its size.

To reset later: **Profile > Privacy and data > Delete everything** (see scenario 8), or stop the server and move the folder aside again.

Watch out: when the server starts with a confirmed profile and the last night is older than 20 hours (or there has never been one), it starts a night by itself. That calls a model. Stop the server before you restart it if you do not want that.

---

## 2. First run and intake

| Step | Do | You should see |
| --- | --- | --- |
| Set up | A short invented CV as a `.txt` or `.md` file: a name, a role, 3 to 5 skills, two jobs with dates, a phone number and an e-mail address (invented), a street address (invented). | |
| 2.1 | On `#start`, look at the page. | Title "Start with your CV. That's the whole form." Step 1 "Three questions": "Where do you live?", "How far should newmonday look?" with **near me**, **my country**, **Europe**, **anywhere**, "What kind of role do you want?", "Your CV". |
| 2.2 | Click **Read my CV** with the CV box empty. | A red line: "Paste your CV first, or fill the profile in by hand." Nothing starts. |
| 2.3 | Type 2 letters in "Where do you live?". Pick a city from the list. Choose a scope. In "What kind of role do you want?" write `data engineer, remote`. | A list "Places" appears from 2 letters. Picking one fills the box. |
| 2.4 | Choose a PDF with "or choose a .txt or .md file". | "PDF comes later. For now open it, copy the text and paste it here, or save it as .txt." Nothing is loaded. |
| 2.5 | Choose a `.docx`. | "Only .txt and .md files can be read. Paste the text instead." |
| 2.6 | Choose your invented `.txt` CV (over 400,000 bytes is refused: "That file is too large for a CV."). | The file name shows next to the box; the text is in the box. |
| 2.7 **$** | Click **Read my CV**. | Button reads "Reading…"; **Stop** appears. Step 2 "golem reads it" lists live steps with a tick as each ends. 1 model call. |
| 2.8 | When it ends, read step 3 "Does this look like you?". | Roles, Skills, Years of work, Languages, Wishes, Never, all editable. If you left the place empty and golem read one, "golem read &lt;place> from your CV. **Use it as home**". The line "nothing is saved as your profile until the last step." |
| 2.9 | Edit a chip (remove one with its x, add one with Enter). | Chips change. |
| 2.10 | Click **Looks right, go on**. | The last step, "Ready to look for your first jobs": what the first search does, and a box "What this uses:" with "about N model calls" (N is the limit **Scores at most** plus 1, 21 by default), "up to N company pages read for office addresses" (the offices limit, 5 by default), and the model name only when golem has named one in an earlier run (on a fresh database it is left out). Two buttons: **Save my profile and start the first search** and **Save only, I will start it later**, and a **Back to the profile** link. Nothing is saved yet. |
| 2.11 **$** | Click **Save my profile and start the first search**. | The profile is saved and you land on `#sources` with the first run going (the Run tab; "step N of 6"). It is one run, started by "first". Nothing else starts it: do it twice and the second time no run starts. |
| 2.12 | On a fresh database repeat 2.1 to 2.10, then click **Save only, I will start it later**. | The profile is saved, nothing is started, you land on `#today`, which says "No search has run yet · the first is at 02:00". |
| 2.13 | Open `#profile`. | It shows the saved fields, "Version 1", and "Saved". |

Check afterwards:

- Profile, "Your CV": your file name, size, "stored ...", "read by golem ...". Click **What golem sees**: the phone number, e-mail and street address show as ~~[removed]~~, the text says "N contact details blacked out." and "The rest, your name included, is what golem reads."
- If the first search could not start (golem down, say), the last step stays, a red line says "Your profile is saved. The first search did not start: &lt;why>." and both buttons still work. Start it later from Sources, Run (**Run now**).
- `#today` is now the bare address (no more redirect to `#start`). Header: no count yet.
- `GET /api/runs/<id>` for the intake run: status `completed`.

Variants:

| Variant | Do | You should see |
| --- | --- | --- |
| Fill it in by hand | On a fresh database click **Fill it in by hand**. | Step 3 "Your profile, by hand" with empty fields; **Looks right, go on**, then **Save only, I will start it later**, saves without golem. |
| Stop | Start **Read my CV**, then click **Stop**. | Back to idle; the run is canceled; the form keeps your text. |
| Golem stopped | See scenario 9.1. | |

---

## 3. A night

### 3.1 Before the first night

| Do | You should see |
| --- | --- |
| Open `#today` right after saving the profile. | The brief card at the top of the list column says "Nothing has run yet." and: "Tonight at 02:00 newMonday reads the feeds, picks what is new and your kind of role, and has golem score up to 20 postings against your profile." The night line is one line: "No search has run yet · the first is at 02:00" with the link **Sources → Run**. |
| Open `#sources`. | "not read yet", the overview says "No feed has been read yet. The first night shift reads all N of them." |
| Optional, no model: run `just ingest --companies 40 --feeds greenhouse,remotive` in another terminal. | Feeds are read once. The Sources line then shows counts and "last read ...". It fills the database so the night has something to pick; the night reads the feeds itself anyway. |

### 3.2 Run now **$**

Set up: a confirmed profile, golem running, the web rules set (scenario 1.2). For a cheaper first run, set **Scores at most** to 3 (Profile > Night shift, or the settings in Sources, Run) first. "Run now", "history", the stages and the stop buttons are in **Sources, Run**; Today only has one line about the run. A server restart never starts a run: after a missed hour Today says so in one line, and nothing runs until the next hour or until you click **Run now**.

| Step | Do | You should see |
| --- | --- | --- |
| 3.2.1 | Open `#sources` (the Run tab) and click **Run now**. Then open `#today`. | Today's line reads "A search is running, step N of 6" with the link **Sources → Run**. There is no **run now**, **history** or **details** on Today. |
| 3.2.2 | Click **Run now** while it runs (in Sources, Run). | The reason in words (a run goes already); nothing new starts. |
| 3.2.3 | Wait until it ends. | Today's line becomes "✓ last night HH:MM · N postings scored · no problems" (or "N problems", and then the problems are listed in plain words in the brief card), the brief and the list fill in, the header count may change. Red when the run failed. |
| 3.2.4 | Stop the server and start it again after the night's hour has passed. | No run starts. Today's line reads "The search of last night HH:MM did not run, because newMonday was not running then." with **Sources → Run**. |
| 3.2.5 | Click "next sweep" in the header. | It opens `#sources` (the Run tab). |

What each step line means (in this order, the titles as in the code):

| Step | What it does | Model | Line when done | Line when skipped or failed |
| --- | --- | --- | --- | --- |
| 1 Read the feeds | Reads every feed (as `just ingest`) | no | "N of M feeds answered, K postings new" | failed: "no feed answered: ..." or "this server has no network access to the feeds" |
| 2 Search the job sites | `mcp_scout` on StartupJobs.cz and Hitprace.cz, one run each, a site that fails costs the other nothing | no | one short part for each site: searches, new finds, "already known" | skipped: "there is no confirmed profile yet...", "the profile names no role to search for", "switched off on Sources", "golem is not reachable (...)", "today's cap of N searches on this site is reached..."; failed when every site tried failed |
| 3 Pick what to score | In scope, your kind (title pre-score 60 or more), not scored against this profile, not on the board, text fetched | no | "N picked of at most B, T with their text" | "nothing new to score"; or skipped: "scoring skipped: the night's budget is 0", "...there is no confirmed profile yet...", "...golem is not reachable (...)" |
| 4 golem scores and writes the brief | One `nightly_scout` run: a score, reasons and gaps for each posting, then a brief of the best 3 | yes | "X of Y scored, brief written" and, if some failed, "N postings could not be scored" | failed: golem's reason; "the model's answers could not be used"; "golem returned no usable score" (this happens only when no posting could be scored) |
| 5 Find offices and place the jobs | Reads offices of at most 5 companies, looks up at most 30 addresses at OpenStreetMap, places every posting | yes (offices) | a note with the offices line | never fails the night; one line in the note; "researcher refused" when the web rules are missing |

After the five steps the night also refreshes prep packs for interviews on the day it leads into (a night before noon: today; later: tomorrow). The night line says how many, as "2 prep packs refreshed", or "prep packs not refreshed" when it could not (no golem). It never fails the night.

### 3.3 Check afterwards

| Check | Where | Expected |
| --- | --- | --- |
| The night is in the history | Sources, Run, earlier runs | The runs before the last one, with their facts; a failed one in red with its failed step. On Today only the last run is one line, and its problems are in the brief card (one plain sentence and what to do; the raw text is behind "technical details"). |
| Numbers add up | Today's night line and Sources, Run vs Sources overview funnel (scenario 7) | "N new" (Sources, Run) equals the day's "new" bar; "N postings scored" on Today equals the rise in "Scored by golem". |
| Brief | The first card of the list column | Shown whole, with the night line under it. The headline has no score numbers. A company the brief names that is one of the best matches is a link that opens its match. In map-only view the strip over the map has **read the brief**, which opens it in a panel. |
| Cost | Provider usage page | About Y+1 scoring calls, plus the office and pack calls. The app shows a cost only if golem reports one. |
| Budget respected | `GET /api/today` or the pick step line | Never more than "Scores at most". |
| Retention | Sources > Job sites | Finds scored "skip" (under 40) are removed after scoring. |

### 3.4 Job sites and the daily cap

| Step | Do | You should see |
| --- | --- | --- |
| 3.4.1 | `#sources` > **Job sites**. | A table: **Job site**, **Last search**, **Finds**, **Searches today**, **Searching** (a switch). Rows for StartupJobs.cz and Hitprace.cz (on) and Jobicy and Himalayas (off until switched on; Jobicy says "one search an hour"). A second search of Jobicy within the hour is skipped with the note "the site asks for one search an hour; the next one can run in N minutes." Searches today reads "N of 6" with "M left" (6 is the default). |
| 3.4.2 | After the night: look at "Searches today". | At most the number of roles times 2 (with remote) or times 1 (without), capped by the day's 6. Only searches that reached the site count. |
| 3.4.3 | Profile > Night shift > **Searches a day**: set 1, **Save profile**. | "Searches today" shows "N of 1". |
| 3.4.4 | Back on Today, click **Search more sources** until the cap is used. | A block "Searching the job sites…" then "Search finished: N new finds" with one line for each site ("nothing new", "N new finds, M already known", "failed: ...", "not searched: today's cap of 1 searches on this site is reached; ..."). Under the list: "Today's searches are used up on every job site (1 a site). They start again tomorrow." |
| 3.4.5 | Click **Search more sources** while one runs. | Red line: "A search of the job sites is running; it ends when the last site has answered." |
| 3.4.6 | Sources > Job sites: switch one site **off**. Click **Search more sources**. | That site's line says "not searched: switched off on Sources". Switch both off: the foot says "Every job site is switched off. Open Sources." |
| 3.4.7 | Click **Search more sources** with golem stopped. | Each site: "not searched: golem is not reachable (...)". The foot says "golem is not available: ... Scoring and the job-site search wait for it." |
| 3.4.8 | Set **Searches a day** back to 6. | |

Check: finds show on Today with the source name of the site (and "also on ..." when a feed has the same ad). Each find's link goes to the site's own ad. A find is only kept when its place is inside your scope and its title pre-score is 60 or more.

### 3.5 Offices and the map

| Step | Do | You should see |
| --- | --- | --- |
| 3.5.1 | After a night with golem and the web rules, open `GET /api/offices?company=<name>` for a company with a strong match. | A list of offices (label, street, city, country) and its state. A company with no result yet: empty list. |
| 3.5.2 | Today > **list + map**. | The map draws pins (scenario 4.5). Pins at an office are solid; city-only ones are dashed. |
| 3.5.3 | Profile > Privacy and data > **Address lookup**: **off**. | "Saved. No address is looked up now." The next night looks up nothing new. Set it back to **OpenStreetMap**: "Saved. Office addresses are looked up on OpenStreetMap." |
| 3.5.4 | Remove the two web rules from `~/.golem/config.toml` and run a night (see scenario 9.3). | |

---

## 4. Today

Set up: at least a dozen scored matches (run a night at budget 20, or **Score the best 10** twice **$**). If you have fewer, the filters still work; the counts are smaller.

### 4.1 The page

| Part | What it is |
| --- | --- |
| Brief card | The first card of the list column: golem's brief shown whole, with the night line under it. Date line "Monday 30 November"; "brief of 29 Nov" when the brief is older than today. In map-only view the card is not in the list: a one-line strip over the map holds the headline, a **read the brief** button (it becomes **close**), a chip with the night ("✓ last night 02:00" or "✗ night failed") and "N need you". The button opens the whole card in a small panel over the map; Escape closes it. |
| Night line | Inside the brief card. See scenario 3. A failed step is one plain sentence plus what to do; golem's raw text is behind "technical details". |
| **Needs you** | Under the brief card, hidden when empty. Drafts waiting for your review ("draft", "golem's draft waits for your review") and cards whose next date has come ("due", with the next step and "due today" or "was due 28 Nov"). Each links to its place. The header count on **Today** is the same number. |
| The list | One row for each match: score, title, company, place, how it is placed, age, "new today", source. A blue dot marks a strong match you have not opened. |

### 4.2 Scope

| Do | You should see |
| --- | --- |
| Click each of **near me**, the country name, **Europe**, **anywhere** (buttons in the "Scope" group). | The list and the counts change; the pressed button is lit. Fewer matches for "near me" than for "anywhere". The country button shows your country name when the home has one. |
| In list + map or map, click a scope. | The map frames that scope. |
| Zoom the map out by hand past the scope. | The scope button widens by itself. Zooming in never narrows it. |

Check: the number in "strong + maybe" changes with the scope. Cross-check with `GET /api/matches?scope=near`.

### 4.3 Verdict filters and sort

| Do | You should see |
| --- | --- |
| **strong + maybe** (default) | Scores of 40 and up. The small number is the count. |
| **strong** | Only 70 and up. |
| **all** | Also "skip" (under 40). |
| **dismissed** | Matches you sent away (empty: "Nothing dismissed. A match you send away with "Not for me" waits here."). |
| **best score** / **newest** (the "Order" group) | The label above the list changes between "Matches, best score first" and "Matches, newest first". "newest" puts "new today" ads first. |
| A scope and verdict with nothing | "No match with that verdict in this scope." with **show all N**. |
| A fresh database | "No scored matches in this scope yet. After the night, or once you score postings, they land here, best first." |

Check: scores use these bands everywhere: strong 70 and up, maybe 40 and up, else skip.

### 4.4 List, list + map, map

| Do | You should see |
| --- | --- |
| Click **list**, **list + map**, **map** (the "View" group). | Each button lights. The choice is kept on this machine (browser storage key `newmonday-layout`): reload and it stays. |
| Make the window narrower than 1100 px with no choice stored. | Default is **list**; wider is **list + map**. At 720 px or less the map is its own view: only **list** and **map** are offered, and the map sits under the filters and the strip. |
| In **list**, look at a row. | Each row also shows golem's first reason with a tick. |

### 4.5 The map

| Do | You should see |
| --- | --- |
| Open **map** the first time. | "drawing the map…", then the map in paper colours, legend (**strong**, **maybe**, **several**, **city only, no address**), zoom buttons "+", "−", "⤢" (fit the scope), and, on a wide window (more than 1180 px, drawer closed), the hint "scroll to zoom to street level · tiles from OpenFreeMap". |
| Hover a row. | Its pin is outlined. Hover a pin: its rows are outlined. |
| Click a pin of one job. | The drawer opens over the map, the row is selected and scrolled into view. |
| Click a pin of several jobs at one office ("88 ×3 Name"). | The list narrows to those jobs and a chip appears: "showing 3 at &lt;address> ×". Click the × (label "Show all the matches again") to undo. |
| Click a cluster ("31 jobs, best 88"). | The map frames its members; zoom in and it splits. |
| Zoom out to country level. | Postings that name only a city are dashed "city only, no address" pins at the city. |
| Zoom in past level 10. | Those dashed pins leave the map and go to the tray "No address in the posting · N in &lt;cities>" at the bottom, as chips (score and company). Click a chip: the drawer opens, the map does not move. |
| Look for remote jobs and jobs with no place. | They are in the tray "Remote or no place · N · not on the map". |
| Count. | The screen-reader line "X of Y matches are on the map; the list has all of them." Every match is in the list. |
| Block the tile host (or go offline) and open the map. | "the tiles are not arriving · the pins still work". If the library or WebGL cannot start: "The map could not be loaded" with the reason and **Try again** (and **Back to the list** in map view). The list keeps working. |

Check: a pin is never made up. A job with an address or a known office is solid; one with only a city is dashed at the city; nothing else is drawn.

Offline map (optional): put a `map.pmtiles` file in the data folder, reload. `GET /api/map` says `tiles: "offline"`, the hint reads "offline map · no tile request leaves this machine", and the first version draws no text labels. Delete the file to go back online.

### 4.6 The drawer

| Do | You should see |
| --- | --- |
| Click a row. | A panel (beside the list, over the map, or a full sheet on a phone) with title, company, place, "posted 3 d ago", a big score with the verdict, and the buttons **Prepare application**, **To pipeline**, **Not for me**. The panel takes focus. |
| Read it. | "Why it fits", "What is missing", "Where" (place, how it is placed, "from &lt;source>", "also on ..."), "The posting" with "Read the posting's text" and the plain text, and **Open the original ↗**. |
| Press Escape, or click the close button ("Close the match"). | The drawer closes and focus returns to the row. The list does not scroll. |
| Open a strong match with a blue dot. | The dot goes. |
| Flags | "ad closed" (the feed no longer lists it), "old score" with **score again** (your profile changed since; **$** 1 call), "title only" (no text could be had, so only title, company and place were scored). |
| Open `#today/match/ID` with the id of a match in the list (Sources > Postings links there: the golem score of a posting). | Today opens with that match's drawer open. Close it: the address goes back to `#today`. |
| Open `#today/match/99999` (an id that does not exist). | Today opens as usual and says in one line under the brief: "Match 99999 is not in the current view. ..." No error page, no drawer. |
| Click **To pipeline**. | The drawer closes, a toast "On the pipeline at "saved"." The row leaves the list (it is on the board). |
| Click **Not for me**. | Toast "Hidden. The "dismissed" filter brings it back." The row leaves the list. |
| **dismissed** filter, open the match, click **Bring it back**. | Toast "Back in the list." |

### 4.7 Scoring by hand **$**

| Do | You should see |
| --- | --- |
| Under the list: "N more wait for a score". Click **Score the best 10** (the number is at most 10, or fewer if fewer wait). | A block "Scoring X of Y" with a line for each posting: "waiting", "fetching the text", "golem is reading it", "78 strong", "52 maybe (title only)". **Stop** cancels the runs under way. At the end "Done: N scored" and **dismiss**. |
| Click it while a night runs. | The red line "the night shift is running; wait until it ends" (or the batch line). |
| With no confirmed profile. | The foot says "Nothing is scored until you confirm a profile". |

---

## 5. Applying

### 5.1 Pipeline moves and dates

| Step | Do | You should see |
| --- | --- | --- |
| 5.1.1 | `#pipeline`. Empty database: "Nothing in the pipeline yet. Add a posting above, and it lands in Saved. // nothing is sent without you." Six lanes: **Saved**, **Drafting**, **Applied**, **Interview**, **Offer**, **Closed**. | Offer lane empty: "// champagne goes here". |
| 5.1.2 | In "Add a posting by hand" fill Title `Senior Data Engineer`, Company `Harbor Labs`, Link `https://example.com/job`, click **Add to saved**. | A card in Saved: "no next step", "new in saved today". A bad link (no http) is refused: "the link must start with http:// or https://". |
| 5.1.3 | Drag the card to **Applied**. | It moves; its count changes. Reload: it stays. |
| 5.1.4 | Keyboard: focus a card, press Space, then arrow keys, then Space. | "Picked up ...", then "&lt;title>: Applied, place 1 of 1", then "Dropped. ...". Escape puts it back. |
| 5.1.5 | Click a card. | A side panel: title, "company · place · N days in applied", "the posting" link, buttons **Prepare the application**, **Rehearse the interview**, a "Move to" list, Note, Next step, Next date, **Save**, an "Interview" form, "History", **delete this card**. |
| 5.1.6 | Use "Move to" > **Interview**. | The card moves to the Interview lane; "History" gets a new line "Applied → Interview" with the date. |
| 5.1.7 | Set Next step `Send the CV`, Next date to today, click **Save**. | "saved". The card shows "Send the CV · 30 Nov" with "due today". |
| 5.1.8 | Set the date to yesterday, **Save**. | The card shows "overdue" (red). |
| 5.1.9 | Check the header and Today. | The **Today** count includes this card; "Needs you" lists "due" with "Send the CV · was due ...". Move the card to **Closed**: the due flag goes (closed cards are never due). |
| 5.1.10 | **delete this card**, then **Yes, delete it**. | The card is gone. **keep it** cancels. |
| 5.1.11 | Add the same posting twice (from a match, **To pipeline** twice). | "that posting is already on the board". |

### 5.2 Prepare an application **$**

Set up: confirmed profile, a stored CV, golem running, web rules set. Use a match whose posting has text.

| Step | Do | You should see |
| --- | --- | --- |
| 5.2.1 | In the drawer click **Prepare application** (or **Prepare the application** in the card's panel). | `#studio/<id>`: "← Today", "pipeline", the posting's title, company, place, "the posting ↗". No text: "newmonday has no text for this posting, so golem works from the title and company". A closed ad: "The feed no longer lists this ad. It may be closed. You can still prepare an application." |
| 5.2.2 | Look at the form "Prepare the application". | A box "The form's questions, one per line (optional)". Without a stored CV: "No CV is stored. golem writes from your CV, so add it on the profile screen first." Without a confirmed profile: "Confirm your profile first, ...". The button is greyed in both cases (the server also answers 409). |
| 5.2.3 | Type two questions, one on each line. Click **Prepare the application**. | The card "golem is working on it" with steps (research, write the draft, check), **Cancel**, and "You can leave this page; the run goes on and shows under NEEDS YOU when it waits." |
| 5.2.4 | Leave to `#today`. | The posting has a card at "Saved" (or "Drafting"); "Needs you" lists "draft" once it waits. |
| 5.2.5 | Open the draft. | Status "the draft waits for you". Tabs **CV changes**, **Letter**, **Answers**, **Research**. CV changes show "before" struck out, "after", and a reason with `//`. The Answers tab has one answer for each question. The review bar says "Check the draft. Nothing is sent: ..." with **Keep it**, **Change it**, **Drop it**, and **cancel the run**. |
| 5.2.6 | Click **Change it**, write `Shorter letter`, click **Ask for the change**. | One revision (1 more call). "you kept the draft after one change" appears after you keep it; there is no second review. **never mind** closes the box. |
| 5.2.7 | Click **Keep it**. | Status "you kept the draft". Now **Copy** buttons on each part, **Save .txt** and **Save .md** for the letter and "Your CV with these changes". The note: "made here from your stored CV, so your contact details are in it. golem never saw them." Buttons **Open the posting ↗**, **To the pipeline**, **Prepare it again**. |
| 5.2.8 | On `#pipeline`. | The card shows "draft ready". The side panel's button reads **Open the draft**. |

Check afterwards:

- The changed CV contains your contact details (invented) but the "What golem sees" view in Profile does not.
- A CV change that is not found in your stored CV shows "This change was not found in your stored CV, so it is not in the changed CV below. Apply it by hand."
- Research links are links only when they start with http or https.
- **Drop it**: "You dropped this draft. The research stays here in case it helps." with **Prepare it again**.
- **cancel the run** or **Cancel**: "The run was canceled. No draft was kept." with **Try again**.
- A failed run: "golem could not finish the draft: &lt;reason>." with **Try again**.
- A second **Prepare** on the same posting while one is open: "a draft for this posting is already being prepared".
- Nothing is ever sent to the company.

---

## 6. Interview prep

### 6.1 Set a date, the list

| Step | Do | You should see |
| --- | --- | --- |
| 6.1.1 | `#prep` on an empty board. | "No interviews to prepare for yet" with **Open the pipeline**, **The usual questions**, **Your stories**. The left list has "Coming up", "Applied, no date yet", "Without a posting". |
| 6.1.2 | Put a card in **Applied** or **Interview** (scenario 5). In `#prep`, under "Applied, no date yet", click **set a date**. | A small form with a date and **Set the date**. |
| 6.1.3 | Pick a date a few days ahead, click **Set the date**. | The page goes to `#prep/a/<id>`. The pack is started at once; the edit never waits for golem. |
| 6.1.4 | On the pipeline card, open the "Interview" form: fill Date, Time, Length (minutes), Round `2` of `3`, Kind `technical`, Place `online`, click **Save the interview**. | The card shows the date and "prep"; the panel shows **Open the prep pack**. A changed date or round starts a new pack. "The place stays on this Mac: golem never gets it." |

### 6.2 The pack **$**

Set up: web rules set, golem running. A pack takes a few minutes.

| Step | Do | You should see |
| --- | --- | --- |
| 6.2.1 | Open the card's pack. While it builds: "golem is building this pack" with live steps and **Stop**. | Steps in order. **Stop** gives "You stopped the build" and **Build again**. |
| 6.2.2 | When done, read the header. | Date, "Round 2 of 3: technical, 60 min", place; buttons **Rehearse 20 min** and **Print the one-pager**. |
| 6.2.3 | Read the "Ready" bar. | Buttons: "company read", "the process", "N of M questions practised", "stories cover X of Y asks", "N of M gaps prepared", "questions for them", "your number". Each is a glyph and clicks to its section. |
| 6.2.4 | Read the sections. | "What golem found" (facts with numbered sources), "How they interview", "Likely questions" (ranked, each with **practise**), "The gaps, honestly" (**Say**, **Before the day**, a tick "prepared"), "Your stories for this one", "Questions for them", "Money", "Your notes", "After the interview". |
| 6.2.5 | Questions: click **add a question**, type one in the box ("Write a question you expect"), click **Add** (**cancel** closes it). | Your question is added and kept on a refresh. A question can be removed ("Question removed."). |
| 6.2.6 | Tick **prepared** on a gap. | The Ready bar's gaps count rises. |
| 6.2.7 | Money: type a number in "your floor". | "saved". The posting's range and a public figure show only with a source. The note: "Stays on this Mac: no workflow gets it, and the printed page leaves it out." |
| 6.2.8 | Notes: paste `Friend said: they ask a lot about Airflow` and click **Read my notes**. | A refresh keeps the research and reads your notes as data. |
| 6.2.9 | **Print the one-pager**. | "Preparing the page…", then the browser's print dialog. The page has no floor. |
| 6.2.10 | `#prep/usual`. | "The usual questions": no posting, no research. Without a pack: "has no pack yet" and **Build it now** (**$**). |

Check afterwards:

- Packs built with no web rules say "golem's researcher may not use the web: allow web_search and web_fetch in golem" where the research would be, and the pack still has questions.
- The list shows a progress bar for each pack and polls every 4 seconds while one builds.
- A card with a date and no pack shows "has no pack yet" and **Build it now**.

### 6.3 Stories

| Step | Do | You should see |
| --- | --- | --- |
| 6.3.1 | `#prep/stories` ("Your stories · N"). Empty: "No stories yet". | **Add a story**, **Draft from my CV**. |
| 6.3.2 | **Add a story**: Title `The Airflow move`, fill Situation, Task, Action, Result, number `40 jobs, 3 weeks`, **Save the story**. | The story card. **edit**, **delete** then **Yes, delete it** (**keep it** cancels). "Story deleted." |
| 6.3.3 **$** | **Draft from my CV**. | "golem is drafting your stories from your CV. It adds them below; yours stay as they are." then "golem added N stories from your CV. Read them, edit them, make them yours." |
| 6.3.4 | In a pack, "Your stories for this one": table "They ask for" and "Your story". Click **change** (or **pick one**) on a row. | You pick another story for that ask; the Ready bar's "stories cover X of Y asks" changes. |

### 6.4 The drill **$**

| Step | Do | You should see |
| --- | --- | --- |
| 6.4.1 | In a pack click **Rehearse 20 min** (or **Rehearse the interview** on the card, or **practise** on one question). | A panel "Rehearsal" over the pack (a full screen on a phone), with the question, who plays the interviewer, a clock, the answer box ("Answer as you would in the room."), **Send**, **Skip**. |
| 6.4.2 | Type a short, thin answer (one line). Press **Send** (or Ctrl/Cmd + Enter). | The interviewer's reply streams in (1 or 2 sentences and one follow-up). Then feedback: **Structure**, **Specifics**, "Fits &lt;company>" (or "To the point" for the usual questions) and **Length**, each strong, ok or thin, plus "What was strong" and "What to work on". 2 calls. |
| 6.4.3 | Check **Length**. | It is computed here at 130 words a minute against 2 minutes: 45 s to 2 min 30 s strong, 30 s to 3 min 20 s ok, else thin. The counter under the box reads "N words · about M s". |
| 6.4.4 | Click **Answer again**, then **Next question**. | The answer is sent again; the practice counts once. |
| 6.4.5 | **Skip** a question. | It moves on and counts no practice. |
| 6.4.6 | Click **Finish** on the last question. | "Done: N of M questions practised", "What was strong", "What to work on", "The questions" with chips, **Back to the pack**, **Rehearse again**. |
| 6.4.7 | Back in the pack. | The Ready bar and "practised 2× · strong" moved. |
| 6.4.8 | Reload the page mid-drill. | The clock goes on from the server's time. At zero: "Time is up. Finish your answer: nothing is cut off." |
| 6.4.9 | Click **Stop** while a reply streams. | "Stopped. Your answer is still here." Nothing is saved. |
| 6.4.10 | Open an old address `#prep/<posting id>` or `#prep/rehearse`. | It goes to the drill of that card, or of the usual questions. |

Check: a question's state follows its latest feedback: 7 or 8 points strong, 5 or 6 ok, fewer thin (each line is 2, 1 or 0). The drill never sends contact details, your home town or your floor to golem.

### 6.5 Debrief and thank-you note

| Step | Do | You should see |
| --- | --- | --- |
| 6.5.1 | At the bottom of a pack ("After &lt;weekday>" or "After the interview"), click **Debrief**. | A form: "What they asked, one question to a line", "How it went", Round, Held on, Next step, Next date. |
| 6.5.2 | Click **Save the debrief** with both text boxes empty. | "Write what happened or what they asked." |
| 6.5.3 | Fill them, click **Save the debrief**. | "Debrief saved." A card "Round 2 · 3 Dec" with "They asked". The button becomes **Write another debrief**. |
| 6.5.4 **$** | Click **Draft a thank-you note**. | "golem is writing the note…", then a Subject and Note you can edit. **Copy the note**, **write it again**. "newMonday sends nothing. Copy the note and send it yourself." |
| 6.5.5 | Click **delete this debrief**, then **Yes, delete this debrief**. | "Debrief deleted." |

Check: the next round's pack gets your debrief as input; the company's question bank (`GET /api/prep/bank?application=<id>`) has the questions.

---

## 7. Sources

`#sources`. Everything here is read from the database; it calls no model. The line at the top: "N feeds · N companies followed · N open postings · last read ..., took M min SS s · N failed · N need a look".

| Tab | What it shows | How to cross-check |
| --- | --- | --- |
| **Overview** | Funnel "From every ad to the few that matter": **Open postings read** (all feeds), **In your scope**, **Your kind** (title pre-score 60 or more), **Scored by golem** (against the current profile or an older one), **Strong matches** (golem scored 70 or more). Blue steps are free and local; black steps are golem's and cost tokens. Chart "New and closed each night" (14 nights). A city map. "Last night, feed by feed". | Switch the scope buttons above the tabs: the funnel changes. "Open postings read" equals the `read` of `GET /api/stats`; "In your scope" equals `inArea`; "Your kind" equals `yourKind`. Today's counts (all, strong, maybe) must not exceed "Scored by golem". |
| **Feeds** | One row for each feed: **Feed**, **Last night**, **Answered**, **Open**, "Where its postings are", **New**, **Closed**, **Dupes**, "14 nights, new". Click a row for the last read's requests, retries, time, how the feed is read, the last 7 runs, its companies. | The sum of **Open** equals "Open postings read". A feed that failed three nights in a row, or answered with no ads after 10 or more, shows a warning; the header **Sources** gets a "!" with the count. |
| **Job sites** | See 3.4. | "Searches today N of 6" equals the number of searches the night reported. |
| **Companies** | Followed companies: **Company**, **Feed**, **Open**, **In scope**, **Your kind**, **Last answered**, **Problem**. A box to follow a company by name, a filter box, "Show N more". | Follow a company by typing its name: newMonday tries each company feed and keeps the one that answers. Unfollow: "&lt;name> is no longer followed. Its N open postings are closed now." |
| **Postings** | Open postings, best pre-score first: **Pre-score**, **Posting**, **Place**, **Class**, **Feed**, **First seen**, **golem**. Filters: scope, feed, class, place, text. Click a row for the whole reasoning (what the feed said about the place, the step that decided it, class and distance, the pre-score and its matched words, the duplicates dropped, golem's score). | Open a posting you see on Today: its golem score equals the Today score; its class equals the row's "near you / in Europe / ...". |
| **Places not read** | Places that are not a city in the gazetteer and have no remote wording. They show only under **anywhere**. Also "remote, unclear who may apply". | The tab's count equals `GET /api/sources/places`'s `unread.postings`. Click a place to see its postings. |

What the class words mean on Today and in the drawer: **near you** (within the "near" radius of home), **remote, open to you**, **remote, check who may apply**, **in your country**, **in Europe**, **remote, not open to you**, **far away**, **place not clear**.

Other checks:

- With no home yet, the page measures from the default home and says so.
- A scope's count in the funnel must equal the count in the Profile "Look" buttons (Profile > Where and how far), for the same home and radius.
- "closed" ads: an ad two full reads missed is closed, not deleted; on a pipeline card it says "ad closed".
- The hourly read runs at the top of each hour from 06:00 to 22:00, with no model: it asks feeds whether anything changed (mostly "304"). It steps aside while a night runs.

---

## 8. Profile

### 8.1 Edit, save, impact

| Step | Do | You should see |
| --- | --- | --- |
| 8.1.1 | `#profile`. | A column with an index on the side: **About you**, **Where and how far**, **Your CV**, **Night shift**, **Privacy and data**. A line "Version 1, saved ...". "golem's one-line reading of the saved fields below". |
| 8.1.2 | In "Roles you want", add `analytics engineer`. Do not save. | A bar "N unsaved changes" with **Discard** and **Save profile**. The impact line updates: "Your roles make N of the M postings in &lt;scope> "your kind". Tonight golem scores the best B of them that are new. Saved now: K (+D with this edit)." |
| 8.1.3 | Click **Save profile** (or Ctrl/Cmd + S). | A toast "Saved as version 2. Every posting is sorted again. N scores are now "old" and candidates tonight." |
| 8.1.4 | Today: look at the list. | Old scores show an "old score" tag. In the drawer: **score again** (**$**). |
| 8.1.5 | Change the home (type 2 letters, pick a city), move the "Near" means slider (5 to 100 km), pick a "Look" button. | The "within N km · M open postings" line and the radius map update; each "Look" button shows its count. A home the app does not know: "newMonday does not know this place, so it measures from Prague until you pick a city from the list." |
| 8.1.6 | Click **Discard**. | "Changes discarded." |
| 8.1.7 | Make a change and click **Today** in the header. | A dialog "Leave without saving?" with **Stay and keep editing** and **Leave and discard**. |
| 8.1.8 | Night shift: change **Runs at** (hour), **Scores at most** (0 to 60), **Searches a day** (0 to 6). Save. | The header's "next sweep" changes to the new hour. At 0 the label reads "scoring off" and the next night's pick step says "scoring skipped: the night's budget is 0". "the feeds are read even with scoring off". |
| 8.1.9 | Your CV: **What golem sees**, **Replace** (paste new text), **Read it again** (**$**). | After the run: "What golem read this time" lists the changed fields; **Use these in my profile** puts them in the fields above (not saved until **Save profile**); **Keep mine** discards. "It matches your profile. Nothing to change." with **Close**. |

Check: after saving only a night setting (hour, budget, searches), the version does not rise (no new scores go "old").

### 8.2 Export

| Do | You should see |
| --- | --- |
| Privacy and data > **Export everything**. | A file `newmonday-export-<date>.json` downloads. The line: "Saved newmonday-export-&lt;date>.json (N KB): your profile, CV, board, drafts, rehearsals and settings." |
| Open the file. | Sections: `app`, `profile`, `cv`, `settings` (with your floor), `applications`, `matches`, `drafts`, `prepPacks`, `stories`, `debriefs`, `rehearsals`, `drills`, `nights`, `yourFinds`. Postings appear only as title, company and link. |

### 8.3 Delete everything

| Step | Do | You should see |
| --- | --- | --- |
| 8.3.1 | Click **Delete everything** (Privacy and data). | A dialog "Delete everything?" listing "Goes": your profile with its versions, your CV, N scored matches, applications with their history, drafts, prep packs, stories, debriefs, rehearsals, postings your own searches found, your settings. "Stays": the public job postings the feeds read, and the list of followed companies. |
| 8.3.2 | Click **Delete everything** in the dialog with the box empty, or with `delete` only. | "Type delete everything, exactly, to confirm." Nothing is deleted. **Cancel** closes the dialog. |
| 8.3.3 | Type `delete everything` and confirm. | "Deleting…", then the app starts at the first run (`#start`). |

Check afterwards: `GET /api/stats` shows 0 matches and 0 applications; `read` (the public postings) is unchanged; `#today` redirects to `#start` from the bare address; the geocoder setting is back to its default.

---

## 9. Things that go wrong on purpose

For each case, do the trigger, then check the app says the words in the table and the rest keeps working.

### 9.1 golem stopped

Trigger: stop the golem daemon (and the server's lazy link will fail). Reload the app.

| Where | You should see |
| --- | --- |
| Start: **Read my CV** | "golem is not reachable. &lt;reason>" and "Your form is kept. Try again, or fill the profile in by hand; the rest of newmonday works without golem." The CV is stored anyway. |
| Today | A note "golem is not reachable: &lt;reason>. A night still reads the feeds; it says that scoring was skipped." |
| A night with **run now** | Feeds are read; the job-site step is "skipped: golem is not reachable (...)"; the pick and scoring steps are "skipped: scoring skipped: golem is not reachable (...)". No model call. |
| Under the list | "golem is not available: &lt;reason>. Scoring and the job-site search wait for it." Buttons stay clickable and explain in place. |
| Studio | "golem is not available: &lt;reason>. Nothing can be prepared now." |
| Pack | "This pack is waiting for golem" with **Build now**; pressing it again says "Asked again: golem is still not available (...). Start golem, then press the button once more." Notes, floor and debriefs still work. |
| Stories | "golem is not available...". You can still write stories. |
| Drill | The panel says so. **Send** still saves your answer and marks the question practised, "with a note that there is no reply and no feedback"; **Mark practised** appears. |
| Thank-you | "golem is not available, so the note is not written yet. ... Your debrief is saved." with **Draft the note now**. |

Check: start golem again and the same buttons now work, no restart of newMonday needed.

### 9.2 A job site unreachable

Trigger: block `back.startupjobs.cz` (hosts file or firewall), or run with the machine offline, then **Search more sources**.

| Where | You should see |
| --- | --- |
| Search block | "Search finished, StartupJobs.cz failed" with the site's line "failed: &lt;reason>"; the other site's result is shown. |
| Sources > Job sites | **Last search** shows "failed" in red with the reason. |
| Night | The job-site step is "done" if at least one site worked, "failed" only if every site tried failed. The night does not stop. The reason is in the step, not in the brief. |
| Cap | A failed call that never reached the site does not use a search ("Searches today" does not rise). |

### 9.3 No web rules

Trigger: remove the two `[[rule]]` blocks for `web_search` and `web_fetch` in `~/.golem/config.toml`. Then build a pack, prepare an application, or run a night with offices (**$**; the calls end at once).

| Where | You should see |
| --- | --- |
| Pack | The research is missing: "golem's researcher may not use the web: allow web_search and web_fetch in golem (golem/README.md)". The pack still has questions written from what the app knows; Ready says "company not read". |
| Studio, Research tab | The same sentence where the research would be. The draft is still written. |
| Night, "Find offices and place the jobs" | The note names the refusal; the night stops reading offices after the first refusal and records nothing for that company, so the company is read again once the web is allowed. |
| Sources > Overview and Job sites | The sentence "Researcher ..." appears. |
| `GET /api/health` | `"researcher":"refused"`. |

Put the rules back; the next run sets `researcher` to `ok`.

### 9.4 A bad model answer

You cannot make a real model fail on demand, so these are by reading. They are covered by tests; look for the words if one ever happens.

| Case | You should see |
| --- | --- |
| A night where no score could be used | Step 4 failed: "the model's answers could not be used" or "golem returned no usable score". The next night tries again with what is still unscored. |
| Some postings fail | "N postings could not be scored" in the night line; the others are saved. |
| Scoring batch | A failed item shows its reason in its line and does not stop the batch. If golem takes no run at all: "Stopped early: ...". |
| Intake | The profile is shown for review; nothing is saved until **Looks right, save it**. |
| Pack | The writer is asked again once; if still bad the pack is "failed": "The build failed" with the last good pack below it and **Try again**. |
| Drill feedback | After a second bad try the turn shows the reply without feedback and says so ("There is no feedback for this answer."). |

### 9.5 Others worth a minute

| Trigger | You should see |
| --- | --- |
| Reload the page during a night | The night line picks up the running night and follows it. |
| Restart the server during a night | That night is marked failed: "the server stopped during this night". |
| Start a batch during a night, or **Run now** (Sources, Run) during a batch | "the night shift is running; wait until it ends" / "postings are being scored; the night shift waits until that ends". |
| Server not running | Today: "The server did not answer. Start it with `just run`." |
| Map blocked | "The map could not be loaded ... The list still works", **Try again**. |

---

## 10. Checklist

Tick as you go. Items marked **$** call a model.

**Setup**
- [ ] golem trusts the `golem/` folder; `golem workflow list` shows the workflows `ok`
- [ ] web rules for `web_search` and `web_fetch` are set
- [ ] `just run` starts; fresh data file; `#start` shows on the bare address
- [ ] old data moved aside (or `NEWMONDAY_DATA` set)

**First run**
- [ ] empty CV is refused with a clear line
- [ ] PDF and other file types are refused with the right line
- [ ] **$** Read my CV shows live steps, then a profile for review
- [ ] nothing is saved until the last step; **Save my profile and start the first search** starts one run and lands on Sources, Run; **Save only** lands on Today and starts none
- [ ] "What golem sees" blacks out the contact details
- [ ] fill it in by hand works without golem

**Night**
- [ ] **$** run now (Sources, Run): ends with a brief and a list; Today says "A search is running, step N of 6" meanwhile
- [ ] a second **run now** during a run says so and starts nothing
- [ ] Sources, Run shows past runs; a failed one is red with its step; Today keeps one line
- [ ] a server restart starts no run; a missed night is one line on Today
- [ ] the number of scored postings is at most the budget
- [ ] job sites: cap counts, switch off, **Search more sources** lines
- [ ] offices and map pins appear; the address lookup can be switched off

**Today**
- [ ] all four scopes change the list and the counts
- [ ] verdict filters and both orders
- [ ] list, list + map, map, and the choice survives a reload
- [ ] map: solid, dashed, several, clusters, trays, the narrowing chip
- [ ] drawer: reasons, gaps, where, text, flags, Escape, focus back
- [ ] **To pipeline**, **Not for me**, **Bring it back**
- [ ] **$** **Score the best 10**, **Stop**
- [ ] "Needs you" and the header count agree

**Applying**
- [ ] add by hand, drag, keyboard move, "Move to", History
- [ ] next date today shows "due today"; past shows "overdue"; both count on Today
- [ ] **$** Prepare: draft with four tabs; **Keep it**; copy and save buttons
- [ ] **$** **Change it** revises once; **Drop it**; **Cancel**
- [ ] card says "draft ready"

**Interview prep**
- [ ] set a date from the list and from the card
- [ ] **$** pack builds, Ready bar moves with your actions
- [ ] stories: add, edit, delete, **$** draft from CV
- [ ] **$** drill: reply, feedback, length rule, **Answer again**, **Skip**, finish
- [ ] debrief saved; **$** thank-you note drafted and copied
- [ ] print the one-pager has no floor

**Sources**
- [ ] funnel numbers match `/api/stats` and Today
- [ ] feeds, job sites, companies (follow and unfollow), postings, places not read

**Profile**
- [ ] edit, impact line, **Save profile**, version, "old score"
- [ ] night settings change the "next sweep" line, which links to Sources, Run
- [ ] export file has every section
- [ ] delete everything needs the exact words; the app returns to `#start`; public postings stay

**Wrong on purpose**
- [ ] golem stopped: every screen says so and keeps working
- [ ] a job site down: named in place, the other still works
- [ ] no web rules: the researcher sentence appears, packs still build

## Where to report a bug

Open a sub-issue in the bugs bucket, [MilanPavel/golem#2119](https://github.com/MilanPavel/golem/issues/2119). Give: the scenario number and step, what you did, what you saw, what you expected, and the night line or the red message word for word. Do not paste a real CV or any personal data.
