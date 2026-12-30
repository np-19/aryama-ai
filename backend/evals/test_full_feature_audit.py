import uuid
import pytest
import httpx
from httpx import ASGITransport
from sqlalchemy import select

from app.main import app
from app.db.database import AsyncSessionLocal
from app.db.models import User, Session as DbSession, Message, UserMemory, SessionSummary, Document, DocumentChunk
from app.db.mongo import create_or_update_guest_session, get_guest_session
from app.core.security import hash_password
from app.core.queue import enqueue_memory_task, pop_memory_task
from app.orchestrator.arbiter import arbitrate_fact_relation
from app.workers.memory_worker import rollback_session_memories, summarize_session
from app.tools.calculator import calculate
from app.tools.code_executor import execute_python_code
from app.tools.file_search import search_knowledge_base
from app.tools.memory_tool import search_past_conversations
from app.orchestrator.permissions import ParameterSanitizer
from app.orchestrator.loop_limiter import LoopLimiter, LoopBudgetExceededException
from app.orchestrator.audit import AuditLogger
from app.providers import LLMProviderRegistry, GeminiProvider, OpenAICompatibleProvider, LLMToolDeclaration, find_model_spec

# =====================================================================
# 1. AUTHENTICATION & GUEST CLAIMS AUDIT
# =====================================================================

@pytest.mark.asyncio
async def test_audit_auth_lifecycle():
    """Audits user registration, login, profile retrieval, refresh, and logout."""
    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        email = f"audit_user_{uuid.uuid4().hex[:6]}@example.com"
        password = "SecurePassword123!"

        # 1. Register
        reg_res = await client.post("/api/auth/register", json={"email": email, "password": password})
        assert reg_res.status_code == 200, f"Register failed: {reg_res.text}"
        reg_data = reg_res.json()
        assert "access_token" in reg_data
        assert "refreshToken" in reg_res.cookies
        token = reg_data["access_token"]
        auth_headers = {"Authorization": f"Bearer {token}"}

        # 2. Get Me / User
        me_res = await client.get("/api/auth/me", headers=auth_headers)
        assert me_res.status_code == 200
        assert me_res.json()["email"] == email

        # 3. Refresh token
        refresh_res = await client.post("/api/auth/refresh", cookies=reg_res.cookies)
        assert refresh_res.status_code == 200
        assert "access_token" in refresh_res.json()

        # 4. Login
        login_res = await client.post("/api/auth/login", json={"email": email, "password": password})
        assert login_res.status_code == 200
        assert "access_token" in login_res.json()

        # 5. Logout
        logout_res = await client.post("/api/auth/logout", headers=auth_headers)
        assert logout_res.status_code == 200

@pytest.mark.asyncio
async def test_audit_guest_lifecycle_and_claim():
    """Audits guest chat creation, guest tool restriction, and claiming upon registration."""
    guest_sid = str(uuid.uuid4())
    await create_or_update_guest_session(
        session_id=guest_sid,
        title="Guest Python Session",
        messages=[
            {"role": "user", "content": "How do I reverse a list?", "id": str(uuid.uuid4())},
            {"role": "model", "content": "Use list[::-1]", "id": str(uuid.uuid4())}
        ]
    )

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Check guest history can be retrieved
        hist_res = await client.get(f"/api/chat/sessions/{guest_sid}")
        assert hist_res.status_code == 200
        data = hist_res.json()
        assert data["session"]["title"] == "Guest Python Session"
        assert len(data["messages"]) == 2

        # Register and claim guest session
        claim_email = f"claimed_{uuid.uuid4().hex[:6]}@example.com"
        reg_res = await client.post("/api/auth/register", json={
            "email": claim_email,
            "password": "Password123!",
            "guest_session_id": guest_sid
        })
        assert reg_res.status_code == 200
        assert reg_res.json()["claimed_session_id"] == guest_sid

        # Verify session migrated from MongoDB to PostgreSQL
        doc = await get_guest_session(guest_sid)
        assert doc is None  # Removed from MongoDB

        async with AsyncSessionLocal() as db:
            sess_res = await db.execute(select(DbSession).where(DbSession.id == uuid.UUID(guest_sid)))
            db_sess = sess_res.scalar_one_or_none()
            assert db_sess is not None
            assert db_sess.title == "Guest Python Session"

# =====================================================================
# 2. TOOL SUITE & GOVERNANCE AUDIT
# =====================================================================

def test_audit_tools_calculator():
    """Audits Pint and Sympy calculation and unit conversion."""
    res = calculate("2**10 + 50")
    assert res["result"] == 1074.0

    conv = calculate("1 nautical_mile", convert_to="kilometers")
    assert "converted" in conv
    assert round(conv["numeric_value"], 2) == 1.85

def test_audit_tools_code_executor_and_plots():
    """Audits Python execution sandbox and matplotlib plot generation."""
    code = """
import matplotlib.pyplot as plt
plt.figure()
plt.bar(['A', 'B', 'C'], [10, 20, 15])
plt.savefig('test_bar.png')
print("Execution success!")
"""
    res = execute_python_code(code)
    assert res["exit_code"] == 0
    assert "Execution success!" in res["stdout"]
    assert len(res["images"]) == 1

def test_audit_security_guardrails():
    """Audits LoopLimiter, ParameterSanitizer, and AuditLogger."""
    # Loop budget
    limiter = LoopLimiter(max_turns=5)
    for _ in range(5):
        limiter.increment()
    with pytest.raises(LoopBudgetExceededException):
        limiter.increment()

    # Parameter Sanitizer: RCE (subprocess + pathlib/open bypasses)
    with pytest.raises(ValueError, match="Security Alert"):
        ParameterSanitizer.sanitize("execute_python_code", {"code": "import subprocess; subprocess.run(['ls'])"})
    with pytest.raises(ValueError, match="Security Alert"):
        ParameterSanitizer.sanitize("execute_python_code", {"code": "from pathlib import Path; Path('.env').read_text()"})

    # Audit Logger SHA-256
    hash1 = AuditLogger.calculate_hash("calculator", {"expr": "1+1"}, {"result": 2})
    hash2 = AuditLogger.calculate_hash("calculator", {"expr": "1+1"}, {"result": 2})
    assert hash1 == hash2
    assert len(hash1) == 64

@pytest.mark.asyncio
async def test_audit_document_indexing_and_rag():
    """Audits document chunk creation, embedding generation, and search_knowledge_base."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"rag_audit_{uuid.uuid4().hex[:6]}@example.com",
            password_hash="pwd"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        doc = Document(
            user_id=test_user.id,
            filename="Architecture_Design.pdf",
            file_type="pdf",
            total_pages=3
        )
        db.add(doc)
        await db.flush()

        from app.core.embeddings import get_embedding
        chunk_text = "The Redis queue processes asynchronous memory extraction tasks and session summarization."
        emb = await get_embedding(chunk_text)

        chunk = DocumentChunk(
            document_id=doc.id,
            page_number=2,
            chunk_text=chunk_text,
            embedding=emb
        )
        db.add(chunk)
        await db.commit()

        # Query knowledge base
        results = await search_knowledge_base(
            query="Redis queue background tasks",
            top_k=2,
            db=db,
            user_id=test_user.id
        )
        assert len(results) >= 1
        assert results[0]["document"] == "Architecture_Design.pdf"
        assert results[0]["page"] == 2
        assert "Redis queue processes" in results[0]["content"]

# =====================================================================
# 3. MULTI-PROVIDER LLM AUDIT
# =====================================================================

def test_audit_multi_provider_catalog_and_registry():
    """Audits model capabilities and provider routing."""
    # Check Gemini provider
    p_gemini = LLMProviderRegistry.get_provider("gemini-3.5-flash-lite")
    assert isinstance(p_gemini, GeminiProvider)

    # Check NVIDIA provider
    p_nim = LLMProviderRegistry.get_provider("nim-llama-3.3-70b")
    assert isinstance(p_nim, OpenAICompatibleProvider)

    # Check capability gating
    spec_vision = find_model_spec("gemini-3.5-flash-lite")
    assert spec_vision.supports_vision is True

    spec_novision = find_model_spec("nim-llama-3.3-70b")
    assert spec_novision.supports_vision is False

# =====================================================================
# 4. MULTI-LAYER MEMORY & ROLLBACK AUDIT
# =====================================================================

@pytest.mark.asyncio
async def test_audit_memory_lineage_and_rollback():
    """Audits full Git-style memory lineage rollback on session deletion."""
    async with AsyncSessionLocal() as db:
        test_user = User(
            email=f"mem_audit_{uuid.uuid4().hex[:6]}@example.com",
            password_hash="pwd"
        )
        db.add(test_user)
        await db.commit()
        await db.refresh(test_user)

        # 1. Chat A: User specifies initial city
        sess_a = DbSession(user_id=test_user.id, title="Chat A: Agra")
        db.add(sess_a)
        await db.commit()
        await db.refresh(sess_a)

        mem_a = UserMemory(
            user_id=test_user.id,
            fact_content="User lives in Agra",
            category="background",
            is_active=True,
            source_session_id=sess_a.id
        )
        db.add(mem_a)
        await db.commit()
        await db.refresh(mem_a)

        # 2. Chat B: User relocates to Bangalore (supersedes Chat A memory)
        sess_b = DbSession(user_id=test_user.id, title="Chat B: Bangalore")
        db.add(sess_b)
        await db.commit()
        await db.refresh(sess_b)

        mem_b = UserMemory(
            user_id=test_user.id,
            fact_content="User lives in Bangalore",
            category="background",
            is_active=True,
            source_session_id=sess_b.id
        )
        db.add(mem_b)
        await db.flush()

        mem_a.is_active = False
        mem_a.superseded_by_id = mem_b.id
        await db.commit()

        # 3. Chat C: User mentions loving coffee (additive fact, APPEND)
        sess_c = DbSession(user_id=test_user.id, title="Chat C: Coffee")
        db.add(sess_c)
        await db.commit()
        await db.refresh(sess_c)

        mem_c = UserMemory(
            user_id=test_user.id,
            fact_content="User loves drinking filter coffee",
            category="preference",
            is_active=True,
            source_session_id=sess_c.id
        )
        db.add(mem_c)
        await db.commit()

        # Active memories: mem_b (Bangalore) and mem_c (Coffee)
        res = await db.execute(select(UserMemory).where((UserMemory.user_id == test_user.id) & (UserMemory.is_active == True)))
        active_list = res.scalars().all()
        assert len(active_list) == 2

        # 4. Safe Provenance Chat B cleanup: Deleting Chat B should:
        #    - Delete mem_b (Bangalore)
        #    - Keep mem_a (Agra) superseded (safe deletion: no zombie resurrection)
        rollback_b = await rollback_session_memories(str(sess_b.id), str(test_user.id), db=db)
        assert rollback_b["deleted_memories"] == 1
        assert rollback_b["restored_memories"] == 0

        # Verify mem_a stays superseded and mem_b is deleted
        await db.refresh(mem_a)
        assert mem_a.is_active is False

        check_b = await db.execute(select(UserMemory).where(UserMemory.id == mem_b.id))
        assert check_b.scalar_one_or_none() is None

        # 5. Rollback Chat A: Deleting Chat A removes mem_a
        rollback_a = await rollback_session_memories(str(sess_a.id), str(test_user.id), db=db)
        assert rollback_a["deleted_memories"] == 1

        # Now only mem_c (Coffee) remains active
        res_after = await db.execute(select(UserMemory).where((UserMemory.user_id == test_user.id) & (UserMemory.is_active == True)))
        remaining = res_after.scalars().all()
        assert len(remaining) == 1
        assert remaining[0].fact_content == "User loves drinking filter coffee"
