"""Relay E2B command streams to the same per-execution broker used by Bubblewrap."""
import time
from types import SimpleNamespace

from app.tools.workspace_protocol import MAX_REQUEST, MAX_REPLY


def run_interactive(commands, command, request, *, envs, **kwargs):
    """Only the host talks to E2B. The remote command receives no address or token."""
    deadline = time.monotonic() + request.timeout_seconds
    channel = request.channel
    stdout = bytearray()
    stderr = bytearray()
    pending = None

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError("E2B command timed out")
        return seconds

    def append(buffer, text):
        remaining()
        buffer.extend(text.encode()[:request.output_limit + 1 - len(buffer)])

    def forward(frame):
        # The delimiter is framing only. All input is untrusted, including
        # messages produced by scripts that bypass the Python helper.
        channel.settimeout(remaining())
        channel.sendall(frame)
        reply = bytearray()
        while not reply.endswith(b"\n"):
            channel.settimeout(remaining())
            chunk = channel.recv(65536)
            if not chunk or len(reply) + len(chunk) > MAX_REPLY:
                raise ValueError("Workspace channel closed")
            reply.extend(chunk)
        commands.send_stdin(handle.pid, bytes(reply), request_timeout=remaining())

    def on_stderr(text):
        nonlocal pending
        while text:
            if pending is None:
                log, marker, text = text.partition("\x1e")
                append(stderr, log)
                if marker:
                    pending = bytearray()
            else:
                part, newline, text = text.partition("\n")
                pending.extend(part.encode())
                if len(pending) >= MAX_REQUEST:
                    raise ValueError("Workspace request too large")
                if newline:
                    forward(pending + b"\n")
                    pending = None

    handle = commands.run(
        command, **kwargs, background=True, stdin=True, retain_output=False,
        envs={**envs, "ARYAMA_STREAM_READS": "1"},
    )
    try:
        result = handle.wait(on_stdout=lambda text: append(stdout, text), on_stderr=on_stderr)
        code = result.exit_code
    except Exception as exc:
        if not hasattr(exc, "exit_code"):
            raise
        code = exc.exit_code
    if pending is not None:
        raise ValueError("Incomplete workspace request")
    return SimpleNamespace(exit_code=code, stdout=bytes(stdout), stderr=bytes(stderr))
