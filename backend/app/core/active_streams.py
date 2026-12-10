"""
Replies being generated right now, by chat session id (this process only).

Deleting a chat cancels its reply: generation stops (and with it the LLM call), and
the orchestrator is told the chat is gone so its stop handling saves nothing.
"""
import asyncio
from dataclasses import dataclass
from typing import Dict, Set


@dataclass(eq=False)
class ActiveStream:
    session_id: str
    task: asyncio.Task
    deleted: bool = False


_streams: Dict[str, Set[ActiveStream]] = {}


def register(session_id: str) -> ActiveStream:
    """Register the current task as streaming a reply for session_id."""
    stream = ActiveStream(session_id=str(session_id), task=asyncio.current_task())
    _streams.setdefault(stream.session_id, set()).add(stream)
    return stream


def unregister(stream: ActiveStream) -> None:
    group = _streams.get(stream.session_id)
    if group is None:
        return
    group.discard(stream)
    if not group:
        _streams.pop(stream.session_id, None)


def is_streaming(session_id: str) -> bool:
    return bool(_streams.get(str(session_id)))


def cancel_for_deleted_session(session_id: str) -> int:
    """Mark every reply of this session as deleted and cancel it. Returns how many."""
    group = list(_streams.get(str(session_id), ()))
    for stream in group:
        stream.deleted = True
        if stream.task is not None and not stream.task.done():
            stream.task.cancel()
    return len(group)
