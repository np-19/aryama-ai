"""
Render eval, step 1: collect replies from the real models.

Runs every prompt in prompts.json through the real AgentOrchestrator (the
production system prompt with RENDER_GUIDE and the real tools) and writes one
JSON line per reply. Step 2 checks the blocks with the frontend's own parser:

  cd frontend && node evals/renderEval.mjs ../backend/evals/render_eval/results/<file>.jsonl

Usage (from backend/):
  PYTHONPATH=. .venv/bin/python evals/render_eval/run.py \
      --models gemini-3.5-flash-lite nvidia-nemotron-3.5-super-vl-120b \
      --rpm 8 --out evals/render_eval/results/replies.jsonl

Modes:
  normal (default)  the signed-in prompt. A fake user with memory off; the DB
                    reads, the audit log and turn saving are stubbed, so no DB
                    is needed and nothing is written.
  guest             the guest prompt (clock + calculator only). Guest turn
                    saving is stubbed.

This calls the real model APIs with the keys in .env (free tiers only: use
--rpm 8 for Gemini). Tools the model calls also run for real (web search,
the Python sandbox).
"""

import argparse
import asyncio
import json
import time
import uuid
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import AsyncMock, patch

HERE = Path(__file__).parent

EMPTY_MEMORY = {"memory_enabled": False, "core_profile": "", "space_profile": "", "recent_digest": "", "references": []}
EMPTY_SCOPE = {"space_name": None, "space_instruction": "", "space_files": [], "session_files": [],
               "always_search_kb": True, "strict_kb_only": False}


def stubs(mode: str) -> ExitStack:
    """Patches that keep the eval off the databases and stop it saving anything."""
    stack = ExitStack()
    agent = "app.orchestrator.agent.AgentOrchestrator"
    stack.enter_context(patch(f"{agent}._persist_turn", AsyncMock(return_value=None)))
    stack.enter_context(patch("app.db.mongo.append_guest_turn", AsyncMock(return_value=None)))
    if mode == "normal":
        stack.enter_context(patch(f"{agent}._build_memory_context", AsyncMock(side_effect=lambda: dict(EMPTY_MEMORY, references=[]))))
        stack.enter_context(patch(f"{agent}._fetch_space_and_session_context", AsyncMock(side_effect=lambda: dict(EMPTY_SCOPE))))
        stack.enter_context(patch("app.orchestrator.agent.AuditLogger.log_call", AsyncMock(return_value=None)))
    return stack


async def run_one(model: str, case: dict, mode: str) -> dict:
    from app.orchestrator.agent import AgentOrchestrator

    user_id = None if mode == "guest" else str(uuid.uuid4())
    orch = AgentOrchestrator(db=None, session_id=str(uuid.uuid4()), user_id=user_id, model_id=model)
    text, tools, tool_args, error, usage = [], [], [], None, None
    started = time.perf_counter()
    try:
        async for raw in orch.run_stream(case["prompt"]):
            if not raw.startswith("data: "):
                continue
            event = json.loads(raw[6:])
            kind = event.get("type")
            if kind == "token":
                text.append(event.get("text") or "")
            elif kind == "tool_start":
                tools.append(event.get("tool"))
                tool_args.append({"tool": event.get("tool"), "args": event.get("args")})
            elif kind == "error":
                error = event.get("message")
            elif kind in ("usage", "done") and event.get("usage"):
                usage = event["usage"]
    except Exception as exc:  # keep going; the checker reports it
        error = f"{type(exc).__name__}: {exc}"
    return {
        "model": model,
        "mode": mode,
        "id": case["id"],
        "expect": case["expect"],
        "prompt": case["prompt"],
        "text": "".join(text),
        "tools": tools,
        "tool_args": tool_args,
        "usage": usage,
        "error": error,
        "ms": round((time.perf_counter() - started) * 1000),
    }


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", nargs="+", required=True)
    parser.add_argument("--out", default=str(HERE / "results" / "replies.jsonl"))
    parser.add_argument("--prompts", default=str(HERE / "prompts.json"))
    parser.add_argument("--only", nargs="*", help="prompt ids or id prefixes to run (default: all)")
    parser.add_argument("--repeat", type=int, default=1, help="runs per prompt")
    parser.add_argument("--concurrency", type=int, default=3)
    parser.add_argument("--rpm", type=float, default=0, help="max turns started per minute per model (Gemini free tier: 8)")
    parser.add_argument("--mode", default="normal", choices=["normal", "guest"])
    args = parser.parse_args()

    cases = json.loads(Path(args.prompts).read_text())
    if args.only:
        cases = [c for c in cases if any(c["id"] == o or c["id"].startswith(o) for o in args.only)]
    jobs = [(m, c) for m in args.models for c in cases for _ in range(args.repeat)]

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    gate = asyncio.Semaphore(args.concurrency)
    pace_locks = {m: asyncio.Lock() for m in args.models}
    next_slot = {m: 0.0 for m in args.models}
    done = 0

    async def pace(model: str) -> None:
        # A turn may make several model calls (tools), so this is a turn rate, not a request rate.
        if args.rpm <= 0:
            return
        async with pace_locks[model]:
            wait = next_slot[model] - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            next_slot[model] = time.monotonic() + 60.0 / args.rpm

    async def guarded(model: str, case: dict) -> dict:
        nonlocal done
        await pace(model)
        async with gate:
            result = await run_one(model, case, args.mode)
        done += 1
        calls = (result["usage"] or {}).get("llm_calls", "?")
        status = f"error: {result['error'][:120]}" if result["error"] else f"{len(result['text'])} chars, {calls} calls"
        print(f"[{done}/{len(jobs)}] {model} {case['id']}: {status} in {result['ms']} ms", flush=True)
        return result

    with stubs(args.mode):
        results = await asyncio.gather(*(guarded(m, c) for m, c in jobs))

    with out.open("w") as handle:
        for result in results:
            handle.write(json.dumps(result, ensure_ascii=False) + "\n")
    calls = sum(int((r["usage"] or {}).get("llm_calls") or 0) for r in results)
    print(f"wrote {len(results)} replies to {out} ({calls} model calls)")


if __name__ == "__main__":
    asyncio.run(main())
