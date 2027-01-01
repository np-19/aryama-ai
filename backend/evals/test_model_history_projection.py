from datetime import datetime, timedelta, timezone
from uuid import uuid4

from sqlalchemy import delete, insert

from app.db.database import AsyncSessionLocal
from app.db.models import Message, Session, User
from app.services.chat_preparation import load_model_history
from app.tools.tool_history import annotate_history


async def test_compacted_history_preserves_recent_inputs_and_original_tool_ids():
    uid, sid = uuid4(), uuid4()
    start = datetime.now(timezone.utc)
    async with AsyncSessionLocal.begin() as db:
        await db.execute(insert(User).values(id=uid, email=f"{uid}@example.invalid", password_hash="fixture"))
        await db.execute(insert(Session).values(id=sid, user_id=uid))
        await db.execute(insert(Message), [
            dict(session_id=sid, created_at=start + timedelta(seconds=i),
                 role="user" if i % 2 == 0 else "model", content=f"message {i}",
                 meta={"tools": [{"name": "search_docs", "result": str(i)}]} if i % 2 else {})
            for i in range(24)
        ])
    try:
        async with AsyncSessionLocal() as db:
            end = start + timedelta(seconds=24)
            cutoff = start + timedelta(seconds=21)
            full = await load_model_history(db, sid, end)
            projected = await load_model_history(db, sid, end, cutoff)
            assert projected[0]["content"] == ""
            assert projected[-12:] == full[-12:]
            ordinary_history, ordinary_tools = annotate_history(full)
            projected_history, projected_tools = annotate_history(projected)
            assert projected_tools == ordinary_tools
            assert "t1.1" in projected_tools
            assert projected_history[-2:] == ordinary_history[-2:]
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))
