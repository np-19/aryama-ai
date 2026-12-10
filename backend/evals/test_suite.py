import pytest
import asyncio
from app.orchestrator.permissions import ParameterSanitizer
from app.orchestrator.loop_limiter import LoopLimiter, LoopBudgetExceededException
from app.orchestrator.audit import AuditLogger
from app.tools.calculator import calculate
from app.tools.code_executor import execute_python_code
import app.tools.clock

def test_calculator_exact_math():
    """Verify that calculator computes exact arithmetic without LLM error."""
    res = calculate("sqrt(1024) * 5 + 10")
    assert "result" in res
    assert res["result"] == 170.0

def test_calculator_unit_conversion():
    """Verify that physical unit conversions work deterministically with Pint."""
    res = calculate("100 km", convert_to="meters")
    assert "converted" in res
    assert res["numeric_value"] == 100000.0

def test_parameter_sanitizer_blocks_rce():
    """Verify that malicious Python code containing os.system is blocked before execution."""
    dangerous_code = "import os; os.system('rm -rf /')"
    with pytest.raises(ValueError, match="Security Alert"):
        ParameterSanitizer.sanitize("execute_python_code", {"code": dangerous_code})

def test_parameter_sanitizer_blocks_destructive_sql():
    """Verify that destructive SQL queries are blocked before execution."""
    dangerous_sql = "DROP TABLE users; --"
    with pytest.raises(ValueError, match="Security Alert"):
        ParameterSanitizer.sanitize("query_database_stats", {"query": dangerous_sql})

def test_loop_limiter_caps_budget():
    """Verify that the loop limiter strictly halts execution at 5 turns."""
    limiter = LoopLimiter(max_turns=5)
    for _ in range(5):
        limiter.increment()
    
    with pytest.raises(LoopBudgetExceededException):
        limiter.increment()

def test_cryptographic_audit_hash_deterministic():
    """Verify that the SHA-256 audit hash is deterministic and tamper-evident."""
    h1 = AuditLogger.calculate_hash("calculator", {"expression": "2+2"}, {"result": 4})
    h2 = AuditLogger.calculate_hash("calculator", {"expression": "2+2"}, {"result": 4})
    h3 = AuditLogger.calculate_hash("calculator", {"expression": "2+2"}, {"result": 5})
    
    assert h1 == h2
    assert h1 != h3
    assert len(h1) == 64

def test_code_executor_sandbox_and_plot_export():
    """Verify sandboxed Python script execution and plot generation."""
    script = """
import matplotlib.pyplot as plt
plt.plot([1, 2, 3], [4, 5, 6])
plt.title('Test Plot')
print('Plot generated successfully')
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert "Plot generated successfully" in res["stdout"]
    assert len(res["images"]) >= 1
    assert res["images"][0].startswith("/media/plots/")

def test_calculator_blocks_code_injection():
    """Verify that malicious expressions attempting code injection are blocked by AST validation."""
    malicious = "__import__('os').system('echo pwned')"
    res = calculate(malicious)
    assert "error" in res
    assert "Calculation error" in res["error"]

def test_parameter_sanitizer_blocks_subclass_traversal():
    """Verify that dangerous dunder attributes like __subclasses__ are blocked via AST."""
    code = "x = ().__class__.__base__.__subclasses__()"
    with pytest.raises(ValueError, match="Security Alert"):
        ParameterSanitizer.sanitize("execute_python_code", {"code": code})

def test_code_executor_scrubs_secrets():
    """Verify that host environment variables like GEMINI_API_KEY are not leaked to code executor."""
    script = "import os; print('ENV_STATUS:' + str(os.environ.get('GEMINI_API_KEY', 'CLEAN')))"
    res = execute_python_code(script)
    assert "ENV_STATUS:CLEAN" in res["stdout"]

def test_guest_guardrails_filter_declarations_and_block_tools():
    """Verify that guests only get safe tools (calculator) and heavy tools are blocked."""
    from app.orchestrator.registry import tool_registry
    guest_declarations = tool_registry.list_gemini_declarations(for_guest=True)
    tool_names = [d["name"] for d in guest_declarations]
    assert "calculator" in tool_names
    assert "clock" in tool_names
    assert "execute_python_code" not in tool_names
    assert "search_web" not in tool_names

    with pytest.raises(ValueError, match="Permission Denied"):
        ParameterSanitizer.sanitize("execute_python_code", {"code": "1+1"}, is_guest=True)

def test_guest_rate_limiting():
    """Verify that rapid guest requests from an IP trigger 429 Too Many Requests."""
    from app.api.chat import enforce_guest_rate_limit, GUEST_RPM_LIMIT
    from fastapi import HTTPException
    test_ip = "192.0.2.99"
    for _ in range(GUEST_RPM_LIMIT):
        enforce_guest_rate_limit(test_ip)
    
    with pytest.raises(HTTPException) as exc_info:
        enforce_guest_rate_limit(test_ip)
    assert exc_info.value.status_code == 429
    assert "Guest rate limit reached" in exc_info.value.detail

@pytest.mark.asyncio
async def test_clock_tool_now_and_timezone_conversion():
    """Verify that clock tool returns valid time and handles timezone conversion."""
    import app.tools.clock
    from app.orchestrator.registry import tool_registry

    clock_fn = tool_registry.get_tool("clock")
    assert clock_fn is not None

    # Test 'now'
    res = await clock_fn(timezone="Asia/Kolkata")
    assert res["status"] == "success"
    assert "Asia/Kolkata" in res["timezone"]
    assert "date" in res
    assert "time" in res
    assert "day_of_week" in res

    # Test timezone conversion
    conv = await clock_fn(operation="convert", timezone="UTC", target_timezone="Asia/Tokyo")
    assert "target_time" in conv
    assert conv["target_timezone"] == "Asia/Tokyo"
    assert conv["time_difference_hours"] == 9.0

@pytest.mark.asyncio
async def test_search_past_conversations_accepts_session_id():
    """Verify that search_past_conversations cleanly accepts session_id, db, user_id without TypeError."""
    import app.tools.memory_tool
    from app.orchestrator.registry import tool_registry
    from app.db.database import AsyncSessionLocal
    import uuid

    search_fn = tool_registry.get_tool("search_past_conversations")
    assert search_fn is not None

    async with AsyncSessionLocal() as session:
        res = await search_fn(
            query="test query",
            db=session,
            user_id=str(uuid.uuid4()),
            session_id=str(uuid.uuid4())
        )
        assert isinstance(res, list)


@pytest.mark.asyncio
@pytest.mark.parametrize("first_estimated,last_reported", [(False, True), (True, True), (False, False)])
async def test_agent_usage_aggregation_and_context_tracking(first_estimated, last_reported):
    """Verify AgentOrchestrator aggregates per-turn tokens across tool calls and tracks final context_tokens."""
    import json
    from unittest.mock import patch
    from app.orchestrator.agent import AgentOrchestrator
    from app.providers.base import BaseLLMProvider
    from app.providers.models import LLMChunk, LLMChunkType

    class MockUsageProvider(BaseLLMProvider):
        def __init__(self):
            super().__init__(model_id="gemini-3.5-flash-lite", model_name="gemini-3.5-flash-lite")
            self.step = 0

        async def stream_chat(self, messages, system_instruction, tools=None, temperature=0.2):
            self.step += 1
            if self.step == 1:
                yield LLMChunk(type=LLMChunkType.TOOL_CALL, tool_call={"id": "c1", "name": "calculator", "args": {"expression": "2+2"}})
                yield LLMChunk(
                    type=LLMChunkType.USAGE,
                    usage={"input_tokens": 100, "output_tokens": 20, "cached_tokens": 10, "total_tokens": 120, "estimated": first_estimated}
                )
                yield LLMChunk(type=LLMChunkType.DONE)
            else:
                yield LLMChunk(type=LLMChunkType.TOKEN, text="4")
                if last_reported:
                    yield LLMChunk(
                        type=LLMChunkType.USAGE,
                        usage={"input_tokens": 180, "output_tokens": 15, "cached_tokens": 10, "total_tokens": 210, "estimated": False}
                    )
                yield LLMChunk(type=LLMChunkType.DONE)

    with patch("app.orchestrator.agent.LLMProviderRegistry.get_provider", return_value=MockUsageProvider()), \
         patch("app.db.mongo.append_guest_turn", return_value=None):
        orch = AgentOrchestrator(db=None, session_id="guest-usage-test", user_id=None, model_id="gemini-3.5-flash-lite")
        events = []
        async for raw in orch.run_stream("What is 2+2?"):
            if raw.startswith("data: "):
                events.append(json.loads(raw[6:]))

    done_events = [e for e in events if e.get("type") == "done"]
    assert len(done_events) == 1
    usage = done_events[0]["usage"]
    assert usage["llm_calls"] == 2
    if last_reported:
        assert usage["input_tokens"] == 280
        assert usage["output_tokens"] == 35
        assert usage["total_tokens"] == 330
        assert usage["context_tokens"] == 210
        assert usage["estimated"] is first_estimated
        assert usage["context_estimated"] is False
    else:
        assert usage["output_tokens"] == 21
        assert usage["total_tokens"] == 120 + usage["context_tokens"]
        assert usage["estimated"] and usage["context_estimated"]


@pytest.mark.asyncio
async def test_chat_usage_endpoint_guest_and_schema():
    """Verify /api/chat/usage returns expected schema when unauthenticated."""
    from app.api.chat import get_account_usage

    res = await get_account_usage(current_user=None, db=None)
    assert res["authenticated"] is False
    assert res["total_tokens"] == 0
    assert res["turns_count"] == 0
    assert res["by_model"] == []


@pytest.mark.asyncio
async def test_space_and_session_scoped_knowledge_base_isolation():
    """Verify Space-scoped and Session-scoped documents never bleed across Spaces or standalone sessions."""
    import uuid
    from app.db.database import AsyncSessionLocal
    from app.db.models import User, Space, Session as DbSession, Document, DocumentChunk
    from app.tools.file_search import search_knowledge_base

    async with AsyncSessionLocal() as db:
        u = User(email=f"space_test_{uuid.uuid4().hex[:8]}@example.com", password_hash="hash")
        db.add(u)
        await db.flush()

        sp_a = Space(user_id=u.id, name="Space Alpha")
        sp_b = Space(user_id=u.id, name="Space Beta")
        db.add_all([sp_a, sp_b])
        await db.flush()

        sess_1 = DbSession(user_id=u.id, title="Chat 1")
        sess_2 = DbSession(user_id=u.id, title="Chat 2")
        db.add_all([sess_1, sess_2])
        await db.flush()

        doc_a = Document(user_id=u.id, space_id=sp_a.id, filename="alpha_spec.pdf", file_type="pdf", total_pages=3)
        doc_s1 = Document(user_id=u.id, session_id=sess_1.id, filename="session_one_notes.txt", file_type="txt", total_pages=1)
        db.add_all([doc_a, doc_s1])
        await db.flush()

        db.add_all([
            DocumentChunk(document_id=doc_a.id, page_number=2, chunk_text="AlphaSecretProtocol uses port 9443."),
            DocumentChunk(document_id=doc_s1.id, page_number=1, chunk_text="SessionOneSecretToken is zeta-99."),
        ])
        await db.commit()

        try:
            # 1. Space A finds Space A doc
            res_a = await search_knowledge_base(query="AlphaSecretProtocol", db=db, user_id=str(u.id), space_id=str(sp_a.id))
            assert any(r.get("document") == "alpha_spec.pdf" for r in res_a)

            # 2. Space B cannot see Space A doc
            res_b = await search_knowledge_base(query="AlphaSecretProtocol", db=db, user_id=str(u.id), space_id=str(sp_b.id))
            assert not any(r.get("document") == "alpha_spec.pdf" for r in res_b)

            # 3. Session 1 sees its own uploaded doc, Session 2 does not
            res_s1 = await search_knowledge_base(query="SessionOneSecretToken", db=db, user_id=str(u.id), session_id=str(sess_1.id))
            assert any(r.get("document") == "session_one_notes.txt" for r in res_s1)

            res_s2 = await search_knowledge_base(query="SessionOneSecretToken", db=db, user_id=str(u.id), session_id=str(sess_2.id))
            assert not any(r.get("document") == "session_one_notes.txt" for r in res_s2)

            # 4. Unscoped call returns no global KB results
            res_global = await search_knowledge_base(query="AlphaSecretProtocol", db=db, user_id=str(u.id))
            assert not any(r.get("document") == "alpha_spec.pdf" for r in res_global)
        finally:
            await db.delete(u)
            await db.commit()

def test_code_executor_multi_figure_export():
    """Verify that multiple open matplotlib figures are all captured and exported."""
    script = """
import matplotlib.pyplot as plt
plt.figure()
plt.plot([1, 2], [3, 4])
plt.title("Figure 1")
plt.figure()
plt.plot([1, 2], [10, 20])
plt.title("Figure 2")
print("Both figures created")
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert "Both figures created" in res["stdout"]
    assert len(res["images"]) == 2
    assert all(img.startswith("/media/plots/") for img in res["images"])

def test_code_executor_custom_savefig_and_close():
    """Verify that manual plt.savefig with plt.close() still captures the image from sandbox_dir."""
    script = """
import matplotlib.pyplot as plt
plt.plot([1, 2, 3], [4, 5, 6])
plt.savefig("custom_chart.png")
plt.close()
print("Saved custom chart")
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert "Saved custom chart" in res["stdout"]
    assert len(res["images"]) >= 1
    assert any("custom_chart.png" in img for img in res["images"])

def test_code_executor_savefig_without_close_no_duplicate():
    """Regression: plt.savefig() without plt.close() must not export the same plot twice."""
    script = """
import matplotlib.pyplot as plt
plt.plot([4, 8, 18, 35], [0.85, 0.92, 0.97, 0.99])
plt.title("HNSW Recall vs Latency")
plt.savefig("recall_latency.png")
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert len(res["images"]) == 1
    assert any("recall_latency.png" in img for img in res["images"])

def test_code_executor_pil_image_capture():
    """Verify that images generated using Pillow are detected and exported."""
    script = """
from PIL import Image
img = Image.new('RGB', (60, 60), color='purple')
img.save("purple_tile.png")
print("PIL image saved")
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert "PIL image saved" in res["stdout"]
    assert len(res["images"]) >= 1
    assert any("purple_tile.png" in img for img in res["images"])

def test_code_executor_exact_traceback_line_numbers():
    """Verify that exceptions report exact user script line numbers without preamble offset."""
    script = "x = 1\ny = 0\nz = x / y\n"
    res = execute_python_code(script)
    assert res["exit_code"] != 0
    assert "error" in res
    assert 'File "script.py", line 3' in res["stderr"]

def test_code_executor_stdin_eof_fast():
    """Verify that reading from stdin raises EOFError immediately instead of hanging."""
    import time
    t0 = time.perf_counter()
    res = execute_python_code("val = input('Prompt: ')")
    elapsed = time.perf_counter() - t0
    assert elapsed < 3.0  # Must fail fast, not hang for timeout
    assert res["exit_code"] != 0
    assert "EOFError" in res.get("error", "") or "EOFError" in res.get("stderr", "")

def test_code_executor_large_array_allocation():
    """Verify that 4GB address space allows allocating large arrays (>300MB) without ArrayMemoryError."""
    script = """
import numpy as np
arr = np.zeros((1000, 1000, 50))
print(f"Allocated shape: {arr.shape}")
"""
    res = execute_python_code(script)
    assert res["exit_code"] == 0
    assert "Allocated shape: (1000, 1000, 50)" in res["stdout"]


@pytest.mark.asyncio
async def test_chat_stream_accepts_timezone_form_field():
    """Regression: timezone form param must not shadow datetime.timezone in /api/chat/stream."""
    import json
    import uuid
    from unittest.mock import patch
    import httpx
    from httpx import ASGITransport
    from sqlalchemy import select
    from app.main import app
    from app.db.database import AsyncSessionLocal
    from app.db.models import User, Session as DbSession
    from app.db.mongo import delete_guest_session

    async def fake_run_stream(self, **kwargs):
        assert self.client_timezone == "Asia/Kolkata"
        yield f"data: {json.dumps({'type': 'done', 'usage': {}})}\n\n"

    transport = ASGITransport(app=app)
    created_user_id = None
    guest_session_id = None

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        email = f"tz_stream_{uuid.uuid4().hex[:8]}@example.com"
        reg_res = await client.post("/api/auth/register", json={"email": email, "password": "Password123!"})
        assert reg_res.status_code == 200
        token = reg_res.json()["access_token"]

        async with AsyncSessionLocal() as db:
            user_row = (await db.execute(select(User).where(User.email == email))).scalar_one()
            created_user_id = user_row.id

        try:
            with patch("app.api.chat.AgentOrchestrator.run_stream", new=fake_run_stream):
                # 1. Authenticated user path (hits session.updated_at = datetime.now(dt_timezone.utc))
                auth_res = await client.post(
                    "/api/chat/stream",
                    headers={"Authorization": f"Bearer {token}"},
                    data={"prompt": "Hello with timezone", "timezone": "Asia/Kolkata"},
                )
                assert auth_res.status_code == 200
                assert "session_init" in auth_res.text

                # Verify updated_at is timezone-aware UTC
                session_id = auth_res.headers.get("X-Session-ID")
                assert session_id
                async with AsyncSessionLocal() as db:
                    sess = (await db.execute(select(DbSession).where(DbSession.id == uuid.UUID(session_id)))).scalar_one()
                    assert sess.updated_at.tzinfo is not None

                # 2. Guest user path (hits guest_user_turn["created_at"] = datetime.now(dt_timezone.utc).isoformat())
                guest_res = await client.post(
                    "/api/chat/stream",
                    headers={"X-Forwarded-For": "198.51.100.42"},
                    data={"prompt": "Guest hello with timezone", "timezone": "Asia/Kolkata"},
                )
                assert guest_res.status_code == 200
                assert "session_init" in guest_res.text
                guest_session_id = guest_res.headers.get("X-Session-ID")
        finally:
            if guest_session_id:
                await delete_guest_session(guest_session_id)
            if created_user_id:
                async with AsyncSessionLocal() as db:
                    user_obj = (await db.execute(select(User).where(User.id == created_user_id))).scalar_one_or_none()
                    if user_obj:
                        await db.delete(user_obj)
                        await db.commit()


@pytest.mark.asyncio
async def test_chat_stream_empty_prompt_validation():
    """Verify /api/chat/stream rejects empty prompt without attachments and defaults image-only prompt."""
    import base64
    import json
    from unittest.mock import patch
    import httpx
    from httpx import ASGITransport
    from app.main import app
    from app.db.mongo import delete_guest_session

    async def fake_run_stream(self, user_prompt, **kwargs):
        assert user_prompt == "Describe this image."
        yield f"data: {json.dumps({'type': 'done', 'usage': {}})}\n\n"

    transport = ASGITransport(app=app)
    guest_sid = None
    tiny_png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Empty/whitespace prompt without attachments -> 400
            empty_res = await client.post(
                "/api/chat/stream",
                headers={"X-Forwarded-For": "198.51.100.77"},
                data={"prompt": "   "},
            )
            assert empty_res.status_code == 400

            # 2. Whitespace prompt with image attachment -> defaults to "Describe this image."
            with patch("app.api.chat.AgentOrchestrator.run_stream", new=fake_run_stream):
                img_res = await client.post(
                    "/api/chat/stream",
                    headers={"X-Forwarded-For": "198.51.100.78"},
                    data={"prompt": "   ", "model": "gemini-3.5-flash-lite"},
                    files={"images": ("dot.png", tiny_png, "image/png")},
                )
                assert img_res.status_code == 200
                guest_sid = img_res.headers.get("X-Session-ID")
    finally:
        if guest_sid:
            await delete_guest_session(guest_sid)


def test_guest_cannot_create_temporary_chat():
    """Temporary/incognito chat is account-scoped; guests are always forced off."""
    from app.api.chat import resolve_is_temporary

    class _User:
        id = "test-user"

    assert resolve_is_temporary(True, None) is False
    assert resolve_is_temporary(False, None) is False
    assert resolve_is_temporary(None, None) is False
    assert resolve_is_temporary(True, _User()) is True
    assert resolve_is_temporary(False, _User()) is False
