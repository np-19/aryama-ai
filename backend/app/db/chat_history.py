"""Eligibility shared by Chat history, search, and Space activity queries."""
from sqlalchemy import and_, exists, or_

from app.db.models import Document, Message, Session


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
