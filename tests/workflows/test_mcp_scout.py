"""mcp_scout (#2097, #2157) against recorded answers of StartupJobs.cz, Hitprace.cz, Jobicy and Himalayas, no network.

The sites' MCP servers are replaced by a fake that gives back the recorded tool results
(``fixtures/mcp``, public job data only: no person's name, e-mail or phone). No model is given
to the service, so a model call would fail the run.
"""

# pyright: reportPrivateUsage=false
from __future__ import annotations

import asyncio
import json
import os
import tomllib
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any

import pytest

from golem.mcp.client import CallResult, McpTool
from golem.mcp.tools import mcp_tools
from golem.permissions.policy import Policy
from golem.store.database import Database
from golem.store.workflow_runs import WorkflowRuns
from golem.tools.registry import ArtifactPage, ToolRegistry
from golem.workflows.service import WorkflowService
from golem.workflows.tools import WorkflowTools
from test_workflows import NEWMONDAY, module

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "mcp"
SJ_TOOLS = ("search_offers", "get_offer")
HP_TOOLS = ("search_jobs", "get_job_public_content")
JB_TOOLS = ("search_jobs", "get_job")
HM_TOOLS = ("search_jobs", "get_job_details")
ASK = {"roles": ["data engineer"], "place": "Brno", "remote": True, "sites": ["startupjobs", "hitprace"]}
NEW = {"roles": ["data engineer"], "place": "Brno", "remote": True, "country": "CZ", "sites": ["jobicy", "himalayas"]}


def recorded(name: str) -> str:
    return json.dumps(json.loads((FIXTURES / name).read_text()), ensure_ascii=False)


def text(name: str) -> str:
    return (FIXTURES / name).read_text()


ANSWERS = {
    "search_offers": recorded("startupjobs_search.json"),
    "get_offer": recorded("startupjobs_offer.json"),
    "search_jobs": recorded("hitprace_search.json"),
    "get_job_public_content": recorded("hitprace_content.json"),
}
# The two new sites name a tool `search_jobs` like Hitprace, so their answers are kept by server.
SERVER_ANSWERS = {
    ("jobicy", "search_jobs"): recorded("jobicy_search.json"),
    ("jobicy", "get_job"): recorded("jobicy_job.json"),
    ("himalayas", "search_jobs"): text("himalayas_search.txt"),
    ("himalayas", "get_job_details"): text("himalayas_job.txt"),
}


class Artifacts:
    """Where a run keeps tool output over a few KB (a job's text is that big)."""

    def __init__(self) -> None:
        self.items: dict[str, str] = {}

    async def put(self, session_id: str, call_id: str | None, kind: str, text: str) -> str:
        del session_id, call_id, kind
        artifact_id = f"a{len(self.items) + 1}"
        self.items[artifact_id] = text
        return artifact_id

    async def read(
        self, session_id: str, artifact_id: str, offset: int, limit: int
    ) -> ArtifactPage | None:
        del session_id
        text = self.items.get(artifact_id)
        if text is None:
            return None
        return ArtifactPage(
            text=text[offset : offset + limit], offset=offset, size=len(text), kind="tool_output"
        )


class Sites:
    """All four servers: the recorded answer of each tool, and the calls made.

    A call of StartupJobs or Hitprace is recorded by its tool name ("search_offers"); a call of
    Jobicy or Himalayas by "<server>:<tool>", because their tools share names with Hitprace's."""

    def __init__(self) -> None:
        self.got: list[tuple[str, Mapping[str, object]]] = []

    async def call(self, name: str, args: Mapping[str, object]) -> CallResult:
        self.got.append((name, args))
        return CallResult(content=[{"type": "text", "text": ANSWERS[name]}], is_error=False)

    async def call_new(self, server: str, name: str, args: Mapping[str, object]) -> CallResult:
        self.got.append((f"{server}:{name}", args))
        return CallResult(content=[{"type": "text", "text": SERVER_ANSWERS[(server, name)]}], is_error=False)

    def caller(self, server: str) -> Any:
        if server in ("startupjobs", "hitprace"):
            return self.call

        async def call(name: str, args: Mapping[str, object]) -> CallResult:
            return await self.call_new(server, name, args)

        return call


def rules(denied: tuple[str, ...] = ()) -> str:
    out = ""
    for server, names in (("startupjobs", SJ_TOOLS), ("hitprace", HP_TOOLS), ("jobicy", JB_TOOLS), ("himalayas", HM_TOOLS)):
        for name in names:
            action = "deny" if server in denied else "allow"
            out += f'\n[[rule]]\ntool = "mcp__{server}__{name}"\naction = "{action}"\n'
    return out


@pytest.fixture
async def store(tmp_path: Path) -> AsyncIterator[WorkflowRuns]:
    async with Database.open(tmp_path / "golem.db") as db:
        yield WorkflowRuns(db)


class Rig:
    def __init__(self, store: WorkflowRuns, tmp_path: Path, denied: tuple[str, ...], sites: Sites | None = None) -> None:
        self.store = store
        self.sites = sites or Sites()
        config = tmp_path / "config.toml"
        config.write_text(rules(denied))
        tools = [
            *mcp_tools(
                "startupjobs",
                [McpTool(name=n, description=n, input_schema={"type": "object"}) for n in SJ_TOOLS],
                self.sites.caller("startupjobs"),
            ),
            *mcp_tools(
                "hitprace",
                [McpTool(name=n, description=n, input_schema={"type": "object"}) for n in HP_TOOLS],
                self.sites.call,
            ),
            *mcp_tools(
                "jobicy",
                [McpTool(name=n, description=n, input_schema={"type": "object"}) for n in JB_TOOLS],
                self.sites.caller("jobicy"),
            ),
            *mcp_tools(
                "himalayas",
                [McpTool(name=n, description=n, input_schema={"type": "object"}) for n in HM_TOOLS],
                self.sites.caller("himalayas"),
            ),
        ]
        self.service = WorkflowService(
            runs=store,
            user_dir=tmp_path / "user-workflows",
            user_file=config,
            trusted=lambda _p: True,
            broadcast=lambda _m: None,
            tools=WorkflowTools(
                registry=ToolRegistry(tools),
                policy=Policy(config, home=tmp_path),
                artifacts=Artifacts(),
            ),
        )

    async def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        path = NEWMONDAY / "workflows" / "mcp_scout.py"
        run_id = await self.store.create_run(
            f"{path}::mcp_scout",
            "mcp_scout",
            str(path),
            "2026-11-30T10:00:00Z",
            project=str(NEWMONDAY),
            inputs_json=json.dumps(inputs),
        )
        await self.store.set_run_session(run_id, "s_wf")
        self.service.launch(run_id)
        for _ in range(300):
            run = await self.store.get_run(run_id)
            if run is not None and run.status in ("done", "failed"):
                assert run.status == "done", run.error
                assert run.result_json is not None
                return json.loads(run.result_json)
            await asyncio.sleep(0.02)
        raise AssertionError("run never finished")

    async def failure(self, inputs: dict[str, Any]) -> str:
        path = NEWMONDAY / "workflows" / "mcp_scout.py"
        run_id = await self.store.create_run(
            f"{path}::mcp_scout", "mcp_scout", str(path), "2026-11-30T10:00:00Z",
            project=str(NEWMONDAY), inputs_json=json.dumps(inputs),
        )
        await self.store.set_run_session(run_id, "s_wf")
        self.service.launch(run_id)
        for _ in range(300):
            run = await self.store.get_run(run_id)
            if run is not None and run.status == "failed":
                return run.error or ""
            await asyncio.sleep(0.02)
        raise AssertionError("run never failed")


@pytest.fixture
async def rig(store: WorkflowRuns, tmp_path: Path) -> AsyncIterator[Rig]:
    made = Rig(store, tmp_path, ())
    yield made
    await made.service.aclose()


# --- the file and its configuration ---------------------------------------------------------


def mcp_tables(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text())["mcp"]


def test_both_config_files_list_the_same_servers() -> None:
    served = mcp_tables(NEWMONDAY / "config.toml")
    on_a_mac = mcp_tables(NEWMONDAY / ".golem" / "config.toml")
    assert served == on_a_mac
    assert set(served) == {"startupjobs", "hitprace", "jobicy", "himalayas"}
    for table in served.values():
        assert table["url"].startswith("https://")
    # Only the public read tools are exposed: a tool outside `include` is not in run.tool at all.
    assert served["startupjobs"]["approval"] == "read-only"
    assert served["startupjobs"]["tools"] == {"include": ["search_offers", "get_offer"]}
    assert served["hitprace"]["approval"] == "allow"
    assert served["hitprace"]["tools"] == {"include": ["search_jobs", "get_job_public_content"]}
    # Both new sites mark their tools read-only, so "read-only" works; Himalayas lists ~78 tools, only two are exposed.
    assert served["jobicy"] == {"url": "https://jobicy.com/mcp", "approval": "read-only", "tools": {"include": ["search_jobs", "get_job"]}}
    assert served["himalayas"] == {
        "url": "https://mcp.himalayas.app/mcp",
        "approval": "read-only",
        "tools": {"include": ["search_jobs", "get_job_details"]},
    }


def test_the_file_calls_no_model_and_no_agent() -> None:
    source = (NEWMONDAY / "workflows" / "mcp_scout.py").read_text()
    for word in ("run.llm", "run.agent", "run.skill", "model=", "shell", "write_file", "worktree="):
        assert word not in source, word


def test_the_schema_files_are_the_workflows_models() -> None:
    loaded = module("mcp_scout")
    for side in ("Input", "Output"):
        path = NEWMONDAY / "schemas" / f"mcp_scout.{side.lower()}.json"
        wanted = json.dumps(getattr(loaded, side).model_json_schema(), indent=2) + "\n"
        if os.environ.get("NEWMONDAY_WRITE_SCHEMAS"):
            path.write_text(wanted)
        assert path.read_text() == wanted, f"{path.name} is out of date"


# --- building the calls ---------------------------------------------------------------------


def test_the_searches_are_a_place_search_then_a_remote_search_for_each_role() -> None:
    loaded = module("mcp_scout")
    given = loaded.Input(roles=["data engineer", "analyst"], place="Brno", remote=True, searches=3)
    assert loaded.plan(given) == [("data engineer", False), ("data engineer", True), ("analyst", False)]
    assert loaded.plan(loaded.Input(roles=["a", "b", "c"], searches=2)) == [("a", False), ("b", False)]


def test_each_site_gets_its_own_arguments() -> None:
    loaded = module("mcp_scout")
    assert loaded.startupjobs_args("data engineer", "Brno", False) == {
        "query": "data engineer Brno",
        "itemsPerPage": 10,
    }
    assert loaded.startupjobs_args("data engineer", "Brno", True)["locationPreferences"] == ["remote"]
    assert loaded.hitprace_args("data engineer", "Brno", False) == {
        "q": "data engineer",
        "page_size": 10,
        "location": "Brno",
    }
    assert "location" not in loaded.hitprace_args("data engineer", "Brno", True)


# --- runs against the recorded answers ------------------------------------------------------


async def test_postings_come_back_in_the_shape_ingest_uses(rig: Rig) -> None:
    out = await rig.run({**ASK, "searches": 1, "reads": 2})
    assert out["errors"] == []
    assert out["found"] == {"mcp:startupjobs": 4, "mcp:hitprace": 4}
    by_source: dict[str, list[dict[str, Any]]] = {}
    for posting in out["postings"]:
        by_source.setdefault(posting["source"], []).append(posting)
        assert set(posting) == {"id", "title", "company", "link", "place", "text", "source", "posted"}
        assert posting["title"] and posting["company"] and posting["text"]
        assert posting["link"].startswith("https://www.")
        assert "<" not in posting["text"] and "&nbsp;" not in posting["text"]
    assert {s: len(v) for s, v in by_source.items()} == {"mcp:startupjobs": 2, "mcp:hitprace": 2}
    first = by_source["mcp:startupjobs"][0]
    assert first["id"] == "startupjobs:109217"
    assert first["link"] == "https://www.startupjobs.cz/nabidka/109217/lead-data-engineer-data-platform-owner"
    assert first["posted"] == "2026-11-13"
    assert first["text"].startswith("V Adrez provozujeme")
    hit = by_source["mcp:hitprace"][0]
    assert hit["id"] == "hitprace:a8b2d41f"
    assert hit["place"] == "Brno"
    assert hit["posted"] == "2026-09-22"
    assert not hit["text"].startswith("---") and "Náplň práce" in hit["text"]


async def test_it_makes_only_the_asked_calls_and_never_a_model_call(rig: Rig) -> None:
    await rig.run({**ASK, "searches": 2, "reads": 1})
    names = [name for name, _ in rig.sites.got]
    assert names == [
        "search_offers", "search_offers", "get_offer",
        "search_jobs", "search_jobs", "get_job_public_content",
    ]  # fmt: skip
    first = rig.sites.got[0][1]
    assert first == {"query": "data engineer Brno", "itemsPerPage": 10}
    assert rig.sites.got[1][1]["locationPreferences"] == ["remote"]


async def test_reads_zero_returns_no_posting_but_counts_what_was_found(rig: Rig) -> None:
    out = await rig.run({**ASK, "searches": 1, "reads": 0})
    assert out["postings"] == []
    assert out["found"]["mcp:startupjobs"] == 4
    assert [n for n, _ in rig.sites.got] == ["search_offers", "search_jobs"]


async def test_a_site_whose_tool_is_denied_is_named_and_the_other_still_answers(
    store: WorkflowRuns, tmp_path: Path
) -> None:
    rigged = Rig(store, tmp_path, ("hitprace",))
    try:
        out = await rigged.run({**ASK, "searches": 1, "reads": 1})
    finally:
        await rigged.service.aclose()
    assert [p["source"] for p in out["postings"]] == ["mcp:startupjobs"]
    assert out["found"]["mcp:hitprace"] == 0
    assert out["errors"] and out["errors"][0].startswith("hp search 1:")
    assert "denied" in out["errors"][0]


async def test_input_without_a_role_fails(rig: Rig) -> None:
    error = await rig.failure({"roles": [], "place": "Brno"})
    assert "roles" in error


async def test_only_the_named_sites_are_searched(rig: Rig) -> None:
    out = await rig.run({**ASK, "searches": 1, "reads": 1, "sites": ["hitprace"]})
    assert [n for n, _ in rig.sites.got] == ["search_jobs", "get_job_public_content"]
    assert list(out["found"]) == ["mcp:hitprace"]
    assert [p["source"] for p in out["postings"]] == ["mcp:hitprace"]


async def test_up_to_six_searches_a_site_are_planned(rig: Rig) -> None:
    loaded = module("mcp_scout")
    given = loaded.Input(roles=["a", "b", "c"], remote=True, searches=6)
    assert len(loaded.plan(given)) == 6
    out = await rig.run({"roles": ["a", "b", "c"], "place": "Brno", "remote": True, "searches": 6, "reads": 0})
    assert [n for n, _ in rig.sites.got].count("search_offers") == 6
    assert out["errors"] == []


# --- which searches reached a site (B.101) -------------------------------------------------


async def test_every_answered_search_counts(rig: Rig) -> None:
    out = await rig.run({**ASK, "searches": 2, "reads": 1})
    assert out["searches_made"] == {"mcp:startupjobs": 2, "mcp:hitprace": 2}  # reads are not searches


async def test_a_denied_site_counts_zero_and_the_other_counts(store: WorkflowRuns, tmp_path: Path) -> None:
    rigged = Rig(store, tmp_path, ("hitprace",))
    try:
        out = await rigged.run({**ASK, "searches": 2, "reads": 0})
    finally:
        await rigged.service.aclose()
    assert out["searches_made"] == {"mcp:startupjobs": 2, "mcp:hitprace": 0}
    assert "denied" in out["errors"][0]


async def test_a_tool_golem_does_not_have_counts_zero(store: WorkflowRuns, tmp_path: Path) -> None:
    rigged = Rig(store, tmp_path, ())
    rigged.service.engine.tools._registry = ToolRegistry([])  # type: ignore[union-attr]
    try:
        out = await rigged.run({**ASK, "searches": 2, "reads": 1})
    finally:
        await rigged.service.aclose()
    assert out["searches_made"] == {"mcp:startupjobs": 0, "mcp:hitprace": 0}
    assert out["postings"] == [] and "unknown tool" in out["errors"][0]


class Down(Sites):
    """A site that answers every call with an error, as a site that is down does."""

    async def call(self, name: str, args: Mapping[str, object]) -> CallResult:
        self.got.append((name, args))
        return CallResult(content=[{"type": "text", "text": "503 service unavailable"}], is_error=True)

    async def call_new(self, server: str, name: str, args: Mapping[str, object]) -> CallResult:
        self.got.append((f"{server}:{name}", args))
        return CallResult(content=[{"type": "text", "text": "503 service unavailable"}], is_error=True)


async def test_a_site_that_answers_with_an_error_still_counts(store: WorkflowRuns, tmp_path: Path) -> None:
    rigged = Rig(store, tmp_path, (), Down())
    try:
        out = await rigged.run({**ASK, "searches": 2, "reads": 0, "sites": ["startupjobs"]})
    finally:
        await rigged.service.aclose()
    assert out["searches_made"] == {"mcp:startupjobs": 2}
    assert "503" in out["errors"][0]


def test_golem_side_tells_a_refusal_from_a_site_error() -> None:
    loaded = module("mcp_scout")
    for text in (
        "unknown tool 'mcp__startupjobs__search_offers'; the tools are web_search",
        "mcp__hitprace__search_jobs is denied by config",
        "mcp__hitprace__search_jobs needs the user's approval (default)",
        "mcp__hitprace__search_jobs was not approved: you said no",
        "MCP server 'startupjobs' is not connected: the process exited",
    ):
        assert loaded.golem_side(text), text
    for text in ("mcp__startupjobs__search_offers: 503 service unavailable", "search_jobs: timed out", "the answer is not an object"):
        assert not loaded.golem_side(text), text


# --- each search says what it asked and what it gave (22.24.1) -----------------------------


async def test_each_search_is_listed_with_its_words_place_and_hits(rig: Rig) -> None:
    out = await rig.run({**ASK, "searches": 2, "reads": 0})
    searches = out["searches"]
    assert len(searches) == out["searches_made"]["mcp:startupjobs"] + out["searches_made"]["mcp:hitprace"]
    for s in searches:
        assert s["query"] == ASK["roles"][0] or s["query"] in ASK["roles"]
        assert s["found"] >= s["fresh"] >= 0
        assert s["site"] in ("mcp:startupjobs", "mcp:hitprace")
    # The first search of a site has every hit fresh; the numbers add up to what the site listed.
    for site in ("mcp:startupjobs", "mcp:hitprace"):
        mine = [s for s in searches if s["site"] == site]
        assert mine[0]["fresh"] == mine[0]["found"]
        assert sum(s["fresh"] for s in mine) == out["found"][site]


# --- Jobicy and Himalayas (22.27) ------------------------------------------------------------


def test_the_remote_boards_get_their_own_arguments() -> None:
    loaded = module("mcp_scout")
    assert loaded.jobicy_args("data engineer", "CZ") == {"query": "data engineer", "limit": 10, "geo": "europe"}
    assert loaded.jobicy_args("data engineer", "") == {"query": "data engineer", "limit": 10, "geo": "europe"}
    assert "geo" not in loaded.jobicy_args("data engineer", "US")
    assert loaded.himalayas_args("data engineer", "CZ") == {"keyword": "data engineer", "country": "Czechia"}
    assert loaded.himalayas_args("data engineer", "") == {"keyword": "data engineer"}
    assert loaded.himalayas_args("data engineer", "BR") == {"keyword": "data engineer"}


def test_a_remote_board_gets_one_search_a_role() -> None:
    loaded = module("mcp_scout")
    given = loaded.Input(roles=["a", "b", "c"], remote=True, searches=2)
    assert loaded.plan_remote(given) == [("a", True), ("b", True)]
    assert loaded.plan_remote(loaded.Input(roles=["a"], remote=True, searches=6)) == [("a", True)]


def test_jobicy_cards_are_read_into_postings() -> None:
    loaded = module("mcp_scout")
    hits = loaded.jobicy_hits(json.loads(recorded("jobicy_search.json")))
    assert len(hits) == 4
    first = hits[0].posting
    assert first.id == "jobicy:164997"
    assert first.link == "https://jobicy.com/jobs/164997-mid-market-account-manager-german-speaking"
    assert first.place == "Poland; Remote"
    assert first.company == "Vonage" and first.posted == "2026-11-30" and first.source == "mcp:jobicy"
    assert hits[3].posting.place == "USA; Remote"
    text, posted = loaded.jobicy_text(json.loads(recorded("jobicy_job.json")))
    assert posted == "2026-11-30" and "<" not in text and text.startswith("Join a short, paid project")


def test_himalayas_cards_are_read_into_postings() -> None:
    loaded = module("mcp_scout")
    hits = loaded.himalayas_hits(text("himalayas_search.txt"))
    assert [h.ref for h in hits][:2] == ["alguna/data-engineer-first-data-hire", "bjak/data-privacy-security-engineer-6112460792"]
    assert len(hits) == 5
    alguna = hits[0].posting
    assert alguna.link == "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire"  # no tracking query
    assert alguna.company == "Alguna" and alguna.posted == "2026-10-24" and alguna.source == "mcp:himalayas"
    assert "Czechia" in alguna.place and alguna.place.endswith("; Remote")
    assert hits[1].posting.place == "Worldwide Remote; Remote"
    assert hits[2].posting.place == "Czechia; Remote"
    assert hits[4].posting.company == "NTT DATA"
    read = loaded.himalayas_text(text("himalayas_job.txt"))
    assert read["title"] == "Data Engineer (First Data Hire)" and read["company"] == "Alguna" and read["posted"] == "2026-10-24"
    assert read["text"].startswith("Alguna allows companies") and "Links" not in read["text"] and "utm_source" not in read["text"]


async def test_the_new_sites_are_searched_and_read(rig: Rig) -> None:
    out = await rig.run({**NEW, "searches": 2, "reads": 1})
    assert out["errors"] == []
    assert out["found"] == {"mcp:jobicy": 4, "mcp:himalayas": 5}
    assert [n for n, _ in rig.sites.got] == ["jobicy:search_jobs", "jobicy:get_job", "himalayas:search_jobs", "himalayas:get_job_details"]  # one search a role
    assert rig.sites.got[0][1] == {"query": "data engineer", "limit": 10, "geo": "europe"}
    assert rig.sites.got[1][1] == {"id": 165015}  # the one title with a word of the role
    assert rig.sites.got[2][1] == {"keyword": "data engineer", "country": "Czechia"}
    assert rig.sites.got[3][1] == {"company_slug": "alguna", "job_slug": "data-engineer-first-data-hire"}
    by = {p["source"]: p for p in out["postings"]}
    assert set(by) == {"mcp:jobicy", "mcp:himalayas"}
    assert set(by["mcp:jobicy"]) == {"id", "title", "company", "link", "place", "text", "source", "posted"}
    assert by["mcp:jobicy"]["id"] == "jobicy:165015" and by["mcp:jobicy"]["text"].startswith("Join a short")
    assert by["mcp:himalayas"]["id"] == "himalayas:alguna/data-engineer-first-data-hire"
    assert by["mcp:himalayas"]["link"] == "https://himalayas.app/companies/alguna/jobs/data-engineer-first-data-hire"
    assert by["mcp:himalayas"]["text"].startswith("Alguna allows companies")
    assert out["searches_made"] == {"mcp:jobicy": 1, "mcp:himalayas": 1}
    assert [s["site"] for s in out["searches"]] == ["mcp:jobicy", "mcp:himalayas"]


def test_a_remote_board_reads_the_titles_that_fit_the_role_first() -> None:
    loaded = module("mcp_scout")
    hits = loaded.jobicy_hits(json.loads(recorded("jobicy_search.json")))
    assert [h.posting.company for h in loaded.best(hits, 4)] == ["Vonage", "Monzo", "Elevenlabs", "Qualified Digital"]  # the site's order
    first = loaded.best(hits, 2, ["data engineer"])
    assert [h.posting.company for h in first] == ["Qualified Digital", "Vonage"]  # "Engineer" in its title; the rest keep their order


async def test_a_new_site_that_is_down_still_counts_its_search(store: WorkflowRuns, tmp_path: Path) -> None:
    rigged = Rig(store, tmp_path, (), Down())
    try:
        out = await rigged.run({**NEW, "searches": 1, "reads": 0, "sites": ["jobicy"]})
    finally:
        await rigged.service.aclose()
    assert out["searches_made"] == {"mcp:jobicy": 1}
    assert out["errors"][0].startswith("jb search 1:") and "503" in out["errors"][0]


async def test_a_denied_new_site_counts_zero(store: WorkflowRuns, tmp_path: Path) -> None:
    rigged = Rig(store, tmp_path, ("himalayas",))
    try:
        out = await rigged.run({**NEW, "searches": 1, "reads": 1})
    finally:
        await rigged.service.aclose()
    assert out["searches_made"] == {"mcp:jobicy": 1, "mcp:himalayas": 0}
    assert [p["source"] for p in out["postings"]] == ["mcp:jobicy"]
    assert out["errors"][0].startswith("hm search 1:") and "denied" in out["errors"][0]
