"""CRUD administrativo de operadores da KÔMA Central, /me RBAC e revogação de sessão."""

from __future__ import annotations

import os
import re
import secrets
from typing import Any, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.exc import IntegrityError

from ..central_control_models import SuperAdminOperator
from ..database import SessionLocal
from ..models import SuperAdminAuditLog
from ..security import get_password_hash
from ..services.super_admin_rbac import (
    ALL_SUPER_ADMIN_PERMISSIONS,
    ROLE_PERMISSIONS,
    SUPER_ADMIN_ROLES,
    effective_permissions_for_role,
    get_current_admin_principal,
    require_impact_confirmation,
    require_super_admin_permission,
)

router = APIRouter(prefix="/operators", tags=["SuperAdminOperators"])

_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._@-]{2,127}$")
OperatorRoleLiteral = Literal[
    "founder",
    "engineering",
    "support",
    "finance",
    "commercial",
    "ai_agent",
]


def _clean_reason(value: str) -> str:
    cleaned = value.strip()
    if len(cleaned) < 3:
        raise ValueError("Informe um motivo com pelo menos 3 caracteres.")
    return cleaned


def _validate_scopes(scopes: list[str] | None) -> list[str]:
    if not scopes:
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in scopes:
        item = str(raw).strip()
        if item not in ALL_SUPER_ADMIN_PERMISSIONS:
            raise ValueError(f"Escopo RBAC desconhecido: {item!r}")
        if item not in seen:
            seen.add(item)
            cleaned.append(item)
    return cleaned


class OperatorCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=3, max_length=128)
    display_name: str = Field(min_length=2, max_length=160)
    email: str | None = Field(default=None, max_length=254)
    password: str = Field(min_length=10, max_length=256)
    role: OperatorRoleLiteral
    allowed_scopes: list[str] = Field(default_factory=list)
    reason: str = Field(
        default="Cadastro administrativo de operador",
        min_length=3,
        max_length=1000,
    )

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not _USERNAME_RE.match(normalized):
            raise ValueError(
                "username deve ter 3-128 caracteres válidos (a-z, 0-9, ., _, @, -)."
            )
        return normalized

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("display_name deve ter ao menos 2 caracteres.")
        return cleaned

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().lower()
        return cleaned or None

    @field_validator("allowed_scopes")
    @classmethod
    def validate_allowed_scopes(cls, value: list[str]) -> list[str]:
        return _validate_scopes(value)

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        return _clean_reason(value)


class OperatorUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, min_length=2, max_length=160)
    email: str | None = Field(default=None, max_length=254)
    role: OperatorRoleLiteral | None = None
    active: bool | None = None
    allowed_scopes: list[str] | None = None
    password: str | None = Field(default=None, min_length=10, max_length=256)
    reason: str = Field(
        default="Atualização administrativa de operador",
        min_length=3,
        max_length=1000,
    )
    dry_run: bool = False
    confirm_impact: bool = False

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("display_name deve ter ao menos 2 caracteres.")
        return cleaned

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().lower()
        return cleaned or None

    @field_validator("allowed_scopes")
    @classmethod
    def validate_allowed_scopes(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _validate_scopes(value)

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        return _clean_reason(value)


class OperatorRevokeSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(
        default="Revogação administrativa de sessão do operador",
        min_length=3,
        max_length=1000,
    )

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        return _clean_reason(value)


def _serialize_operator(op: SuperAdminOperator) -> dict[str, Any]:
    effective = effective_permissions_for_role(op.role, op.allowed_scopes_json)
    return {
        "id": op.id,
        "username": op.username,
        "display_name": op.display_name,
        "email": op.email,
        "role": op.role,
        "active": bool(op.active),
        "allowed_scopes": list(op.allowed_scopes_json or []),
        "effective_permissions": sorted(effective),
        "created_by": op.created_by,
        "created_at": op.created_at.isoformat() if op.created_at else None,
        "updated_at": op.updated_at.isoformat() if op.updated_at else None,
    }


def _audit_operator_snapshot(op: SuperAdminOperator) -> dict[str, Any]:
    return {
        "id": op.id,
        "username": op.username,
        "display_name": op.display_name,
        "email": op.email,
        "role": op.role,
        "active": bool(op.active),
        "allowed_scopes": list(op.allowed_scopes_json or []),
    }


@router.get("/me")
def get_current_operator_profile(
    admin: dict[str, Any] = Depends(get_current_admin_principal),
) -> dict[str, Any]:
    """Retorna identidade, papel e permissões efetivas do operador autenticado."""
    return {
        "operator_id": admin.get("operator_id"),
        "username": admin.get("user"),
        "display_name": admin.get("display_name") or admin.get("user"),
        "email": admin.get("email"),
        "sa_role": admin.get("sa_role") or "founder",
        "auth_source": admin.get("auth_source") or "env",
        "active": bool(admin.get("active", True)),
        "allowed_scopes": list(admin.get("allowed_scopes") or []),
        "permissions": list(admin.get("permissions") or []),
    }


@router.get("/roles")
def get_rbac_role_catalog(
    _admin: dict[str, Any] = Depends(require_super_admin_permission("operators:manage")),
) -> dict[str, Any]:
    """Lista os papéis RBAC suportados pela KÔMA Central e suas permissões."""
    return {
        "roles": {role: sorted(ROLE_PERMISSIONS[role]) for role in SUPER_ADMIN_ROLES},
        "all_permissions": sorted(ALL_SUPER_ADMIN_PERMISSIONS),
    }


@router.get("")
def list_operators(
    _admin: dict[str, Any] = Depends(require_super_admin_permission("operators:manage")),
) -> list[dict[str, Any]]:
    """Lista todos os operadores cadastrados (restrito ao papel founder)."""
    db = SessionLocal()
    try:
        rows = (
            db.query(SuperAdminOperator)
            .order_by(SuperAdminOperator.created_at.desc())
            .all()
        )
        return [_serialize_operator(op) for op in rows]
    finally:
        db.close()


@router.post("", status_code=status.HTTP_201_CREATED)
def create_operator(
    payload: OperatorCreateRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("operators:manage")),
) -> dict[str, Any]:
    """Cria novo operador RBAC da Central KÔMA com trilha de auditoria."""
    env_username = (os.getenv("SUPERADMIN_USERNAME") or "").strip().lower()
    if env_username and payload.username == env_username:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username conflita com a credencial principal de fundador.",
        )

    db = SessionLocal()
    try:
        existing = (
            db.query(SuperAdminOperator)
            .filter(SuperAdminOperator.username == payload.username)
            .one_or_none()
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Operador '{payload.username}' já existe.",
            )

        op = SuperAdminOperator(
            username=payload.username,
            display_name=payload.display_name,
            email=payload.email,
            password_hash=get_password_hash(payload.password),
            role=payload.role,
            active=True,
            session_generation=secrets.token_hex(24),
            allowed_scopes_json=payload.allowed_scopes,
            created_by=str(admin.get("user") or "founder"),
        )
        db.add(op)
        db.flush()

        db.add(
            SuperAdminAuditLog(
                restaurante_id=0,
                actor=str(admin.get("user") or "founder"),
                action="SUPERADMIN_OPERATOR_CREATE",
                reason=payload.reason,
                before_data=None,
                after_data=_audit_operator_snapshot(op),
            )
        )
        db.commit()
        db.refresh(op)
        return _serialize_operator(op)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Operador '{payload.username}' já existe.",
        )
    finally:
        db.close()


@router.patch("/{operator_id}")
def update_operator(
    operator_id: str,
    payload: OperatorUpdateRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("operators:manage")),
) -> dict[str, Any]:
    """Atualiza papel, status, escopos ou dados de um operador com auditoria."""
    db = SessionLocal()
    try:
        op = (
            db.query(SuperAdminOperator)
            .filter(SuperAdminOperator.id == operator_id)
            .one_or_none()
        )
        if op is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Operador não encontrado.",
            )

        if op.id == admin.get("operator_id"):
            if payload.active is False:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Não é permitido desativar o próprio operador autenticado.",
                )
            if payload.role is not None and payload.role != "founder":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Não é permitido rebaixar o próprio papel de fundador.",
                )

        if payload.dry_run:
            action_key = (
                "operator_deactivate"
                if payload.active is False
                else "operator_role_change"
            )
            return require_impact_confirmation(
                action_key,
                {
                    "operator_id": op.id,
                    "username": op.username,
                    "current_role": op.role,
                    "next_role": payload.role or op.role,
                    "current_active": bool(op.active),
                    "next_active": (
                        payload.active if payload.active is not None else bool(op.active)
                    ),
                    "targets": [op.username],
                },
                confirm=payload.confirm_impact,
            )

        before = _audit_operator_snapshot(op)
        invalidate_session = False

        if payload.display_name is not None:
            op.display_name = payload.display_name
        if "email" in payload.model_fields_set:
            op.email = payload.email
        if payload.role is not None and payload.role != op.role:
            op.role = payload.role
            invalidate_session = True
        if payload.active is not None and payload.active != bool(op.active):
            op.active = payload.active
            if not payload.active:
                invalidate_session = True
        if payload.allowed_scopes is not None and payload.allowed_scopes != list(op.allowed_scopes_json or []):
            op.allowed_scopes_json = payload.allowed_scopes
            invalidate_session = True
        if payload.password is not None:
            op.password_hash = get_password_hash(payload.password)
            invalidate_session = True

        if invalidate_session:
            op.session_generation = secrets.token_hex(24)
            db.info.setdefault("revoked_super_admin_websocket_sessions", set()).add(
                (str(op.id), str(op.username))
            )

        db.flush()
        after = _audit_operator_snapshot(op)
        after["session_rotated"] = invalidate_session

        db.add(
            SuperAdminAuditLog(
                restaurante_id=0,
                actor=str(admin.get("user") or "founder"),
                action="SUPERADMIN_OPERATOR_UPDATE",
                reason=payload.reason,
                before_data=before,
                after_data=after,
            )
        )
        db.commit()
        db.refresh(op)
        return _serialize_operator(op)
    finally:
        db.close()


@router.post("/{operator_id}/revoke-session")
def revoke_operator_session(
    operator_id: str,
    payload: OperatorRevokeSessionRequest | None = Body(default=None),
    admin: dict[str, Any] = Depends(require_super_admin_permission("operators:manage")),
) -> dict[str, Any]:
    """Rotaciona a geração de sessão do operador, invalidando JWTs anteriores."""
    reason = (
        payload.reason
        if payload is not None
        else "Revogação administrativa de sessão do operador"
    )
    db = SessionLocal()
    try:
        op = (
            db.query(SuperAdminOperator)
            .filter(SuperAdminOperator.id == operator_id)
            .one_or_none()
        )
        if op is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Operador não encontrado.",
            )

        before = {"session_active": True, "username": op.username, "role": op.role}
        op.session_generation = secrets.token_hex(24)
        db.info.setdefault("revoked_super_admin_websocket_sessions", set()).add(
            (str(op.id), str(op.username))
        )
        db.flush()

        db.add(
            SuperAdminAuditLog(
                restaurante_id=0,
                actor=str(admin.get("user") or "founder"),
                action="SUPERADMIN_OPERATOR_REVOKE_SESSION",
                reason=reason,
                before_data=before,
                after_data={"session_revoked": True, "username": op.username, "role": op.role},
            )
        )
        db.commit()
        return {
            "revoked": True,
            "operator_id": op.id,
            "username": op.username,
        }
    finally:
        db.close()
