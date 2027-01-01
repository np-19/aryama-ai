import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, SecretStr, field_validator
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_user
from app.db.database import get_db
from app.services.user_preferences import write_preferences
from app.db.models import ProviderConnection, ProviderPreference, User
from app.providers.destinations import custom_base_url
from app.providers.model_metadata import resolve_known_metadata
from app.services.provider_connections import (
    PRESETS, available_models, cipher, discover_models, owned_connection, read_key, save_key, verify_custom_key,
)

router = APIRouter(prefix="/integrations", tags=["integrations"])


class KeyInput(BaseModel):
    api_key: SecretStr = Field(min_length=1, max_length=4096)

    @field_validator("api_key")
    @classmethod
    def valid_header_value(cls, value):
        raw = value.get_secret_value()
        if not all(33 <= ord(char) <= 126 for char in raw):
            raise ValueError("Invalid API key.")
        return value


class ProviderInput(KeyInput):
    provider: Literal["anthropic", "openai", "gemini", "custom"]
    base_url: str = Field(default="", max_length=2048)

    def destination(self):
        if self.provider != "custom":
            return PRESETS[self.provider]
        try:
            return custom_base_url(self.base_url)
        except ValueError as error:
            raise HTTPException(400, str(error)) from None


class ModelInput(BaseModel):
    id: str = Field(min_length=1, max_length=200, pattern=r"^[\w.\-:/@+]+$")
    name: str | None = Field(default=None, max_length=120)
    context_window: int | None = Field(default=None, ge=1024, le=10_000_000)
    vision: bool | None = None
    tools: bool | None = None
    thinking: bool | None = None
    description: str | None = Field(default=None, max_length=240)


class EnabledModels(BaseModel):
    models: list[ModelInput] = Field(max_length=50)

    @field_validator("models")
    @classmethod
    def unique_ids(cls, models):
        if len({model.id for model in models}) != len(models):
            raise ValueError("Model IDs must be unique.")
        return models


class NewConnection(ProviderInput, EnabledModels):
    name: str = Field(min_length=1, max_length=80, pattern=r"\S")


class ReplacementKey(KeyInput):
    test_model: str | None = Field(default=None, max_length=200)


class DefaultModel(BaseModel):
    model_id: str = Field(min_length=1, max_length=250)


def _enrich_model_input(provider: str, model: ModelInput, discovered_by_id: dict[str, dict] | None = None) -> dict:
    dumped = model.model_dump(exclude_none=True)
    meta = (discovered_by_id or {}).get(model.id)
    known = resolve_known_metadata(model.id, provider=provider)
    saved_name = (dumped.get("name") or "").strip()
    if not saved_name or saved_name == model.id:
        resolved_name = (meta.get("name") if meta else None) or known.get("name")
        if resolved_name and resolved_name != model.id:
            dumped["name"] = resolved_name
        else:
            dumped.pop("name", None)
    for key in ("context_window", "vision", "tools", "thinking"):
        if key not in dumped:
            val = meta.get(key) if meta and meta.get(key) is not None else known.get(key)
            if val is not None:
                dumped[key] = val
    dumped["vision"] = bool(dumped.get("vision", False))
    dumped["tools"] = bool(dumped.get("tools", False))
    dumped["thinking"] = bool(dumped.get("thinking", False))
    if meta and meta.get("description") and "description" not in dumped:
        dumped["description"] = meta["description"]
    return {k: v for k, v in dumped.items() if v is not None}


def _public_model(provider: str, model: dict) -> dict:
    if not isinstance(model, dict) or not model.get("id"):
        return model
    item = dict(model)
    known = resolve_known_metadata(item["id"], provider=provider)
    saved_name = (item.get("name") or "").strip()
    if (not saved_name or saved_name == item["id"]) and known.get("name") and known["name"] != item["id"]:
        item["name"] = known["name"]
    ctx = item.get("context_window")
    if not (isinstance(ctx, int) and not isinstance(ctx, bool) and ctx >= 1024):
        item["context_window"] = known.get("context_window")
    if not isinstance(item.get("thinking"), bool):
        item["thinking"] = bool(known.get("thinking", False))
    if not isinstance(item.get("vision"), bool):
        item["vision"] = bool(known.get("vision", False))
    if not isinstance(item.get("tools"), bool):
        item["tools"] = bool(known.get("tools", False))
    return item


def public_connection(row):
    return {
        "id": str(row.id), "provider": row.provider, "name": row.name,
        "base_url": row.base_url, "key_suffix": row.key_suffix,
        "models": [_public_model(row.provider, model) for model in (row.models or [])],
    }


@router.get("")
async def list_connections(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(select(ProviderConnection).where(ProviderConnection.user_id == user.id).order_by(ProviderConnection.name))
    return [public_connection(row) for row in rows]


@router.post("/discover")
async def discover(body: ProviderInput, user: User = Depends(get_current_user)):
    # Read-only: the key is used once for this request and never stored, so model
    # discovery must work even before the server's encryption key is configured.
    return {"models": await discover_models(body.provider, body.destination(), body.api_key.get_secret_value())}


@router.post("", status_code=201)
async def connect(body: NewConnection, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cipher()
    endpoint = body.destination()
    key = body.api_key.get_secret_value()
    discovered = await discover_models(body.provider, endpoint, key)
    discovered_by_id = {
        item["id"]: item
        for item in (discovered or [])
        if isinstance(item, dict) and item.get("id")
    }
    saved_models = [_enrich_model_input(body.provider, model, discovered_by_id) for model in body.models]
    row = ProviderConnection(
        id=uuid.uuid4(), user_id=user.id, provider=body.provider, name=body.name.strip(),
        base_url=endpoint, models=saved_models,
    )
    save_key(row, key)
    result = public_connection(row)
    db.add(row)
    await db.commit()
    return result


@router.put("/default", status_code=204)
async def set_default(body: DefaultModel, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    models = await available_models(db, user.id)
    if not any(m.id == body.model_id for m in models):
        raise HTTPException(404, "The selected model is unavailable.")
    statement = insert(ProviderPreference).values(user_id=user.id, default_model_id=body.model_id)
    await db.execute(statement.on_conflict_do_update(
        index_elements=[ProviderPreference.user_id], set_={"default_model_id": body.model_id},
    ))
    await write_preferences(db, user.id, last_model_id=None)
    await db.commit()
    return Response(status_code=204)


@router.get("/{connection_id}/models")
async def refresh_models(connection_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await owned_connection(db, user.id, connection_id)
    return {"models": await discover_models(row.provider, row.base_url, read_key(row))}


@router.put("/{connection_id}/models")
async def manage_models(connection_id: uuid.UUID, body: EnabledModels, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await owned_connection(db, user.id, connection_id, lock=True)
    row.models = [_enrich_model_input(row.provider, model) for model in body.models]
    await db.execute(delete(ProviderPreference).where(
        ProviderPreference.user_id == user.id,
        ProviderPreference.default_model_id.startswith(f"connected:{row.id}:"),
        ProviderPreference.default_model_id.not_in([f"connected:{row.id}:{model.id}" for model in body.models]),
    ))
    result = public_connection(row)
    await db.commit()
    return result


@router.put("/{connection_id}/key")
async def replace_key(connection_id: uuid.UUID, body: ReplacementKey, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await owned_connection(db, user.id, connection_id, lock=True)
    key = body.api_key.get_secret_value()
    if await discover_models(row.provider, row.base_url, key) is None:
        if body.test_model is None:
            raise HTTPException(409, "The provider has no model list. Use Test and replace key to verify it.")
        if not any(model["id"] == body.test_model for model in row.models):
            raise HTTPException(400, "Choose an enabled model for the provider test.")
        await verify_custom_key(row.base_url, key, body.test_model)
    save_key(row, key)
    result = public_connection(row)
    await db.commit()
    return result


@router.delete("/{connection_id}", status_code=204)
async def disconnect(connection_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    from sqlalchemy import update
    from app.db.models import Space, UserPreference

    row = await owned_connection(db, user.id, connection_id, lock=True)
    prefix = f"connected:{row.id}:"
    await db.execute(delete(ProviderPreference).where(
        ProviderPreference.user_id == user.id,
        ProviderPreference.default_model_id.startswith(prefix),
    ))
    await db.execute(update(Space).where(
        Space.user_id == user.id,
        Space.default_model_id.startswith(prefix),
    ).values(default_model_id=None))
    await db.execute(update(UserPreference).where(
        UserPreference.user_id == user.id,
        UserPreference.last_model_id.startswith(prefix),
    ).values(last_model_id=None))
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)
