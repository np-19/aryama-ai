"""Local helpers for staged data. No credentials or live sockets."""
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
