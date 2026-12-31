"""Shared Python sandbox orchestration, staging, output limits, and plot handling."""
import hashlib
import json
from pathlib import Path
import re
import signal
import uuid

from pydantic import BaseModel, Field

from app.core.config import BASE_DIR, settings
from app.orchestrator.registry import tool_registry
from app.tools.sandbox_backends import SandboxRequest, get_sandbox_driver

RUNNER = BASE_DIR / "sandbox/python/runner.py"
TIMEOUT_SECONDS = 14
OUTPUT_LIMIT = 100_000
IMAGE_LIMIT = 20
IMAGE_BYTES_LIMIT = 50 * 1024 * 1024
IMAGE_SIGNATURES = {
    ".png": b"\x89PNG\r\n\x1a\n",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff",
    ".gif": b"GIF8",
    ".webp": b"RIFF",
}
_IMAGE_EXTENSIONS = frozenset({*IMAGE_SIGNATURES, ".svg"})
_EXPORT_NAME_RE = re.compile(r"[\w -][\w .-]{0,119}")
_EXPORT_LIMIT = 8
_EXPORT_BYTES_LIMIT = 25 * 1024 * 1024


class CodeExecutionInput(BaseModel):
    code: str = Field(default="", description="Script or empty for SDK discovery.")
    files: list[str] = Field(default_factory=list, max_length=8, description="Attachment IDs to stage read-only.")
    requests_json: str = Field(default="[]", max_length=8000, description="JSON array of up to four authorized reads {tool,args}, staged before execution.")
    discover: str = Field(default="", description="SDK operation name for detailed arguments.")


def _truncate_output(raw: bytes | str, limit: int, label: str) -> str:
    data = raw.encode("utf-8", errors="replace") if isinstance(raw, str) else raw
    value = data[:limit].decode("utf-8", errors="replace").strip()
    if len(data) > limit:
        value += f"\n... [{label} truncated: exceeded 100KB limit]"
    return value


def _valid_image(data: bytes, extension: str) -> bool:
    if extension == ".svg":
        return b"<svg" in data[:512].lower()
    signature = IMAGE_SIGNATURES.get(extension)
    if not signature or not data.startswith(signature):
        return False
    if extension == ".webp":
        return len(data) >= 12 and data[8:12] == b"WEBP"
    return True


def _store_exports(raw_exports: list[tuple[str, bytes]], exports: dict[str, bytes]) -> None:
    remaining = _EXPORT_BYTES_LIMIT
    for name, data in raw_exports:
        if not _EXPORT_NAME_RE.fullmatch(name):
            raise ValueError("Invalid output file")
        remaining -= len(data)
        if remaining < 0 or len(exports) >= _EXPORT_LIMIT:
            raise ValueError("Output limit exceeded (8 files, 25 MiB)")
        exports[name] = data


def _persist_images(raw_images: list[tuple[str, bytes]], prefix: str, private: dict[str, bytes] | None) -> list[str]:
    images: list[str] = []
    seen: set[bytes] = set()
    remaining_bytes = IMAGE_BYTES_LIMIT
    for filename, data in raw_images:
        extension = Path(filename).suffix.lower()
        if filename.startswith(".") or extension not in _IMAGE_EXTENSIONS:
            continue
        if not 0 < len(data) <= remaining_bytes or not _valid_image(data, extension):
            continue
        digest = hashlib.sha256(data).digest()
        if digest in seen:
            continue
        seen.add(digest)
        remaining_bytes -= len(data)
        stem = re.sub(r"[^a-zA-Z0-9_.-]+", "_", Path(filename).stem)[:100]
        name = f"{prefix}_{len(private) if private is not None else len(images)}_{stem}{extension}"
        if private is not None:
            if len(private) < _EXPORT_LIMIT and sum(map(len, private.values())) + len(data) <= _EXPORT_BYTES_LIMIT:
                private[name] = data
            continue
        settings.PLOTS_DIR.mkdir(parents=True, exist_ok=True)
        (settings.PLOTS_DIR / name).write_bytes(data)
        images.append(f"/media/plots/{name}")
        if len(images) == IMAGE_LIMIT:
            return sorted(images)
    return sorted(images)


def _format_exit_error(exit_code: int, stderr: str) -> str:
    return {
        -signal.SIGXCPU: "Execution timed out: CPU time limit exceeded (10s cap).",
        -signal.SIGKILL: "Execution terminated: Process killed.",
        -signal.SIGSEGV: "Execution terminated: Segmentation fault.",
        -signal.SIGXFSZ: "Execution terminated: Maximum file size write limit exceeded (50MB cap).",
    }.get(exit_code, stderr or f"Process exited with code {exit_code}")


@tool_registry.register(
    name="execute_python_code",
    description="Python sandbox. Empty code lists staged and runtime reads. Use aryama.call(tool, **args) for runtime reads. Stage files by ID. import aryama; aryama.path(name), aryama.output(name), aryama.result(index). No direct network.",
    parameters_model=CodeExecutionInput,
    is_safe=False,
    timeout_seconds=15.0,
)
def execute_python_code(code: str, *, staged=(), responses=(), exports=None, channel=None) -> dict:
    prefix = f"plot_{uuid.uuid4().hex}"
    result = {"stdout": "", "stderr": "", "exit_code": -1, "images": []}
    try:
        driver = get_sandbox_driver(settings.CODE_EXEC_BACKEND)
        input_files: dict[str, bytes] = {}
        index = []
        for i, (key, name, data) in enumerate(staged):
            filename = f"{i}" + Path(name).suffix[:16]
            input_files[filename] = data
            index.append({"id": key, "name": name, "path": f"{driver.input_dir}/{filename}"})
        input_files["index.json"] = json.dumps(index).encode("utf-8")
        input_files["results.json"] = json.dumps(responses).encode("utf-8")

        work_files = {
            "script.py": code.encode("utf-8"),
            "_runner.py": RUNNER.read_bytes(),
            "aryama.py": RUNNER.with_name("aryama.py").read_bytes(),
        }

        private_plots = exports if (exports is not None and (staged or responses or channel is not None or settings.STORAGE_DRIVER == "s3")) else None
        collect_images_on_error = not (staged or responses) and private_plots is None
        collect_images = collect_images_on_error or exports is not None
        if private_plots is None and collect_images:
            settings.PLOTS_DIR.mkdir(parents=True, exist_ok=True)

        execution = driver.run(SandboxRequest(
            input_files=input_files,
            work_files=work_files,
            prefix=prefix,
            channel=channel,
            timeout_seconds=TIMEOUT_SECONDS,
            output_limit=OUTPUT_LIMIT,
            collect_exports=exports is not None,
            collect_images=collect_images,
            collect_images_on_error=collect_images_on_error,
            image_extensions=_IMAGE_EXTENSIONS,
        ))
        result["stdout"] = _truncate_output(execution.stdout, OUTPUT_LIMIT, "Output")
        result["stderr"] = _truncate_output(execution.stderr, OUTPUT_LIMIT, "Stderr")
        result["exit_code"] = execution.exit_code

        if execution.error:
            result["error"] = execution.error
            return result

        if exports is not None and execution.exit_code == 0:
            _store_exports(execution.raw_exports, exports)
        if collect_images_on_error or (exports is not None and execution.exit_code == 0):
            result["images"] = _persist_images(execution.raw_images, prefix, private_plots)
        if execution.exit_code != 0:
            result["error"] = _format_exit_error(execution.exit_code, result["stderr"])
    except ValueError as exc:
        result["error"] = str(exc)
    return result
