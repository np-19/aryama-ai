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
    from app.db import mongo

    update = AsyncMock(side_effect=[SimpleNamespace(modified_count=0), SimpleNamespace(modified_count=1)])
    monkeypatch.setattr(mongo, "get_guest_db", lambda: {"guest_sessions": SimpleNamespace(update_one=update)})
    persistence = ChatTurnPersistence(
        session_id="guest", user_id=None, model_id="model", prompt_id="older",
        edited_message_id=None, regenerate_message_id=None, session_deleted=lambda: False,
    )

    await persistence.discard_unanswered_prompt()
    assert await mongo.append_guest_reply("guest", "newer", {"id": "reply", "role": "model"})

    stopped, answered = [call.args for call in update.await_args_list]
    for (predicate, _), prompt_id in ((stopped, "older"), (answered, "newer")):
        assert predicate == {
            "_id": "guest",
            "$expr": {
                "$let": {
                    "vars": {"last": {"$arrayElemAt": ["$messages", -1]}},
                    "in": {"$and": [
                        {"$eq": ["$$last.id", {"$literal": prompt_id}]},
                        {"$eq": ["$$last.role", "user"]},
                    ]},
                },
            },
        }
    assert stopped[1]["$pop"] == {"messages": 1}
    assert answered[1]["$push"] == {"messages": {"id": "reply", "role": "model"}}
