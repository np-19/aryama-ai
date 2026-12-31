"""Pluggable Python sandbox drivers (local Bubblewrap, E2B microVMs, and custom SDKs)."""
from dataclasses import dataclass, field
import os
from pathlib import Path
import selectors
import site
import socket
import stat
import subprocess
import sys
import tempfile
import time
from typing import Protocol

from app.core.config import BASE_DIR, settings
from app.tools.e2b_reads import run_interactive

_ARYAMA_HELPER = BASE_DIR / "sandbox/python/aryama.py"
_MAX_IMAGE_FILE_BYTES = 50 * 1024 * 1024


@dataclass(frozen=True)
class SandboxRequest:
    input_files: dict[str, bytes]
    work_files: dict[str, bytes]
    prefix: str
    timeout_seconds: int
    output_limit: int
    collect_exports: bool
    collect_images: bool
    collect_images_on_error: bool
    image_extensions: frozenset[str]
    channel: socket.socket | None = None


@dataclass
class SandboxExecution:
    stdout: bytes | str = b""
    stderr: bytes | str = b""
    exit_code: int = -1
    raw_exports: list[tuple[str, bytes]] = field(default_factory=list)
    raw_images: list[tuple[str, bytes]] = field(default_factory=list)
    error: str | None = None


class SandboxDriver(Protocol):
    input_dir: str
    output_dir: str

    def run(self, request: SandboxRequest) -> SandboxExecution: ...


def _entry_name(entry) -> str:
    return getattr(entry, "name", None) or Path(getattr(entry, "path", "")).name


def _entry_path(entry, fallback_dir: str) -> str:
    path = getattr(entry, "path", None)
    return path if path else f"{fallback_dir}/{_entry_name(entry)}"


def _entry_is_dir(entry) -> bool:
    entry_type = str(getattr(entry, "type", "")).lower()
    return bool(getattr(entry, "is_dir", False) or "dir" in entry_type)


class BwrapSandboxDriver:
    """Local Linux Bubblewrap sandbox driver."""

    input_dir = "/input"
    output_dir = "/output"

    def _command(self, work: Path, prefix: str) -> list[str]:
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

        if settings.PYTHON_SANDBOX_BIN:
            libraries = sorted(python.parent.parent.glob("lib/python3*/site-packages"))
        else:
            libraries = map(Path, site.getsitepackages())
        library_paths = []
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
            command.extend((
                "--ro-bind", str(work.parent / "input"), "/input",
                "--bind", str(work.parent / "output"), "/output",
                "--symlink", "/output", "/workspace",
                "--ro-bind", str(_ARYAMA_HELPER), "/work/aryama.py",
            ))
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

    def _bounded_output(self, process, timeout_seconds: int, output_limit: int) -> tuple[bytes, bytes]:
        deadline = time.monotonic() + timeout_seconds
        buffers = {"stdout": bytearray(), "stderr": bytearray()}
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ, "stdout")
            selector.register(process.stderr, selectors.EVENT_READ, "stderr")
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(process.args, timeout_seconds)
                for key, _ in selector.select(remaining):
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    buffer = buffers[key.data]
                    buffer.extend(chunk[:output_limit + 1 - len(buffer)])
            process.wait(timeout=max(0, deadline - time.monotonic()))
        return bytes(buffers["stdout"]), bytes(buffers["stderr"])

    def run(self, request: SandboxRequest) -> SandboxExecution:
        try:
            with tempfile.TemporaryDirectory(prefix="aryama-py-") as directory:
                root = Path(directory)
                work = root / "work"
                inputs = root / "input"
                outputs = root / "output"
                work.mkdir()
                inputs.mkdir()
                outputs.mkdir()

                for name, data in request.input_files.items():
                    (inputs / name).write_bytes(data)
                for name, data in request.work_files.items():
                    if name != "aryama.py":
                        (work / name).write_bytes(data)

                with subprocess.Popen(
                    self._command(work, request.prefix),
                    stdin=request.channel if request.channel is not None else subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env={},
                ) as process:
                    try:
                        stdout, stderr = self._bounded_output(
                            process, request.timeout_seconds, request.output_limit
                        )
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait()
                    exit_code = process.returncode

                raw_exports: list[tuple[str, bytes]] = []
                if request.collect_exports and exit_code == 0:
                    for file in sorted(outputs.iterdir(), key=lambda p: p.name):
                        if not stat.S_ISREG(file.lstat().st_mode):
                            raise ValueError("Invalid output file")
                        raw_exports.append((file.name, file.read_bytes()))

                raw_images: list[tuple[str, bytes]] = []
                if request.collect_images and (exit_code == 0 or request.collect_images_on_error):
                    for walk_root, directories, files in os.walk(work):
                        directories[:] = sorted(d for d in directories if not d.startswith("."))
                        for filename in sorted(files):
                            source = Path(walk_root) / filename
                            if filename.startswith(".") or source.suffix.lower() not in request.image_extensions:
                                continue
                            info = source.lstat()
                            if stat.S_ISREG(info.st_mode) and 0 < info.st_size <= _MAX_IMAGE_FILE_BYTES:
                                raw_images.append((filename, source.read_bytes()))

                return SandboxExecution(
                    stdout=stdout,
                    stderr=stderr,
                    exit_code=exit_code,
                    raw_exports=raw_exports,
                    raw_images=raw_images,
                )
        except subprocess.TimeoutExpired:
            return SandboxExecution(error=f"Execution timed out (exceeded {request.timeout_seconds} seconds cap).")
        except OSError:
            return SandboxExecution(error="Python sandbox is unavailable. Check bubblewrap and the Python interpreter.")


class E2BSandboxDriver:
    """Remote Firecracker microVM driver backed by the E2B Python SDK."""

    _root = "/tmp/aryama"
    _work = "/tmp/aryama/work"
    input_dir = "/tmp/aryama/input"
    output_dir = "/tmp/aryama/output"

    def run(self, request: SandboxRequest) -> SandboxExecution:
        try:
            from e2b import Sandbox
        except ImportError:
            return SandboxExecution(error="E2B Python sandbox requires the 'e2b' package.")

        sandbox = None
        try:
            sandbox = Sandbox.create(
                template=settings.E2B_TEMPLATE,
                api_key=settings.E2B_API_KEY.get_secret_value(),
                timeout=settings.E2B_TIMEOUT_SECONDS,
                allow_internet_access=False,
                network={"allow_public_traffic": False},
            )
            sandbox.commands.run(
                f"mkdir -p {self._work} {self.input_dir} {self.output_dir} "
                f"&& ln -sfn {self.output_dir} {self._root}/workspace"
            )
            for name, data in request.input_files.items():
                sandbox.files.write(f"{self.input_dir}/{name}", data)
            for name, data in request.work_files.items():
                sandbox.files.write(f"{self._work}/{name}", data.decode("utf-8"))

            envs = {
                "MPLCONFIGDIR": f"{self._work}/.mpl_config",
                "OPENBLAS_NUM_THREADS": "1",
                "PLOT_PREFIX": request.prefix,
                "CODE_EXEC_MEMORY_LIMIT_MB": str(settings.CODE_EXEC_MEMORY_LIMIT_MB),
                "ARYAMA_INPUT_DIR": self.input_dir,
                "ARYAMA_OUTPUT_DIR": self.output_dir,
                "PYTHONPATH": self._work,
            }
            try:
                command = f"python3 {self._work}/_runner.py"
                options = dict(cwd=self._work, envs=envs, timeout=request.timeout_seconds)
                if request.channel is not None:
                    cmd = run_interactive(sandbox.commands, command, request, **options)
                else:
                    cmd = sandbox.commands.run(command, **options)
                exit_code = int(getattr(cmd, "exit_code", 0))
                stdout = getattr(cmd, "stdout", "")
                stderr = getattr(cmd, "stderr", "")
            except Exception as exc:
                if hasattr(exc, "exit_code"):
                    exit_code = int(exc.exit_code)
                    stdout = getattr(exc, "stdout", "")
                    stderr = getattr(exc, "stderr", "")
                elif "timeout" in type(exc).__name__.lower() or "timed out" in str(exc).lower():
                    return SandboxExecution(
                        error=f"Execution timed out (exceeded {request.timeout_seconds} seconds cap)."
                    )
                else:
                    raise

            raw_exports: list[tuple[str, bytes]] = []
            if request.collect_exports and exit_code == 0:
                for entry in sorted(sandbox.files.list(self.output_dir), key=_entry_name):
                    if _entry_is_dir(entry):
                        continue
                    name = _entry_name(entry)
                    raw_exports.append((name, bytes(sandbox.files.read(_entry_path(entry, self.output_dir), format="bytes"))))

            raw_images: list[tuple[str, bytes]] = []
            if request.collect_images and (exit_code == 0 or request.collect_images_on_error):
                for directory in (self._work, f"{self._work}/_auto_plots"):
                    try:
                        entries = sorted(sandbox.files.list(directory), key=_entry_name)
                    except Exception:
                        continue
                    for entry in entries:
                        if _entry_is_dir(entry):
                            continue
                        filename = _entry_name(entry)
                        if filename.startswith(".") or Path(filename).suffix.lower() not in request.image_extensions:
                            continue
                        data = bytes(sandbox.files.read(_entry_path(entry, directory), format="bytes"))
                        if 0 < len(data) <= _MAX_IMAGE_FILE_BYTES:
                            raw_images.append((filename, data))

            return SandboxExecution(
                stdout=stdout,
                stderr=stderr,
                exit_code=exit_code,
                raw_exports=raw_exports,
                raw_images=raw_images,
            )
        except Exception:
            return SandboxExecution(error="E2B Python sandbox execution failed.")
        finally:
            if sandbox is not None:
                try:
                    sandbox.kill()
                except Exception:
                    pass


SANDBOX_DRIVERS: dict[str, SandboxDriver] = {}


def register_sandbox_driver(name: str, driver: SandboxDriver) -> None:
    SANDBOX_DRIVERS[name] = driver


def get_sandbox_driver(name: str) -> SandboxDriver:
    driver = SANDBOX_DRIVERS.get(name)
    if driver is None:
        raise ValueError(f"Unknown sandbox backend: {name}")
    return driver


register_sandbox_driver("bwrap", BwrapSandboxDriver())
register_sandbox_driver("e2b", E2BSandboxDriver())
