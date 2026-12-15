import logging
from sqlalchemy import text

logger = logging.getLogger("db_migrations")

async def ensure_memory_v2_schema(conn) -> None:
    """
    Idempotent schema migration for Nexus Memory v2:
    - Ensures pgvector extension
    - Adds missing columns for Users, Spaces, Sessions, Messages, UserMemories
    - Safely converts vector(1024) columns to halfvec(1024) with STORAGE EXTERNAL
    - Creates GIN and HNSW indexes
    - Backfills message user_id, turn_seq, and session evidence links
    """
    logger.info("Checking and applying Nexus Memory v2 database schema...")

    # 1. Extension
    await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))

    # 2. Add columns to users
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT '';"))
    await conn.execute(text("""
        UPDATE users
        SET name = LEFT(
            INITCAP(
                TRIM(
                    REGEXP_REPLACE(
                        SPLIT_PART(email, '@', 1),
                        '[._+-]+',
                        ' ',
                        'g'
                    )
                )
            ),
            120
        )
        WHERE TRIM(COALESCE(name, '')) = '' AND email IS NOT NULL AND email <> '';
    """))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_enabled BOOLEAN NOT NULL DEFAULT TRUE;"))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS compiled_memory_profile TEXT NOT NULL DEFAULT '';"))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_dirty BOOLEAN NOT NULL DEFAULT FALSE;"))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_compiled_at TIMESTAMPTZ;"))

    # 3. Add columns to spaces
    await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS compiled_space_profile TEXT NOT NULL DEFAULT '';"))
    await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS profile_dirty BOOLEAN NOT NULL DEFAULT FALSE;"))

    # 4. Add/clean columns on sessions
    await conn.execute(text("ALTER TABLE sessions DROP COLUMN IF EXISTS is_temporary;"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_summarized_turn_seq INT NOT NULL DEFAULT 0;"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS context_summary TEXT NOT NULL DEFAULT '';"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS context_summary_until TIMESTAMPTZ;"))

    # 5. Add columns to messages
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;"))
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS turn_seq INT NOT NULL DEFAULT 0;"))
    
    # Check if search_vector exists on messages
    res_m_fts = await conn.execute(text(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'search_vector'"
    ))
    if not res_m_fts.scalar_one_or_none():
        await conn.execute(text("""
            ALTER TABLE messages ADD COLUMN search_vector TSVECTOR GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(content, '')) || to_tsvector('simple', coalesce(content, ''))
            ) STORED;
        """))

    # 6. Add columns to user_memories
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS space_id UUID REFERENCES spaces(id) ON DELETE CASCADE;"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS source_type VARCHAR(20) NOT NULL DEFAULT 'inferred';"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE;"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS evidence_count INT NOT NULL DEFAULT 1;"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS last_confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW();"))
    await conn.execute(text("ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;"))

    res_mem_fts = await conn.execute(text(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'user_memories' AND column_name = 'search_vector'"
    ))
    if not res_mem_fts.scalar_one_or_none():
        await conn.execute(text("""
            ALTER TABLE user_memories ADD COLUMN search_vector TSVECTOR GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(fact_content, '')) || to_tsvector('simple', coalesce(fact_content, ''))
            ) STORED;
        """))

    # 7. Check DocumentChunk search_vector
    res_dc_fts = await conn.execute(text(
        "SELECT is_generated FROM information_schema.columns WHERE table_name = 'document_chunks' AND column_name = 'search_vector'"
    ))
    row_dc_fts = res_dc_fts.scalar_one_or_none()
    if row_dc_fts is None:
        await conn.execute(text("""
            ALTER TABLE document_chunks ADD COLUMN search_vector TSVECTOR GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(chunk_text, '')) || to_tsvector('simple', coalesce(chunk_text, ''))
            ) STORED;
        """))
    elif row_dc_fts != "ALWAYS":
        # Legacy non-generated column: drop and recreate as STORED generated column
        await conn.execute(text("ALTER TABLE document_chunks DROP COLUMN search_vector;"))
        await conn.execute(text("""
            ALTER TABLE document_chunks ADD COLUMN search_vector TSVECTOR GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(chunk_text, '')) || to_tsvector('simple', coalesce(chunk_text, ''))
            ) STORED;
        """))

    # 8. Convert vector columns to halfvec(1024) if needed
    for tbl in ["user_memories", "session_summaries", "document_chunks"]:
        res_udt = await conn.execute(text(f"""
            SELECT udt_name FROM information_schema.columns
            WHERE table_name = '{tbl}' AND column_name = 'embedding';
        """))
        udt_name = res_udt.scalar_one_or_none()
        if udt_name == "vector":
            logger.info(f"Converting {tbl}.embedding from vector to halfvec(1024)...")
            # Drop any existing vector indexes on this table
            idx_res = await conn.execute(text(f"""
                SELECT indexname FROM pg_indexes WHERE tablename = '{tbl}' AND indexdef ILIKE '%embedding%';
            """))
            for idx_row in idx_res.fetchall():
                await conn.execute(text(f"DROP INDEX IF EXISTS {idx_row[0]};"))
            await conn.execute(text(f"ALTER TABLE {tbl} ALTER COLUMN embedding TYPE halfvec(1024) USING embedding::halfvec(1024);"))
        
        # Ensure STORAGE EXTERNAL
        try:
            await conn.execute(text(f"ALTER TABLE {tbl} ALTER COLUMN embedding SET STORAGE EXTERNAL;"))
        except Exception:
            pass

    for tbl in ["memory_tombstones", "episode_summaries"]:
        try:
            await conn.execute(text(f"ALTER TABLE {tbl} ALTER COLUMN embedding SET STORAGE EXTERNAL;"))
        except Exception:
            pass

    # 9. Backfills
    # Backfill messages.user_id
    await conn.execute(text("""
        UPDATE messages m
        SET user_id = s.user_id
        FROM sessions s
        WHERE m.session_id = s.id AND m.user_id IS NULL AND s.user_id IS NOT NULL;
    """))

    # Backfill turn_seq for messages lacking it
    await conn.execute(text("""
        WITH numbered AS (
            SELECT id, (ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at ASC) + 1) / 2 AS seq
            FROM messages
            WHERE turn_seq = 0
        )
        UPDATE messages m
        SET turn_seq = numbered.seq
        FROM numbered
        WHERE m.id = numbered.id AND m.turn_seq = 0;
    """))

    # Backfill user_memories status from is_active
    await conn.execute(text("""
        UPDATE user_memories
        SET status = 'superseded'
        WHERE is_active = FALSE AND status = 'active';
    """))

    # Backfill memory_session_evidence from existing user_memories with source_session_id
    await conn.execute(text("""
        INSERT INTO memory_session_evidence (memory_id, session_id, created_at)
        SELECT um.id, um.source_session_id, um.created_at
        FROM user_memories um
        JOIN sessions s ON um.source_session_id = s.id
        WHERE um.source_session_id IS NOT NULL
        ON CONFLICT DO NOTHING;
    """))

    # 10. Tombstone schema additions (Fix #10: TTL support)
    await conn.execute(text("ALTER TABLE memory_tombstones ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;"))
    # Expire any stale tombstones that predate the TTL feature (older than 365 days)
    await conn.execute(text("""
        UPDATE memory_tombstones
        SET expires_at = created_at + INTERVAL '365 days'
        WHERE expires_at IS NULL
          AND created_at < NOW() - INTERVAL '365 days';
    """))

    # 10b. Versions of prompts and replies (app/db/branches.py). Only the viewed branch is
    # active, and it is one chain in time order, so this backfill is safe on every start.
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES messages(id) ON DELETE CASCADE;"))
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_selected BOOLEAN NOT NULL DEFAULT TRUE;"))
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;"))
    await conn.execute(text("""
        WITH chain AS (
            SELECT id, LAG(id) OVER (PARTITION BY session_id ORDER BY created_at, id) AS previous
            FROM messages
            WHERE is_active
        )
        UPDATE messages m
        SET parent_id = chain.previous
        FROM chain
        WHERE m.id = chain.id AND m.parent_id IS NULL AND chain.previous IS NOT NULL;
    """))

    # 11. Create indexes
    indexes = [
        "CREATE INDEX IF NOT EXISTS ix_sessions_user_updated_id ON sessions (user_id, updated_at DESC, id DESC);",
        "CREATE INDEX IF NOT EXISTS ix_sessions_user_space_updated_id ON sessions (user_id, space_id, updated_at DESC, id DESC);",
        "CREATE INDEX IF NOT EXISTS idx_messages_fts ON messages USING GIN (search_vector);",
        "CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages (parent_id);",
        "CREATE INDEX IF NOT EXISTS idx_messages_user_session_seq ON messages (user_id, session_id, turn_seq);",
        "CREATE INDEX IF NOT EXISTS idx_memories_active_hnsw ON user_memories USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64) WHERE status = 'active' AND embedding IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS idx_memories_active_fts ON user_memories USING GIN (search_vector) WHERE status = 'active';",
        "CREATE INDEX IF NOT EXISTS idx_episode_hnsw ON episode_summaries USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64) WHERE embedding IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS idx_session_summary_hnsw ON session_summaries USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64) WHERE embedding IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS idx_doc_chunks_hnsw ON document_chunks USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64) WHERE embedding IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS idx_doc_chunks_fts ON document_chunks USING GIN (search_vector);",
        "CREATE INDEX IF NOT EXISTS idx_mse_session ON memory_session_evidence (session_id);",
        "CREATE INDEX IF NOT EXISTS idx_tombstones_user ON memory_tombstones (user_id);",
        "CREATE INDEX IF NOT EXISTS idx_conflicts_user ON memory_conflicts (user_id);"
    ]
    for idx_sql in indexes:
        try:
            await conn.execute(text(idx_sql))
        except Exception as e:
            logger.warning(f"Index creation note ({idx_sql[:50]}...): {e}")

    logger.info("Nexus Memory v2 database schema verified and up to date.")
