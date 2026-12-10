class LoopBudgetExceededException(Exception):
    pass

class LoopLimiter:
    def __init__(self, max_turns: int = 5):
        self.max_turns = max_turns
        self.current_turn = 0

    def increment(self) -> None:
        self.current_turn += 1
        if self.current_turn > self.max_turns:
            raise LoopBudgetExceededException(
                f"Agent turn budget exceeded ({self.max_turns} max tool executions reached). "
                "Halting recursive loop to prevent infinite execution and token drain."
            )

    def reset(self) -> None:
        self.current_turn = 0
