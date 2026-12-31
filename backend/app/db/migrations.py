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
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_learning BOOLEAN NOT NULL DEFAULT 'true'"))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_history BOOLEAN NOT NULL DEFAULT 'true'"))
    await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_share BOOLEAN NOT NULL DEFAULT 'false'"))
    await conn.execute(text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS memory_mode VARCHAR(12) NOT NULL DEFAULT 'default'"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS memory_excluded BOOLEAN NOT NULL DEFAULT 'false'"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS learning_progress JSONB NOT NULL DEFAULT '[]'"))
    await conn.execute(text("ALTER TABLE memory_session_evidence ADD COLUMN IF NOT EXISTS message_ids JSONB NOT NULL DEFAULT '[]'"))
    await conn.execute(text("ALTER TABLE memory_tombstones ADD COLUMN IF NOT EXISTS all_scopes BOOLEAN NOT NULL DEFAULT 'false'"))
    await conn.execute(text("CREATE INDEX IF NOT EXISTS idx_pending_memory ON user_memories (updated_at) WHERE status = 'pending'"))
    await conn.execute(text("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS temporary_until TIMESTAMPTZ"))
    await conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS memory_access VARCHAR(12) NOT NULL DEFAULT 'local'"))
    await conn.execute(text("CREATE INDEX IF NOT EXISTS idx_temporary_chats ON sessions (temporary_until) WHERE temporary_until IS NOT NULL"))
    # NULL expiry denotes an intentional permanent suppression.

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

    await ensure_multi_source_schema(conn)
    await ensure_space_progress_schema(conn)
    from app.db.storage_migrations import ensure_storage_schema
    await ensure_storage_schema(conn)
    logger.info("Nexus Memory v2 database schema verified and up to date.")


async def ensure_multi_source_schema(conn) -> None:
    """Idempotent v5 schema for external_connections, space_sources, and extended document metadata."""
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS external_connections (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider varchar(32) NOT NULL,
            auth_type varchar(32) NOT NULL DEFAULT 'github_app',
            external_account_id varchar(128) NOT NULL DEFAULT '',
            account_login varchar(128) NOT NULL DEFAULT '',
            installation_id varchar(64),
            scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
            encrypted_access_token text NOT NULL DEFAULT '',
            encrypted_refresh_token text NOT NULL DEFAULT '',
            token_expires_at timestamptz,
            metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
    """))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS space_sources (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
            connection_id uuid REFERENCES external_connections(id) ON DELETE SET NULL,
            kind varchar(32) NOT NULL,
            title varchar(255) NOT NULL,
            config jsonb NOT NULL DEFAULT '{}'::jsonb,
            status varchar(24) NOT NULL DEFAULT 'ready',
            sync_cursor text,
            item_count integer NOT NULL DEFAULT 0,
            error_message text,
            last_synced_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
    """))
    await conn.execute(text("""
        ALTER TABLE documents
            ADD COLUMN IF NOT EXISTS source_id uuid REFERENCES space_sources(id) ON DELETE CASCADE,
            ADD COLUMN IF NOT EXISTS source_kind varchar(32) NOT NULL DEFAULT 'file',
            ADD COLUMN IF NOT EXISTS external_path text,
            ADD COLUMN IF NOT EXISTS canonical_url text,
            ADD COLUMN IF NOT EXISTS content_hash varchar(64),
            ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    """))
    await conn.execute(text("""
        ALTER TABLE document_chunks
            ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    """))

    v5_indexes = [
        "CREATE INDEX IF NOT EXISTS ix_external_connections_user_provider ON external_connections (user_id, provider);",
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_external_connections_user_provider_acct ON external_connections (user_id, provider, external_account_id);",
        "CREATE INDEX IF NOT EXISTS ix_external_connections_installation ON external_connections (provider, installation_id) WHERE installation_id IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS ix_space_sources_space_user ON space_sources (space_id, user_id);",
        "CREATE INDEX IF NOT EXISTS ix_space_sources_connection ON space_sources (connection_id) WHERE connection_id IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS ix_space_sources_status ON space_sources (status);",
        "CREATE INDEX IF NOT EXISTS ix_documents_source_id ON documents (source_id) WHERE source_id IS NOT NULL;",
        "CREATE INDEX IF NOT EXISTS ix_documents_source_path ON documents (source_id, external_path) WHERE source_id IS NOT NULL;",
    ]
    for idx_sql in v5_indexes:
        try:
            await conn.execute(text(idx_sql))
        except Exception as e:
            logger.warning(f"v5 index note ({idx_sql[:50]}...): {e}")

    # Backfill legacy Space documents into space_sources
    import json
    legacy_rows = (await conn.execute(text("""
        SELECT id, user_id, space_id, filename, file_type, created_at
        FROM documents
        WHERE space_id IS NOT NULL AND source_id IS NULL
    """))).fetchall()
    for doc in legacy_rows:
        inserted = (await conn.execute(
            text("""
                INSERT INTO space_sources (user_id, space_id, kind, title, config, status, item_count, last_synced_at, created_at, updated_at)
                VALUES (:user_id, :space_id, 'file', :title, CAST(:config AS jsonb), 'ready', 1, :created_at, :created_at, :created_at)
                RETURNING id
            """),
            {
                "user_id": doc.user_id,
                "space_id": doc.space_id,
                "title": doc.filename,
                "config": json.dumps({"file_type": doc.file_type}),
                "created_at": doc.created_at,
            },
        )).first()
        if inserted and inserted[0]:
            await conn.execute(
                text("UPDATE documents SET source_id = :source_id, source_kind = 'file' WHERE id = :doc_id"),
                {"source_id": inserted[0], "doc_id": doc.id},
            )

    # Restore server-side defaults safely (v3/v4 parity)
    default_statements = [
        "ALTER TABLE users ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN name SET DEFAULT '', ALTER COLUMN created_at SET DEFAULT now()",
        "ALTER TABLE spaces ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN icon SET DEFAULT 'folder', ALTER COLUMN created_at SET DEFAULT now(), ALTER COLUMN updated_at SET DEFAULT now()",
        "ALTER TABLE sessions ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN title SET DEFAULT 'New Chat', ALTER COLUMN created_at SET DEFAULT now(), ALTER COLUMN updated_at SET DEFAULT now()",
        "ALTER TABLE messages ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN metadata SET DEFAULT '{}'::jsonb, ALTER COLUMN created_at SET DEFAULT now()",
        "ALTER TABLE documents ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN total_pages SET DEFAULT 1, ALTER COLUMN created_at SET DEFAULT now()",
        "ALTER TABLE document_chunks ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN page_number SET DEFAULT 1, ALTER COLUMN created_at SET DEFAULT now()",
        "ALTER TABLE provider_connections ALTER COLUMN id SET DEFAULT gen_random_uuid(), ALTER COLUMN models SET DEFAULT '[]'::jsonb",
    ]
    for stmt in default_statements:
        try:
            await conn.execute(text(stmt))
        except Exception:
            pass


async def ensure_space_progress_schema(conn) -> None:
    """Idempotent schema and backfill for Space-scoped learning progress tracking."""
    import re

    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS space_progress (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
            topic_key varchar(120) NOT NULL,
            topic varchar(160) NOT NULL,
            section varchar(120) NOT NULL DEFAULT '',
            level varchar(24) NOT NULL DEFAULT 'introduced',
            notes text NOT NULL DEFAULT '',
            next_step varchar(300) NOT NULL DEFAULT '',
            source_session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
            position integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
    """))
    await conn.execute(text("""
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'space_progress_source_session_id_fkey'
                  AND confdeltype <> 'n'
            ) THEN
                ALTER TABLE space_progress
                    DROP CONSTRAINT space_progress_source_session_id_fkey,
                    ADD CONSTRAINT space_progress_source_session_id_fkey
                        FOREIGN KEY (source_session_id) REFERENCES sessions(id) ON DELETE SET NULL;
            END IF;
        END $$;
    """))
    await conn.execute(text("""
        CREATE TABLE IF NOT EXISTS space_progress_revisions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            progress_id uuid NOT NULL REFERENCES space_progress(id) ON DELETE CASCADE,
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
            session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
            topic varchar(160) NOT NULL,
            section varchar(120) NOT NULL DEFAULT '',
            level varchar(24) NOT NULL DEFAULT 'introduced',
            notes text NOT NULL DEFAULT '',
            next_step varchar(300) NOT NULL DEFAULT '',
            seq integer NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now()
        );
    """))
    await conn.execute(text(
        "ALTER TABLE space_progress_revisions ALTER COLUMN id SET DEFAULT gen_random_uuid();"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_space_progress_revisions_progress_seq ON space_progress_revisions (progress_id, seq DESC);"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_space_progress_revisions_session ON space_progress_revisions (session_id) WHERE session_id IS NOT NULL;"
    ))
    await conn.execute(text("""
        INSERT INTO space_progress_revisions (
            id, progress_id, user_id, space_id, session_id, topic, section, level, notes, next_step, seq, created_at
        )
        SELECT
            gen_random_uuid(), sp.id, sp.user_id, sp.space_id, sp.source_session_id,
            sp.topic, sp.section, sp.level, sp.notes, sp.next_step, 1, sp.updated_at
        FROM space_progress sp
        WHERE NOT EXISTS (
            SELECT 1 FROM space_progress_revisions r WHERE r.progress_id = sp.id
        );
    """))
    await conn.execute(text(
        "ALTER TABLE space_progress ALTER COLUMN id SET DEFAULT gen_random_uuid();"
    ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_space_progress_space_topic ON space_progress (space_id, topic_key);"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_space_progress_user_space ON space_progress (user_id, space_id, updated_at DESC);"
    ))

    valid_levels = {"planned", "introduced", "practicing", "covered", "independent"}
    rows = (await conn.execute(text("""
        SELECT id, user_id, space_id, learning_progress, updated_at
        FROM sessions
        WHERE space_id IS NOT NULL
          AND user_id IS NOT NULL
          AND memory_excluded = FALSE
          AND learning_progress != '[]'::jsonb
        ORDER BY updated_at DESC
    """))).fetchall()

    for sess_id, uid, sp_id, progress_list, updated_at in rows:
        if not isinstance(progress_list, list):
            continue
        for idx, item in enumerate(progress_list):
            if not isinstance(item, dict):
                continue
            topic = str(item.get("topic") or "").strip()[:160]
            if not topic:
                continue
            topic_key = re.sub(r"[^a-z0-9]+", " ", topic.lower()).strip()[:120]
            if not topic_key:
                continue
            raw_level = str(item.get("level") or "").strip().lower()
            level = raw_level if raw_level in valid_levels else "introduced"
            next_step = str(item.get("next") or item.get("next_step") or "").strip()[:300]
            await conn.execute(
                text("""
                    INSERT INTO space_progress (
                        id, user_id, space_id, topic_key, topic, section, level, notes, next_step,
                        source_session_id, position, created_at, updated_at
                    )
                    VALUES (
                        gen_random_uuid(), :user_id, :space_id, :topic_key, :topic, '', :level, '', :next_step,
                        :session_id, :position, :ts, :ts
                    )
                    ON CONFLICT (space_id, topic_key) DO NOTHING
                """),
                {
                    "user_id": uid,
                    "space_id": sp_id,
                    "topic_key": topic_key,
                    "topic": topic,
                    "level": level,
                    "next_step": next_step,
                    "session_id": sess_id,
                    "position": idx,
                    "ts": updated_at,
                },
            )
