"""Exercise the legacy Space document backfill against PostgreSQL."""

from uuid import uuid4

import pytest
from sqlalchemy import insert, select, text

from app.db.database import Base, engine
from app.db.migrations import ensure_multi_source_schema
from app.db.models import Document, Space, SpaceSource, User


@pytest.mark.parametrize("with_server_default", [False, True])
async def test_legacy_space_document_gets_one_source(with_server_default):
    schema = f"test_space_migration_{uuid4().hex}"
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            await conn.execute(text(f"CREATE SCHEMA {schema}"))
            await conn.execute(text(f"SET LOCAL search_path TO {schema}, public"))
            await conn.run_sync(Base.metadata.create_all, checkfirst=False)
            if with_server_default:
                await conn.execute(text(
                    "ALTER TABLE space_sources ALTER COLUMN id SET DEFAULT gen_random_uuid()"
                ))

            user_id, space_id, document_id = uuid4(), uuid4(), uuid4()
            await conn.execute(insert(User).values(
                id=user_id, email="legacy@example.invalid", password_hash="fixture",
            ))
            await conn.execute(insert(Space).values(id=space_id, user_id=user_id, name="Legacy"))
            await conn.execute(insert(Document).values(
                id=document_id, user_id=user_id, space_id=space_id, filename="legacy.md",
                file_type="md", storage_key="local:legacy.md",
            ))

            await ensure_multi_source_schema(conn)
            source = (await conn.execute(select(SpaceSource.__table__))).one()
            assert (source.user_id, source.space_id, source.kind, source.title) == (
                user_id, space_id, "file", "legacy.md",
            )
            assert source.config == {"file_type": "md"}

            await ensure_multi_source_schema(conn)
            assert (await conn.scalars(select(SpaceSource.id))).all() == [source.id]
            row = (await conn.execute(
                select(Document.source_id, Document.storage_key).where(Document.id == document_id)
            )).one()
            assert row == (source.id, "local:legacy.md")
        finally:
            await transaction.rollback()
