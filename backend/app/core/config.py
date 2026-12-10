import os
from pathlib import Path
from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import List, Optional

BASE_DIR = Path(__file__).resolve().parent.parent.parent  # Backend-Python root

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
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    
    # Gemini API
    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"

    @property
    def GEMINI_MODELS(self) -> List[str]:
        raw = self.GEMINI_MODEL or "gemini-3.5-flash-lite"
        models = [m.strip() for m in raw.split(",") if m.strip()]
        return models or ["gemini-3.5-flash-lite"]

    @property
    def BACKGROUND_GEMINI_MODELS(self) -> List[str]:
        """Prefer lightweight flash-lite/flash models first for background worker & arbiter calls."""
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

    AICREDITS_API_KEY: Optional[str] = None
    AICREDITS_BASE_URL: str = "https://api.aicredits.in/v1"
    AICREDITS_MODEL: Optional[str] = None

    # Cloudflare Workers AI Embeddings (@cf/baai/bge-m3, 1024-dim)
    CLOUDFLARE_ACCOUNT_ID: Optional[str] = None
    CLOUDFLARE_API_TOKEN: Optional[str] = None
    CLOUDFLARE_EMBED_MODEL: str = "@cf/baai/bge-m3"

    # Private attachment storage. Set all four to enable R2 for signed-in uploads.
    R2_ACCOUNT_ID: str = ""
    R2_BUCKET_NAME: str = ""
    R2_ACCESS_KEY_ID: str = ""
    R2_SECRET_ACCESS_KEY: SecretStr = SecretStr("")
    PRIVATE_UPLOADS_DIR: Path = BASE_DIR / "private_uploads"

    @model_validator(mode="after")
    def validate_r2_settings(self):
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
    MAX_TOOL_CALLS_PER_TURN: int = 5
    TOOL_TIMEOUT_SECONDS: float = 15.0
    CODE_EXEC_MEMORY_LIMIT_MB: int = 4096

    # Dynamic Media Paths
    MEDIA_DIR: Path = BASE_DIR / "media"

    @property
    def PLOTS_DIR(self) -> Path:
        plots_path = self.MEDIA_DIR / "plots"
        plots_path.mkdir(parents=True, exist_ok=True)
        return plots_path

    @property
    def UPLOADS_DIR(self) -> Path:
        uploads_path = self.MEDIA_DIR / "uploads"
        uploads_path.mkdir(parents=True, exist_ok=True)
        return uploads_path
    
    model_config = SettingsConfigDict(
        env_file=[".env", str(BASE_DIR / ".env")],
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

settings = Settings()
