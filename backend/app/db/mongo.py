import logging
from typing import Optional, Dict, Any, List
from datetime import datetime, timedelta, timezone
import motor.motor_asyncio
from app.core.config import settings

logger = logging.getLogger("mongo")

client: Optional[motor.motor_asyncio.AsyncIOMotorClient] = None
db: Optional[motor.motor_asyncio.AsyncIOMotorDatabase] = None

def get_mongo_client() -> motor.motor_asyncio.AsyncIOMotorClient:
    global client
    if client is None:
        client = motor.motor_asyncio.AsyncIOMotorClient(settings.MONGODB_URL)
    return client

def get_guest_db() -> motor.motor_asyncio.AsyncIOMotorDatabase:
    global db
    if db is None:
        client = get_mongo_client()
        db = client[settings.MONGODB_DB]
    return db


def close_mongo_db() -> None:
    global client, db
    if client is not None:
        client.close()
        client = None
        db = None

async def init_mongo_db() -> None:
    """
    Initializes Mongo connection and ensures the 48-hour TTL index on guest_sessions.
    """
    try:
        guest_db = get_guest_db()
        collection = guest_db["guest_sessions"]
        
        # 48-hour TTL index on updated_at
        # 48 hours = 48 * 3600 = 172800 seconds
        await collection.create_index("updated_at", expireAfterSeconds=172800)
        logger.info("MongoDB guest_sessions TTL index ensured (48h retention).")
    except Exception as e:
        logger.warning(f"Could not initialize MongoDB TTL index: {e}")

async def get_guest_session(session_id: str) -> Optional[Dict[str, Any]]:
    guest_db = get_guest_db()
    return await guest_db["guest_sessions"].find_one({"_id": session_id})

async def create_or_update_guest_session(
    session_id: str,
    title: str,
    messages: Optional[List[Dict[str, Any]]] = None,
    model: Optional[str] = None
) -> Dict[str, Any]:
    guest_db = get_guest_db()
    now = datetime.now(timezone.utc)
    
    update_data: Dict[str, Any] = {
        "$set": {
            "title": title,
            "updated_at": now
        },
        "$setOnInsert": {
            "created_at": now
        }
    }
    
    if model:
        update_data["$set"]["model"] = model

    if messages is not None:
        update_data["$set"]["messages"] = messages
    else:
        update_data["$setOnInsert"]["messages"] = []
        
    await guest_db["guest_sessions"].update_one(
        {"_id": session_id},
        update_data,
        upsert=True
    )
    return await get_guest_session(session_id)

async def append_guest_turn(
    session_id: str,
    user_message: Dict[str, Any],
    model_message: Optional[Dict[str, Any]] = None,
    title: Optional[str] = None,
    model: Optional[str] = None,
    create: bool = True
) -> None:
    guest_db = get_guest_db()
    now = datetime.now(timezone.utc)
    
    set_fields: Dict[str, Any] = {"updated_at": now}
    if title:
        set_fields["title"] = title
    if model:
        set_fields["model"] = model

    msgs_to_push = [user_message]
    if model_message:
        msgs_to_push.append(model_message)

    set_on_insert: Dict[str, Any] = {"created_at": now}
    if not title:
        set_on_insert["title"] = "New Chat"

    await guest_db["guest_sessions"].update_one(
        {"_id": session_id},
        {
            "$push": {
                "messages": {
                    "$each": msgs_to_push
                }
            },
            "$set": set_fields,
            "$setOnInsert": set_on_insert,
        },
        # create=False only appends to a chat that still exists (a reply finishing
        # after its chat was deleted must not bring it back).
        upsert=create
    )

async def append_guest_message(
    session_id: str,
    message: Dict[str, Any],
    title: Optional[str] = None,
    model: Optional[str] = None,
    create: bool = True,
    lease_id: str | None = None,
) -> None:
    guest_db = get_guest_db()
    now = datetime.now(timezone.utc)
    
    set_fields: Dict[str, Any] = {"updated_at": now}
    if lease_id:
        set_fields.update(_guest_lease_fields(lease_id, owns_prompt=True))
    if title:
        set_fields["title"] = title
    if model:
        set_fields["model"] = model

    set_on_insert: Dict[str, Any] = {"created_at": now}
    if not title:
        set_on_insert["title"] = "New Chat"

    await guest_db["guest_sessions"].update_one(
        {"_id": session_id},
        {
            "$push": {"messages": message},
            "$set": set_fields,
            "$setOnInsert": set_on_insert,
        },
        # create=False only appends to a chat that still exists (a reply finishing
        # after its chat was deleted must not bring it back).
        upsert=create
    )

def _guest_lease_fields(lease_id: str, *, owns_prompt: bool) -> dict:
    return {
        "preview_prompt_id": lease_id,
        "preview_owns_prompt": owns_prompt,
        "preview_expires_at": datetime.now(timezone.utc) + timedelta(minutes=5),
    }


def guest_lease_active(snapshot: dict | None) -> bool:
    if not snapshot or not snapshot.get("preview_prompt_id"):
        return False
    expires = snapshot.get("preview_expires_at")
    return expires is None or expires.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc)


async def lease_existing_guest_turn(session_id: str, lease_id: str) -> None:
    await get_guest_db()["guest_sessions"].update_one(
        {"_id": session_id}, {"$set": _guest_lease_fields(lease_id, owns_prompt=False)},
    )


async def release_guest_turn(session_id: str, lease_id: str) -> None:
    await get_guest_db()["guest_sessions"].update_one(
        {"_id": session_id, "preview_prompt_id": lease_id},
        {"$unset": {"preview_prompt_id": "", "preview_expires_at": "", "preview_owns_prompt": ""}},
    )


async def truncate_guest_session_messages(session_id: str, message_id: str) -> Optional[Dict[str, Any]]:
    guest_db = get_guest_db()
    doc = await guest_db["guest_sessions"].find_one({"_id": session_id})
    if not doc:
        return None
    msgs = doc.get("messages", [])
    cut_idx = next((idx for idx, m in enumerate(msgs) if m.get("id") == message_id), None)
    if cut_idx is not None:
        now = datetime.now(timezone.utc)
        await guest_db["guest_sessions"].update_one(
            {"_id": session_id},
            {"$set": {"messages": msgs[:cut_idx], "updated_at": now}}
        )
        doc["messages"] = msgs[:cut_idx]
    return doc

async def replace_latest_guest_reply(session_id: str, message_id: str, content: str, metadata: Dict[str, Any], *, lease_id=None) -> bool:
    """Replace the same reply only while it is still the last message."""
    guest_db = get_guest_db()
    res = await guest_db["guest_sessions"].update_one(
        {
            "_id": session_id,
            **({"preview_prompt_id": lease_id} if lease_id else {}),
            "messages": {"$elemMatch": {"id": message_id, "role": {"$in": ["model", "assistant"]}}},
            "$expr": {"$eq": [{"$arrayElemAt": ["$messages.id", -1]}, message_id]},
        },
        {"$set": {
            "messages.$.content": content,
            "messages.$.metadata": metadata,
            "updated_at": datetime.now(timezone.utc),
        }},
    )
    return res.matched_count > 0


def _trailing_guest_prompt(session_id: str, prompt_id: str, lease_id=None) -> Dict[str, Any]:
    return {
        "_id": session_id,
        **({"preview_prompt_id": lease_id} if lease_id else {}),
        "$expr": {
            "$let": {
                "vars": {"last": {"$arrayElemAt": ["$messages", -1]}},
                "in": {
                    "$and": [
                        {"$eq": ["$$last.id", {"$literal": prompt_id}]},
                        {"$eq": ["$$last.role", "user"]},
                    ],
                },
            },
        },
    }


async def append_guest_reply(session_id: str, prompt_id: str, reply: Dict[str, Any], *, lease_id=None) -> bool:
    """Attach the reply only while its own prompt is the last message."""
    result = await get_guest_db()["guest_sessions"].update_one(
        _trailing_guest_prompt(session_id, prompt_id, lease_id),
        {"$push": {"messages": reply}, "$set": {"updated_at": datetime.now(timezone.utc)}},
    )
    return result.modified_count > 0


async def discard_trailing_guest_user_message(session_id: str, prompt_id: str, *, lease_id=None) -> bool:
    """Atomically undo the exact prompt that was stopped before its reply."""
    collection = get_guest_db()["guest_sessions"]
    result = await collection.update_one(
        _trailing_guest_prompt(session_id, prompt_id, lease_id),
        {"$pop": {"messages": 1}, "$set": {"updated_at": datetime.now(timezone.utc)}},
    )
    if result.modified_count > 0:
        await collection.delete_one({"_id": session_id, "messages": {"$size": 0}})
    return result.modified_count > 0


async def update_guest_session_title(session_id: str, title: str, expected_title: Optional[str] = None) -> bool:
    """Update a guest chat's title, optionally only if it still matches expected_title."""
    query: Dict[str, Any] = {"_id": session_id}
    if expected_title is not None:
        query["title"] = expected_title
    result = await get_guest_db()["guest_sessions"].update_one(
        query,
        {"$set": {"title": title}},
    )
    return result.modified_count > 0


async def delete_guest_session(session_id: str) -> bool:
    guest_db = get_guest_db()
    res = await guest_db["guest_sessions"].delete_one({"_id": session_id})
    return res.deleted_count > 0
