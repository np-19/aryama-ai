from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

from app.services.memory_evidence import refresh_branch_evidence


async def test_reconcile_counts_links_and_batches_shared_profiles():
    user, space, message = uuid4(), uuid4(), uuid4()
    facts = [SimpleNamespace(id=uuid4(), user_id=user, space_id=space) for _ in range(100)]
    links = [
        SimpleNamespace(memory_id=facts[0].id, message_ids=[str(message), str(message)]),
        SimpleNamespace(memory_id=facts[0].id, message_ids=[]),
        SimpleNamespace(memory_id=facts[1].id, message_ids=[str(uuid4())]),
    ]
    db = AsyncMock()
    db.scalars.side_effect = [SimpleNamespace(all=lambda rows=rows: rows) for rows in (facts, links, [message])]
    await refresh_branch_evidence(db, uuid4())
    assert facts[0].evidence_count == 2 and facts[0].is_active
    assert all(f.evidence_count == 0 and not f.is_active for f in facts[1:])
    assert db.execute.await_count == 0
