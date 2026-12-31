"""Boundary checks for untrusted sandbox results and execution lifecycle."""
import asyncio
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.orchestrator import agent, code_workspace
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.registry import tool_registry
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor, ValidatedCall
from app.orchestrator.turn_state import TurnState
from app.orchestrator.workspace_reads import dispatch, run_with_reads
from app.tools import code_executor, sandbox_outputs as outputs
from app.tools.sandbox_backends import SandboxExecution
from app.tools.sandbox_control import ExecutionControl, execution_slot


def context():
    ctx = ToolExecutor(TurnState(), LoopLimiter(), "user", "chat", None, "turn",
                       RetrievalPolicy(session_documents=True))
    ctx.record_tool_audit = AsyncMock()
    return ctx


@pytest.mark.parametrize("entries", [
    [(str(i), str(i), 1) for i in range(9)],
    [("a", "a", outputs.EXPORT_BYTES), ("b", "b", 1)],
    [("a", "a", 1), ("a", "a", 1)],
    [("../unsafe", "path", 1)],
])
def test_preflight_rejects_whole_batch_before_open(entries):
    read = Mock()
    with pytest.raises(ValueError):
        outputs.collect(entries, read)
    read.assert_not_called()


def test_remote_rejects_links_and_size_changes():
    api = Mock()
    api.listdir.return_value = [SimpleNamespace(path="/output/x", kind="symlink")]
    with pytest.raises(ValueError):
        list(outputs.remote_files(api, "/output"))
    api.read_bytes.assert_not_called()
    api.read_bytes.return_value = b"ab"
    with pytest.raises(ValueError):
        outputs.remote_read(api, "/output/x", 1)


def test_remote_cache_avoids_duplicate_reads():
    api = Mock()
    api.listdir.return_value = [SimpleNamespace(path="/output/data.txt", kind="file")]
    api.read_bytes.return_value = b"payload"
    cache: dict[str, bytes] = {}
    entries = list(outputs.remote_files(api, "/output", cache=cache))
    assert entries == [("data.txt", "/output/data.txt", 7)]
    assert outputs.remote_read(api, "/output/data.txt", 7, cache=cache) == b"payload"
    assert api.read_bytes.call_count == 1


def test_collect_remote_fast_path_and_guardrails(tmp_path):
    import subprocess

    out_dir = tmp_path / "output"
    work_dir = tmp_path / "work"
    auto_dir = work_dir / "_auto_plots"
    out_dir.mkdir()
    auto_dir.mkdir(parents=True)
    (out_dir / "summary.txt").write_bytes(b"ok-123")
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
    (auto_dir / "chart.png").write_bytes(png)

    class LocalShSandbox:
        def __init__(self):
            self.fs = Mock()

        def run_command(self, cmd, args=None, **_kwargs):
            proc = subprocess.run([cmd, *(args or [])], capture_output=True, check=False)
            return SimpleNamespace(returncode=proc.returncode, stdout=proc.stdout, stderr=proc.stderr)

    sandbox = LocalShSandbox()
    raw_exports, raw_images = outputs.collect_remote(
        sandbox,
        output_dir=str(out_dir),
        work_dir=str(work_dir),
        collect_exports=True,
        collect_images=True,
        image_extensions=frozenset({".png"}),
    )
    assert raw_exports == [("summary.txt", b"ok-123")]
    assert raw_images == [("chart.png", png)]
    sandbox.fs.listdir.assert_not_called()
    sandbox.fs.read_bytes.assert_not_called()

    (out_dir / "escape").symlink_to(tmp_path / "secret")
    with pytest.raises(ValueError, match="Invalid output file"):
        outputs.collect_remote(
            sandbox,
            output_dir=str(out_dir),
            work_dir=str(work_dir),
            collect_exports=True,
            collect_images=False,
            image_extensions=frozenset(),
        )
    (out_dir / "escape").unlink()
    (out_dir / ".hidden").write_bytes(b"bad")
    with pytest.raises(ValueError, match="Invalid output file"):
        outputs.collect_remote(
            sandbox,
            output_dir=str(out_dir),
            work_dir=str(work_dir),
            collect_exports=True,
            collect_images=False,
            image_extensions=frozenset(),
        )


def test_parse_remote_bundle_validation():
    bad_truncated = outputs.COLLECT_MAGIC + b'{"exports":[{"name":"a.txt","size":5}],"images":[]}\nabc'
    with pytest.raises(ValueError, match="Output size changed"):
        outputs.parse_remote_bundle(bad_truncated, collect_exports=True, collect_images=False)

    unexpected_exports = outputs.COLLECT_MAGIC + b'{"exports":[{"name":"a.txt","size":2}],"images":[]}\nhi'
    with pytest.raises(ValueError, match="Invalid output file"):
        outputs.parse_remote_bundle(unexpected_exports, collect_exports=False, collect_images=True)


async def test_invalid_export_does_not_publish_partial_results(monkeypatch):
    driver = Mock()
    driver.run.return_value = SandboxExecution(exit_code=0, raw_exports=[(str(i), b"x") for i in range(9)])
    monkeypatch.setattr(code_executor, "get_sandbox_driver", lambda name: driver)
    publish = AsyncMock()
    monkeypatch.setattr(code_workspace, "publish", publish)
    result = await code_workspace.run_workspace(context(), {"code": "pass"})
    assert "Output limit" in result["error"]
    publish.assert_not_called()


def test_execution_permit_and_early_cancel():
    with execution_slot(), execution_slot(), pytest.raises(ValueError):
        with execution_slot():
            pytest.fail("third concurrent execution accepted")
    stop = Mock()
    control = ExecutionControl()
    control.cancel()
    with pytest.raises(ValueError):
        control.attach(stop)
    stop.assert_called_once()


async def test_cancel_stops_worker():
    import threading
    attached, stopped = threading.Event(), threading.Event()

    def execute(control, **kwargs):
        control.attach(stopped.set)
        attached.set()
        assert stopped.wait(4)

    task = asyncio.create_task(run_with_reads(context(), [], execute))
    assert await asyncio.to_thread(attached.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stopped.is_set()


async def test_protocol_rejects_replay_and_invalid_batch():
    ctx = context()
    ctx.invoke = AsyncMock()
    for frame in [
        b'{"v":1,"id":2,"calls":[{"tool":"read_space_source"}]}',
        b'{"v":1,"id":1,"calls":[{"tool":"read_space_source"},{"tool":"search_web"}]}',
    ]:
        assert (await dispatch(ctx, frame, 1, []))["code"] == "denied"
    ctx.invoke.assert_not_called()


async def test_history_omits_script_and_raw_output():
    from app.tools.tool_history import annotate_history, get_tool_result

    ctx = context()
    ctx.invoke = AsyncMock(side_effect=[
        {"exit_code": 0, "stdout": "private", "outputs": [{"id": "safe"}]},
        {"exit_code": 1, "error": "private boom", "stderr": "private trace"},
    ])
    ok_call = ValidatedCall(tool_registry.get_definition("execute_python_code"),
                            {"id": "t1"}, {"code": "print('private')"})
    err_call = ValidatedCall(tool_registry.get_definition("execute_python_code"),
                             {"id": "t2"}, {"code": "raise RuntimeError('private')"})
    events = [e async for e in ctx.execute([ok_call, err_call], set())]
    assert "private" in ctx.turn.model.messages[-2].content
    # Persisted turn tools keep bounded args/outputs/errors for the UI Inspector.
    assert ctx.turn.tools[0]["args"]["code"] == "print('private')"
    assert ctx.turn.tools[0]["result"]["stdout"] == "private"
    assert ctx.turn.tools[0]["result"]["outputs"] == [{"id": "safe"}]
    assert ctx.turn.tools[1]["result"]["error"] == "private boom"
    assert events[-1]["args"]["code"] == "raise RuntimeError('private')"

    # Future LLM turns via <tool_history> and get_tool_result still redact script, stdout, stderr, and error text.
    history, index = annotate_history([
        {"role": "user", "content": "run"},
        {"role": "model", "content": "Done", "meta": {"tools": ctx.turn.tools}},
    ])
    assert "private" not in history[1]["content"]
    assert "Python workspace failed" in history[1]["content"]
    res1 = await get_tool_result(id="t1.1", tool_index=index)
    res2 = await get_tool_result(id="t1.2", tool_index=index)
    assert "private" not in str(res1) and "private" not in str(res2)
    assert '"outputs": [{"id": "safe"}]' in res1["result"]
    assert "Python workspace failed" in res2["result"]


async def test_real_local_cancel_terminates_child(monkeypatch):
    from app.tools import sandbox_backends
    from app.core.config import settings
    import threading
    started = threading.Event()
    launch = sandbox_backends.subprocess.Popen
    processes = []

    def track(*args, **kwargs):
        process = launch(*args, **kwargs)
        processes.append(process)
        started.set()
        return process

    monkeypatch.setattr(settings, "CODE_EXEC_BACKEND", "bwrap")
    monkeypatch.setattr(sandbox_backends.subprocess, "Popen", track)
    task = asyncio.create_task(code_workspace.run_workspace(context(), {"code": "import time; time.sleep(10)"}))
    assert await asyncio.to_thread(started.wait, 4)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await asyncio.to_thread(processes[0].wait, timeout=3) != 0


def test_nested_scratch_limit(tmp_path, monkeypatch):
    (tmp_path / "work/sub").mkdir(parents=True)
    (tmp_path / "output").mkdir()
    (tmp_path / "work/sub/file").write_bytes(b"abc")
    monkeypatch.setattr(outputs, "MAX_SCRATCH", 2)
    with pytest.raises(ValueError, match="Workspace limit"):
        list(outputs.local_files(tmp_path))


async def test_knowledge_helpers_and_pagination():
    ctx = context()
    ctx.invoke = AsyncMock(side_effect=[
        [{"document": "sample"}], {"next_chunk_offset": 2}, {"next_chunk_offset": None},
    ])
    result = await code_workspace.run_workspace(ctx, {"code": """
import aryama
hit = aryama.knowledge.search("demo")[0]
print(len(list(aryama.knowledge.pages(hit["document"]))))
"""})
    assert result["stdout"] == "2", result
    assert ctx.invoke.await_args.args[1]["chunk_offset"] == 2


async def test_discovery_only_returns_allowed_schemas():
    ctx = context()
    schemas = await code_workspace.run_workspace(ctx, {"discover": "documents"})
    assert set(schemas) == {"read_space_source", "search_knowledge_base"}
    assert not {"file_id", "mode"}.intersection(schemas["read_space_source"]["properties"])
    assert await code_workspace.run_workspace(ctx, {"discover": "github"}) == {}
    assert ctx.sdk_reads == 0


async def test_failed_workspace_discards_even_prepopulated_exports(monkeypatch):
    def fail(code, *, exports, **kwargs):
        exports["partial.txt"] = b"incomplete"
        return {"exit_code": 0, "error": "validation failed"}

    monkeypatch.setattr(code_workspace, "execute_python_code", fail)
    publish = AsyncMock()
    monkeypatch.setattr(code_workspace, "publish", publish)
    result = await code_workspace.run_workspace(context(), {"code": "pass"})
    assert result["error"] == "validation failed"
    publish.assert_not_called()


async def test_stage_resolves_unique_filenames_and_rejects_ambiguous(monkeypatch):
    from app.services import file_workspace

    records = {
        "id-1": {"filename": "roadmap.xlsx", "storage_key": "k1"},
        "id-2": {"filename": "dup.csv", "storage_key": "k2"},
        "id-3": {"filename": "dup.csv", "storage_key": "k3"},
    }
    monkeypatch.setattr(file_workspace, "read_attachment", AsyncMock(side_effect=lambda item: item["storage_key"].encode()))

    staged = await file_workspace.stage(records, ["roadmap.xlsx", "id-1"])
    assert staged == [("id-1", "roadmap.xlsx", b"k1")]

    with pytest.raises(ValueError, match="Multiple files named 'dup.csv'"):
        await file_workspace.stage(records, ["dup.csv"])

    with pytest.raises(ValueError, match="execute_python_code with empty code"):
        await file_workspace.stage(records, ["missing.xlsx"])


async def test_xlsx_preview_truncation_notice_only_when_truncated(monkeypatch):
    from io import BytesIO
    from types import SimpleNamespace
    from app.services import chat_uploads

    class FakeUpload:
        def __init__(self, filename: str, data: bytes):
            self.filename = filename
            self.content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            self._data = data

        async def read(self):
            return self._data

    monkeypatch.setattr(chat_uploads, "create_gemini_ocr", lambda **kwargs: None)
    monkeypatch.setattr(chat_uploads, "parse_document_bytes", AsyncMock(return_value={
        "chunks": [{"page_number": 1, "chunk_text": "short sheet"}],
    }))
    prompt, _, _, _, _ = await chat_uploads._read_uploads(
        SimpleNamespace(id="u1"), "is this good?", [], [FakeUpload("small.xlsx", b"PK")], False,
    )
    assert "short sheet" in prompt
    assert "truncated" not in prompt.lower()
    assert "Bounded preview" not in prompt

    monkeypatch.setattr(chat_uploads, "parse_document_bytes", AsyncMock(return_value={
        "chunks": [{"page_number": 1, "chunk_text": "x" * 13000}],
    }))
    long_prompt, _, _, _, _ = await chat_uploads._read_uploads(
        SimpleNamespace(id="u1"), "is this good?", [], [FakeUpload("big.xlsx", BytesIO(b"PK").getvalue())], False,
    )
    assert "Preview truncated at 12,000 characters" in long_prompt


@pytest.mark.parametrize("code", [
    "import os",
    "from pathlib import Path",
    "data = open('file.xlsx').read()",
])
def test_sanitizer_file_io_errors_include_aryama_hint(code):
    from app.orchestrator.permissions import ParameterSanitizer

    with pytest.raises(ValueError) as exc_info:
        ParameterSanitizer.sanitize("execute_python_code", {"code": code})
    msg = str(exc_info.value)
    assert "Security Alert" in msg
    assert "aryama.files()" in msg
