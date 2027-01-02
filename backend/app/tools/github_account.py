"""Read-only account tools. Authorization uses the user's own OAuth grant."""
import re

from pydantic import BaseModel, Field

from app.orchestrator.registry import tool_registry
from app.services.github_client import get_shared_github_client
from app.services.github_config import read_github_config
from app.services.github_connections import get_user_token_for_connection
from app.services.github_url import fetch_github_url_async


tool_registry.register_app(
    "github",
    summary="Source code, software projects, repositories and READMEs.",
    instructions=(
        "For personal GitHub projects start with list_my_repositories. Check more_possible and page "
        "through results before claiming full coverage. Use read_my_repository for shortlisted projects. "
        "Report access limits. Never send private repository details to public search."
    ),
    domains=("github.com", "www.github.com"),
    source_instructions=(
        "Before ranking GitHub projects, inspect promising repositories and their READMEs. "
        "Cite repository links and distinguish forks from original work."
    ),
)


class AccountInput(BaseModel):
    account: str = Field(default="", description="Connected login, required if multiple accounts.")


class RepositoryList(AccountInput):
    page: int = Field(default=1, ge=1, le=100)


class RepositoryRead(AccountInput):
    repository: str = Field(description="Repository name under this account, without owner.")


async def account_token(db, connection):
    config = read_github_config()
    client = get_shared_github_client(config)
    token = await get_user_token_for_connection(db, client, config, connection)
    await db.commit()
    return client, token


@tool_registry.register(
    name="list_my_repositories", scope="apps", app="github", workspace="staged",
    description="List repositories owned by my connected GitHub account. Inspect candidates before ranking.",
    parameters_model=RepositoryList, timeout_seconds=25,
)
async def list_my_repositories(*, db, connection, page=1):
    login = connection.account_login
    client, token = await account_token(db, connection)
    if not token:
        return {"error": "Reconnect GitHub to list authorized repositories."}
    repos = await client.list_owned_repositories(token, page)
    return {
        "account": login, "page": page, "more_possible": len(repos) == 50,
        "scope": "Owned repositories visible to this connection",
        "repositories": [
            {"name": r["name"], "url": r["html_url"], "language": r.get("language"),
             "description": (r.get("description") or "")[:160], "stars": r.get("stargazers_count"),
             "fork": r.get("fork"), "private": r.get("private")}
            for r in repos
        ],
    }


@tool_registry.register(
    name="read_my_repository", scope="apps", app="github", workspace="staged",
    description="Read a connected GitHub repository's root files and README.",
    parameters_model=RepositoryRead, timeout_seconds=25,
)
async def read_my_repository(*, db, connection, repository):
    if not re.fullmatch(r"[\w.-]{1,100}", repository, re.ASCII) or repository in {".", ".."}:
        return {"error": "Provide a repository name without an owner or path."}
    login = connection.account_login
    _, token = await account_token(db, connection)
    if not token:
        return {"error": "Reconnect GitHub to read authorized repositories."}
    return await fetch_github_url_async(f"https://github.com/{login}/{repository}", token=token)
