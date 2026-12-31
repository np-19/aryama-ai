"""Run the real workspace and sandbox helper against a local E2B command double."""
import os
from pathlib import Path
import select
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import e2b
import pytest
from pydantic import SecretStr

from app.core.config import settings
from app.orchestrator import agent  # register tools
from app.orchestrator.code_workspace import run_workspace
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState


class LocalCommand:
    def __init__(self, cwd):
        self.cwd = cwd
        self.process = None
        self.killed = False
        self.files = self.commands = self

    def write(self, path, data):
        (self.cwd / Path(path).name).write_bytes(data.encode() if isinstance(data, str) else data)

    def list(self, directory):
        return []

    def run(self, command, **opts):
        if command.startswith("mkdir"):
            return
        assert opts["background"] and opts["stdin"] and not opts["retain_output"]
        assert "test-secret" not in str(opts)
        self.process = subprocess.Popen(
            [sys.executable, "_runner.py"], cwd=self.cwd, env=opts["envs"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.pid = self.process.pid
        return self

    def wait(self, *, on_stdout, on_stderr):
        streams = {self.process.stdout: on_stdout, self.process.stderr: on_stderr}
        while streams:
            ready, _, _ = select.select(list(streams), [], [], 5)
            assert ready
            for stream in ready:
                data = os.read(stream.fileno(), 4096)
                if not data:
                    del streams[stream]
                    continue
                # Deliberately split protocol records and delimiters.
                for i in range(0, len(data), 3):
                    streams[stream](data[i:i + 3].decode())
        return SimpleNamespace(exit_code=self.process.wait(timeout=2))

    def send_stdin(self, pid, data, *, request_timeout):
        assert self.pid == pid and request_timeout > 0
        self.process.stdin.write(data)
        self.process.stdin.flush()

    def kill(self):
        self.killed = True
        if self.process:
            self.process.kill()
            self.process.communicate(timeout=2)


@pytest.fixture
def remote(tmp_path, monkeypatch):
    vm = LocalCommand(tmp_path)

    def create(**opts):
        assert opts["allow_internet_access"] is False
        assert opts["network"]["allow_public_traffic"] is False
        assert opts["api_key"] == "test-secret"
        return vm

    monkeypatch.setattr(e2b.Sandbox, "create", create)
    monkeypatch.setattr(settings, "CODE_EXEC_BACKEND", "e2b")
    monkeypatch.setattr(settings, "E2B_API_KEY", SecretStr("test-secret"))
    ctx = ToolExecutor(TurnState(), LoopLimiter(), str(uuid4()), str(uuid4()), None,
                       str(uuid4()), RetrievalPolicy(in_space=True, github=True))
    ctx.record_tool_audit = AsyncMock()
    return ctx, vm


async def test_e2b_dependent_reads_and_denials(remote):
    ctx, vm = remote
    ctx.invoke = AsyncMock(side_effect=[[{"document": "report.txt"}], {"text": "x" * 150000}])
    result = await run_workspace(ctx, {"code": """
import aryama, sys
print("diagnostic", file=sys.stderr, end="", flush=True)
for name in ("search_web", "github_list_tree", "remember_fact", "execute_python_code"):
    try:
        aryama.call(name)
    except RuntimeError:
        print("denied")
hit = aryama.call("search_knowledge_base", query="private")[0]
print(len(aryama.call("read_space_source", document_name=hit["document"])["text"]))
"""})
    assert result["stdout"] == "denied\n" * 4 + "150000", result
    assert result["stderr"] == "diagnostic"
    assert ctx.invoke.await_count == 2 and ctx.sdk_reads == 6
    assert ctx.invoke.await_args.args[1] == {"document_name": "report.txt"}
    assert ctx.invoke.await_args.kwargs == {"runtime": True}
    assert vm.killed and "private" not in str(result)


async def test_e2b_rejects_oversized_raw_frame(remote):
    ctx, vm = remote
    ctx.invoke = AsyncMock()
    result = await run_workspace(ctx, {"code": r"""
import sys
print("\x1eARYAMA1:" + "x"*9000, file=sys.stderr)
"""})
    assert result["error"] and vm.killed
    ctx.invoke.assert_not_called()


async def test_e2b_shared_budget(remote):
    ctx, vm = remote
    ctx.sdk_reads = 7
    ctx.invoke = AsyncMock(return_value={"document": "ok"})
    result = await run_workspace(ctx, {"code": """
import aryama
print(aryama.call("read_space_source")["document"])
try:
    aryama.call("read_space_source")
except RuntimeError as exc:
    print(exc)
"""})
    assert result["stdout"] == "ok\nTurn read budget exceeded", result
    assert vm.killed and ctx.sdk_reads == 8
    ctx.invoke.assert_awaited_once()


async def test_e2b_parallel_batch_and_diagnostics(remote):
    import asyncio
    ctx, vm = remote
    ready = asyncio.Event()

    async def read(op, params, **kwargs):
        if params["document_name"] == "a":
            await asyncio.wait_for(ready.wait(), 2)
        else:
            ready.set()
        return params["document_name"]

    ctx.invoke = read
    result = await run_workspace(ctx, {"code": r"""
import aryama, sys
print("log\x1eother", file=sys.stderr)
print(aryama.call_many([{"tool":"read_space_source","args":{"document_name":n}} for n in "ab"]))
"""})
    assert result["stdout"] == "['a', 'b']", result
    assert result["stderr"] == "log\x1eother"
    assert ctx.sdk_reads == 2 and vm.killed


async def test_e2b_cancellation_kills_vm(remote, monkeypatch):
    import asyncio
    import threading

    ctx, vm = remote
    running, killed = threading.Event(), threading.Event()

    def run(command, **kwargs):
        if "mkdir" not in command:
            running.set()
            if not killed.wait(5):
                raise TimeoutError()
            raise RuntimeError("VM stopped")

    monkeypatch.setattr(vm, "run", run)
    monkeypatch.setattr(vm, "kill", killed.set)
    task = asyncio.create_task(run_workspace(ctx, {"code": "pass"}))
    assert await asyncio.to_thread(running.wait, 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert killed.is_set()
