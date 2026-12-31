"""Run the real workspace and sandbox helper against a local Vercel Sandbox double."""
from contextlib import nullcontext
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import SecretStr
import vercel.sandbox.sync as vercel_sync

from app.core.config import settings
from app.orchestrator import agent  # noqa: F401
from app.orchestrator.code_workspace import run_workspace
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.tools.sandbox_backends import wait_for_sandbox_cleanup


class LocalVercelSandbox:
    def __init__(self, cwd):
        self.cwd, self.process_obj, self.killed, self.fs = cwd, None, False, self

    def batch(self):
        return nullcontext(self)

    def write_bytes(self, path, data):
        (self.cwd / Path(path).name).write_bytes(bytes(data))

    def listdir(self, directory):
        return []

    def run_command(self, cmd, args=None, **opts):
        if cmd == "sh":
            return SimpleNamespace(returncode=0, stdout=b"", stderr=b"")
        self.process_obj = subprocess.Popen(
            [sys.executable, "_runner.py"], cwd=self.cwd, env=opts["env"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        out, err = self.process_obj.communicate(timeout=5)
        return SimpleNamespace(returncode=self.process_obj.returncode, stdout=out, stderr=err)

    def create_command(self, cmd, args=None, **opts):
        assert "test-secret" not in str(opts)
        proc = self.process_obj = subprocess.Popen(
            [sys.executable, "_runner.py"], cwd=self.cwd, env=opts["env"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        # Deliberately split protocol records and delimiters to 3-byte chunks.
        reader = lambda s: SimpleNamespace(read=lambda _n=-1: os.read(s.fileno(), 3), readline=lambda: os.read(s.fileno(), 3))
        return SimpleNamespace(stdin=proc.stdin, stdout=reader(proc.stdout), stderr=reader(proc.stderr),
                               wait=lambda: proc.wait(timeout=2), kill=proc.kill)

    def destroy(self):
        self.killed = True
        if self.process_obj:
            self.process_obj.kill()
            self.process_obj.communicate(timeout=2)


@pytest.fixture
def remote(tmp_path, monkeypatch):
    vm = LocalVercelSandbox(tmp_path)
    monkeypatch.setattr(vercel_sync, "create_sandbox",
                        lambda **opts: (opts["network_policy"] == vercel_sync.NetworkPolicy.deny_all() or (_ for _ in ()).throw(AssertionError()), vm)[1])
    monkeypatch.setattr(settings, "CODE_EXEC_BACKEND", "vercel")
    monkeypatch.setattr(settings, "VERCEL_OIDC_TOKEN", SecretStr("test-secret"))
    ctx = ToolExecutor(TurnState(), LoopLimiter(), str(uuid4()), str(uuid4()), None,
                       str(uuid4()), RetrievalPolicy(in_space=True, github=True))
    ctx.record_tool_audit = AsyncMock()
    return ctx, vm


async def test_vercel_dependent_reads_and_denials(remote):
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
    wait_for_sandbox_cleanup()
    assert vm.killed and "private" not in str(result)


async def test_vercel_rejects_oversized_raw_frame(remote):
    ctx, vm = remote
    ctx.invoke = AsyncMock()
    result = await run_workspace(ctx, {"code": 'import sys\nprint("\\x1eARYAMA1:" + "x"*9000, file=sys.stderr)'})
    wait_for_sandbox_cleanup()
    assert result["error"] and vm.killed
    ctx.invoke.assert_not_called()


async def test_vercel_shared_budget(remote):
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
    wait_for_sandbox_cleanup()
    assert vm.killed and ctx.sdk_reads == 8
    ctx.invoke.assert_awaited_once()


async def test_vercel_parallel_batch_and_diagnostics(remote):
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
    wait_for_sandbox_cleanup()
    assert ctx.sdk_reads == 2 and vm.killed


async def test_vercel_cancellation_destroys_sandbox(remote, monkeypatch):
    import asyncio
    import threading
    ctx, vm = remote
    running, destroyed = threading.Event(), threading.Event()

    def create_command(cmd, args=None, **opts):
        running.set()
        assert destroyed.wait(5)
        raise RuntimeError("Sandbox stopped")

    monkeypatch.setattr(vm, "create_command", create_command)
    monkeypatch.setattr(vm, "destroy", destroyed.set)
    task = asyncio.create_task(run_workspace(ctx, {"code": "pass"}))
    assert await asyncio.to_thread(running.wait, 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert destroyed.is_set()


async def test_vercel_returns_before_slow_destroy(remote, monkeypatch):
    import threading
    ctx, vm = remote
    allow_destroy = threading.Event()
    destroyed = threading.Event()

    def slow_destroy():
        assert allow_destroy.wait(5)
        destroyed.set()

    monkeypatch.setattr(vm, "destroy", slow_destroy)
    result = await run_workspace(ctx, {"code": "print('fast')"})
    assert result["stdout"] == "fast"
    assert not destroyed.is_set()
    allow_destroy.set()
    wait_for_sandbox_cleanup()
    assert destroyed.is_set()
