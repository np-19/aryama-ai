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

    # An omitted driver preserves legacy R2-only deployments.
    STORAGE_DRIVER: Literal["local", "s3"] | None = None
    S3_ENDPOINT_URL: str = ""
    S3_REGION: str = ""
    S3_BUCKET: str = ""
    S3_ACCESS_KEY_ID: str = ""
    S3_SECRET_ACCESS_KEY: SecretStr = SecretStr("")
    S3_ADDRESSING_STYLE: Literal["auto", "path", "virtual"] = "auto"

    R2_ACCOUNT_ID: str = ""
    R2_BUCKET_NAME: str = ""
    R2_ACCESS_KEY_ID: str = ""
    R2_SECRET_ACCESS_KEY: SecretStr = SecretStr("")
    SANDBOX_DATASETS: dict[str, str] = {}
    PRIVATE_UPLOADS_DIR: Path = BASE_DIR / "private_uploads"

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

        legacy = (
            self.R2_ACCOUNT_ID, self.R2_BUCKET_NAME, self.R2_ACCESS_KEY_ID,
            self.R2_SECRET_ACCESS_KEY.get_secret_value(),
        )
        if self.STORAGE_DRIVER is None:
            if any((self.S3_ENDPOINT_URL, self.S3_BUCKET, self.S3_ACCESS_KEY_ID,
                    self.S3_SECRET_ACCESS_KEY.get_secret_value())):
                raise ValueError("Set STORAGE_DRIVER=s3 to enable S3 storage.")
            if not any(legacy):
                self.STORAGE_DRIVER = "local"
                return self
            if not all(legacy):
                raise ValueError("Set all four R2 settings together.")
            account = self.R2_ACCOUNT_ID.lower()
            if len(account) != 32 or any(c not in "0123456789abcdef" for c in account):
                raise ValueError("R2_ACCOUNT_ID must be the 32-character hexadecimal Cloudflare account ID.")
            self.STORAGE_DRIVER = "s3"
            self.S3_ENDPOINT_URL = f"https://{account}.r2.cloudflarestorage.com"
            self.S3_REGION = "auto"
            self.S3_ADDRESSING_STYLE = "path"
            self.S3_BUCKET = self.R2_BUCKET_NAME
            self.S3_ACCESS_KEY_ID = self.R2_ACCESS_KEY_ID
            self.S3_SECRET_ACCESS_KEY = self.R2_SECRET_ACCESS_KEY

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
    MAX_TOOL_CALLS_PER_TURN: int = 12
    TOOL_TIMEOUT_SECONDS: float = 15.0
    CODE_EXEC_MEMORY_LIMIT_MB: int = 4096
    PYTHON_SANDBOX_BIN: str | None = None
    CODE_EXEC_BACKEND: Literal["bwrap", "e2b"] = "bwrap"
    E2B_API_KEY: SecretStr = SecretStr("")
    E2B_TEMPLATE: str = "code-interpreter"
    E2B_TIMEOUT_SECONDS: int = Field(default=60, ge=15, le=300)

    # Office Preview & Remote LibreOffice (Gotenberg)
    OFFICE_PREVIEW_MODE: Literal["sandbox", "direct"] = "sandbox"
    GOTENBERG_URL: str = ""
    GOTENBERG_USERNAME: str = ""
    GOTENBERG_PASSWORD: SecretStr = SecretStr("")
    GOTENBERG_TIMEOUT_SECONDS: float = Field(default=30.0, gt=0, le=120)

    @model_validator(mode="after")
    def validate_cloud_backends(self):
        if self.GOTENBERG_URL:
            url = urlsplit(self.GOTENBERG_URL)
            if (url.scheme not in {"http", "https"} or not url.hostname or url.port == 0
                    or url.username is not None or url.query or url.fragment
                    or any(c.isspace() for c in self.GOTENBERG_URL)):
                raise ValueError("GOTENBERG_URL must be an HTTP(S) URL without credentials, query or fragment.")
            self.GOTENBERG_URL = self.GOTENBERG_URL.rstrip("/")
        if bool(self.GOTENBERG_USERNAME) != bool(self.GOTENBERG_PASSWORD.get_secret_value()):
            raise ValueError("Set GOTENBERG_USERNAME and GOTENBERG_PASSWORD together, or leave both empty.")
        if self.CODE_EXEC_BACKEND == "e2b" and not self.E2B_API_KEY.get_secret_value().strip():
            raise ValueError("CODE_EXEC_BACKEND=e2b requires E2B_API_KEY.")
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

    @property
    def UPLOADS_DIR(self) -> Path:
        return self.MEDIA_DIR / "uploads"
    
    model_config = SettingsConfigDict(
        env_file=[".env", str(BASE_DIR / ".env")],
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

settings = Settings()
