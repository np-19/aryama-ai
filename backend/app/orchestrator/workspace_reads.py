"""Host-side workspace reads. Treat every byte on the private channel as untrusted."""
import asyncio
from contextlib import suppress
import json
import socket
import time

from app.core.config import settings
from app.orchestrator.registry import tool_registry
from app.tools.workspace_protocol import MAX_REQUEST, MAX_RESULT

MAX_READS = 8


def capabilities(ctx, *, runtime=False):
    return {
        d.name: d for d in tool_registry.definitions()
        if d.workspace != "none" and d.is_safe and ctx.user_id and ctx.allowed(d.scope)
        and not (d.scope == "web" and ctx.search_unavailable)
        and (not runtime or (settings.CODE_EXEC_BACKEND in {"bwrap", "e2b"} and d.workspace == "runtime"))
    }


def validate(options, request):
    if not isinstance(request, dict) or request.keys() - {"tool", "args"}:
        raise ValueError("Expected {tool, args}")
    name = request.get("tool")
    op = options.get(name) if isinstance(name, str) else None
    args = request.get("args", {})
    if not op or not isinstance(args, dict) or args.keys() - op.parameters_model.model_fields.keys():
        raise ValueError("Operation or arguments unavailable")
    params = op.parameters_model.model_validate(args).model_dump(exclude_unset=True)
    if name == "read_space_source" and params.get("mode", "text") != "text":
        raise ValueError("Only indexed text is available")
    return op, params


def reserve(ctx, count):
    if ctx.sdk_reads + count > MAX_READS:
        raise ValueError("Turn read budget exceeded")
    ctx.sdk_reads += count


async def read(ctx, op, params, activity, *, runtime=False):
    start = time.perf_counter()
    failed = True
    value = {"error": "Read failed"}
    try:
        result = await ctx.invoke(op, params, runtime=True) if runtime else await ctx.invoke(op, params)
        if len(json.dumps(result, allow_nan=False)) > MAX_RESULT:
            raise ValueError("Narrow the SDK request")
        failed = any(isinstance(row, dict) and "error" in row
                     for row in (result if isinstance(result, list) else [result]))
        if failed and runtime:
            raise ValueError("Read failed")
        value = result
        return value
    finally:
        activity.append({"tool": op.name, "ms": round((time.perf_counter()-start)*1000), "failed": failed})
        # Runtime arguments and results may contain private file data.
        await ctx.record_tool_audit(op.name, {} if runtime else params,
                                    {"runtime": True} if runtime else value,
                                    "FAILED" if failed else "SUCCESS", start)


async def serve(host, ctx, activity):
    """One bounded, newline-delimited request at a time. Never dispatch by raw name."""
    loop = asyncio.get_running_loop()
    host.setblocking(False)
    while True:
        data = bytearray()
        while not data.endswith(b"\n"):
            chunk = await loop.sock_recv(host, MAX_REQUEST + 1 - len(data))
            if not chunk or len(data) + len(chunk) > MAX_REQUEST:
                return
            data.extend(chunk)
        if ctx.sdk_reads >= MAX_READS:
            # Both transports can deliver this final denial before closing.
            await loop.sock_sendall(host, b'{"error":"Turn read budget exceeded"}\n')
            return
        reserve(ctx, 1)
        start = time.perf_counter()
        try:
            op, params = validate(capabilities(ctx, runtime=True), json.loads(data.decode()))
        except (ValueError, RecursionError):
            activity.append({"tool": "workspace_read", "ms": 0, "failed": True})
            await ctx.record_tool_audit("workspace_read", {}, {"denied": True}, "FAILED", start)
            reply = b'{"error":"Read denied. Check schema and scope."}'
        else:
            try:
                result = await read(ctx, op, params, activity, runtime=True)
                reply = json.dumps({"value": result}).encode()
            except Exception:
                reply = b'{"error":"Read failed. Try a narrower request."}'
        await loop.sock_sendall(host, reply + b"\n")


async def run_with_reads(ctx, activity, execute):
    if not capabilities(ctx, runtime=True) or ctx.sdk_reads >= MAX_READS:
        return await asyncio.to_thread(execute)

    # No listener, path, credentials or external network. Only this execution receives the peer.
    host, child = socket.socketpair()
    with host, child:
        async def broker():
            with host:
                await serve(host, ctx, activity)

        task = asyncio.create_task(broker())
        try:
            return await asyncio.to_thread(execute, channel=child)
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError, OSError):
                await task
