"""Exercise the release ledger in PostgreSQL."""
import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.db import schema


async def test_version_gate_rollback_and_retry(monkeypatch):
    async with schema.engine.connect() as conn:
        await conn.execute(text("CREATE TEMP TABLE aryama_schema_versions(version integer PRIMARY KEY) ON COMMIT DROP"))

        begin_calls = 0

        class Database:
            @asynccontextmanager
            async def begin(self):
                nonlocal begin_calls
                begin_calls += 1
                async with conn.begin_nested():
                    yield conn

            @asynccontextmanager
            async def connect(self):
                async with conn.begin_nested():
                    yield conn

        db = Database()
        with pytest.raises(RuntimeError, match="Incompatible"):
            await schema.require_schema(db)

        async def fail(conn):
            await conn.execute(text("SELECT 1/0"))

        first = AsyncMock()
        monkeypatch.setattr(schema, "MIGRATIONS", (first, fail))
        with pytest.raises(DBAPIError, match="division by zero"):
            await schema.migrate_database(db)
        assert await conn.scalar(text("SELECT count(*) FROM aryama_schema_versions")) == 0

        second = AsyncMock()
        monkeypatch.setattr(schema, "MIGRATIONS", (first, second))
        await schema.migrate_database(db)
        await schema.require_schema(db)

        # Fast path: when already at the latest version, migrate_database returns from connect() without begin().
        before_fast_path = begin_calls
        await schema.migrate_database(db)
        assert begin_calls == before_fast_path
        assert first.await_count == 2
        second.assert_awaited_once()

        monkeypatch.setattr(schema, "MIGRATIONS", (first,))
        with pytest.raises(RuntimeError, match="Unknown"):
            await schema.migrate_database(db)


async def test_legacy_pre_ledger_database_upgrades_without_data_loss_and_serializes():
    """Simulate a pre-ledger DB (existing users row, no aryama_schema_versions) and verify concurrent migration."""
    from app.db.database import AsyncSessionLocal
    from app.db.models import User

    uid = uuid.uuid4()
    email = f"legacy-mig-{uid.hex[:8]}@aryama.test"
    async with AsyncSessionLocal() as session:
        session.add(User(id=uid, email=email, password_hash="hash"))
        await session.commit()
    async with schema.engine.begin() as conn:
        await conn.execute(text("DROP TABLE IF EXISTS aryama_schema_versions"))

    try:
        with pytest.raises(RuntimeError, match="Incompatible"):
            await schema.require_schema(schema.engine)

        await asyncio.gather(
            schema.migrate_database(schema.engine),
            schema.migrate_database(schema.engine),
        )
        await schema.require_schema(schema.engine)

        async with schema.engine.connect() as conn:
            versions = list(await conn.scalars(text("SELECT version FROM aryama_schema_versions ORDER BY version")))
            assert versions == list(range(1, len(schema.MIGRATIONS) + 1))
            preserved = await conn.scalar(text("SELECT email FROM users WHERE id = :id"), {"id": uid})
            assert preserved == email
    finally:
        async with schema.engine.begin() as conn:
            await conn.execute(text("DELETE FROM users WHERE id = :id"), {"id": uid})
