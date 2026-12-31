"""Preflight untrusted output metadata, then enforce the same limits during reads."""
import os
from pathlib import Path
import re
import stat

EXPORT_NAME = re.compile(r"[\w -][\w .-]{0,119}")
EXPORT_LIMIT = 8
EXPORT_BYTES = 25 * 1024 * 1024
IMAGE_LIMIT = 20
IMAGE_BYTES = 50 * 1024 * 1024
MAX_ENTRIES = 2048
MAX_SCRATCH = 128 * 1024 * 1024


def check_budget(count, size, images=False):
    if images:
        if count > IMAGE_LIMIT or size > IMAGE_BYTES:
            raise ValueError("Image limit exceeded")
    elif count > EXPORT_LIMIT or size > EXPORT_BYTES:
        raise ValueError("Output limit exceeded (8 files, 25 MiB)")


def collect(entries, read, *, images=False):
    plan = []
    total = 0
    seen = set()
    for name, path, size in entries:
        if not isinstance(size, int) or size < 0 or Path(name).name != name:
            raise ValueError("Invalid output file")
        if not images and (not EXPORT_NAME.fullmatch(name) or name in seen):
            raise ValueError("Invalid output file")
        seen.add(name)
        total += size
        check_budget(len(plan) + 1, total, images)
        plan.append((name, path, size))
    result = []
    for name, path, size in sorted(plan):
        data = read(path, size)
        if len(data) != size:
            raise ValueError("Output size changed")
        result.append((name, data))
    return result


def local_files(root):
    """Walk by directory descriptor so a live rename cannot redirect the scan."""
    count = total = 0

    def walk(directory, fd, depth):
        nonlocal count, total
        if depth > 32:
            raise ValueError("Workspace limit exceeded")
        with os.scandir(fd) as entries:
            for entry in entries:
                try:
                    info = entry.stat(follow_symlinks=False)
                    count += 1
                    total += info.st_size
                    if count > MAX_ENTRIES or total > MAX_SCRATCH:
                        raise ValueError("Workspace limit exceeded")
                    path = directory / entry.name
                    if stat.S_ISREG(info.st_mode):
                        yield entry.name, path, info.st_size
                    elif directory == root / "output":
                        raise ValueError("Invalid output file")
                    elif stat.S_ISDIR(info.st_mode):
                        child = os.open(entry.name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                        try:
                            yield from walk(path, child, depth + 1)
                        finally:
                            os.close(child)
                except FileNotFoundError:
                    continue  # scratch files can disappear during monitoring

    for directory in (root / "work", root / "output"):
        fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            yield from walk(directory, fd, 0)
        finally:
            os.close(fd)


def local_read(path, size):
    with path.open("rb") as stream:
        return stream.read(size + 1)


def remote_files(files, directory, extensions=None):
    for entry in files.list(directory):
        name = entry.name
        kind = getattr(entry.type, "value", entry.type)
        if extensions and (name.startswith(".") or Path(name).suffix.lower() not in extensions):
            continue
        if kind != "file" or entry.path != f"{directory}/{name}" or getattr(entry, "symlink_target", None):
            raise ValueError("Invalid output file")
        yield name, entry.path, entry.size


def remote_read(files, path, size):
    data = bytearray()
    with files.read(path, format="stream", request_timeout=10) as stream:
        for chunk in stream:
            if len(data) + len(chunk) > size:
                raise ValueError("Output size changed")
            data.extend(chunk)
    return bytes(data)
