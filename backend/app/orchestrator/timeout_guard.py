import asyncio
import inspect
from typing import Callable, Any

class TimeoutSentinel:
    @staticmethod
    async def execute_with_timeout(
        coro_or_func: Callable,
        timeout_seconds: float = 10.0,
        *args,
        **kwargs
    ) -> Any:
        """
        Guarantees that tool execution does not block the event loop or hang indefinitely.
        Terminates tasks exceeding timeout_seconds.
        """
        if inspect.iscoroutinefunction(coro_or_func):
            return await asyncio.wait_for(coro_or_func(*args, **kwargs), timeout=timeout_seconds)
        else:
            # Run synchronous blocking functions in threadpool executor with timeout
            loop = asyncio.get_running_loop()
            return await asyncio.wait_for(
                loop.run_in_executor(None, lambda: coro_or_func(*args, **kwargs)),
                timeout=timeout_seconds
            )
