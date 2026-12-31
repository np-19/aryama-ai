"""Idempotent schema migration for user-wise stored files and per-user quotas."""

from sqlalchemy import text


async def ensure_storage_schema(conn) -> None:
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS storage_quota_bytes BIGINT;"))
    await conn.execute(text("ALTER TABLE space_file_uploads ADD COLUMN IF NOT EXISTS sha256 VARCHAR(64);"))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS stored_files (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            storage_key TEXT NOT NULL UNIQUE,
            filename VARCHAR(255) NOT NULL,
            mime_type VARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
            size_bytes BIGINT NOT NULL,
            sha256 VARCHAR(64),
            origin VARCHAR(24) NOT NULL,
            space_id UUID REFERENCES spaces(id) ON DELETE CASCADE,
            session_id UUID REFERENCES sessions(id) ON DELETE CASCADE,
            message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
            document_id UUID REFERENCES documents(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    """))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_stored_files_user_created ON stored_files (user_id, created_at DESC);"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_stored_files_user_size ON stored_files (user_id, size_bytes DESC);"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_stored_files_user_origin ON stored_files (user_id, origin);"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_stored_files_user_sha256 ON stored_files (user_id, sha256) WHERE sha256 IS NOT NULL;"
    ))
