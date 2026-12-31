import time


DEFAULT_TOOL_CAPS: dict[str, int] = {
    "execute_python_code": 6,
    "search_web": 6,
}


class LoopBudgetExceededException(Exception):
    pass


class LoopLimiter:
    def __init__(
        self,
        max_turns: int = 12,
        *,
        max_calls_per_round: int = 12,
        tool_caps: dict[str, int] | None = None,
        deadline_seconds: float | None = None,
    ):
        self.max_turns = max_turns
        self.max_calls_per_round = max_calls_per_round
        self.tool_caps = dict(DEFAULT_TOOL_CAPS if tool_caps is None else tool_caps)
        self.deadline_seconds = deadline_seconds
        self.current_turn = 0
        self.tool_counts: dict[str, int] = {}
        self.started_at: float = time.perf_counter()

    @property
    def remaining(self) -> int:
        return max(0, self.max_turns - self.current_turn)

    @property
    def deadline_exceeded(self) -> bool:
        if self.deadline_seconds is None or self.deadline_seconds <= 0:
            return False
        return (time.perf_counter() - self.started_at) >= self.deadline_seconds

    def reserve(self, cost: int) -> bool:
        if not 0 <= cost <= self.remaining:
            return False
        self.current_turn += cost
        return True

    def reserve_round(self, cost: int = 1) -> bool:
        return self.reserve(cost)

    def tool_cap_remaining(self, tool_name: str) -> int | None:
        cap = self.tool_caps.get(tool_name)
        if cap is None:
            return None
        return max(0, cap - self.tool_counts.get(tool_name, 0))

    def exhausted_tools(self) -> set[str]:
        return {
            name for name, cap in self.tool_caps.items()
            if self.tool_counts.get(name, 0) >= cap
        }

    def increment(self) -> None:
        if not self.reserve(1):
            raise LoopBudgetExceededException(
                f"Agent turn budget exceeded ({self.max_turns} max tool rounds reached). "
                "Halting recursive loop to prevent infinite execution and token drain."
            )

    def reset(self) -> None:
        self.current_turn = 0
        self.tool_counts.clear()
        self.started_at = time.perf_counter()
