"""Host-side workspace reads. Treat every byte on the private channel as untrusted."""
import asyncio
from contextlib import suppress
import json
import socket
import time

from app.core.config import settings
from app.orchestrator.registry import tool_registry
from app.tools.sandbox_control import ExecutionControl
from app.tools.workspace_protocol import MAX_REQUEST, MAX_RESULT, MAX_REPLY

MAX_READS = 8


def permitted(ctx, op, *, runtime=False, args=None):
    if not ctx.user_id or not op.is_safe or op.workspace == "none" or not ctx.allowed(op.scope):
        return False
    if op.app and op.app not in ctx.enabled_apps:
        return False
    if op.name == "search_web" and ctx.search_unavailable:
        return False
    if runtime and (settings.CODE_EXEC_BACKEND not in {"bwrap", "vercel"} or op.workspace != "runtime"):
        return False
    return op.name != "read_space_source" or (args or {}).get("mode", "text") == "text"


def capabilities(ctx, *, runtime=False):
    return {d.name: d for d in tool_registry.definitions() if permitted(ctx, d, runtime=runtime)}


def validate(ctx, request, *, runtime=False):
    if not isinstance(request, dict) or request.keys() - {"tool", "args"}:
        raise ValueError("Expected {tool, args}")
    name = request.get("tool")
    op = tool_registry.get_definition(name) if isinstance(name, str) else None
    args = request.get("args", {})
    if not op or not isinstance(args, dict) or not permitted(ctx, op, runtime=runtime, args=args):
        raise ValueError("Operation unavailable")
    if args.keys() - op.parameters_model.model_fields.keys():
        raise ValueError("Operation or arguments unavailable")
    params = op.parameters_model.model_validate(args).model_dump(exclude_unset=True)
    return op, params


def reserve(ctx, count):
    if ctx.sdk_reads + count > MAX_READS:
        raise ValueError("Turn read budget exceeded")
    ctx.sdk_reads += count


async def read(ctx, op, params, activity, *, runtime=False):
    start = time.perf_counter()
    failed = True
    try:
        result = await ctx.invoke(op, params, runtime=True) if runtime else await ctx.invoke(op, params)
        if len(json.dumps(result, allow_nan=False)) > MAX_RESULT:
            raise ValueError("Narrow the SDK request")
        failed = any(isinstance(row, dict) and "error" in row
                     for row in (result if isinstance(result, list) else [result]))
        if failed and runtime:
            raise ValueError("Read failed")
        return result
    finally:
        activity.append({"tool": op.name, "ms": round((time.perf_counter()-start)*1000), "failed": failed})
        await ctx.record_tool_audit(op.name, {}, {"runtime": runtime},
                                    "FAILED" if failed else "SUCCESS", start)


async def dispatch(ctx, frame, seq, activity):
    start = time.perf_counter()
    try:
        message = json.loads(frame.decode())
        calls = message.get("calls") if isinstance(message, dict) else None
        if (not isinstance(calls, list) or not 1 <= len(calls) <= 3
                or message.get("v") != 1 or message.get("id") != seq):
            raise ValueError("Invalid frame")
        if ctx.sdk_reads + len(calls) > MAX_READS:
            return {"code": "budget", "error": "Turn read budget exceeded"}
        reserve(ctx, len(calls))
        plan = [validate(ctx, call, runtime=True) for call in calls]
    except (ValueError, RecursionError):
        activity.append({"tool": "workspace_read", "ms": 0, "failed": True})
        await ctx.record_tool_audit("workspace_read", {}, {"denied": True}, "FAILED", start)
        return {"code": "denied", "error": "Read denied. Check schema and scope."}

    try:
        # Only independent, validated local reads. Each invocation owns its DB session.
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(read(ctx, op, params, activity, runtime=True))
                     for op, params in plan]
        return {"values": [task.result() for task in tasks]}
    except Exception:
        return {"code": "failed", "error": "Read failed. Try a narrower request."}


async def serve(host, ctx, activity):
    """Bound both frame count and read count, including malformed requests."""
    loop = asyncio.get_running_loop()
    host.setblocking(False)
    for seq in range(1, MAX_READS + 2):
        data = bytearray()
        while not data.endswith(b"\n"):
            chunk = await loop.sock_recv(host, MAX_REQUEST + 1 - len(data))
            if not chunk or len(data) + len(chunk) > MAX_REQUEST:
                return
            data.extend(chunk)
        result = await dispatch(ctx, data, seq, activity)
        reply = json.dumps({"v": 1, "id": seq, **result}).encode() + b"\n"
        if len(reply) > MAX_REPLY:
            reply = json.dumps({"v": 1, "id": seq, "code": "size", "error": "Narrow the batch"}).encode() + b"\n"
        await loop.sock_sendall(host, reply)


async def run_with_reads(ctx, activity, execute):
    control = ExecutionControl()

    async def run(**kwargs):
        try:
            return await asyncio.to_thread(execute, control=control, **kwargs)
        except asyncio.CancelledError:
            with suppress(Exception):
                await asyncio.to_thread(control.cancel)
            raise

    if not capabilities(ctx, runtime=True) or ctx.sdk_reads >= MAX_READS:
        return await run()

    # No listener, path, credentials or external network. Only this execution receives the peer.
    host, child = socket.socketpair()
    with host, child:
        async def broker():
            with host:
                await serve(host, ctx, activity)

        task = asyncio.create_task(broker())
        try:
            return await run(channel=child)
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError, OSError):
                await task
