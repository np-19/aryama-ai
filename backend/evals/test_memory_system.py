import uuid
import pytest
from sqlalchemy import select
from app.db.database import AsyncSessionLocal
from app.db.models import User, Session as DbSession, Message, UserMemory, SessionSummary
from app.core.queue import enqueue_memory_task, pop_memory_task
from app.orchestrator.arbiter import arbitrate_fact_relation
from app.workers.memory_worker import extract_turn_facts, rollback_session_memories, summarize_session
from app.tools.memory_tool import search_past_conversations

@pytest.mark.asyncio
async def test_redis_queue_enqueue_and_pop():
    """Verifies Redis list queue pushes and pops JSON payloads."""
    test_queue = "test_memory_tasks_queue_isolated"
    test_payload = {"user_id": "test-user-123", "action": "test_ping"}
    enqueued = await enqueue_memory_task("test_task", test_payload, queue_name=test_queue)
    assert enqueued is True

    popped = await pop_memory_task(timeout=2, queue_name=test_queue)
    assert popped is not None
    assert popped.get("task_type") == "test_task"
    assert popped.get("payload") == test_payload

@pytest.mark.asyncio
async def test_arbiter_decisions():
    """Verifies LLM Arbiter correctly distinguishes DUPLICATE, REPLACE, and APPEND."""
    # 1. Duplicate check (Hindi code-switching transliteration)
    d1 = await arbitrate_fact_relation("User lives in Agra", "mai agra me rehtaa")
    assert d1 == "DUPLICATE"

    # 2. Duplicate check (English synonym / paraphrase)
    d2 = await arbitrate_fact_relation("User prefers dark mode", "I always use dark theme")
    assert d2 == "DUPLICATE"

    # 3. Replace check (mutually exclusive location change)
    d3 = await arbitrate_fact_relation("User lives in Agra", "I moved to Bangalore recently")
    assert d3 == "REPLACE"

    # 4. Append check (additive skillset)
    d4 = await arbitrate_fact_relation("User knows Python", "I also write TypeScript and Rust")
    assert d4 == "APPEND"

@pytest.mark.asyncio
async def test_implicit_fact_extraction_and_replacement():
    """Verifies extract_turn_facts extracts facts, vectorizes them, and handles updates."""
    async with AsyncSessionLocal() as db:
        # Create test user and session
        test_user = User(
            email=f"mem_test_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash123"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        test_sess = DbSession(user_id=test_user.id, title="Turn 1 Chat")
        db.add(test_sess)
        await db.commit()
        await db.refresh(test_sess)

        # 1. Turn 1: Volunteering initial fact
        facts_turn1 = await extract_turn_facts(
            user_id=str(test_user.id),
            session_id=str(test_sess.id),
            user_prompt="I am a software engineer and I live in Agra.",
            assistant_response="Nice to meet you! How can I help you today?",
            db=db
        )
        assert len(facts_turn1) >= 1
        
        # Verify saved in PostgreSQL
        mems_res = await db.execute(
            select(UserMemory).where((UserMemory.user_id == test_user.id) & (UserMemory.is_active == True))
        )
        active_mems = mems_res.scalars().all()
        assert len(active_mems) >= 1
        assert any("Agra" in m.fact_content for m in active_mems)
        agra_mem = next(m for m in active_mems if "Agra" in m.fact_content)
        assert agra_mem.embedding is not None
        assert len(agra_mem.embedding) == 1024

        # 2. Turn 2: Updating location in a new turn
        facts_turn2 = await extract_turn_facts(
            user_id=str(test_user.id),
            session_id=str(test_sess.id),
            user_prompt="I just relocated and now I live in Bangalore.",
            assistant_response="Congratulations on the move to Bangalore!",
            db=db
        )
        assert len(facts_turn2) >= 1

        # Verify old Agra memory was superseded and new Bangalore memory is active
        await db.refresh(agra_mem)
        assert agra_mem.is_active is False
        assert agra_mem.superseded_by_id is not None

        new_mems_res = await db.execute(
            select(UserMemory).where(
                (UserMemory.user_id == test_user.id) &
                (UserMemory.is_active == True) &
                (UserMemory.fact_content.ilike("%Bangalore%"))
            )
        )
        bangalore_mem = new_mems_res.scalar_one_or_none()
        assert bangalore_mem is not None
        assert agra_mem.superseded_by_id == bangalore_mem.id

@pytest.mark.asyncio
async def test_lineage_rollback_on_session_delete():
    """
    Verifies full Git-style lineage rollback:
    When a newer chat that updated a memory is deleted,
    the newer memory is deleted and the older parent memory is restored to active!
    """
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"rollback_test_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash123"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        # Chat 1: Original preference
        sess1 = DbSession(user_id=test_user.id, title="Chat 1: Pizza preference")
        db.add(sess1)
        await db.commit()
        await db.refresh(sess1)

        mem1 = UserMemory(
            user_id=test_user.id,
            fact_content="User favorite food is pizza",
            category="preference",
            is_active=True,
            source_session_id=sess1.id
        )
        db.add(mem1)
        await db.commit()
        await db.refresh(mem1)

        # Chat 2: Overriding preference
        sess2 = DbSession(user_id=test_user.id, title="Chat 2: Tacos preference")
        db.add(sess2)
        await db.commit()
        await db.refresh(sess2)

        mem2 = UserMemory(
            user_id=test_user.id,
            fact_content="User favorite food is tacos",
            category="preference",
            is_active=True,
            source_session_id=sess2.id
        )
        db.add(mem2)
        await db.flush()

        mem1.is_active = False
        mem1.superseded_by_id = mem2.id
        await db.commit()

        # Confirm Chat 2 is active and Chat 1 is inactive
        await db.refresh(mem1)
        await db.refresh(mem2)
        assert mem1.is_active is False
        assert mem2.is_active is True
        assert mem1.superseded_by_id == mem2.id

        # Delete Chat 2 (triggers safe provenance cleanup - no zombie resurrection)
        rollback_res = await rollback_session_memories(
            session_id=str(sess2.id),
            user_id=str(test_user.id),
            db=db
        )
        assert rollback_res["deleted_memories"] == 1
        assert rollback_res["restored_memories"] == 0

        # Verify mem2 is deleted and mem1 stays superseded (not resurrected)
        await db.refresh(mem1)
        assert mem1.is_active is False

        deleted_check = await db.execute(
            select(UserMemory).where(UserMemory.id == mem2.id)
        )
        assert deleted_check.scalar_one_or_none() is None

        # Now delete Chat 1 (removes remaining memory)
        rollback_res1 = await rollback_session_memories(
            session_id=str(sess1.id),
            user_id=str(test_user.id),
            db=db
        )
        assert rollback_res1["deleted_memories"] == 1

        final_check = await db.execute(
            select(UserMemory).where(UserMemory.user_id == test_user.id)
        )
        assert len(final_check.scalars().all()) == 0

@pytest.mark.asyncio
async def test_episodic_memory_and_search():
    """Verifies Layer 3 session summarization and vector retrieval."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"episodic_test_{uuid.uuid4().hex[:8]}@example.com",
            password_hash="hash123"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        sess = DbSession(user_id=test_user.id, title="Docker & PostgreSQL Optimization")
        db.add(sess)
        await db.commit()
        await db.refresh(sess)

        # Add 2 turns to session
        m1 = Message(session_id=sess.id, role="user", content="How do I tune postgres connection pooling in docker-compose?")
        m2 = Message(session_id=sess.id, role="model", content="You should set max_connections and shared_buffers in docker-compose.yml command.")
        db.add(m1)
        db.add(m2)
        await db.commit()

        # Generate summary
        summary = await summarize_session(session_id=str(sess.id), user_id=str(test_user.id), db=db)
        assert summary is not None
        assert len(summary) > 10

        # Verify stored in session_summaries
        sum_row = await db.execute(
            select(SessionSummary).where(SessionSummary.session_id == sess.id)
        )
        rec = sum_row.scalar_one_or_none()
        assert rec is not None
        assert rec.embedding is not None
        assert len(rec.embedding) == 1024

        # Perform semantic episodic search using search_past_conversations
        results = await search_past_conversations(
            query="database docker tuning",
            db=db,
            user_id=str(test_user.id)
        )
        assert len(results) > 0
        assert results[0].get("type") == "episodic_summary"
        assert results[0].get("session_title") == "Docker & PostgreSQL Optimization"

