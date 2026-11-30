# golem/workflows/mcp_scout.py
"""Wanted roles, a home place and remote yes or no in; postings from four job sites' MCP servers out.

Only `run.tool` is used: no agent and no model is called. Plain Python per site builds each call
and reads each answer, because every site names its search options differently. Each site gets a
few searches (`searches`, at most 6), then the full text of the best few (`reads`). A site that fails is
named in `errors`; the others still answer. Nothing is stored here.

Sites (config.toml, `[mcp.<name>]`):
- startupjobs: search_offers, get_offer (marked read-only by the site).
- hitprace: search_jobs, get_job_public_content (not marked read-only; see docs/sources.md).
- jobicy: search_jobs, get_job (marked read-only by the site). Remote jobs only; JSON answers.
- himalayas: search_jobs, get_job_details (marked read-only by the site). Remote jobs only; the answers are
  plain text (emoji lines, markdown), read by `himalayas_hits` and `himalayas_text`.
"""

import html
import json
import re
from typing import Any

from pydantic import BaseModel, Field

from golem.workflow import Run, WorkflowError, workflow

STARTUPJOBS = "startupjobs"
HITPRACE = "hitprace"
JOBICY = "jobicy"
HIMALAYAS = "himalayas"
REMOTE_ONLY = (JOBICY, HIMALAYAS)
"""Boards that list remote jobs only: a place search and a remote search would ask the same thing, so each role gets one search."""
PAGE = 10
"""Results asked for in one search. The site's own page; no second page is read."""


class Input(BaseModel):
    roles: list[str] = Field(min_length=1, max_length=5)
    place: str = ""
    remote: bool = False
    searches: int = Field(default=2, ge=1, le=6)
    reads: int = Field(default=3, ge=0, le=5)
    country: str = Field(default="", max_length=2)
    """The home country as a two-letter code ("CZ"); the remote-only boards use it to ask for jobs open
    to that country. Empty: they are asked for Europe (Jobicy) or everything (Himalayas)."""
    sites: list[str] | None = Field(default=None, max_length=4)
    """Only these sites are searched (`startupjobs`, `hitprace`, `jobicy`, `himalayas`); all of them when
    absent. A site the app switched off is left out here, so it is never called."""


class Posting(BaseModel):
    id: str
    title: str
    company: str = ""
    link: str
    place: str = ""
    text: str = ""
    source: str
    posted: str = ""


class Search(BaseModel):
    """One search call: what was asked and what it gave. `fresh` counts the hits no earlier search of this run on the site had."""

    site: str
    query: str
    place: str = ""
    remote: bool = False
    found: int = 0
    fresh: int = 0


class Output(BaseModel):
    postings: list[Posting]
    found: dict[str, int]
    errors: list[str]
    searches_made: dict[str, int] = {}
    """Per site (`mcp:<site>`): the search calls that really reached the site. A call golem refused
    or did not have (unknown tool, denied, not approved) is not one; a call the site answered with an
    error, or that timed out there, is. The app counts these against the day's cap."""
    searches: list[Search] = []
    """Each search call in order: its words, place, how many hits it gave and how many were new in this run."""


class Hit(BaseModel):
    """What a search card says; the text comes from the read."""

    ref: str
    posting: Posting
    full: bool = True


# --- the searches: what each site is asked ---------------------------------------------------


def plan(given: Input) -> list[tuple[str, bool]]:
    """(role, remote) for each search of one site, at most `searches`: a place search for each
    role, then, when remote is wanted, a remote search for it."""
    wanted: list[tuple[str, bool]] = []
    for role in given.roles:
        wanted.append((role.strip(), False))
        if given.remote:
            wanted.append((role.strip(), True))
    return wanted[: given.searches]


def plan_remote(given: Input) -> list[tuple[str, bool]]:
    """(role, True) for each search of a remote-only board, at most `searches`: one search a role."""
    return [(role.strip(), True) for role in given.roles][: given.searches]


def startupjobs_args(role: str, place: str, remote: bool) -> dict[str, Any]:
    if remote:
        return {"query": role, "locationPreferences": ["remote"], "itemsPerPage": PAGE}
    return {"query": f"{role} {place}".strip(), "itemsPerPage": PAGE}


def hitprace_args(role: str, place: str, remote: bool) -> dict[str, Any]:
    args: dict[str, Any] = {"q": role[:80], "page_size": PAGE}
    if place and not remote:
        args["location"] = place
    return args


HIMALAYAS_COUNTRY = {
    "CZ": "Czechia", "SK": "Slovakia", "PL": "Poland", "DE": "Germany", "AT": "Austria", "HU": "Hungary",
    "GB": "United Kingdom", "IE": "Ireland", "NL": "Netherlands", "FR": "France", "ES": "Spain",
    "IT": "Italy", "PT": "Portugal", "SE": "Sweden", "CH": "Switzerland", "US": "United States", "CA": "Canada",
}  # fmt: skip
"""The country word Himalayas filters by. Only "Czechia" was tried against the site; a code not listed gives no country filter."""
EUROPEAN = {"CZ", "SK", "PL", "DE", "AT", "HU", "GB", "IE", "NL", "FR", "ES", "IT", "PT", "SE", "CH"}


def jobicy_args(role: str, country: str) -> dict[str, Any]:
    """Jobicy's `geo` is a slug of its own list; "europe" was accepted by the site. A home outside Europe asks for no geo."""
    args: dict[str, Any] = {"query": role[:80], "limit": PAGE}
    if not country or country.upper() in EUROPEAN:
        args["geo"] = "europe"
    return args


def himalayas_args(role: str, country: str) -> dict[str, Any]:
    args: dict[str, Any] = {"keyword": role[:80]}
    name = HIMALAYAS_COUNTRY.get(country.upper())
    if name:
        args["country"] = name  # jobs open to that country, and the ones open worldwide
    return args


# --- which calls reached a site -------------------------------------------------------------

GOLEM_SIDE = (
    "unknown tool",  # golem has no such tool (the MCP server is not set up)
    "is denied by",  # a rule denied the call
    "needs the user's approval",  # a rule asks, and nobody could answer
    "was not approved",  # the person said no
    "cannot ask for approval",  # a helper's call that needs approval
    "run.tool is not available",  # this golem has no tools for workflows
    "is not connected",  # golem's MCP server is not connected (golem's own text: "MCP server '<x>' is not connected: <why>")
)


def golem_side(message: str) -> bool:
    """True when golem refused the call or did not have the tool: the request never reached the site.
    Any other error (the site's own error answer, a timeout, a bad reply) did reach it."""
    low = message.lower()
    return any(marker in low for marker in GOLEM_SIDE)


# --- reading an answer --------------------------------------------------------------------


def parse(text: str) -> dict[str, Any]:
    loaded = json.loads(text)
    if not isinstance(loaded, dict):
        raise ValueError("the answer is not an object")
    return loaded  # pyright: ignore[reportUnknownVariableType]


def lang(value: Any) -> str:
    """A text the site gives by language ({"cs": ..., "en": ...}); Czech first."""
    if isinstance(value, dict):
        return str(value.get("cs") or value.get("en") or "")  # pyright: ignore[reportUnknownMemberType]
    return "" if value is None else str(value)


def plain(markup: str) -> str:
    """HTML as plain text: block ends become line breaks, list items get a dash."""
    text = re.sub(r"(?i)<li[^>]*>", "\n- ", markup)
    text = re.sub(r"(?i)</(p|div|h[1-6]|ul|ol|tr)>|<br\s*/?>", "\n", text)
    text = html.unescape(re.sub(r"<[^>]+>", "", text)).replace("\xa0", " ")
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def startupjobs_hits(answer: dict[str, Any]) -> list[Hit]:
    hits: list[Hit] = []
    for item in answer.get("member", []):
        offer_id = item.get("id")
        title = lang(item.get("name"))
        if offer_id is None or not title:
            continue
        slug = lang(item.get("slug"))
        places = [lang(loc.get("name")) for loc in item.get("locations", [])]
        if "remote" in item.get("locationPreferences", []):
            places.append("Remote")
        hits.append(
            Hit(
                ref=str(offer_id),
                full=not item.get("isPartialMatch", False),
                posting=Posting(
                    id=f"{STARTUPJOBS}:{offer_id}",
                    title=title,
                    company=str((item.get("company") or {}).get("name", "")),
                    link=f"https://www.startupjobs.cz/nabidka/{offer_id}/{slug}",
                    place="; ".join(p for p in places if p),
                    source=f"mcp:{STARTUPJOBS}",
                ),
            )
        )
    return hits


def startupjobs_text(answer: dict[str, Any]) -> tuple[str, str]:
    """(text, posted) of one offer. An offer that is not published has no text."""
    if answer.get("state") != "published":
        return "", ""
    text = plain(lang(answer.get("description")))
    return text, str(answer.get("publishedAt", ""))[:10]


def hitprace_hits(answer: dict[str, Any], remote: bool) -> list[Hit]:
    hits: list[Hit] = []
    for card in answer.get("jobs", []):
        attributes = card.get("attributes") or {}
        if remote and attributes.get("workplace") != "remote":
            continue
        job_id = card.get("id")
        if job_id is None or not card.get("title"):
            continue
        place = str((card.get("location") or {}).get("name", ""))
        if attributes.get("workplace") == "remote":
            place = f"{place}; Remote" if place else "Remote"
        hits.append(
            Hit(
                ref=str(job_id),
                posting=Posting(
                    id=f"{HITPRACE}:{job_id}",
                    title=str(card["title"]),
                    company=str((card.get("employer") or {}).get("name", "")),
                    link=str(card.get("url", "")),
                    place=place,
                    source=f"mcp:{HITPRACE}",
                    posted=str(card.get("date_posted", ""))[:10],
                ),
            )
        )
    return hits


def hitprace_text(answer: dict[str, Any]) -> str:
    """The job's markdown without its front matter and the reply link."""
    text = str(answer.get("markdown", ""))
    text = re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.DOTALL)
    text = re.sub(r"\n\[[^\]]*\]\(/apply/[^)]*\)\s*\Z", "", text)
    return text.strip()


def jobicy_hits(answer: dict[str, Any]) -> list[Hit]:
    """Jobicy's compact search: `jobs`, each with an id, the Jobicy page, title, company, the one region or country it is open to (`jobGeo`)."""
    hits: list[Hit] = []
    for card in answer.get("jobs", []):
        job_id = card.get("id")
        title = str(card.get("jobTitle") or "")
        link = str(card.get("url") or "")
        if job_id is None or not title or not link:
            continue
        geo = str(card.get("jobGeo") or "").strip()
        hits.append(
            Hit(
                ref=str(job_id),
                posting=Posting(
                    id=f"{JOBICY}:{job_id}",
                    title=title,
                    company=str(card.get("companyName") or ""),
                    link=link,
                    place=f"{geo}; Remote" if geo else "Remote",
                    source=f"mcp:{JOBICY}",
                    posted=str(card.get("pubDate") or "")[:10],
                ),
            )
        )
    return hits


def jobicy_text(answer: dict[str, Any]) -> tuple[str, str]:
    """(text, posted) of one job: its description as plain text."""
    job = answer.get("job") or {}
    return plain(str(job.get("jobDescription") or "")), str(job.get("pubDate") or "")[:10]


HIMALAYAS_PAGE = "https://himalayas.app/companies"
CARD_SLUGS = re.compile(r'company_slug\s+"([^"]+)",\s*job_slug\s+"([^"]+)"')


def himalayas_link(company: str, job: str) -> str:
    """The job's own page on Himalayas, without the tracking query the site adds."""
    return f"{HIMALAYAS_PAGE}/{company}/jobs/{job}"


def himalayas_hits(text: str) -> list[Hit]:
    """Himalayas answers a search in text: one block a job, split by `---`: a title line, the company, a line `<type> • <where>`, `Posted <date>` and the two slugs. A title is cut at about 80 characters, so the read gives the whole one."""
    hits: list[Hit] = []
    for block in text.split("\n---\n"):
        slugs = CARD_SLUGS.search(block)
        title = re.search(r"^\W*\*\*(.+?)\*\*\s*$", block, flags=re.MULTILINE)
        if not slugs or not title:
            continue
        company_line = re.search(r"^\U0001f3e2 (?!\*\*)(.+)$", block, flags=re.MULTILINE)
        where = next(
            (m for m in (re.match(r"^[^\U0001f680\U0001f3e2]*?\u2022\s*(.+)$", line) for line in block.split("\U0001f4c5")[0].splitlines()) if m),
            None,
        )
        posted = re.search(r"Posted (\d{4}-\d{2}-\d{2})", block)
        place = (where.group(1) if where else "").replace("\U0001f30d", "").strip()
        company, job = slugs.groups()
        hits.append(
            Hit(
                ref=f"{company}/{job}",
                posting=Posting(
                    id=f"{HIMALAYAS}:{company}/{job}",
                    title=title.group(1).strip(),
                    company=(company_line.group(1) if company_line else "").replace("\u2705", "").strip(),
                    link=himalayas_link(company, job),
                    place=f"{place}; Remote" if place else "Remote",
                    source=f"mcp:{HIMALAYAS}",
                    posted=posted.group(1) if posted else "",
                ),
            )
        )
    return hits


def himalayas_text(text: str) -> dict[str, str]:
    """The read of one job (markdown): its title, company, where, posted date and the description, without the links part."""
    title = re.search(r"^# (.+)$", text, flags=re.MULTILINE)
    company = re.search(r"^\U0001f3e2 \*\*(.+?)\*\*", text, flags=re.MULTILINE)
    where = re.search(r"^\*\*Location:\*\* (.+)$", text, flags=re.MULTILINE)
    posted = re.search(r"^\*\*Posted:\*\* (\d{4}-\d{2}-\d{2})", text, flags=re.MULTILINE)
    body = re.search(r"^## Job Description\s*\n(.*?)(?=^## Links|\Z)", text, flags=re.MULTILINE | re.DOTALL)
    return {
        "title": title.group(1).strip() if title else "",
        "company": company.group(1).strip() if company else "",
        "place": where.group(1).strip() if where else "",
        "posted": posted.group(1) if posted else "",
        "text": re.sub(r"\n{3,}", "\n\n", body.group(1)).strip() if body else "",
    }


def best(hits: list[Hit], count: int, roles: list[str] | None = None) -> list[Hit]:
    """Distinct hits in the order the site ranked them, full matches before partial ones. With `roles`
    (the remote-only boards, whose searches also give unrelated jobs), a hit whose title shares more words with a role comes first."""
    seen: set[str] = set()
    distinct: list[Hit] = []
    for hit in hits:
        if hit.ref not in seen:
            seen.add(hit.ref)
            distinct.append(hit)
    ordered = [h for h in distinct if h.full] + [h for h in distinct if not h.full]
    if roles:
        words = {w for r in roles for w in re.findall(r"[a-z0-9+#]{3,}", r.lower())}
        ordered.sort(key=lambda h: -len(words & set(re.findall(r"[a-z0-9+#]{3,}", h.posting.title.lower()))))
    return ordered[:count]


# --- the workflow ---------------------------------------------------------------------------


@workflow(
    inputs={"roles": list, "place": str, "remote": bool, "searches": int, "reads": int, "country": str, "sites": list},
    title="Scout job sites over MCP",
    description="Searches StartupJobs.cz, Hitprace.cz, Jobicy and Himalayas for wanted roles and reads the best few. No model.",
)
async def mcp_scout(run: Run) -> dict[str, Any]:
    given = Input.model_validate(run.inputs)
    errors: list[str] = []
    found: dict[str, int] = {}
    postings: list[Posting] = []
    made: dict[str, int] = {}
    searches: list[Search] = []

    def record(site: str, query: str, place: str, remote: bool, got: dict[str, Any] | None, hits: list[Hit], seen: list[Hit]) -> None:
        known = {h.ref for h in seen}
        searches.append(
            Search(site=f"mcp:{site}", query=query, place="" if remote else place, remote=remote, found=len({h.ref for h in hits}), fresh=len({h.ref for h in hits} - known))
        )

    async def call(tool: str, key: str, counts: str | None = None, *, text_answer: bool = False, **args: Any) -> dict[str, Any] | None:
        """`counts` is the site's feed name for a search call: it is counted when it reached the site.
        `text_answer`: the site answers in plain text (Himalayas); it comes back as `{"text": ...}`."""
        try:
            text = await run.tool(tool, key=key, **args)
        except WorkflowError as exc:
            if counts and not golem_side(str(exc)):
                made[counts] = made.get(counts, 0) + 1
            errors.append(f"{key}: {str(exc)[:300]}")
            return None
        if counts:
            made[counts] = made.get(counts, 0) + 1
        if text_answer:
            return {"text": text}
        try:
            return parse(text)
        except ValueError as exc:  # the site answered, with something unreadable
            errors.append(f"{key}: {str(exc)[:300]}")
            return None

    def wanted(site: str) -> bool:
        return given.sites is None or site in given.sites

    sj: list[Hit] = []
    for n, (role, remote) in enumerate(plan(given) if wanted(STARTUPJOBS) else [], start=1):
        args = startupjobs_args(role, given.place, remote)
        got = await call(f"mcp__{STARTUPJOBS}__search_offers", f"sj search {n}", f"mcp:{STARTUPJOBS}", **args)
        hits_n = startupjobs_hits(got) if got is not None else []
        record(STARTUPJOBS, role, given.place, remote, got, hits_n, sj)
        sj += hits_n
    if wanted(STARTUPJOBS):
        made.setdefault(f"mcp:{STARTUPJOBS}", 0)
        found[f"mcp:{STARTUPJOBS}"] = len({h.ref for h in sj})
    for hit in best(sj, given.reads):
        got = await call(f"mcp__{STARTUPJOBS}__get_offer", f"sj read {hit.ref}", id=int(hit.ref))
        if got is not None:
            text, posted = startupjobs_text(got)
            if text:
                postings.append(hit.posting.model_copy(update={"text": text, "posted": posted}))

    hp: list[Hit] = []
    for n, (role, remote) in enumerate(plan(given) if wanted(HITPRACE) else [], start=1):
        args = hitprace_args(role, given.place, remote)
        got = await call(f"mcp__{HITPRACE}__search_jobs", f"hp search {n}", f"mcp:{HITPRACE}", **args)
        hits_n = hitprace_hits(got, remote) if got is not None else []
        record(HITPRACE, role, given.place, remote, got, hits_n, hp)
        hp += hits_n
    if wanted(HITPRACE):
        made.setdefault(f"mcp:{HITPRACE}", 0)
        found[f"mcp:{HITPRACE}"] = len({h.ref for h in hp})
    for hit in best(hp, given.reads):
        got = await call(f"mcp__{HITPRACE}__get_job_public_content", f"hp read {hit.ref}", id=hit.ref)
        if got is not None:
            text = hitprace_text(got)
            if text:
                postings.append(hit.posting.model_copy(update={"text": text}))

    jb: list[Hit] = []
    for n, (role, remote) in enumerate(plan_remote(given) if wanted(JOBICY) else [], start=1):
        got = await call(f"mcp__{JOBICY}__search_jobs", f"jb search {n}", f"mcp:{JOBICY}", **jobicy_args(role, given.country))
        hits_n = jobicy_hits(got) if got is not None else []
        record(JOBICY, role, "", remote, got, hits_n, jb)
        jb += hits_n
    if wanted(JOBICY):
        made.setdefault(f"mcp:{JOBICY}", 0)
        found[f"mcp:{JOBICY}"] = len({h.ref for h in jb})
    for hit in best(jb, given.reads, given.roles):
        got = await call(f"mcp__{JOBICY}__get_job", f"jb read {hit.ref}", id=int(hit.ref))
        if got is not None:
            text, posted = jobicy_text(got)
            if text:
                postings.append(hit.posting.model_copy(update={"text": text, "posted": posted or hit.posting.posted}))

    hm: list[Hit] = []
    for n, (role, remote) in enumerate(plan_remote(given) if wanted(HIMALAYAS) else [], start=1):
        got = await call(f"mcp__{HIMALAYAS}__search_jobs", f"hm search {n}", f"mcp:{HIMALAYAS}", text_answer=True, **himalayas_args(role, given.country))
        hits_n = himalayas_hits(got["text"]) if got is not None else []
        record(HIMALAYAS, role, "", remote, got, hits_n, hm)
        hm += hits_n
    if wanted(HIMALAYAS):
        made.setdefault(f"mcp:{HIMALAYAS}", 0)
        found[f"mcp:{HIMALAYAS}"] = len({h.ref for h in hm})
    for hit in best(hm, given.reads, given.roles):
        company, job = hit.ref.split("/", 1)
        got = await call(f"mcp__{HIMALAYAS}__get_job_details", f"hm read {hit.ref}", text_answer=True, company_slug=company, job_slug=job)
        if got is not None:
            read = himalayas_text(got["text"])
            if read["text"]:
                update = {"text": read["text"], "posted": read["posted"] or hit.posting.posted}
                for key in ("title", "company"):
                    if read[key]:
                        update[key] = read[key]
                if read["place"]:
                    update["place"] = f"{read['place']}; Remote"
                postings.append(hit.posting.model_copy(update=update))

    return Output(postings=postings, found=found, errors=errors, searches_made=made, searches=searches).model_dump(mode="json")
