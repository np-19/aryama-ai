"""Run Python for the CodeEditor's Run button in ```view blocks.

Signed-in users only. The code runs in the same sandbox as the
execute_python_code tool (no network or shell, CPU/memory/file caps), off the
event loop. A small per-user limit stops one user flooding the executor.
"""
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.api.auth import get_current_user
from app.db.models import User
from app.tools.code_executor import execute_python_code

router = APIRouter(prefix="/code", tags=["code"])

MAX_CODE_CHARS = 20_000
RUNS_PER_MINUTE = 10
_recent_runs: Dict[str, Deque[float]] = defaultdict(deque)


class RunRequest(BaseModel):
    code: str = Field(min_length=1, max_length=MAX_CODE_CHARS)


def check_rate(user_id: str, now: float | None = None) -> None:
    """Allow RUNS_PER_MINUTE runs per user in any 60 s window."""
    now = time.monotonic() if now is None else now
    runs = _recent_runs[user_id]
    while runs and now - runs[0] > 60:
        runs.popleft()
    if len(runs) >= RUNS_PER_MINUTE:
        raise HTTPException(status_code=429, detail="Too many runs. Wait a minute and try again.")
    runs.append(now)


@router.post("/run")
async def run_code(body: RunRequest, current_user: User = Depends(get_current_user)) -> Dict[str, Any]:
    check_rate(str(current_user.id))
    return await run_in_threadpool(execute_python_code, body.code)
