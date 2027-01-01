from uuid import uuid4

from sqlalchemy import delete

from app.db.database import AsyncSessionLocal, engine
from app.db.models import User, UserMemory
from app.services import memory_context


async def test_memory_policy_rechecked_after_embedding(monkeypatch):
    uid = uuid4()
    vector = [1.0] + [0.0] * 1023
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.invalid", password_hash="fixture"))
        await db.flush()
        db.add(UserMemory(user_id=uid, fact_content="prefers blue ink", embedding=vector))

    seen = []
    async def embed(prompt):
        seen.append(prompt)
        assert engine.pool.checkedout() == 0
        async with AsyncSessionLocal.begin() as db:
            user = await db.get(User, uid)
            user.memory_enabled = False
        return vector

    monkeypatch.setattr(memory_context, "get_embedding", embed)
    try:
        result = await memory_context.MemoryContext("", str(uid), None, False).load(
            "What is my terminal font preference?"
        )
        assert len(seen) == 1
        assert result["memory_enabled"] is False
        assert result["references"] == []
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))


async def test_worker_reconciliation_rechecks_fact_after_arbitration(monkeypatch):
    from app.services import memory_service

    uid, mid, prior = uuid4(), uuid4(), uuid4()
    vector = [1.0] + [0.0] * 1023
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.invalid", password_hash="fixture"))
        await db.flush()
        db.add_all([
            UserMemory(id=mid, user_id=uid, fact_content="candidate", status="pending", is_active=False),
            UserMemory(id=prior, user_id=uid, fact_content="previous"),
        ])

    async def embed(_):
        assert engine.pool.checkedout() == 0
        return vector

    async def neighbors(db, *args, **kwargs):
        return [await db.get(UserMemory, prior)]

    async def arbitrate(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        async with AsyncSessionLocal.begin() as writer:
            original = await writer.get(UserMemory, prior, with_for_update=True)
            original.fact_content = "edited during arbitration"
        return ["REPLACE"]

    monkeypatch.setattr(memory_service, "get_embedding", embed)
    monkeypatch.setattr(memory_service, "_find_similar_memories", neighbors)
    monkeypatch.setattr(memory_service, "arbitrate_fact_relations_batch", arbitrate)
    try:
        async with AsyncSessionLocal() as db:
            result = await memory_service.reconcile_saved_memory(db, uid, mid, release_remote=True)
            assert result["status"] == "PAUSED"
            assert (await db.get(UserMemory, prior)).status == "active"
            assert (await db.get(UserMemory, mid)).status == "pending"
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))
