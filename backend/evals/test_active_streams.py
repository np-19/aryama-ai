import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.core import active_streams
from app.orchestrator.agent import AgentOrchestrator
from app.orchestrator.turn_lifecycle import TurnLifecycle
from app.orchestrator.turn_state import TurnState
from app.services.chat_turns import ChatTurnPersistence, SaveFailure


async def test_deleting_a_session_cancels_its_reply():
    started = asyncio.Event()
    holder = {}

    async def reply():
        holder["stream"] = active_streams.register("s1")
        try:
            started.set()
            await asyncio.sleep(30)  # a reply still being generated
        finally:
            active_streams.unregister(holder["stream"])

    task = asyncio.create_task(reply())
    await started.wait()

    assert active_streams.cancel_for_deleted_session("s1") == 1
    with pytest.raises(asyncio.CancelledError):
        await task
    assert holder["stream"].deleted is True
    # Unregistered on the way out: a second delete finds nothing.
    assert active_streams.cancel_for_deleted_session("s1") == 0


async def test_other_sessions_keep_streaming():
    started = asyncio.Event()

    async def reply():
        stream = active_streams.register("keep")
        try:
            started.set()
            await asyncio.sleep(0.05)
            return "finished"
        finally:
            active_streams.unregister(stream)

    task = asyncio.create_task(reply())
    await started.wait()
    assert active_streams.cancel_for_deleted_session("other") == 0
    assert await task == "finished"


async def test_stop_handling_saves_nothing_for_a_deleted_chat():
    orch = AgentOrchestrator.__new__(AgentOrchestrator)
    orch.active_stream = active_streams.ActiveStream(session_id="s2", task=None, deleted=True)
    save_reply = AsyncMock()
    discard_prompt = AsyncMock()
    persistence = ChatTurnPersistence(
        session_id="s2", user_id=None, model_id="model", prompt_id="prompt-id",
        edited_message_id=None, regenerate_message_id=None, session_deleted=orch._session_deleted,
    )
    with patch.object(persistence, "save_reply", save_reply), \
         patch.object(persistence, "discard_unanswered_prompt", discard_prompt):
        await TurnLifecycle(TurnState(), persistence, "request", "prompt", True).stop()
    save_reply.assert_not_awaited()
    discard_prompt.assert_not_awaited()
    # The final save is skipped too.
    assert await persistence.save_reply("text", "prompt", [], [], {}, {}) is SaveFailure.SESSION_DELETED


async def test_guest_stop_and_reply_match_the_streams_prompt_atomically(monkeypatch):
    from uuid import uuid4
    from app.db import guest_sessions as guests

    sid = str(uuid4())
    await guests.append_guest_message(sid, {"id": "newer", "role": "user"}, lease_id="new")
    persistence = ChatTurnPersistence(
        session_id=sid, user_id=None, model_id="model", prompt_id="older",
        edited_message_id=None, regenerate_message_id=None, session_deleted=lambda: False,
    )
    try:
        await persistence.discard_unanswered_prompt()
        reply = {"id": "reply", "role": "model"}
        assert not await guests.append_guest_reply(sid, "newer", reply, lease_id="old")
        assert await guests.append_guest_reply(sid, "newer", reply, lease_id="new")
        assert (await guests.get_guest_session(sid))["messages"][-1] == reply
    finally:
        await guests.delete_guest_session(sid)
