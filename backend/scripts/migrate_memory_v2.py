#!/usr/bin/env python3
"""
Nexus Memory v2 standalone migration script.
Run from Backend-Python root:
    .venv/bin/python scripts/migrate_memory_v2.py
"""
import asyncio
import logging
import sys
from pathlib import Path

# Add project root to sys.path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.db.database import engine, Base
import app.db.models  # Ensure all models are registered
from app.db.migrations import ensure_memory_v2_schema

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("migrate_memory_v2")

async def run_migration() -> None:
    logger.info("Starting Nexus Memory v2 migration...")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await ensure_memory_v2_schema(conn)
    await engine.dispose()
    logger.info("Migration completed successfully!")

if __name__ == "__main__":
    asyncio.run(run_migration())
