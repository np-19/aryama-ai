import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import site
import stat
import subprocess
import sys
import tempfile
import time
import uuid

from pydantic import BaseModel, Field

from app.core.config import BASE_DIR, settings
from app.orchestrator.registry import tool_registry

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


class CodeExecutionInput(BaseModel):
    code: str = Field(default="", description="Script or empty for SDK discovery.")
    files: list[str] = Field(default_factory=list, max_length=8, description="Attachment IDs to stage read-only.")
    requests_json: str = Field(default="[]", max_length=8000, description="JSON array of up to four authorized reads {tool,args}, staged before execution.")
    discover: str = Field(default="", description="SDK operation name for detailed arguments.")


def _sandbox_command(work: Path, prefix: str) -> list[str]:
    command = ["/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session"]
    for path in ("/usr", "/lib", "/lib64", "/bin", "/etc/fonts", "/etc/ld.so.cache"):
        if Path(path).exists():
            command.extend(("--ro-bind", path, path))

    python = Path(settings.PYTHON_SANDBOX_BIN or sys.executable).absolute()
    interpreter = python.resolve(strict=True)
    python_root = interpreter.parent.parent
    if not interpreter.is_relative_to("/usr"):
        command.extend(("--ro-bind", str(python_root), "/opt/python"))
        interpreter = Path("/opt/python") / interpreter.relative_to(python_root)

    library_paths = []
    if settings.PYTHON_SANDBOX_BIN:
        libraries = sorted(python.parent.parent.glob("lib/python3*/site-packages"))
    else:
        libraries = map(Path, site.getsitepackages())
    for index, library in enumerate(libraries):
        if library.is_dir():
            target = f"/opt/site-packages-{index}"
            command.extend(("--ro-bind", str(library), target))
            library_paths.append(target)

    command.extend((
        "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
        "--bind", str(work), "/work", "--chdir", "/work", "--clearenv",
    ))
    if (work.parent / "input").is_dir():
        command.extend(("--ro-bind", str(work.parent / "input"), "/input",
                        "--bind", str(work.parent / "output"), "/output",
                        "--symlink", "/output", "/workspace",
                        "--ro-bind", str(RUNNER.with_name("aryama.py")), "/work/aryama.py"))
    for key, value in {
        "PATH": "/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "HOME": "/work",
        "MPLCONFIGDIR": "/work/.mpl_config",
        "OPENBLAS_NUM_THREADS": "1",
        "PLOT_PREFIX": prefix,
        "CODE_EXEC_MEMORY_LIMIT_MB": str(settings.CODE_EXEC_MEMORY_LIMIT_MB),
        "PYTHONPATH": ":".join(library_paths),
    }.items():
        command.extend(("--setenv", key, value))
    return [*command, str(interpreter), "/work/_runner.py"]


def _bounded_output(process):
    deadline = time.monotonic() + TIMEOUT_SECONDS
    buffers = {"Output": bytearray(), "Stderr": bytearray()}
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ, "Output")
        selector.register(process.stderr, selectors.EVENT_READ, "Stderr")
        while selector.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(process.args, TIMEOUT_SECONDS)
            for key, _ in selector.select(remaining):
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                    continue
                buffer = buffers[key.data]
                buffer.extend(chunk[:OUTPUT_LIMIT + 1 - len(buffer)])
        process.wait(timeout=max(0, deadline - time.monotonic()))

    output = []
    for label, buffer in buffers.items():
        value = buffer[:OUTPUT_LIMIT].decode("utf-8", errors="replace").strip()
        if len(buffer) > OUTPUT_LIMIT:
            value += f"\n... [{label} truncated: exceeded 100KB limit]"
        output.append(value)
    return output


def _collect_images(work: Path, prefix: str, private=None) -> list[str]:
    images = []
    seen = set()
    remaining_bytes = IMAGE_BYTES_LIMIT
    for root, directories, files in os.walk(work):
        directories[:] = sorted(name for name in directories if not name.startswith("."))
        for filename in sorted(files):
            source = Path(root) / filename
            extension = source.suffix.lower()
            if filename.startswith(".") or extension not in {*IMAGE_SIGNATURES, ".svg"}:
                continue
            info = source.lstat()
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= remaining_bytes:
                continue
            with source.open("rb") as handle:
                header = handle.read(512)
                if extension == ".svg":
                    valid = b"<svg" in header.lower()
                else:
                    valid = header.startswith(IMAGE_SIGNATURES[extension])
                    if extension == ".webp":
                        valid = valid and header[8:12] == b"WEBP"
                if not valid:
                    continue
                handle.seek(0)
                digest = hashlib.file_digest(handle, "sha256").digest()
            if digest in seen:
                continue
            seen.add(digest)
            remaining_bytes -= info.st_size
            stem = re.sub(r"[^a-zA-Z0-9_.-]+", "_", source.stem)[:100]
            name = f"{prefix}_{len(private) if private is not None else len(images)}_{stem}{extension}"
            if private is not None:
                if len(private) < 8 and sum(map(len, private.values())) + info.st_size <= 25 * 1024 * 1024:
                    private[name] = source.read_bytes()
                continue
            shutil.copyfile(source, settings.PLOTS_DIR / name)
            images.append(f"/media/plots/{name}")
            if len(images) == IMAGE_LIMIT:
                return sorted(images)
    return sorted(images)


@tool_registry.register(
    name="execute_python_code",
    description="Python sandbox. Empty code discovers SDK. Stage files by ID. import aryama; aryama.path(name), aryama.output(name), aryama.result(index). No direct network.",
    parameters_model=CodeExecutionInput,
    is_safe=False,
    timeout_seconds=15.0,
)
def execute_python_code(code: str, *, staged=(), responses=(), exports=None) -> dict:
    prefix = f"plot_{uuid.uuid4().hex}"
    if settings.CODE_EXEC_BACKEND == "e2b":
        from app.tools.e2b_sandbox import execute_in_e2b

        return execute_in_e2b(
            code,
            staged=staged,
            responses=responses,
            exports=exports,
            prefix=prefix,
            runner_path=RUNNER,
            timeout_seconds=TIMEOUT_SECONDS,
            output_limit=OUTPUT_LIMIT,
            image_limit=IMAGE_LIMIT,
            image_bytes_limit=IMAGE_BYTES_LIMIT,
            image_signatures=IMAGE_SIGNATURES,
        )
    result = {"stdout": "", "stderr": "", "exit_code": -1, "images": []}
    try:
        settings.PLOTS_DIR.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="aryama-py-") as directory:
            root = Path(directory)
            work = root / "work"
            work.mkdir()
            inputs = root / "input"
            outputs = root / "output"
            inputs.mkdir()
            outputs.mkdir()
            index = []
            for i, (key, name, data) in enumerate(staged):
                filename = f"{i}" + Path(name).suffix[:16]
                (inputs / filename).write_bytes(data)
                index.append({"id": key, "name": name, "path": "/input/" + filename})
            (inputs / "index.json").write_text(json.dumps(index))
            (inputs / "results.json").write_text(json.dumps(responses))

            (work / "script.py").write_text(code, encoding="utf-8")
            shutil.copyfile(RUNNER, work / "_runner.py")
            with subprocess.Popen(
                _sandbox_command(work, prefix), stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={},
            ) as process:
                try:
                    result["stdout"], result["stderr"] = _bounded_output(process)
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait()
                result["exit_code"] = process.returncode

            if exports is not None and process.returncode == 0:
                remaining = 25 * 1024 * 1024
                for file in outputs.iterdir():
                    info = file.lstat()
                    if not stat.S_ISREG(info.st_mode) or not re.fullmatch(r"[\w -][\w .-]{0,119}", file.name):
                        raise ValueError("Invalid output file")
                    remaining -= info.st_size
                    if remaining < 0 or len(exports) >= 8:
                        raise ValueError("Output limit exceeded (8 files, 25 MiB)")
                    exports[file.name] = file.read_bytes()
            private_plots = exports if (exports is not None and (staged or responses or settings.STORAGE_DRIVER == "s3")) else None
            if (not (staged or responses) and private_plots is None) or (exports is not None and process.returncode == 0):
                result["images"] = _collect_images(work, prefix, private_plots)
            if process.returncode != 0:
                result["error"] = {
                    -signal.SIGXCPU: "Execution timed out: CPU time limit exceeded (10s cap).",
                    -signal.SIGKILL: "Execution terminated: Process killed.",
                    -signal.SIGSEGV: "Execution terminated: Segmentation fault.",
                    -signal.SIGXFSZ: "Execution terminated: Maximum file size write limit exceeded (50MB cap).",
                }.get(process.returncode, result["stderr"] or f"Process exited with code {process.returncode}")
    except subprocess.TimeoutExpired:
        result["error"] = f"Execution timed out (exceeded {TIMEOUT_SECONDS} seconds cap)."
    except OSError:
        result["error"] = "Python sandbox is unavailable. Check bubblewrap and the Python interpreter."
    return result
