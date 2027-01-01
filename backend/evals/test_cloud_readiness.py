from io import BytesIO
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

import asyncpg.connect_utils as pg_connect_utils
from fastapi import Response
from openpyxl import Workbook
from pptx import Presentation
from pydantic import ValidationError
import pytest

from app.api import auth
from app.core.config import Settings, _parse_async_database_url
from app.services import office_preview
from app.tools import code_executor


def test_async_database_url_parsing_and_asyncpg_ssl():
    url, args = _parse_async_database_url(
        "postgres://user:pass@ep-cool.neon.tech/neondb?sslmode=require&channel_binding=require&application_name=aryama"
    )
    assert url == "postgresql+asyncpg://user:pass@ep-cool.neon.tech/neondb?application_name=aryama"
    assert args == {"ssl": "require"}

    parsed = pg_connect_utils._parse_connect_arguments(
        dsn="postgresql://user:pass@localhost/db",
        host=None,
        port=None,
        user=None,
        password=None,
        passfile=None,
        database=None,
        command_timeout=None,
        statement_cache_size=100,
        max_cached_statement_lifetime=300,
        max_cacheable_statement_size=15360,
        ssl=args["ssl"],
        direct_tls=False,
        server_settings=None,
        target_session_attrs=None,
        krbsrvname=None,
        gsslib=None,
        service=None,
        servicefile=None,
    )
    assert parsed is not None

    disabled_url, disabled_args = _parse_async_database_url(
        "postgresql://user:pass@localhost:5432/db?sslmode=disable"
    )
    assert disabled_url == "postgresql+asyncpg://user:pass@localhost:5432/db"
    assert disabled_args == {"ssl": False}


def test_cookie_and_cors_settings_and_auth_cookie_helpers(monkeypatch):
    dev = Settings(_env_file=None, GEMINI_API_KEY="test")
    assert dev.RESOLVED_COOKIE_SAMESITE == "lax"
    assert dev.RESOLVED_COOKIE_SECURE is False
    assert "http://localhost:5173" in dev.CORS_ORIGINS

    prod = Settings(
        _env_file=None,
        ENV="production",
        JWT_SECRET="x" * 32,
        GEMINI_API_KEY="test",
        FRONTEND_URL="https://app.example.pages.dev/",
        CORS_ALLOWED_ORIGINS="https://preview.example.pages.dev/, https://app.example.pages.dev",
        COOKIE_SAMESITE="none",
    )
    assert prod.RESOLVED_COOKIE_SAMESITE == "none"
    assert prod.RESOLVED_COOKIE_SECURE is True
    assert prod.CORS_ORIGINS == [
        "https://app.example.pages.dev",
        "https://preview.example.pages.dev",
    ]

    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            GEMINI_API_KEY="test",
            COOKIE_SAMESITE="none",
            COOKIE_SECURE=False,
        )

    monkeypatch.setattr(auth, "settings", prod)
    res = Response()
    auth.set_refresh_cookie(res, "tok-123")
    set_header = res.headers["set-cookie"].lower()
    assert "samesite=none" in set_header
    assert "secure" in set_header
    assert "httponly" in set_header

    cleared = Response()
    auth.clear_refresh_cookie(cleared)
    clear_header = cleared.headers["set-cookie"].lower()
    assert "samesite=none" in clear_header
    assert "secure" in clear_header
    assert "httponly" in clear_header


def test_office_preview_direct_and_sandbox_render(monkeypatch):
    wb = Workbook()
    wb.active.append(["quarter", "revenue"])
    wb.active.append(["Q1", 1200])
    xlsx_buf = BytesIO()
    wb.save(xlsx_buf)

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[0])
    slide.shapes.title.text = "Quarterly Review"
    pptx_buf = BytesIO()
    prs.save(pptx_buf)

    cfg = Settings(
        _env_file=None,
        GEMINI_API_KEY="test",
        OFFICE_PREVIEW_MODE="direct",
    )
    assert not hasattr(cfg, "GOTENBERG_URL")
    monkeypatch.setattr(office_preview, "settings", cfg)
    monkeypatch.setattr(
        office_preview,
        "execute_python_code",
        lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("should not invoke sandbox")),
    )

    xlsx_pages = office_preview.office_data(xlsx_buf.getvalue(), "xlsx")
    assert "quarter\trevenue" in xlsx_pages[0]
    pptx_pages = office_preview.office_data(pptx_buf.getvalue(), "pptx")
    assert "Quarterly Review" in pptx_pages[0]

    assert "ARYAMA_OUTPUT_DIR" in office_preview._RENDER
    assert 'shutil.which("libreoffice")' in office_preview._RENDER

    from app.tools import sandbox_backends

    vercel_cfg = Settings(
        _env_file=None,
        GEMINI_API_KEY="test",
        OFFICE_PREVIEW_MODE="direct",
        CODE_EXEC_BACKEND="vercel",
        VERCEL_OIDC_TOKEN="vercel_test_token",
        VERCEL_SANDBOX_SNAPSHOT="snap_office",
        VERCEL_SANDBOX_REGION="bom1",
    )
    monkeypatch.setattr(office_preview, "settings", vercel_cfg)
    monkeypatch.setattr(code_executor, "settings", vercel_cfg)
    monkeypatch.setattr(sandbox_backends, "settings", vercel_cfg)
    monkeypatch.undo()

    # Re-apply targeted settings patches cleanly for Vercel Sandbox render verification.
    monkeypatch.setattr(office_preview, "settings", vercel_cfg)
    monkeypatch.setattr(code_executor, "settings", vercel_cfg)
    monkeypatch.setattr(sandbox_backends, "settings", vercel_cfg)

    from contextlib import nullcontext
    written: dict[str, bytes] = {}
    seen_envs: dict[str, str] = {}

    class FakeSandbox:
        def __init__(self):
            self.fs = self

        def batch(self):
            return nullcontext(self)

        def write_bytes(self, path, data):
            written[path] = bytes(data)

        def listdir(self, directory):
            return [SimpleNamespace(path="/tmp/aryama/output/0.pdf", kind="file")] if directory == "/tmp/aryama/output" else []

        def read_bytes(self, path):
            if path == "/tmp/aryama/output/0.pdf":
                return b"%PDF-1.7\n%vercel-libreoffice"
            raise FileNotFoundError(path)

        def run_command(self, cmd, args=None, **kwargs):
            if cmd != "sh":
                seen_envs.update(kwargs["env"])
            return SimpleNamespace(returncode=0, stdout=b"", stderr=b"")

        def destroy(self):
            pass

    def fake_create(**kwargs):
        assert kwargs["source"].snapshot_id == "snap_office"
        assert kwargs["region"] == "bom1"
        assert kwargs["network_policy"] == {"mode": "deny-all"}
        return FakeSandbox()

    fake_sync = ModuleType("vercel.sandbox.sync")
    fake_sync.NetworkPolicy = SimpleNamespace(deny_all=lambda: {"mode": "deny-all"})
    fake_sync.SandboxResources = lambda **kw: SimpleNamespace(**kw)
    fake_sync.SnapshotSource = lambda **kw: SimpleNamespace(**kw)
    fake_sync.create_sandbox = fake_create
    monkeypatch.setitem(sys.modules, "vercel", ModuleType("vercel"))
    monkeypatch.setitem(sys.modules, "vercel.sandbox", ModuleType("vercel.sandbox"))
    monkeypatch.setitem(sys.modules, "vercel.sandbox.sync", fake_sync)

    rendered = office_preview.office_data(pptx_buf.getvalue(), "pptx", render=True)
    assert rendered == b"%PDF-1.7\n%vercel-libreoffice"
    assert "/tmp/aryama/input/0.pptx" in written
    assert seen_envs["ARYAMA_OUTPUT_DIR"] == "/tmp/aryama/output"
    assert b"ARYAMA_OUTPUT_DIR" in written["/tmp/aryama/work/script.py"]


def test_vercel_settings_and_mocked_execution(monkeypatch):
    from contextlib import nullcontext
    for key in ("VERCEL_OIDC_TOKEN", "VERCEL_TOKEN", "VERCEL_TEAM_ID", "VERCEL_PROJECT_ID"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, GEMINI_API_KEY="test", CODE_EXEC_BACKEND="vercel")

    from app.tools import sandbox_backends

    cfg = Settings(
        _env_file=None, GEMINI_API_KEY="test", CODE_EXEC_BACKEND="vercel",
        VERCEL_OIDC_TOKEN="vercel_test_token", STORAGE_DRIVER="s3",
        S3_BUCKET="aryama-test", S3_REGION="us-west-004", S3_ACCESS_KEY_ID="key", S3_SECRET_ACCESS_KEY="secret",
    )
    monkeypatch.setattr(code_executor, "settings", cfg)
    monkeypatch.setattr(sandbox_backends, "settings", cfg)

    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
    written: dict[str, bytes] = {}
    killed = {"count": 0}

    class FakeSandbox:
        def __init__(self):
            self.fs = self

        def batch(self):
            return nullcontext(self)

        def write_bytes(self, path, data):
            written[path] = bytes(data)

        def listdir(self, directory):
            if directory == "/tmp/aryama/output":
                return [SimpleNamespace(path="/tmp/aryama/output/report.txt", kind="file")]
            if directory == "/tmp/aryama/work/_auto_plots":
                return [SimpleNamespace(path="/tmp/aryama/work/_auto_plots/chart.png", kind="file")]
            return []

        def read_bytes(self, path):
            if path == "/tmp/aryama/output/report.txt":
                return b"done"
            if path == "/tmp/aryama/work/_auto_plots/chart.png":
                return png_bytes
            raise FileNotFoundError(path)

        def run_command(self, cmd, args=None, **kwargs):
            if cmd == "sh":
                return SimpleNamespace(returncode=0, stdout=b"", stderr=b"")
            assert kwargs["cwd"] == "/tmp/aryama/work"
            assert kwargs["env"]["ARYAMA_INPUT_DIR"] == "/tmp/aryama/input"
            assert kwargs["env"]["ARYAMA_OUTPUT_DIR"] == "/tmp/aryama/output"
            return SimpleNamespace(returncode=0, stdout=b"hello vercel\n", stderr=b"")

        def destroy(self):
            killed["count"] += 1

    fake_sync = ModuleType("vercel.sandbox.sync")
    fake_sync.NetworkPolicy = SimpleNamespace(deny_all=lambda: {"mode": "deny-all"})
    fake_sync.SandboxResources = lambda **kw: SimpleNamespace(**kw)
    fake_sync.SnapshotSource = lambda **kw: SimpleNamespace(**kw)
    fake_sync.create_sandbox = lambda **kw: (kw["network_policy"] == {"mode": "deny-all"} or (_ for _ in ()).throw(AssertionError()), FakeSandbox())[1]
    monkeypatch.setitem(sys.modules, "vercel", ModuleType("vercel"))
    monkeypatch.setitem(sys.modules, "vercel.sandbox", ModuleType("vercel.sandbox"))
    monkeypatch.setitem(sys.modules, "vercel.sandbox.sync", fake_sync)

    exports: dict[str, bytes] = {}
    res = code_executor.execute_python_code(
        "print('hello vercel')",
        staged=[("id1", "notes.txt", b"abc")],
        responses=[{"ok": True}],
        exports=exports,
    )
    assert res["exit_code"] == 0
    assert res["stdout"] == "hello vercel"
    assert res["images"] == []
    assert exports["report.txt"] == b"done"
    assert any(k.endswith("_chart.png") and v == png_bytes for k, v in exports.items())
    sandbox_backends.wait_for_sandbox_cleanup()
    assert killed["count"] == 1
    assert b"notes.txt" in written["/tmp/aryama/input/index.json"]


def test_aryama_env_paths(monkeypatch, tmp_path):
    import importlib.util

    inp = tmp_path / "in"
    out = tmp_path / "out"
    inp.mkdir()
    out.mkdir()
    (inp / "index.json").write_text('[{"id": "1", "name": "a.txt", "path": "' + str(inp / "0.txt") + '"}]')
    (inp / "0.txt").write_text("sample")
    (inp / "results.json").write_text('[{"hits": 3}]')

    monkeypatch.setenv("ARYAMA_INPUT_DIR", str(inp))
    monkeypatch.setenv("ARYAMA_OUTPUT_DIR", str(out))
    spec = importlib.util.spec_from_file_location(
        "aryama_sandbox_test",
        Path(__file__).resolve().parents[1] / "sandbox" / "python" / "aryama.py",
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    assert mod.read("a.txt") == "sample"
    assert mod.result(0) == {"hits": 3}
    mod.write("out.txt", "ok")
    assert (out / "out.txt").read_text() == "ok"


def test_custom_sandbox_driver_inherits_all_guardrails(monkeypatch, tmp_path):
    from app.tools.sandbox_backends import (
        SANDBOX_DRIVERS,
        SandboxExecution,
        register_sandbox_driver,
    )

    valid_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
    seen_requests = []

    class CustomDriver:
        input_dir = "/custom/in"
        output_dir = "/custom/out"

        def __init__(self, mode="ok"):
            self.mode = mode

        def run(self, request):
            seen_requests.append(request)
            if self.mode == "bad_export":
                return SandboxExecution(
                    stdout=b"ok",
                    stderr=b"",
                    exit_code=0,
                    raw_exports=[("../escape.txt", b"bad")],
                )
            return SandboxExecution(
                stdout=b"x" * (code_executor.OUTPUT_LIMIT + 50),
                stderr=b"",
                exit_code=0,
                raw_exports=[("summary.txt", b"42")],
                raw_images=[
                    ("fake.png", b"not-a-png"),
                    ("plot_a.png", valid_png),
                    ("plot_b.png", valid_png),
                ],
            )

    driver = CustomDriver()
    register_sandbox_driver("custom", driver)
    try:
        local_cfg = Settings(
            _env_file=None,
            GEMINI_API_KEY="test",
            STORAGE_DRIVER="local",
            MEDIA_DIR=tmp_path / "media",
        )
        monkeypatch.setattr(local_cfg, "CODE_EXEC_BACKEND", "custom")
        monkeypatch.setattr(code_executor, "settings", local_cfg)

        staged_res = code_executor.execute_python_code("print('hi')", staged=[("f1", "data.csv", b"a,b")])
        assert b"/custom/in/0.csv" in seen_requests[-1].input_files["index.json"]
        assert "truncated: exceeded 100KB limit" in staged_res["stdout"]
        assert staged_res["images"] == []

        res = code_executor.execute_python_code("print('hi')")
        assert len(res["images"]) == 1
        assert res["images"][0].startswith("/media/plots/")
        assert (tmp_path / "media" / "plots" / Path(res["images"][0]).name).read_bytes() == valid_png

        s3_cfg = Settings(
            _env_file=None,
            GEMINI_API_KEY="test",
            STORAGE_DRIVER="s3",
            S3_BUCKET="aryama-test",
            S3_REGION="us-west-004",
            S3_ACCESS_KEY_ID="key",
            S3_SECRET_ACCESS_KEY="secret",
        )
        monkeypatch.setattr(s3_cfg, "CODE_EXEC_BACKEND", "custom")
        monkeypatch.setattr(code_executor, "settings", s3_cfg)
        exports: dict[str, bytes] = {}
        s3_res = code_executor.execute_python_code("print('hi')", exports=exports)
        assert s3_res["images"] == []
        assert exports["summary.txt"] == b"42"
        assert sum(1 for k, v in exports.items() if k.endswith(".png") and v == valid_png) == 1

        driver.mode = "bad_export"
        bad_res = code_executor.execute_python_code("print('hi')", exports={})
        assert bad_res["error"] == "Invalid output file"
    finally:
        SANDBOX_DRIVERS.pop("custom", None)


def test_worker_wake_and_health_settings():
    default_cfg = Settings(_env_file=None, GEMINI_API_KEY="test")
    assert default_cfg.WORKER_HEALTH_SERVER is False
    assert default_cfg.WORKER_WAKE_URL == ""
    assert default_cfg.WORKER_WAKE_DEBOUNCE_SECONDS == 60

    valid_cfg = Settings(
        _env_file=None,
        GEMINI_API_KEY="test",
        WORKER_HEALTH_SERVER=True,
        WORKER_WAKE_URL="https://aryama-worker.onrender.com/health",
    )
    assert valid_cfg.WORKER_HEALTH_SERVER is True
    assert valid_cfg.WORKER_WAKE_URL == "https://aryama-worker.onrender.com/health"

    for bad_url in (
        "ftp://worker.example/health",
        "https://user:pass@worker.example/health",
        "https://worker.example/health check",
        "worker.example/health",
    ):
        with pytest.raises(ValidationError):
            Settings(_env_file=None, GEMINI_API_KEY="test", WORKER_WAKE_URL=bad_url)


def test_worker_health_server_endpoints_and_shutdown():
    import asyncio
    import httpx
    from app.workers.health import run_worker_health_server, start_worker_health_server

    async def exercise():
        server = await start_worker_health_server("127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        try:
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as client:
                res = await client.get("/health")
                assert res.status_code == 200
                assert res.json() == {"status": "healthy", "service": "aryama-worker"}

                root_res = await client.get("/")
                assert root_res.status_code == 200

                head_res = await client.head("/health")
                assert head_res.status_code == 200
                assert head_res.content == b""

                miss_res = await client.get("/nope")
                assert miss_res.status_code == 404

                post_res = await client.post("/health")
                assert post_res.status_code == 405
                assert post_res.headers.get("allow") == "GET, HEAD"
        finally:
            server.close()
            await server.wait_closed()

        stopped = asyncio.Event()
        task = asyncio.create_task(run_worker_health_server(stopped, host="127.0.0.1", port=0))
        await asyncio.sleep(0.05)
        stopped.set()
        await asyncio.wait_for(task, timeout=2.0)

    asyncio.run(exercise())


def test_worker_wake_debounce_enqueue_and_cleanup(monkeypatch, caplog):
    import asyncio
    import httpx
    from app.core import jobs

    async def exercise():
        calls: list[str] = []

        class FakeQueue:
            async def add(self, _name, _data, _opts):
                return None

            async def close(self):
                return None

        async def fake_get(self, url, **_kwargs):
            calls.append(url)
            return httpx.Response(200, json={"service": "aryama-worker"})

        cfg = Settings(
            _env_file=None,
            GEMINI_API_KEY="test",
            WORKER_WAKE_URL="https://worker.example/health",
            WORKER_WAKE_DEBOUNCE_SECONDS=60,
        )
        monkeypatch.setattr(jobs, "settings", cfg)
        monkeypatch.setattr(jobs, "_last_wake_at", 0.0)
        monkeypatch.setattr(jobs, "_queue", lambda _name: FakeQueue())
        monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)

        assert await jobs.enqueue_memory_task("reconcile_memory", {"id": "1"}) is True
        assert await jobs.enqueue_memory_task("reconcile_memory", {"id": "2"}) is True
        await asyncio.sleep(0.05)
        assert calls == ["https://worker.example/health"]

        assert jobs.notify_worker_wake(force=True) is True
        await asyncio.sleep(0.05)
        assert len(calls) == 2

        cold_responses = iter([
            httpx.ConnectError("down"),
            httpx.Response(503),
            httpx.Response(200, text="<html>Starting up</html>"),
            httpx.Response(200, json={"service": "aryama-worker"}),
        ])

        async def cold_get(self, url, **_kwargs):
            calls.append(url)
            response = next(cold_responses)
            if isinstance(response, Exception):
                raise response
            return response

        monkeypatch.setattr(jobs, "_WAKE_RETRY_SECONDS", 0)
        monkeypatch.setattr(httpx.AsyncClient, "get", cold_get)
        assert jobs.notify_worker_wake(force=True) is True
        assert jobs.notify_worker_wake(force=True) is False
        await asyncio.gather(*jobs._wake_tasks)
        assert len(calls) == 6
        assert "Worker wake failed" not in caplog.text

        async def failing_get(self, url, **_kwargs):
            return httpx.Response(404)

        monkeypatch.setattr(httpx.AsyncClient, "get", failing_get)
        assert jobs.notify_worker_wake(force=True) is True
        await asyncio.gather(*jobs._wake_tasks)
        assert "Worker wake failed (HTTP 404)" in caplog.text
        assert await jobs.enqueue_memory_task("reconcile_memory", {"id": "3"}) is True

        async def slow_get(self, url, **_kwargs):
            await asyncio.sleep(60)
            return httpx.Response(200)

        monkeypatch.setattr(httpx.AsyncClient, "get", slow_get)
        assert jobs.notify_worker_wake(force=True) is True
        assert len(jobs._wake_tasks) == 1
        await asyncio.wait_for(jobs.close_job_queues(), timeout=1.0)
        assert len(jobs._wake_tasks) == 0

    asyncio.run(exercise())

