"""Service helpers for Space-scoped learning and project progress tracking."""
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SpaceProgress, SpaceProgressRevision

VALID_PROGRESS_LEVELS = ("planned", "introduced", "practicing", "covered", "independent")
_VALID_LEVEL_SET = frozenset(VALID_PROGRESS_LEVELS)
MAX_PROGRESS_ITEMS_PER_SPACE = 100
_UNSET = object()


def _to_uuid(value: Any) -> Optional[uuid.UUID]:
    if value is None:
        return None
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


def normalize_topic_key(topic: str) -> str:
    """Normalizes a topic title or explicit key into a canonical Space-unique key."""
    return re.sub(r"[^a-z0-9]+", " ", (topic or "").strip().lower()).strip()[:120]


def _key_tokens(key: str) -> set[str]:
    return {
        tok
        for tok in re.findall(r"[a-z0-9]+", key.lower())
        if len(tok) > 1 or tok.isdigit()
    }


def _fuzzy_match_existing(
    existing: List[SpaceProgress],
    topic: str,
    topic_key: str,
) -> Optional[SpaceProgress]:
    """Finds an existing progress row for exact or near-duplicate topic titles."""
    for row in existing:
        if row.topic_key == topic_key:
            return row

    incoming_tokens = _key_tokens(topic_key or topic)
    if len(incoming_tokens) < 2:
        return None

    best_row: Optional[SpaceProgress] = None
    best_score = 0.0
    for row in existing:
        row_tokens = _key_tokens(row.topic_key or row.topic)
        if len(row_tokens) < 2:
            continue
        overlap = len(incoming_tokens & row_tokens)
        if overlap < 2:
            continue
        union = len(incoming_tokens | row_tokens)
        jaccard = overlap / union if union else 0.0
        subset_ratio = overlap / max(len(incoming_tokens), len(row_tokens))
        is_subset = incoming_tokens.issubset(row_tokens) or row_tokens.issubset(incoming_tokens)
        if (is_subset and subset_ratio >= 0.5) or jaccard >= 0.72:
            score = max(jaccard, subset_ratio if is_subset else 0.0)
            if score > best_score:
                best_score = score
                best_row = row
    return best_row


async def list_space_progress(
    db: AsyncSession,
    user_id: Any,
    space_id: Any,
    *,
    section: Optional[str] = None,
    limit: int = 100,
) -> List[SpaceProgress]:
    uid = _to_uuid(user_id)
    sid = _to_uuid(space_id)
    if not uid or not sid:
        return []
    stmt = select(SpaceProgress).where(
        SpaceProgress.user_id == uid,
        SpaceProgress.space_id == sid,
    )
    if section is not None and section.strip():
        stmt = stmt.where(SpaceProgress.section == section.strip()[:120])
    stmt = stmt.order_by(SpaceProgress.updated_at.desc(), SpaceProgress.position.asc()).limit(limit)
    return list((await db.scalars(stmt)).all())


async def _record_revision(
    db: AsyncSession,
    row: SpaceProgress,
    session_id: Optional[uuid.UUID],
    now: datetime,
) -> None:
    latest = await db.scalar(
        select(SpaceProgressRevision)
        .where(SpaceProgressRevision.progress_id == row.id)
        .order_by(SpaceProgressRevision.seq.desc(), SpaceProgressRevision.created_at.desc())
        .limit(1)
    )
    if latest is not None and latest.session_id == session_id:
        latest.topic = row.topic
        latest.section = row.section or ""
        latest.level = row.level
        latest.notes = row.notes or ""
        latest.next_step = row.next_step or ""
        latest.created_at = now
        return

    db.add(
        SpaceProgressRevision(
            progress_id=row.id,
            user_id=row.user_id,
            space_id=row.space_id,
            session_id=session_id,
            topic=row.topic,
            section=row.section or "",
            level=row.level,
            notes=row.notes or "",
            next_step=row.next_step or "",
            seq=(latest.seq if latest is not None else 0) + 1,
            created_at=now,
        )
    )


async def upsert_space_progress(
    db: AsyncSession,
    user_id: Any,
    space_id: Any,
    items: List[Dict[str, Any]],
    *,
    source_session_id: Any = None,
    fuzzy_match: bool = False,
) -> List[SpaceProgress]:
    """Upserts progress items for a Space, deduplicating by topic_key (or fuzzy topic match)."""
    uid = _to_uuid(user_id)
    sid = _to_uuid(space_id)
    sess_id = _to_uuid(source_session_id)
    if not uid or not sid or not items:
        return []

    existing = list(
        (
            await db.scalars(
                select(SpaceProgress)
                .where(SpaceProgress.user_id == uid, SpaceProgress.space_id == sid)
                .order_by(SpaceProgress.position.asc(), SpaceProgress.created_at.asc())
            )
        ).all()
    )
    by_key: Dict[str, SpaceProgress] = {row.topic_key: row for row in existing}
    next_position = max((row.position for row in existing), default=-1) + 1
    now = datetime.now(timezone.utc)
    saved: List[SpaceProgress] = []

    for raw in items:
        if not isinstance(raw, dict):
            continue
        topic = str(raw.get("topic") or "").strip()[:160]
        if not topic:
            continue
        level = str(raw.get("level") or "").strip().lower()
        if level not in _VALID_LEVEL_SET:
            continue

        explicit_key = raw.get("topic_key")
        key = normalize_topic_key(str(explicit_key)) if explicit_key else normalize_topic_key(topic)
        if not key:
            continue

        row = by_key.get(key)
        if row is None and explicit_key:
            row = by_key.get(normalize_topic_key(topic))
        if row is None and fuzzy_match:
            row = _fuzzy_match_existing(existing, topic, key)

        has_section = "section" in raw and raw["section"] is not None
        has_notes = "notes" in raw and raw["notes"] is not None
        has_next = ("next_step" in raw and raw["next_step"] is not None) or (
            "next" in raw and raw["next"] is not None
        )

        section_val = str(raw["section"]).strip()[:120] if has_section else None
        notes_val = str(raw["notes"]).strip()[:1000] if has_notes else None
        raw_next = raw.get("next_step") if raw.get("next_step") is not None else raw.get("next")
        next_val = str(raw_next).strip()[:300] if has_next else None

        if row is not None:
            if not fuzzy_match:
                row.topic = topic
            row.level = level
            if section_val is not None and (section_val or not row.section):
                row.section = section_val
            if notes_val is not None and (notes_val or not row.notes):
                row.notes = notes_val
            if next_val is not None:
                row.next_step = next_val
            row.source_session_id = sess_id
            row.updated_at = now
            saved.append(row)
        else:
            if len(existing) >= MAX_PROGRESS_ITEMS_PER_SPACE:
                continue
            row = SpaceProgress(
                user_id=uid,
                space_id=sid,
                topic_key=key,
                topic=topic,
                section=section_val or "",
                level=level,
                notes=notes_val or "",
                next_step=next_val or "",
                source_session_id=sess_id,
                position=next_position,
                created_at=now,
                updated_at=now,
            )
            next_position += 1
            db.add(row)
            existing.append(row)
            by_key[key] = row
            saved.append(row)

    await db.flush()
    for row in saved:
        await _record_revision(db, row, sess_id, now)
    await db.flush()
    return saved


async def update_progress_item(
    db: AsyncSession,
    user_id: Any,
    space_id: Any,
    progress_id: Any,
    patch: Dict[str, Any],
) -> Optional[SpaceProgress]:
    uid = _to_uuid(user_id)
    sid = _to_uuid(space_id)
    pid = _to_uuid(progress_id)
    if not uid or not sid or not pid:
        return None

    row = await db.scalar(
        select(SpaceProgress).where(
            SpaceProgress.id == pid,
            SpaceProgress.user_id == uid,
            SpaceProgress.space_id == sid,
        )
    )
    if not row:
        return None

    if "topic" in patch and patch["topic"] is not None:
        clean_topic = str(patch["topic"]).strip()[:160]
        if not clean_topic:
            raise ValueError("Topic cannot be empty.")
        new_key = normalize_topic_key(clean_topic)
        if not new_key:
            raise ValueError("Topic must contain alphanumeric characters.")
        if new_key != row.topic_key:
            conflict = await db.scalar(
                select(SpaceProgress.id).where(
                    SpaceProgress.space_id == sid,
                    SpaceProgress.topic_key == new_key,
                    SpaceProgress.id != row.id,
                )
            )
            if conflict:
                raise ValueError("Another progress item already uses this topic.")
            row.topic_key = new_key
        row.topic = clean_topic

    if "level" in patch and patch["level"] is not None:
        level = str(patch["level"]).strip().lower()
        if level not in _VALID_LEVEL_SET:
            raise ValueError(f"Invalid progress level: {level}")
        row.level = level

    if "section" in patch and patch["section"] is not None:
        row.section = str(patch["section"]).strip()[:120]
    if "notes" in patch and patch["notes"] is not None:
        row.notes = str(patch["notes"]).strip()[:1000]
    if "next_step" in patch and patch["next_step"] is not None:
        row.next_step = str(patch["next_step"]).strip()[:300]

    row.source_session_id = None
    row.updated_at = datetime.now(timezone.utc)
    await db.flush()
    await _record_revision(db, row, None, row.updated_at)
    await db.flush()
    return row


async def delete_progress_item(
    db: AsyncSession,
    user_id: Any,
    space_id: Any,
    progress_id: Any,
) -> bool:
    uid = _to_uuid(user_id)
    sid = _to_uuid(space_id)
    pid = _to_uuid(progress_id)
    if not uid or not sid or not pid:
        return False
    res = await db.execute(
        delete(SpaceProgress).where(
            SpaceProgress.id == pid,
            SpaceProgress.user_id == uid,
            SpaceProgress.space_id == sid,
        )
    )
    return bool(res.rowcount)


async def clear_space_progress(
    db: AsyncSession,
    user_id: Any,
    space_id: Any = None,
) -> int:
    uid = _to_uuid(user_id)
    if not uid:
        return 0
    stmt = delete(SpaceProgress).where(SpaceProgress.user_id == uid)
    if space_id is not None:
        sid = _to_uuid(space_id)
        if not sid:
            return 0
        stmt = stmt.where(SpaceProgress.space_id == sid)
    res = await db.execute(stmt)
    return int(res.rowcount or 0)


async def delete_progress_for_session(
    db: AsyncSession,
    user_id: Any,
    session_id: Any,
) -> int:
    res = await rollback_progress_for_session(db, user_id, session_id)
    return res["deleted_progress"]


async def rollback_progress_for_session(
    db: AsyncSession,
    user_id: Any,
    session_id: Any,
) -> Dict[str, int]:
    """Rolls back progress contributions from a deleted session, reverting to prior revisions when present."""
    uid = _to_uuid(user_id)
    sid = _to_uuid(session_id)
    if not uid or not sid:
        return {"deleted_progress": 0, "reverted_progress": 0}

    rev_pids = set(
        (
            await db.scalars(
                select(SpaceProgressRevision.progress_id).where(
                    SpaceProgressRevision.user_id == uid,
                    SpaceProgressRevision.session_id == sid,
                )
            )
        ).all()
    )
    direct_pids = set(
        (
            await db.scalars(
                select(SpaceProgress.id).where(
                    SpaceProgress.user_id == uid,
                    SpaceProgress.source_session_id == sid,
                )
            )
        ).all()
    )
    affected_pids = rev_pids | direct_pids
    if not affected_pids:
        return {"deleted_progress": 0, "reverted_progress": 0}

    await db.execute(
        delete(SpaceProgressRevision).where(
            SpaceProgressRevision.user_id == uid,
            SpaceProgressRevision.session_id == sid,
        )
    )
    await db.flush()

    deleted_progress = 0
    reverted_progress = 0
    for pid in affected_pids:
        row = await db.scalar(
            select(SpaceProgress).where(
                SpaceProgress.id == pid,
                SpaceProgress.user_id == uid,
            )
        )
        if not row:
            continue

        latest = await db.scalar(
            select(SpaceProgressRevision)
            .where(SpaceProgressRevision.progress_id == pid)
            .order_by(SpaceProgressRevision.seq.desc(), SpaceProgressRevision.created_at.desc())
            .limit(1)
        )
        if latest is None:
            await db.delete(row)
            deleted_progress += 1
            continue

        changed = (
            row.topic != latest.topic
            or (row.section or "") != (latest.section or "")
            or row.level != latest.level
            or (row.notes or "") != (latest.notes or "")
            or (row.next_step or "") != (latest.next_step or "")
            or row.source_session_id != latest.session_id
        )
        if changed:
            new_key = normalize_topic_key(latest.topic)
            if new_key and new_key != row.topic_key:
                conflict = await db.scalar(
                    select(SpaceProgress.id).where(
                        SpaceProgress.space_id == row.space_id,
                        SpaceProgress.topic_key == new_key,
                        SpaceProgress.id != row.id,
                    )
                )
                if not conflict:
                    row.topic_key = new_key
            row.topic = latest.topic
            row.section = latest.section or ""
            row.level = latest.level
            row.notes = latest.notes or ""
            row.next_step = latest.next_step or ""
            row.source_session_id = latest.session_id
            row.updated_at = latest.created_at
            reverted_progress += 1

    await db.flush()
    return {"deleted_progress": deleted_progress, "reverted_progress": reverted_progress}


async def exclusive_sessions_for_progress(
    db: AsyncSession,
    progress_ids: List[uuid.UUID],
) -> Dict[uuid.UUID, Optional[str]]:
    """Maps progress_id -> session_id string if all revisions belong to a single non-null session."""
    if not progress_ids:
        return {}
    rows = (
        await db.execute(
            select(SpaceProgressRevision.progress_id, SpaceProgressRevision.session_id).where(
                SpaceProgressRevision.progress_id.in_(progress_ids)
            )
        )
    ).all()
    by_pid: Dict[uuid.UUID, set[Optional[uuid.UUID]]] = {}
    for pid, sess_id in rows:
        by_pid.setdefault(pid, set()).add(sess_id)
    out: Dict[uuid.UUID, Optional[str]] = {}
    for pid, sessions in by_pid.items():
        if len(sessions) == 1:
            only = next(iter(sessions))
            out[pid] = str(only) if only is not None else None
        else:
            out[pid] = None
    return out


def serialize_progress_item(
    row: SpaceProgress,
    *,
    exclusive_session_id: Any = _UNSET,
) -> Dict[str, Any]:
    resolved_exclusive = (
        (str(row.source_session_id) if row.source_session_id else None)
        if exclusive_session_id is _UNSET
        else exclusive_session_id
    )
    return {
        "id": str(row.id),
        "space_id": str(row.space_id),
        "topic_key": row.topic_key,
        "topic": row.topic,
        "section": row.section or "",
        "level": row.level,
        "notes": row.notes or "",
        "next_step": row.next_step or "",
        "next": row.next_step or "",
        "source_session_id": str(row.source_session_id) if row.source_session_id else None,
        "exclusive_session_id": resolved_exclusive,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def format_progress_for_prompt(
    items: List[SpaceProgress],
    *,
    max_items: int = 20,
    max_chars: int = 2200,
) -> str:
    """Formats Space progress items compactly for injection into <SpaceProgress>."""
    if not items:
        return ""
    lines: List[str] = []
    total_chars = 0
    grouped: Dict[str, List[SpaceProgress]] = {}
    for item in items[:max_items]:
        grouped.setdefault((item.section or "").strip(), []).append(item)

    has_sections = any(sec for sec in grouped)
    for sec, group in grouped.items():
        if has_sections:
            header = f"[{sec or 'General'}]"
            if total_chars + len(header) + 1 > max_chars:
                break
            lines.append(header)
            total_chars += len(header) + 1
        for item in group:
            line = f"- [{item.level}] {item.topic} (key: {item.topic_key})"
            if item.notes:
                line += f" — {item.notes[:160]}"
            if item.next_step:
                line += f" | Next: {item.next_step[:160]}"
            if total_chars + len(line) + 1 > max_chars:
                return "\n".join(lines)
            lines.append(line)
            total_chars += len(line) + 1

    return "\n".join(lines)
