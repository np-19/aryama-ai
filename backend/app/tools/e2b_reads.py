"""Relay E2B command streams to the same per-execution broker used by Bubblewrap."""
import time
from types import SimpleNamespace

from app.tools.workspace_protocol import MAX_REQUEST, MAX_REPLY


def run_command(commands, command, request, *, envs, **kwargs):
    """Only the host talks to E2B. The remote command receives no address or token."""
    deadline = time.monotonic() + request.timeout_seconds
    channel = request.channel
    stdout = bytearray()
    stderr = bytearray()
    pending = ""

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
        marker = "\x1eARYAMA1:"
        pending += text
        while pending:
            start = pending.find(marker)
            if start < 0:
                # A split marker can span multiple stream callbacks.
                tail = pending.rfind("\x1e")
                keep = tail if tail >= 0 and marker.startswith(pending[tail:]) else len(pending)
                append(stderr, pending[:keep])
                pending = pending[keep:]
                return
            append(stderr, pending[:start])
            pending = pending[start:]
            frame, end, rest = pending[len(marker):].partition("\n")
            if len(frame) >= MAX_REQUEST:
                raise ValueError("Workspace request too large")
            if not end:
                return
            forward(frame.encode() + b"\n")
            pending = rest

    def on_stdout(text):
        append(stdout, text)

    if channel is not None:
        handle = commands.run(
            command, **kwargs, background=True, stdin=True, retain_output=False,
            envs={**envs, "ARYAMA_STREAM_READS": "1"},
        )
    try:
        if channel is not None:
            result = handle.wait(on_stdout=on_stdout, on_stderr=on_stderr)
        else:
            result = commands.run(command, **kwargs, envs=envs, retain_output=False,
                                  on_stdout=on_stdout, on_stderr=lambda text: append(stderr, text))
        code = result.exit_code
    except Exception as exc:
        if not hasattr(exc, "exit_code"):
            raise
        code = exc.exit_code
    if pending.startswith("\x1eARYAMA1:"):
        raise ValueError("Incomplete workspace request")
    append(stderr, pending)
    return SimpleNamespace(exit_code=code, stdout=bytes(stdout), stderr=bytes(stderr))
