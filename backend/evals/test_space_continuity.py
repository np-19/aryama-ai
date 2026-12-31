from contextlib import nullcontext
import json
from app.services import memory_service
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import pytest

from app.tools import memory_tool
from app.workers import memory_worker
from app.orchestrator import agent
from app.orchestrator.prompts import build_prompts
from app.services import memory_context
from app.db.database import AsyncSessionLocal
from app.db.models import User, Session, Space, Message, UserMemory


@pytest.mark.parametrize("in_space,enabled,learning,history,sharing", [
    (False, False, False, False, False),
    (False, True, True, True, False),
    (True, False, True, True, True),
    (True, True, False, False, False),
    (True, True, True, True, True),
])
def test_memory_prompt_follows_settings(in_space, enabled, learning, history, sharing):
    system, _ = build_prompts(
        mode="normal", space_block="", memory_block="", in_space=in_space,
        mem_ctx=dict(memory_enabled=enabled, allow_learning=learning,
                     allow_history=history, allow_share=sharing),
        client_timezone=None, user_prompt="Continue", prefetched_passages_block="", lookup_query=None,
    )
    assert ("remember_fact" in system) == enabled
    assert ("user_asked=false" in system) == (enabled and learning)
    assert ("search_past_conversations" in system) == (enabled and history)
    assert ("scope=global" in system) == (enabled and in_space and sharing)
    assert ("update_space_progress" in system) == (enabled and in_space)
    if enabled and in_space:
        assert "independent only for demonstrated unaided work" in system


@pytest.mark.parametrize("scope,category,universal", [
    ("global", "project", True),
    ("global", "preference", False),
    ("global", "preference", True),
    (None, "background", False),
])
async def test_space_writes(scope, category, universal):
    uid, space = uuid4(), uuid4()
    db = AsyncMock()
    item = dict(fact="Example fact", category=category, applies_across_spaces=universal)
    if scope:
        item["scope"] = scope
    with patch.object(memory_tool, "save_fact_fast", return_value={"status": "PENDING"}) as save_fast:
        result = await memory_tool.remember_fact(**item, db=db, space_id=space, user_id=uid, allow_share=True)
        assert result["status"] == "PENDING"
        expected = None if scope == "global" and universal and category != "project" else space
        assert save_fast.await_args.kwargs["space_id"] == expected


@pytest.mark.parametrize("sharing", [True, False])
async def test_episode_summary_extracts_global_facts_in_one_call(sharing):
    uid, sid, space = uuid4(), uuid4(), uuid4()
    async with AsyncSessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test", memory_share=sharing))
        await db.flush()
        db.add(Space(id=space, user_id=uid, name="Python"))
        await db.flush()
        db.add(Session(id=sid, user_id=uid, space_id=space, title="Python Chat"))
        await db.flush()
        db.add_all([Message(session_id=sid, role="user", content="I live in Agra", turn_seq=1, memory_access="share"),
                    Message(session_id=sid, role="model", content="OK", turn_seq=1)])
        await db.flush()
        payload = json.dumps({
            "summary": "User shared their location.",
            "global_facts": [{"fact": "User lives in Agra", "category": "background", "turn": 1}],
            "progress": [{"topic": "Lists", "level": "practicing", "next": "Indexing"}],
        })
        with patch.object(memory_worker, "generate_with_gemini_fallback", return_value=payload) as llm, \
             patch.object(memory_worker, "get_embedding", return_value=None), \
             patch.object(memory_worker, "save_fact_fast", return_value={"status": "SKIPPED_TOMBSTONE"}) as save_global:
            res = await memory_worker.summarize_episode_block(str(sid), str(uid), db=db)
            assert res == "User shared their location."
            assert (await db.get(Session, sid)).learning_progress[0]["next"] == "Indexing"
            assert await memory_worker.summarize_episode_block(str(sid), str(uid), True, db) is None
            assert llm.await_count == 1
            assert save_global.await_count == int(sharing)
            if sharing:
                assert save_global.await_args.kwargs["space_id"] is None
                assert save_global.await_args.kwargs["fact"] == "User lives in Agra"
        db.add_all([
            Message(session_id=sid, role="user", content="Correction: I moved.", turn_seq=2, memory_access="share"),
            Message(session_id=sid, role="model", content="Understood.", turn_seq=2),
        ])
        await db.flush()
        correction = json.dumps({"summary": "User moved.", "progress": [], "global_facts": []})
        with patch.object(memory_worker, "generate_with_gemini_fallback",
                          side_effect=[correction, "User moved from Agra."]) as llm, \
             patch.object(memory_worker, "get_embedding", return_value=None):
            assert await memory_worker.summarize_episode_block(str(sid), str(uid), True, db) == "User moved."
        episode, rollup = llm.await_args_list
        assert "Turns through 1 are prior context" in episode.kwargs["system_instruction"]
        assert "User shared their location." in rollup.kwargs["contents"]
        assert "User moved." in rollup.kwargs["contents"]
        for call in (episode, rollup):
            assert "Apply later corrections" in call.kwargs["system_instruction"]
        await db.delete(await db.get(User, uid))
        await db.commit()


async def test_batch_arbiter_makes_single_gemini_call_for_multiple_neighbors():
    from app.orchestrator import arbiter

    existing = [
        {"fact": "User lives in Delhi", "category": "background", "scope": "global"},
        {"fact": "User likes Python", "category": "preference", "scope": "global"},
    ]
    with patch.object(arbiter, "generate_with_gemini_fallback", return_value='{"decisions": ["REPLACE", "APPEND"]}') as call:
        decisions = await arbiter.arbitrate_fact_relations_batch(
            existing, "User moved to Agra", new_category="background", new_scope="global"
        )
        assert decisions == ["REPLACE", "APPEND"]
        assert call.await_count == 1


async def test_space_resume_before_summary():
    uid, space, sid = uuid4(), uuid4(), uuid4()
    async with AsyncSessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        db.add(Space(id=space, user_id=uid, name="OS"))
        await db.flush()
        db.add(Session(id=sid, user_id=uid, space_id=space, title="Scheduling"))
        other = uuid4()
        db.add(Session(id=other, user_id=uid, title="Outside"))
        await db.flush()
        db.add_all([
            Message(session_id=other, role="user", content="unrelated FCFS FCFS FCFS"),
            Message(session_id=sid, role="user", content="I solved FCFS"),
            Message(session_id=sid, role="model", content="Next try round robin"),
            Message(session_id=sid, role="model", content="discarded FCFS FCFS", is_active=False),
        ])
        await db.flush()
        orchestrator = agent.AgentOrchestrator(db, str(uuid4()), str(uid), str(space), provider=Mock())
        with patch.object(memory_context, "AsyncSessionLocal", return_value=nullcontext(db)):
            digest = (await orchestrator.memory.load())["recent_digest"]
        assert "I solved FCFS" in digest and "Next try round robin" in digest
        assert "discarded" not in digest
        assert "Outside" not in digest and "unrelated" not in digest

        for i in range(5):
            db.add(Session(user_id=uid, space_id=space, title=f"Side chat {i}"))
        await db.flush()
        with patch.object(memory_context, "AsyncSessionLocal", return_value=nullcontext(db)):
            digest = (await orchestrator.memory.load("Continue FCFS"))["recent_digest"]
        assert "Scheduling" in digest and "solved" in digest
        assert "discarded" not in digest and "unrelated" not in digest

        old = UserMemory(user_id=uid, space_id=space, category="project",
                         fact_content="User struggles with FCFS scheduling")
        db.add(old)
        await db.flush()
        with patch.object(memory_service, "get_embedding", return_value=None), \
             patch.object(memory_service, "arbitrate_fact_relations_batch", return_value=["REPLACE"]):
            result = await memory_service.save_fact_with_arbitration(
                db, uid, "User now solves FCFS independently", category="project", space_id=space)
        assert result["decision"] == "REPLACE"
        assert not old.is_active and str(old.superseded_by_id) == result["memory_id"]
        await db.flush()
        with patch.object(memory_context, "AsyncSessionLocal", return_value=nullcontext(db)):
            resumed = await orchestrator.memory.load("Let's continue.")
        assert "Scheduling" in resumed["recent_digest"]
        assert "independently" in resumed["space_profile"]
        assert "struggles" not in resumed["space_profile"]


@pytest.mark.asyncio
async def test_cleanup_session_memories_refreshes_space_profile():
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock, patch
    from app.services.memory_service import cleanup_session_memories

    sid = uuid.uuid4()
    uid = uuid.uuid4()
    sp_id = uuid.uuid4()
    mem_id = uuid.uuid4()
    mem = SimpleNamespace(id=mem_id, space_id=sp_id, is_locked=False, evidence_count=1)

    def _result(scalars=None, rows=None, rowcount=0):
        res = MagicMock()
        res.scalars.return_value.all.return_value = scalars or []
        res.all.return_value = rows or []
        res.rowcount = rowcount
        return res

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[
        _result(scalars=[mem_id]),  # MemorySessionEvidence
        _result(scalars=[]),        # UserMemory.source_session_id
        _result(),                  # delete MemorySessionEvidence
        _result(rows=[]),           # remaining counts
        _result(scalars=[mem]),     # load UserMemory
        _result(),                  # delete EpisodeSummary
        _result(rowcount=1),        # delete SessionSummary
    ])

    with patch("app.services.memory_service.mark_profile_dirty", new=AsyncMock()) as dirty_mock, \
         patch("app.services.memory_service.refresh_space_profile", new=AsyncMock()) as refresh_mock:
        result = await cleanup_session_memories(sid, uid, db, space_id=sp_id)

    assert result["deleted_memories"] == 1
    assert result["deleted_summaries"] == 1
    db.delete.assert_awaited_once_with(mem)
    dirty_mock.assert_awaited_once_with(db, uid)
    refresh_mock.assert_awaited_once_with(db, uid, sp_id)
