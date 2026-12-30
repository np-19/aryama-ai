import uuid
import pytest
import httpx
from httpx import ASGITransport
from unittest.mock import patch
from sqlalchemy import select

from app.main import app
from app.db.database import AsyncSessionLocal
from app.db.models import User, Session as DbSession, Message, SessionSummary, EpisodeSummary
from app.core.security import hash_password

@pytest.mark.asyncio
async def test_unauthenticated_search_returns_empty():
    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.get("/api/chat/search?q=test")
        assert res.status_code == 200
        assert res.json() == []

@pytest.mark.asyncio
async def test_chat_search_keyword_and_title():
    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        unique = uuid.uuid4().hex[:6]
        email = f"search_user_{unique}@example.com"
        password = "Password123!"

        # Register user
        reg_res = await client.post("/api/auth/register", json={"email": email, "password": password})
        assert reg_res.status_code == 200
        token = reg_res.json()["access_token"]
        auth_headers = {"Authorization": f"Bearer {token}"}

        # Seed database sessions and messages for this user
        async with AsyncSessionLocal() as db:
            user_res = await db.execute(select(User).where(User.email == email))
            user = user_res.scalar_one()

            # Session 1: Title match test
            sess1 = DbSession(user_id=user.id, title="Docker Deployment Guide")
            db.add(sess1)
            await db.flush()

            msg1_1 = Message(
                session_id=sess1.id,
                role="user",
                content="How do I write a Dockerfile for Python FastAPI?"
            )
            msg1_2 = Message(
                session_id=sess1.id,
                role="model",
                content="Use python:3.12-slim and install requirements.txt with uv or pip."
            )
            db.add_all([msg1_1, msg1_2])

            # Session 2: Deep message keyword match (arbitrary term not in title)
            sess2 = DbSession(user_id=user.id, title="General ChitChat")
            db.add(sess2)
            await db.flush()

            msg2_1 = Message(
                session_id=sess2.id,
                role="user",
                content="I tried installing postgresql-client-16 on Ubuntu 24.04 and hit libpq-dev error"
            )
            msg2_2 = Message(
                session_id=sess2.id,
                role="model",
                content="Run sudo apt install -y libpq-dev to fix pgvector building."
            )
            db.add_all([msg2_1, msg2_2])

            # Session 3: Semantic topic summary (EpisodeSummary + SessionSummary)
            sess3 = DbSession(user_id=user.id, title="Trip to Japan")
            db.add(sess3)
            await db.flush()

            # Create distinct mock 1024-dim embedding
            japan_emb = [0.5 if i % 2 == 0 else 0.0 for i in range(1024)]
            summary3 = SessionSummary(
                session_id=sess3.id,
                user_id=user.id,
                summary_content="Discussion about visiting Kyoto temples and bullet train Shinkansen tickets.",
                embedding=japan_emb
            )
            ep3 = EpisodeSummary(
                session_id=sess3.id,
                user_id=user.id,
                start_turn_seq=1,
                end_turn_seq=4,
                summary_content="Planned Kyoto itinerary and Rail Pass costs.",
                embedding=japan_emb
            )
            db.add_all([summary3, ep3])

            await db.commit()

        # 1. Search by title keyword: "Deployment"
        res_title = await client.get("/api/chat/search?q=Deployment", headers=auth_headers)
        assert res_title.status_code == 200
        data_title = res_title.json()
        assert len(data_title) >= 1
        assert data_title[0]["title"] == "Docker Deployment Guide"
        assert "Title" in data_title[0]["snippet"] or data_title[0]["match_type"] in ["title", "hybrid"]

        # 2. Deep search for word in message: "postgresql-client-16"
        res_msg = await client.get("/api/chat/search?q=postgresql-client-16", headers=auth_headers)
        assert res_msg.status_code == 200
        data_msg = res_msg.json()
        assert len(data_msg) >= 1
        assert data_msg[0]["title"] == "General ChitChat"
        assert data_msg[0]["match_type"] == "keyword"
        assert "postgresql-client-16" in data_msg[0]["snippet"]
        assert data_msg[0]["role"] == "user"

        # 3. Deep search for word in assistant reply: "libpq-dev"
        res_reply = await client.get("/api/chat/search?q=libpq-dev", headers=auth_headers)
        assert res_reply.status_code == 200
        data_reply = res_reply.json()
        assert len(data_reply) >= 1
        assert data_reply[0]["title"] == "General ChitChat"
        assert "Assistant" in data_reply[0]["snippet"]

        # 4. Semantic search across EpisodeSummary via Hybrid RRF
        with patch("app.api.chat_search.get_embedding", return_value=japan_emb):
            res_sem = await client.get("/api/chat/search?q=holidays+in+Asia", headers=auth_headers)
            assert res_sem.status_code == 200
            data_sem = res_sem.json()
            assert any(item["title"] == "Trip to Japan" and item["match_type"] in ["semantic", "hybrid"] for item in data_sem)

        # 5. Search with special characters (SQL injection / wildcard test)
        res_special = await client.get("/api/chat/search?q=%25", headers=auth_headers) # %
        assert res_special.status_code == 200


@pytest.mark.asyncio
async def test_chat_search_scoped_to_space():
    from app.db.models import Space

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        unique = uuid.uuid4().hex[:6]
        email = f"space_search_{unique}@example.com"
        reg_res = await client.post("/api/auth/register", json={"email": email, "password": "Password123!"})
        assert reg_res.status_code == 200
        auth_headers = {"Authorization": f"Bearer {reg_res.json()['access_token']}"}
        word = f"zebracrossing{unique}"

        async with AsyncSessionLocal() as db:
            user = (await db.execute(select(User).where(User.email == email))).scalar_one()
            space_a = Space(user_id=user.id, name="A")
            space_b = Space(user_id=user.id, name="B")
            db.add_all([space_a, space_b])
            await db.flush()
            in_a = DbSession(user_id=user.id, space_id=space_a.id, title="Chat in A")
            in_b = DbSession(user_id=user.id, space_id=space_b.id, title="Chat in B")
            loose = DbSession(user_id=user.id, title="Loose chat")
            db.add_all([in_a, in_b, loose])
            await db.flush()
            for sess in (in_a, in_b, loose):
                db.add(Message(session_id=sess.id, role="user", content=f"About {word} please"))
            await db.commit()
            ids = {"a": str(in_a.id), "b": str(in_b.id), "loose": str(loose.id)}
            space_a_id = str(space_a.id)

        with patch("app.api.chat_search.get_embedding", return_value=None):
            everywhere = await client.get(f"/api/chat/search?q={word}", headers=auth_headers)
            scoped = await client.get(f"/api/chat/search?q={word}&space_id={space_a_id}", headers=auth_headers)
            quick = await client.get(f"/api/chat/search?q={word}&quick_only=true", headers=auth_headers)

        assert {r["session_id"] for r in everywhere.json()} == set(ids.values())
        assert [r["session_id"] for r in scoped.json()] == [ids["a"]]
        assert [r["session_id"] for r in quick.json()] == [ids["loose"]]
