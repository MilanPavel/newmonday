# golem/workflows/mcp_scout.py
"""Wanted roles, a home place and remote yes or no in; postings from two job sites' MCP servers out.

Only `run.tool` is used: no agent and no model is called. Plain Python per site builds each call
and reads each answer, because every site names its search options differently. Each site gets a
few searches (`searches`, at most 6), then the full text of the best few (`reads`). A site that fails is
named in `errors`; the other still answers. Nothing is stored here.

Sites (config.toml, `[mcp.<name>]`):
- startupjobs: search_offers, get_offer (marked read-only by the site).
- hitprace: search_jobs, get_job_public_content (not marked read-only; see docs/sources.md).
"""

import html
import json
import re
from typing import Any

from pydantic import BaseModel, Field

from golem.workflow import Run, WorkflowError, workflow

STARTUPJOBS = "startupjobs"
HITPRACE = "hitprace"
PAGE = 10
"""Results asked for in one search. The site's own page; no second page is read."""


class Input(BaseModel):
    roles: list[str] = Field(min_length=1, max_length=5)
    place: str = ""
    remote: bool = False
    searches: int = Field(default=2, ge=1, le=6)
    reads: int = Field(default=3, ge=0, le=5)
    sites: list[str] | None = Field(default=None, max_length=2)
    """Only these sites are searched (`startupjobs`, `hitprace`); all of them when absent. A site the
    app switched off is left out here, so it is never called."""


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


def startupjobs_args(role: str, place: str, remote: bool) -> dict[str, Any]:
    if remote:
        return {"query": role, "locationPreferences": ["remote"], "itemsPerPage": PAGE}
    return {"query": f"{role} {place}".strip(), "itemsPerPage": PAGE}


def hitprace_args(role: str, place: str, remote: bool) -> dict[str, Any]:
    args: dict[str, Any] = {"q": role[:80], "page_size": PAGE}
    if place and not remote:
        args["location"] = place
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


def best(hits: list[Hit], count: int) -> list[Hit]:
    """Distinct hits in the order the site ranked them, full matches before partial ones."""
    seen: set[str] = set()
    distinct: list[Hit] = []
    for hit in hits:
        if hit.ref not in seen:
            seen.add(hit.ref)
            distinct.append(hit)
    return ([h for h in distinct if h.full] + [h for h in distinct if not h.full])[:count]


# --- the workflow ---------------------------------------------------------------------------


@workflow(
    inputs={"roles": list, "place": str, "remote": bool, "searches": int, "reads": int, "sites": list},
    title="Scout job sites over MCP",
    description="Searches StartupJobs.cz and Hitprace.cz for wanted roles and reads the best few. No model.",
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

    async def call(tool: str, key: str, counts: str | None = None, **args: Any) -> dict[str, Any] | None:
        """`counts` is the site's feed name for a search call: it is counted when it reached the site."""
        try:
            text = await run.tool(tool, key=key, **args)
        except WorkflowError as exc:
            if counts and not golem_side(str(exc)):
                made[counts] = made.get(counts, 0) + 1
            errors.append(f"{key}: {str(exc)[:300]}")
            return None
        if counts:
            made[counts] = made.get(counts, 0) + 1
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

    return Output(postings=postings, found=found, errors=errors, searches_made=made, searches=searches).model_dump(mode="json")
