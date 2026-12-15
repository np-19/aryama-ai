import uuid
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status, Request, Response
from pydantic import BaseModel, EmailStr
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

COOKIE_MAX_AGE = 7 * 24 * 60 * 60  # 7 days

def set_refresh_cookie(response: Response, refresh_token: str) -> None:
    response.set_cookie(
        key="refreshToken",
        value=refresh_token,
        httponly=True,
        samesite="lax",
        secure=(settings.ENV == "production"),
        max_age=COOKIE_MAX_AGE,
        path="/"
    )

def clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key="refreshToken",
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
    password: str
    name: Optional[str] = None
    guest_session_id: Optional[str] = None

class LoginRequest(BaseModel):
    email: EmailStr
    password: str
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

async def get_current_user(token: str = Depends(oauth2_scheme), db: AsyncSession = Depends(get_db)) -> User:
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        payload = decode_token(token)
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid token")
    except Exception:
        raise HTTPException(status_code=401, detail="Could not validate credentials")

    stmt = select(User).where(User.id == user_id)
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user

async def get_current_user_optional(token: Optional[str] = Depends(oauth2_scheme), db: AsyncSession = Depends(get_db)) -> Optional[User]:
    if not token:
        return None
    try:
        payload = decode_token(token)
        user_id = payload.get("sub")
        if not user_id:
            return None
    except Exception:
        return None

    stmt = select(User).where(User.id == user_id)
    result = await db.execute(stmt)
    return result.scalar_one_or_none()

@router.post("/register", response_model=TokenResponse)
async def register(
    req: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_db)
):
    stmt = select(User).where(User.email == req.email)
    res = await db.execute(stmt)
    if res.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Email already registered")

    clean_name = (req.name or "").strip()[:120]
    user = User(
        email=req.email,
        name=clean_name,
        password_hash=hash_password(req.password)
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    access_token = create_access_token({"sub": str(user.id), "email": user.email})
    refresh_token = create_refresh_token({"sub": str(user.id)})
    set_refresh_cookie(response, refresh_token)

    claimed_id = None
    if req.guest_session_id:
        claimed_id = await claim_guest_session(req.guest_session_id, user.id, db)

    return {
        "access_token": access_token,
        "accessToken": access_token,
        "refresh_token": refresh_token,
        "refreshToken": refresh_token,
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
    stmt = select(User).where(User.email == req.email)
    res = await db.execute(stmt)
    user = res.scalar_one_or_none()

    if not user or not verify_password(req.password, user.password_hash):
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
        "refresh_token": refresh_token,
        "refreshToken": refresh_token,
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
        payload = decode_token(token)
        if payload.get("type") != "refresh":
            raise HTTPException(status_code=401, detail="Invalid token type")
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid token payload")
    except Exception:
        raise HTTPException(status_code=401, detail="Could not validate refresh token")

    stmt = select(User).where(User.id == user_id)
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
        "refresh_token": new_refresh_token,
        "refreshToken": new_refresh_token,
        "token_type": "bearer",
        "user": _serialize_user(user)
    }

@router.post("/logout")
async def logout(response: Response):
    clear_refresh_cookie(response)
    return {"message": "Logged out successfully"}

@router.get("/me")
@router.get("/user")
async def get_me(current_user: User = Depends(get_current_user)):
    return _serialize_user(current_user)
