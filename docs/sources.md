# Job sources over MCP

Two Czech job sites publish an MCP server. `golem/workflows/mcp_scout.py` uses both (ticket golem#2097, step 22.15). Read 2026-11-30. This is what the sites say and what was seen, not legal advice. The terms were read through a page fetcher that summarises, so the quoted clauses are worth one look on the sites before anything is built on them.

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
