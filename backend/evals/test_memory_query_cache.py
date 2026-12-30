from collections import OrderedDict
from types import SimpleNamespace
from uuid import uuid4

from app.services import memory_recall


def test_query_vectors_are_account_scoped_bounded_and_expire(monkeypatch):
    now = [100]
    monkeypatch.setattr(memory_recall, "time", SimpleNamespace(monotonic=lambda: now[0]))
    monkeypatch.setattr(memory_recall, "_query_vectors", OrderedDict())
    monkeypatch.setattr(memory_recall, "_QUERY_VECTOR_LIMIT", 2)
    user, other = uuid4(), uuid4()

    assert memory_recall.cache_query_vector(user, "missing", None) is None
    assert memory_recall.cached_query_vector(user, "missing") is None
    assert not memory_recall._query_vectors

    vector = [0.2, 0.8]
    memory_recall.cache_query_vector(user, "topic", vector)
    vector[0] = 0.4
    assert memory_recall.cached_query_vector(user, "topic") == [0.2, 0.8]
    assert memory_recall.cached_query_vector(other, "topic") is None
    memory_recall.cache_query_vector(user, "different topic", vector)
    memory_recall.cache_query_vector(other, "topic", vector)
    assert memory_recall.cached_query_vector(user, "topic") is None
    assert memory_recall.cached_query_vector(user, "different topic") == [0.4, 0.8]

    now[0] += memory_recall._QUERY_VECTOR_TTL
    assert memory_recall.cached_query_vector(other, "topic") is None
    assert not memory_recall._query_vectors
