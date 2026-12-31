"""Relay Vercel Sandbox command streams to the same per-execution broker used by Bubblewrap."""
from contextlib import suppress
import subprocess
import threading
import time
from types import SimpleNamespace

from app.tools.workspace_protocol import MAX_REPLY, MAX_REQUEST


def run_command(sandbox, command, args, request, *, cwd, envs, timeout):
    """Only the host talks to Vercel Sandbox. The remote command receives no address or token."""
    deadline = time.monotonic() + request.timeout_seconds
    channel = request.channel
    stdout, stderr, pending = bytearray(), bytearray(), ""

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError("Vercel Sandbox command timed out")
        return seconds

    def append(buf, data):
        remaining()
        if data:
            raw = data.encode("utf-8") if isinstance(data, str) else data
            buf.extend(raw[:request.output_limit + 1 - len(buf)])

    if channel is None:
        res = sandbox.run_command(command, args, cwd=cwd, env=envs, kill_after=timeout, capture_output=True)
        append(stdout, getattr(res, "stdout", b""))
        append(stderr, getattr(res, "stderr", b""))
        code = getattr(res, "returncode", getattr(res, "exit_code", -1))
        return SimpleNamespace(exit_code=-1 if code is None else code, stdout=bytes(stdout), stderr=bytes(stderr))

    cmd = sandbox.create_command(
        command, args, cwd=cwd, env={**envs, "ARYAMA_STREAM_READS": "1"},
        kill_after=timeout, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )

    def forward(frame):
        channel.settimeout(remaining())
        channel.sendall(frame)
        reply = bytearray()
        while not reply.endswith(b"\n"):
            channel.settimeout(remaining())
            chunk = channel.recv(65536)
            if not chunk or len(reply) + len(chunk) > MAX_REPLY:
                raise ValueError("Workspace channel closed")
            reply.extend(chunk)
        cmd.stdin.write(bytes(reply))
        cmd.stdin.flush()

    def on_stderr(text):
        nonlocal pending
        marker = "\x1eARYAMA1:"
        pending += text
        while pending:
            start = pending.find(marker)
            if start < 0:
                tail = pending.rfind("\x1e")
                keep = tail if tail >= 0 and marker.startswith(pending[tail:]) else len(pending)
                append(stderr, pending[:keep])
                pending = pending[keep:]
                return
            append(stderr, pending[:start])
            pending = pending[start:]
            frame, end, rest = pending[len(marker):].partition("\n")
            if len(frame.encode("utf-8")) >= MAX_REQUEST:
                raise ValueError("Workspace request too large")
            if not end:
                return
            forward(frame.encode("utf-8") + b"\n")
            pending = rest

    def drain_stdout():
        while chunk := cmd.stdout.read(65536):
            append(stdout, chunk)

    thread = threading.Thread(target=drain_stdout, daemon=True)
    thread.start()
    try:
        while chunk := cmd.stderr.readline():
            remaining()
            on_stderr(chunk.decode("utf-8", errors="replace"))
        thread.join(timeout=remaining())
        code = cmd.wait()
    except Exception:
        with suppress(Exception):
            cmd.kill()
        raise
    finally:
        with suppress(Exception):
            cmd.stdin.close()

    if pending.startswith("\x1eARYAMA1:"):
        raise ValueError("Incomplete workspace request")
    append(stderr, pending)
    return SimpleNamespace(exit_code=-1 if code is None else code, stdout=bytes(stdout), stderr=bytes(stderr))
