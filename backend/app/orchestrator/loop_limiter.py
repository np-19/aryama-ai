class LoopBudgetExceededException(Exception):
    pass

class LoopLimiter:
    def __init__(self, max_turns: int = 5):
        self.max_turns = max_turns
        self.current_turn = 0

    @property
    def remaining(self) -> int:
        return max(0, self.max_turns - self.current_turn)

    def reserve(self, cost: int) -> bool:
        if not 0 <= cost <= self.remaining:
            return False
        self.current_turn += cost
        return True

    def increment(self) -> None:
        if not self.reserve(1):
            raise LoopBudgetExceededException(
                f"Agent turn budget exceeded ({self.max_turns} max tool executions reached). "
                "Halting recursive loop to prevent infinite execution and token drain."
            )

    def reset(self) -> None:
        self.current_turn = 0
