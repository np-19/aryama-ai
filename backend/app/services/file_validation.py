"""Magic-byte and file-header validation plus streaming SHA-256 helpers."""

import hashlib
from pathlib import Path

_ZIP_MAGICS = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
_TEXT_EXTENSIONS = frozenset({
    "txt", "md", "csv", "tsv", "json", "py", "ts", "tsx", "js", "jsx", "html", "css", "yml", "yaml",
})


def validate_file_magic(head: bytes, ext: str, filename: str) -> None:
    ext = (ext or "").lower().lstrip(".")
    if not head:
        raise ValueError(f"File '{filename}' is empty.")

    valid = True
    if ext == "pdf":
        valid = head.startswith(b"%PDF-")
    elif ext == "png":
        valid = head.startswith(b"\x89PNG\r\n\x1a\n")
    elif ext in {"jpg", "jpeg"}:
        valid = head.startswith(b"\xff\xd8\xff")
    elif ext == "gif":
        valid = head.startswith((b"GIF87a", b"GIF89a"))
    elif ext == "webp":
        valid = len(head) >= 12 and head.startswith(b"RIFF") and head[8:12] == b"WEBP"
    elif ext in {"docx", "xlsx", "pptx", "zip"}:
        valid = head.startswith(_ZIP_MAGICS)
    elif ext in _TEXT_EXTENSIONS:
        valid = b"\x00" not in head[:8192]

    if not valid:
        raise ValueError(f"File '{filename}' content does not match its .{ext} extension.")


def sha256_path(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while block := fh.read(chunk_size):
            digest.update(block)
    return digest.hexdigest()
