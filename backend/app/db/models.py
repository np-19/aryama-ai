import uuid
from datetime import datetime, timezone
from typing import Optional, List
from sqlalchemy import (
    Column, String, Text, Integer, Float, Boolean, DateTime,
    ForeignKey, Index, Computed
)
from sqlalchemy.dialects.postgresql import UUID, JSONB, TSVECTOR
from sqlalchemy.orm import relationship
from pgvector.sqlalchemy import HALFVEC
from app.db.database import Base

def generate_uuid():
    return str(uuid.uuid4())

class User(Base):
    __tablename__ = "users"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email = Column(String(255), unique=True, nullable=False, index=True)
    name = Column(String(120), nullable=False, default="", server_default="")
    password_hash = Column(String(255), nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    # Memory v2 User Fields
    memory_enabled = Column(Boolean, default=True, nullable=False)
    compiled_memory_profile = Column(Text, default="", nullable=False)
    profile_dirty = Column(Boolean, default=False, nullable=False)
    profile_compiled_at = Column(DateTime(timezone=True), nullable=True)

    sessions = relationship("Session", back_populates="user", cascade="all, delete-orphan")
    spaces = relationship("Space", back_populates="user", cascade="all, delete-orphan")
    memories = relationship("UserMemory", back_populates="user", cascade="all, delete-orphan")
    documents = relationship("Document", back_populates="user", cascade="all, delete-orphan")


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
    compiled_space_profile = Column(Text, default="", nullable=False)
    profile_dirty = Column(Boolean, default=False, nullable=False)

    user = relationship("User", back_populates="spaces")
    sessions = relationship("Session", back_populates="space", cascade="all, delete-orphan")
    documents = relationship("Document", back_populates="space", cascade="all, delete-orphan")


class Session(Base):
    __tablename__ = "sessions"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    title = Column(String(255), default="New Chat", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
    
    # Memory v2 Session Fields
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
    
    status = Column(String(20), default="active", nullable=False, index=True)  # active, superseded, expired, deleted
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

    memory_id = Column(UUID(as_uuid=True), ForeignKey("user_memories.id", ondelete="CASCADE"), primary_key=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True, index=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class MemoryTombstone(Base):
    __tablename__ = "memory_tombstones"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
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


class Document(Base):
    __tablename__ = "documents"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=True, index=True)
    filename = Column(String(255), nullable=False)
    file_type = Column(String(50), nullable=False)  # pdf, docx, csv, text
    storage_key = Column(Text, nullable=True)
    total_pages = Column(Integer, default=1, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    user = relationship("User", back_populates="documents")
    space = relationship("Space", back_populates="documents")
    session = relationship("Session", back_populates="documents")
    chunks = relationship("DocumentChunk", back_populates="document", cascade="all, delete-orphan")


class DocumentChunk(Base):
    __tablename__ = "document_chunks"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    document_id = Column(UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True)
    page_number = Column(Integer, default=1, nullable=False, index=True)
    chunk_text = Column(Text, nullable=False)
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
    artifacts = relationship("GeneratedArtifact", back_populates="tool_call", cascade="all, delete-orphan")


class GeneratedArtifact(Base):
    __tablename__ = "generated_artifacts"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tool_call_id = Column(UUID(as_uuid=True), ForeignKey("tool_calls.id", ondelete="CASCADE"), nullable=True, index=True)
    artifact_type = Column(String(50), nullable=False)  # plot, csv, file, table
    file_path = Column(String(512), nullable=False)
    mime_type = Column(String(100), default="image/png", nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    
    tool_call = relationship("ToolCall", back_populates="artifacts")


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
