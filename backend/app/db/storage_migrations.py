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
    await ensure_user_cleanup_trigger(conn)


async def ensure_user_cleanup_trigger(conn) -> None:
    """Persist cleanup before cascades erase ownership, including direct SQL deletes."""
    await conn.execute(text("""
        CREATE OR REPLACE FUNCTION queue_deleted_user_storage() RETURNS trigger
        LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        BEGIN
            INSERT INTO attachment_cleanup_jobs (storage_key, created_at)
            VALUES ('user-prefix:' || replace(OLD.id::text, '-', ''), now())
            ON CONFLICT DO NOTHING;

            -- Older uploads predate user prefixes and the stored_files ledger.
            INSERT INTO attachment_cleanup_jobs (storage_key, created_at)
            SELECT DISTINCT k, now() FROM (
                SELECT storage_key AS k FROM documents WHERE user_id = OLD.id
                UNION ALL
                SELECT a->>'storage_key'
                FROM sessions s JOIN messages m ON m.session_id = s.id
                CROSS JOIN LATERAL jsonb_array_elements(
                    CASE WHEN jsonb_typeof(m.metadata->'attachments') = 'array'
                         THEN m.metadata->'attachments'
                         ELSE jsonb_build_array(m.metadata->'attachment') END
                ) a
                WHERE s.user_id = OLD.id
            ) files
            WHERE k ~ '^(local|s3|r2):(chat|documents)/[a-f0-9]{32}$'
            ON CONFLICT DO NOTHING;
            RETURN OLD;
        END $$;
    """))
    await conn.execute(text("""
        CREATE OR REPLACE TRIGGER users_queue_storage_cleanup
        BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION queue_deleted_user_storage()
    """))
