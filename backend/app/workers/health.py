"""Minimal stdlib HTTP health server for port-bound worker hosts (e.g. Render Web Services)."""
import asyncio
import logging

logger = logging.getLogger(__name__)

_HEALTH_BODY = b'{"status":"healthy","service":"aryama-worker"}'
_METHOD_NOT_ALLOWED_BODY = b'{"detail":"Method Not Allowed"}'
_NOT_FOUND_BODY = b'{"detail":"Not Found"}'


def _format_response(
    status: str,
    body: bytes,
    *,
    head_only: bool = False,
    extra_headers: tuple[str, ...] = (),
) -> bytes:
    headers = [
        f"HTTP/1.1 {status}",
        "Content-Type: application/json",
        f"Content-Length: {len(body)}",
        "Connection: close",
        *extra_headers,
        "",
        "",
    ]
    raw_headers = "\r\n".join(headers).encode("ascii")
    return raw_headers if head_only else raw_headers + body


async def _handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        try:
            raw_line = await asyncio.wait_for(reader.readline(), timeout=5.0)
        except (TimeoutError, asyncio.IncompleteReadError):
            return
        if not raw_line:
            return

        parts = raw_line.decode("latin-1").strip().split()
        if len(parts) < 2:
            return
        method = parts[0].upper()
        path = parts[1].split("?", 1)[0]

        for _ in range(64):
            try:
                header_line = await asyncio.wait_for(reader.readline(), timeout=2.0)
            except TimeoutError:
                break
            if not header_line or header_line in (b"\r\n", b"\n"):
                break

        if path == "/ready" and method in {"GET", "HEAD"}:
            from app.core.queue import get_redis_client
            try:
                await asyncio.wait_for(get_redis_client().ping(), timeout=1)
                payload = _format_response("200 OK", b'{"queue":"reachable"}', head_only=method == "HEAD")
            except Exception:
                payload = _format_response("503 Service Unavailable", b'{"queue":"unavailable"}',
                                           head_only=method == "HEAD")
        elif path in {"/health", "/"}:
            if method == "GET":
                payload = _format_response("200 OK", _HEALTH_BODY)
            elif method == "HEAD":
                payload = _format_response("200 OK", _HEALTH_BODY, head_only=True)
            else:
                payload = _format_response(
                    "405 Method Not Allowed",
                    _METHOD_NOT_ALLOWED_BODY,
                    extra_headers=("Allow: GET, HEAD",),
                )
        else:
            payload = _format_response("404 Not Found", _NOT_FOUND_BODY)

        writer.write(payload)
        await writer.drain()
    except Exception:
        logger.debug("Worker health request handling failed", exc_info=True)
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass


async def start_worker_health_server(
    host: str = "0.0.0.0",
    port: int = 8000,
) -> asyncio.Server:
    """Start the worker health HTTP server on the given host and port."""
    return await asyncio.start_server(_handle_client, host, port)


async def run_worker_health_server(
    stopped: asyncio.Event,
    *,
    host: str = "0.0.0.0",
    port: int = 8000,
) -> None:
    """Run the worker health HTTP server until ``stopped`` is set."""
    server = await start_worker_health_server(host, port)
    bound_port = server.sockets[0].getsockname()[1] if server.sockets else port
    logger.info("Worker health server listening on %s:%s", host, bound_port)
    try:
        await stopped.wait()
    finally:
        server.close()
        await server.wait_closed()
