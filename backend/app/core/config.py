from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import Any, List, Literal, Optional

BASE_DIR = Path(__file__).resolve().parent.parent.parent  # Backend root
_PG_SSL_MODES = {"disable", "allow", "prefer", "require", "verify-ca", "verify-full"}


def _parse_async_database_url(raw_url: str) -> tuple[str, dict[str, Any]]:
    url = raw_url
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+asyncpg://", 1)
    elif url.startswith("postgresql://") and not url.startswith("postgresql+asyncpg://"):
        url = url.replace("postgresql://", "postgresql+asyncpg://", 1)

    parts = urlsplit(url)
    if not parts.query:
        return url, {}

    connect_args: dict[str, Any] = {}
    kept_params: list[tuple[str, str]] = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        lower = key.lower()
        if lower == "channel_binding":
            continue
        if lower == "sslmode":
            mode = value.strip().lower()
            if mode in _PG_SSL_MODES:
                connect_args["ssl"] = False if mode == "disable" else mode
            continue
        kept_params.append((key, value))

    cleaned = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(kept_params), parts.fragment))
    return cleaned, connect_args


class Settings(BaseSettings):
    ENV: str = "development"
    PORT: int = 8000
    FRONTEND_URL: str = "http://localhost:5173"
    CORS_ALLOWED_ORIGINS: str = ""
    COOKIE_SAMESITE: Literal["lax", "strict", "none"] | None = None
    COOKIE_SECURE: bool | None = None

    SQL_LOGGING: bool = False

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/gemini_agent"
    DB_POOL_SIZE: int = Field(default=5, ge=1, le=50)
    DB_MAX_OVERFLOW: int = Field(default=10, ge=0, le=50)
    DB_POOL_RECYCLE: int = Field(default=1800, ge=60)

    @property
    def ASYNC_DATABASE_URL(self) -> str:
        cleaned, _ = _parse_async_database_url(self.DATABASE_URL)
        return cleaned

    @property
    def ASYNC_DATABASE_CONNECT_ARGS(self) -> dict[str, Any]:
        _, connect_args = _parse_async_database_url(self.DATABASE_URL)
        return connect_args

    @property
    def RESOLVED_COOKIE_SAMESITE(self) -> Literal["lax", "strict", "none"]:
        return self.COOKIE_SAMESITE or "lax"

    @property
    def RESOLVED_COOKIE_SECURE(self) -> bool:
        if self.COOKIE_SECURE is not None:
            return self.COOKIE_SECURE
        return self.ENV == "production" or self.RESOLVED_COOKIE_SAMESITE == "none"

    @property
    def CORS_ORIGINS(self) -> list[str]:
        candidates = [self.FRONTEND_URL, *self.CORS_ALLOWED_ORIGINS.split(",")]
        if self.ENV != "production":
            candidates.extend(("http://localhost:5173", "http://localhost:5174", "http://localhost:3000"))
        seen: set[str] = set()
        origins: list[str] = []
        for raw in candidates:
            origin = raw.strip().rstrip("/")
            if origin and origin not in seen:
                seen.add(origin)
                origins.append(origin)
        return origins
    
    # Redis Task Queue
    REDIS_URL: str = "redis://localhost:6379"
    
    # JWT
    JWT_SECRET: str = "super_secret_jwt_key_change_in_prod"
    JWT_ALGORITHM: Literal["HS256", "HS384", "HS512"] = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    
    # Gemini API
    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"
    BACKGROUND_GEMINI_MODELS_RAW: Optional[str] = Field(default=None, alias="BACKGROUND_GEMINI_MODELS")

    @property
    def GEMINI_MODELS(self) -> List[str]:
        raw = self.GEMINI_MODEL or "gemini-3.5-flash-lite"
        models = [m.strip() for m in raw.split(",") if m.strip()]
        return models or ["gemini-3.5-flash-lite"]

    @property
    def BACKGROUND_GEMINI_MODELS(self) -> List[str]:
        """Prefer explicit BACKGROUND_GEMINI_MODELS, else lightweight flash-lite/flash models first."""
        if self.BACKGROUND_GEMINI_MODELS_RAW:
            explicit = [m.strip() for m in self.BACKGROUND_GEMINI_MODELS_RAW.split(",") if m.strip()]
            if explicit:
                return explicit
        models = self.GEMINI_MODELS
        lite = [m for m in models if "flash-lite" in m.lower()]
        flash = [m for m in models if "flash" in m.lower() and m not in lite]
        rest = [m for m in models if m not in lite and m not in flash]
        return (lite + flash + rest) or ["gemini-3.5-flash-lite"]
    
    INTEGRATIONS_ENCRYPTION_KEY: SecretStr = SecretStr("")
    INTEGRATIONS_ALLOW_LOCAL: bool = False
    INTEGRATIONS_INCLUDED_MODELS: str = ""

    # Multi-Provider APIs
    NVIDIA_API_KEY: Optional[str] = None
    NVIDIA_BASE_URL: str = "https://integrate.api.nvidia.com/v1"
    NVIDIA_MODEL: Optional[str] = None
    
    OPENAI_API_KEY: Optional[str] = None
    OPENAI_BASE_URL: str = "https://api.openai.com/v1"
    OPENAI_MODEL: Optional[str] = None
    
    GROQ_API_KEY: Optional[str] = None
    GROQ_BASE_URL: str = "https://api.groq.com/openai/v1"
    GROQ_MODEL: Optional[str] = None

    # Cloudflare Workers AI Embeddings (@cf/baai/bge-m3, 1024-dim)
    CLOUDFLARE_ACCOUNT_ID: Optional[str] = None
    CLOUDFLARE_API_TOKEN: Optional[str] = None
    CLOUDFLARE_EMBED_MODEL: str = "@cf/baai/bge-m3"

    # Private upload storage ("local" or "s3")
    STORAGE_DRIVER: Literal["local", "s3"] = "local"
    S3_ENDPOINT_URL: str = ""
    S3_REGION: str = ""
    S3_BUCKET: str = ""
    S3_ACCESS_KEY_ID: str = ""
    S3_SECRET_ACCESS_KEY: SecretStr = SecretStr("")
    S3_ADDRESSING_STYLE: Literal["auto", "path", "virtual"] = "auto"

    SANDBOX_DATASETS: dict[str, str] = {}
    PRIVATE_UPLOADS_DIR: Path = BASE_DIR / "private_uploads"
    DEFAULT_USER_STORAGE_QUOTA_MB: int = Field(default=500, ge=1)
    DEFAULT_USER_MAX_FILES: int = Field(default=500, ge=1)

    @property
    def DEFAULT_USER_STORAGE_QUOTA_BYTES(self) -> int:
        return self.DEFAULT_USER_STORAGE_QUOTA_MB * 1024 * 1024

    @model_validator(mode="after")
    def validate_settings(self):
        if not self.JWT_SECRET.strip():
            raise ValueError("JWT_SECRET must be set.")
        if self.ENV == "production" and (
            len(self.JWT_SECRET.encode("utf-8")) < 32 or self.JWT_SECRET in {
                "super_secret_jwt_key_change_in_prod",
                "replace_with_a_secure_random_jwt_secret_key",
            }
        ):
            raise ValueError("JWT_SECRET must be set to a strong secret when ENV=production.")
        if self.COOKIE_SAMESITE == "none" and self.COOKIE_SECURE is False:
            raise ValueError("COOKIE_SAMESITE=none requires COOKIE_SECURE=true.")
        return self

    @model_validator(mode="after")
    def validate_storage(self):
        if self.STORAGE_DRIVER == "local":
            return self

        required = (self.S3_BUCKET, self.S3_REGION, self.S3_ACCESS_KEY_ID,
                    self.S3_SECRET_ACCESS_KEY.get_secret_value())
        if not all(value.strip() for value in required):
            raise ValueError("S3 storage requires S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.")
        if self.S3_ENDPOINT_URL:
            url = urlsplit(self.S3_ENDPOINT_URL)
            if (url.scheme not in {"http", "https"} or not url.hostname or url.port == 0
                    or url.username is not None or url.query or url.fragment
                    or any(c.isspace() for c in self.S3_ENDPOINT_URL)):
                raise ValueError("S3_ENDPOINT_URL must be an HTTP(S) URL without credentials, query or fragment.")
        elif self.S3_REGION == "auto":
            raise ValueError("Set S3_ENDPOINT_URL or specify an AWS region in S3_REGION.")
        return self
    
    # Web Search APIs (Free tiers, no credit card required)
    SERPER_API_KEY: Optional[str] = None
    JINA_API_KEY: Optional[str] = None
    TAVILY_API_KEY: Optional[str] = None
    
    # Tool Execution Limits
    MAX_TOOL_ROUNDS_PER_TURN: int = 12
    MAX_TOOL_CALLS_PER_ROUND: int = 12
    TURN_TOOL_DEADLINE_SECONDS: float = 120.0
    TURN_CONTEXT_WRAP_RATIO: float = 0.8
    MAX_PYTHON_CALLS_PER_TURN: int = 6
    MAX_WEB_SEARCH_CALLS_PER_TURN: int = 6
    TOOL_TIMEOUT_SECONDS: float = 15.0
    CODE_EXEC_MEMORY_LIMIT_MB: int = Field(default=4096, ge=128, le=16384)
    PYTHON_SANDBOX_BIN: str | None = None
    CODE_EXEC_BACKEND: Literal["bwrap", "vercel"] = "bwrap"
    VERCEL_OIDC_TOKEN: SecretStr = SecretStr("")
    VERCEL_TOKEN: SecretStr = SecretStr("")
    VERCEL_TEAM_ID: str = ""
    VERCEL_PROJECT_ID: str = ""
    VERCEL_SANDBOX_REGION: str = ""
    VERCEL_SANDBOX_SNAPSHOT: str = ""
    VERCEL_SANDBOX_TIMEOUT_SECONDS: int = Field(default=60, ge=15, le=300)

    # Office Preview
    OFFICE_PREVIEW_MODE: Literal["sandbox", "direct"] = "sandbox"

    # Worker Hosting / Wake-on-Enqueue
    WORKER_HEALTH_SERVER: bool = False
    WORKER_WAKE_URL: str = ""
    WORKER_WAKE_DEBOUNCE_SECONDS: int = Field(default=60, ge=0, le=600)

    @model_validator(mode="after")
    def validate_cloud_backends(self):
        if self.CODE_EXEC_BACKEND == "vercel" and not (
            self.VERCEL_OIDC_TOKEN.get_secret_value().strip()
            or (self.VERCEL_TOKEN.get_secret_value().strip() and self.VERCEL_TEAM_ID.strip() and self.VERCEL_PROJECT_ID.strip())
        ):
            raise ValueError("CODE_EXEC_BACKEND=vercel requires VERCEL_OIDC_TOKEN or VERCEL_TOKEN/VERCEL_TEAM_ID/VERCEL_PROJECT_ID.")
        wake_url = self.WORKER_WAKE_URL.strip()
        if wake_url:
            url = urlsplit(wake_url)
            if (
                url.scheme not in {"http", "https"}
                or not url.hostname
                or url.port == 0
                or url.username is not None
                or url.password is not None
                or any(c.isspace() for c in wake_url)
            ):
                raise ValueError("WORKER_WAKE_URL must be an HTTP(S) URL without credentials.")
        return self

    # GitHub App Integration (Optional)
    GITHUB_APP_ID: str = ""
    GITHUB_APP_SLUG: str = ""
    GITHUB_APP_CLIENT_ID: str = ""
    GITHUB_APP_CLIENT_SECRET: SecretStr = SecretStr("")
    GITHUB_APP_PRIVATE_KEY: SecretStr = SecretStr("")
    GITHUB_APP_PRIVATE_KEY_PATH: str = ""
    GITHUB_WEBHOOK_SECRET: SecretStr = SecretStr("")
    GITHUB_API_BASE_URL: str = "https://api.github.com"
    GITHUB_OAUTH_BASE_URL: str = "https://github.com"
    GITHUB_SNAPSHOT_MAX_TARBALL_MB: int = Field(default=50, ge=1, le=500)
    GITHUB_SNAPSHOT_MAX_EXTRACTED_MB: int = Field(default=100, ge=1, le=1000)
    GITHUB_SNAPSHOT_MAX_FILES: int = Field(default=10_000, ge=100, le=100_000)
    GITHUB_SNAPSHOT_MAX_CACHE_MB: int = Field(default=250, ge=10, le=5000)
    GITHUB_SNAPSHOT_TTL_SECONDS: int = Field(default=3600, ge=60, le=86400)

    # OCR (Gemini Multimodal + Poppler PDF Fallback)
    OCR_ENABLED: bool = True
    OCR_GEMINI_MODEL: str = ""
    OCR_MAX_PAGES: int = 25
    SPACE_FILE_INDEX_CONCURRENCY: int = Field(default=2, ge=1, le=4)

    # Dynamic Media Paths
    MEDIA_DIR: Path = BASE_DIR / "media"

    @property
    def PLOTS_DIR(self) -> Path:
        return self.MEDIA_DIR / "plots"
    
    model_config = SettingsConfigDict(
        env_file=[".env", str(BASE_DIR / ".env")],
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

settings = Settings()
