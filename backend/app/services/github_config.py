"""GitHub App configuration loader."""
from dataclasses import dataclass
from pathlib import Path
from app.core.config import settings


@dataclass(frozen=True)
class GitHubConfig:
    app_id: str
    app_slug: str
    client_id: str
    client_secret: str
    private_key: str
    webhook_secret: str
    api_base_url: str = "https://api.github.com"
    oauth_base_url: str = "https://github.com"


def read_github_config() -> GitHubConfig:
    raw_key = (settings.GITHUB_APP_PRIVATE_KEY.get_secret_value() or "").strip()
    if not raw_key and settings.GITHUB_APP_PRIVATE_KEY_PATH:
        key_path = Path(settings.GITHUB_APP_PRIVATE_KEY_PATH.strip())
        if key_path.exists():
            raw_key = key_path.read_text(encoding="utf-8").strip()
    private_key = raw_key.replace("\\n", "\n") if raw_key else ""

    return GitHubConfig(
        app_id=(settings.GITHUB_APP_ID or "").strip(),
        app_slug=(settings.GITHUB_APP_SLUG or "").strip(),
        client_id=(settings.GITHUB_APP_CLIENT_ID or "").strip(),
        client_secret=(settings.GITHUB_APP_CLIENT_SECRET.get_secret_value() or "").strip(),
        private_key=private_key,
        webhook_secret=(settings.GITHUB_WEBHOOK_SECRET.get_secret_value() or "").strip(),
        api_base_url=(settings.GITHUB_API_BASE_URL or "https://api.github.com").rstrip("/"),
        oauth_base_url=(settings.GITHUB_OAUTH_BASE_URL or "https://github.com").rstrip("/"),
    )


def is_github_app_configured(cfg: GitHubConfig) -> bool:
    return bool(cfg.app_id and cfg.client_id and cfg.client_secret and cfg.private_key)
