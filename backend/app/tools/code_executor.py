import sys
import subprocess
import uuid
import os
import hashlib
import shutil
import signal
import resource
import tempfile
from typing import Optional, Dict, Any, List
from pydantic import BaseModel, Field
from app.core.config import settings
from app.orchestrator.registry import tool_registry

class CodeExecutionInput(BaseModel):
    code: str = Field(description="Python script.")

VALID_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif"}

def _validate_image_file(filepath: str, ext: str) -> bool:
    """Verifies that an image file has valid magic bytes/headers."""
    try:
        if not os.path.exists(filepath) or os.path.getsize(filepath) == 0:
            return False
        with open(filepath, "rb") as f:
            header = f.read(16)
        if ext == ".png":
            return header.startswith(b"\x89PNG\r\n\x1a\n")
        elif ext in [".jpg", ".jpeg"]:
            return header.startswith(b"\xff\xd8\xff")
        elif ext == ".gif":
            return header.startswith(b"GIF87a") or header.startswith(b"GIF89a")
        elif ext == ".webp":
            return header.startswith(b"RIFF") and b"WEBP" in header
        elif ext == ".svg":
            with open(filepath, "r", encoding="utf-8", errors="ignore") as sf:
                prefix = sf.read(512).lower()
                return "<svg" in prefix
        return False
    except Exception:
        return False

@tool_registry.register(
    name="execute_python_code",
    description="Run Python in a sandbox with pandas, numpy and matplotlib. Returns stdout, stderr and saved plots. No network or shell.",
    parameters_model=CodeExecutionInput,
    is_safe=False,
    timeout_seconds=15.0
)
def execute_python_code(code: str) -> Dict[str, Any]:
    plot_id = str(uuid.uuid4())[:8]
    plots_dir = str(settings.PLOTS_DIR)
    os.makedirs(plots_dir, exist_ok=True)
    plot_prefix = f"plot_{plot_id}"

    # Runner script with try-finally figure export and frame-accurate traceback filtering
    runner_code = f"""import sys
import os

# Safe headless matplotlib setup
os.environ["MPLBACKEND"] = "Agg"
_saved_fig_ids = set()
_sandbox_root = os.path.realpath(os.getcwd())
try:
    import matplotlib
    matplotlib.use("Agg")
    # Crop to the drawing, so plots don't arrive with wide white margins
    # (also for the script's own plt.savefig calls).
    matplotlib.rcParams["savefig.bbox"] = "tight"
    matplotlib.rcParams["savefig.pad_inches"] = 0.08
    from matplotlib.figure import Figure as _MplFigure
    import matplotlib.pyplot as plt
    # Prevent plt.show from discarding figures before auto-export
    plt.show = lambda *args, **kwargs: None
    _orig_savefig = _MplFigure.savefig
    def _tracked_savefig(self, *args, **kwargs):
        res = _orig_savefig(self, *args, **kwargs)
        fname = args[0] if args else kwargs.get("fname")
        if isinstance(fname, (str, os.PathLike)):
            try:
                saved_path = os.path.realpath(os.fspath(fname))
                if (
                    saved_path == _sandbox_root
                    or saved_path.startswith(_sandbox_root + os.sep)
                ) and os.path.isfile(saved_path):
                    _saved_fig_ids.add(id(self))
            except Exception:
                pass
        return res
    _MplFigure.savefig = _tracked_savefig
except ImportError:
    plt = None

try:
    import pandas as pd
except ImportError:
    pass

try:
    import numpy as np
except ImportError:
    pass

exit_code = 0
try:
    with open("script.py", "r", encoding="utf-8") as f:
        src = f.read()
    compiled = compile(src, "script.py", "exec")
    globs = {{
        "__name__": "__main__",
        "__file__": "script.py",
        "__doc__": None,
    }}
    exec(compiled, globs)
except SystemExit as se:
    exit_code = se.code if isinstance(se.code, int) else (0 if se.code is None else 1)
except SyntaxError as e:
    import traceback
    for line in traceback.format_exception_only(type(e), e):
        sys.stderr.write(line)
    exit_code = 1
except Exception:
    import traceback
    exc_type, exc_val, exc_tb = sys.exc_info()
    tb_list = traceback.extract_tb(exc_tb)
    user_tb = [f for f in tb_list if f.filename == "script.py"]
    print("Traceback (most recent call last):", file=sys.stderr)
    for line in traceback.format_list(user_tb):
        sys.stderr.write(line)
    for line in traceback.format_exception_only(exc_type, exc_val):
        sys.stderr.write(line)
    exit_code = 1
finally:
    if plt is not None:
        try:
            unsaved_figs = [
                plt.figure(num)
                for num in plt.get_fignums()
                if id(plt.figure(num)) not in _saved_fig_ids
            ]
            if unsaved_figs:
                for idx, fig in enumerate(unsaved_figs):
                    suffix = f"_{{idx}}" if len(unsaved_figs) > 1 else ""
                    out_path = os.path.join(r"{plots_dir}", f"{plot_prefix}{{suffix}}.png")
                    fig.savefig(out_path, bbox_inches="tight", dpi=150)
            plt.close("all")
        except Exception:
            pass

sys.exit(exit_code)
"""

    # Subprocess runner with resource limit hook
    def set_resource_limits():
        try:
            # 10s max CPU time (with 12s hard cap)
            resource.setrlimit(resource.RLIMIT_CPU, (10, 12))
            # 50MB max file size write limit
            max_fsize = 50 * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_FSIZE, (max_fsize, max_fsize))
            # 4GB virtual address space for glibc arenas and numpy/pandas data allocations
            max_as = max(4096, settings.CODE_EXEC_MEMORY_LIMIT_MB) * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_AS, (max_as, max_as))
        except Exception:
            pass

    try:
        with tempfile.TemporaryDirectory() as sandbox_dir:
            script_file = os.path.join(sandbox_dir, "script.py")
            with open(script_file, "w", encoding="utf-8") as f:
                f.write(code)

            runner_file = os.path.join(sandbox_dir, "_runner.py")
            with open(runner_file, "w", encoding="utf-8") as f:
                f.write(runner_code)

            initial_files = set(os.listdir(sandbox_dir))

            # Strictly scrubbed environment: NEVER pass host API keys, DB urls, or JWT secrets
            clean_env = {
                "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                "LANG": "en_US.UTF-8",
                "LC_ALL": "en_US.UTF-8",
                "MPLBACKEND": "Agg",
                "MPLCONFIGDIR": os.path.join(sandbox_dir, ".mpl_config"),
                "PYTHONPATH": "",
                "HOME": sandbox_dir
            }

            proc = subprocess.run(
                [sys.executable, runner_file],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                timeout=14.0,
                cwd=sandbox_dir,
                env=clean_env,
                preexec_fn=set_resource_limits
            )

            stdout = proc.stdout
            stderr = proc.stderr
            returncode = proc.returncode

            # Determine human-readable signal explanation if terminated
            error_msg = None
            if returncode < 0:
                sig = -returncode
                if sig == signal.SIGXCPU:
                    error_msg = "Execution timed out: CPU time limit exceeded (10s cap)."
                elif sig == signal.SIGKILL:
                    error_msg = "Execution terminated: Process killed (out of memory or killed by OS)."
                elif sig == signal.SIGSEGV:
                    error_msg = "Execution terminated: Segmentation fault (memory access violation)."
                elif sig == signal.SIGXFSZ:
                    error_msg = "Execution terminated: Maximum file size write limit exceeded (50MB cap)."
                else:
                    error_msg = f"Execution terminated by signal {sig}."
            elif returncode != 0:
                error_msg = stderr.strip() or f"Process exited with code {returncode}"

            # Collect and validate all generated images (deduplicated by content hash)
            generated_images: List[str] = []
            seen_hashes: set[str] = set()

            def _file_sha256(path: str) -> str:
                h = hashlib.sha256()
                with open(path, "rb") as fp:
                    for chunk in iter(lambda: fp.read(65536), b""):
                        h.update(chunk)
                return h.hexdigest()

            # 1. From runner auto-exports in plots_dir
            for f in sorted(os.listdir(plots_dir)):
                if f.startswith(plot_prefix) and f.endswith(".png"):
                    fp = os.path.join(plots_dir, f)
                    if _validate_image_file(fp, ".png"):
                        digest = _file_sha256(fp)
                        if digest not in seen_hashes:
                            seen_hashes.add(digest)
                            generated_images.append(f"/media/plots/{f}")

            # 2. From files saved in sandbox_dir directly by user script (plt.savefig, PIL.save, etc.)
            for root, dirs, files in os.walk(sandbox_dir):
                dirs[:] = sorted(d for d in dirs if not d.startswith("."))
                for nf in sorted(files):
                    if root == sandbox_dir and nf in initial_files:
                        continue
                    ext = os.path.splitext(nf)[1].lower()
                    if ext in VALID_IMAGE_EXTENSIONS:
                        src_path = os.path.join(root, nf)
                        if _validate_image_file(src_path, ext):
                            digest = _file_sha256(src_path)
                            if digest in seen_hashes:
                                continue
                            seen_hashes.add(digest)
                            rel = os.path.relpath(src_path, sandbox_dir).replace(os.sep, "_")
                            dst_name = f"{plot_prefix}_{rel}"
                            dst_path = os.path.join(plots_dir, dst_name)
                            shutil.copy2(src_path, dst_path)
                            generated_images.append(f"/media/plots/{dst_name}")

            # Prevent memory explosion from huge stdout/stderr output
            MAX_OUTPUT_LEN = 100_000
            cleaned_stdout = stdout[:MAX_OUTPUT_LEN].strip()
            if len(stdout) > MAX_OUTPUT_LEN:
                cleaned_stdout += "\n... [Output truncated: exceeded 100KB limit]"

            cleaned_stderr = stderr[:MAX_OUTPUT_LEN].strip()
            if len(stderr) > MAX_OUTPUT_LEN:
                cleaned_stderr += "\n... [Stderr truncated: exceeded 100KB limit]"

            result: Dict[str, Any] = {
                "stdout": cleaned_stdout,
                "stderr": cleaned_stderr,
                "exit_code": returncode,
                "images": sorted(list(dict.fromkeys(generated_images)))
            }
            if error_msg:
                result["error"] = error_msg

            return result

    except subprocess.TimeoutExpired:
        return {
            "error": "Execution timed out (exceeded 14 seconds cap).",
            "exit_code": -1,
            "stdout": "",
            "stderr": "",
            "images": []
        }
    except Exception as e:
        return {
            "error": f"Subprocess runner error: {str(e)}",
            "exit_code": -1,
            "stdout": "",
            "stderr": "",
            "images": []
        }
