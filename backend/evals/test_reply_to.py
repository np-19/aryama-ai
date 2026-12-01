"""reply_to: the marker on a user turn that answers a choices/form block."""
import json
import uuid

import pytest
from fastapi import HTTPException

from app.api.chat import parse_reply_to


def _raw(**overrides):
    data = {"message_id": "abc-123", "block_index": 0, "kind": "choices"}
    data.update(overrides)
    return json.dumps(data)


def test_parse_reply_to_absent():
    assert parse_reply_to(None) is None
    assert parse_reply_to("") is None
    assert parse_reply_to("   ") is None


def test_parse_reply_to_valid():
    assert parse_reply_to(_raw()) == {"message_id": "abc-123", "block_index": 0, "kind": "choices"}
    assert parse_reply_to(_raw(kind="form", block_index=3))["block_index"] == 3


@pytest.mark.parametrize(
    "raw",
    [
        "not json",
        "[1, 2]",
        json.dumps({"message_id": "a", "block_index": 0}),  # missing kind
        _raw(extra="x"),  # unknown key
        _raw(kind="chart"),  # only choices/form can be answered
        _raw(message_id=""),
        _raw(message_id=5),
        _raw(message_id="x" * 101),
        _raw(block_index=-1),
        _raw(block_index=1000),
        _raw(block_index="2"),
        _raw(block_index=True),
        _raw(block_index=1.5),
        json.dumps({"message_id": "a" * 90, "block_index": 0, "kind": "form", "pad": "x" * 1100}),
    ],
)
def test_parse_reply_to_rejects(raw):
    with pytest.raises(HTTPException) as err:
        parse_reply_to(raw)
    assert err.value.status_code == 400


def test_parse_reply_to_size_limit():
    with pytest.raises(HTTPException) as err:
        parse_reply_to(" " * 1000 + _raw())
    assert "too large" in err.value.detail


@pytest.mark.asyncio
async def test_chat_stream_stores_reply_to():
    """Signed-in and guest turns store reply_to in the user message meta; a bad one is a 400."""
    from unittest.mock import patch
    import httpx
    from httpx import ASGITransport
    from sqlalchemy import select
    from app.main import app
    from app.db.database import AsyncSessionLocal
    from app.db.models import User, Message
    from app.db.mongo import delete_guest_session, get_guest_session

    async def fake_run_stream(self, **kwargs):
        yield f"data: {json.dumps({'type': 'done', 'usage': {}})}\n\n"

    reply = {"message_id": str(uuid.uuid4()), "block_index": 1, "kind": "form"}
    transport = ASGITransport(app=app)
    created_user_id = None
    guest_session_id = None

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        email = f"reply_to_{uuid.uuid4().hex[:8]}@example.com"
        reg_res = await client.post("/api/auth/register", json={"email": email, "password": "Password123!"})
        assert reg_res.status_code == 200
        token = reg_res.json()["access_token"]
        auth = {"Authorization": f"Bearer {token}"}
        async with AsyncSessionLocal() as db:
            created_user_id = (await db.execute(select(User).where(User.email == email))).scalar_one().id

        try:
            with patch("app.api.chat.AgentOrchestrator.run_stream", new=fake_run_stream):
                bad = await client.post(
                    "/api/chat/stream",
                    headers=auth,
                    data={"prompt": "Postgres", "reply_to": _raw(kind="chart")},
                )
                assert bad.status_code == 400

                res = await client.post(
                    "/api/chat/stream",
                    headers=auth,
                    data={"prompt": 'Form "Setup":\nName: notes', "reply_to": json.dumps(reply)},
                )
                assert res.status_code == 200
                init = json.loads(res.text.split("data: ", 1)[1].split("\n", 1)[0])
                async with AsyncSessionLocal() as db:
                    msg = (
                        await db.execute(select(Message).where(Message.id == uuid.UUID(init["user_message_id"])))
                    ).scalar_one()
                    assert msg.meta["reply_to"] == reply

                plain = await client.post("/api/chat/stream", headers=auth, data={"prompt": "Hello"})
                init = json.loads(plain.text.split("data: ", 1)[1].split("\n", 1)[0])
                async with AsyncSessionLocal() as db:
                    msg = (
                        await db.execute(select(Message).where(Message.id == uuid.UUID(init["user_message_id"])))
                    ).scalar_one()
                    assert "reply_to" not in (msg.meta or {})

                guest = await client.post(
                    "/api/chat/stream",
                    headers={"X-Forwarded-For": "198.51.100.91"},
                    data={"prompt": "Postgres", "reply_to": json.dumps({**reply, "kind": "choices"})},
                )
                assert guest.status_code == 200
                guest_session_id = guest.headers.get("X-Session-ID")
                doc = await get_guest_session(guest_session_id)
                user_msgs = [m for m in doc["messages"] if m["role"] == "user"]
                assert user_msgs[-1]["metadata"]["reply_to"] == {**reply, "kind": "choices"}
        finally:
            if guest_session_id:
                await delete_guest_session(guest_session_id)
            if created_user_id:
                async with AsyncSessionLocal() as db:
                    user_obj = (await db.execute(select(User).where(User.id == created_user_id))).scalar_one_or_none()
                    if user_obj:
                        await db.delete(user_obj)
                        await db.commit()
