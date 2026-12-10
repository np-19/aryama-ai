"""Restrict custom provider requests to validated destinations at connect time."""
import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit

import httpx

from app.core.config import settings

MAX_PROVIDER_RESPONSE_BYTES = 16 * 1024 * 1024


def custom_base_url(value: str) -> str:
    try:
        parsed = urlsplit(value.strip())
        host = parsed.hostname
        port = parsed.port
        local = settings.INTEGRATIONS_ALLOW_LOCAL and host in {"localhost", "127.0.0.1", "::1"}
        if not host or parsed.username is not None or "?" in value or "#" in value:
            raise ValueError()
        if parsed.scheme != "https" and not (local and parsed.scheme == "http"):
            raise ValueError()
        if not local and port not in {None, 443}:
            raise ValueError()
        if any(ord(char) < 33 or char == "\\" for char in value.strip()):
            raise ValueError()
        url = httpx.URL(value.strip())
        return str(url).rstrip("/")
    except (ValueError, httpx.InvalidURL):
        raise ValueError("Enter a public HTTPS provider base URL.") from None


class BoundedProviderStream(httpx.AsyncByteStream):
    def __init__(self, stream):
        self.stream = stream

    async def __aiter__(self):
        remaining = MAX_PROVIDER_RESPONSE_BYTES
        async for chunk in self.stream:
            remaining -= len(chunk)
            if remaining < 0:
                raise httpx.ReadError("The provider response is too large.")
            yield chunk

    async def aclose(self):
        await self.stream.aclose()


class ProviderTransport(httpx.AsyncBaseTransport):
    def __init__(self):
        self.transport = httpx.AsyncHTTPTransport(trust_env=False)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        try:
            custom_base_url(str(url.copy_with(query=None)))
            addresses = await asyncio.wait_for(
                asyncio.get_running_loop().getaddrinfo(
                    url.host, url.port or (443 if url.scheme == "https" else 80),
                    type=socket.SOCK_STREAM,
                ),
                timeout=5,
            )
            ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
            local = settings.INTEGRATIONS_ALLOW_LOCAL and url.host in {"localhost", "127.0.0.1", "::1"}
            if not ips or any(
                not (ip.is_loopback if local else (
                    ip.is_global and not ip.is_multicast and not ip.is_reserved
                    and not getattr(ip, "ipv4_mapped", None)
                )) for ip in ips
            ):
                raise ValueError()
        except (OSError, ValueError, TimeoutError):
            raise httpx.ConnectError("Provider destination is unavailable or disallowed.", request=request) from None

        # Connect to the validated address while verifying TLS for the original hostname.
        request.extensions["sni_hostname"] = url.host
        request.url = url.copy_with(host=str(ips[0]))
        request.headers["accept-encoding"] = "identity"
        response = await self.transport.handle_async_request(request)
        if response.headers.get("content-encoding", "identity").lower() != "identity":
            await response.aclose()
            raise httpx.ReadError("The provider returned unsupported compression.", request=request)
        response.stream = BoundedProviderStream(response.stream)
        return response

    async def aclose(self):
        await self.transport.aclose()
