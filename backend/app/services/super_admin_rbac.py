"""RBAC granular, autenticação de operadores e confirmação de impacto da KÔMA Central."""

from __future__ import annotations

import base64
import datetime as dt
import hashlib
import hmac
import inspect
import json
import os
from types import MappingProxyType
from typing import Any, Callable

import jwt
from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

from ..central_control_models import OPERATOR_ROLES, SuperAdminOperator
from ..config import settings
from ..database import SessionLocal
from ..security import (
    create_access_token,
    superadmin_session_generation,
    verify_password,
)

SUPER_ADMIN_ROLES: tuple[str, ...] = OPERATOR_ROLES

_FOUNDER_ONLY_PERMISSIONS = frozenset({
    "releases:publish",
    "operators:read",
    "operators:manage",
    "founders:manage",
    "platform:credentials:manage",
    "platform:infra:deploy",
    "platform:db:manage",
    "lgpd:export",
})

_ENGINEERING_PERMISSIONS = frozenset({
    "overview:read",
    "search:read",
    "tenants:read",
    "tenants:manage",
    "tenants:suspend",
    "audit:read",
    "platform:health:read",
    "platform:integrations:manage",
    "platform:settings:manage",
    "incidents:read",
    "incidents:ack",
    "incidents:resolve",
    "playbooks:execute",
    "support:read",
    "support:manage",
    "devices:read",
    "devices:manage",
    "devices:command",
    "devices:revoke",
    "releases:read",
    "releases:manage",
    "releases:distribute",
    "onboarding:manage",
    "catalog:maintenance",
    "fiscal:read",
    "whatsapp:manage",
    "reports:read",
    "reports:activation",
    "reports:operation",
    "reports:reliability",
    "reports:support",
    "reports:export",
    "lgpd:read",
    "lgpd:manage",
})

_SUPPORT_PERMISSIONS = frozenset({
    "overview:read",
    "search:read",
    "tenants:read",
    "tenants:manage",
    "audit:read",
    "platform:health:read",
    "incidents:read",
    "incidents:ack",
    "incidents:resolve",
    "playbooks:execute",
    "support:read",
    "support:manage",
    "devices:read",
    "devices:manage",
    "devices:command",
    "devices:revoke",
    "releases:read",
    "billing:read",
    "commercial:read",
    "onboarding:manage",
    "catalog:maintenance",
    "whatsapp:manage",
    "reports:read",
    "reports:activation",
    "reports:operation",
    "reports:reliability",
    "reports:support",
    "lgpd:read",
    "lgpd:manage",
})

_FINANCE_PERMISSIONS = frozenset({
    "overview:read",
    "search:read",
    "tenants:read",
    "tenants:suspend",
    "audit:read",
    "finance:read",
    "finance:write",
    "billing:read",
    "billing:manage",
    "billing:trial:extend",
    "billing:operation:release",
    "billing:due_date:adjust",
    "billing:regularize:preview",
    "billing:asaas:sync",
    "billing:invoice:reconcile",
    "capabilities:manage",
    "commercial:read",
    "fiscal:read",
    "reports:read",
    "reports:business",
    "reports:operation",
    "reports:export",
})

_COMMERCIAL_PERMISSIONS = frozenset({
    "overview:read",
    "search:read",
    "tenants:read",
    "tenants:manage",
    "billing:read",
    "commercial:read",
    "commercial:manage",
    "onboarding:manage",
    "reports:read",
    "reports:business",
    "reports:activation",
    "reports:operation",
    "reports:export",
})

_AI_AGENT_PERMISSIONS = frozenset({
    "overview:read",
    "search:read",
    "tenants:read",
    "platform:health:read",
    "incidents:read",
    "support:read",
    "devices:read",
    "releases:read",
    "fiscal:read",
    "billing:trial:extend",
    "billing:operation:release",
    "billing:due_date:adjust",
    "billing:regularize:preview",
    "billing:asaas:sync",
    "billing:invoice:reconcile",
    "reports:read",
    "reports:activation",
    "reports:operation",
    "reports:reliability",
    "reports:support",
    "lgpd:read",
    "lgpd:manage",
})

ALL_SUPER_ADMIN_PERMISSIONS: frozenset[str] = (
    _FOUNDER_ONLY_PERMISSIONS
    | _ENGINEERING_PERMISSIONS
    | _SUPPORT_PERMISSIONS
    | _FINANCE_PERMISSIONS
    | _COMMERCIAL_PERMISSIONS
    | _AI_AGENT_PERMISSIONS
)

ROLE_PERMISSIONS: MappingProxyType[str, frozenset[str]] = MappingProxyType({
    "founder": ALL_SUPER_ADMIN_PERMISSIONS,
    "engineering": _ENGINEERING_PERMISSIONS,
    "support": _SUPPORT_PERMISSIONS,
    "finance": _FINANCE_PERMISSIONS,
    "commercial": _COMMERCIAL_PERMISSIONS,
    "ai_agent": _AI_AGENT_PERMISSIONS,
})

SENSITIVE_IMPACT_ACTIONS: MappingProxyType[str, dict[str, Any]] = MappingProxyType({
    "revoke_device_link": {
        "risk_level": "high",
        "reversible": False,
        "warning": "Revoga imediatamente o vínculo e a autenticação do dispositivo no servidor.",
    },
    "disable_koma_feature": {
        "risk_level": "high",
        "reversible": True,
        "warning": "Desativa uma funcionalidade operacional remota no restaurante alvo.",
    },
    "request_app_update": {
        "risk_level": "medium",
        "reversible": True,
        "warning": "Aciona atualização e reinício do aplicativo no dispositivo conectado.",
    },
    "restart_component": {
        "risk_level": "medium",
        "reversible": True,
        "warning": "Reinicia o componente do dispositivo, causando breve indisponibilidade.",
    },
    "deactivate_legacy_agent": {
        "risk_level": "medium",
        "reversible": True,
        "warning": "Desativa o token legado do agente de impressão selecionado.",
    },
    "request_managed_install_action": {
        "risk_level": "high",
        "reversible": False,
        "warning": "Solicita ação de instalação/desinstalação gerenciada conforme suporte da plataforma.",
    },
    "tenant_suspend": {
        "risk_level": "critical",
        "reversible": True,
        "warning": "Interrompe acesso operacional do restaurante até reativação.",
    },
    "financial_adjustment": {
        "risk_level": "high",
        "reversible": False,
        "warning": "Altera lançamentos ou estados financeiros auditados.",
    },
    "batch_operation": {
        "risk_level": "high",
        "reversible": False,
        "warning": "Aplica alteração em lote sobre múltiplos registros ou dispositivos.",
    },
    "operator_role_change": {
        "risk_level": "high",
        "reversible": True,
        "warning": "Altera privilégios RBAC e invalida sessões ativas do operador.",
    },
    "operator_deactivate": {
        "risk_level": "high",
        "reversible": True,
        "warning": "Desativa o operador e revoga todas as sessões ativas imediatamente.",
    },
})


def effective_permissions_for_role(
    role: str,
    allowed_scopes: list[str] | tuple[str, ...] | None = None,
) -> frozenset[str]:
    """Retorna o conjunto efetivo de permissões de um papel, opcionalmente restringido por escopos."""
    base = ROLE_PERMISSIONS.get(role)
    if base is None:
        return frozenset()
    if allowed_scopes:
        narrowed = frozenset(str(s).strip() for s in allowed_scopes if str(s).strip())
        return base & narrowed
    return base


def authenticate_super_admin_operator(
    db: Session,
    username: str,
    password: str,
) -> dict[str, Any] | None:
    """Autentica fundador via env ou operador persistido em super_admin_operators."""
    raw_username = (username or "").strip()
    if not raw_username or not password:
        return None

    env_username = os.getenv("SUPERADMIN_USERNAME") or ""
    env_password_hash = os.getenv("SUPERADMIN_PASSWORD_HASH") or ""
    if (
        env_username
        and env_password_hash
        and hmac.compare_digest(raw_username, env_username)
        and verify_password(password, env_password_hash)
    ):
        perms = ROLE_PERMISSIONS["founder"]
        return {
            "operator_id": None,
            "username": env_username,
            "display_name": env_username,
            "email": None,
            "sa_role": "founder",
            "auth_source": "env",
            "session_generation": None,
            "allowed_scopes": [],
            "permissions": sorted(perms),
        }

    normalized = raw_username.lower()
    operator = (
        db.query(SuperAdminOperator)
        .filter(SuperAdminOperator.username == normalized)
        .one_or_none()
    )
    if operator is None or not bool(operator.active):
        return None
    if operator.role not in ROLE_PERMISSIONS:
        return None
    if not verify_password(password, operator.password_hash):
        return None

    perms = effective_permissions_for_role(operator.role, operator.allowed_scopes_json)
    return {
        "operator_id": operator.id,
        "username": operator.username,
        "display_name": operator.display_name,
        "email": operator.email,
        "sa_role": operator.role,
        "auth_source": "database",
        "session_generation": operator.session_generation,
        "allowed_scopes": list(operator.allowed_scopes_json or []),
        "permissions": sorted(perms),
    }


def create_super_admin_token(principal: dict[str, Any]) -> str:
    """Emite JWT de superadmin preservando formato legado para o founder de env."""
    if principal.get("auth_source") == "database" and principal.get("operator_id"):
        return create_access_token(
            subject=principal["username"],
            restaurante_id=0,
            role="superadmin",
            extra_claims={
                "sa_role": principal["sa_role"],
                "sa_op_id": principal["operator_id"],
                "sa_op_gen": principal["session_generation"],
            },
        )
    return create_access_token(
        subject=principal["username"],
        restaurante_id=0,
        role="superadmin",
    )


def resolve_admin_principal(
    payload: dict[str, Any],
    db: Session | None = None,
) -> dict[str, Any]:
    """Valida claims do JWT e resolve o operador/papel efetivo de forma retrocompatível."""
    if payload.get("role") != "superadmin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acesso restrito a superadministradores.",
        )

    subject = payload.get("sub")
    if subject is None or str(subject).strip() == "":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )

    sa_gen = payload.get("sa_gen")
    if (
        payload.get("restaurante_id") != 0
        or not isinstance(sa_gen, str)
        or not hmac.compare_digest(sa_gen, superadmin_session_generation())
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessão administrativa encerrada. Entre novamente.",
        )

    operator_id = payload.get("sa_op_id")
    if operator_id:
        own_session = db is None
        session = SessionLocal() if own_session else db
        try:
            operator = (
                session.query(SuperAdminOperator)
                .filter(
                    SuperAdminOperator.id == str(operator_id),
                    SuperAdminOperator.username == str(subject),
                )
                .one_or_none()
            )
            op_gen = payload.get("sa_op_gen")
            if (
                operator is None
                or not bool(operator.active)
                or operator.role not in ROLE_PERMISSIONS
                or not isinstance(op_gen, str)
                or not hmac.compare_digest(op_gen, operator.session_generation)
            ):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Sessão administrativa encerrada. Entre novamente.",
                )
            perms = effective_permissions_for_role(
                operator.role,
                operator.allowed_scopes_json,
            )
            return {
                "user": operator.username,
                "role": "superadmin",
                "sa_role": operator.role,
                "operator_id": operator.id,
                "display_name": operator.display_name,
                "email": operator.email,
                "auth_source": "database",
                "active": True,
                "allowed_scopes": list(operator.allowed_scopes_json or []),
                "permissions": sorted(perms),
            }
        finally:
            if own_session:
                session.close()

    env_username = os.getenv("SUPERADMIN_USERNAME")
    if not env_username or not hmac.compare_digest(str(subject), env_username):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessão administrativa encerrada. Entre novamente.",
        )

    claimed_role = payload.get("sa_role")
    sa_role = "founder" if claimed_role is None else str(claimed_role)
    if sa_role not in ROLE_PERMISSIONS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Papel administrativo inválido.",
        )

    perms = ROLE_PERMISSIONS[sa_role]
    return {
        "user": str(subject),
        "role": "superadmin",
        "sa_role": sa_role,
        "operator_id": None,
        "display_name": str(subject),
        "email": None,
        "auth_source": "env",
        "active": True,
        "allowed_scopes": [],
        "permissions": sorted(perms),
    }


def _normalize_override_principal(raw: dict[str, Any]) -> dict[str, Any]:
    sa_role = str(raw.get("sa_role") or "founder")
    if sa_role not in ROLE_PERMISSIONS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Papel administrativo inválido.",
        )
    perms = raw.get("permissions")
    if perms is None:
        perms = sorted(
            effective_permissions_for_role(sa_role, raw.get("allowed_scopes"))
        )
    return {
        "user": raw.get("user") or "superadmin",
        "role": raw.get("role") or "superadmin",
        "sa_role": sa_role,
        "operator_id": raw.get("operator_id"),
        "display_name": raw.get("display_name") or raw.get("user") or "superadmin",
        "email": raw.get("email"),
        "auth_source": raw.get("auth_source") or "override",
        "active": bool(raw.get("active", True)),
        "allowed_scopes": list(raw.get("allowed_scopes") or []),
        "permissions": list(perms),
    }


def _extract_bearer_payload(authorization: str | None) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )
    try:
        return jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )


async def get_current_admin_principal(
    request: Request,
    authorization: str | None = Header(None),
) -> dict[str, Any]:
    """Dependência FastAPI que resolve o principal RBAC preservando overrides legados."""
    from ..routes.super_admin import get_current_admin

    overrides = getattr(getattr(request, "app", None), "dependency_overrides", None)
    if overrides and get_current_admin in overrides:
        override_fn = overrides[get_current_admin]
        sig = inspect.signature(override_fn)
        result = override_fn(authorization) if sig.parameters else override_fn()
        if inspect.isawaitable(result):
            result = await result
        return _normalize_override_principal(dict(result or {}))

    payload = _extract_bearer_payload(authorization)
    return resolve_admin_principal(payload, db=None)


def has_super_admin_permission(admin: dict[str, Any], permission: str) -> bool:
    """Verifica se o principal possui a permissão solicitada."""
    explicit = admin.get("permissions")
    if isinstance(explicit, (list, set, frozenset, tuple)):
        return permission in explicit
    sa_role = str(admin.get("sa_role") or "founder")
    return permission in ROLE_PERMISSIONS.get(sa_role, frozenset())


def require_super_admin_permission(permission: str) -> Callable[..., dict[str, Any]]:
    """Fábrica de dependência FastAPI que exige uma permissão específica da Central."""
    if permission not in ALL_SUPER_ADMIN_PERMISSIONS:
        raise ValueError(f"Permissão desconhecida: {permission!r}")

    def _permission_guard(
        admin: dict[str, Any] = Depends(get_current_admin_principal),
    ) -> dict[str, Any]:
        if not has_super_admin_permission(admin, permission):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Acesso negado: papel '{admin.get('sa_role')}' não possui permissão '{permission}'.",
            )
        return admin

    return _permission_guard


DEFAULT_IMPACT_CONFIRMATION_TTL_SECONDS = 300


def _impact_signing_key() -> bytes:
    secret = str(getattr(settings, "SECRET_KEY", "") or "").strip()
    if not secret or (str(getattr(settings, "ENVIRONMENT", "production")).lower() == "production" and len(secret) < 32):
        raise HTTPException(status_code=503, detail="Confirmação de impacto indisponível: segredo seguro não configurado.")
    return hashlib.sha256(f"koma-impact-confirm-v1:{secret}".encode("utf-8")).digest()


def _canonical_params_hash(params_payload: Any) -> str:
    serialized = json.dumps(
        params_payload if params_payload is not None else {},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=str,
    )
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def issue_impact_confirmation_token(
    *,
    actor_username: str,
    actor_role: str,
    tenant_id: int,
    target_id: str,
    action_key: str,
    params_payload: Any = None,
    ttl_seconds: int = DEFAULT_IMPACT_CONFIRMATION_TTL_SECONDS,
    now: dt.datetime | None = None,
) -> tuple[str, str]:
    """Emite token HMAC-SHA256 vinculando prévia de impacto a ator, restaurante, alvo, ação e parâmetros."""
    ref = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc).replace(microsecond=0)
    bounded_ttl = max(30, min(int(ttl_seconds), 900))
    expires_at = ref + dt.timedelta(seconds=bounded_ttl)
    claims = {
        "actor": str(actor_username).strip(),
        "role": str(actor_role).strip(),
        "tenant_id": int(tenant_id),
        "target_id": str(target_id).strip(),
        "action_key": str(action_key).strip(),
        "params_hash": _canonical_params_hash(params_payload),
        "exp": int(expires_at.timestamp()),
    }
    raw_json = json.dumps(claims, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw_json).decode("ascii").rstrip("=")
    sig = hmac.new(_impact_signing_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}", expires_at.isoformat()


def verify_impact_confirmation_token(
    *,
    token: str | None,
    actor_username: str,
    actor_role: str,
    tenant_id: int,
    target_id: str,
    action_key: str,
    params_payload: Any = None,
    now: dt.datetime | None = None,
) -> tuple[bool, str, str]:
    """Valida token de confirmação contra ator, restaurante, dispositivo, ação, parâmetros e validade."""
    if not isinstance(token, str) or "." not in token.strip():
        return (
            False,
            "impact_confirmation_token_required",
            "Prévia de impacto assinada (impact_confirmation_token) é obrigatória para esta ação crítica.",
        )
    parts = token.strip().split(".", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return False, "impact_confirmation_mismatch", "Token de confirmação de impacto inválido."
    b64, provided_sig = parts
    if not b64.isascii() or not provided_sig.isascii() or provided_sig != provided_sig.lower():
        return False, "impact_confirmation_mismatch", "Token de confirmação inválido."
    expected_sig = hmac.new(_impact_signing_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(provided_sig.lower(), expected_sig.lower()):
        return False, "impact_confirmation_mismatch", "Assinatura do token de confirmação de impacto inválida."

    try:
        padded = b64 + "=" * (-len(b64) % 4)
        claims = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return False, "impact_confirmation_mismatch", "Carga do token de confirmação malformada."

    if not isinstance(claims, dict):
        return False, "impact_confirmation_mismatch", "Token de confirmação inválido."

    ref = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    try:
        exp_ts = int(claims.get("exp") or 0)
    except (TypeError, ValueError):
        return False, "impact_confirmation_mismatch", "Validade do token inválida."
    if exp_ts <= int(ref.timestamp()):
        return (
            False,
            "impact_confirmation_expired",
            "A prévia de impacto expirou. Gere uma nova prévia (dry_run=true) antes de confirmar.",
        )

    expected_hash = _canonical_params_hash(params_payload)
    matches = (
        hmac.compare_digest(str(claims.get("actor") or "").encode("utf-8"), str(actor_username).strip().encode("utf-8"))
        and hmac.compare_digest(str(claims.get("role") or "").encode("utf-8"), str(actor_role).strip().encode("utf-8"))
        and int(claims.get("tenant_id") or -1) == int(tenant_id)
        and hmac.compare_digest(str(claims.get("target_id") or "").encode("utf-8"), str(target_id).strip().encode("utf-8"))
        and hmac.compare_digest(str(claims.get("action_key") or "").encode("utf-8"), str(action_key).strip().encode("utf-8"))
        and hmac.compare_digest(str(claims.get("params_hash") or ""), expected_hash)
    )
    if not matches:
        return (
            False,
            "impact_confirmation_mismatch",
            "Confirmação de impacto não corresponde ao operador, restaurante, dispositivo, ação ou parâmetros atuais.",
        )
    return True, "ok", "Confirmação válida."


def build_impact_preview(
    action_key: str,
    impact_summary: dict[str, Any] | None = None,
    *,
    affected_count: int | None = None,
    targets: list[Any] | None = None,
    binding: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Constrói prévia estruturada de impacto para ações sensíveis ou destrutivas."""
    metadata_key = action_key.removeprefix("device_command:")
    if metadata_key in {"device_revoke", "device_replace_revoke"}:
        metadata_key = "revoke_device_link"
    meta = SENSITIVE_IMPACT_ACTIONS.get(
        metadata_key,
        {
            "risk_level": "medium",
            "reversible": True,
            "warning": "Esta ação produz efeito operacional imediato.",
        },
    )
    summary = dict(impact_summary or {})
    resolved_targets = list(targets if targets is not None else summary.get("targets") or [])
    if affected_count is not None:
        count = int(affected_count)
    elif "affected_count" in summary:
        count = int(summary["affected_count"])
    else:
        count = len(resolved_targets) if resolved_targets else 1

    preview: dict[str, Any] = {
        "confirmation_required": True,
        "confirmed": False,
        "action_key": action_key,
        "risk_level": meta["risk_level"],
        "reversible": bool(meta["reversible"]),
        "warning": meta["warning"],
        "affected_count": count,
        "targets": resolved_targets,
        "impact_summary": summary,
        "next_step": "Revise os alvos e confirme usando a prévia assinada.",
    }
    if isinstance(binding, dict):
        token, expires_at = issue_impact_confirmation_token(
            actor_username=str(binding.get("actor_username") or "superadmin"),
            actor_role=str(binding.get("actor_role") or "founder"),
            tenant_id=int(binding.get("tenant_id") or 0),
            target_id=str(binding.get("target_id") or ""),
            action_key=action_key,
            params_payload=binding.get("params_payload"),
        )
        preview["impact_confirmation_token"] = token
        preview["preview_expires_at"] = expires_at
    return preview


def require_impact_confirmation(
    action_key: str,
    impact_summary: dict[str, Any] | None,
    confirm: bool,
    *,
    raise_on_unconfirmed: bool = False,
) -> dict[str, Any]:
    """Retorna prévia estruturada quando confirm=False ou aprova execução quando confirm=True."""
    preview = build_impact_preview(action_key, impact_summary)
    if not confirm:
        if raise_on_unconfirmed:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=preview,
            )
        return preview

    return {
        **preview,
        "confirmation_required": False,
        "confirmed": True,
        "next_step": None,
    }


__all__ = [
    "ALL_SUPER_ADMIN_PERMISSIONS",
    "DEFAULT_IMPACT_CONFIRMATION_TTL_SECONDS",
    "ROLE_PERMISSIONS",
    "SENSITIVE_IMPACT_ACTIONS",
    "SUPER_ADMIN_ROLES",
    "authenticate_super_admin_operator",
    "build_impact_preview",
    "create_super_admin_token",
    "effective_permissions_for_role",
    "get_current_admin_principal",
    "has_super_admin_permission",
    "issue_impact_confirmation_token",
    "require_impact_confirmation",
    "require_super_admin_permission",
    "resolve_admin_principal",
    "verify_impact_confirmation_token",
]
