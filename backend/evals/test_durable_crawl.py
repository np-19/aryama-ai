from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app.db.database import AsyncSessionLocal
from app.db.models import Document, Space, SpaceSource, User
from app.services import source_sync, url_fetch


async def test_partial_crawl_keeps_last_good_page_and_drops_confirmed_missing(monkeypatch):
    root = "https://example.org/docs/"
    seen = []
    def serve(req):
        seen.append(str(req.url))
        if str(req.url) == root:
            return httpx.Response(200, headers={"content-type": "text/html"}, text='<a href="a">A</a><a href="a">A</a><a href="b">B</a>')
        return httpx.Response(503 if req.url.path.endswith("a") else 410)

    async with httpx.AsyncClient(transport=httpx.MockTransport(serve)) as client:
        pages = await url_fetch.crawl_url_source(root, mode="docs_prefix", client=client, validate_url=str)
    assert seen == [root, root+"a", root+"b"]
    uid, space, sid = uuid4(), uuid4(), uuid4()
    async with AsyncSessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@example.org", password_hash="x"))
        await db.flush()
        db.add(Space(id=space, user_id=uid, name="docs"))
        await db.flush()
        src = SpaceSource(id=sid, user_id=uid, space_id=space, kind="url", title=root,
                          config={"url": root, "crawl_mode": "docs_prefix"})
        db.add(src)
        await db.flush()
        for path in ("a", "b"):
            db.add(Document(user_id=uid, source_id=sid, space_id=space, filename=path,
                            file_type="html", external_path=root+path))
        await db.flush()
        monkeypatch.setattr(source_sync, "_embed_chunks_concurrently", AsyncMock())
        await source_sync._sync_url_source(db, src, crawl_fn=AsyncMock(return_value=pages))
        await db.flush()
        assert src.status == "partial" and src.item_count == 2
        assert set(await db.scalars(select(Document.external_path).where(Document.source_id == sid))) == {root, root+"a"}


async def test_failed_requests_bounded_and_large_body_rejected(monkeypatch):
    seen = []
    def serve(req):
        seen.append(req.url)
        if req.url.path == "/":
            return httpx.Response(200, headers={"content-type": "text/html"}, text="".join(f'<a href="/{i}">link</a>' for i in range(80)))
        return httpx.Response(503)
    async with httpx.AsyncClient(transport=httpx.MockTransport(serve)) as client:
        pages = await url_fetch.crawl_url_source("https://example.org/", mode="docs_prefix",
                                                 client=client, validate_url=str)
        assert pages.truncated and len(seen) == url_fetch.MAX_REQUESTS
        monkeypatch.setattr(url_fetch, "MAX_BODY_BYTES", 30)
        with pytest.raises(ValueError, match="size limit"):
            await url_fetch.fetch_web_document("https://example.org/", client=client, validate_url=str)


async def test_out_of_scope_links_do_not_use_frontier_slots():
    root = "https://example.org/docs/"
    seen = []
    def serve(req):
        seen.append(str(req.url))
        html = '<p>Page</p>'
        if str(req.url) == root:
            html += ''.join(f'<a href="/other/{i}">outside</a>' for i in range(50))
            html += '<a href="child">valid</a>'
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html)
    async with httpx.AsyncClient(transport=httpx.MockTransport(serve)) as client:
        pages = await url_fetch.crawl_url_source(root, mode="docs_prefix", client=client, validate_url=str)
    assert seen == [root, root+"child"]
    assert len(pages) == 2 and not pages.truncated
