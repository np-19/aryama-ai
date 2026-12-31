from pathlib import Path
from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import List, Literal, Optional

BASE_DIR = Path(__file__).resolve().parent.parent.parent  # Backend root

class Settings(BaseSettings):
    ENV: str = "development"
    PORT: int = 8000
    FRONTEND_URL: str = "http://localhost:5173"
    
    SQL_LOGGING: bool = False

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/gemini_agent"
    MONGODB_URL: str = "mongodb://localhost:27017"
    MONGODB_DB: str = "gemini_agent_guest"

    @property
    def ASYNC_DATABASE_URL(self) -> str:
        url = self.DATABASE_URL
        if url.startswith("postgres://"):
            return url.replace("postgres://", "postgresql+asyncpg://", 1)
        if url.startswith("postgresql://") and not url.startswith("postgresql+asyncpg://"):
            return url.replace("postgresql://", "postgresql+asyncpg://", 1)
        return url
    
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

    # Private attachment storage. Set all four to enable R2 for signed-in uploads.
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
        fields = (
            self.R2_ACCOUNT_ID, self.R2_BUCKET_NAME, self.R2_ACCESS_KEY_ID,
            self.R2_SECRET_ACCESS_KEY.get_secret_value(),
        )
        if any(fields) and not all(fields):
            raise ValueError("Set all four R2 settings together, or leave them empty for local storage.")
        account_id = self.R2_ACCOUNT_ID.lower()
        if account_id and (len(account_id) != 32 or any(c not in "0123456789abcdef" for c in account_id)):
            raise ValueError("R2_ACCOUNT_ID must be the 32-character hexadecimal Cloudflare account ID.")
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
