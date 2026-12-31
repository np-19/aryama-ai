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
    api.list.return_value = [SimpleNamespace(name="x", path="/output/x", type="symlink", size=1)]
    with pytest.raises(ValueError):
        list(outputs.remote_files(api, "/output"))
    api.read.assert_not_called()
    api.read.return_value = nullcontext([b"a", b"b"])
    with pytest.raises(ValueError):
        outputs.remote_read(api, "/output/x", 1)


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
    ctx = context()
    ctx.invoke = AsyncMock(return_value={"exit_code": 0, "stdout": "private", "outputs": [{"id": "safe"}]})
    call = ValidatedCall(tool_registry.get_definition("execute_python_code"),
                         {"id": "t1"}, {"code": "print('private')"})
    events = [e async for e in ctx.execute([call], set())]
    assert "private" in ctx.turn.model.messages[-1].content
    assert "private" not in str(ctx.turn.tools)
    assert ctx.turn.tools[0]["result"]["outputs"] == [{"id": "safe"}]
    assert events[-1]["type"] == "tool_end"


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
