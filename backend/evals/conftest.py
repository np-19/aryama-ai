"""Keep background Gemini calls local unless a live evaluation was selected."""
from unittest.mock import AsyncMock, Mock

import pytest


@pytest.fixture(autouse=True)
def background_provider(request, monkeypatch):
    if request.node.get_closest_marker("live"):
        return
    from app.core import gemini_helper
    client = Mock()
    client.aio.models.generate_content = AsyncMock(return_value=Mock(candidates=[], text=""))
    monkeypatch.setattr(gemini_helper, "get_background_genai_client", lambda: client)
