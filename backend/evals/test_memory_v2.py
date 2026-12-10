import uuid
import pytest
from datetime import datetime, timezone, timedelta
from unittest.mock import patch
from sqlalchemy import func, select

from app.db.database import AsyncSessionLocal
from app.db.models import (
    User,
    Space,
    Session as DbSession,
    Message,
    UserMemory,
    MemoryTombstone,
    MemoryConflict,
    EpisodeSummary,
    SessionSummary,
    MemorySessionEvidence
)
from app.core.embeddings import get_embedding
from app.services.memory_service import (
    is_tombstoned,
    save_fact_with_arbitration,
    delete_memory_with_tombstone,
    cleanup_session_memories
)
from app.services.hybrid_search import rrf_merge, is_symbol_heavy_query
from app.tools.memory_tool import remember_fact, forget_fact, search_memories, search_past_conversations
from app.workers.memory_worker import summarize_episode_block, consolidate_user_profiles
from app.orchestrator.agent import AgentOrchestrator

@pytest.mark.asyncio
async def test_tombstone_lifecycle_blocks_relearning():
    """Verify deleted facts produce tombstones and cannot be re-extracted."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"tombstone_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        # 1. Save an active memory
        res = await save_fact_with_arbitration(
            db=db,
            user_id=str(test_user.id),
            fact="User allergic to peanuts",
            category="personal_detail"
        )
        assert res["status"] in ["CREATED", "SAVED"]
        mem_id = res["memory_id"]

        # 2. Delete memory -> creates tombstone
        del_ok = await delete_memory_with_tombstone(
            db=db,
            user_id=str(test_user.id),
            memory_id=mem_id
        )
        assert del_ok is True

        # 3. Check is_tombstoned
        tomb_emb = await get_embedding("User allergic to peanuts")
        tombstoned = await is_tombstoned(
            db=db,
            user_id=test_user.id,
            fact_emb=tomb_emb
        )
        assert tombstoned is True

        # 4. Attempt to save the same fact again -> blocked by tombstone
        blocked_res = await save_fact_with_arbitration(
            db=db,
            user_id=str(test_user.id),
            fact="User allergic to peanuts",
            category="personal_detail"
        )
        assert blocked_res["status"] == "SKIPPED_TOMBSTONE"

        # Cleanup
        await db.delete(test_user)
        await db.commit()

@pytest.mark.asyncio
async def test_explicit_lock_generates_conflict_on_disagreement():
    """Verify locked memory cannot be auto-overwritten by LLM arbitration; generates MemoryConflict."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"lock_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        # 1. User explicitly locks a rule
        mock_vec = [0.1] * 1024
        with patch("app.tools.memory_tool.get_embedding", return_value=mock_vec):
            res = await remember_fact(
                fact="Always use tabs with 4-space width",
                category="technical_preference",
                is_locked=True,
                db=db,
                user_id=str(test_user.id)
            )
            assert res["status"] == "SAVED"
            mem_id = res["memory_id"]

        # 2. Inferred extraction proposes contradictory fact with similar vector
        with patch("app.services.memory_service.get_embedding", return_value=mock_vec), \
             patch("app.services.memory_service.arbitrate_fact_relation", return_value="REPLACE"):
            conflict_res = await save_fact_with_arbitration(
                db=db,
                user_id=str(test_user.id),
                fact="User prefers 2 spaces for all languages",
                category="technical_preference",
                source_type="inferred"
            )
            assert conflict_res["status"] == "CONFLICT_PENDING"
            assert conflict_res.get("conflict_id") is not None

        # 3. Verify original memory remains locked and unchanged in DB
        reloaded = (await db.execute(select(UserMemory).where(UserMemory.id == uuid.UUID(mem_id)))).scalar_one()
        assert reloaded.is_locked is True
        assert reloaded.is_active is True
        assert "Always use tabs" in reloaded.fact_content

        # 4. Verify conflict recorded
        conflicts = (await db.execute(
            select(MemoryConflict).where(MemoryConflict.user_id == test_user.id)
        )).scalars().all()
        assert len(conflicts) == 1
        assert conflicts[0].existing_memory_id == uuid.UUID(mem_id)
        assert "2 spaces" in conflicts[0].proposed_fact

        # Cleanup
        await db.delete(test_user)
        await db.commit()

@pytest.mark.asyncio
async def test_shared_memory_provenance_on_chat_deletion():
    """Verify facts supported by multiple chats survive when one chat is deleted."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"provenance_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        sess_a = DbSession(user_id=test_user.id, title="Chat A")
        sess_b = DbSession(user_id=test_user.id, title="Chat B")
        db.add(sess_a)
        db.add(sess_b)
        await db.commit()
        await db.refresh(sess_a)
        await db.refresh(sess_b)

        # 1. Fact learned in Chat A
        save_a = await save_fact_with_arbitration(
            db=db,
            user_id=str(test_user.id),
            fact="Prefers dark mode UI theme",
            category="preference",
            session_id=str(sess_a.id)
        )
        mem_id = uuid.UUID(save_a["memory_id"])

        # 2. Fact reinforced in Chat B (adds second evidence link)
        evidence_b = MemorySessionEvidence(
            memory_id=mem_id,
            session_id=sess_b.id
        )
        db.add(evidence_b)
        mem_obj = (await db.execute(select(UserMemory).where(UserMemory.id == mem_id))).scalar_one()
        mem_obj.evidence_count = 2
        await db.commit()

        # 3. Delete Chat A -> memory must SURVIVE because Chat B also evidences it!
        cleanup_res_a = await cleanup_session_memories(
            session_id=str(sess_a.id),
            user_id=str(test_user.id),
            db=db
        )
        assert cleanup_res_a["deleted_memories"] == 0

        mem_check = (await db.execute(select(UserMemory).where(UserMemory.id == mem_id))).scalar_one_or_none()
        assert mem_check is not None
        assert mem_check.is_active is True

        # 4. Delete Chat B -> memory is now unshared and should be deleted
        cleanup_res_b = await cleanup_session_memories(
            session_id=str(sess_b.id),
            user_id=str(test_user.id),
            db=db
        )
        assert cleanup_res_b["deleted_memories"] == 1

        mem_final = (await db.execute(select(UserMemory).where(UserMemory.id == mem_id))).scalar_one_or_none()
        assert mem_final is None

        # Cleanup
        await db.delete(test_user)
        await db.commit()

@pytest.mark.asyncio
async def test_hybrid_rrf_symbol_heavy_and_search_memories():
    """Verify hybrid search skewing on symbol-heavy queries and rrf_merge correctness."""
    # Test query classifier
    assert is_symbol_heavy_query("SELECT * FROM users WHERE id = $1") is True
    assert is_symbol_heavy_query("def rrf_merge(vec, fts): return []") is True
    assert is_symbol_heavy_query("Tell me about machine learning pipelines") is False

    # Test rrf_merge
    vec_items = [{"id": "doc1", "title": "Doc 1"}, {"id": "doc2", "title": "Doc 2"}]
    fts_items = [{"id": "doc2", "title": "Doc 2"}, {"id": "doc3", "title": "Doc 3"}]
    fused = rrf_merge(
        vec_items=vec_items,
        fts_items=fts_items,
        key_fn=lambda x: x["id"],
        w_vec=1.0,
        w_fts=1.0,
        top_k=3
    )
    assert len(fused) == 3
    # doc2 appeared in both so it must rank 1st
    assert fused[0]["key"] == "doc2"

@pytest.mark.asyncio
async def test_incognito_mode_clean_slate_and_disabled_memory():
    """Verify is_temporary=True neither reads nor writes memory and memory_enabled=False pauses recall."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"incognito_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash",
            compiled_memory_profile="Prefers PyTorch over JAX",
            memory_enabled=True
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)
        # The profile is read from live memory rows, not compiled_memory_profile.
        db.add(UserMemory(user_id=test_user.id, fact_content="Prefers PyTorch over JAX", category="preference"))
        await db.commit()

        sess = DbSession(user_id=test_user.id, title="Temp Chat", is_temporary=True)
        db.add(sess)
        await db.commit()
        await db.refresh(sess)

        # 1. Temporary chat returns empty profile
        temp_orch = AgentOrchestrator(
            db=db,
            session_id=str(sess.id),
            user_id=str(test_user.id),
            is_temporary=True
        )
        temp_ctx = await temp_orch._build_memory_context()
        assert temp_ctx["core_profile"] == ""

        # 1b. Personalized temporary chat reads the profile (it still writes nothing)
        pers_orch = AgentOrchestrator(
            db=db,
            session_id=str(sess.id),
            user_id=str(test_user.id),
            is_temporary=True,
            temp_personalized=True
        )
        pers_ctx = await pers_orch._build_memory_context()
        assert "Prefers PyTorch" in pers_ctx["core_profile"]

        # temp_personalized is ignored outside a temporary chat
        assert AgentOrchestrator(
            db=db, session_id=str(sess.id), user_id=str(test_user.id), temp_personalized=True
        ).temp_personalized is False

        # 2. Regular chat loads compiled profile
        reg_sess = DbSession(user_id=test_user.id, title="Regular Chat", is_temporary=False)
        db.add(reg_sess)
        await db.commit()
        await db.refresh(reg_sess)

        reg_orch = AgentOrchestrator(
            db=db,
            session_id=str(reg_sess.id),
            user_id=str(test_user.id),
            is_temporary=False
        )
        reg_ctx = await reg_orch._build_memory_context()
        assert "Prefers PyTorch" in reg_ctx["core_profile"]

        # 3. Disable memory on user -> returns empty profile
        test_user.memory_enabled = False
        await db.commit()
        dis_ctx = await reg_orch._build_memory_context()
        assert dis_ctx["core_profile"] == ""

        # Cleanup
        await db.delete(test_user)
        await db.commit()


@pytest.mark.asyncio
async def test_episode_block_cursor_prevents_duplicate_idle_summaries():
    """Verify summarize_episode_block skips re-summarizing when max_turn <= cursor, and exact tombstone text matches work."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"cursor_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        sess = DbSession(user_id=test_user.id, title="Cursor Guard Chat", last_summarized_turn_seq=2)
        db.add(sess)
        await db.flush()

        db.add_all([
            Message(session_id=sess.id, user_id=test_user.id, turn_seq=1, role="user", content="Turn 1"),
            Message(session_id=sess.id, user_id=test_user.id, turn_seq=1, role="model", content="Reply 1"),
            Message(session_id=sess.id, user_id=test_user.id, turn_seq=2, role="user", content="Turn 2"),
            Message(session_id=sess.id, user_id=test_user.id, turn_seq=2, role="model", content="Reply 2"),
        ])
        await db.commit()

        # Since max_turn == cursor == 2, force_idle=True MUST return None (no duplicate summary)
        res = await summarize_episode_block(str(sess.id), str(test_user.id), force_idle=True, db=db)
        assert res is None

        # Verify exact-text tombstone match works even when fact_emb is None
        db.add(MemoryTombstone(user_id=test_user.id, fact_pattern="User hates cilantro", embedding=None))
        await db.commit()
        assert await is_tombstoned(db, test_user.id, fact_emb=None, fact_text="  user Hates CILANTRO ") is True

        # Cleanup
        await db.delete(test_user)
        await db.commit()


@pytest.mark.asyncio
async def test_memory_scope_rejects_another_users_space():
    async with AsyncSessionLocal() as db:
        owner = User(email=f"space_owner_{uuid.uuid4().hex[:8]}@example.com", password_hash="hash")
        other_user = User(email=f"space_other_{uuid.uuid4().hex[:8]}@example.com", password_hash="hash")
        db.add_all([owner, other_user])
        await db.commit()
        await db.refresh(owner)
        await db.refresh(other_user)

        space = Space(user_id=owner.id, name="Private Space")
        db.add(space)
        await db.commit()
        await db.refresh(space)

        result = await save_fact_with_arbitration(
            db=db,
            user_id=other_user.id,
            fact="An injected cross-account memory",
            space_id=space.id,
            fact_emb=[1.0] + [0.0] * 1023,
        )
        assert result["status"] == "INVALID_SCOPE"
        count = await db.scalar(
            select(func.count()).select_from(UserMemory).where(UserMemory.user_id == other_user.id)
        )
        assert count == 0

        await db.delete(owner)
        await db.delete(other_user)
        await db.commit()


@pytest.mark.asyncio
async def test_duplicate_fact_evidence_is_idempotent_within_a_session():
    async with AsyncSessionLocal() as db:
        user = User(email=f"evidence_{uuid.uuid4().hex[:8]}@example.com", password_hash="hash")
        db.add(user)
        await db.commit()
        await db.refresh(user)

        session = DbSession(user_id=user.id, title="Repeated fact")
        db.add(session)
        await db.commit()
        await db.refresh(session)

        vector = [1.0] + [0.0] * 1023
        first = await save_fact_with_arbitration(
            db=db,
            user_id=user.id,
            fact="User prefers concise answers",
            session_id=session.id,
            fact_emb=vector,
        )
        second = await save_fact_with_arbitration(
            db=db,
            user_id=user.id,
            fact="User prefers concise answers",
            session_id=session.id,
            fact_emb=vector,
        )
        assert first["status"] == "SAVED"
        assert second["status"] == "DUPLICATE_BUMPED"
        assert second["evidence_count"] == 1

        evidence_count = await db.scalar(
            select(func.count())
            .select_from(MemorySessionEvidence)
            .where(MemorySessionEvidence.memory_id == uuid.UUID(first["memory_id"]))
        )
        assert evidence_count == 1
        await db.commit()

        await db.delete(user)
        await db.commit()


@pytest.mark.asyncio
async def test_disabled_memory_pauses_episode_summaries():
    from unittest.mock import AsyncMock

    user = None
    async with AsyncSessionLocal() as db:
        user = User(
            email=f"memory_off_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash",
            memory_enabled=False,
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)

        session = DbSession(user_id=user.id, title="Should not summarize")
        db.add(session)
        await db.flush()
        db.add_all([
            Message(session_id=session.id, user_id=user.id, turn_seq=1, role="user", content="Remember this private detail."),
            Message(session_id=session.id, user_id=user.id, turn_seq=1, role="model", content="Acknowledged."),
        ])
        await db.commit()

        with patch("app.workers.memory_worker.generate_with_gemini_fallback", new=AsyncMock()) as summarize:
            result = await summarize_episode_block(str(session.id), str(user.id), force_idle=True, db=db)
        assert result is None
        summarize.assert_not_awaited()
        summary_count = await db.scalar(
            select(func.count()).select_from(SessionSummary).where(SessionSummary.session_id == session.id)
        )
        assert summary_count == 0

        await db.delete(user)
        await db.commit()


@pytest.mark.asyncio
async def test_dirty_and_space_profiles_use_fresh_owner_scoped_facts():
    async with AsyncSessionLocal() as db:
        owner = User(
            email=f"profile_owner_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash",
            compiled_memory_profile="Deleted stale global fact",
            profile_dirty=True,
        )
        other_user = User(email=f"profile_other_{uuid.uuid4().hex[:8]}@example.com", password_hash="hash")
        db.add_all([owner, other_user])
        await db.commit()
        await db.refresh(owner)
        await db.refresh(other_user)

        space = Space(
            user_id=owner.id,
            name="Owner Space",
            compiled_space_profile="Stale or cross-account cached fact",
            profile_dirty=False,
        )
        db.add(space)
        await db.flush()
        db.add_all([
            UserMemory(user_id=owner.id, fact_content="Fresh global fact", category="background"),
            UserMemory(user_id=owner.id, space_id=space.id, fact_content="Owner space fact", category="project"),
            # Legacy/corrupt rows must never be included in another user's space context.
            UserMemory(user_id=other_user.id, space_id=space.id, fact_content="Foreign space injection", category="project"),
        ])
        await db.commit()

        orchestrator = AgentOrchestrator(
            db=db,
            session_id=None,
            user_id=str(owner.id),
            space_id=str(space.id),
        )
        context = await orchestrator._build_memory_context()
        assert "Fresh global fact" in context["core_profile"]
        assert "Deleted stale global fact" not in context["core_profile"]
        assert "Owner space fact" in context["space_profile"]
        assert "Foreign space injection" not in context["space_profile"]
        assert "Stale or cross-account cached fact" not in context["space_profile"]

        await db.delete(owner)
        await db.delete(other_user)
        await db.commit()
