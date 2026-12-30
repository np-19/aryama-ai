import math
import random

import httpx


def retry_delay(retry_index: int, base: float, cap: float) -> float:
    upper = min(cap, base * 2 ** retry_index)
    return math.ceil(upper * (0.5 + random.random() * 0.5) * 1000) / 1000


def is_transient_gemini_status(status: int) -> bool:
    return status in (408, 429, 500, 502, 503, 504)


def is_transient_gemini_error(error: Exception) -> bool:
    status = getattr(error, "code", None)
    if type(status) is int:
        return is_transient_gemini_status(status)
    return isinstance(error, (httpx.TransportError, TimeoutError, ConnectionError))
