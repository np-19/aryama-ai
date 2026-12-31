"""Run from backend with PYTHONPATH=. .venv/bin/python scripts/benchmark_workspace.py."""
import json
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


def main():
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


if __name__ == "__main__":
    main()
