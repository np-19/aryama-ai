from sqlalchemy import or_
from sqlalchemy.dialects.postgresql import insert

from app.db.models import UserPreference


async def write_preferences(db, user_id, **changes):
    """Update only the given fields so unrelated device changes can coexist."""
    if not changes:
        return
    statement = insert(UserPreference).values(user_id=user_id, **changes)
    await db.execute(statement.on_conflict_do_update(
        index_elements=[UserPreference.user_id],
        set_=changes,
        where=or_(*(getattr(UserPreference, key).is_distinct_from(value) for key, value in changes.items())),
    ))
