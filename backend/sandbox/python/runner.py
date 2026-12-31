from importlib.abc import MetaPathFinder
from importlib.machinery import PathFinder
import os
import resource
import stat
import sys
import traceback

# Keep standard input at EOF for scripts and libraries. The channel is private to
# this interpreter and is not inherited by programs it launches.
if os.environ.get("ARYAMA_STREAM_READS") == "1" or (
    "ARYAMA_INPUT_DIR" not in os.environ and stat.S_ISSOCK(os.fstat(0).st_mode)
):
    os.environ["ARYAMA_READ_FD"] = str(os.dup(0))
    with open(os.devnull, "rb") as empty:
        os.dup2(empty.fileno(), 0)

if _out_dir := os.environ.get("ARYAMA_OUTPUT_DIR"):
    _work_dir = os.path.realpath(os.getcwd())
    for _d in (_out_dir, os.path.join(_work_dir, "_auto_plots"), os.environ.get("MPLCONFIGDIR")):
        if _d:
            os.makedirs(_d, exist_ok=True)
    _ws_link = os.path.join(os.path.dirname(_work_dir), "workspace")
    if not os.path.lexists(_ws_link):
        try:
            os.symlink(_out_dir, _ws_link)
        except OSError:
            pass

max_as_mb = int(os.environ.get("CODE_EXEC_MEMORY_LIMIT_MB", "4096"))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
# Runs as an unprivileged user. Keep work within the current process.
# Only the host's fixed Office converter needs to launch a helper process.
if not os.path.isfile(os.path.join(os.environ.get("ARYAMA_INPUT_DIR", "/input"), "office-render")):
    resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))
resource.setrlimit(resource.RLIMIT_CPU, (10, 12))
max_fsize = 50 * 1024 * 1024
resource.setrlimit(resource.RLIMIT_FSIZE, (max_fsize, max_fsize))
max_as = max_as_mb * 1024 * 1024
resource.setrlimit(resource.RLIMIT_AS, (max_as, max_as))

os.environ["MPLBACKEND"] = "Agg"
_saved_fig_ids = set()
_sandbox_root = os.path.realpath(os.getcwd())
_auto_plots_dir = os.path.join(_sandbox_root, "_auto_plots")
_plot_prefix = os.environ.get("PLOT_PREFIX", "plot")

def configure_matplotlib(pyplot):
    import matplotlib
    from matplotlib.figure import Figure

    matplotlib.rcParams["savefig.bbox"] = "tight"
    matplotlib.rcParams["savefig.pad_inches"] = 0.08
    pyplot.show = lambda *args, **kwargs: None
    savefig = Figure.savefig

    def tracked_savefig(figure, *args, **kwargs):
        result = savefig(figure, *args, **kwargs)
        filename = args[0] if args else kwargs.get("fname")
        if isinstance(filename, (str, os.PathLike)):
            path = os.path.realpath(filename)
            if path.startswith(_sandbox_root + os.sep) and os.path.isfile(path):
                _saved_fig_ids.add(id(figure))
        return result

    Figure.savefig = tracked_savefig


class PyplotFinder(MetaPathFinder):
    """Install plot capture only when the user's script loads pyplot."""

    def find_spec(self, fullname, path=None, target=None):
        if fullname != "matplotlib.pyplot":
            return None
        spec = PathFinder.find_spec(fullname, path, target)
        if spec is None or spec.loader is None:
            return None
        load = spec.loader.exec_module

        def load_with_capture(module):
            load(module)
            configure_matplotlib(module)

        spec.loader.exec_module = load_with_capture
        return spec


sys.meta_path.insert(0, PyplotFinder())

exit_code = 0
try:
    with open("script.py", "r", encoding="utf-8") as f:
        src = f.read()
    compiled = compile(src, "script.py", "exec")
    globs = {
        "__name__": "__main__",
        "__file__": "script.py",
        "__doc__": None,
    }
    exec(compiled, globs)
except SystemExit as se:
    exit_code = se.code if isinstance(se.code, int) else (0 if se.code is None else 1)
except SyntaxError as e:
    for line in traceback.format_exception_only(type(e), e):
        sys.stderr.write(line)
    exit_code = 1
except Exception:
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
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is not None:
        try:
            unsaved_figs = [
                plt.figure(num)
                for num in plt.get_fignums()
                if id(plt.figure(num)) not in _saved_fig_ids
            ]
            if unsaved_figs:
                os.makedirs(_auto_plots_dir, exist_ok=True)
                for idx, fig in enumerate(unsaved_figs):
                    suffix = f"_{idx}" if len(unsaved_figs) > 1 else ""
                    out_path = os.path.join(_auto_plots_dir, f"{_plot_prefix}{suffix}.png")
                    fig.savefig(out_path, bbox_inches="tight", dpi=150)
            plt.close("all")
        except Exception:
            pass

sys.exit(exit_code)
