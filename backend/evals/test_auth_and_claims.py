import pytest
import uuid
import httpx
from httpx import ASGITransport
from sqlalchemy import select

from app.main import app
from app.db.database import AsyncSessionLocal
from app.db.models import User, Session as DbSession, Message
from app.db.guest_sessions import create_or_update_guest_session, get_guest_session
from app.core.security import hash_password, create_access_token

@pytest.mark.asyncio
async def test_register_sets_refresh_cookie_and_claims_guest_session():
    guest_sess_id = str(uuid.uuid4())
    # Create guest session in guest storage
    await create_or_update_guest_session(
        session_id=guest_sess_id,
        title="My Guest Chat",
        messages=[
            {"role": "user", "content": "Hello guest", "id": str(uuid.uuid4())},
            {"role": "model", "content": "Hi guest!", "id": str(uuid.uuid4())}
        ]
    )

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        test_email = f"test_reg_{uuid.uuid4().hex[:6]}@example.com"
        res = await client.post("/api/auth/register", json={
            "email": test_email,
            "password": "Password123!",
            "guest_session_id": guest_sess_id
        })
        assert res.status_code == 200, res.text
        data = res.json()
        assert "access_token" in data
        assert data.get("claimed_session_id") == guest_sess_id
        assert "refreshToken" in res.cookies

        # Verify session is now in Postgres under the registered user
        async with AsyncSessionLocal() as db:
            user_stmt = select(User).where(User.email == test_email)
            u_res = await db.execute(user_stmt)
            user = u_res.scalar_one_or_none()
            assert user is not None

            sess_stmt = select(DbSession).where((DbSession.id == uuid.UUID(guest_sess_id)) & (DbSession.user_id == user.id))
            s_res = await db.execute(sess_stmt)
            sess = s_res.scalar_one_or_none()
            assert sess is not None
            assert sess.title == "My Guest Chat"

        # Verify deleted from guest storage
        doc = await get_guest_session(guest_sess_id)
        assert doc is None

@pytest.mark.asyncio
async def test_login_sets_refresh_cookie_and_claims_guest_session():
    test_email = f"test_login_{uuid.uuid4().hex[:6]}@example.com"
    test_password = "Password123!"

    # Create user
    async with AsyncSessionLocal() as db:
        user = User(email=test_email, password_hash=hash_password(test_password))
        db.add(user)
        await db.commit()
        await db.refresh(user)
        user_id = user.id

    guest_sess_id = str(uuid.uuid4())
    await create_or_update_guest_session(
        session_id=guest_sess_id,
        title="Guest Coding Chat",
        messages=[
            {"role": "user", "content": "Code review please", "id": str(uuid.uuid4())},
            {"role": "model", "content": "Sure, show code", "id": str(uuid.uuid4())}
        ]
    )

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.post("/api/auth/login", json={
            "email": test_email,
            "password": test_password,
            "guest_session_id": guest_sess_id
        })
        assert res.status_code == 200, res.text
        data = res.json()
        assert "access_token" in data
        assert data.get("claimed_session_id") == guest_sess_id
        assert "refreshToken" in res.cookies

        # Verify in Postgres
        async with AsyncSessionLocal() as db:
            sess_stmt = select(DbSession).where((DbSession.id == uuid.UUID(guest_sess_id)) & (DbSession.user_id == user_id))
            s_res = await db.execute(sess_stmt)
            sess = s_res.scalar_one_or_none()
            assert sess is not None
            assert sess.title == "Guest Coding Chat"
            messages = await db.scalars(select(Message).where(Message.session_id == sess.id).order_by(Message.turn_seq))
            assert [m.content for m in messages] == ["Code review please", "Sure, show code"]
        assert await get_guest_session(guest_sess_id) is None

@pytest.mark.asyncio
async def test_refresh_token_rotates_cookie():
    test_email = f"test_ref_{uuid.uuid4().hex[:6]}@example.com"
    test_password = "Password123!"

    async with AsyncSessionLocal() as db:
        user = User(email=test_email, password_hash=hash_password(test_password))
        db.add(user)
        await db.commit()

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Login first to get the cookie
        login_res = await client.post("/api/auth/login", json={
            "email": test_email,
            "password": test_password
        })
        assert login_res.status_code == 200
        old_access_token = login_res.json()["access_token"]
        assert "refreshToken" in client.cookies

        # Call /api/auth/refresh without body (relying on cookie)
        refresh_res = await client.post("/api/auth/refresh")
        assert refresh_res.status_code == 200, refresh_res.text
        data = refresh_res.json()
        assert "access_token" in data
        assert "refreshToken" in client.cookies

@pytest.mark.asyncio
async def test_logout_clears_cookie():
    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.post("/api/auth/logout")
        assert res.status_code == 200
        # Cookie deletion is sent in Set-Cookie header with max-age=0 or expires in past
        set_cookie = res.headers.get("set-cookie", "")
        assert "refreshToken" in set_cookie
        assert "Max-Age=0" in set_cookie or "deleted" in set_cookie or 'expires=' in set_cookie

@pytest.mark.asyncio
async def test_get_session_auto_claims_unowned_guest_session():
    test_email = f"test_autoclaim_{uuid.uuid4().hex[:6]}@example.com"
    test_password = "Password123!"

    async with AsyncSessionLocal() as db:
        user = User(email=test_email, password_hash=hash_password(test_password))
        db.add(user)
        await db.commit()
        await db.refresh(user)
        user_id = user.id

    guest_sess_id = str(uuid.uuid4())
    await create_or_update_guest_session(
        session_id=guest_sess_id,
        title="Auto Claimed Chat",
        messages=[
            {"role": "user", "content": "Initial user prompt", "id": str(uuid.uuid4())},
            {"role": "model", "content": "Assistant answer", "id": str(uuid.uuid4())}
        ]
    )

    access_token = create_access_token({"sub": str(user_id), "email": test_email})

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # An authenticated user fetches an unowned guest session ID
        res = await client.get(
            f"/api/chat/sessions/{guest_sess_id}",
            headers={"Authorization": f"Bearer {access_token}"}
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["session"]["id"] == guest_sess_id
        assert data["session"]["title"] == "Auto Claimed Chat"
        assert len(data["messages"]) == 2

        # Verify it now belongs to user_id in Postgres
        async with AsyncSessionLocal() as db:
            stmt = select(DbSession).where((DbSession.id == uuid.UUID(guest_sess_id)) & (DbSession.user_id == user_id))
            db_res = await db.execute(stmt)
            sess = db_res.scalar_one_or_none()
            assert sess is not None



@pytest.mark.parametrize("action", ["register", "login"])
@pytest.mark.asyncio
async def test_auth_rejects_passwords_over_the_bcrypt_byte_limit(action):
    password = "é" * 37
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/auth/{action}", json={
            "email": "byte-limit@example.com", "password": password,
        })
    assert response.status_code == 422
    assert response.json()["detail"][0]["input"] is None


async def test_guest_expiry_blocks_reads_replies_and_claim_before_cleanup():
    from datetime import datetime, timedelta, timezone
    from app.db.guest_sessions import append_guest_reply, expire_guest_sessions
    from app.db.models import AttachmentCleanupJob, GuestSession
    from app.db.session_claims import claim_guest_session

    sid, key = str(uuid.uuid4()), str(uuid.uuid4())
    await create_or_update_guest_session(sid, "Expired", messages=[{
        "role": "user", "id": "prompt", "metadata": {"attachment": {"storage_key": key}},
    }])
    async with AsyncSessionLocal.begin() as db:
        row = await db.get(GuestSession, sid)
        row.updated_at = datetime.now(timezone.utc) - timedelta(hours=48)
    assert await get_guest_session(sid) is None
    assert not await append_guest_reply(sid, "prompt", {"role": "model"})
    async with AsyncSessionLocal() as db:
        assert await claim_guest_session(sid, uuid.uuid4(), db) is None
        assert await db.get(GuestSession, sid) is not None
    await expire_guest_sessions()
    async with AsyncSessionLocal.begin() as db:
        assert await db.get(GuestSession, sid) is None
        job = await db.get(AttachmentCleanupJob, key)
        assert job is not None
        await db.delete(job)


async def test_guest_message_renews_ttl_but_read_and_title_do_not():
    from datetime import datetime, timedelta, timezone
    from app.db.guest_sessions import append_guest_message, delete_guest_session, update_guest_session_title
    from app.db.models import GuestSession

    sid = str(uuid.uuid4())
    await create_or_update_guest_session(sid, "New")
    try:
        previous = datetime.now(timezone.utc) - timedelta(hours=47)
        async with AsyncSessionLocal.begin() as db:
            row = await db.get(GuestSession, sid)
            row.updated_at = previous
        assert await update_guest_session_title(sid, "Updated")
        assert (await get_guest_session(sid))["updated_at"] == previous
        await append_guest_message(sid, {"role": "user", "id": "next"})
        assert (await get_guest_session(sid))["updated_at"] > previous + timedelta(hours=46)
    finally:
        await delete_guest_session(sid)
