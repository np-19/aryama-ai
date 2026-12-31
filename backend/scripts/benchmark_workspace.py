"""Run from backend with PYTHONPATH=. .venv/bin/python scripts/benchmark_workspace.py."""
import argparse
import asyncio
import json
import time
from unittest.mock import AsyncMock
from app.core.config import settings
from app.orchestrator import agent  # register the same tools as real turns
from app.orchestrator.loop_limiter import LoopLimiter
from app.orchestrator.registry import tool_registry
from app.orchestrator.retrieval_policy import RetrievalPolicy
from app.orchestrator.tool_executor import ToolExecutor
from app.orchestrator.turn_state import TurnState
from app.presentation.compact import estimate_tokens
from app.providers import LLMToolDeclaration


def schema_cost(declarations):
    payload = [tool.to_openai_schema() for tool in declarations]
    return estimate_tokens({"content": json.dumps(payload, separators=(",", ":"))})


async def exercise(executor):
    """Use synthetic chat history only, with the configured driver and real broker."""
    executor.record_tool_audit = AsyncMock()
    executor.turn.model.tool_index = {
        "t1": {"name": "clock", "result": "t2"},
        "t2": {"name": "calculator", "result": "42"},
        "t3": {"name": "calculator", "result": "17"},
    }
    code = """
import aryama
first = aryama.call("get_tool_result", id="t1")
rows = aryama.call_many([{"tool": "get_tool_result", "args": {"id": key}}
                         for key in (first["result"], "t3")])
print(sum(int(row["result"]) for row in rows))
"""
    start = time.perf_counter()
    result = await executor.invoke(tool_registry.get_definition("execute_python_code"), {"code": code})
    if result.get("stdout") != "59" or executor.sdk_reads != 3:
        raise RuntimeError(result.get("error", "Unexpected workspace result"))
    print(f"{settings.CODE_EXEC_BACKEND} dependent and batched reads: {time.perf_counter()-start:.3f}s")
    print("Synthetic history, no provider calls or audit persistence")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exercise", action="store_true", help="Run synthetic data in the configured sandbox (may bill Vercel Sandbox)")
    options = parser.parse_args()
    turn = TurnState(mem_ctx={"memory_enabled": True})
    turn.model.tool_index = {"t1.1": {}}
    executor = ToolExecutor(turn, LoopLimiter(), "account", "chat", "space", "turn",
                            RetrievalPolicy(in_space=True, github=True))
    full = [LLMToolDeclaration(name=d.name, description=d.description, parameters=d.parameters_schema)
            for d in tool_registry.definitions() if executor.allowed(d.scope)]
    hybrid = executor.declarations()
    print("All current schemas", len(full), schema_cost(full))
    print("Hybrid declarations", len(hybrid), schema_cost(hybrid))
    print("Estimated tokens using chars/4, excluding prompts and SDK discovery")
    if options.exercise:
        asyncio.run(exercise(executor))


if __name__ == "__main__":
    main()
