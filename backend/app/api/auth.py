import asyncio
import uuid
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from fastapi.security import OAuth2PasswordBearer

from app.core.config import settings
from app.db.database import get_db
from app.db.models import User
from app.db.session_claims import claim_guest_session
from app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    create_refresh_token,
    decode_token
)

router = APIRouter(prefix="/auth", tags=["auth"])
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login", auto_error=False)

COOKIE_MAX_AGE = settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60

def set_refresh_cookie(response: Response, refresh_token: str) -> None:
    response.set_cookie(
        key="refreshToken",
        value=refresh_token,
        httponly=True,
        samesite=settings.RESOLVED_COOKIE_SAMESITE,
        secure=settings.RESOLVED_COOKIE_SECURE,
        max_age=COOKIE_MAX_AGE,
        path="/"
    )

def clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key="refreshToken",
        httponly=True,
        samesite=settings.RESOLVED_COOKIE_SAMESITE,
        secure=settings.RESOLVED_COOKIE_SECURE,
        path="/"
    )

def _serialize_user(user: User) -> dict:
    return {
        "id": str(user.id),
        "email": user.email,
        "name": (user.name or "").strip()
    }

class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=72)
    name: Optional[str] = None
    guest_session_id: Optional[str] = None

class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=72)
    guest_session_id: Optional[str] = None

class RefreshRequest(BaseModel):
    refresh_token: Optional[str] = None

class TokenResponse(BaseModel):
    access_token: str
    refresh_token: Optional[str] = None
    accessToken: str
    refreshToken: Optional[str] = None
    token_type: str = "bearer"
    user: dict
    claimed_session_id: Optional[str] = None

def _check_password_size(password: str) -> None:
    if len(password.encode("utf-8")) > 72:
        raise HTTPException(422, detail=[{
            "type": "string_too_long",
            "loc": ["body", "password"],
            "msg": "Password must have at most 72 UTF-8 bytes",
            "input": None,
        }])


def _parse_token_user_uuid(token: str, expected_type: str) -> uuid.UUID:
    payload = decode_token(token)
    if payload.get("type") != expected_type:
        raise ValueError("Invalid token type")
    user_id = payload.get("sub")
    if not user_id:
        raise ValueError("Missing subject")
    return uuid.UUID(str(user_id))


async def get_current_user(token: str = Depends(oauth2_scheme), db: AsyncSession = Depends(get_db)) -> User:
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        user_uuid = _parse_token_user_uuid(token, "access")
    except Exception:
        raise HTTPException(status_code=401, detail="Could not validate credentials")

    stmt = select(User).where(User.id == user_uuid)
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user

async def get_current_user_optional(token: Optional[str] = Depends(oauth2_scheme), db: AsyncSession = Depends(get_db)) -> Optional[User]:
    if not token:
        return None
    try:
        user_uuid = _parse_token_user_uuid(token, "access")
    except Exception:
        return None

    stmt = select(User).where(User.id == user_uuid)
    result = await db.execute(stmt)
    return result.scalar_one_or_none()

@router.post("/register", response_model=TokenResponse)
async def register(
    req: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_db)
):
    _check_password_size(req.password)
    normalized_email = str(req.email).strip().lower()
    clean_name = (req.name or "").strip()[:120]
    pw_hash = await asyncio.to_thread(hash_password, req.password)
    user = await db.scalar(insert(User).values(
        email=normalized_email, name=clean_name, password_hash=pw_hash,
    ).on_conflict_do_nothing(index_elements=["email"]).returning(User))
    if not user:
        raise HTTPException(status_code=400, detail="Email already registered")
    await db.commit()

    access_token = create_access_token({"sub": str(user.id), "email": user.email})
    refresh_token = create_refresh_token({"sub": str(user.id)})
    set_refresh_cookie(response, refresh_token)

    claimed_id = None
    if req.guest_session_id:
        claimed_id = await claim_guest_session(req.guest_session_id, user.id, db)

    return {
        "access_token": access_token,
        "accessToken": access_token,
        "token_type": "bearer",
        "user": _serialize_user(user),
        "claimed_session_id": claimed_id
    }

@router.post("/login", response_model=TokenResponse)
async def login(
    req: LoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db)
):
    _check_password_size(req.password)
    normalized_email = str(req.email).strip().lower()
    stmt = select(User).where(User.email == normalized_email)
    res = await db.execute(stmt)
    user = res.scalar_one_or_none()

    valid_pw = user is not None and await asyncio.to_thread(verify_password, req.password, user.password_hash)
    if not valid_pw:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    access_token = create_access_token({"sub": str(user.id), "email": user.email})
    refresh_token = create_refresh_token({"sub": str(user.id)})
    set_refresh_cookie(response, refresh_token)

    claimed_id = None
    if req.guest_session_id:
        claimed_id = await claim_guest_session(req.guest_session_id, user.id, db)

    return {
        "access_token": access_token,
        "accessToken": access_token,
        "token_type": "bearer",
        "user": _serialize_user(user),
        "claimed_session_id": claimed_id
    }

@router.post("/refresh", response_model=TokenResponse)
async def refresh_session(
    request: Request,
    response: Response,
    req: Optional[RefreshRequest] = None,
    db: AsyncSession = Depends(get_db)
):
    token = None
    if req and req.refresh_token:
        token = req.refresh_token
    else:
        token = request.cookies.get("refreshToken")

    if not token:
        raise HTTPException(status_code=401, detail="No refresh token provided")

    try:
        user_uuid = _parse_token_user_uuid(token, "refresh")
    except Exception:
        raise HTTPException(status_code=401, detail="Could not validate refresh token")

    stmt = select(User).where(User.id == user_uuid)
    res = await db.execute(stmt)
    user = res.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")

    access_token = create_access_token({"sub": str(user.id), "email": user.email})
    new_refresh_token = create_refresh_token({"sub": str(user.id)})
    set_refresh_cookie(response, new_refresh_token)

    return {
        "access_token": access_token,
        "accessToken": access_token,
        "token_type": "bearer",
        "user": _serialize_user(user)
    }

@router.post("/logout")
async def logout(response: Response):
    clear_refresh_cookie(response)
    return {"message": "Logged out successfully"}

@router.get("/me")
async def get_me(current_user: User = Depends(get_current_user)):
    return _serialize_user(current_user)
