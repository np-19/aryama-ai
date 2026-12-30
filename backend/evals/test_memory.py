import pytest
import uuid
from unittest.mock import patch
from sqlalchemy import select

from app.db.database import AsyncSessionLocal
from app.db.models import User, UserMemory
from app.services.memory_service import save_fact_with_arbitration
from app.tools.memory_tool import forget_fact, search_memories
from app.orchestrator.agent import AgentOrchestrator

@pytest.mark.asyncio
async def test_remember_fact_creates_embedding_and_resolves_conflict():
    test_user_id = str(uuid.uuid4())
    mock_vector_1 = [0.1] * 1024
    mock_vector_2 = [0.1001] * 1024  # Close cosine distance (< 0.001)

    # 1. Create test user
    async with AsyncSessionLocal() as session:
        test_user = User(id=uuid.UUID(test_user_id), email=f"mem_test_{uuid.uuid4().hex[:6]}@example.com", password_hash="hash")
        session.add(test_user)
        await session.commit()

    # 2. Save first fact
    async with AsyncSessionLocal() as session:
        with patch("app.services.memory_service.get_embedding", return_value=mock_vector_1):
            res1 = await save_fact_with_arbitration(
                db=session,
                user_id=test_user_id,
                fact="User prefers VS Code for Python development",
                category="preference",
            )
            await session.commit()
            assert res1["status"] == "SAVED"
            mem_id_1 = uuid.UUID(res1["memory_id"])

    # 3. Save conflicting/updated fact with very similar embedding
    async with AsyncSessionLocal() as session:
        with patch("app.services.memory_service.get_embedding", return_value=mock_vector_2), \
             patch("app.services.memory_service.arbitrate_fact_relations_batch", return_value=["REPLACE"]):
            res2 = await save_fact_with_arbitration(
                db=session,
                user_id=test_user_id,
                fact="User switched to Neovim for Python development",
                category="preference",
            )
            await session.commit()
            assert res2["status"] == "SAVED"
            mem_id_2 = uuid.UUID(res2["memory_id"])
            assert str(mem_id_1) in res2["superseded_memories"]

    # 4. Verify in DB that old fact is deactivated and superseded
    async with AsyncSessionLocal() as session:
        old_mem = (await session.execute(select(UserMemory).where(UserMemory.id == mem_id_1))).scalar_one()
        new_mem = (await session.execute(select(UserMemory).where(UserMemory.id == mem_id_2))).scalar_one()
        user_to_del = (await session.execute(select(User).where(User.id == uuid.UUID(test_user_id)))).scalar_one()

        assert old_mem.is_active is False
        assert old_mem.superseded_by_id == new_mem.id
        assert new_mem.is_active is True
        assert new_mem.embedding is not None

        # Clean up
        await session.delete(new_mem)
        await session.delete(old_mem)
        await session.delete(user_to_del)
        await session.commit()

@pytest.mark.asyncio
async def test_search_memories_semantic_and_guest_guard():
    test_user_id = str(uuid.uuid4())
    python_vector = [0.5 if i % 2 == 0 else 0.0 for i in range(1024)]
    cooking_vector = [0.0 if i % 2 == 0 else 0.5 for i in range(1024)]
    mem1_id = None
    mem2_id = None

    # Setup
    async with AsyncSessionLocal() as session:
        test_user = User(id=uuid.UUID(test_user_id), email=f"mem_test_{uuid.uuid4().hex[:6]}@example.com", password_hash="hash")
        session.add(test_user)
        await session.flush()

        mem1 = UserMemory(
            user_id=uuid.UUID(test_user_id),
            fact_content="User specializes in Python backend APIs",
            category="background",
            status="active",
            embedding=python_vector,
            is_active=True
        )
        mem2 = UserMemory(
            user_id=uuid.UUID(test_user_id),
            fact_content="User enjoys Italian cooking on weekends",
            category="preference",
            status="active",
            embedding=cooking_vector,
            is_active=True
        )
        session.add(mem1)
        session.add(mem2)
        await session.commit()
        mem1_id = mem1.id
        mem2_id = mem2.id

    # Test 1: Authenticated user querying about Python returns mem1 first via Hybrid RRF
    async with AsyncSessionLocal() as session:
        with patch("app.tools.memory_tool.get_embedding", return_value=python_vector):
            retrieved = await search_memories(
                query="How do I structure my FastAPI backend?",
                db=session,
                user_id=test_user_id,
            )
            assert len(retrieved) >= 1
            assert "Python backend APIs" in retrieved[0]["fact"]

    # Test 2: Guest user returns empty memory context
    guest_orch = AgentOrchestrator(db=None, session_id=str(uuid.uuid4()), user_id=None)
    guest_ctx = await guest_orch._build_memory_context()
    assert guest_ctx["core_profile"] == ""
    assert guest_ctx["references"] == []

    # Clean up
    async with AsyncSessionLocal() as session:
        m1 = (await session.execute(select(UserMemory).where(UserMemory.id == mem1_id))).scalar_one_or_none()
        m2 = (await session.execute(select(UserMemory).where(UserMemory.id == mem2_id))).scalar_one_or_none()
        u = (await session.execute(select(User).where(User.id == uuid.UUID(test_user_id)))).scalar_one_or_none()
        if m1:
            await session.delete(m1)
        if m2:
            await session.delete(m2)
        if u:
            await session.delete(u)
        await session.commit()

@pytest.mark.asyncio
async def test_forget_fact_erases_and_leaves_a_hashed_tombstone():
    from app.db.models import MemoryTombstone
    from app.services.memory_service import fact_hash

    test_user_id = str(uuid.uuid4())
    uid = uuid.UUID(test_user_id)
    vector = [0.0] * 1023 + [1.0]

    async with AsyncSessionLocal() as session:
        session.add(User(id=uid, email=f"mem_test_{uuid.uuid4().hex[:6]}@example.com", password_hash="hash"))
        await session.flush()
        mem = UserMemory(user_id=uid, fact_content="Uses Windows 11", category="background", is_active=True, embedding=vector)
        session.add(mem)
        await session.commit()
        mem_id = mem.id

    try:
        async with AsyncSessionLocal() as session:
            res = await forget_fact(memory_id=str(mem_id), db=session, user_id=test_user_id)
            await session.commit()
            assert res["status"] == "ERASED"

        async with AsyncSessionLocal() as session:
            assert (await session.execute(select(UserMemory).where(UserMemory.id == mem_id))).scalar_one_or_none() is None
            stones = (await session.execute(select(MemoryTombstone).where(MemoryTombstone.user_id == uid))).scalars().all()
            assert len(stones) == 1
            # Only the hash and the embedding are kept, never the text.
            assert stones[0].fact_pattern == fact_hash("uses windows 11")
            assert "Windows" not in stones[0].fact_pattern
            assert stones[0].embedding is not None
            assert stones[0].expires_at is None and stones[0].all_scopes

        # A proactive save of the same fact is blocked; an explicit ask overrides it.
        async with AsyncSessionLocal() as session:
            with patch("app.services.memory_service.get_embedding", return_value=vector):
                blocked = await save_fact_with_arbitration(
                    db=session, user_id=test_user_id, fact="Uses Windows 11", source_type="inferred"
                )
            await session.commit()
            assert blocked["status"] == "SKIPPED_TOMBSTONE"

        async with AsyncSessionLocal() as session:
            with patch("app.services.memory_service.get_embedding", return_value=vector):
                saved = await save_fact_with_arbitration(
                    db=session, user_id=test_user_id, fact="Uses Windows 11", source_type="explicit"
                )
            await session.commit()
            assert saved.get("status") != "SKIPPED_TOMBSTONE"
            assert (await session.execute(
                select(UserMemory).where((UserMemory.user_id == uid) & (UserMemory.fact_content == "Uses Windows 11"))
            )).scalar_one_or_none() is not None
    finally:
        async with AsyncSessionLocal() as session:
            u = (await session.execute(select(User).where(User.id == uid))).scalar_one()
            await session.delete(u)  # memories and tombstones cascade
            await session.commit()
