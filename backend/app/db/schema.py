"""Release migrations are append-only. API and worker startup only read the ledger."""
from sqlalchemy import text

from app.db.database import Base, engine
import app.db.models  # register tables for the baseline


async def baseline(conn):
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


MIGRATIONS = (baseline,)


async def _read_schema_versions(conn) -> list[int] | None:
    if not await conn.scalar(text("SELECT to_regclass('aryama_schema_versions') IS NOT NULL")):
        return None
    return list(await conn.scalars(text("SELECT version FROM aryama_schema_versions ORDER BY version")))


async def require_schema(database=engine) -> None:
    async with database.connect() as conn:
        versions = await _read_schema_versions(conn)
        if versions == list(range(1, len(MIGRATIONS) + 1)):
            return
    raise RuntimeError("Incompatible database schema. Run python -m app.db.migrate with the matching release.")


async def migrate_database(database=engine) -> None:
    async with database.connect() as conn:
        versions = await _read_schema_versions(conn)
        if versions == list(range(1, len(MIGRATIONS) + 1)):
            return
        if versions is not None and (versions != list(range(1, len(versions) + 1)) or len(versions) > len(MIGRATIONS)):
            raise RuntimeError("Unknown or incomplete schema history")

    async with database.begin() as conn:
        await conn.execute(text("SELECT pg_advisory_xact_lock(7341001)"))
        await conn.execute(text("""
            CREATE TABLE IF NOT EXISTS aryama_schema_versions (
                version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
            )
        """))
        versions = list(await conn.scalars(text("SELECT version FROM aryama_schema_versions ORDER BY version")))
        if versions != list(range(1, len(versions) + 1)) or len(versions) > len(MIGRATIONS):
            raise RuntimeError("Unknown or incomplete schema history")
        for version, upgrade in enumerate(MIGRATIONS[len(versions):], start=len(versions) + 1):
            await upgrade(conn)
            await conn.execute(text("INSERT INTO aryama_schema_versions(version) VALUES (:version)"),
                               {"version": version})
