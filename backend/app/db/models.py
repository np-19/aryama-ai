import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    BigInteger, Column, JSON, String, Text, Integer, Float, Boolean, DateTime,
    ForeignKey, Computed, UniqueConstraint, text, func
)
from sqlalchemy.dialects.postgresql import UUID, JSONB, TSVECTOR
from sqlalchemy.orm import relationship
from pgvector.sqlalchemy import HALFVEC
from app.db.database import Base

class User(Base):
    __tablename__ = "users"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email = Column(String(255), unique=True, nullable=False, index=True)
    name = Column(String(120), nullable=False, default="", server_default="")
    password_hash = Column(String(255), nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    # Memory v2 User Fields
    memory_learning = Column(Boolean, nullable=False, server_default="true")
    memory_history = Column(Boolean, nullable=False, server_default="true")
    memory_share = Column(Boolean, nullable=False, server_default="false")
    memory_enabled = Column(Boolean, default=True, nullable=False)
    compiled_memory_profile = Column(Text, default="", nullable=False)
    profile_dirty = Column(Boolean, default=False, nullable=False)
    profile_compiled_at = Column(DateTime(timezone=True), nullable=True)
    storage_quota_bytes = Column(BigInteger, nullable=True)

    sessions = relationship("Session", back_populates="user", cascade="all, delete-orphan")
    spaces = relationship("Space", back_populates="user", cascade="all, delete-orphan")
    memories = relationship("UserMemory", back_populates="user", cascade="all, delete-orphan")
    documents = relationship("Document", back_populates="user", cascade="all, delete-orphan")
    stored_files = relationship("StoredFile", back_populates="user", cascade="all, delete-orphan", passive_deletes=True)


class Space(Base):
    __tablename__ = "spaces"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(120), nullable=False)
    icon = Column(String(24), nullable=False, default="folder", server_default="folder")
    default_model_id = Column(Text)
    description = Column(Text, default="", nullable=False)
    system_instruction = Column(Text, default="", nullable=False)
    always_search_kb = Column(Boolean, default=True, nullable=False)
    strict_kb_only = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    # Memory v2 Space Fields
    memory_mode = Column(String(12), nullable=False, server_default="default")
    compiled_space_profile = Column(Text, default="", nullable=False)
    profile_dirty = Column(Boolean, default=False, nullable=False)

    user = relationship("User", back_populates="spaces")
    sessions = relationship("Session", back_populates="space", cascade="all, delete-orphan")
    documents = relationship("Document", back_populates="space", cascade="all, delete-orphan")
    sources = relationship("SpaceSource", back_populates="space", cascade="all, delete-orphan")
    progress_items = relationship("SpaceProgress", back_populates="space", cascade="all, delete-orphan")


class SpaceProgress(Base):
    __tablename__ = "space_progress"
    __table_args__ = (
        UniqueConstraint("space_id", "topic_key", name="ux_space_progress_space_topic"),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False, index=True)
    topic_key = Column(String(120), nullable=False)
    topic = Column(String(160), nullable=False)
    section = Column(String(120), default="", server_default="", nullable=False)
    level = Column(String(24), default="introduced", server_default="introduced", nullable=False)
    notes = Column(Text, default="", server_default="", nullable=False)
    next_step = Column(String(300), default="", server_default="", nullable=False)
    source_session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    position = Column(Integer, default=0, server_default="0", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    space = relationship("Space", back_populates="progress_items")
    # PostgreSQL cascades revisions from both progress and session deletes.
    revisions = relationship(
        "SpaceProgressRevision", back_populates="progress",
        cascade="all, delete-orphan", passive_deletes=True,
    )


class SpaceProgressRevision(Base):
    __tablename__ = "space_progress_revisions"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    progress_id = Column(UUID(as_uuid=True), ForeignKey("space_progress.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=True, index=True)
    topic = Column(String(160), nullable=False)
    section = Column(String(120), default="", server_default="", nullable=False)
    level = Column(String(24), default="introduced", server_default="introduced", nullable=False)
    notes = Column(Text, default="", server_default="", nullable=False)
    next_step = Column(String(300), default="", server_default="", nullable=False)
    seq = Column(Integer, default=1, server_default="1", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    progress = relationship("SpaceProgress", back_populates="revisions")
    # Order ORM deletes before the session cascade when revisions are already loaded.
    session = relationship("Session")


class Session(Base):
    __tablename__ = "sessions"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    title = Column(String(255), default="New Chat", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
    
    # Memory v2 Session Fields
    temporary_until = Column(DateTime(timezone=True), nullable=True)
    memory_excluded = Column(Boolean, nullable=False, server_default="false")
    learning_progress = Column(JSONB().with_variant(JSON(), "sqlite"), nullable=False, server_default="[]")
    last_summarized_turn_seq = Column(Integer, default=0, nullable=False)
    # Context compaction: the model-facing summary of this chat's older messages, and the
    # created_at of the last message it covers. Only messages after it are sent verbatim.
    context_summary = Column(Text, default="", nullable=False)
    context_summary_until = Column(DateTime(timezone=True), nullable=True)

    user = relationship("User", back_populates="sessions")
    space = relationship("Space", back_populates="sessions")
    messages = relationship("Message", back_populates="session", cascade="all, delete-orphan", order_by="Message.created_at")
    tool_calls = relationship("ToolCall", back_populates="session", cascade="all, delete-orphan")
    documents = relationship("Document", back_populates="session", cascade="all, delete-orphan")


class Message(Base):
    __tablename__ = "messages"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    memory_access = Column(String(12), nullable=False, server_default="local")
    turn_seq = Column(Integer, default=0, nullable=False)
    # Versions: the message before this one, and which branch is shown (app/db/branches.py)
    parent_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="CASCADE"), nullable=True, index=False)
    is_selected = Column(Boolean, default=True, server_default="true", nullable=False)
    is_active = Column(Boolean, default=True, server_default="true", nullable=False)
    role = Column(String(50), nullable=False)  # user, model, tool, system
    content = Column(Text, nullable=False)
    meta = Column("metadata", JSONB, default=dict, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False, index=True)
    
    search_vector = Column(
        TSVECTOR,
        Computed("to_tsvector('english', coalesce(content, '')) || to_tsvector('simple', coalesce(content, ''))", persisted=True),
        nullable=True
    )

    session = relationship("Session", back_populates="messages")
    tool_calls = relationship("ToolCall", back_populates="message", cascade="all, delete-orphan")


class UserMemory(Base):
    __tablename__ = "user_memories"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    fact_content = Column(Text, nullable=False)
    category = Column(String(100), default="general", nullable=False)  # preference, background, constraint, identity, project
    
    status = Column(String(20), default="active", nullable=False, index=True)  # pending, active, inactive_branch, superseded, expired
    source_type = Column(String(20), default="inferred", nullable=False)      # explicit, inferred, consolidated
    is_locked = Column(Boolean, default=False, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False, index=True)      # Backwards compatibility guard
    evidence_count = Column(Integer, default=1, nullable=False)
    
    last_confirmed_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    embedding = Column(HALFVEC(1024), nullable=True)  # Cloudflare Workers AI @cf/baai/bge-m3 (1024-dim)
    superseded_by_id = Column(UUID(as_uuid=True), ForeignKey("user_memories.id", ondelete="SET NULL"), nullable=True)
    source_session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
    
    search_vector = Column(
        TSVECTOR,
        Computed("to_tsvector('english', coalesce(fact_content, '')) || to_tsvector('simple', coalesce(fact_content, ''))", persisted=True),
        nullable=True
    )

    user = relationship("User", back_populates="memories")


class MemorySessionEvidence(Base):
    __tablename__ = "memory_session_evidence"

    message_ids = Column(JSONB, nullable=False, server_default="[]")
    memory_id = Column(UUID(as_uuid=True), ForeignKey("user_memories.id", ondelete="CASCADE"), primary_key=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True, index=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class MemoryTombstone(Base):
    __tablename__ = "memory_tombstones"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    all_scopes = Column(Boolean, nullable=False, server_default="false")
    fact_pattern = Column(Text, nullable=False)
    embedding = Column(HALFVEC(1024), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    # Tombstones expire after a configurable period so users can re-learn explicitly-deleted facts
    # (e.g., "I moved back to Agra"). Explicit user deletes default to 365 days; set None for permanent.
    expires_at = Column(DateTime(timezone=True), nullable=True)


class MemoryConflict(Base):
    __tablename__ = "memory_conflicts"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    existing_memory_id = Column(UUID(as_uuid=True), ForeignKey("user_memories.id", ondelete="CASCADE"), nullable=False, index=True)
    proposed_fact = Column(Text, nullable=False)
    proposed_category = Column(String(50), default="preference", nullable=False)
    proposed_space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True)
    source_session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True)
    status = Column(String(20), default="pending", nullable=False, index=True)  # pending, accepted, dismissed
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class EpisodeSummary(Base):
    __tablename__ = "episode_summaries"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    start_turn_seq = Column(Integer, nullable=False)
    end_turn_seq = Column(Integer, nullable=False)
    start_message_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="SET NULL"), nullable=True)
    end_message_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="SET NULL"), nullable=True)
    summary_content = Column(Text, nullable=False)
    embedding = Column(HALFVEC(1024), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class SessionSummary(Base):
    __tablename__ = "session_summaries"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    summary_content = Column(Text, nullable=False)
    embedding = Column(HALFVEC(1024), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
    
    session = relationship("Session")
    user = relationship("User")


class ExternalConnection(Base):
    __tablename__ = "external_connections"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    provider = Column(String(32), nullable=False)
    auth_type = Column(String(32), default="github_app", server_default="github_app", nullable=False)
    external_account_id = Column(String(128), default="", server_default="", nullable=False)
    account_login = Column(String(128), default="", server_default="", nullable=False)
    installation_id = Column(String(64), nullable=True)
    scopes = Column(JSONB().with_variant(JSON(), "sqlite"), default=list, server_default="[]", nullable=False)
    encrypted_access_token = Column(Text, default="", server_default="", nullable=False)
    encrypted_refresh_token = Column(Text, default="", server_default="", nullable=False)
    token_expires_at = Column(DateTime(timezone=True), nullable=True)
    meta = Column("metadata", JSONB().with_variant(JSON(), "sqlite"), default=dict, server_default="{}", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)


class SpaceSource(Base):
    __tablename__ = "space_sources"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False, index=True)
    connection_id = Column(UUID(as_uuid=True), ForeignKey("external_connections.id", ondelete="SET NULL"), nullable=True)
    kind = Column(String(32), nullable=False)
    title = Column(String(255), nullable=False)
    config = Column(JSONB().with_variant(JSON(), "sqlite"), default=dict, server_default="{}", nullable=False)
    status = Column(String(24), default="ready", server_default="ready", nullable=False, index=True)
    sync_cursor = Column(Text, nullable=True)
    item_count = Column(Integer, default=0, server_default="0", nullable=False)
    error_message = Column(Text, nullable=True)
    last_synced_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    space = relationship("Space", back_populates="sources")
    documents = relationship("Document", back_populates="source", cascade="all, delete-orphan")


class SpaceFileUpload(Base):
    __tablename__ = "space_file_uploads"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Keep the cleanup record if its owner or Space is deleted during an upload.
    user_id = Column(UUID(as_uuid=True), nullable=False)
    space_id = Column(UUID(as_uuid=True), nullable=False)
    filename = Column(String(255), nullable=False)
    size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    completed = Column(Boolean, nullable=False, default=False)


class StoredFile(Base):
    __tablename__ = "stored_files"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    storage_key = Column(Text, nullable=False, unique=True)
    filename = Column(String(255), nullable=False)
    mime_type = Column(String(128), nullable=False, default="application/octet-stream", server_default="application/octet-stream")
    size_bytes = Column(BigInteger, nullable=False)
    sha256 = Column(String(64), nullable=True)
    origin = Column(String(24), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=True, index=True)
    message_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="SET NULL"), nullable=True)
    document_id = Column(UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    user = relationship("User", back_populates="stored_files")


class Document(Base):
    __tablename__ = "documents"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=True, index=True)
    source_id = Column(UUID(as_uuid=True), ForeignKey("space_sources.id", ondelete="CASCADE"), nullable=True)
    source_kind = Column(String(32), default="file", server_default="file", nullable=False)
    filename = Column(String(255), nullable=False)
    file_type = Column(String(50), nullable=False)  # pdf, docx, csv, text
    storage_key = Column(Text, nullable=True)
    external_path = Column(Text, nullable=True)
    canonical_url = Column(Text, nullable=True)
    content_hash = Column(String(64), nullable=True)
    meta = Column("metadata", JSONB().with_variant(JSON(), "sqlite"), default=dict, server_default="{}", nullable=False)
    total_pages = Column(Integer, default=1, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    user = relationship("User", back_populates="documents")
    space = relationship("Space", back_populates="documents")
    session = relationship("Session", back_populates="documents")
    source = relationship("SpaceSource", back_populates="documents")
    chunks = relationship("DocumentChunk", back_populates="document", cascade="all, delete-orphan")


class DocumentChunk(Base):
    __tablename__ = "document_chunks"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    document_id = Column(UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True)
    page_number = Column(Integer, default=1, nullable=False, index=True)
    chunk_text = Column(Text, nullable=False)
    meta = Column("metadata", JSONB().with_variant(JSON(), "sqlite"), default=dict, server_default="{}", nullable=False)
    embedding = Column(HALFVEC(1024), nullable=True)
    search_vector = Column(
        TSVECTOR,
        Computed("to_tsvector('english', coalesce(chunk_text, '')) || to_tsvector('simple', coalesce(chunk_text, ''))", persisted=True),
        nullable=True
    )
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    document = relationship("Document", back_populates="chunks")


class ToolCall(Base):
    __tablename__ = "tool_calls"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    message_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="SET NULL"), nullable=True)
    tool_name = Column(String(100), nullable=False, index=True)
    input_arguments = Column(JSONB, nullable=False)
    output_payload = Column(JSONB, nullable=True)
    status = Column(String(50), default="SUCCESS", nullable=False)  # SUCCESS, FAILED, TIMEOUT, REJECTED
    execution_time_ms = Column(Float, default=0.0, nullable=False)
    sha256_hash = Column(String(64), nullable=False)  # Cryptographic audit hash
    executed_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    session = relationship("Session", back_populates="tool_calls")
    message = relationship("Message", back_populates="tool_calls")


class ProviderConnection(Base):
    __tablename__ = "provider_connections"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    provider = Column(String(32), nullable=False)
    name = Column(String(80), nullable=False)
    base_url = Column(Text, nullable=False)
    encrypted_key = Column(Text, nullable=False)
    key_suffix = Column(String(4), nullable=False)
    models = Column(JSONB, nullable=False, default=list)


class ProviderPreference(Base):
    __tablename__ = "provider_preferences"

    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    default_model_id = Column(Text, nullable=False)


class UserPreference(Base):
    __tablename__ = "user_preferences"

    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    theme_mode = Column(String(12))
    app_palette = Column(String(12))
    accent = Column(String(12))
    text_size = Column(String(12))
    show_turn_tokens = Column(Boolean)
    favorites = Column(JSONB)
    last_model_id = Column(Text)
    thinking_mode = Column(String(12))


class AttachmentCleanupJob(Base):
    __tablename__ = "attachment_cleanup_jobs"

    storage_key = Column(Text, primary_key=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class GuestSession(Base):
    __tablename__ = "guest_sessions"

    guest_id = Column(Text, primary_key=True)
    title = Column(Text, nullable=False, default="New Chat")
    model = Column(Text)
    messages = Column(JSONB, nullable=False, default=list)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, index=True)
    preview_prompt_id = Column(Text)
    preview_owns_prompt = Column(Boolean)
    preview_expires_at = Column(DateTime(timezone=True))


class GuestSessionClaim(Base):
    __tablename__ = "guest_session_claims"

    guest_id = Column(Text, primary_key=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)


class GuestSessionDeletion(Base):
    __tablename__ = "guest_session_deletions"

    guest_id = Column(Text, primary_key=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)


class ChatTurnLease(Base):
    __tablename__ = "chat_turn_leases"

    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True)
    prompt_id = Column(UUID(as_uuid=True), ForeignKey("messages.id", ondelete="CASCADE"), nullable=False)
    lease_id = Column(UUID(as_uuid=True), nullable=False, default=uuid.uuid4, server_default=text("gen_random_uuid()"))
    owns_prompt = Column(Boolean, nullable=False, server_default=text("true"))
    restore_prompt_id = Column(UUID(as_uuid=True))
    expires_at = Column(DateTime(timezone=True), nullable=False)
