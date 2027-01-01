"""Classify a turn once for prefetch, prompt guidance and tool availability."""
from dataclasses import dataclass


@dataclass(frozen=True)
class RetrievalPolicy:
    in_space: bool = False
    space_documents: bool = False
    session_documents: bool = False
    github: bool = False
    adhoc_github: bool = False
    discussions: bool = False
    automatic: bool = True
    strict: bool = False

    @classmethod
    def from_scope(cls, scope: dict, *, in_space: bool):
        sources = scope.get("space_sources") or []
        repos = [s for s in sources if s["kind"] == "github_repo" and s.get("status") != "disconnected"]
        strict = bool(scope.get("strict_kb_only"))
        adhoc = bool(scope.get("adhoc_github_repos")) and not strict
        return cls(
            in_space=in_space,
            space_documents=bool(scope.get("space_files")) or any(s["kind"] != "github_repo" for s in sources),
            session_documents=bool(scope.get("session_files")),
            github=bool(repos) or adhoc,
            adhoc_github=adhoc,
            discussions=any(s.get("chunks_count", 0) for s in repos),
            automatic=bool(scope.get("always_search_kb", True)),
            strict=strict,
        )

    @property
    def document_tools(self):
        return self.in_space or self.space_documents or self.session_documents

    @property
    def prefetch(self):
        # Synced discussions stay searchable on demand in repository-only Spaces.
        return self.automatic and (self.space_documents or self.session_documents)

    @property
    def github_first(self):
        return self.github and not self.space_documents
