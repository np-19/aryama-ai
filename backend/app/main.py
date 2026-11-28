import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.core.config import settings
from app.db.database import engine, Base
import app.db.models  # Register all models with Base.metadata
from app.db.mongo import init_mongo_db
from app.api import auth, chat, memory, spaces

MEDIA_DIR = str(settings.MEDIA_DIR)
_ = settings.PLOTS_DIR
_ = settings.UPLOADS_DIR

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: ensure Postgres tables, Space/Session columns, and Mongo TTL indexes exist
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS space_id UUID REFERENCES spaces(id) ON DELETE CASCADE"))
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS always_search_kb BOOLEAN NOT NULL DEFAULT TRUE"))
        await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS strict_kb_only BOOLEAN NOT NULL DEFAULT FALSE"))
        await conn.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS space_id UUID REFERENCES spaces(id) ON DELETE CASCADE"))
        await conn.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES sessions(id) ON DELETE CASCADE"))
        # Remove orphaned legacy global KB documents with neither space_id nor session_id
        await conn.execute(text("DELETE FROM documents WHERE space_id IS NULL AND session_id IS NULL"))
        from app.db.migrations import ensure_memory_v2_schema
        await ensure_memory_v2_schema(conn)
    await init_mongo_db()
    yield
    # Shutdown: dispose connection pool
    await engine.dispose()

app = FastAPI(
    title="Autonomous AI Agent & Tool Governance API",
    description="Production-grade AI agent with tool orchestration, multi-layer memory, and security guardrails.",
    version="1.0.0",
    lifespan=lifespan
)

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.FRONTEND_URL, "http://localhost:5173", "http://localhost:5174", "http://localhost:3000"],
    allow_origin_regex=r"^https?://.*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Session-ID"],
)

# Mount static media files (for plot images & artifacts)
app.mount("/media", StaticFiles(directory=MEDIA_DIR), name="media")

# Include API Routers
app.include_router(auth.router, prefix="/api")
app.include_router(chat.router, prefix="/api")
app.include_router(spaces.router, prefix="/api")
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
