"""Workspace helpers for staged data and scoped host reads."""
import json
import os
from pathlib import Path

_INPUT = Path(os.environ.get("ARYAMA_INPUT_DIR", "/input"))
_OUTPUT = Path(os.environ.get("ARYAMA_OUTPUT_DIR", "/output"))


def files():
    return json.loads((_INPUT / "index.json").read_text())


def path(name):
    matches = [f["path"] for f in files() if name in (f["name"], f["id"])]
    if len(matches) != 1:
        raise ValueError("Choose one staged file by ID")
    return matches[0]


def read(name, limit=10000):
    with open(path(name), encoding="utf8", errors="replace") as stream:
        return stream.read(limit)


def output(name):
    if not name or name.startswith(".") or Path(name).name != name:
        raise ValueError("Expected a filename")
    return str(_OUTPUT / name)


def write(name, data):
    target = Path(output(name))
    return target.write_bytes(data) if isinstance(data, bytes) else target.write_text(data)


def display_image(image):
    image.save(str(_OUTPUT / "inspect.png"))


def result(index=0):
    return json.loads((_INPUT / "results.json").read_text())[index]


def call(tool, **args):
    """Read a runtime operation synchronously over the inherited private channel."""
    if "ARYAMA_READ_FD" not in os.environ:
        raise RuntimeError("Runtime reads unavailable")
    request = json.dumps({"tool": tool, "args": args}, allow_nan=False).encode() + b"\n"
    if len(request) > 8192:
        raise ValueError("Workspace request too large")
    try:
        reader = int(os.environ["ARYAMA_READ_FD"])
        writer = reader
        if os.environ.get("ARYAMA_STREAM_READS") == "1":
            writer = 2
            request = b"\x1e" + request
        if os.write(writer, request) != len(request):
            raise RuntimeError("Incomplete workspace request")
        data = bytearray()
        while not data.endswith(b"\n"):
            chunk = os.read(reader, 65536)
            if not chunk or len(data) + len(chunk) > 500_032:
                raise RuntimeError("Workspace channel closed or budget exhausted")
            data.extend(chunk)
    except OSError:
        raise RuntimeError("Runtime reads unavailable") from None
    reply = json.loads(data)
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply["value"]
