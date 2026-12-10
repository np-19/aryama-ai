"""Saving a temporary chat: it joins the history and memory learns from every exchange."""
import uuid
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import select

from app.api.chat import pair_turns


def _msg(role, content):
    return SimpleNamespace(role=role, content=content)


def test_pair_turns_matches_each_prompt_with_its_reply():
    messages = [
        _msg("user", "hi"),
        _msg("model", "hello"),
        _msg("user", "stopped before a reply"),
        _msg("user", "second"),
        _msg("tool", "ignored"),
        _msg("model", "answer"),
        _msg("model", "extra reply with no prompt"),
        _msg("user", "trailing prompt"),
    ]
    assert pair_turns(messages) == [("hi", "hello"), ("second", "answer")]


@pytest.mark.asyncio
async def test_save_temporary_session_endpoint():
    from app.main import app
    from app.db.database import AsyncSessionLocal
    from app.db.models import Message, Session as DbSession, User

    queued = []

    async def fake_enqueue(task_type, payload, *args, **kwargs):
        queued.append((task_type, payload))
        return True

    transport = ASGITransport(app=app)
    created_user_id = None
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        email = f"save_temp_{uuid.uuid4().hex[:8]}@example.com"
        reg = await client.post("/api/auth/register", json={"email": email, "password": "Password123!"})
        assert reg.status_code == 200
        auth = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        try:
            async with AsyncSessionLocal() as db:
                user = (await db.execute(select(User).where(User.email == email))).scalar_one()
                created_user_id = user.id
                sess = DbSession(user_id=user.id, title="Temp", is_temporary=True)
                db.add(sess)
                await db.commit()
                await db.refresh(sess)
                db.add_all([
                    Message(session_id=sess.id, user_id=user.id, turn_seq=1, role="user", content="I use Fedora"),
                    Message(session_id=sess.id, user_id=user.id, turn_seq=2, role="model", content="Noted."),
                    Message(session_id=sess.id, user_id=user.id, turn_seq=3, role="user", content="And Neovim"),
                    Message(session_id=sess.id, user_id=user.id, turn_seq=4, role="model", content="Nice."),
                ])
                await db.commit()
                sid = str(sess.id)

            # Not in the history before saving.
            listed = await client.get("/api/chat/sessions", headers=auth)
            assert sid not in [s["id"] for s in listed.json()]

            with patch("app.core.queue.enqueue_memory_task", new=fake_enqueue):
                res = await client.post(f"/api/chat/sessions/{sid}/save", headers=auth)
            assert res.status_code == 200
            assert res.json() == {"id": sid, "saved": True, "memory_jobs": 3}
            assert [t for t, _ in queued] == ["extract_turn_facts", "extract_turn_facts", "maybe_summarize_episode"]
            assert queued[0][1]["user_prompt"] == "I use Fedora"
            assert queued[1][1]["assistant_response"] == "Nice."

            listed = await client.get("/api/chat/sessions", headers=auth)
            assert sid in [s["id"] for s in listed.json()]

            # Saving again does nothing more.
            again = await client.post(f"/api/chat/sessions/{sid}/save", headers=auth)
            assert again.json()["memory_jobs"] == 0

            # Someone else's chat, or no sign-in, can't be saved.
            other = await client.post(f"/api/chat/sessions/{uuid.uuid4()}/save", headers=auth)
            assert other.status_code == 404
            anon = await client.post(f"/api/chat/sessions/{sid}/save")
            assert anon.status_code in (401, 403)
        finally:
            if created_user_id:
                async with AsyncSessionLocal() as db:
                    user_obj = (await db.execute(select(User).where(User.id == created_user_id))).scalar_one_or_none()
                    if user_obj:
                        await db.delete(user_obj)
                        await db.commit()
