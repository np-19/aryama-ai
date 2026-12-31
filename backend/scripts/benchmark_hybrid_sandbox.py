#!/usr/bin/env python3
"""Standalone Phase 1 functional verification & Phase 2 latency benchmark harness
for Aryama AI's hybrid Code Mode / Programmatic Tool Calling architecture.

Exercises the real Bubblewrap and E2B implementations with synthetic data only.
Does NOT modify production code, touch the database, or invoke any LLM.
"""
from __future__ import annotations

import argparse
import asyncio
import atexit
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import wraps
from io import BytesIO
import json
import math
import os
from pathlib import Path
import platform
import statistics
import sys
import tempfile
import threading
import time
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

from app.core.config import settings
from app.orchestrator import agent, code_workspace, workspace_reads  # noqa: F401
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.registry import tool_registry
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.services import office_preview
from app.tools import code_executor, sandbox_backends, sandbox_outputs

# ---------------------------------------------------------------------------
# E2B Sandbox tracking & leak prevention
# ---------------------------------------------------------------------------
_TRACKED_E2B_SANDBOXES: list[dict[str, Any]] = []
_E2B_STATS = {
    "created": 0,
    "killed": 0,
    "create_failures": 0,
    "billed_wall_seconds": 0.0,
}
_ORIGINAL_E2B_CREATE = None


def _install_e2b_tracker() -> None:
    global _ORIGINAL_E2B_CREATE
    import e2b

    if _ORIGINAL_E2B_CREATE is not None:
        return
    _ORIGINAL_E2B_CREATE = e2b.Sandbox.create

    @wraps(_ORIGINAL_E2B_CREATE)
    def tracked_create(*args, **kwargs):
        # Safety invariant: never enable internet access in tests/benchmarks
        assert kwargs.get("allow_internet_access") is False, "Refusing E2B sandbox with internet access"
        net = kwargs.get("network") or {}
        assert net.get("allow_public_traffic") is False, "Refusing E2B sandbox with public traffic"
        t0 = time.perf_counter()
        try:
            sb = _ORIGINAL_E2B_CREATE(*args, **kwargs)
        except Exception:
            _E2B_STATS["create_failures"] += 1
            raise
        _E2B_STATS["created"] += 1
        entry = {
            "sandbox": sb,
            "sandbox_id": getattr(sb, "sandbox_id", None),
            "created_at": time.perf_counter(),
            "create_elapsed": time.perf_counter() - t0,
            "killed": False,
        }
        _TRACKED_E2B_SANDBOXES.append(entry)

        orig_kill = sb.kill

        @wraps(orig_kill)
        def tracked_kill(*kargs, **kkwargs):
            if not entry["killed"]:
                entry["killed"] = True
                _E2B_STATS["killed"] += 1
                _E2B_STATS["billed_wall_seconds"] += max(0.0, time.perf_counter() - entry["created_at"])
            return orig_kill(*kargs, **kkwargs)

        sb.kill = tracked_kill
        return sb

    e2b.Sandbox.create = tracked_create


def sweep_e2b_sandboxes() -> dict[str, Any]:
    swept = 0
    for entry in _TRACKED_E2B_SANDBOXES:
        if not entry["killed"]:
            try:
                entry["sandbox"].kill()
                swept += 1
            except Exception:
                pass
    running_ids: list[str] = []
    list_error = None
    try:
        import e2b
        api_key = settings.E2B_API_KEY.get_secret_value().strip()
        if api_key and hasattr(e2b.Sandbox, "list"):
            paginator = e2b.Sandbox.list(api_key=api_key)
            items = paginator.next_items() if hasattr(paginator, "next_items") else list(paginator)
            tracked_ids = {e["sandbox_id"] for e in _TRACKED_E2B_SANDBOXES if e.get("sandbox_id")}
            for item in items:
                sid = getattr(item, "sandbox_id", None)
                if sid and sid in tracked_ids:
                    running_ids.append(sid)
    except Exception as exc:
        list_error = f"{type(exc).__name__}: {exc}"
    return {
        **_E2B_STATS,
        "swept_on_exit": swept,
        "leaked_tracked_running_ids": running_ids,
        "list_check_error": list_error,
    }


atexit.register(sweep_e2b_sandboxes)


# ---------------------------------------------------------------------------
# Synthetic context & mocking helpers (no DB, no LLM, no private user data)
# ---------------------------------------------------------------------------
def make_ctx(
    *,
    user_id: str | None = "00000000-0000-0000-0000-000000000001",
    in_space: bool = True,
    github: bool = False,
    strict: bool = False,
    vision: bool = True,
    tool_index: dict[str, Any] | None = None,
) -> ToolExecutor:
    turn = TurnState(mem_ctx={"memory_enabled": True, "allow_history": True})
    turn.model.vision = vision
    turn.model.tool_index = tool_index if tool_index is not None else {
        "t1": {"name": "clock", "result": "t2"},
        "t2": {"name": "calculator", "result": "99"},
        "t3": {"name": "calculator", "result": "17"},
    }
    policy = RetrievalPolicy(in_space=in_space, session_documents=True, github=github, strict=strict)
    ctx = ToolExecutor(
        turn,
        LoopLimiter(),
        user_id,
        "00000000-0000-0000-0000-000000000002",
        "00000000-0000-0000-0000-000000000003" if in_space else None,
        "00000000-0000-0000-0000-000000000004",
        policy,
    )
    ctx.record_tool_audit = AsyncMock()
    return ctx


@contextmanager
def patched_backend(backend: str):
    prev_settings = settings.CODE_EXEC_BACKEND
    settings.CODE_EXEC_BACKEND = backend
    try:
        yield
    finally:
        settings.CODE_EXEC_BACKEND = prev_settings


@contextmanager
def patched_workspace_io(staged_files: dict[str, tuple[str, bytes]] | None = None):
    """Patch catalog, stage, and publish in code_workspace so no DB is needed."""
    staged_files = staged_files or {}
    published_batches: list[dict[str, bytes]] = []

    async def fake_catalog(_ctx):
        return {
            fid: {"filename": name, "storage_key": f"mem/{fid}"}
            for fid, (name, _data) in staged_files.items()
        }

    async def fake_stage(records, keys):
        out = []
        remaining = 160 * 1024 * 1024
        for key in dict.fromkeys(keys):
            if key not in records:
                raise ValueError("File unavailable in this chat")
            name, data = staged_files[key]
            remaining -= len(data)
            if remaining < 0:
                raise ValueError("Input limit exceeded")
            out.append((key, name, data))
        return out

    async def fake_publish(_ctx, outputs):
        published_batches.append(dict(outputs))
        return [
            {"id": f"out-{i}", "filename": name, "size": len(data), "generated": True}
            for i, (name, data) in enumerate(outputs.items())
        ]

    orig_cat = code_workspace.catalog
    orig_stage = code_workspace.stage
    orig_pub = code_workspace.publish
    code_workspace.catalog = fake_catalog
    code_workspace.stage = fake_stage
    code_workspace.publish = fake_publish
    try:
        yield published_batches
    finally:
        code_workspace.catalog = orig_cat
        code_workspace.stage = orig_stage
        code_workspace.publish = orig_pub


def make_synthetic_csv(rows: int = 200) -> bytes:
    months = ["2026-01", "2026-02", "2026-03", "2026-04"]
    regions = ["north", "south", "east", "west"]
    lines = ["month,region,revenue,units"]
    for i in range(rows):
        m = months[i % 4]
        r = regions[(i // 4) % 4]
        rev = 100 + (i * 7) % 500
        units = 1 + (i % 10)
        lines.append(f"{m},{r},{rev},{units}")
    return ("\n".join(lines) + "\n").encode("utf-8")


def expected_csv_total(rows: int = 200) -> int:
    return sum(100 + (i * 7) % 500 for i in range(rows))


# ---------------------------------------------------------------------------
# Phase 1: Functional Verification (13 checks per backend)
# ---------------------------------------------------------------------------
async def verify_backend(backend: str) -> dict[str, Any]:
    results: dict[str, Any] = {}
    exec_def = tool_registry.get_definition("execute_python_code")

    def record(name: str, status: str, t0: float, details: dict[str, Any]):
        results[name] = {
            "status": status,
            "duration_ms": round((time.perf_counter() - t0) * 1000, 2),
            "details": details,
        }
        print(f"  [{backend}] {name}: {status} ({results[name]['duration_ms']} ms)")

    with patched_backend(backend):
        # 1. Simple Python execution
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                ctx = make_ctx()
                res = await ctx.invoke(exec_def, {"code": "import json\nprint(json.dumps({'sum': sum(range(100)), 'ok': True}))"})
                parsed = json.loads(res["stdout"])
                ok = res.get("exit_code") == 0 and parsed == {"sum": 4950, "ok": True} and not res.get("error")
                record("1_simple_python", "passed" if ok else "failed", t0, {"exit_code": res.get("exit_code"), "stdout": res.get("stdout"), "error": res.get("error")})
        except Exception as exc:
            record("1_simple_python", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 2. Dynamic aryama.call() tool invocation
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                ctx = make_ctx(tool_index={"t1": {"name": "calculator", "result": "42"}})
                res = await ctx.invoke(exec_def, {"code": "import aryama\nprint(aryama.call('get_tool_result', id='t1')['result'])"})
                ok = res.get("exit_code") == 0 and res.get("stdout") == "42" and ctx.sdk_reads == 1
                record("2_dynamic_aryama_call", "passed" if ok else "failed", t0, {"stdout": res.get("stdout"), "sdk_reads": ctx.sdk_reads, "activity": res.get("activity"), "error": res.get("error")})
        except Exception as exc:
            record("2_dynamic_aryama_call", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 3. Dependent tool calls
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                ctx = make_ctx(tool_index={"t1": {"name": "clock", "result": "t2"}, "t2": {"name": "calculator", "result": "99"}})
                code = (
                    "import aryama\n"
                    "first = aryama.call('get_tool_result', id='t1')\n"
                    "second = aryama.call('get_tool_result', id=first['result'])\n"
                    "print(second['result'])\n"
                )
                res = await ctx.invoke(exec_def, {"code": code})
                ok = res.get("exit_code") == 0 and res.get("stdout") == "99" and ctx.sdk_reads == 2
                record("3_dependent_tool_calls", "passed" if ok else "failed", t0, {"stdout": res.get("stdout"), "sdk_reads": ctx.sdk_reads, "error": res.get("error")})
        except Exception as exc:
            record("3_dependent_tool_calls", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 4. Parallel aryama.call_many() execution (barrier proves concurrency)
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                ctx = make_ctx()
                arrived = 0
                barrier = asyncio.Event()

                async def parallel_invoke(op, params, **kwargs):
                    nonlocal arrived
                    if op.name == "read_space_source":
                        arrived += 1
                        if arrived == 3:
                            barrier.set()
                        await asyncio.wait_for(barrier.wait(), timeout=2.0)
                        await asyncio.sleep(0.12)
                        return {"doc": params["document_name"]}
                    return {}

                ctx.invoke = parallel_invoke
                code = (
                    "import aryama, json\n"
                    "rows = aryama.call_many([{'tool':'read_space_source','args':{'document_name':n}} for n in ('a','b','c')])\n"
                    "print(json.dumps([r['doc'] for r in rows]))\n"
                )
                res = await code_workspace.run_workspace(ctx, {"code": code})
                ok = res.get("exit_code") == 0 and res.get("stdout") == '["a", "b", "c"]' and ctx.sdk_reads == 3
                record("4_parallel_call_many", "passed" if ok else "failed", t0, {"stdout": res.get("stdout"), "sdk_reads": ctx.sdk_reads, "activity": res.get("activity"), "error": res.get("error")})
        except Exception as exc:
            record("4_parallel_call_many", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 5. Knowledge search & document pagination (verifies local_only=True on runtime search)
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                ctx = make_ctx()
                orig_invoke = ctx.invoke
                seen_local_only = []
                chunks = [f"chunk-{i}" for i in range(5)]

                async def kb_invoke(op, params, *, runtime=False):
                    if op.name == "search_knowledge_base":
                        seen_local_only.append(runtime)
                        return [{"document": "retry_policy.md", "snippet": "exponential backoff"}]
                    if op.name == "read_space_source":
                        off = params.get("chunk_offset", 0)
                        mc = params.get("max_chunks", 2)
                        page = chunks[off:off + mc]
                        nxt = off + len(page)
                        return {
                            "document": "retry_policy.md",
                            "passages": page,
                            "next_chunk_offset": nxt if nxt < len(chunks) else None,
                        }
                    return await orig_invoke(op, params, runtime=runtime)

                ctx.invoke = kb_invoke
                code = (
                    "import aryama, json\n"
                    "hits = aryama.knowledge.search('backoff')\n"
                    "all_p = []\n"
                    "for page in aryama.knowledge.pages(hits[0]['document'], max_chunks=2):\n"
                    "    all_p.extend(page['passages'])\n"
                    "print(json.dumps(all_p))\n"
                )
                res = await code_workspace.run_workspace(ctx, {"code": code})
                ok = (
                    res.get("exit_code") == 0
                    and json.loads(res.get("stdout", "[]")) == chunks
                    and ctx.sdk_reads == 4
                    and seen_local_only == [True]
                )
                record("5_knowledge_search_pagination", "passed" if ok else "failed", t0, {"stdout": res.get("stdout"), "sdk_reads": ctx.sdk_reads, "error": res.get("error")})
        except Exception as exc:
            record("5_knowledge_search_pagination", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 6. CSV analysis using pandas
        t0 = time.perf_counter()
        try:
            csv_bytes = make_synthetic_csv(200)
            with patched_workspace_io({"f-csv": ("sales.csv", csv_bytes)}) as published:
                ctx = make_ctx()
                code = (
                    "import aryama, pandas as pd\n"
                    "df = pd.read_csv(aryama.path('sales.csv'))\n"
                    "monthly = df.groupby('month')['revenue'].sum()\n"
                    "monthly.to_csv(aryama.output('monthly.csv'))\n"
                    "print(int(df['revenue'].sum()))\n"
                )
                res = await ctx.invoke(exec_def, {"code": code, "files": ["f-csv"]})
                out_bytes = published[0].get("monthly.csv") if published else None
                ok = (
                    res.get("exit_code") == 0
                    and res.get("stdout") == str(expected_csv_total(200))
                    and out_bytes is not None
                    and b"2026-01" in out_bytes
                )
                record("6_pandas_csv_analysis", "passed" if ok else "failed", t0, {"stdout": res.get("stdout"), "expected": expected_csv_total(200), "output_bytes": len(out_bytes or b""), "error": res.get("error")})
        except Exception as exc:
            record("6_pandas_csv_analysis", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 7. Matplotlib chart generation (auto-capture + display_image visual)
        t0 = time.perf_counter()
        try:
            with patched_workspace_io() as published:
                ctx = make_ctx()
                code_auto = (
                    "import matplotlib.pyplot as plt\n"
                    "plt.figure(figsize=(4, 3))\n"
                    "plt.plot([1, 2, 3], [2, 4, 6])\n"
                    "plt.title('Synthetic Trend')\n"
                )
                res_auto = await ctx.invoke(exec_def, {"code": code_auto})
                auto_pngs = [v for k, v in (published[0].items() if published else []) if k.endswith(".png")]
                auto_ok = (
                    res_auto.get("exit_code") == 0
                    and res_auto.get("images") == []  # workspace keeps plots private
                    and len(auto_pngs) == 1
                    and auto_pngs[0].startswith(b"\x89PNG\r\n\x1a\n")
                )

                code_vis = (
                    "import aryama\n"
                    "from PIL import Image\n"
                    "img = Image.new('RGB', (64, 64), color=(30, 120, 200))\n"
                    "aryama.display_image(img)\n"
                )
                res_vis = await ctx.invoke(exec_def, {"code": code_vis})
                vis = res_vis.get("_visual")
                vis_ok = (
                    res_vis.get("exit_code") == 0
                    and isinstance(vis, dict)
                    and vis.get("mime_type") == "image/png"
                    and vis.get("bytes", b"").startswith(b"\x89PNG\r\n\x1a\n")
                )
                record("7_matplotlib_chart_generation", "passed" if (auto_ok and vis_ok) else "failed", t0, {
                    "auto_capture_ok": auto_ok,
                    "auto_png_bytes": len(auto_pngs[0]) if auto_pngs else 0,
                    "display_image_ok": vis_ok,
                    "visual_bytes": vis.get("size") if isinstance(vis, dict) else 0,
                })
        except Exception as exc:
            record("7_matplotlib_chart_generation", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 8. Excel, Word, PowerPoint and PDF generation + LibreOffice render check
        t0 = time.perf_counter()
        try:
            with patched_workspace_io() as published:
                ctx = make_ctx()
                code = (
                    "import aryama, openpyxl, docx, pptx\n"
                    "from matplotlib.backends.backend_pdf import PdfPages\n"
                    "import matplotlib.pyplot as plt\n"
                    "# XLSX\n"
                    "wb = openpyxl.Workbook()\n"
                    "wb.active.append(['metric', 'value'])\n"
                    "wb.active.append(['latency_ms', 42])\n"
                    "wb.save(aryama.output('report.xlsx'))\n"
                    "# DOCX\n"
                    "d = docx.Document()\n"
                    "d.add_heading('Synthetic Report', level=1)\n"
                    "d.add_paragraph('Generated inside sandbox.')\n"
                    "d.save(aryama.output('report.docx'))\n"
                    "# PPTX\n"
                    "prs = pptx.Presentation()\n"
                    "s = prs.slides.add_slide(prs.slide_layouts[0])\n"
                    "s.shapes.title.text = 'Synthetic Deck'\n"
                    "prs.save(aryama.output('deck.pptx'))\n"
                    "# PDF (2 pages via matplotlib PdfPages)\n"
                    "with PdfPages(aryama.output('report.pdf')) as pdf:\n"
                    "    for p in (1, 2):\n"
                    "        fig, ax = plt.subplots(figsize=(4, 3))\n"
                    "        ax.text(0.5, 0.5, f'Page {p}', ha='center')\n"
                    "        pdf.savefig(fig)\n"
                    "        plt.close(fig)\n"
                    "print('generated-4')\n"
                )
                res = await ctx.invoke(exec_def, {"code": code})
                outs = published[0] if published else {}
                import openpyxl as xl, docx as dx, pptx as px, pypdf

                xlsx_ok = xl.load_workbook(BytesIO(outs["report.xlsx"])).active["B2"].value == 42 if "report.xlsx" in outs else False
                docx_ok = "Synthetic Report" in "\n".join(p.text for p in dx.Document(BytesIO(outs["report.docx"])).paragraphs) if "report.docx" in outs else False
                pptx_ok = "Synthetic Deck" in px.Presentation(BytesIO(outs["deck.pptx"])).slides[0].shapes.title.text if "deck.pptx" in outs else False
                pdf_ok = outs.get("report.pdf", b"").startswith(b"%PDF-") and len(pypdf.PdfReader(BytesIO(outs["report.pdf"])).pages) == 2 if "report.pdf" in outs else False

                # Also test LibreOffice headless office_preview render=True
                lo_ok = False
                lo_err = None
                if "deck.pptx" in outs:
                    try:
                        rendered_pdf = await asyncio.to_thread(office_preview.office_data, outs["deck.pptx"], "pptx", render=True)
                        lo_ok = rendered_pdf.startswith(b"%PDF-")
                    except Exception as exc:
                        lo_err = f"{type(exc).__name__}: {exc}"

                all_gen = res.get("exit_code") == 0 and xlsx_ok and docx_ok and pptx_ok and pdf_ok
                status = "passed" if (all_gen and lo_ok) else ("partial" if all_gen else "failed")
                record("8_office_and_pdf_generation", status, t0, {
                    "xlsx_ok": xlsx_ok, "docx_ok": docx_ok, "pptx_ok": pptx_ok, "pdf_ok": pdf_ok,
                    "libreoffice_render_ok": lo_ok, "libreoffice_error": lo_err,
                    "sizes": {k: len(v) for k, v in outs.items()},
                })
        except Exception as exc:
            record("8_office_and_pdf_generation", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 9. File staging and artifact retrieval (duplicate names, binary, path parity)
        t0 = time.perf_counter()
        try:
            staged = {
                "id-1": ("notes.txt", b"alpha"),
                "id-2": ("notes.txt", b"beta"),
                "id-3": ("data.bin", b"\x00\x01\x02\x03\xff"),
            }
            with patched_workspace_io(staged) as published:
                ctx = make_ctx()
                code = (
                    "import aryama\n"
                    "assert len(aryama.files()) == 3\n"
                    "try:\n"
                    "    aryama.path('notes.txt')\n"
                    "    raise AssertionError('Expected duplicate-name ValueError')\n"
                    "except ValueError:\n"
                    "    pass\n"
                    "a = aryama.read('id-1')\n"
                    "b = aryama.read('id-2')\n"
                    "aryama.write('combined.txt', a + '+' + b)\n"
                    "print('staged-ok')\n"
                )
                res = await ctx.invoke(exec_def, {"code": code, "files": ["id-1", "id-2", "id-3"]})
                # Also verify binary file round-trip directly via execute_python_code
                bin_res = await asyncio.to_thread(
                    code_executor.execute_python_code,
                    "import aryama\nwith open(aryama.path('id-3'), 'rb') as f:\n    print(f.read().hex())\n",
                    staged=[("id-3", "data.bin", b"\x00\x01\x02\x03\xff")],
                )
                bin_ok = bin_res.get("exit_code") == 0 and bin_res.get("stdout") == "00010203ff"
                main_ok = res.get("exit_code") == 0 and res.get("stdout") == "staged-ok" and published[0].get("combined.txt") == b"alpha+beta" and bin_ok

            # Path parity check: hardcoded /output/ vs aryama.output()
            parity_exports2: dict[str, bytes] = {}
            res_p = await asyncio.to_thread(
                code_executor.execute_python_code,
                "import aryama\nwith open('/output/direct.txt', 'w') as f:\n    f.write('ok')\n",
                exports=parity_exports2,
            )
            slash_output_ok = res_p.get("exit_code") == 0 and parity_exports2.get("direct.txt") == b"ok"
            record("9_file_staging_and_retrieval", "passed" if main_ok else "failed", t0, {
                "main_ok": main_ok,
                "binary_roundtrip_ok": bin_ok,
                "hardcoded_slash_output_works": slash_output_ok,
                "hardcoded_slash_output_error": res_p.get("error"),
            })
        except Exception as exc:
            record("9_file_staging_and_retrieval", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 10. Cancellation, timeout and sandbox cleanup
        t0 = time.perf_counter()
        try:
            # 10a. Timeout (real 14s cap)
            t_to = time.perf_counter()
            to_res = await asyncio.to_thread(code_executor.execute_python_code, "import time\ntime.sleep(20)")
            to_ms = round((time.perf_counter() - t_to) * 1000, 1)
            to_ok = "timed out" in (to_res.get("error") or "").lower()

            # 10b. Cancellation
            t_cancel_start = None
            cancel_latency_ms = None
            child_dead = False
            with patched_workspace_io():
                ctx = make_ctx()
                attached = threading.Event()
                if backend == "bwrap":
                    orig_popen = sandbox_backends.subprocess.Popen
                    procs = []

                    def track_popen(*a, **kw):
                        p = orig_popen(*a, **kw)
                        procs.append(p)
                        attached.set()
                        return p

                    sandbox_backends.subprocess.Popen = track_popen
                    try:
                        task = asyncio.create_task(code_workspace.run_workspace(ctx, {"code": "import time\ntime.sleep(20)"}))
                        assert await asyncio.to_thread(attached.wait, 5)
                        t_cancel_start = time.perf_counter()
                        task.cancel()
                        try:
                            await task
                        except asyncio.CancelledError:
                            pass
                        cancel_latency_ms = round((time.perf_counter() - t_cancel_start) * 1000, 1)
                        child_dead = (await asyncio.to_thread(procs[0].wait, timeout=3)) != 0
                    finally:
                        sandbox_backends.subprocess.Popen = orig_popen
                else:
                    orig_attach = sandbox_backends.ExecutionControl.attach
                    tracked_sb = []

                    def track_attach(self, stop):
                        res_a = orig_attach(self, stop)
                        attached.set()
                        return res_a

                    sandbox_backends.ExecutionControl.attach = track_attach
                    try:
                        before_len = len(_TRACKED_E2B_SANDBOXES)
                        task = asyncio.create_task(code_workspace.run_workspace(ctx, {"code": "import time\ntime.sleep(20)"}))
                        assert await asyncio.to_thread(attached.wait, 15)
                        tracked_sb = _TRACKED_E2B_SANDBOXES[before_len:]
                        t_cancel_start = time.perf_counter()
                        task.cancel()
                        try:
                            await task
                        except asyncio.CancelledError:
                            pass
                        cancel_latency_ms = round((time.perf_counter() - t_cancel_start) * 1000, 1)
                        child_dead = bool(tracked_sb and tracked_sb[0]["killed"])
                    finally:
                        sandbox_backends.ExecutionControl.attach = orig_attach

            # 10c. Failure cleanup (partial output discarded)
            with patched_workspace_io() as published:
                ctx = make_ctx()
                fail_res = await ctx.invoke(exec_def, {"code": "import aryama\naryama.write('partial.txt', 'bad')\nraise RuntimeError('boom')"})
                fail_ok = fail_res.get("exit_code") == 1 and len(published) == 0

            ok = to_ok and child_dead and fail_ok
            record("10_cancel_timeout_cleanup", "passed" if ok else "failed", t0, {
                "timeout_ok": to_ok, "timeout_ms": to_ms, "timeout_error": to_res.get("error"),
                "cancel_ok": child_dead, "cancel_latency_ms": cancel_latency_ms,
                "failure_discard_ok": fail_ok,
            })
        except Exception as exc:
            record("10_cancel_timeout_cleanup", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 11. Permission enforcement and read budgets
        t0 = time.perf_counter()
        try:
            with patched_workspace_io():
                # 11a. ParameterSanitizer blocks
                ctx = make_ctx()
                sanitizer_blocked = 0
                for bad in ("import os", "import socket", "open('/etc/passwd')", "eval('1+1')"):
                    try:
                        await ctx.invoke(exec_def, {"code": bad})
                    except ValueError as ve:
                        if "Security Alert" in str(ve):
                            sanitizer_blocked += 1

                # 11b. Guest denial
                guest_denied = False
                try:
                    await make_ctx(user_id=None).invoke(exec_def, {"code": "print(1)"})
                except ValueError:
                    guest_denied = True

                # 11c. Runtime tool allowlist (separate run so frame count stays <= MAX_READS + 1)
                ctx_deny = make_ctx(github=True)
                code_deny = (
                    "import aryama, json\n"
                    "denied = []\n"
                    "for name in ('search_web', 'github_list_tree', 'remember_fact', 'execute_python_code'):\n"
                    "    try:\n"
                    "        aryama.call(name)\n"
                    "    except aryama.ReadError as e:\n"
                    "        denied.append(e.code)\n"
                    "try:\n"
                    "    aryama.call('read_space_source', mode='visual', file_id='1')\n"
                    "except aryama.ReadError as e:\n"
                    "    denied.append(e.code)\n"
                    "print(json.dumps(denied))\n"
                )
                deny_res = await ctx_deny.invoke(exec_def, {"code": code_deny})
                denied_list = json.loads(deny_res["stdout"])

                # 11d. Read budget (8 max, 9th returns budget)
                ctx_rt = make_ctx(github=True, tool_index={f"t{i}": {"result": str(i)} for i in range(10)})
                code = (
                    "import aryama, json\n"
                    "ok_reads = 0\n"
                    "for i in range(8):\n"
                    "    aryama.call('get_tool_result', id=f't{i}')\n"
                    "    ok_reads += 1\n"
                    "budget_code = None\n"
                    "try:\n"
                    "    aryama.call('get_tool_result', id='t8')\n"
                    "except aryama.ReadError as e:\n"
                    "    budget_code = e.code\n"
                    "print(json.dumps({'ok_reads': ok_reads, 'budget': budget_code}))\n"
                )
                rt_res = await ctx_rt.invoke(exec_def, {"code": code})
                rt_json = json.loads(rt_res["stdout"])

                # 11e. Discover
                ctx_disc = make_ctx(github=False)
                disc_docs = await code_workspace.run_workspace(ctx_disc, {"discover": "documents"})
                disc_gh = await code_workspace.run_workspace(ctx_disc, {"discover": "github"})

                ok = (
                    sanitizer_blocked == 4
                    and guest_denied
                    and denied_list == ["denied"] * 5
                    and rt_json == {"ok_reads": 8, "budget": "budget"}
                    and set(disc_docs) == {"search_knowledge_base", "read_space_source"}
                    and disc_gh == {}
                    and ctx_disc.sdk_reads == 0
                )
                record("11_permissions_and_read_budgets", "passed" if ok else "failed", t0, {
                    "sanitizer_blocked": sanitizer_blocked, "guest_denied": guest_denied,
                    "denied_list": denied_list, "runtime_checks": rt_json,
                    "discover_docs": sorted(disc_docs), "discover_gh": disc_gh,
                })
        except Exception as exc:
            record("11_permissions_and_read_budgets", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 12. Output size limits and atomic artifact publication
        t0 = time.perf_counter()
        try:
            # 12a. >8 files rejected
            with patched_workspace_io() as pub_9:
                ctx = make_ctx()
                res_9 = await ctx.invoke(exec_def, {"code": "import aryama\nfor i in range(9):\n    aryama.write(f'f{i}.txt', 'x')"})
                ok_9 = bool(res_9.get("error")) and len(pub_9) == 0

            # 12b. >25 MiB rejected
            with patched_workspace_io() as pub_26m:
                ctx = make_ctx()
                res_26m = await ctx.invoke(exec_def, {"code": "import aryama\naryama.write('a.bin', b'x'*(13*1024*1024))\naryama.write('b.bin', b'x'*(13*1024*1024))"})
                ok_26m = bool(res_26m.get("error")) and len(pub_26m) == 0

            # 12c. Symlink in output dir rejected
            sym_exports: dict[str, bytes] = {}
            res_sym = await asyncio.to_thread(
                code_executor.execute_python_code,
                "import os, aryama\nos.symlink('/etc/passwd', aryama.output('leak.txt'))",
                exports=sym_exports,
            )
            ok_sym = bool(res_sym.get("error")) and len(sym_exports) == 0

            # 12d. Stdout >100 KB truncated
            with patched_workspace_io():
                ctx = make_ctx()
                res_big = await ctx.invoke(exec_def, {"code": "print('A' * 150000)"})
                ok_big = "truncated: exceeded 100KB limit" in res_big.get("stdout", "")

            ok = ok_9 and ok_26m and ok_sym and ok_big
            record("12_output_limits_atomic_publish", "passed" if ok else "failed", t0, {
                "reject_9_files": ok_9, "reject_26mb": ok_26m,
                "reject_symlink": ok_sym, "truncate_100kb_stdout": ok_big,
            })
        except Exception as exc:
            record("12_output_limits_atomic_publish", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

        # 13. Internet isolation and OS hardening (safe, non-invasive checks)
        t0 = time.perf_counter()
        try:
            code_iso = (
                "import json, os, socket, subprocess, urllib.request\n"
                "socket.setdefaulttimeout(1.5)\n"
                "out = {}\n"
                "try:\n"
                "    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\n"
                "    s.settimeout(1.5)\n"
                "    s.sendto(b'\\xaa\\xbb\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x07example\\x03com\\x00\\x00\\x01\\x00\\x01', ('1.1.1.1', 53))\n"
                "    s.recvfrom(512)\n"
                "    out['dns'] = 'REACHABLE'\n"
                "except Exception as e:\n"
                "    out['dns'] = f'blocked:{type(e).__name__}'\n"
                "try:\n"
                "    s_tcp = socket.create_connection(('1.1.1.1', 443), timeout=1.5)\n"
                "    s_tcp.settimeout(1.5)\n"
                "    s_tcp.sendall(b'GET / HTTP/1.0\\r\\n\\r\\n')\n"
                "    data = s_tcp.recv(64)\n"
                "    s_tcp.close()\n"
                "    out['tcp'] = 'blocked:proxy_eof' if data == b'' else 'REACHABLE'\n"
                "except Exception as e:\n"
                "    out['tcp'] = f'blocked:{type(e).__name__}'\n"
                "try:\n"
                "    urllib.request.urlopen('https://1.1.1.1', timeout=1.5)\n"
                "    out['http'] = 'REACHABLE'\n"
                "except Exception as e:\n"
                "    out['http'] = f'blocked:{type(e).__name__}'\n"
                "try:\n"
                "    subprocess.run(['true'], timeout=1.5)\n"
                "    out['fork'] = 'allowed'\n"
                "except Exception as e:\n"
                "    out['fork'] = f'blocked:{type(e).__name__}'\n"
                "env_keys = sorted(os.environ.keys())\n"
                "leaked = [k for k in env_keys if any(s in k.upper() for s in ('KEY','SECRET','TOKEN','PASSWORD','DATABASE'))]\n"
                "out['leaked_env_keys'] = leaked\n"
                "out['proc_self_exists'] = os.path.exists('/proc/self/status')\n"
                "print(json.dumps(out))\n"
            )
            res_iso = await asyncio.to_thread(code_executor.execute_python_code, code_iso)
            if res_iso.get("exit_code") != 0 or not res_iso.get("stdout"):
                record("13_internet_isolation", "failed", t0, {"exit_code": res_iso.get("exit_code"), "error": res_iso.get("error"), "stderr": res_iso.get("stderr")})
            else:
                iso = json.loads(res_iso["stdout"])
                ok = (
                    res_iso.get("exit_code") == 0
                    and iso["dns"].startswith("blocked:")
                    and iso["tcp"].startswith("blocked:")
                    and iso["http"].startswith("blocked:")
                    and iso["leaked_env_keys"] == []
                )
                record("13_internet_isolation", "passed" if ok else "failed", t0, iso)
        except Exception as exc:
            record("13_internet_isolation", "failed", t0, {"exception": f"{type(exc).__name__}: {exc}"})

    return results


# ---------------------------------------------------------------------------
# Phase 2: Latency Benchmarks (Cold + Warm)
# ---------------------------------------------------------------------------
def compute_stats(samples_ms: list[float], failures: int = 0) -> dict[str, Any]:
    total = len(samples_ms) + failures
    if not samples_ms:
        return {
            "samples": total,
            "success": 0,
            "failures": failures,
            "failure_rate_pct": round(100.0 if total else 0.0, 2),
            "mean_ms": None,
            "median_ms": None,
            "p95_ms": None,
            "min_ms": None,
            "max_ms": None,
        }
    s = sorted(samples_ms)
    # Linear interpolation p95 (matches numpy.percentile(..., 95))
    pos = 0.95 * (len(s) - 1)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    p95 = s[lo] if lo == hi else s[lo] + (pos - lo) * (s[hi] - s[lo])
    return {
        "samples": total,
        "success": len(s),
        "failures": failures,
        "failure_rate_pct": round((failures / total) * 100.0, 2) if total else 0.0,
        "mean_ms": round(statistics.mean(s), 3),
        "median_ms": round(statistics.median(s), 3),
        "p95_ms": round(p95, 3),
        "min_ms": round(s[0], 3),
        "max_ms": round(s[-1], 3),
    }


@contextmanager
def instrument_driver(backend: str):
    """Non-invasively record per-phase timings for each driver.run() call."""
    records: list[dict[str, float]] = []

    if backend == "bwrap":
        drv = sandbox_backends.get_sandbox_driver("bwrap")
        orig_run = drv.run
        orig_popen = sandbox_backends.subprocess.Popen
        orig_bounded = drv._bounded_output
        orig_collect = sandbox_backends.outputs_policy.collect
        orig_tempdir = sandbox_backends.tempfile.TemporaryDirectory

        def inst_run(request):
            rec: dict[str, float] = {"stage_ms": 0.0, "create_ms": 0.0, "exec_ms": 0.0, "collect_ms": 0.0, "teardown_ms": 0.0}
            t_start = time.perf_counter()
            t_td_exit = [0.0]

            class TimedTempDir:
                def __init__(self, *a, **kw):
                    self._t0 = time.perf_counter()
                    self._td = orig_tempdir(*a, **kw)
                    self._enter_t = 0.0

                def __enter__(self):
                    res = self._td.__enter__()
                    self._enter_t = time.perf_counter()
                    rec["create_ms"] = (self._enter_t - self._t0) * 1000.0
                    return res

                def __exit__(self, *exc):
                    t0 = time.perf_counter()
                    res = self._td.__exit__(*exc)
                    rec["teardown_ms"] = (time.perf_counter() - t0) * 1000.0
                    t_td_exit[0] = time.perf_counter()
                    return res

            def timed_popen(*a, **kw):
                t_pre = time.perf_counter()
                if rec["stage_ms"] == 0.0 and hasattr(TimedTempDir, "_last_enter"):
                    pass
                p = orig_popen(*a, **kw)
                rec["create_ms"] += (time.perf_counter() - t_pre) * 1000.0
                return p

            def timed_bounded(*a, **kw):
                t0 = time.perf_counter()
                out = orig_bounded(*a, **kw)
                rec["exec_ms"] = (time.perf_counter() - t0) * 1000.0
                return out

            def timed_collect(*a, **kw):
                t0 = time.perf_counter()
                out = orig_collect(*a, **kw)
                rec["collect_ms"] += (time.perf_counter() - t0) * 1000.0
                return out

            sandbox_backends.tempfile.TemporaryDirectory = TimedTempDir
            sandbox_backends.subprocess.Popen = timed_popen
            drv._bounded_output = timed_bounded
            sandbox_backends.outputs_policy.collect = timed_collect
            try:
                res = orig_run(request)
                rec["total_ms"] = (time.perf_counter() - t_start) * 1000.0
                rec["stage_ms"] = max(0.0, rec["total_ms"] - rec["create_ms"] - rec["exec_ms"] - rec["collect_ms"] - rec["teardown_ms"])
                records.append(rec)
                return res
            finally:
                sandbox_backends.tempfile.TemporaryDirectory = orig_tempdir
                sandbox_backends.subprocess.Popen = orig_popen
                drv._bounded_output = orig_bounded
                sandbox_backends.outputs_policy.collect = orig_collect

        drv.run = inst_run
        try:
            yield records
        finally:
            drv.run = orig_run
    else:
        import e2b
        drv = sandbox_backends.get_sandbox_driver("e2b")
        orig_run = drv.run
        orig_run_cmd = sandbox_backends.run_command
        orig_collect = sandbox_backends.outputs_policy.collect

        def inst_run(request):
            rec: dict[str, float] = {"create_ms": 0.0, "mkdir_ms": 0.0, "stage_ms": 0.0, "exec_ms": 0.0, "collect_ms": 0.0, "teardown_ms": 0.0, "api_calls": 0}
            t_start = time.perf_counter()
            orig_create = e2b.Sandbox.create

            @wraps(orig_create)
            def timed_create(*a, **kw):
                t0 = time.perf_counter()
                sb = orig_create(*a, **kw)
                rec["create_ms"] = (time.perf_counter() - t0) * 1000.0
                rec["api_calls"] += 1

                orig_cmd_run = sb.commands.run
                orig_write = sb.files.write
                orig_list = sb.files.list
                orig_read = sb.files.read
                orig_kill = sb.kill

                def w_cmd_run(cmd, *ca, **ckw):
                    rec["api_calls"] += 1
                    if cmd.startswith("mkdir -p"):
                        t1 = time.perf_counter()
                        r = orig_cmd_run(cmd, *ca, **ckw)
                        rec["mkdir_ms"] = (time.perf_counter() - t1) * 1000.0
                        return r
                    return orig_cmd_run(cmd, *ca, **ckw)

                def w_write(*wa, **wkw):
                    rec["api_calls"] += 1
                    t1 = time.perf_counter()
                    r = orig_write(*wa, **wkw)
                    rec["stage_ms"] += (time.perf_counter() - t1) * 1000.0
                    return r

                def w_list(*la, **lkw):
                    rec["api_calls"] += 1
                    return orig_list(*la, **lkw)

                def w_read(*ra, **rkw):
                    rec["api_calls"] += 1
                    return orig_read(*ra, **rkw)

                def w_kill(*ka, **kkw):
                    rec["api_calls"] += 1
                    t1 = time.perf_counter()
                    r = orig_kill(*ka, **kkw)
                    rec["teardown_ms"] = (time.perf_counter() - t1) * 1000.0
                    return r

                sb.commands.run = w_cmd_run
                sb.files.write = w_write
                sb.files.list = w_list
                sb.files.read = w_read
                sb.kill = w_kill
                return sb

            def timed_run_command(*a, **kw):
                t0 = time.perf_counter()
                r = orig_run_cmd(*a, **kw)
                rec["exec_ms"] = (time.perf_counter() - t0) * 1000.0
                return r

            def timed_collect(*a, **kw):
                t0 = time.perf_counter()
                r = orig_collect(*a, **kw)
                rec["collect_ms"] += (time.perf_counter() - t0) * 1000.0
                return r

            e2b.Sandbox.create = timed_create
            sandbox_backends.run_command = timed_run_command
            sandbox_backends.outputs_policy.collect = timed_collect
            try:
                res = orig_run(request)
                rec["total_ms"] = (time.perf_counter() - t_start) * 1000.0
                records.append(rec)
                return res
            finally:
                e2b.Sandbox.create = orig_create
                sandbox_backends.run_command = orig_run_cmd
                sandbox_backends.outputs_policy.collect = orig_collect

        drv.run = inst_run
        try:
            yield records
        finally:
            drv.run = orig_run


async def run_cold_benchmarks(backend: str, iterations: int) -> dict[str, Any]:
    csv_100k = make_synthetic_csv(4000)  # ~102 KB
    csv_5k = make_synthetic_csv(5000)    # ~128 KB

    workloads = [
        ("python_startup", "pass", [], None),
        ("simple_exec", "print(2 + 2)", [], "4"),
        ("file_staging_100kb", "import aryama\nprint(len(aryama.read('f-100k', limit=200000)))", ["f-100k"], None),
        ("single_tool_call", "import aryama\nprint(aryama.call('get_tool_result', id='t1')['result'])", [], "t2"),
        (
            "three_seq_tool_calls",
            "import aryama\na=aryama.call('get_tool_result',id='t1')['result']\nb=aryama.call('get_tool_result',id='t2')['result']\nc=aryama.call('get_tool_result',id='t3')['result']\nprint(a,b,c)",
            [],
            "t2 99 17",
        ),
        (
            "three_par_tool_calls",
            "import aryama\nrows=aryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in ('t1','t2','t3')])\nprint(' '.join(r['result'] for r in rows))",
            [],
            "t2 99 17",
        ),
        (
            "dependent_tool_chain",
            "import aryama\nfirst=aryama.call('get_tool_result',id='t1')\nrows=aryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in (first['result'],'t3')])\nprint(sum(int(r['result']) for r in rows))",
            [],
            "116",
        ),
        (
            "pandas_csv",
            "import aryama, pandas as pd\ndf=pd.read_csv(aryama.path('f-5k'))\nagg=df.groupby('month')['revenue'].agg(['sum','mean','count'])\nagg.to_csv(aryama.output('agg.csv'))\nprint(len(df))",
            ["f-5k"],
            "5000",
        ),
        (
            "matplotlib_chart",
            "import aryama, matplotlib.pyplot as plt\nfig,ax=plt.subplots(figsize=(5,3))\nax.plot([1,2,3,4],[10,25,18,32])\nax.plot([1,2,3,4],[12,20,24,28])\nfig.savefig(aryama.output('chart.png'))\nprint('plotted')",
            [],
            "plotted",
        ),
    ]

    out: dict[str, Any] = {"workloads": {}, "phases": {}, "simulated_io_concurrency": {}}
    staged_map = {"f-100k": ("sales_100k.csv", csv_100k), "f-5k": ("sales_5k.csv", csv_5k)}

    all_create, all_mkdir, all_stage, all_collect, all_teardown, all_api_calls = [], [], [], [], [], []

    with patched_backend(backend), patched_workspace_io(staged_map):
        # 1 unmeasured warmup for bwrap page cache
        if backend == "bwrap":
            await code_workspace.run_workspace(make_ctx(), {"code": "print(1)"})

        for w_name, code, files, expected_stdout in workloads:
            total_samples: list[float] = []
            phase_rows: list[dict[str, float]] = []
            failures = 0
            print(f"  [{backend}] cold {w_name} ({iterations} iters)...")
            for _ in range(iterations):
                ctx = make_ctx()
                with instrument_driver(backend) as recs:
                    t0 = time.perf_counter()
                    try:
                        res = await code_workspace.run_workspace(ctx, {"code": code, "files": files})
                        elapsed = (time.perf_counter() - t0) * 1000.0
                        ok = res.get("exit_code") == 0 and not res.get("error")
                        if expected_stdout is not None:
                            ok = ok and res.get("stdout") == expected_stdout
                        if ok:
                            total_samples.append(elapsed)
                            if recs:
                                phase_rows.append(recs[0])
                        else:
                            failures += 1
                    except Exception:
                        failures += 1

            phase_summary = {}
            if phase_rows:
                for k in phase_rows[0]:
                    if k == "api_calls":
                        phase_summary[k] = round(statistics.mean(r[k] for r in phase_rows), 1)
                    else:
                        phase_summary[k] = compute_stats([r[k] for r in phase_rows])
                all_create.extend(r["create_ms"] for r in phase_rows)
                all_teardown.extend(r["teardown_ms"] for r in phase_rows)
                if "mkdir_ms" in phase_rows[0]:
                    all_mkdir.extend(r["mkdir_ms"] for r in phase_rows)
                if files:
                    all_stage.extend(r["stage_ms"] for r in phase_rows)
                if w_name in ("pandas_csv", "matplotlib_chart"):
                    all_collect.extend(r["collect_ms"] for r in phase_rows)
                if "api_calls" in phase_rows[0]:
                    all_api_calls.extend(r["api_calls"] for r in phase_rows)

            out["workloads"][w_name] = {
                "total": compute_stats(total_samples, failures),
                "phases": phase_summary,
            }

        out["phases"] = {
            "sandbox_create": compute_stats(all_create),
            "file_staging_with_input": compute_stats(all_stage),
            "artifact_collection_with_outputs": compute_stats(all_collect),
            "sandbox_teardown": compute_stats(all_teardown),
            **({"mkdir_setup": compute_stats(all_mkdir)} if all_mkdir else {}),
            **({"mean_api_calls_per_run": round(statistics.mean(all_api_calls), 2)} if all_api_calls else {}),
        }

        # Separated simulated-IO concurrency test (n=5, 50ms async handler per call)
        io_n = min(5, iterations)
        for mode in ("seq_3_io50ms", "par_3_io50ms"):
            samples = []
            fails = 0
            for _ in range(io_n):
                ctx = make_ctx()

                async def io_invoke(op, params, **kwargs):
                    if op.name == "read_space_source":
                        await asyncio.sleep(0.05)
                        return {"doc": params["document_name"]}
                    return {}

                ctx.invoke = io_invoke
                code = (
                    "import aryama\n"
                    + (
                        "for n in ('a','b','c'):\n    aryama.call('read_space_source', document_name=n)\nprint('ok')"
                        if mode == "seq_3_io50ms"
                        else "aryama.call_many([{'tool':'read_space_source','args':{'document_name':n}} for n in ('a','b','c')])\nprint('ok')"
                    )
                )
                t0 = time.perf_counter()
                res = await code_workspace.run_workspace(ctx, {"code": code})
                dt = (time.perf_counter() - t0) * 1000.0
                if res.get("exit_code") == 0 and res.get("stdout") == "ok":
                    samples.append(dt)
                else:
                    fails += 1
            out["simulated_io_concurrency"][mode] = compute_stats(samples, fails)

    return out


async def run_warm_benchmarks(backend: str, iterations: int) -> dict[str, Any]:
    out: dict[str, Any] = {}
    csv_100k = make_synthetic_csv(4000)
    csv_5k = make_synthetic_csv(5000)
    runner_bytes = code_executor.RUNNER.read_bytes()
    aryama_bytes = code_executor.RUNNER.with_name("aryama.py").read_bytes()

    if backend == "e2b":
        from e2b import Sandbox
        from app.tools.e2b_reads import run_command as e2b_run_command
        from app.tools.sandbox_backends import SandboxRequest

        sandbox = Sandbox.create(
            template=settings.E2B_TEMPLATE,
            api_key=settings.E2B_API_KEY.get_secret_value(),
            timeout=max(settings.E2B_TIMEOUT_SECONDS, 180),
            allow_internet_access=False,
            network={"allow_public_traffic": False},
        )
        try:
            work = "/tmp/aryama/work"
            inp = "/tmp/aryama/input"
            out_dir = "/tmp/aryama/output"
            sandbox.commands.run(f"mkdir -p {work}/_auto_plots {work}/.mpl_config {inp} {out_dir}")
            sandbox.files.write(f"{work}/_runner.py", runner_bytes.decode("utf-8"))
            sandbox.files.write(f"{work}/aryama.py", aryama_bytes.decode("utf-8"))
            sandbox.files.write(f"{inp}/sales_5k.csv", csv_5k)
            sandbox.files.write(
                f"{inp}/index.json",
                json.dumps([{"id": "f-5k", "name": "sales_5k.csv", "path": f"{inp}/sales_5k.csv"}]),
            )
            sandbox.files.write(f"{inp}/results.json", "[]")

            envs = {
                "MPLCONFIGDIR": f"{work}/.mpl_config",
                "OPENBLAS_NUM_THREADS": "1",
                "PLOT_PREFIX": "warm",
                "CODE_EXEC_MEMORY_LIMIT_MB": str(settings.CODE_EXEC_MEMORY_LIMIT_MB),
                "ARYAMA_INPUT_DIR": inp,
                "ARYAMA_OUTPUT_DIR": out_dir,
                "PYTHONPATH": work,
            }

            # 1. Warm file staging 100 KB (1 warmup + N)
            sandbox.files.write(f"{inp}/warm_100k.csv", csv_100k)
            s_stage = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                sandbox.files.write(f"{inp}/warm_100k.csv", csv_100k)
                s_stage.append((time.perf_counter() - t0) * 1000.0)
            out["warm_file_staging_100kb"] = compute_stats(s_stage)

            # Batch vs serial staging experiment (5 files)
            batch_entries = [{"path": f"{inp}/batch_{i}.txt", "data": f"payload-{i}".encode()} for i in range(5)]
            s_serial5, s_batch5 = [], []
            for _ in range(min(5, iterations)):
                t0 = time.perf_counter()
                for e in batch_entries:
                    sandbox.files.write(e["path"], e["data"])
                s_serial5.append((time.perf_counter() - t0) * 1000.0)
                t0 = time.perf_counter()
                sandbox.files.write_files(batch_entries)
                s_batch5.append((time.perf_counter() - t0) * 1000.0)
            out["warm_stage_5files_serial"] = compute_stats(s_serial5)
            out["warm_stage_5files_write_files"] = compute_stats(s_batch5)

            # 2. Warm python startup
            sandbox.commands.run("python3 -c 'pass'")
            s_py = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                sandbox.commands.run("python3 -c 'pass'")
                s_py.append((time.perf_counter() - t0) * 1000.0)
            out["warm_python_startup"] = compute_stats(s_py)

            # Helper to run warm _runner.py scripts with optional broker
            async def run_warm_script(script_code: str, *, with_broker: bool = False):
                sandbox.files.write(f"{work}/script.py", script_code)
                req = SandboxRequest(
                    input_files={},
                    work_files={},
                    prefix="warm",
                    timeout_seconds=14,
                    output_limit=100_000,
                    collect_exports=False,
                    collect_images=False,
                    image_extensions=frozenset({".png"}),
                )

                def exec_fn(channel=None, control=None):
                    r = SandboxRequest(
                        input_files={},
                        work_files={},
                        prefix="warm",
                        timeout_seconds=14,
                        output_limit=100_000,
                        collect_exports=False,
                        collect_images=False,
                        image_extensions=frozenset({".png"}),
                        channel=channel,
                        control=control,
                    )
                    return e2b_run_command(sandbox.commands, f"python3 {work}/_runner.py", r, cwd=work, envs=envs, timeout=14)

                ctx = make_ctx()
                t0 = time.perf_counter()
                if with_broker:
                    res = await workspace_reads.run_with_reads(ctx, [], exec_fn)
                else:
                    res = await asyncio.to_thread(exec_fn)
                wall_ms = (time.perf_counter() - t0) * 1000.0
                return res.exit_code, res.stdout.decode("utf-8", errors="replace").strip(), wall_ms

            # 3. Warm simple exec
            await run_warm_script("print(2 + 2)")
            s_simple = []
            for _ in range(iterations):
                code, stdout, ms = await run_warm_script("print(2 + 2)")
                if code == 0 and stdout == "4":
                    s_simple.append(ms)
            out["warm_simple_exec"] = compute_stats(s_simple)

            # 4-7. Warm RPC workloads (capturing both total command wall time & in-script RPC time)
            rpc_cases = [
                ("warm_single_tool_call", "import aryama, time\nt0=time.perf_counter()\nr=aryama.call('get_tool_result', id='t1')['result']\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_three_seq_tool_calls", "import aryama, time\nt0=time.perf_counter()\nfor k in ('t1','t2','t3'):\n    aryama.call('get_tool_result', id=k)\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_three_par_tool_calls", "import aryama, time\nt0=time.perf_counter()\naryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in ('t1','t2','t3')])\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_dependent_tool_chain", "import aryama, time\nt0=time.perf_counter()\nf=aryama.call('get_tool_result', id='t1')\naryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in (f['result'],'t3')])\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
            ]
            for name, code in rpc_cases:
                await run_warm_script(code, with_broker=True)
                walls, rpcs = [], []
                for _ in range(iterations):
                    ec, stdout, ms = await run_warm_script(code, with_broker=True)
                    if ec == 0:
                        walls.append(ms)
                        rpcs.append(float(stdout))
                out[name] = compute_stats(walls)
                out[f"{name}_inscript_rpc"] = compute_stats(rpcs)

            # 8. Warm pandas
            pandas_code = (
                "import aryama, pandas as pd\n"
                "df=pd.read_csv(aryama.path('sales_5k.csv'))\n"
                "df.groupby('month')['revenue'].agg(['sum','mean','count']).to_csv(aryama.output('agg.csv'))\n"
                "print(len(df))\n"
            )
            await run_warm_script(pandas_code)
            s_pd = []
            for _ in range(iterations):
                ec, stdout, ms = await run_warm_script(pandas_code)
                if ec == 0 and stdout == "5000":
                    s_pd.append(ms)
            out["warm_pandas_csv"] = compute_stats(s_pd)

            # 9. Warm matplotlib (warm cache vs fresh cache)
            mpl_code = (
                "import aryama, matplotlib.pyplot as plt\n"
                "fig,ax=plt.subplots(figsize=(5,3))\nax.plot([1,2,3,4],[10,25,18,32])\n"
                "fig.savefig(aryama.output('chart.png'))\nprint('ok')\n"
            )
            await run_warm_script(mpl_code)
            s_mpl_warm = []
            for _ in range(iterations):
                ec, stdout, ms = await run_warm_script(mpl_code)
                if ec == 0 and stdout == "ok":
                    s_mpl_warm.append(ms)
            out["warm_matplotlib_cached_font"] = compute_stats(s_mpl_warm)

            s_mpl_fresh = []
            for i in range(min(5, iterations)):
                sandbox.commands.run(f"rm -rf {work}/.mpl_config/*")
                ec, stdout, ms = await run_warm_script(mpl_code)
                if ec == 0 and stdout == "ok":
                    s_mpl_fresh.append(ms)
            out["warm_matplotlib_fresh_font"] = compute_stats(s_mpl_fresh)

            # 10. Warm artifact collection (agg.csv + chart.png)
            s_coll = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                ex = sandbox_outputs.collect(
                    sandbox_outputs.remote_files(sandbox.files, out_dir),
                    lambda p, sz: sandbox_outputs.remote_read(sandbox.files, p, sz),
                )
                s_coll.append((time.perf_counter() - t0) * 1000.0)
            out["warm_artifact_collect"] = compute_stats(s_coll)
        finally:
            sandbox.kill()
    else:
        # Bubblewrap warm microbenchmarks
        with tempfile.TemporaryDirectory(prefix="aryama-warm-") as td:
            root = Path(td)
            s_stage = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                (root / "w.csv").write_bytes(csv_100k)
                s_stage.append((time.perf_counter() - t0) * 1000.0)
            out["warm_file_staging_100kb"] = compute_stats(s_stage)

        # Warm bwrap python startup (minimal bwrap invocation)
        drv = sandbox_backends.get_sandbox_driver("bwrap")
        with tempfile.TemporaryDirectory(prefix="aryama-warm-bw-") as td:
            root = Path(td)
            (root / "work").mkdir()
            (root / "work" / "_runner.py").write_text("pass\n")
            cmd = drv._command(root / "work", "warm")
            import subprocess
            subprocess.run(cmd, env={}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
            s_py = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                subprocess.run(cmd, env={}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
                s_py.append((time.perf_counter() - t0) * 1000.0)
            out["warm_python_startup"] = compute_stats(s_py)

        # In-script RPC RTT inside Bubblewrap
        with patched_backend("bwrap"), patched_workspace_io():
            rpc_cases = [
                ("warm_single_tool_call_inscript_rpc", "import aryama, time\nt0=time.perf_counter()\naryama.call('get_tool_result', id='t1')\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_three_seq_tool_calls_inscript_rpc", "import aryama, time\nt0=time.perf_counter()\nfor k in ('t1','t2','t3'):\n    aryama.call('get_tool_result', id=k)\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_three_par_tool_calls_inscript_rpc", "import aryama, time\nt0=time.perf_counter()\naryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in ('t1','t2','t3')])\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
                ("warm_dependent_tool_chain_inscript_rpc", "import aryama, time\nt0=time.perf_counter()\nf=aryama.call('get_tool_result', id='t1')\naryama.call_many([{'tool':'get_tool_result','args':{'id':k}} for k in (f['result'],'t3')])\nprint(f'{(time.perf_counter()-t0)*1000:.3f}')"),
            ]
            for name, code in rpc_cases:
                rpcs = []
                for _ in range(iterations):
                    res = await code_workspace.run_workspace(make_ctx(), {"code": code})
                    if res.get("exit_code") == 0:
                        rpcs.append(float(res["stdout"]))
                out[name] = compute_stats(rpcs)

        # Warm artifact collection on local disk
        with tempfile.TemporaryDirectory(prefix="aryama-coll-") as td:
            root = Path(td)
            (root / "work").mkdir()
            (root / "output").mkdir()
            (root / "output" / "agg.csv").write_bytes(b"a,b\n1,2\n" * 100)
            (root / "output" / "chart.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 15000)
            s_coll = []
            for _ in range(iterations):
                t0 = time.perf_counter()
                files = list(sandbox_outputs.local_files(root))
                sandbox_outputs.collect((f for f in files if f[1].parent == root / "output"), sandbox_outputs.local_read)
                s_coll.append((time.perf_counter() - t0) * 1000.0)
            out["warm_artifact_collect"] = compute_stats(s_coll)

    return out


async def main_async(args) -> dict[str, Any]:
    backends = [b.strip() for b in args.backends.split(",") if b.strip()]
    if "e2b" in backends:
        _install_e2b_tracker()

    report: dict[str, Any] = {
        "metadata": {
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "python": platform.python_version(),
            "platform": platform.platform(),
            "cpu_count": os.cpu_count(),
            "e2b_template": settings.E2B_TEMPLATE,
            "e2b_timeout_seconds": settings.E2B_TIMEOUT_SECONDS,
            "iterations": args.iterations,
            "backends": backends,
        },
        "phase1_verification": {},
        "phase2_cold": {},
        "phase2_warm": {},
    }

    if args.phase in ("verify", "all"):
        for b in backends:
            print(f"\n=== Phase 1 Verification: {b} ===")
            report["phase1_verification"][b] = await verify_backend(b)

    if args.phase in ("benchmark", "all"):
        for b in backends:
            print(f"\n=== Phase 2 Cold Benchmarks: {b} ===")
            report["phase2_cold"][b] = await run_cold_benchmarks(b, args.iterations)
            print(f"\n=== Phase 2 Warm Benchmarks: {b} ===")
            report["phase2_warm"][b] = await run_warm_benchmarks(b, args.iterations)

    if "e2b" in backends:
        report["e2b_usage_audit"] = sweep_e2b_sandboxes()
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--phase", choices=["verify", "benchmark", "all"], default="all")
    parser.add_argument("--backends", default="bwrap,e2b")
    parser.add_argument("--iterations", type=int, default=10)
    parser.add_argument("--output", default="../docs/hybrid-sandbox-benchmark-results.json")
    args = parser.parse_args()

    result = asyncio.run(main_async(args))
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"\nWrote results to {out_path}")
    if "e2b_usage_audit" in result:
        print("E2B audit:", json.dumps(result["e2b_usage_audit"]))


if __name__ == "__main__":
    main()
