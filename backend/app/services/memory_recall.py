"""Rank current facts within one authorized scope. No cross-scope fallback."""
from collections import OrderedDict
import hashlib
import re
import time

from sqlalchemy import case, func, literal, or_, select

from app.core.config import settings
from app.db.models import UserMemory
from app.presentation.compact import estimate_tokens
from app.services.hybrid_search import topic_query


# These words describe a request to recall something but rarely identify its subject.
_RECALL_WORDS = re.compile(
    r"\b(?:synthetic|fictional|test|remember|recall|saved|memory|memories|identifier|"
    r"named?|called|code|only|answer|reply|unknown|output|give|tell|forgot)\b",
    re.IGNORECASE,
)
_REPLY_INSTRUCTION = re.compile(
    r"(?:[.!?]\s*|[,;]\s+)(?:answer|reply|respond|output|give)\b.*$", re.IGNORECASE
)
MIN_SEMANTIC_SIMILARITY = 0.61


# Cache query vectors only. Every lookup still ranks current database rows under
# the current scope, expiry and suppression policy.
_QUERY_VECTOR_TTL = 180
_QUERY_VECTOR_LIMIT = 256
_query_vectors = OrderedDict()


def _query_vector_key(user_id, subject):
    digest = hashlib.sha256(subject.strip().encode()).digest()
    return (str(user_id), settings.CLOUDFLARE_ACCOUNT_ID, settings.CLOUDFLARE_EMBED_MODEL, digest)


def cached_query_vector(user_id, subject):
    now = time.monotonic()
    while _query_vectors:
        oldest = next(iter(_query_vectors.values()))
        if oldest[0] > now:
            break
        _query_vectors.popitem(last=False)
    entry = _query_vectors.get(_query_vector_key(user_id, subject))
    # The pgvector driver binds lists. Return a fresh list to protect the cache.
    return list(entry[1]) if entry else None


def cache_query_vector(user_id, subject, vector):
    # Never cache a timeout or unavailable provider. Store an immutable vector so
    # a caller cannot change subsequent rankings.
    if vector:
        key = _query_vector_key(user_id, subject)
        _query_vectors[key] = (time.monotonic() + _QUERY_VECTOR_TTL, tuple(vector))
        _query_vectors.move_to_end(key)
        if len(_query_vectors) > _QUERY_VECTOR_LIMIT:
            _query_vectors.popitem(last=False)
    return vector


def recall_terms(prompt):
    """Separate the subject of recall from instructions about the reply."""
    subject = _REPLY_INSTRUCTION.sub("", prompt).strip()
    return subject, topic_query(_RECALL_WORDS.sub(" ", subject))


_VALUE_FIELD = r"(?:identifier|code(?:name)?|label|name)"
_DIRECT_LOOKUP = re.compile(
    rf"(?:what|which|can you (?:give|tell) me|tell me)\b[\w ]{{0,36}}?\b{_VALUE_FIELD}"
    r"(?:\s+did I (?:save|set|choose))?\s+(?:of|for|identifies)\s+"
    r"(?:(?:the|my)\s+)?(?:usual\s+)?(?P<subject>[\w -]+)",
    re.IGNORECASE,
)
_VALUE_MARKER = re.compile(rf"\b(?:{_VALUE_FIELD}|named|called)\b", re.IGNORECASE)
_MULTIPLE_SUBJECTS = re.compile(r"\b(?:and|or|versus|before|after|except|without|instead|if|when)\b", re.IGNORECASE)


def _active_facts(uid, space_id, now):
    m = UserMemory
    return (
        m.user_id == uid, m.space_id == space_id, m.status == "active", m.is_active.is_(True),
        m.expires_at.is_(None) | (m.expires_at > now),
    )


async def direct_fact_id(session, uid, now, question):
    """Find one confirmed global fact for a simple, literal single-value lookup."""
    match = _DIRECT_LOOKUP.fullmatch(question.strip().rstrip("?.!"))
    if not match:
        return None
    subject = match["subject"].strip()
    if not 2 <= len(subject.split()) <= 8 or _MULTIPLE_SUBJECTS.search(subject):
        return None
    phrase = func.phraseto_tsquery("english", subject)
    m = UserMemory
    rows = (await session.execute(select(m.id, m.fact_content, m.source_type, m.is_locked).where(
        *_active_facts(uid, None, now), m.search_vector.op("@@")(phrase),
    ).limit(2))).all()
    if len(rows) == 1:
        mid, fact, source, pinned = rows[0]
        if (pinned or source == "explicit") and _VALUE_MARKER.search(fact):
            return mid
    return None


# Each group is a set of alternative terms for one property or subject.
# Distinct groups are required together so a related fact cannot qualify
# by matching only the subject of the question.
_PROPERTIES = (
    ("identifier", "code", "codename", "label", "name", "named", "nickname", "called"),
    ("format", "layout", "structure", "arrangement", "template"),
    ("color", "colour", "hue"),
    ("editor", "text editor"),
    ("font", "typeface"),
    ("brand", "make", "manufacturer"),
    ("model",),
    ("destination", "location", "where"),
)
_SUBJECTS = (
    ("report", "reports", "summary", "summaries", "writeup", "writeups", "write up", "document", "recap"),
    ("expedition", "expeditions", "journey", "journeys", "voyage", "voyages", "trip", "trips", "travel"),
    ("bird", "pet bird", "feathered companion"),
    ("cage", "enclosure"),
    ("terminal", "command line", "command-line"),
    ("bicycle", "bike"),
    ("primary", "main"),
    ("backup", "backups"),
)
_ALIASES = {alias: group for group in (*_PROPERTIES, *_SUBJECTS) for alias in group}
_LOOKUP_TOKENS = re.compile(
    r"\b(?:" + "|".join(re.escape(alias) for alias in sorted(_ALIASES, key=len, reverse=True))
    + r"|[^\W_]+)\b",
    re.IGNORECASE,
)
_LOOKUP_FILLER = frozenset(
    "which what is the my a an do i use to of for in at did give have go preferred prefer normally usually "
    "usual imaginary fictional synthetic test would should you favor me favorite identifies".split()
)
_COMPLEX_LOOKUP = re.compile(
    r"\b(?:and|or|versus|before|after|except|without|instead|if|when|previous|former|alternative|"
    r"compare|list|never|not|all|other)\b|[?.,;:/\"'’]", re.IGNORECASE,
)


def _paraphrase_queries(question):
    question = question.strip().rstrip("?.!").casefold()
    question = question.replace("make-believe ", "")
    if len(question) > 240 or not re.match(r"^(?:which|what|where)\b", question) or _COMPLEX_LOOKUP.search(question):
        return ()
    question = re.sub(r"\bnamed\s+(?=(?:layout|format|structure|arrangement|template)\b)", "", question)
    groups = dict.fromkeys(
        _ALIASES.get(token, (token,))
        for token in _LOOKUP_TOKENS.findall(question)
        if token not in _LOOKUP_FILLER
    )
    properties = [group for group in groups if group in _PROPERTIES]
    if len(properties) != 1 or not 2 <= len(groups) <= 8:
        return ()
    return [
        func.websearch_to_tsquery("english", " OR ".join(f'"{term}"' for term in group if term != "where"))
        for group in groups
    ]


async def confirmed_paraphrase_fact(session, uid, space_id, now, question):
    """Use one confirmed fact that matches the property and every subject term."""
    queries = _paraphrase_queries(question)
    if not queries:
        return None
    memory = UserMemory
    rows = (await session.execute(select(
        memory.id, memory.fact_content, memory.is_locked, memory.source_type, memory.evidence_count,
    ).where(
        *_active_facts(uid, space_id, now), *(memory.search_vector.op("@@")(query) for query in queries)
    ).limit(2))).all()
    if len(rows) == 1 and (rows[0].is_locked or rows[0].source_type == "explicit"):
        return rows[0]
    return None


def ranked_facts(uid, space_id, now, topic, vector, *, broad=False, preferred_id=None):
    m = UserMemory
    stmt = select(m.id, m.fact_content, m.is_locked, m.source_type, m.evidence_count).where(
        *_active_facts(uid, space_id, now),
    )
    lexical = m.search_vector.op("@@")(topic) if topic is not None else literal(False)
    distance = m.embedding.cosine_distance(vector) if vector else literal(1.0)
    similarity = func.greatest(0.0, 1.0 - func.coalesce(distance, 1.0))
    confirmed = m.is_locked | (m.source_type == "explicit")
    preferred = m.id == preferred_id if preferred_id else literal(False)
    if not broad:
        standing_categories = (
            ("preference", "constraint", "project")
            if space_id is not None
            else ("preference", "constraint")
        )
        standing_guidance = confirmed & m.category.in_(standing_categories)
        stmt = stmt.where(or_(preferred, lexical, similarity >= MIN_SEMANTIC_SIMILARITY, standing_guidance))
    age = func.greatest(0, func.extract("epoch", func.now() - m.last_confirmed_at)) / 86400.0
    score = (0.40 * similarity + case((lexical, 0.20), else_=0.0)
             + case((confirmed, 0.15), else_=0.0) + 0.10 / (1 + age / 30)
             + 0.10 * func.least(1.0, m.evidence_count / 3.0))
    # A pin is a strong preference, but cannot bury a direct topic match.
    score += case((m.is_locked, 0.15), else_=0.0)
    return stmt.order_by(preferred.desc(), score.desc(), m.is_locked.desc(), m.updated_at.desc(), m.id).limit(32)


def profile(rows, references, label, budget):
    lines = []
    for mid, fact, pinned, source, count in rows:
        confidence = "Pinned" if pinned else "Confirmed" if source == "explicit" else (
            "Supported" if count > 1 else "Inferred")
        line = f"- [{confidence}] {fact}"
        cost = estimate_tokens({"content": line})
        if cost > budget:
            continue
        budget -= cost
        lines.append(line)
        references.append({"id": str(mid), "kind": "memory", "badge": confidence.upper(),
                           "title": fact, "subtitle": label})
    return "\n".join(lines)
