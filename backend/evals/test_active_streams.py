import asyncio

import pytest

from app.core import active_streams
from app.orchestrator.agent import AgentOrchestrator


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
    orch._live = {"text": ["partial"], "tools": [], "images": [], "mem_ctx": {},
                  "usage": dict, "img_atts": [], "saved": False}
    calls = []

    async def fail(*args, **kwargs):
        calls.append(args)

    orch._persist_turn = fail
    orch._discard_unanswered_user_message = fail

    await orch._handle_stop("prompt", True, True, None, None)
    assert calls == []
    # The final save is skipped too.
    assert await AgentOrchestrator._persist_turn(orch, "text", "prompt", [], [], {}, {}) is None
