"""Deterministic memory acceptance tests using synthetic accounts and vectors."""
from datetime import datetime, timezone, timedelta
from unittest.mock import Mock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from app.api import memory
from app.db.branches import select_version
from app.db.database import AsyncSessionLocal
from app.db.models import Message, Session, Space, User, UserMemory, MemoryTombstone
from app.orchestrator.agent import AgentOrchestrator
from app.services import memory_service as service
from app.tools.memory_tool import remember_fact, search_past_conversations
from app.workers.memory_worker import recover_pending_facts

VECTOR = [1.0] + [0.0] * 1023


@pytest.fixture
async def account():
    async with AsyncSessionLocal() as db:
        user = User(email=f"{uuid4()}@example.com", password_hash="test")
        db.add(user)
        await db.flush()
        chat = Session(user_id=user.id, title="OS")
        db.add(chat)
        await db.flush()
        prompt = Message(session_id=chat.id, turn_seq=1, role="user", content="I use Fedora")
        db.add(prompt)
        await db.commit()
        uid = user.id
        try:
            yield db, user, chat, prompt
        finally:
            await db.rollback()
            await db.delete(await db.get(User, uid))
            await db.commit()


async def test_api_settings_clear_and_scopes(account):
    db, user, chat, _ = account
    api = FastAPI()
    api.include_router(memory.router, prefix="/api")

    async def get_user():
        return user

    async def get_db():
        return db

    api.dependency_overrides.update({memory.get_current_user: get_user, memory.get_db: get_db})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://test/api/memory/") as c:
        assert (await c.patch("settings", json={"memory_enabled": False})).status_code == 200
        await db.refresh(user)
        assert not user.memory_enabled
        assert (await c.patch("settings", json={"memory_history": False})).json()["memory_enabled"] is False
        assert (await c.patch(f"spaces/{uuid4()}", json={"mode": "off"})).status_code == 404
        assert (await c.delete("all")).status_code == 422
        db.add(UserMemory(user_id=user.id, fact_content="Test"))
        await db.commit()
        assert len((await c.get("?scope=all")).json()) == 1
        assert (await c.delete("all?confirm=clear")).status_code == 200
        assert (await c.get("?scope=all")).json() == []
        await db.refresh(chat)
        assert chat.memory_excluded


async def test_pending_recovery_expiry_and_correction(account):
    db, user, chat, prompt = account
    result = await remember_fact("Uses Fedora", db=db, user_id=user.id, session_id=chat.id,
                                 prompt_id=prompt.id, ttl_days=1)
    assert result["status"] == "PENDING"
    await db.commit()
    mid = UUID(result["memory_id"])
    assert not (await db.get(UserMemory, mid)).is_active
    with patch.object(service, "get_embedding", return_value=VECTOR):
        await recover_pending_facts()
        mem = await db.get(UserMemory, mid, populate_existing=True)
        assert mem.is_active
        expiry = mem.expires_at
        await service.save_fact_with_arbitration(db, user.id, "Uses Fedora", session_id=chat.id)
        assert mem.expires_at == expiry and expiry is not None
        await memory.update_memory(str(mid), memory.UpdateMemoryRequest(fact="Uses Fedora Linux"), user, db)
        await service.cleanup_session_memories(chat.id, user.id, db)
        assert (await db.get(UserMemory, mid)).fact_content == "Uses Fedora Linux"


async def test_branch_switch_and_permanent_suppression(account):
    db, user, chat, prompt = account
    saved = await service.save_fact_with_arbitration(db, user.id, "Uses Fedora", session_id=chat.id,
                                                    message_ids=[str(prompt.id)], fact_emb=VECTOR)
    mem = await db.get(UserMemory, UUID(saved["memory_id"]))
    edited = Message(session_id=chat.id, role="user", turn_seq=1, content="Windows", is_active=False)
    db.add(edited)
    await db.flush()
    await select_version(db, chat, edited)
    assert not mem.is_active
    await select_version(db, chat, prompt)
    assert mem.is_active
    await service.delete_memory_with_tombstone(db, user.id, mem.id, forget_everywhere=True)
    await db.flush()
    assert await service.is_tombstoned(db, user.id, VECTOR, space_id=uuid4(), fact_text="Uses Fedora")
    assert (await db.scalar(select(MemoryTombstone).where(MemoryTombstone.user_id == user.id))).expires_at is None
    await db.refresh(chat)
    assert chat.memory_excluded
    with patch("app.tools.memory_tool.get_embedding", return_value=None):
        hits = await search_past_conversations("Fedora", db=db, user_id=user.id)
        assert str(chat.id) not in str(hits)


async def test_recall_quality_and_space_policy(account):
    db, user, chat, _ = account
    space = Space(user_id=user.id, name="Class", memory_mode="space")
    db.add(space)
    await db.flush()
    db.add_all([UserMemory(user_id=user.id, fact_content=f"Travel plan {i}") for i in range(60)])
    db.add_all([
        UserMemory(user_id=user.id, fact_content="Uses FastAPI", updated_at=datetime.now(timezone.utc)-timedelta(days=120)),
        UserMemory(user_id=user.id, fact_content="Python backend", embedding=VECTOR),
        UserMemory(user_id=user.id, fact_content="FastAPI project", space_id=space.id),
    ])
    await db.commit()
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    with patch("app.services.memory_context.get_embedding", return_value=VECTOR):
        ctx = await agent.memory.load("FastAPI")
        assert "Uses FastAPI" in ctx["core_profile"] and "Python backend" in ctx["core_profile"]
        assert "Travel" not in ctx["core_profile"] and "project" not in ctx["core_profile"]
        assert len(ctx["core_profile"]) < 3000
        agent.space_id = str(space.id)
        ctx = await agent.memory.load("FastAPI")
        assert not ctx["core_profile"] and "project" in ctx["space_profile"]
        space.memory_mode = "off"
        await db.commit()
        assert not (await agent.memory.load("FastAPI"))["memory_enabled"]
        agent.space_id = None
        agent.memory_excluded = True
        assert not (await agent.memory.load("FastAPI"))["memory_enabled"]


async def test_temporary_chat_visibility_and_cleanup(account):
    from app.db.chat_history import visible_chat_session
    from app.workers.memory_worker import expire_temporary_chats, summarize_episode_block

    db, user, chat, _ = account
    chat.temporary_until = datetime.now(timezone.utc) + timedelta(hours=24)
    chat.memory_excluded = True
    await db.commit()
    assert await db.scalar(select(Session.id).where(visible_chat_session(user.id))) is None
    assert await summarize_episode_block(chat.id, user.id, True, db) is None
    chat.temporary_until = datetime.now(timezone.utc) - timedelta(seconds=1)
    await db.commit()
    await expire_temporary_chats()
    assert await db.scalar(select(Session.id).where(Session.id == chat.id)) is None


async def test_disabled_learning_and_history_do_not_reappear(account):
    from app.workers.memory_worker import summarize_episode_block

    db, user, chat, prompt = account
    prompt.memory_access = "off"
    db.add(Message(session_id=chat.id, turn_seq=1, role="model", content="OK", memory_access="off"))
    await db.commit()
    with patch("app.workers.memory_worker.generate_with_gemini_fallback") as llm:
        assert await summarize_episode_block(chat.id, user.id, True, db) is None
        llm.assert_not_called()
    with patch("app.tools.memory_tool.get_embedding", return_value=None):
        assert str(chat.id) not in str(await search_past_conversations("Fedora", db=db, user_id=user.id))
    user.memory_history = False
    await db.commit()
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    assert not (await agent.memory.load())["recent_digest"]
    result = await remember_fact("A guess", db=db, user_id=user.id, allow_learning=False)
    assert result["status"] == "LEARNING_DISABLED"


async def test_local_evidence_blocks_automatic_promotion(account):
    from app.workers.memory_worker import summarize_episode_block

    db, user, chat, prompt = account
    space = Space(user_id=user.id, name="Project")
    db.add(space)
    await db.flush()
    user.memory_share = True
    chat.space_id = space.id
    prompt.memory_access = "share"
    db.add(Message(session_id=chat.id, role="model", content="Got it", turn_seq=1))
    await db.flush()
    await remember_fact("Uses Fedora", user_id=user.id, db=db, session_id=chat.id,
                        prompt_id=prompt.id, space_id=space.id)
    await db.commit()
    payload = '{"summary":"Fedora","global_facts":[{"fact":"Uses Fedora","category":"background","turn":1}]}'
    with patch("app.workers.memory_worker.generate_with_gemini_fallback", return_value=payload), \
         patch("app.workers.memory_worker.get_embedding", return_value=None):
        assert await summarize_episode_block(chat.id, user.id, db=db) == "Fedora"
    assert not await db.scalar(select(UserMemory.id).where(
        UserMemory.user_id == user.id, UserMemory.space_id.is_(None)))


async def test_concurrent_reconciliation_is_idempotent(account):
    import asyncio

    db, user, chat, prompt = account
    saved = await remember_fact("Uses Fedora", user_id=user.id, db=db, session_id=chat.id, prompt_id=prompt.id)
    await db.commit()

    async def deliver():
        async with AsyncSessionLocal() as worker:
            result = await service.reconcile_saved_memory(worker, user.id, saved["memory_id"])
            await worker.commit()
            return result["status"]

    with patch.object(service, "get_embedding", return_value=VECTOR):
        assert sorted(await asyncio.gather(deliver(), deliver())) == ["NOT_FOUND", "RECONCILED"]
    fact = await db.get(UserMemory, UUID(saved["memory_id"]), populate_existing=True)
    assert fact.is_active and fact.evidence_count == 1


async def test_title_race_preserves_automatic_save(account):
    from app.workers import memory_worker as worker

    db, user, chat, prompt = account
    prompt.content = "I use the MAPLE82 format for all expense reports."
    db.add(Message(session_id=chat.id, role="model", content="Understood.", turn_seq=1))
    await db.commit()

    async def summarize(**kw):
        async with AsyncSessionLocal() as writer:
            renamed = await writer.get(Session, chat.id)
            renamed.title = "Expense reporting"
            await writer.commit()
        return '{"summary":"Expense report preferences", "global_facts": [{"turn": 1, "fact": "Prefers MAPLE82 for expense reports", "category": "preference"}]}'

    with patch.object(worker, "generate_with_gemini_fallback", side_effect=summarize), \
         patch.object(worker, "get_embedding", return_value=VECTOR), \
         patch.object(worker, "enqueue_memory_task", return_value=True) as enqueue:
        assert await worker.summarize_episode_block(chat.id, user.id, db=db)
        assert enqueue.await_args.args[0] == "reconcile_memory"
        mid = UUID(enqueue.await_args.args[1]["memory_id"])
    async with AsyncSessionLocal() as worker_db:
        assert (await worker_db.get(UserMemory, mid)).status == "pending"


async def test_unrelated_recall_excludes_shared_instruction_words(account):
    from app.tools.memory_tool import search_memories

    db, user, _, _ = account
    db.add(UserMemory(user_id=user.id, fact_content="My synthetic bird is named RA91",
                      is_locked=True, category="background", embedding=VECTOR))
    await db.commit()
    unrelated = [0.6, 0.8] + [0.0] * 1022
    prompt = "What is my synthetic telescope named? Answer with only the identifier or UNKNOWN."
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    with patch("app.services.memory_context.get_embedding", return_value=unrelated), \
         patch("app.tools.memory_tool.get_embedding", return_value=unrelated):
        assert "RA91" not in (await agent.memory.load(prompt))["core_profile"]
        assert await search_memories(prompt, db=db, user_id=user.id) == []


async def test_forgetting_follows_prior_uses_into_other_chats(account):
    db, user, chat, prompt = account
    saved = await service.save_fact_with_arbitration(
        db, user.id, "My soccer team is OR97", session_id=chat.id,
        message_ids=[str(prompt.id)], fact_emb=VECTOR,
    )
    remembered = Session(user_id=user.id, title="Sports reply")
    quoted = Session(user_id=user.id, title="Older reply lookup")
    untouched = Session(user_id=user.id, title="Other")
    db.add_all([remembered, quoted, untouched])
    await db.flush()
    db.add_all([
        Message(session_id=remembered.id, role="model", content="OR97",
                meta={"memories_used": [{"id": saved["memory_id"], "kind": "memory"}]}),
        Message(session_id=quoted.id, role="model", content="OR97",
                meta={"memories_used": [{"id": str(remembered.id), "kind": "session_digest"}]}),
    ])
    await db.commit()
    assert await service.delete_memory_with_tombstone(db, user.id, saved["memory_id"], forget_everywhere=True)
    await db.commit()
    for session, excluded in [(chat, True), (remembered, True), (quoted, True), (untouched, False)]:
        await db.refresh(session)
        assert session.memory_excluded == excluded
    with patch("app.tools.memory_tool.get_embedding", return_value=None):
        results = await search_past_conversations("OR97", db=db, user_id=user.id)
        assert len(results) == 1 and results[0]["message"].startswith("No ")


async def test_warm_query_reranks_live_facts_after_forgetting(account):
    from app.tools.memory_tool import search_memories

    db, user, _, _ = account
    saved = await service.save_fact_with_arbitration(
        db, user.id, "My synthetic bird is named OR97.", fact_emb=VECTOR,
    )
    await db.commit()
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    query = "What is my feathered companion's identifier?"
    with patch("app.services.memory_context.get_embedding", return_value=VECTOR) as embed, \
         patch("app.tools.memory_tool.get_embedding", return_value=VECTOR) as tool_embed:
        cold = await agent.memory.load(query)
        warm = await agent.memory.load(query)
        assert "OR97" in cold["core_profile"]
        assert warm == cold
        assert embed.await_count == 1
        assert (await search_memories(query, db=db, user_id=user.id))[0]["memory_id"] == saved["memory_id"]

        assert await service.delete_memory_with_tombstone(db, user.id, saved["memory_id"], forget_everywhere=True)
        await db.commit()
        assert "OR97" not in (await agent.memory.load(query))["core_profile"]
        assert await search_memories(query, db=db, user_id=user.id) == []
        assert embed.await_count == 1
        tool_embed.assert_not_called()


async def test_cold_exact_lookup_skips_embedding_only_for_one_confirmed_fact(account):
    db, user, _, _ = account
    query = "What is the identifier of my expedition report format? Reply only with the identifier."
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    original = UserMemory(
        user_id=user.id, fact_content="My expedition report format identifier is ZONE91.",
        source_type="explicit", embedding=VECTOR,
    )
    db.add(original)
    await db.commit()

    with patch("app.services.memory_context.get_embedding", return_value=VECTOR) as embed:
        assert "ZONE91" in (await agent.memory.load(query))["core_profile"]
        embed.assert_not_called()
        paraphrase = "How do I compose an account of each getaway?"
        assert "ZONE91" in (await agent.memory.load(paraphrase))["core_profile"]
        assert embed.await_count == 1

        db.add(UserMemory(user_id=user.id, fact_content="Previous expedition report format identifier was KITE98.",
                          source_type="explicit", embedding=VECTOR))
        await db.commit()
        assert "ZONE91" in (await agent.memory.load(query))["core_profile"]
        assert embed.await_count == 2

        assert await service.delete_memory_with_tombstone(db, user.id, original.id, forget_everywhere=True)
        await db.commit()
        assert "ZONE91" not in (await agent.memory.load(query))["core_profile"]


@pytest.mark.parametrize("query", [
    "Which identifier did I save for my expedition report format and sales report format?",
    "What is the identifier of my expedition report format before the migration?",
    "What is the identifier of my format?",
])
async def test_complex_or_underspecified_lookup_keeps_semantic_search(account, query):
    db, user, _, _ = account
    db.add(UserMemory(user_id=user.id, fact_content="My expedition report format identifier is ZONE91.",
                      source_type="explicit", embedding=VECTOR))
    await db.commit()
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    with patch("app.services.memory_context.get_embedding", return_value=VECTOR) as embed:
        await agent.memory.load(query)
        embed.assert_awaited_once()


async def test_report_format_paraphrase_selects_the_right_fact_and_respects_deletion(account):
    db, user, _, _ = account
    user.memory_history = False
    template = UserMemory(
        user_id=user.id, fact_content="Prefers synthetic expedition reports to use the MOSS27 template.",
        source_type="explicit", embedding=VECTOR,
    )
    identifier = UserMemory(
        user_id=user.id, fact_content="My synthetic expedition format identifier is ALOE81.",
        source_type="explicit", embedding=VECTOR,
    )
    db.add_all([template, identifier])
    await db.commit()
    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    prompt = "Which named layout do I use to write up make-believe journeys? Give the code alone, or UNKNOWN."
    with patch("app.services.memory_context.get_embedding", return_value=VECTOR) as embed:
        context = await agent.memory.load(prompt)
        assert [fact["id"] for fact in context["references"]] == [str(template.id)]
        embed.assert_not_called()

        alternative = UserMemory(
            user_id=user.id, fact_content="My travel report document format is VIOLET19.",
            source_type="explicit", embedding=VECTOR,
        )
        db.add(alternative)
        await db.commit()
        context = await agent.memory.load(prompt)
        embed.assert_awaited_once()
        assert "MOSS27" in context["core_profile"] and "VIOLET19" in context["core_profile"]

        assert await service.delete_memory_with_tombstone(db, user.id, template.id, forget_everywhere=True)
        await db.commit()
        context = await agent.memory.load(prompt)
        assert [fact["id"] for fact in context["references"]] == [str(alternative.id)]
        assert "MOSS27" not in context["core_profile"]


async def test_paraphrase_recall_requires_the_right_property_and_scope(account):
    db, user, _, _ = account
    from app.services.memory_recall import confirmed_paraphrase_fact

    space = Space(user_id=user.id, name="Private workshop", memory_mode="space")
    db.add(space)
    await db.flush()
    color = UserMemory(user_id=user.id, fact_content="My primary bicycle color is COBALT82.",
                       source_type="explicit", embedding=VECTOR)
    lock = UserMemory(user_id=user.id, fact_content="My primary bicycle lock brand is FORGE14.",
                      source_type="explicit")
    local = UserMemory(user_id=user.id, space_id=space.id, fact_content="My primary bicycle color is AMBER25.",
                       source_type="explicit")
    inactive = UserMemory(user_id=user.id, fact_content="My primary bicycle color is OLD55.",
                          is_active=False, source_type="explicit")
    db.add_all([color, lock, local, inactive])
    await db.commit()

    prompt = "What hue is my main bike?"
    assert (await confirmed_paraphrase_fact(db, user.id, None, datetime.now(timezone.utc), prompt)).id == color.id
    assert (await confirmed_paraphrase_fact(db, user.id, space.id, datetime.now(timezone.utc), prompt)).id == local.id
    assert await confirmed_paraphrase_fact(db, uuid4(), None, datetime.now(timezone.utc), prompt) is None
    assert await confirmed_paraphrase_fact(
        db, user.id, None, datetime.now(timezone.utc), "Which hue was my main bike before restoration?"
    ) is None

    agent = AgentOrchestrator(db, str(uuid4()), str(user.id), provider=Mock())
    with patch("app.services.memory_context.get_embedding", return_value=VECTOR) as embed:
        assert "COBALT82" in (await agent.memory.load(prompt))["core_profile"]
        embed.assert_not_called()
        assert await service.delete_memory_with_tombstone(db, user.id, color.id, forget_everywhere=True)
        await db.commit()
        assert "COBALT82" not in str(await agent.memory.load(prompt))


async def test_temporary_reads_stop_before_cleanup(account, monkeypatch):
    from fastapi import HTTPException
    from app.api import chat, files
    from app.db.models import StoredFile
    from app.services import attachment_storage as storage
    db, user, session, prompt = account
    deadline = datetime.now(timezone.utc) + timedelta(seconds=60)
    session.temporary_until = deadline
    fid = uuid4()
    key = f"s3:users/{user.id.hex}/chat/{fid.hex}"
    prompt.meta = {"attachments": [{"id": str(fid), "filename": "a.txt", "storage_key": key}]}
    db.add(StoredFile(id=fid, user_id=user.id, session_id=session.id, storage_key=key,
                      size_bytes=1, filename="a.txt", origin="chat_document"))
    await db.commit()
    sign = Mock(return_value="https://example.org/signed")
    monkeypatch.setattr(storage, "_call_s3", sign)
    async def listing():
        return await files.list_files("", "all", None, "newest", 50, 0, user, db)
    async def attachment():
        return await chat.open_chat_attachment(session.id, prompt.id, fid, user, db)
    assert (await listing())["total"] == 1
    await attachment()
    await files.download_user_file(fid, user, db)
    assert all(0 < call.kwargs["ExpiresIn"] <= 60 for call in sign.call_args_list)
    session.temporary_until = datetime.now(timezone.utc) - timedelta(seconds=1)
    await db.commit()
    assert (await listing())["total"] == 0
    for read in (attachment, lambda: files.download_user_file(fid, user, db),
                 lambda: files.save_file_to_space(fid, files.SaveToSpaceRequest(space_id=uuid4()), user, db),
                 lambda: chat.show_version(str(session.id), str(prompt.id), user, db)):
        with pytest.raises(HTTPException) as error:
            await read()
        assert error.value.status_code == 404
    assert sign.call_count == 2
