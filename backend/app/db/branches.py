"""
Versions of a prompt or reply, and the branch of the chat each one leads to.

Messages form a tree: ``parent_id`` is the message before. Editing a prompt adds a
sibling prompt and whatever followed the old version stays under it. Regeneration
replaces the latest reply in place. Two flags say what the user is looking at:

- ``is_selected``  the version chosen among its siblings (kept while its branch is
                   hidden, so coming back shows it as it was left)
- ``is_active``    on the branch being viewed: every message up to the first is selected

Everything that reads a conversation (history for the model, memory, summaries)
filters on ``is_active``; chat search also finds the other versions.

The active messages are always one chain in time order, so a message stored without a
parent (older chats, imports) belongs after the active message before it.
"""
import uuid
from typing import Any, Dict, List, Optional

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import EpisodeSummary, Message, Session as DbSession, SessionSummary
from app.services.attachment_storage import public_message_meta


async def active_messages(db: AsyncSession, session_id) -> List[Message]:
    """The conversation being viewed, oldest first."""
    rows = await db.execute(
        select(Message)
        .where((Message.session_id == session_id) & (Message.is_active.is_(True)))
        .order_by(Message.created_at.asc())
    )
    return list(rows.scalars().all())


async def link_chain(db: AsyncSession, session_id) -> List[Message]:
    """Give active messages stored without a parent the one before them. Returns the chain."""
    chain = await active_messages(db, session_id)
    for previous, message in zip(chain, chain[1:]):
        if message.parent_id is None:
            message.parent_id = previous.id
    await db.flush()
    return chain


async def select_version(db: AsyncSession, session: DbSession, message: Message) -> None:
    """View the branch that ``message`` is on. The caller commits."""
    await link_chain(db, session.id)
    rows = (
        await db.execute(
            select(Message.id, Message.parent_id, Message.turn_seq, Message.is_selected, Message.is_active,
                   Message.created_at)
            .where(Message.session_id == session.id)
            .order_by(Message.created_at.asc())
        )
    ).all()
    by_id = {r.id: r for r in rows}
    children: Dict[Optional[uuid.UUID], list] = {}
    for r in rows:
        children.setdefault(r.parent_id, []).append(r)

    # Choose it, and the branch points above it, among their siblings.
    selected = {r.id for r in rows if r.is_selected}
    node = by_id.get(message.id)
    while node is not None:
        selected -= {s.id for s in children[node.parent_id]}
        selected.add(node.id)
        node = by_id.get(node.parent_id)

    path, parent = [], None
    while children.get(parent):
        options = children[parent]
        chosen = next((o for o in reversed(options) if o.id in selected), options[-1])
        path.append(chosen.id)
        selected.add(chosen.id)
        parent = chosen.id
    active = set(path)

    async def mark(column, ids, value):
        if ids:
            await db.execute(update(Message).where(Message.id.in_(ids)).values({column: value}))

    await mark("is_selected", [r.id for r in rows if r.id in selected and not r.is_selected], True)
    await mark("is_selected", [r.id for r in rows if r.id not in selected and r.is_selected], False)
    await mark("is_active", [r.id for r in rows if r.id in active and not r.is_active], True)
    await mark("is_active", [r.id for r in rows if r.id not in active and r.is_active], False)

    changed = [r for r in rows if (r.id in active) != r.is_active]
    if changed:
        await invalidate_summaries(db, session, changed)
    await db.flush()


async def invalidate_summaries(db: AsyncSession, session: DbSession, changed) -> None:
    """Drop summaries affected by changes to the visible conversation."""
    until = session.context_summary_until
    if until and any(r.created_at <= until for r in changed):
        session.context_summary = ""
        session.context_summary_until = None

    from app.services.memory_service import refresh_branch_evidence
    await refresh_branch_evidence(db, session.id)
    # What memory knows about this chat (the worker summarizes turns after the cursor).
    first = min(r.turn_seq or 0 for r in changed)
    cursor = session.last_summarized_turn_seq or 0
    if cursor and first > cursor:
        return
    session.learning_progress = []
    await db.execute(
        delete(EpisodeSummary).where(
            (EpisodeSummary.session_id == session.id) & (EpisodeSummary.end_turn_seq >= first)
        )
    )
    await db.execute(delete(SessionSummary).where(SessionSummary.session_id == session.id))
    session.last_summarized_turn_seq = await db.scalar(
        select(func.coalesce(func.max(EpisodeSummary.end_turn_seq), 0)).where(EpisodeSummary.session_id == session.id)
    )


async def versions_of(db: AsyncSession, session_id, chain: List[Message]) -> Dict[uuid.UUID, List[str]]:
    """Message id → ids of all its versions, oldest first, for messages with more than one."""
    hidden = (
        await db.execute(
            select(Message.id, Message.parent_id, Message.role, Message.created_at)
            .where((Message.session_id == session_id) & (Message.is_active.is_(False)))
        )
    ).all()
    if not hidden:
        return {}
    groups: Dict[tuple, list] = {}
    for h in hidden:
        groups.setdefault((h.parent_id, h.role), []).append((h.created_at, h.id))
    out = {}
    for m in chain:
        others = groups.get((m.parent_id, m.role))
        if others:
            out[m.id] = [str(i) for _, i in sorted([*others, (m.created_at, m.id)])]
    return out


async def conversation(db: AsyncSession, session_id) -> List[Dict[str, Any]]:
    """The viewed branch as the API returns it, with ``versions`` where there are several."""
    chain = await active_messages(db, session_id)
    versions = await versions_of(db, session_id, chain)
    return [
        {
            "id": str(m.id),
            "role": m.role,
            "content": m.content,
            "metadata": public_message_meta(m.meta, session_id, m.id),
            "created_at": m.created_at.isoformat(),
            **({"versions": versions[m.id]} if m.id in versions else {}),
        }
        for m in chain
        if m.role in ("user", "model", "assistant")
    ]
