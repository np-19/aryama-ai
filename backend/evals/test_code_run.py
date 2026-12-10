"""POST /api/code/run: the CodeEditor's Run button in view blocks."""
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api import code as code_api
from app.api.auth import get_current_user
from app.main import app


class _User:
    id = "u-test"


# No `with`: the app's startup (DB migrations) would run on a new event loop and
# clash with the async DB pool the rest of the suite uses. This route needs no DB.
@pytest.fixture
def client():
    app.dependency_overrides[get_current_user] = lambda: _User()
    code_api._recent_runs.clear()
    yield TestClient(app)
    app.dependency_overrides.clear()
    code_api._recent_runs.clear()


def test_runs_python_in_the_sandbox(client):
    res = client.post("/api/code/run", json={"code": "print(6 * 7)"})
    assert res.status_code == 200
    body = res.json()
    assert body["stdout"].strip() == "42"
    assert body["exit_code"] == 0
    assert body["images"] == []


def test_reports_errors_and_rejects_empty_or_huge_code(client):
    res = client.post("/api/code/run", json={"code": "raise ValueError('nope')"})
    assert res.status_code == 200
    assert "ValueError" in res.json().get("error", "") + res.json().get("stderr", "")
    assert client.post("/api/code/run", json={"code": ""}).status_code == 422
    assert client.post("/api/code/run", json={"code": "x" * (code_api.MAX_CODE_CHARS + 1)}).status_code == 422


def test_needs_a_signed_in_user():
    def reject():
        raise HTTPException(status_code=401, detail="Not authenticated")
    app.dependency_overrides[get_current_user] = reject
    try:
        assert TestClient(app).post("/api/code/run", json={"code": "print(1)"}).status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_limits_runs_per_user():
    code_api._recent_runs.clear()
    for i in range(code_api.RUNS_PER_MINUTE):
        code_api.check_rate("u1", now=100.0 + i)
    with pytest.raises(HTTPException) as err:
        code_api.check_rate("u1", now=110.0)
    assert err.value.status_code == 429
    code_api.check_rate("u2", now=110.0)  # other users are not affected
    code_api.check_rate("u1", now=170.0)  # the window moves on
