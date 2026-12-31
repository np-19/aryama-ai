"""Pluggable Python sandbox drivers (local Bubblewrap, Vercel Sandbox microVMs, and custom SDKs)."""
from concurrent.futures import Future, ThreadPoolExecutor, wait as wait_futures
from dataclasses import dataclass, field
import logging
import os
from pathlib import Path
import selectors
import site
import socket
import subprocess
import sys
import tempfile
from threading import Lock
import time
from typing import Protocol

from app.core.config import BASE_DIR, settings
from app.tools import sandbox_outputs as outputs_policy
from app.tools.sandbox_control import ExecutionControl
from app.tools.vercel_reads import run_command as run_vercel_command

logger = logging.getLogger(__name__)
_ARYAMA_HELPER = BASE_DIR / "sandbox/python/aryama.py"
_DESTROY_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="vercel-destroy")
_PENDING_DESTROYS: set[Future] = set()
_PENDING_LOCK = Lock()


def _destroy_control(control: ExecutionControl) -> None:
    try:
        control.cancel()
    except Exception:
        logger.warning("Vercel sandbox destruction failed. Execution time limit remains active.")


def _schedule_destroy(control: ExecutionControl) -> None:
    if control.cancelled:
        return
    try:
        future = _DESTROY_POOL.submit(_destroy_control, control)
    except RuntimeError:
        _destroy_control(control)
        return
    with _PENDING_LOCK:
        _PENDING_DESTROYS.add(future)
    future.add_done_callback(lambda done: _discard_pending_destroy(done))


def _discard_pending_destroy(future: Future) -> None:
    with _PENDING_LOCK:
        _PENDING_DESTROYS.discard(future)


def wait_for_sandbox_cleanup(timeout: float = 5.0) -> None:
    """Wait for any background Vercel Sandbox destruction tasks to finish."""
    with _PENDING_LOCK:
        pending = list(_PENDING_DESTROYS)
    if pending:
        wait_futures(pending, timeout=timeout)


@dataclass(frozen=True)
class SandboxRequest:
    input_files: dict[str, bytes]
    work_files: dict[str, bytes]
    prefix: str
    timeout_seconds: int
    output_limit: int
    collect_exports: bool
    collect_images: bool
    image_extensions: frozenset[str]
    channel: socket.socket | None = None
    control: ExecutionControl | None = None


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


class BwrapSandboxDriver:
    """Local Linux Bubblewrap sandbox driver."""

    input_dir = "/input"
    output_dir = "/output"

    def _command(self, work: Path, prefix: str) -> list[str]:
        command = ["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--die-with-parent", "--new-session"]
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
            "--size", "1048576", "--tmpfs", "/dev", "--dir", "/dev/shm", "--dir", "/proc",
            "--dev-bind", "/dev/null", "/dev/null", "--dev-bind", "/dev/zero", "/dev/zero",
            "--dev-bind", "/dev/urandom", "/dev/urandom",
            "--size", "67108864", "--tmpfs", "/tmp",
            "--bind", str(work), "/work", "--chdir", "/work", "--clearenv",
        ))
        if (work.parent / "input").is_dir():
            command.extend((
                "--ro-bind", str(work.parent / "input"), "/input",
                "--bind", str(work.parent / "output"), "/output",
                "--symlink", "/output", "/workspace",
                "--ro-bind", str(_ARYAMA_HELPER), "/work/aryama.py",
            ))
        if (work.parent / "input" / "office-render").exists():
            if Path("/etc/libreoffice").is_dir():
                command.extend(("--ro-bind", "/etc/libreoffice", "/etc/libreoffice"))
            # LibreOffice locates its runtime via /proc/self/exe. Expose only
            # the fixed executable path, never a host procfs mount.
            for lib in ("lib", "lib64"):
                binary = Path("/usr") / lib / "libreoffice/program/soffice.bin"
                if binary.is_file():
                    command.extend(("--dir", "/proc/self", "--symlink", str(binary), "/proc/self/exe"))
                    break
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

    def _bounded_output(self, process, timeout_seconds: int, output_limit: int, root) -> tuple[bytes, bytes]:
        deadline = time.monotonic() + timeout_seconds
        buffers = {"stdout": bytearray(), "stderr": bytearray()}
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ, "stdout")
            selector.register(process.stderr, selectors.EVENT_READ, "stderr")
            next_scan = time.monotonic() + 0.2
            while selector.get_map() or process.poll() is None:
                if time.monotonic() >= next_scan:
                    for _ in outputs_policy.local_files(root):
                        pass
                    next_scan = time.monotonic() + 0.2
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(process.args, timeout_seconds)
                for key, _ in selector.select(min(remaining, 0.2)):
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
                        if request.control:
                            request.control.attach(process.kill)
                        stdout, stderr = self._bounded_output(
                            process, request.timeout_seconds, request.output_limit, root
                        )
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait()
                    exit_code = process.returncode

                files = list(outputs_policy.local_files(root))
                raw_exports, raw_images = [], []
                if request.collect_exports and exit_code == 0:
                    raw_exports = outputs_policy.collect(
                        (f for f in files if f[1].parent == outputs), outputs_policy.local_read)
                if request.collect_images and exit_code == 0:
                    raw_images = outputs_policy.collect(
                        (f for f in files if f[1].is_relative_to(work)
                         and not any(part.startswith(".") for part in f[1].relative_to(work).parts)
                         and f[1].suffix.lower() in request.image_extensions),
                        outputs_policy.local_read, images=True)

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


class VercelSandboxDriver:
    """Remote isolated microVM driver backed by the Vercel Sandbox Python SDK."""

    _root = "/tmp/aryama"
    _work = "/tmp/aryama/work"
    input_dir = "/tmp/aryama/input"
    output_dir = "/tmp/aryama/output"

    def run(self, request: SandboxRequest) -> SandboxExecution:
        try:
            from vercel.sandbox.sync import NetworkPolicy, SandboxResources, SnapshotSource, create_sandbox
        except ImportError:
            return SandboxExecution(error="Vercel Sandbox requires the 'vercel-sandbox' package.")

        sandbox = None
        control = request.control or ExecutionControl()
        try:
            if control.cancelled:
                return SandboxExecution(error="Execution cancelled.")
            for k, v in (
                ("VERCEL_OIDC_TOKEN", settings.VERCEL_OIDC_TOKEN.get_secret_value().strip()),
                ("VERCEL_TOKEN", settings.VERCEL_TOKEN.get_secret_value().strip()),
                ("VERCEL_TEAM_ID", settings.VERCEL_TEAM_ID.strip()),
                ("VERCEL_PROJECT_ID", settings.VERCEL_PROJECT_ID.strip()),
            ):
                if v and not os.environ.get(k):
                    os.environ[k] = v

            opts: dict[str, object] = {
                "network_policy": NetworkPolicy.deny_all(),
                "resources": SandboxResources(vcpus=2, memory=4096),
                "execution_time_limit": settings.VERCEL_SANDBOX_TIMEOUT_SECONDS,
                "destroy": True,
            }
            if snap := settings.VERCEL_SANDBOX_SNAPSHOT.strip():
                opts["source"] = SnapshotSource(snapshot_id=snap)
            if region := settings.VERCEL_SANDBOX_REGION.strip():
                opts["region"] = region

            sandbox = create_sandbox(**opts)
            control.attach(sandbox.destroy)
            with sandbox.fs.batch() as batch:
                for name, data in request.input_files.items():
                    batch.write_bytes(f"{self.input_dir}/{name}", data)
                for name, data in request.work_files.items():
                    batch.write_bytes(f"{self._work}/{name}", data)

            envs = {
                "MPLCONFIGDIR": f"{self._work}/.mpl_config", "OPENBLAS_NUM_THREADS": "1",
                "PLOT_PREFIX": request.prefix, "CODE_EXEC_MEMORY_LIMIT_MB": str(settings.CODE_EXEC_MEMORY_LIMIT_MB),
                "ARYAMA_INPUT_DIR": self.input_dir, "ARYAMA_OUTPUT_DIR": self.output_dir, "PYTHONPATH": self._work,
            }
            try:
                cmd = run_vercel_command(
                    sandbox, "python3", [f"{self._work}/_runner.py"], request,
                    cwd=self._work, envs=envs, timeout=float(request.timeout_seconds),
                )
                exit_code, stdout, stderr = cmd.exit_code, cmd.stdout, cmd.stderr
            except Exception as exc:
                if "timeout" in type(exc).__name__.lower() or "timed out" in str(exc).lower():
                    return SandboxExecution(error=f"Execution timed out (exceeded {request.timeout_seconds} seconds cap).")
                raise

            raw_exports, raw_images = [], []
            if exit_code == 0 and (request.collect_exports or request.collect_images):
                raw_exports, raw_images = outputs_policy.collect_remote(
                    sandbox,
                    output_dir=self.output_dir,
                    work_dir=self._work,
                    collect_exports=request.collect_exports,
                    collect_images=request.collect_images,
                    image_extensions=request.image_extensions,
                )

            return SandboxExecution(stdout=stdout, stderr=stderr, exit_code=exit_code,
                                    raw_exports=raw_exports, raw_images=raw_images)
        except ValueError as exc:
            if control.cancelled:
                return SandboxExecution(error="Execution cancelled.")
            return SandboxExecution(error=str(exc) or "Invalid sandbox output or output limit exceeded.")
        except Exception:
            logger.exception("Vercel Python sandbox execution failed")
            return SandboxExecution(error="Vercel Python sandbox execution failed.")
        finally:
            if sandbox is not None:
                _schedule_destroy(control)


SANDBOX_DRIVERS: dict[str, SandboxDriver] = {}


def register_sandbox_driver(name: str, driver: SandboxDriver) -> None:
    SANDBOX_DRIVERS[name] = driver


def get_sandbox_driver(name: str) -> SandboxDriver:
    driver = SANDBOX_DRIVERS.get(name)
    if driver is None:
        raise ValueError(f"Unknown sandbox backend: {name}")
    return driver


register_sandbox_driver("bwrap", BwrapSandboxDriver())
register_sandbox_driver("vercel", VercelSandboxDriver())
