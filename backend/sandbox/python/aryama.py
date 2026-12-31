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


class ReadError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


_seq = 0


def call(tool, **args):
    return call_many([{"tool": tool, "args": args}])[0]


def call_many(calls):
    """Execute up to three independent local reads and return results in request order."""
    global _seq
    if "ARYAMA_READ_FD" not in os.environ:
        raise ReadError("unavailable", "Runtime reads unavailable")
    if not isinstance(calls, list) or not 1 <= len(calls) <= 3:
        raise ValueError("Expected one to three reads")
    request = json.dumps({"v": 1, "id": _seq + 1, "calls": calls}, allow_nan=False).encode() + b"\n"
    if len(request) > 8192:
        raise ValueError("Workspace request too large")
    _seq += 1
    try:
        reader = int(os.environ["ARYAMA_READ_FD"])
        writer = reader
        if os.environ.get("ARYAMA_STREAM_READS") == "1":
            writer = 2
            request = b"\x1eARYAMA1:" + request
        if os.write(writer, request) != len(request):
            raise ReadError("transport", "Incomplete workspace request")
        data = bytearray()
        while not data.endswith(b"\n"):
            chunk = os.read(reader, 65536)
            if not chunk or len(data) + len(chunk) > 500_128:
                raise ReadError("transport", "Workspace channel closed")
            data.extend(chunk)
        reply = json.loads(data)
    except (OSError, ValueError):
        raise ReadError("transport", "Runtime reads unavailable") from None
    if reply.get("v") != 1 or reply.get("id") != _seq:
        raise ReadError("transport", "Unexpected workspace response")
    if "error" in reply:
        raise ReadError(reply["code"], reply["error"])
    return reply["values"]


class knowledge:
    @staticmethod
    def search(query: str, **filters) -> list:
        return call("search_knowledge_base", query=query, **filters)

    @staticmethod
    def read(document_name: str, **options) -> dict:
        return call("read_space_source", document_name=document_name, **options)

    @staticmethod
    def pages(document_name: str, **options):
        """Yield batches of indexed passages until the source ends or the budget runs out."""
        while True:
            page = knowledge.read(document_name, **options)
            yield page
            offset = page.get("next_chunk_offset")
            if offset is None or offset <= options.get("chunk_offset", 0):
                break
            options["chunk_offset"] = offset
