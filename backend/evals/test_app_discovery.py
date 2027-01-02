from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from sqlalchemy import delete

from app.db.database import AsyncSessionLocal
from app.db.models import ExternalConnection, User
from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.registry import AppDefinition, tool_registry
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.orchestrator.workspace_reads import capabilities
from app.providers.models import LLMChunk, LLMChunkType
from app.services.chat_turns import ChatTurnPersistence
from app.tools.app_discovery import automatic_discovery
from evals.test_agent_loop import ToolThenAnswer, EMPTY_MEMORY, EMPTY_SCOPE


@pytest.fixture
async def accounts():
    first, second = uuid4(), uuid4()
    async with AsyncSessionLocal.begin() as db:
        for uid, login in [(first, "alice"), (second, "bob")]:
            db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
            await db.flush()
            db.add(ExternalConnection(user_id=uid, provider="github", account_login=login,
                                      encrypted_access_token="secret-fixture"))
        db.add(ExternalConnection(user_id=first, provider="calendar", account_login="scheduler"))
    try:
        yield str(first)
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id.in_([first, second])))


def executor(uid, strict=False):
    return ToolExecutor(TurnState(), LoopLimiter(), uid, "session", None, None, RetrievalPolicy(strict=strict))


async def test_discovery_scope_and_revocation(accounts, monkeypatch):
    ctx = executor(accounts)
    discovery = tool_registry.get_definition("discover_apps")
    action = tool_registry.get_definition("list_my_repositories")
    assert action.name not in capabilities(ctx)
    for blocked in (executor(None), executor(accounts, True)):
        assert discovery.name not in {t.name for t in blocked.declarations()}
        assert "discover_apps" not in blocked.round_instructions(blocked.declarations())
        with pytest.raises(ValueError):
            await blocked.invoke(discovery, {})
    with pytest.raises(ValueError):
        await ctx.invoke(action, {})
    result = await ctx.invoke(discovery, {"query": "github"})
    assert result["apps"][0]["accounts"] == ["alice"]
    assert "secret-fixture" not in str(result) and len(result["apps"]) == 1
    assert action.name in capabilities(ctx)
    assert "error" in await ctx.invoke(action, {"account": "bob"})
    async with AsyncSessionLocal.begin() as db:
        await db.execute(delete(ExternalConnection).where(ExternalConnection.user_id == accounts))
    assert "error" in await ctx.invoke(action, {})


async def test_another_provider(accounts, monkeypatch):
    monkeypatch.setitem(tool_registry.apps, "calendar", AppDefinition(
        summary="Appointments and schedules", instructions="Check the event timezone.",
    ))
    action = tool_registry.get_definition("list_my_repositories").model_copy(update={
        "name": "calendar_events", "app": "calendar",
    })
    monkeypatch.setitem(tool_registry._definitions, action.name, action)
    assert automatic_discovery("show my calendar") == "calendar"
    assert automatic_discovery("what is GitHub?") is None
    assert automatic_discovery("what apps are connected?") == ""
    ctx = executor(accounts)
    discovery = tool_registry.get_definition("discover_apps")
    catalog = await ctx.invoke(discovery, {"query": "meetings"})
    assert "Appointments and schedules" in str(catalog)
    assert not ctx.enabled_apps
    assert "event timezone" not in ctx.round_instructions(ctx.declarations())
    result = await ctx.invoke(discovery, {"query": "calendar"})
    assert "event timezone" in ctx.round_instructions(ctx.declarations())
    assert "READMEs" not in ctx.round_instructions(ctx.declarations())
    assert result["apps"] == [{"provider": "calendar", "accounts": ["scheduler"], "actions": ["calendar_events"]}]
    assert "calendar_events" in {tool.name for tool in ctx.declarations()}
    assert "list_my_repositories" not in capabilities(ctx)


@pytest.mark.parametrize("automatic", [True, False])
async def test_connected_app_chat(accounts, automatic):
    class Provider(ToolThenAnswer):
        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            names = {tool.name for tool in tools}
            self.calls.append(names)
            if len(self.calls) == 1 and not automatic:
                assert "use discover_apps" in system_instruction and "GitHub" not in system_instruction
                assert "list_my_repositories" not in names and "alice" not in messages[-1].content
                call = {"name": "discover_apps", "args": {}, "id": "catalog"}
            elif not automatic and len(self.calls) == 2:
                assert "Source code" in messages[-1].content
                assert "list_my_repositories" not in names
                assert "Before ranking GitHub" not in system_instruction
                call = {"name": "discover_apps", "args": {"query": "github"}, "id": "discover"}
            elif len(self.calls) == (1 if automatic else 3):
                assert system_instruction.count("Before ranking GitHub") == 1
                assert "start with list_my_repositories" in system_instruction
                assert "alice" in messages[-1].content and "list_my_repositories" in names
                call = {"name": "list_my_repositories", "args": {}, "id": "repos"}
            else:
                assert system_instruction.count("Before ranking GitHub") == 1
                assert "my-project" in messages[-1].content
                yield LLMChunk(type=LLMChunkType.TOKEN, text="my-project")
                yield LLMChunk(type=LLMChunkType.DONE)
                return
            yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call=call)
            yield LLMChunk(type=LLMChunkType.DONE)

    provider = Provider()
    client = AsyncMock()
    client.list_owned_repositories.return_value = [{"name": "my-project", "html_url": "https://github.com/alice/my-project"}]
    with patch("app.services.memory_context.MemoryContext.load", AsyncMock(return_value=dict(EMPTY_MEMORY))), \
         patch("app.orchestrator.turn_context.TurnContext.load_scope", AsyncMock(return_value=dict(EMPTY_SCOPE))), \
         patch("app.orchestrator.turn_context.TurnContext.load_summary", AsyncMock(return_value=("", None))), \
         patch.object(ChatTurnPersistence, "save_reply", AsyncMock(return_value="reply-id")), \
         patch("app.orchestrator.tool_executor.ToolExecutor.record_tool_audit", AsyncMock()), \
         patch("app.tools.github_account.account_token", AsyncMock(return_value=(client, "test-token"))):
        chat = AgentOrchestrator(db=None, session_id="chat", user_id=accounts, provider=provider)
        prompt = "what are my best projects on github" if automatic else "Where is my code?"
        events = [event async for event in chat.run_stream(prompt)]
    assert events[-1]["type"] == "done"
    expected = ["discover_apps"] * (1 if automatic else 2) + ["list_my_repositories"]
    assert [e["tool"] for e in events if e["type"] == "tool_start"] == expected
    assert "test-token" not in str(events)


async def test_public_redirect_loads_only_source_guidance():
    from app.orchestrator.tool_executor import ValidatedCall
    ctx = executor("user")
    args = {"url": "https://example.com/profile"}
    call = ValidatedCall(tool_registry.get_definition("fetch_web_page"), {"id": "page"}, args)
    result = {"final_url": "https://github.com/alice", "content": "Public projects"}
    with patch.object(ctx, "invoke", AsyncMock(return_value=result)), \
         patch.object(ctx, "record_tool_audit", AsyncMock()):
        events = [event async for event in ctx.execute([call], set())]
    assert events[-1]["type"] == "tool_end"
    guidance = ctx.round_instructions(ctx.declarations())
    assert "Before ranking GitHub" in guidance
    assert "list_my_repositories" not in guidance
    assert not ctx.enabled_apps
    fresh = executor("user")
    assert "Before ranking GitHub" not in fresh.round_instructions(fresh.declarations())
