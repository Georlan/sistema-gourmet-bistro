"""First-party trusted browser extension of the canonical staff login."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import re
import secrets
from datetime import timedelta
from time import time

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..config import settings
from ..database import TenantSession, engine, get_db, tenant_session_scope
from ..schemas import LoginRequest
from ..security import _authenticated_user_from_token, create_access_token, get_user_token_version
from ..services.operator_browser_registry import locked_grants
from .auth import _login_user_payload, login

router = APIRouter(prefix="/api/operator-browser", include_in_schema=False)
COOKIE = "__Host-koma-operator-browser"
ORIGIN = "https://app.komafood.com.br"
ALLOWED_ROLES = frozenset({"caixa", "gerente", "admin"})
GRANT_SECONDS = 7 * 86400
MAX_BROWSER_ACCOUNTS = 4
COOKIE_VALUE = re.compile(r"[A-Za-z0-9_-]{43}\Z")


def pilot_tenants(request: Request) -> frozenset[int]:
    secret = os.environ.get("KOMA_BROWSER_SESSION_EDGE_KEY", "")
    qa_origin = os.environ.get("KOMA_BROWSER_SESSION_QA_ORIGIN", "")
    allowed_origin = qa_origin if re.fullmatch(r"https://[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev", qa_origin) else ORIGIN
    if os.environ.get("KOMA_BROWSER_SESSION_ENABLED") != "true" or len(secret) < 32 \
            or request.headers.get("origin") != allowed_origin or not hmac.compare_digest(
                request.headers.get("x-koma-operator-edge", "").encode(), secret.encode()):
        raise HTTPException(status_code=404)
    ids = frozenset(int(v) for item in os.environ.get("KOMA_BROWSER_SESSION_PILOT_TENANTS", "").split(",")
                    if (v := item.strip()).isascii() and v.isdigit() and len(v) <= 9 and int(v) > 0)
    # Explicitly excluded from this pilot, regardless of a mistaken allowlist.
    result = ids - {6}
    if not result or engine.dialect.name != "postgresql":
        raise HTTPException(status_code=404)
    return result


def cookie_hash(raw: str | None) -> bytes | None:
    return hashlib.sha256(raw.encode()).digest() if raw and COOKIE_VALUE.fullmatch(raw) else None


def set_cookie(response: Response, value: str | None):
    attrs = dict(path="/", secure=True, httponly=True, samesite="lax")
    if value:
        response.set_cookie(COOKIE, value, max_age=GRANT_SECONDS, **attrs)
    else:
        response.delete_cookie(COOKIE, **attrs)


class BrowserLogin(LoginRequest):
    remember_browser: bool = False


class Choice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    choice: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{16}$")


def live_user(db: Session, grant: tuple, allowed: frozenset[int]) -> dict | None:
    user_id, tenant_id, version, expiry = grant
    if expiry <= time() or tenant_id not in allowed:
        return None
    with tenant_session_scope(db, tenant_id):
        # Canonical status/tenant/revocation check; this internal token never
        # leaves the process. The fresh tab token is emitted only after choice.
        check = create_access_token(subject=user_id, restaurante_id=tenant_id, token_version=version,
                                    expires_delta=timedelta(minutes=1))
        try:
            user = _authenticated_user_from_token(check, db)
        except HTTPException as exc:
            if exc.status_code not in (401, 403):
                raise
            return None
        data = _login_user_payload(user)
        return data if data.get("role") in ALLOWED_ROLES else None


@router.post("/login")
def browser_login(data: BrowserLogin, request: Request, response: Response,
                  allowed: frozenset[int] = Depends(pilot_tenants), db: Session = Depends(get_db)):
    try:
        request.state.operator_edge_client_ip = str(ipaddress.ip_address(
            request.headers.get("x-koma-operator-client-ip", "")))
    except ValueError:
        # An authenticated edge without a real IP must not create a new
        # IP-rate-limit bucket shared by every operator.
        raise HTTPException(status_code=503, detail="Use o login normal e tente lembrar o navegador mais tarde.")
    response.headers["Cache-Control"] = "no-store"
    raw = request.cookies.get(COOKIE)
    digest = cookie_hash(raw)
    result = login(data, request, db)
    u = result["usuario"]
    if not digest and (not data.remember_browser or u["restaurante_id"] not in allowed or u["role"] not in ALLOWED_ROLES):
        return result
    # Close the canonical login transaction before taking a separate registry
    # connection and its lock. Never hold the registry during bcrypt work.
    issued_version = jwt.decode(result["access_token"], settings.SECRET_KEY, algorithms=[settings.ALGORITHM])["tv"]
    with tenant_session_scope(db, u["restaurante_id"]):
        version = get_user_token_version(db, user_id=u["id"], restaurante_id=u["restaurante_id"])
    if version != issued_version:
        return {**result, "browser_remembered": False}
    with locked_grants(engine, digest) as (grants, target, _conn):
        if not data.remember_browser or u["restaurante_id"] not in allowed or u["role"] not in ALLOWED_ROLES:
            grants.clear()
            target[0] = None
            set_cookie(response, None)
            return result
        for handle in [h for h, g in grants.items() if g[3] <= time() or g[1] not in allowed]:
            del grants[handle]
        # Do not allow an unrecognized browser-supplied value to become trusted.
        raw = raw if grants and digest else secrets.token_urlsafe(32)
        for handle in [h for h, g in grants.items() if g[:2] == (u["id"], u["restaurante_id"])]:
            del grants[handle]
        if len(grants) >= MAX_BROWSER_ACCOUNTS:
            # Do not choose a tenant by evicting some other remembered account.
            return {**result, "browser_remembered": False}
        grants[secrets.token_urlsafe(12)] = (u["id"], u["restaurante_id"], version, time() + GRANT_SECONDS)
        target[0] = cookie_hash(raw)
        set_cookie(response, raw)
        # Browser login has canonical LoginResponse fields plus this opt-in outcome.
        return {**result, "browser_remembered": True}


@router.post("/resume")
def browser_resume(data: Choice, request: Request, response: Response,
                   allowed: frozenset[int] = Depends(pilot_tenants)):
    response.headers["Cache-Control"] = "no-store"
    digest = cookie_hash(request.cookies.get(COOKIE))
    if digest is None:
        return {"kind": "login"}
    with locked_grants(engine, digest) as (grants, _, conn), TenantSession(
        bind=conn, restaurante_id=None, join_transaction_mode="create_savepoint"
    ) as db:
        candidates = {}
        for handle, grant in list(grants.items()):
            user = live_user(db, grant, allowed)
            if user:
                candidates[handle] = user
            else:
                del grants[handle]
        if not candidates:
            set_cookie(response, None)
            return {"kind": "login"}
        if data.choice is None and len(candidates) > 1:
            return {"kind": "choose", "options": [
                {"id": handle, "label": user["nome"], "tenantId": user["restaurante_id"]}
                for handle, user in candidates.items()
            ]}
        selected = data.choice or next(iter(candidates))
        if selected not in candidates:
            return {"kind": "login"}
        user, grant = candidates[selected], grants[selected]
        remaining = int(grant[3] - time())
        if remaining <= 0:
            return {"kind": "login"}
        token = create_access_token(subject=grant[0], restaurante_id=grant[1], token_version=grant[2],
                                    expires_delta=timedelta(seconds=min(12 * 3600, remaining)),
                                    extra_claims={"operator_browser": True})
        return {"kind": "session", "access_token": token, "usuario": user}


@router.post("/forget", status_code=204)
def browser_forget(request: Request, response: Response, _allowed=Depends(pilot_tenants)):
    response.headers["Cache-Control"] = "no-store"
    digest = cookie_hash(request.cookies.get(COOKIE))
    if digest:
        with locked_grants(engine, digest) as (grants, target, _conn):
            grants.clear()
            target[0] = None
    set_cookie(response, None)
