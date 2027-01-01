"""GitHub App RS256 JWT minting and webhook signature verification helpers."""
import hashlib
import hmac
import time
from typing import Optional
import jwt


def create_github_app_jwt(app_id: str, private_key_pem: str, now_seconds: Optional[int] = None) -> str:
    """Mint a short-lived RS256 JWT for GitHub App authentication."""
    now = int(now_seconds if now_seconds is not None else time.time())
    payload = {
        "iss": app_id,
        "iat": now - 60,
        "exp": now + 540,
    }
    token = jwt.encode(payload, private_key_pem, algorithm="RS256")
    return token if isinstance(token, str) else token.decode("utf-8")


def verify_webhook_signature(raw_body: bytes, signature_header: Optional[str], secret: str) -> bool:
    """Verify a GitHub webhook X-Hub-Signature-256 header in constant time."""
    if not secret or not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature_header.encode("utf-8"), expected.encode("utf-8"))
