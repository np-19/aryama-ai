import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4, UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, select

from app.api import memory
from app.db.database import AsyncSessionLocal
from app.db.models import MemoryConflict, UserMemory, User


@pytest.fixture
async def conflict():
    async with AsyncSessionLocal.begin() as db:
        user = User(email=f"{uuid4()}@example.org", password_hash="x")
        db.add(user)
        await db.flush()
        old = UserMemory(user_id=user.id, fact_content="old", is_locked=True)
        db.add(old)
        await db.flush()
        proposal = MemoryConflict(existing_memory_id=old.id, user_id=user.id, proposed_fact="new")
        db.add(proposal)
    try:
        yield user, old.id, proposal.id
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == user.id))


async def decide(case, action="accept", locked=False):
    user, _, cid = case
    async with AsyncSessionLocal() as db:
        req = memory.ResolveConflictRequest(action=action, lock_adopted=locked)
        return await memory.resolve_memory_conflict(str(cid), req, user, db)


@pytest.mark.parametrize("locked", [True, False])
async def test_operator_decision_is_final(conflict, locked, monkeypatch):
    user, mid, cid = conflict
    arbitrate = AsyncMock(side_effect=AssertionError("must not arbitrate again"))
    monkeypatch.setattr(memory, "save_fact_with_arbitration", arbitrate)
    result = await decide(conflict, locked=locked)
    async with AsyncSessionLocal() as db:
        old = await db.get(UserMemory, mid)
        adopted = await db.get(UserMemory, UUID(result["result"]["memory_id"]))
        assert old.superseded_by_id == adopted.id and not old.is_active
        assert adopted.is_locked is locked and adopted.is_active
        assert (await db.get(MemoryConflict, cid)).status == "accepted"
        assert not await db.scalar(select(MemoryConflict).where(
            MemoryConflict.user_id == user.id, MemoryConflict.status == "pending"))


async def test_concurrent_decision_only_one_wins(conflict):
    results = await asyncio.gather(decide(conflict), decide(conflict, "dismiss"), return_exceptions=True)
    assert sum(isinstance(r, dict) for r in results) == 1
    assert sum(isinstance(r, HTTPException) and r.status_code == 400 for r in results) == 1


async def test_conflict_rollback_and_stale_target(conflict, monkeypatch):
    user, mid, cid = conflict
    monkeypatch.setattr(memory, "sync_active_flag", lambda _mem: (_ for _ in ()).throw(RuntimeError("rollback")))
    with pytest.raises(RuntimeError, match="rollback"):
        await decide(conflict)
    async with AsyncSessionLocal.begin() as db:
        assert (await db.get(MemoryConflict, cid)).status == "pending"
        assert not await db.scalar(select(UserMemory).where(UserMemory.user_id == user.id, UserMemory.id != mid))
        (await db.get(UserMemory, mid)).status = "superseded"
    with pytest.raises(HTTPException) as error:
        await decide(conflict)
    assert error.value.status_code == 409
