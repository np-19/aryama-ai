"""Editing preserves a branch. Regenerating replaces the latest reply in place."""
import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import select

from app.db.database import AsyncSessionLocal
from app.db.models import ChatTurnLease, EpisodeSummary, Message, Session as DbSession, SessionSummary, User
from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.turn_lifecycle import TurnLifecycle
from app.orchestrator.turn_state import TurnState
from app.providers.base import BaseLLMProvider
from app.providers.models import LLMChunk, LLMChunkType


class Echo(BaseLLMProvider):
    """Replies with the next text given, and records what it was sent."""

    def __init__(self):
        super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
        self.reply = "ok"
        self.fail_after_reply = False
        self.seen = None

    async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
        self.seen = str(messages)
        if self.reply is None:
            yield LLMChunk(type=LLMChunkType.ERROR, error="model down")
            return
        yield LLMChunk(type=LLMChunkType.TOKEN, text=self.reply)
        if self.fail_after_reply:
            yield LLMChunk(type=LLMChunkType.ERROR, error="model down")
            return
        yield LLMChunk(type=LLMChunkType.DONE)


class Chat:
    def __init__(self, client, auth, provider):
        self.client, self.auth, self.provider, self.sid = client, auth, provider, None

    async def send(self, prompt, reply, **form):
        self.provider.reply = reply
        data = {"prompt": prompt, **form}
        if self.sid:
            data["session_id"] = self.sid
        res = await self.client.post("/api/chat/stream", data=data, headers=self.auth)
        assert res.status_code == 200, res.text
        for line in res.text.splitlines():
            if line.startswith("data: ") and '"session_init"' in line:
                self.sid = json.loads(line[6:])["session_id"]
        return await self.history()

    async def history(self):
        res = await self.client.get(f"/api/chat/sessions/{self.sid}", headers=self.auth)
        assert res.status_code == 200, res.text
        return res.json()["messages"]

    async def show(self, message_id, auth=None):
        return await self.client.post(
            f"/api/chat/sessions/{self.sid}/versions/{message_id}", headers=auth or self.auth
        )


def texts(messages):
    return [m["content"] for m in messages]


@asynccontextmanager
async def open_chat():
    from app.main import app

    provider = Echo()
    email = f"versions_{uuid.uuid4().hex[:8]}@example.com"
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        reg = await client.post("/api/auth/register", json={"email": email, "password": "Password123!"})
        assert reg.status_code == 200, reg.text
        auth = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        try:
            with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider), \
                 patch("app.core.queue.enqueue_memory_task", new=AsyncMock(return_value=True)):
                yield Chat(client, auth, provider)
        finally:
            async with AsyncSessionLocal() as db:
                user = await db.scalar(select(User).where(User.email == email))
                if user:
                    await db.delete(user)
                    await db.commit()


@pytest.mark.asyncio
async def test_edit_keeps_the_whole_earlier_branch():
    async with open_chat() as chat:
        await chat.send("first", "r-first")
        before = await chat.send("second", "r-second")
        await chat.send("third", "r-third")

        edited = await chat.send("second, edited", "r-edited", truncate_from_message_id=before[2]["id"])
        assert texts(edited) == ["first", "r-first", "second, edited", "r-edited"]
        assert edited[2]["versions"] == [before[2]["id"], edited[2]["id"]]
        assert "versions" not in edited[0] and "versions" not in edited[3]
        assert "r-first" in chat.provider.seen
        assert "r-second" not in chat.provider.seen and "third" not in chat.provider.seen

        res = await chat.show(before[2]["id"])
        assert texts(res.json()["messages"]) == ["first", "r-first", "second", "r-second", "third", "r-third"]

        # Continuing the earlier branch; the other one stays as it was.
        await chat.send("fourth", "r-fourth")
        assert "r-third" in chat.provider.seen and "r-edited" not in chat.provider.seen
        res = await chat.show(edited[2]["id"])
        assert texts(res.json()["messages"]) == ["first", "r-first", "second, edited", "r-edited"]
        res = await chat.show(before[2]["id"])
        assert texts(res.json()["messages"])[-1] == "r-fourth"


@pytest.mark.asyncio
async def test_the_first_prompt_can_have_versions():
    async with open_chat() as chat:
        a = await chat.send("one", "r1")
        b = await chat.send("two", "r2", truncate_from_message_id=a[0]["id"])
        c = await chat.send("three", "r3", truncate_from_message_id=b[0]["id"])
        assert texts(c) == ["three", "r3"]
        assert c[0]["versions"] == [a[0]["id"], b[0]["id"], c[0]["id"]]
        res = await chat.show(a[0]["id"])
        assert texts(res.json()["messages"]) == ["one", "r1"]


@pytest.mark.asyncio
async def test_regenerate_replaces_the_reply_and_keeps_account_usage():
    async with open_chat() as chat:
        first = await chat.send("q", "answer A")
        again = await chat.send("q", "answer B", skip_save_user_message="true", truncate_from_message_id=first[1]["id"])
        assert texts(again) == ["q", "answer B"]
        assert [m["id"] for m in again] == [m["id"] for m in first]
        assert "versions" not in again[1]
        assert "answer A" not in chat.provider.seen

        twice = await chat.send("q", "answer C", skip_save_user_message="true", truncate_from_message_id=first[1]["id"])
        assert texts(twice) == ["q", "answer C"]
        assert twice[1]["id"] == first[1]["id"] and "versions" not in twice[1]
        usage = (await chat.client.get("/api/chat/usage", headers=chat.auth)).json()
        assert usage["turns_count"] == 3
        assert usage["by_model"][0]["turns_count"] == 3

        more = await chat.send("follow-up", "next answer")
        assert texts(more) == ["q", "answer C", "follow-up", "next answer"]
        assert "answer C" in chat.provider.seen and "answer A" not in chat.provider.seen
        stale = await chat.client.post("/api/chat/stream", headers=chat.auth, data={
            "session_id": chat.sid, "prompt": "q", "skip_save_user_message": "true",
            "truncate_from_message_id": first[1]["id"],
        })
        assert stale.status_code == 409
        assert texts(await chat.history()) == texts(more)


@pytest.mark.asyncio
async def test_a_turn_without_an_answer_goes_back_to_the_earlier_version():
    async with open_chat() as chat:
        first = await chat.send("q", "answer")
        await chat.send("more", "r-more")
        whole = ["q", "answer", "more", "r-more"]

        after = await chat.send("q edited", None, truncate_from_message_id=first[0]["id"])
        assert texts(after) == whole and not any("versions" in m for m in after)

        after = await chat.send("more", None, skip_save_user_message="true", truncate_from_message_id=after[3]["id"])
        assert texts(after) == whole and not any("versions" in m for m in after)
        chat.provider.fail_after_reply = True
        after = await chat.send("more", "unfinished", skip_save_user_message="true", truncate_from_message_id=after[3]["id"])
        assert texts(after) == whole

        # Stop before any text while regenerating saves nothing either.
        async with AsyncSessionLocal() as db:
            user_id = str((await db.get(DbSession, uuid.UUID(chat.sid))).user_id)
        orch = AgentOrchestrator(
            db=None, session_id=chat.sid, user_id=user_id, provider=chat.provider,
            prompt_id=after[2]["id"], regenerate_message_id=after[3]["id"],
        )
        await TurnLifecycle(TurnState(), orch.turn_persistence, orch.request_id, "more", True, False).stop()
        assert texts(await chat.history()) == whole


@pytest.mark.asyncio
async def test_guest_regeneration_replaces_the_last_reply_only_after_it_succeeds():
    from app.db.guest_sessions import delete_guest_session
    from app.main import app

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        provider = Echo()
        chat = Chat(client, {}, provider)
        try:
            with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=provider):
                first = await chat.send("guest question", "guest answer A")
                options = {"skip_save_user_message": "true", "truncate_from_message_id": first[1]["id"]}
                failed = await chat.send("guest question", None, **options)
                assert texts(failed) == texts(first)

                second = await chat.send("guest question", "guest answer B", **options)
                assert texts(second) == ["guest question", "guest answer B"]
                assert [m["id"] for m in second] == [m["id"] for m in first]
                assert "guest answer A" not in provider.seen
        finally:
            if chat.sid:
                await delete_guest_session(chat.sid)


@pytest.mark.asyncio
async def test_guest_stop_cannot_pop_the_prompt_from_a_newer_stream():
    from app.db.guest_sessions import (
        append_guest_reply, create_or_update_guest_session, delete_guest_session,
        discard_trailing_guest_user_message, get_guest_session,
    )

    session_id = str(uuid.uuid4())
    older = {"id": str(uuid.uuid4()), "role": "user", "content": "Older question"}
    newer = {"id": str(uuid.uuid4()), "role": "user", "content": "Newer question"}
    reply = {"id": str(uuid.uuid4()), "role": "model", "content": "Newer answer"}
    await create_or_update_guest_session(session_id, "Overlapping guest turns", messages=[older, newer])
    try:
        assert not await discard_trailing_guest_user_message(session_id, older["id"])
        assert not await append_guest_reply(session_id, older["id"], reply)
        assert (await get_guest_session(session_id))["messages"] == [older, newer]
        assert await append_guest_reply(session_id, newer["id"], reply)
        assert not await discard_trailing_guest_user_message(session_id, newer["id"])
        assert (await get_guest_session(session_id))["messages"] == [older, newer, reply]
    finally:
        await delete_guest_session(session_id)


@pytest.mark.asyncio
async def test_search_finds_hidden_versions_but_memory_does_not():
    async with open_chat() as chat:
        first = await chat.send("tell me about zanzibar", "cloves")
        await chat.send("tell me about peru", "llamas", truncate_from_message_id=first[0]["id"])

        async def search(q):
            with patch("app.api.chat_search.get_embedding", new=AsyncMock(return_value=None), create=True):
                res = await chat.client.get("/api/chat/search", params={"q": q}, headers=chat.auth)
            return [r for r in res.json() if r["session_id"] == chat.sid]

        assert (await search("zanzibar"))[0]["version_id"] == first[0]["id"]
        assert (await search("llamas"))[0]["version_id"] is None


@pytest.mark.asyncio
async def test_switching_drops_summaries_of_the_other_branch():
    async with open_chat() as chat:
        a = await chat.send("one", "r1")
        b = await chat.send("two", "r2")
        async with AsyncSessionLocal() as db:
            s = await db.get(DbSession, uuid.UUID(chat.sid))
            s.context_summary, s.context_summary_until = "old", datetime.now(timezone.utc)
            s.last_summarized_turn_seq = 2
            for end in (1, 2):
                db.add(EpisodeSummary(session_id=s.id, user_id=s.user_id, start_turn_seq=1, end_turn_seq=end, summary_content="e"))
            db.add(SessionSummary(session_id=s.id, user_id=s.user_id, summary_content="s"))
            await db.commit()
        edited = await chat.send("two edited", "r2b", truncate_from_message_id=b[2]["id"])
        async with AsyncSessionLocal() as db:
            s = await db.get(DbSession, uuid.UUID(chat.sid))
            assert not s.context_summary and s.context_summary_until is None
            assert s.last_summarized_turn_seq == 1
            assert await db.scalar(select(SessionSummary.id).where(SessionSummary.session_id == s.id)) is None
            updated_at = s.updated_at
        await chat.show(b[2]["id"])
        async with AsyncSessionLocal() as db:
            s = await db.get(DbSession, uuid.UUID(chat.sid))
            assert s.updated_at == updated_at  # looking isn't activity
        assert a[0]["id"] != edited[2]["id"]


@pytest.mark.asyncio
async def test_only_the_owner_switches_and_not_mid_reply():
    async with open_chat() as chat, open_chat() as other:
        first = await chat.send("q", "a")
        assert (await chat.show(first[0]["id"], auth=other.auth)).status_code == 404
        assert (await chat.show(uuid.uuid4())).status_code == 404
        assert (await chat.show("nope")).status_code == 400
        with patch("app.api.chat.active_streams.is_streaming", return_value=True):
            assert (await chat.show(first[0]["id"])).status_code == 409


@pytest.mark.asyncio
async def test_temporary_chat_survives_turns_but_stays_out_of_history():
    async with open_chat() as chat:
        await chat.send("private first", "reply", temporary_memory="true")
        messages = await chat.send("private second", "next")
        assert texts(messages) == ["private first", "reply", "private second", "next"]
        listing = await chat.client.get("/api/chat/sessions", headers=chat.auth)
        assert listing.status_code == 200 and chat.sid not in listing.text
        async with AsyncSessionLocal() as db:
            stored = await db.get(DbSession, uuid.UUID(chat.sid))
            assert stored.memory_excluded and stored.temporary_until > datetime.now(timezone.utc)


@pytest.mark.asyncio
async def test_persisted_turn_lease_guards_other_requests_and_recovers_prompt():
    async with open_chat() as chat:
        first = await chat.send("Original", "Original reply")
        created = await chat.send("Interrupted", "Placeholder")
        sid = uuid.UUID(chat.sid)
        interrupted = uuid.UUID(created[2]["id"])
        lease = ChatTurnLease(
            session_id=sid, prompt_id=interrupted, owns_prompt=True,
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=1),
        )
        async with AsyncSessionLocal.begin() as db:
            await db.delete(await db.get(Message, uuid.UUID(created[3]["id"])))
            db.add(lease)

        duplicate = await chat.client.post("/api/chat/stream", headers=chat.auth, data={
            "session_id": chat.sid, "prompt": "Duplicate",
        })
        assert duplicate.status_code == 409, duplicate.text
        assert (await chat.show(first[0]["id"])).status_code == 409

        async with AsyncSessionLocal.begin() as db:
            saved_lease = await db.get(ChatTurnLease, sid)
            saved_lease.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        messages = await chat.send("Replacement", "Recovered")
        assert texts(messages) == ["Original", "Original reply", "Replacement", "Recovered"]
        async with AsyncSessionLocal() as db:
            assert await db.get(ChatTurnLease, sid) is None


async def test_nested_switch_then_regenerate_preserves_other_versions():
    async with open_chat() as chat:
        original = await chat.send("first", "one")
        edited = await chat.send("edited", "two", truncate_from_message_id=original[0]["id"])
        child = await chat.send("child", "three")
        nested = await chat.send("nested", "four", truncate_from_message_id=child[2]["id"])
        assert texts((await chat.show(original[0]["id"])).json()["messages"]) == ["first", "one"]
        assert texts((await chat.show(edited[0]["id"])).json()["messages"]) == texts(nested)
        replaced = await chat.send("nested", "five", skip_save_user_message="true",
                                   truncate_from_message_id=nested[-1]["id"])
        assert replaced[-1]["id"] == nested[-1]["id"]
        assert texts(replaced) == ["edited", "two", "nested", "five"]
        assert texts((await chat.show(child[2]["id"])).json()["messages"]) == texts(child)
