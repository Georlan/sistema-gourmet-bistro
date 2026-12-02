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
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from ..config import settings
from ..database import TenantSession, engine, get_db, tenant_session_scope
from ..schemas import LoginRequest
from ..security import _authenticated_user_from_token, create_access_token, get_user_token_version
from ..services.operator_browser_registry import locked_grant
from .auth import _login_user_payload, login

router = APIRouter(prefix="/api/operator-browser", include_in_schema=False)
COOKIE = "__Host-koma-operator-browser"
ORIGIN = "https://app.komafood.com.br"
ALLOWED_ROLES = frozenset({"caixa", "gerente", "admin"})
GRANT_SECONDS = 7 * 86400
COOKIE_VALUE = re.compile(r"[A-Za-z0-9_-]{43}\Z")


TenantScope = frozenset[int] | None  # None is the explicit general rollout.


def tenant_is_eligible(tenant_id: int, allowed: TenantScope) -> bool:
    return tenant_id > 0 and (allowed is None or tenant_id in allowed)


def authenticate_operator_browser_edge(request: Request) -> TenantScope:
    secret = os.environ.get("KOMA_BROWSER_SESSION_EDGE_KEY", "")
    qa_origin = os.environ.get("KOMA_BROWSER_SESSION_QA_ORIGIN", "")
    allowed_origin = qa_origin if re.fullmatch(r"https://[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev", qa_origin) else ORIGIN
    if os.environ.get("KOMA_BROWSER_SESSION_ENABLED") != "true" or len(secret) < 32 \
            or request.headers.get("origin") != allowed_origin or not hmac.compare_digest(
                request.headers.get("x-koma-operator-edge", "").encode(), secret.encode()):
        raise HTTPException(status_code=403)
    if engine.dialect.name != "postgresql":
        raise HTTPException(status_code=403)
    if os.environ.get("KOMA_BROWSER_SESSION_ROLLOUT") == "all":
        return None
    ids = frozenset(int(v) for item in os.environ.get("KOMA_BROWSER_SESSION_PILOT_TENANTS", "").split(",")
                    if (v := item.strip()).isascii() and v.isdigit() and len(v) <= 9 and int(v) > 0)
    # Explicitly excluded from this pilot, regardless of a mistaken allowlist.
    result = ids - {6}
    if not result:
        raise HTTPException(status_code=403)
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


class ResumeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


def live_user(db: Session, grant: tuple, allowed: TenantScope) -> dict | None:
    user_id, tenant_id, version, expiry = grant
    if expiry <= time() or not tenant_is_eligible(tenant_id, allowed):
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
                  allowed: TenantScope = Depends(authenticate_operator_browser_edge), db: Session = Depends(get_db)):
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
    if not digest and (not data.remember_browser or not tenant_is_eligible(u["restaurante_id"], allowed) or u["role"] not in ALLOWED_ROLES):
        return result
    # Close the canonical login transaction before taking a separate registry
    # connection and its lock. Never hold the registry during bcrypt work.
    issued_version = jwt.decode(result["access_token"], settings.SECRET_KEY, algorithms=[settings.ALGORITHM])["tv"]
    with tenant_session_scope(db, u["restaurante_id"]):
        version = get_user_token_version(db, user_id=u["id"], restaurante_id=u["restaurante_id"])
    if version != issued_version:
        return {**result, "browser_remembered": False}
    with locked_grant(engine, digest) as (grant, _conn):
        if not data.remember_browser or not tenant_is_eligible(u["restaurante_id"], allowed) or u["role"] not in ALLOWED_ROLES:
            grant.identity = None
            set_cookie(response, None)
            return result
        # Keep a known browser family stable so an explicit logout can still
        # revoke it while the operator signs into another account.
        raw = raw if grant.identity and grant.identity[3] > time() else secrets.token_urlsafe(32)
        grant.browser_hash = cookie_hash(raw)
        grant.identity = (u["id"], u["restaurante_id"], version, time() + GRANT_SECONDS)
        set_cookie(response, raw)
        return {**result, "browser_remembered": True}


@router.post("/resume")
def browser_resume(data: ResumeRequest, request: Request, response: Response,
                   allowed: TenantScope = Depends(authenticate_operator_browser_edge)):
    response.headers["Cache-Control"] = "no-store"
    digest = cookie_hash(request.cookies.get(COOKIE))
    if digest is None:
        return {"kind": "login"}
    with locked_grant(engine, digest) as (grant, conn), TenantSession(
        bind=conn, restaurante_id=None, join_transaction_mode="create_savepoint"
    ) as db:
        identity = grant.identity
        user = live_user(db, identity, allowed) if identity else None
        if not user:
            grant.identity = None
            set_cookie(response, None)
            return {"kind": "login"}
        user_id, tenant_id, version, expiry = identity
        remaining = int(expiry - time())
        if remaining <= 0:
            grant.identity = None
            set_cookie(response, None)
            return {"kind": "login"}
        token = create_access_token(subject=user_id, restaurante_id=tenant_id, token_version=version,
                                    expires_delta=timedelta(seconds=min(12 * 3600, remaining)),
                                    extra_claims={"operator_browser": True})
        return {"kind": "session", "access_token": token, "usuario": user}


@router.post("/forget", status_code=204)
def browser_forget(request: Request, response: Response, _allowed=Depends(authenticate_operator_browser_edge)):
    response.headers["Cache-Control"] = "no-store"
    digest = cookie_hash(request.cookies.get(COOKIE))
    if digest:
        with locked_grant(engine, digest) as (grant, _conn):
            grant.identity = None
    set_cookie(response, None)
