"""Remote Python execution adapter backed by E2B Firecracker microVMs."""
import hashlib
import json
from pathlib import Path
import re

from app.core.config import settings

_REMOTE_ROOT = "/tmp/aryama"
_REMOTE_WORK = f"{_REMOTE_ROOT}/work"
_REMOTE_INPUT = f"{_REMOTE_ROOT}/input"
_REMOTE_OUTPUT = f"{_REMOTE_ROOT}/output"
_EXPORT_NAME_RE = re.compile(r"[\w -][\w .-]{0,119}")


def _truncate_output(text: str, limit: int, label: str) -> str:
    raw = (text or "").encode("utf-8", errors="replace")
    if len(raw) <= limit:
        return raw.decode("utf-8", errors="replace").strip()
    clipped = raw[:limit].decode("utf-8", errors="replace").strip()
    return f"{clipped}\n... [{label} truncated: exceeded 100KB limit]"


def _valid_image(data: bytes, extension: str, signatures: dict[str, bytes]) -> bool:
    if extension == ".svg":
        return b"<svg" in data[:512].lower()
    signature = signatures.get(extension)
    if not signature or not data.startswith(signature):
        return False
    if extension == ".webp":
        return len(data) >= 12 and data[8:12] == b"WEBP"
    return True


def _entry_name(entry) -> str:
    return getattr(entry, "name", None) or Path(getattr(entry, "path", "")).name


def _entry_path(entry, fallback_dir: str) -> str:
    path = getattr(entry, "path", None)
    return path if path else f"{fallback_dir}/{_entry_name(entry)}"


def _entry_is_dir(entry) -> bool:
    entry_type = str(getattr(entry, "type", "")).lower()
    return bool(getattr(entry, "is_dir", False) or "dir" in entry_type)


def _collect_e2b_images(
    sandbox,
    prefix: str,
    private,
    *,
    image_limit: int,
    image_bytes_limit: int,
    signatures: dict[str, bytes],
) -> list[str]:
    images: list[str] = []
    seen: set[bytes] = set()
    remaining_bytes = image_bytes_limit
    allowed_exts = {*signatures, ".svg"}

    for directory in (_REMOTE_WORK, f"{_REMOTE_WORK}/_auto_plots"):
        try:
            entries = sorted(sandbox.files.list(directory), key=_entry_name)
        except Exception:
            continue
        for entry in entries:
            if _entry_is_dir(entry):
                continue
            filename = _entry_name(entry)
            extension = Path(filename).suffix.lower()
            if filename.startswith(".") or extension not in allowed_exts:
                continue
            data = bytes(sandbox.files.read(_entry_path(entry, directory), format="bytes"))
            if not 0 < len(data) <= remaining_bytes or not _valid_image(data, extension, signatures):
                continue
            digest = hashlib.sha256(data).digest()
            if digest in seen:
                continue
            seen.add(digest)
            remaining_bytes -= len(data)
            stem = re.sub(r"[^a-zA-Z0-9_.-]+", "_", Path(filename).stem)[:100]
            name = f"{prefix}_{len(private) if private is not None else len(images)}_{stem}{extension}"
            if private is not None:
                if len(private) < 8 and sum(map(len, private.values())) + len(data) <= 25 * 1024 * 1024:
                    private[name] = data
                continue
            settings.PLOTS_DIR.mkdir(parents=True, exist_ok=True)
            (settings.PLOTS_DIR / name).write_bytes(data)
            images.append(f"/media/plots/{name}")
            if len(images) == image_limit:
                return sorted(images)
    return sorted(images)


def execute_in_e2b(
    code: str,
    *,
    staged=(),
    responses=(),
    exports=None,
    prefix: str,
    runner_path: Path,
    timeout_seconds: int,
    output_limit: int,
    image_limit: int,
    image_bytes_limit: int,
    image_signatures: dict[str, bytes],
) -> dict:
    result = {"stdout": "", "stderr": "", "exit_code": -1, "images": []}
    try:
        from e2b import Sandbox
    except ImportError:
        result["error"] = "E2B Python sandbox requires the 'e2b' package."
        return result

    sandbox = None
    try:
        sandbox = Sandbox.create(
            template=settings.E2B_TEMPLATE,
            api_key=settings.E2B_API_KEY.get_secret_value(),
            timeout=settings.E2B_TIMEOUT_SECONDS,
        )
        sandbox.commands.run(
            f"mkdir -p {_REMOTE_WORK} {_REMOTE_INPUT} {_REMOTE_OUTPUT} && ln -sfn {_REMOTE_OUTPUT} {_REMOTE_ROOT}/workspace"
        )
        index = []
        for i, (key, name, data) in enumerate(staged):
            filename = f"{i}" + Path(name).suffix[:16]
            remote_file = f"{_REMOTE_INPUT}/{filename}"
            sandbox.files.write(remote_file, data)
            index.append({"id": key, "name": name, "path": remote_file})
        sandbox.files.write(f"{_REMOTE_INPUT}/index.json", json.dumps(index))
        sandbox.files.write(f"{_REMOTE_INPUT}/results.json", json.dumps(responses))
        sandbox.files.write(f"{_REMOTE_WORK}/script.py", code)
        sandbox.files.write(f"{_REMOTE_WORK}/_runner.py", runner_path.read_text(encoding="utf-8"))
        sandbox.files.write(f"{_REMOTE_WORK}/aryama.py", runner_path.with_name("aryama.py").read_text(encoding="utf-8"))

        envs = {
            "MPLCONFIGDIR": f"{_REMOTE_WORK}/.mpl_config",
            "OPENBLAS_NUM_THREADS": "1",
            "PLOT_PREFIX": prefix,
            "CODE_EXEC_MEMORY_LIMIT_MB": str(settings.CODE_EXEC_MEMORY_LIMIT_MB),
            "ARYAMA_INPUT_DIR": _REMOTE_INPUT,
            "ARYAMA_OUTPUT_DIR": _REMOTE_OUTPUT,
            "PYTHONPATH": _REMOTE_WORK,
        }
        try:
            cmd = sandbox.commands.run(
                f"python3 {_REMOTE_WORK}/_runner.py",
                cwd=_REMOTE_WORK,
                envs=envs,
                timeout=timeout_seconds,
            )
            exit_code = int(getattr(cmd, "exit_code", 0))
            stdout = getattr(cmd, "stdout", "")
            stderr = getattr(cmd, "stderr", "")
        except Exception as exc:
            if hasattr(exc, "exit_code"):
                exit_code = int(exc.exit_code)
                stdout = getattr(exc, "stdout", "")
                stderr = getattr(exc, "stderr", "")
            elif "timeout" in type(exc).__name__.lower() or "timed out" in str(exc).lower():
                result["error"] = f"Execution timed out (exceeded {timeout_seconds} seconds cap)."
                return result
            else:
                raise

        result["stdout"] = _truncate_output(stdout, output_limit, "Output")
        result["stderr"] = _truncate_output(stderr, output_limit, "Stderr")
        result["exit_code"] = exit_code

        if exports is not None and exit_code == 0:
            remaining = 25 * 1024 * 1024
            for entry in sorted(sandbox.files.list(_REMOTE_OUTPUT), key=_entry_name):
                if _entry_is_dir(entry):
                    continue
                name = _entry_name(entry)
                if not _EXPORT_NAME_RE.fullmatch(name):
                    raise ValueError("Invalid output file")
                data = bytes(sandbox.files.read(_entry_path(entry, _REMOTE_OUTPUT), format="bytes"))
                remaining -= len(data)
                if remaining < 0 or len(exports) >= 8:
                    raise ValueError("Output limit exceeded (8 files, 25 MiB)")
                exports[name] = data

        private_plots = exports if (exports is not None and (staged or responses or settings.STORAGE_DRIVER == "s3")) else None
        if (not (staged or responses) and private_plots is None) or (exports is not None and exit_code == 0):
            result["images"] = _collect_e2b_images(
                sandbox,
                prefix,
                private_plots,
                image_limit=image_limit,
                image_bytes_limit=image_bytes_limit,
                signatures=image_signatures,
            )

        if exit_code != 0:
            result["error"] = result["stderr"] or f"Process exited with code {exit_code}"
    except ValueError as exc:
        result["error"] = str(exc)
    except Exception:
        result["error"] = "E2B Python sandbox execution failed."
    finally:
        if sandbox is not None:
            try:
                sandbox.kill()
            except Exception:
                pass
    return result
