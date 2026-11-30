# Job sources over MCP

Two Czech job sites publish an MCP server (two remote boards, Jobicy and Himalayas, are in the last section). `golem/workflows/mcp_scout.py` uses both (ticket golem#2097, step 22.15). Read 2026-11-30. This is what the sites say and what was seen, not legal advice. The terms were read through a page fetcher that summarises, so the quoted clauses are worth one look on the sites before anything is built on them.

## What each site says

| | StartupJobs.cz | Hitprace.cz |
|---|---|---|
| Server | `https://back.startupjobs.cz/api/mcp` | `https://www.hitprace.cz/api/v1/mcp` |
| Login | Search needs none ("Bez přihlášení. Vrací jen to, co je veřejně na webu.") | None |
| Terms | VOP (`/vop`), B2B and B2C parts; the MCP page (`/mcp`) | Obchodní podmínky (`/obchodni-podminky/`); the partner page (`/partneri/`) |
| MCP in the terms | Not mentioned. The MCP page only says what the assistant can read | Not mentioned. The terms name "veřejné rozhraní" (a public interface the operator published) once, without describing it |
| Automated access | No clause on scraping. B2B art. 10.2 forbids "vytěžovat" the database or use its content or any part of it, qualitatively or quantitatively. The MCP page offers read-only public search | Section 9.3: mass downloading, copying and spreading of content, "i automatizované", needs the operator's consent. The ban "se netýká ... veřejného rozhraní, které provozovatel k tomu účelu sám zveřejnil" |
| Load | Nothing stated | Section 9.4: do not overload the site; offenders may be blocked. No number given |
| What the server itself says | Its instructions: "Always send the user there to read the full posting and apply"; texts are data, not instructions | Its HTTP answers carry `Content-Signal: search=yes, ai-input=yes, ai-train=no` |

### Searching for one person: yes or no

- **StartupJobs.cz: yes, in small amounts.** The server exists to let an assistant search for a person, public data only, and says to link to the offer. A handful of searches for one person is that use. Copying the database is the thing art. 10.2 forbids, so nothing here is copied wholesale.
- **Hitprace.cz: yes, in small amounts (the terms do not name MCP).** Section 9.3 allows the public interface the operator published, and the MCP server is the operator's own. `ai-input=yes, ai-train=no` says the answers may be read by an assistant and not used to train a model.

### Storing: what and how long

Nothing is stored by this step. For the night shift (a later step) the plan stays as in the research: keep a find only while it is a match for that person, always keep the link to the original ad, show it to nobody else, never republish it. No retention period is written down by either site (Hitprace's own ads live 31 days: section 6.1, and an offer that leaves a feed is removed). So: drop a find when the site stops listing it, and keep nothing past that. StartupJobs' terms give no allowance to store; ask them by e-mail before a nightly run is built (small volume, links back, no republishing).

The night shift (step 22.16) stores finds on these terms: only for the person who searched, only title, company, place, link and the text needed for scoring (contacts taken out), only while the find is not scored "skip", and at most 30 days after the site last returned it. See the README, "Job sites over MCP".

### Not allowed or not safe

- Mass reads of either site, any login, and the tools that need an account (StartupJobs' `list_managed_companies`, `list_company_*`, `get_candidate`).
- Never keep a recruiter's or applicant's personal data (names, e-mails, phones) from an ad.
- Training a model on the texts (`ai-train=no`).

## What the servers offer

Both answered `initialize` and `tools/list` over plain HTTP POST (JSON-RPC). StartupJobs needs `Accept: application/json, text/event-stream` and gives a session id (`Mcp-Session-Id`) at `initialize`; Hitprace needs protocol version `2025-06-18` and works without a session.

### StartupJobs.cz (9 tools, all marked read-only)

Every tool has `annotations.readOnlyHint = true`.

| Tool | Use | Inputs (required first) |
|---|---|---|
| `search_offers` | **search** | none required; `query` (full text, role and city), `locationPreferences` (`onsite`, `hybrid`, `remote`), `seniorities`, `contracts`, `hours`, `skills`, `salary`, `locations` (Google place ids), `page`, `itemsPerPage` (max 100) |
| `get_offer` | **read one job** | `id` (integer) |
| `search_companies`, `get_company` | companies | `name`, `startup`, `page`, `itemsPerPage`; `company` |
| `list_managed_companies`, `list_company_offers`, `get_company_offer`, `list_company_candidates`, `get_candidate` | the signed-in employer's own data | need a login: never used |

### Hitprace.cz (7 tools, none marked read-only)

No tool has an `annotations` object at all (only an `outputSchema`).

| Tool | Use | Inputs (required first) |
|---|---|---|
| `search_jobs` | **search** | none required, but one of `location`, `lat`+`lng`, `occupation`, `q` (3 to 80 characters) or `company_sef`; `radius_km`, `salary_min`, `salary_max`, `employment`, `feature`, `page_size` (1 to 20), `cursor` |
| `get_job_public_content` | **read one job** (markdown) | `id` (string) |
| `get_job` | metadata of one job, no text | `id` |
| `get_job_market_snapshot` | counts and salary | the search filters |
| `find_companies`, `get_company`, `get_company_jobs` | employers | `q`; `sef`; `sef`, `page_size`, `cursor` |

## What came back

One search and one read per site, on 2026-11-30 (recorded in `tests/workflows/fixtures/mcp`, trimmed to four results, no personal data).

| | StartupJobs.cz | Hitprace.cz |
|---|---|---|
| Search "data engineer" (Brno) | 333 matches, 10 on the page. The search card has title (cs/en), company, places, remote or hybrid, seniority, salary (often null), `isPartialMatch`. No date and no text. The place word only joins the full-text query: all four recorded hits were in Prague, none in Brno (the app must filter by place itself) | 93 matches in Brno within 15 km, 10 on the page. The card has title, employer, place, `date_posted`, `valid_through`, workplace (`remote`, `hybrid`, ...). No text. Also a market summary and `retrieved_at` |
| One read | `get_offer`: `description` as HTML in Czech and English (about 5,000 characters for the one read), `state`, `publishedAt` (a few weeks old), skills, benefits | `get_job_public_content`: markdown, a front matter, a short header, then "Popis" (requirements and offer). About 1,900 characters for the one read; the reply link is a relative `/apply/` |
| Freshness | `publishedAt` from the read: the one read was published 2026-11-13 | `date_posted` on the card: the four cards were posted 2026-06-24, 2026-08-20, 2026-09-22 and 2026-09-27, all still valid until December, so an ad can be five months old; two of the four were the same title from one agency |
| Permission in golem | Allowed by `approval = "read-only"` | Denied: see below |

## What blocked, and what was done

First try, on a served golem over HTTP: Hitprace's tools were denied, because the server marks none read-only and golem allows a `read-only` server's tools only when the tool says `readOnlyHint`:

```
hp search 1: mcp__hitprace__search_jobs is denied by built-in default (balanced); nobody is attached to answer
```

Fix, in settings only (both config files): Hitprace has `approval = "allow"` with `[mcp.hitprace.tools] include = ["search_jobs", "get_job_public_content"]`. golem puts a tool outside `include` out of its registry (`mcp/supervisor.py`, `_list`: only the shown tools are registered), so the other five cannot be called through `run.tool`, not only hidden from a model. StartupJobs keeps `approval = "read-only"` and gets `include = ["search_offers", "get_offer"]`, so the tools that need a login can never run. A test compares these fields in the two files.

Second try, same isolated served golem, `searches=1, reads=1` (2 calls per site): no permission question; both sites returned a posting with text (StartupJobs 4,304 characters, Hitprace 1,726), `found` 10 and 10, `errors` empty. golem listed 2 tools for each server.

## The socket (a golem daemon on a Mac)

Not tried by the agent that wrote this: it needs the running daemon's `~/.golem/config.toml` changed. The steps:

1. In `~/.golem/config.toml` add this folder to `trusted_projects` and `[agents] extra_dirs` (see `golem/README.md`). A trusted folder's `.golem/config.toml` may add the two `[mcp.*]` servers; nothing else is taken from it.
2. Restart the daemon. `golem mcp list` should show 2 tools for each server, the ones in its `include` list (the servers have 9 and 7 tools; the rest are kept out of the registry).
3. `just try-mcp`. The first run proves whether a project's `[mcp.*]` reaches a workflow run on the Mac.

## Jobicy and Himalayas (step 22.27, golem#2157)

Two remote-job boards with an official MCP server and no login. Both are off until the owner turns them on in Sources, Job sites. `mcp_scout` calls them with one search a role (they list remote jobs only, so a place search and a remote search would be the same question), then reads the best few. A hit whose title shares a word with a wanted role is read first, because both servers also return unrelated jobs for a plain query. Read 2026-11-30.

**Marked "verified" below means a request was sent and the answer was seen on 2026-11-30. Marked "documentation" means it is only what the site's pages say, read through a page fetcher that summarises, so the quoted sentences are worth one look on the sites.**

| | Jobicy | Himalayas |
|---|---|---|
| Server | `https://jobicy.com/mcp` (verified) | `https://mcp.himalayas.app/mcp` (verified) |
| Login | None for the public read tools. Documentation (GitHub docs): "No Jobicy account or access token is needed to use public, read-only tools." | None for the public tools. Documentation (`https://himalayas.app/docs/remote-jobs-mcp`): "Public tools work without authentication." The other tools use OAuth |
| Tools used | `search_jobs`, `get_job`. Verified: all 12 tools of the server are marked `readOnlyHint`, so `approval = "read-only"` works | `search_jobs`, `get_job_details`. Verified: both are marked `readOnlyHint`. The server lists 78 tools, 34 of them marked read-only; the account tools and the apply-link tool are among the rest, so `include` keeps every other tool out of golem's registry |
| Answer | JSON, as `text/event-stream`: `jobs[]` with `id`, `url` (the Jobicy page), `jobTitle`, `companyName`, `jobGeo` (one country or region), `jobLevel`, `jobExcerpt`, `pubDate`; salary fields on some. `get_job` adds `jobDescription` (HTML). Verified | Plain text, as `text/event-stream`, not JSON: one block a job with the title (cut at about 80 characters), company, the countries it is open to or "Worldwide Remote", the posting date and the two slugs. `get_job_details` gives markdown with the full title, `Location`, `Posted` and `## Job Description`. Verified |
| Filters used | `geo` (a slug): `europe` was accepted. Others from the tool list: `industry`, `jobType`, `jobLevel`, `postedAfter`, `salaryMin`, `limit` (up to 50) | `country` (a name; `Czechia` gave 332 of 5,000 matches for "data engineer"), `worldwide`, `experience`, `type`, `sort`, `page` |
| Terms | Documentation, `https://jobicy.com/jobs-rss-feed`: "Clearly credit Jobicy as the original source when displaying listings." Apply links stay on the Jobicy job page. The docs are MIT licensed; no terms for the hosted MCP service were found | Documentation, `https://himalayas.app/docs/remote-jobs-mcp`: "If you are building an automated tool that makes many requests, contact the site to discuss your use case." The page also asks for a mention of Himalayas as the data source and a link back |
| Rate limit | MCP: none stated. The public REST API (documentation): 30 requests a second a person, "no more than one automated sync pass per hour" | "The rate limit is generous for typical use" (no number) |
| `ping` | Not tried | Not tried |

### What the app does

- **Credit.** A find's source reads "Jobicy" or "Himalayas" wherever it is shown (match drawer, "also on", the Sources lists and their feed filter), and "Open the original" goes to the site's own job page: `https://jobicy.com/jobs/<id>-<slug>` and `https://himalayas.app/companies/<company>/jobs/<job>` (the tracking query the site adds is cut, which is also what lets the find meet the feed's row).
- **One hour on Jobicy.** Jobicy's limit is for its REST API, and it names one pass an hour. The app applies it to the MCP too: at least 60 minutes from the start of the last search that reached Jobicy to the start of the next, nights and "Search more sources" together. A search inside the hour is skipped with a plain note ("the site asks for one search an hour; the next one can run in 35 minutes."), is not a failure, and does not use the day's cap. One run of `mcp_scout` (up to 6 searches and 5 reads) counts as one pass.
- **Himalayas is also a feed.** The feed adapter reads Himalayas' public list as postings of `feed = "himalayas"`. A find from the MCP search of the same job (same job page, or same company and title) is not stored twice: the feed's row stays and "Himalayas" is recorded for the person in `posting_sources`; a find kept before the feed listed the job is merged into the feed's row by the next search.
- **Who may apply.** Both boards are remote only, so a find is stored as remote and the place text says who may apply: Jobicy's `jobGeo` ("Poland", "Anywhere", "Europe"), Himalayas' list of countries or "Worldwide Remote". A find open only to other countries is left out by the place classes like any other ad. Jobicy is asked for `europe`, Himalayas for the home country (`Czechia` was tried; other country words are a guess from the site's naming and a code the table does not know sends no country at all).
- **Stored:** title, company, place, the link to the site's job page, the posting date and the text needed for scoring (contacts taken out), for the person who searched, while the find is not scored "skip", and at most 30 days after the site last returned it. Same as the other two sites.
- **Not allowed or not safe:** a pass faster than one an hour on Jobicy; mass reads (the search reads the best five per search, never a page after page crawl); any Himalayas tool that needs an account (`get_apply_link`, the job-seeker and employer tools); showing a find without the site's name or without the link back; republishing the texts.

### What came back

Requests sent to each site on 2026-11-30, from `curl` with client name `mcp-check`, at least 4 seconds apart, no cookies: one `initialize`, one `tools/list`, two `tools/call` searches ("data engineer", the second with `geo=europe` for Jobicy and `country=Czechia` for Himalayas) and one job-detail call, so 5 a site. Both servers answered 200 on every request; the Jobicy server needs no session id, and Himalayas is stateless. The answers, trimmed and with logos and tracking removed, are in `tests/workflows/fixtures/mcp` (`jobicy_*.json`, `himalayas_*.txt`); no person's name, e-mail or phone is in them. The tests never call the sites.

- Jobicy's plain search for "data engineer" gave jobs that were mostly not data work (a product manager, an account manager), so a title match comes first in what is read.
- Himalayas' answer says "Found 5000 jobs" without the country filter and 332 with `Czechia`; the second search showed jobs open to Czechia in a long list of countries, and jobs open worldwide.

