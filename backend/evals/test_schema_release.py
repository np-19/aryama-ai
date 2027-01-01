"""Exercise the release ledger in a connection-local PostgreSQL table."""
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.db import schema


async def test_version_gate_rollback_and_retry(monkeypatch):
    async with schema.engine.connect() as conn:
        await conn.execute(text("CREATE TEMP TABLE aryama_schema_versions(version integer PRIMARY KEY) ON COMMIT DROP"))

        class Database:
            @asynccontextmanager
            async def begin(self):
                async with conn.begin_nested():
                    yield conn

            connect = begin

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
        await schema.migrate_database(db)
        assert first.await_count == 2
        second.assert_awaited_once()
        monkeypatch.setattr(schema, "MIGRATIONS", (first,))
        with pytest.raises(RuntimeError, match="Unknown"):
            await schema.migrate_database(db)
