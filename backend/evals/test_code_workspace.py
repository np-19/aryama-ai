from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy import delete

from app.db.database import AsyncSessionLocal
from app.db.models import User, Session, Message
from app.orchestrator.code_workspace import run_workspace
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.orchestrator.loop_limiter import LoopLimiter
from app.services.file_workspace import catalog, inspect_file, stage
from app.tools.code_executor import execute_python_code
import app.orchestrator.agent


def context():
    return ToolExecutor(TurnState(), LoopLimiter(), *(str(uuid4()) for _ in range(2)),
                        None, str(uuid4()), RetrievalPolicy(strict=True, github=True))


async def test_sdk_permissions_and_schemas():
    ctx = context()
    names = {d.name: d for d in ctx.declarations()}
    assert "repo_list_files" in names
    assert {"repo_list_files", "repo_list_commits", "repo_get_pr_or_issue"} <= set(names)
    python = names["execute_python_code"]
    assert python.to_openai_schema()["function"]["parameters"]["properties"]["files"]["items"]["type"] == "string"
    assert python.to_gemini_schema()["parameters"]["properties"]["files"]["items"]["type"] == "STRING"
    for tool in ("search_web", "fetch_web_page", "remember_fact", "execute_python_code"):
        with pytest.raises(ValueError):
            await run_workspace(ctx, dict(code="pass", requests_json='[{"tool":"'+tool+'"}]'))
    ctx.invoke = AsyncMock(return_value={"paths":["demo"]})
    ctx.record_tool_audit = AsyncMock()
    result = await run_workspace(ctx, dict(code="import aryama; print(aryama.result()['paths'])",
                                          requests_json='[{"tool":"repo_list_files"}]'))
    assert "demo" in result["stdout"], result
    assert result["activity"][0]["tool"] == "repo_list_files"


def test_office_workspace():
    out = {}
    result = execute_python_code("""
import aryama, openpyxl, pptx, docx
assert aryama.read("a.txt") == "demo"
try:
    aryama.write("../test", "no")
    assert False
except ValueError:
    pass
openpyxl.Workbook().save(aryama.output("sheet.xlsx"))
pptx.Presentation().save(aryama.output("slides.pptx"))
docx.Document().save(aryama.output("notes.docx"))
""", staged=[("a","a.txt",b"demo")], exports=out)
    assert result["exit_code"] == 0, result
    assert len(out) == 3 and all(v.startswith(b"PK") for v in out.values())


async def test_persistence_and_scope(monkeypatch, tmp_path):
    from app.core.config import settings
    from uuid import UUID
    monkeypatch.setattr(settings, "STORAGE_DRIVER", "local")
    monkeypatch.setattr(settings, "PRIVATE_UPLOADS_DIR", tmp_path)
    ctx = context()
    uid, sid, mid = map(UUID, (ctx.user_id, ctx.session_id, ctx.prompt_id))
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        db.add(Session(id=sid, user_id=uid))
        await db.flush()
        db.add(Message(id=mid, session_id=sid, role="user", content="test"))
    try:
        result = await run_workspace(ctx, {"code":"""import aryama
from PIL import Image
Image.new("RGB",(50,50)).save(aryama.output("test.pdf"))
aryama.write("answer.txt", "42")"""})
        assert len(result["outputs"]) == 2, result
        files = await catalog(ctx)
        keys = {f["filename"]: key for key, f in files.items()}
        assert (await stage(files,[keys["answer.txt"]]))[0][2] == b"42"
        view = await inspect_file(ctx, dict(mode="visual",file_id=keys["test.pdf"]))
        assert view["_visual"]["mime_type"] == "image/png"
        ctx.user_id = str(uuid4())
        with pytest.raises(ValueError):
            await catalog(ctx)
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))


def test_office_preview_and_render():
    from io import BytesIO
    from openpyxl import Workbook
    from pptx import Presentation
    from app.services.office_preview import office_data
    book = Workbook()
    book.active.append(["sales", 42])
    data = BytesIO()
    book.save(data)
    assert "sales" in office_data(data.getvalue(), "xlsx")[0]
    slides = Presentation()
    slide = slides.slides.add_slide(slides.slide_layouts[0])
    slide.shapes.title.text = "Sales"
    data = BytesIO()
    slides.save(data)
    assert "Sales" in office_data(data.getvalue(), "pptx")[0]
    import shutil
    if shutil.which("libreoffice"):
        assert office_data(data.getvalue(), "pptx", render=True).startswith(b"%PDF")


async def test_dataset_scope_and_private_plots(monkeypatch):
    from app.orchestrator import code_workspace
    source = AsyncMock(return_value=b"amount\n42")
    monkeypatch.setattr(code_workspace, "dataset", source)
    ctx = context()
    args = dict(files=["dataset:sales.csv"], code="""import aryama
from PIL import Image
print(aryama.read('sales.csv'))
Image.new('RGB',(4,4)).save('private.png')
""")
    with pytest.raises(ValueError):
        await run_workspace(ctx, args)
    source.assert_not_called()
    ctx.policy = RetrievalPolicy()
    publish = AsyncMock(return_value=[])
    monkeypatch.setattr(code_workspace, "publish", publish)
    result = await run_workspace(ctx, args)
    assert "42" in result["stdout"] and not result["images"]
    assert list(publish.await_args.args[1].values())[0].startswith(b"\x89PNG")


async def test_visual_observation_not_serialized(monkeypatch):
    from app.orchestrator import tool_executor
    from app.orchestrator.tool_executor import ValidatedCall
    from app.orchestrator.registry import tool_registry
    ctx = context()
    ctx.turn.model.vision = True
    ctx.record_tool_audit = AsyncMock()
    response = {"_visual": {"bytes": b"demo", "mime_type": "image/png"}}
    monkeypatch.setattr(tool_executor, "inspect_file", AsyncMock(return_value=response))
    call = ValidatedCall(tool_registry.get_definition("read_space_source"), {"id": "test"}, {"mode": "visual"})
    events = [event async for event in ctx.execute([call], set())]
    assert events[-1]["result"] == {"visual": 1}
    assert ctx.turn.model.messages[-1].attachments[0]["bytes"] == b"demo"


async def test_runtime_dependent_reads():
    ctx = context()
    ctx.record_tool_audit = AsyncMock()
    ctx.turn.model.tool_index = {
        "t1": {"name": "clock", "result": "t2"},
        "t2": {"name": "calculator", "result": "42"},
    }
    result = await run_workspace(ctx, {"code": """
import aryama
first = aryama.call("get_tool_result", id="t1")
if first["result"]:
    print(aryama.call("get_tool_result", id=first["result"])["result"])
"""})
    assert result["stdout"].strip() == "42", result
    assert ctx.sdk_reads == len(result["activity"]) == ctx.record_tool_audit.await_count == 2
    assert "t1" not in str(ctx.record_tool_audit.await_args_list)


async def test_runtime_denials_and_shared_budget():
    ctx = context()
    ctx.policy = RetrievalPolicy(in_space=True, github=True)
    ctx.sdk_reads = 1
    ctx.invoke = AsyncMock()
    ctx.record_tool_audit = AsyncMock()
    result = await run_workspace(ctx, {"code": """
import aryama
for name, args in [
    ("search_web", {"query":"private"}),
    ("repo_list_files", {}),
    ("remember_fact", {}),
    ("execute_python_code", {"code":"pass"}),
    ("read_space_source", {"mode":"visual"}),
    ("search_knowledge_base", {"query":"test","user_id":"other"}),
    ("search_knowledge_base", {"query":"test","top_k":99}),
    ("read_space_source", {}),
]:
    try:
        aryama.call(name, **args)
    except RuntimeError:
        print("denied")
"""})
    assert result["stdout"].count("denied") == 8, result
    assert ctx.sdk_reads == 8
    ctx.invoke.assert_not_called()


async def test_runtime_local_only(monkeypatch):
    from uuid import UUID
    from app.db.models import Document, DocumentChunk
    from app.tools import file_search

    ctx = context()
    ctx.policy = RetrievalPolicy(session_documents=True)
    uid, sid = UUID(ctx.user_id), UUID(ctx.session_id)
    embed = AsyncMock()
    monkeypatch.setattr(file_search, "get_embedding", embed)
    async with AsyncSessionLocal.begin() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", password_hash="test"))
        await db.flush()
        for chat, name in ((sid, "allowed.txt"), (uuid4(), "outside.txt")):
            db.add(Session(id=chat, user_id=uid))
            await db.flush()
            doc = Document(user_id=uid, session_id=chat, filename=name, file_type="text")
            doc.chunks.append(DocumentChunk(chunk_text="Zircon protocol uses port 9443."))
            db.add(doc)
    try:
        from app.orchestrator.registry import tool_registry
        result = await ctx.invoke(tool_registry.get_definition("execute_python_code"), {"code": """
import aryama
hits = aryama.call("search_knowledge_base", query="Zircon")
for hit in hits:
    source = aryama.call("read_space_source", document_name=hit["document"])
    print(source["document"], source["passages"][0]["content"])
"""})
        assert result["stdout"].strip() == "allowed.txt Zircon protocol uses port 9443.", result
        assert ctx.sdk_reads == 2
        embed.assert_not_called()
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(User).where(User.id == uid))


async def test_runtime_capabilities(monkeypatch):
    from app.core.config import settings
    from app.orchestrator.workspace_reads import capabilities
    ctx = context()
    assert not capabilities(ctx, runtime=True)
    ctx.policy = RetrievalPolicy(in_space=True, github=True)
    assert set(capabilities(ctx, runtime=True)) == {"search_knowledge_base", "read_space_source"}
    monkeypatch.setattr(settings, "CODE_EXEC_BACKEND", "vercel")
    assert set(capabilities(ctx, runtime=True)) == {"search_knowledge_base", "read_space_source"}
    assert "repo_list_files" in capabilities(ctx)
    ctx.search_unavailable = True
    assert "search_web" not in capabilities(ctx)
    assert "fetch_web_page" in capabilities(ctx)
    ctx.user_id = None
    assert not capabilities(ctx)


async def test_runtime_error_privacy_and_limits():
    ctx = context()
    ctx.policy = RetrievalPolicy(in_space=True)
    ctx.record_tool_audit = AsyncMock()
    ctx.invoke = AsyncMock(side_effect=[
        RuntimeError("private failure"),
        [{"error": "private error"}],
        {"value": "private" * 80000},
        {"value": "ok"},
    ])
    result = await run_workspace(ctx, {"code": """
import aryama
for i in range(4):
    try:
        print(aryama.call("read_space_source", chunk_offset=i))
    except RuntimeError as exc:
        print(exc)
"""})
    assert "private" not in str(result)
    assert "ok" in result["stdout"], result
    assert [item["failed"] for item in result["activity"]] == [True, True, True, False]
    assert "private" not in str(ctx.record_tool_audit.await_args_list)


async def test_repository_tree_is_directly_callable_in_github_spaces():
    ctx = context()
    calls = [{"name": "repo_list_files", "args": {}}]
    batch = ctx.validate_batch(calls, ctx.declarations(), 4, "nvidia-nemotron-3-ultra-550b")
    assert not batch.recovery and not batch.error
    assert [call.original for call in batch.calls] == calls


@pytest.mark.parametrize("args, reason", [
    ({"max_entries": 251}, "repo_list_files.max_entries"),
    ({"raw_arguments": "private content"}, "requires a JSON object"),
])
async def test_tree_retry_describes_invalid_input_without_echoing_values(args, reason, caplog):
    ctx = context()
    batch = ctx.validate_batch([{"name": "repo_list_files", "args": args}], ctx.declarations(), 4, "test")
    assert not batch.calls
    assert reason in batch.recovery
    assert "repo_read_file" in batch.recovery
    assert "private content" not in batch.recovery + caplog.text
