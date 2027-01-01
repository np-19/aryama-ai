"""Eligibility shared by Chat history, search, and Space activity queries."""
from sqlalchemy import and_, exists, func, or_, select

from app.db.models import Document, Message, Session, StoredFile


def active_session(user_id):
    """Direct owner access includes temporary sessions only until their deadline."""
    return and_(Session.user_id == user_id, or_(
        Session.temporary_until.is_(None), Session.temporary_until > func.clock_timestamp(),
    ))


def accessible_file(user_id):
    sessions = select(Session.id).where(active_session(user_id)).correlate(None)
    return and_(StoredFile.user_id == user_id, or_(
        StoredFile.session_id.is_(None), StoredFile.session_id.in_(sessions),
    ))


def session_scope(user_id, *, space_id=None, quick_only=False):
    """Ownership and optional Space / Quick Chat filter for session queries."""
    clauses = [Session.user_id == user_id, Session.temporary_until.is_(None)]
    if space_id is not None:
        clauses.append(Session.space_id == space_id)
    elif quick_only:
        clauses.append(Session.space_id.is_(None))
    return and_(*clauses)


def visible_chat_session(user_id, *, space_id=None, quick_only=False):
    """Include owned chats with a saved message or attachment."""
    return and_(
        session_scope(user_id, space_id=space_id, quick_only=quick_only),
        or_(
            exists().where(Message.session_id == Session.id).correlate(Session),
            exists().where(Document.session_id == Session.id).correlate(Session),
        ),
    )
