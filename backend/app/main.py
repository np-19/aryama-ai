import logging
import re
import uuid
from contextlib import asynccontextmanager
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.core.config import settings
from app.core.embeddings import close_embeddings_client
from app.core.logging_config import configure_console_logging
from app.core.jobs import close_job_queues, notify_worker_wake
from app.core.queue import close_redis
from app.db.database import engine, Base
import app.db.models  # Register all models with Base.metadata
from app.api import auth, chat, files, github, integrations, memory, preferences, spaces
from app.providers.error_logging import format_error
from app.services.attachment_storage import AttachmentStorageError
from app.services.storage_quota import StorageQuotaError

logger = logging.getLogger("app.http")
_REQUEST_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")

MEDIA_DIR = str(settings.MEDIA_DIR)
settings.PLOTS_DIR.mkdir(parents=True, exist_ok=True)

@asynccontextmanager
async def lifespan(app: FastAPI):
    configure_console_logging(sql_logging=settings.SQL_LOGGING)
    await migrate_database()
    notify_worker_wake(force=True)
    try:
        yield
    finally:
        from app.services.source_sync import source_sync_scheduler

        await source_sync_scheduler.close()
        await close_embeddings_client()
        await close_job_queues()
        await close_redis()
        await engine.dispose()


async def migrate_database():
    async with engine.begin() as conn:
        await conn.execute(text("SELECT pg_advisory_xact_lock(7341001)"))
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS default_model_id TEXT"))
        await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS space_id UUID REFERENCES spaces(id) ON DELETE CASCADE"))
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS always_search_kb BOOLEAN NOT NULL DEFAULT TRUE"))
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS strict_kb_only BOOLEAN NOT NULL DEFAULT FALSE"))
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS icon VARCHAR(24) NOT NULL DEFAULT 'folder'"))
        await conn.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS space_id UUID REFERENCES spaces(id) ON DELETE CASCADE"))
        await conn.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES sessions(id) ON DELETE CASCADE"))
        await conn.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_key TEXT"))
        from app.db.migrations import ensure_memory_v2_schema
        await ensure_memory_v2_schema(conn)

app = FastAPI(
    title="Aryama AI — Agent & Tool Governance API",
    description="Production-grade AI agent with tool orchestration, multi-layer memory, and security guardrails.",
    version="1.0.0",
    lifespan=lifespan
)

@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    if request.url.path.startswith("/api/integrations"):
        return JSONResponse(status_code=422, content={"detail": "Check the provider connection fields."})
    return await request_validation_exception_handler(request, error)


@app.exception_handler(AttachmentStorageError)
async def attachment_storage_unavailable(_request, _error):
    return JSONResponse(status_code=502, content={"detail": "Attachment storage is unavailable. Try again shortly."})


@app.exception_handler(StorageQuotaError)
async def storage_quota_exceeded(_request, error: StorageQuotaError):
    return JSONResponse(
        status_code=413,
        content={
            "detail": error.detail,
            "code": "storage_quota_exceeded",
            "reason": error.reason,
            "used_bytes": error.used_bytes,
            "quota_bytes": error.quota_bytes,
            "required_bytes": error.required_bytes,
            "file_count": error.file_count,
            "max_files": error.max_files,
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, error: Exception):
    request_id = getattr(request.state, "request_id", None) or str(uuid.uuid4())
    logger.error(
        "[http] request failed: requestId=%s method=%s path=%s error=%s",
        request_id,
        request.method,
        request.url.path,
        format_error(error),
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal Server Error", "request_id": request_id},
        headers={"X-Request-ID": request_id},
    )


@app.middleware("http")
async def request_id_middleware(request: Request, call_next):
    raw_id = request.headers.get("x-request-id") or ""
    request_id = raw_id if _REQUEST_ID_RE.match(raw_id) else str(uuid.uuid4())
    request.state.request_id = request_id
    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    return response


# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Session-ID", "X-Request-ID"],
)

class PublicMedia(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Cache-Control"] = "public, max-age=3600"
        # Generated SVGs and other legacy uploads are untrusted on direct navigation.
        response.headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
        return response


app.mount("/media", PublicMedia(directory=MEDIA_DIR), name="media")

# Include API Routers
app.include_router(auth.router, prefix="/api")
app.include_router(integrations.router, prefix="/api")
app.include_router(github.router, prefix="/api")
app.include_router(chat.router, prefix="/api")
app.include_router(preferences.router, prefix="/api")
app.include_router(spaces.router, prefix="/api")
app.include_router(files.router, prefix="/api")
app.include_router(memory.router, prefix="/api")

@app.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "service": "autonomous-agent-api",
        "model": settings.GEMINI_MODEL
    }

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=settings.PORT, reload=True)
