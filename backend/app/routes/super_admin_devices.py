"""Endpoints Super Admin para inventário, comandos remotos e releases de dispositivos KÔMA."""
from __future__ import annotations

import datetime
import hashlib
import re
import uuid
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from ..central_control_models import (
    DeviceAppRelease,
    ManagedDevice,
    RemoteDeviceCommand,
)
from ..database import SessionLocal, tenant_session_scope
from ..integrations.sanitizer import sanitize_payload, sanitize_text
from ..models import PrintAgentToken, Restaurante, SuperAdminAuditLog
from ..services.remote_command_engine import (
    ALLOWED_COMMAND_TYPES,
    PLATFORM_CAPABILITIES_MATRIX,
    SENSITIVE_COMMAND_TYPES,
    RemoteCommandError,
    cancel_command,
    check_device_command_compatibility,
    is_remote_autonomous_update_enabled,
    issue_command,
    replace_device_safe,
    revoke_device_access,
    serialize_command,
    validate_command_params,
    validate_release_download_url,
    validate_release_for_device_update,
)
from ..services.super_admin_rbac import (
    build_impact_preview,
    has_super_admin_permission,
    require_super_admin_permission,
    verify_impact_confirmation_token,
)
from .super_admin import _discover_restaurant_ids

router = APIRouter(prefix="/devices", tags=["SuperAdmin"])

ONLINE_THRESHOLD_SECONDS = 90
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

DeviceTypeLiteral = Literal[
    "print_agent_pc",
    "print_agent_android",
    "smartpos_terminal",
    "waiter_mobile",
    "web_kiosk",
]
OsFamilyLiteral = Literal["windows", "linux", "android", "web", "unknown"]


def _utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _device_is_online(device: ManagedDevice, now: datetime.datetime | None = None) -> bool:
    if str(device.link_state) == "revoked":
        return False
    last_seen = _as_utc(device.last_seen_at)
    if last_seen is None:
        return False
    ref = now or _utc_now()
    return (ref - last_seen).total_seconds() <= ONLINE_THRESHOLD_SECONDS


def _serialize_device(
    device: ManagedDevice,
    *,
    tenant_name: str | None = None,
    now: datetime.datetime | None = None,
) -> dict[str, Any]:
    ref = now or _utc_now()
    online = _device_is_online(device, ref)
    last_observed = str(device.observed_state or "unverified")
    link_str = str(device.link_state)
    working = online and last_observed == "working" and link_str in {"paired", "active"}
    if link_str == "revoked":
        current_state = "revoked"
    elif link_str == "disabled":
        current_state = "disabled"
    elif not online:
        current_state = "offline"
    else:
        current_state = last_observed
    desired_rev = int(device.desired_config_rev or 0)
    applied_rev = int(device.applied_config_rev or 0)
    last_seen = _as_utc(device.last_seen_at)
    last_working = _as_utc(device.last_working_at)
    last_seen_age_seconds = max(0, int((ref - last_seen).total_seconds())) if last_seen else None
    last_working_age_seconds = max(0, int((ref - last_working).total_seconds())) if last_working else None
    return {
        "id": str(device.id),
        "tenant_id": int(device.restaurante_id),
        "tenant_name": tenant_name or f"Restaurante #{device.restaurante_id}",
        "device_uid": str(device.device_uid),
        "friendly_name": str(device.friendly_name),
        "device_type": str(device.device_type),
        "os_family": str(device.os_family),
        "os_version": device.os_version,
        "app_name": str(device.app_name),
        "app_version": device.app_version,
        "protocol_version": int(device.protocol_version or 1),
        "capabilities": list(device.capabilities_json or []),
        "link_state": link_str,
        "observed_state": current_state,
        "last_observed_state": last_observed,
        "current_state": current_state,
        "telemetry_stale": not online,
        "registered": True,
        "online": online,
        "working": working,
        "is_primary": bool(device.is_primary),
        "last_seen_at": last_seen.isoformat() if last_seen else None,
        "last_seen_age_seconds": last_seen_age_seconds,
        "last_working_at": last_working.isoformat() if last_working else None,
        "last_confirmed_at": last_working.isoformat() if last_working else None,
        "last_working_age_seconds": last_working_age_seconds,
        "desired_config": dict(device.desired_config_json or {}),
        "desired_config_rev": desired_rev,
        "applied_config": dict(device.applied_config_json or {}),
        "applied_config_rev": applied_rev,
        "config_in_sync": desired_rev <= applied_rev,
        "diagnostics": device.diagnostics_json,
        "print_agent_token_id": device.print_agent_token_id,
        "replaced_by_device_id": device.replaced_by_device_id,
        "revoked_at": _as_utc(device.revoked_at).isoformat() if device.revoked_at else None,
        "revoked_reason": device.revoked_reason,
        "created_at": _as_utc(device.created_at).isoformat() if device.created_at else None,
        "updated_at": _as_utc(device.updated_at).isoformat() if device.updated_at else None,
    }


def _lock_print_tokens_before_devices(db: Session, tenant_id: int) -> None:
    from .print_agents import _lock_print_agent_admin
    _lock_print_agent_admin(db, tenant_id)
    db.query(PrintAgentToken.id).filter(PrintAgentToken.restaurante_id == tenant_id).order_by(
        PrintAgentToken.agent_id,
    ).with_for_update().all()


def _impact_device_state(device: ManagedDevice) -> dict[str, Any]:
    """Bind previews to operational changes, excluding routine heartbeat timestamps."""
    return {
        "link_state": device.link_state,
        "is_primary": bool(device.is_primary),
        "replaced_by": device.replaced_by_device_id,
        "desired_config_rev": int(device.desired_config_rev or 0),
        "applied_config_rev": int(device.applied_config_rev or 0),
        "app_version": device.app_version,
        "protocol_version": int(device.protocol_version or 1),
        "capabilities": sorted(device.capabilities_json or []),
        "print_agent_token_id": device.print_agent_token_id,
    }


def _managed_devices_table_exists(db: Session) -> bool:
    bind = db.get_bind()
    if bind is None:
        return False
    return bool(sa_inspect(bind).has_table("managed_devices"))


class DeviceRegisterRequest(BaseModel):
    device_uid: str = Field(min_length=2, max_length=128)
    friendly_name: str = Field(min_length=2, max_length=160)
    device_type: DeviceTypeLiteral
    os_family: OsFamilyLiteral = "unknown"
    os_version: Optional[str] = Field(default=None, max_length=64)
    app_name: str = Field(default="koma-agent", min_length=2, max_length=64)
    app_version: Optional[str] = Field(default=None, max_length=64)
    protocol_version: int = Field(default=2, ge=1, le=10)
    capabilities: list[str] = Field(default_factory=list, max_length=32)
    is_primary: bool = False
    desired_config: dict[str, Any] = Field(default_factory=dict)
    print_agent_token_id: Optional[str] = Field(default=None, max_length=64)
    reason: str = Field(default="Registro administrativo de dispositivo", min_length=3, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DeviceUpdateRequest(BaseModel):
    friendly_name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    desired_config: Optional[dict[str, Any]] = None
    is_primary: Optional[bool] = None
    link_state: Optional[Literal["paired", "active", "disabled"]] = None
    reason: str = Field(default="Atualização de configuração do dispositivo", min_length=3, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class IssueDeviceCommandRequest(BaseModel):
    command_type: str = Field(min_length=3, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: Optional[str] = Field(default=None, min_length=3, max_length=128)
    correlation_id: Optional[str] = Field(default=None, max_length=64)
    ttl_seconds: int = Field(default=3600, ge=60, le=604800)
    priority: int = Field(default=50, ge=50, le=100)
    min_protocol_version: Optional[int] = Field(default=None, ge=1, le=10)
    dry_run: bool = False
    confirm_impact: bool = False
    impact_confirmation_token: Optional[str] = Field(default=None, max_length=2048)
    reason: str = Field(default="Ação administrativa via Central de Dispositivos", min_length=3, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CancelDeviceCommandRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class RevokeDeviceRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=500)
    dry_run: bool = False
    confirm_impact: bool = False
    impact_confirmation_token: Optional[str] = Field(default=None, max_length=2048)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ReplaceDeviceRequest(BaseModel):
    replacement_device_id: str = Field(min_length=2, max_length=64)
    revoke_old: bool = False
    dry_run: bool = False
    confirm_impact: bool = False
    impact_confirmation_token: Optional[str] = Field(default=None, max_length=2048)
    reason: str = Field(min_length=5, max_length=500)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ReleaseCreateRequest(BaseModel):
    app_name: str = Field(min_length=2, max_length=64)
    platform: Literal["windows", "linux", "android", "smartpos", "web"]
    version: str = Field(min_length=1, max_length=64)
    channel: Literal["stable", "beta", "canary"] = "stable"
    min_protocol_version: int = Field(default=1, ge=1, le=10)
    sha256: str = Field(min_length=64, max_length=64)
    download_url: str = Field(min_length=12, max_length=512)
    rollback_version: Optional[str] = Field(default=None, max_length=64)
    release_notes: Optional[str] = Field(default=None, max_length=2000)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("sha256")
    @classmethod
    def _validate_sha(cls, value: str) -> str:
        norm = value.strip().lower()
        if not _SHA256_RE.fullmatch(norm):
            raise ValueError("sha256 inválido (exige 64 caracteres hexadecimais).")
        return norm

    @field_validator("download_url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        return validate_release_download_url(value)


def _ensure_tenant_exists(db: Session, tenant_id: int) -> Restaurante:
    restaurante = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
    if restaurante is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Restaurante #{tenant_id} não encontrado.",
        )
    return restaurante


@router.get("")
def list_devices_inventory(
    tenant_id: Optional[int] = Query(default=None, gt=0),
    device_type: Optional[str] = Query(default=None),
    link_state: Optional[str] = Query(default=None),
    observed_state: Optional[str] = Query(default=None),
    active_only: bool = Query(default=False),
    include_test: bool = Query(default=True),
    q: Optional[str] = Query(default=None, max_length=120),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:read")),
):
    """Lista inventário cross-tenant de dispositivos distinguindo registrado, online e funcionando."""
    _ = admin
    now = _utc_now()
    query_text = (q or "").strip().lower()

    with SessionLocal() as db:
        if not _managed_devices_table_exists(db):
            return {
                "checked_at": now.isoformat(),
                "online_threshold_seconds": ONLINE_THRESHOLD_SECONDS,
                "summary": {
                    "registered": 0,
                    "active": 0,
                    "online": 0,
                    "working": 0,
                    "degraded": 0,
                    "offline": 0,
                    "revoked": 0,
                },
                "items": [],
            }

        all_ids = _discover_restaurant_ids(db)
        if tenant_id is not None:
            if tenant_id not in all_ids:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Restaurante #{tenant_id} não encontrado.",
                )
            target_ids = [tenant_id]
        else:
            target_ids = all_ids

        items: list[dict[str, Any]] = []
        for tid in target_ids:
            with tenant_session_scope(db, tid):
                rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
                tenant_status = str(getattr(rest, "saas_status", "active") or "active").lower() if rest else "unknown"
                account_type = str(getattr(rest, "account_type", "real") or "real").lower() if rest else "real"
                if active_only and tenant_status != "active":
                    continue
                if not include_test and tenant_id is None and account_type != "real":
                    continue
                tenant_name = str(rest.nome) if rest else f"Restaurante #{tid}"
                qry = db.query(ManagedDevice).filter(ManagedDevice.restaurante_id == tid)
                if active_only and not link_state:
                    qry = qry.filter(ManagedDevice.link_state.in_(("paired", "active")))
                if device_type:
                    qry = qry.filter(ManagedDevice.device_type == device_type.strip())
                if link_state:
                    qry = qry.filter(ManagedDevice.link_state == link_state.strip())
                rows = qry.order_by(
                    ManagedDevice.is_primary.desc(),
                    ManagedDevice.updated_at.desc(),
                ).all()
                for row in rows:
                    serialized = _serialize_device(row, tenant_name=tenant_name, now=now)
                    serialized["tenant_status"] = tenant_status
                    serialized["account_type"] = account_type
                    if observed_state and serialized["current_state"] != observed_state.strip():
                        continue
                    if query_text:
                        haystack = " ".join(
                            [
                                str(serialized["tenant_id"]),
                                serialized["tenant_name"],
                                serialized["device_uid"],
                                serialized["friendly_name"],
                                serialized["app_name"],
                                serialized["device_type"],
                            ]
                        ).lower()
                        if query_text not in haystack:
                            continue
                    items.append(serialized)

    return {
        "checked_at": now.isoformat(),
        "online_threshold_seconds": ONLINE_THRESHOLD_SECONDS,
        "summary": {
            "registered": len(items),
            "active": sum(1 for i in items if i["link_state"] in {"paired", "active"}),
            "online": sum(1 for i in items if i["online"]),
            "working": sum(1 for i in items if i["working"]),
            "degraded": sum(1 for i in items if i["current_state"] == "degraded"),
            "offline": sum(1 for i in items if not i["online"]),
            "revoked": sum(1 for i in items if i["link_state"] == "revoked"),
        },
        "items": items,
    }


@router.get("/capabilities-matrix")
def get_device_capabilities_matrix(
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:read")),
):
    """Retorna matriz honesta do que roda silenciosamente, exige confirmação local ou não é suportado."""
    _ = admin
    return {
        "allowed_commands": list(ALLOWED_COMMAND_TYPES),
        "sensitive_commands": sorted(SENSITIVE_COMMAND_TYPES),
        "autonomous_update_enabled": is_remote_autonomous_update_enabled(),
        "platforms": PLATFORM_CAPABILITIES_MATRIX,
    }


@router.get("/releases")
def list_app_releases(
    app_name: Optional[str] = Query(default=None),
    platform: Optional[str] = Query(default=None),
    active_only: bool = Query(default=True),
    admin: dict[str, Any] = Depends(require_super_admin_permission("releases:read")),
):
    """Lista catálogo versionado oficial de aplicativos KÔMA."""
    _ = admin
    with SessionLocal() as db:
        qry = db.query(DeviceAppRelease)
        if app_name:
            qry = qry.filter(DeviceAppRelease.app_name == app_name.strip())
        if platform:
            qry = qry.filter(DeviceAppRelease.platform == platform.strip())
        if active_only:
            qry = qry.filter(DeviceAppRelease.active.is_(True))
        rows = qry.order_by(DeviceAppRelease.created_at.desc()).all()
        return {
            "items": [
                {
                    "id": str(r.id),
                    "app_name": str(r.app_name),
                    "platform": str(r.platform),
                    "version": str(r.version),
                    "channel": str(r.channel),
                    "min_protocol_version": int(r.min_protocol_version or 1),
                    "sha256": str(r.sha256),
                    "download_url": str(r.download_url),
                    "rollback_version": r.rollback_version,
                    "release_notes": r.release_notes,
                    "active": bool(r.active),
                    "created_by": str(r.created_by),
                    "created_at": _as_utc(r.created_at).isoformat() if r.created_at else None,
                }
                for r in rows
            ]
        }


@router.post("/releases", status_code=status.HTTP_201_CREATED)
def create_app_release(
    payload: ReleaseCreateRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("releases:publish")),
):
    """Registra nova versão oficial verificável (URL HTTPS allowlisted + SHA-256)."""
    actor = str(admin.get("user") or "superadmin")
    now = _utc_now()
    with SessionLocal() as db:
        duplicate = (
            db.query(DeviceAppRelease)
            .filter(
                DeviceAppRelease.app_name == payload.app_name,
                DeviceAppRelease.platform == payload.platform,
                DeviceAppRelease.version == payload.version,
            )
            .one_or_none()
        )
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Já existe release cadastrada para este app, plataforma e versão.",
            )

        release = DeviceAppRelease(
            id=str(uuid.uuid4()),
            app_name=payload.app_name,
            platform=payload.platform,
            version=payload.version,
            channel=payload.channel,
            min_protocol_version=payload.min_protocol_version,
            sha256=payload.sha256,
            download_url=payload.download_url,
            rollback_version=payload.rollback_version,
            release_notes=sanitize_text(payload.release_notes or "") or None,
            active=True,
            created_by=actor,
            created_at=now,
        )
        db.add(release)
        db.commit()
        return {
            "id": str(release.id),
            "app_name": release.app_name,
            "platform": release.platform,
            "version": release.version,
            "channel": release.channel,
            "min_protocol_version": release.min_protocol_version,
            "sha256": release.sha256,
            "download_url": release.download_url,
            "rollback_version": release.rollback_version,
            "active": release.active,
            "created_by": release.created_by,
            "created_at": now.isoformat(),
        }


@router.get("/{tenant_id}/{device_id}")
def get_device_detail(
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:read")),
):
    """Ficha completa do dispositivo, desired vs applied config, histórico de comandos e capacidades."""
    _ = admin
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            rest = _ensure_tenant_exists(db, tenant_id)
            device = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.id == device_id,
                )
                .with_for_update()
                .one_or_none()
            )
            if device is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Dispositivo não localizado.",
                )
            commands = (
                db.query(RemoteDeviceCommand)
                .filter(
                    RemoteDeviceCommand.restaurante_id == tenant_id,
                    RemoteDeviceCommand.device_id == device.id,
                )
                .order_by(RemoteDeviceCommand.created_at.desc())
                .limit(30)
                .all()
            )
            serialized = _serialize_device(device, tenant_name=str(rest.nome))
            serialized["platform_capabilities"] = PLATFORM_CAPABILITIES_MATRIX.get(
                str(device.device_type), {}
            )
            serialized["commands"] = [serialize_command(cmd) for cmd in commands]
            return serialized


@router.post("/{tenant_id}/register", status_code=status.HTTP_201_CREATED)
def register_managed_device(
    payload: DeviceRegisterRequest,
    tenant_id: int = Path(gt=0),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:manage")),
):
    """Registra ou vincula administrativamente um dispositivo ao restaurante."""
    actor = str(admin.get("user") or "superadmin")
    now = _utc_now()
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            rest = _ensure_tenant_exists(db, tenant_id)
            existing = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.device_uid == payload.device_uid,
                )
                .one_or_none()
            )
            if existing is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Dispositivo '{payload.device_uid}' já está cadastrado neste restaurante.",
                )

            if payload.print_agent_token_id:
                token_row = (
                    db.query(PrintAgentToken)
                    .filter(
                        PrintAgentToken.restaurante_id == tenant_id,
                        PrintAgentToken.id == payload.print_agent_token_id,
                    )
                    .one_or_none()
                )
                if token_row is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="PrintAgentToken informado não pertence a este restaurante.",
                    )

            clean_desired = sanitize_payload(payload.desired_config) if payload.desired_config else {}
            device = ManagedDevice(
                id=str(uuid.uuid4()),
                restaurante_id=tenant_id,
                device_uid=payload.device_uid,
                friendly_name=sanitize_text(payload.friendly_name),
                device_type=payload.device_type,
                os_family=payload.os_family,
                os_version=payload.os_version,
                app_name=payload.app_name,
                app_version=payload.app_version,
                protocol_version=payload.protocol_version,
                capabilities_json=list(dict.fromkeys(payload.capabilities)),
                link_state="active",
                observed_state="unverified",
                is_primary=bool(payload.is_primary),
                desired_config_json=clean_desired,
                desired_config_rev=1 if clean_desired else 0,
                applied_config_json={},
                applied_config_rev=0,
                print_agent_token_id=payload.print_agent_token_id,
                created_at=now,
                updated_at=now,
            )
            db.add(device)
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=tenant_id,
                    actor=actor,
                    action="SUPERADMIN_DEVICE_REGISTERED",
                    reason=sanitize_text(payload.reason),
                    after_data={
                        "device_id": device.id,
                        "device_uid": device.device_uid,
                        "device_type": device.device_type,
                        "is_primary": device.is_primary,
                    },
                )
            )
            db.commit()
            return _serialize_device(device, tenant_name=str(rest.nome), now=now)


@router.patch("/{tenant_id}/{device_id}")
def update_managed_device(
    payload: DeviceUpdateRequest,
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:manage")),
):
    """Atualiza nome amigável, desired_config (incrementando revisão) ou is_primary."""
    actor = str(admin.get("user") or "superadmin")
    now = _utc_now()
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            rest = _ensure_tenant_exists(db, tenant_id)
            device = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.id == device_id,
                )
                .with_for_update()
                .one_or_none()
            )
            if device is None:
                raise HTTPException(status_code=404, detail="Dispositivo não localizado.")

            before = {
                "friendly_name": device.friendly_name,
                "desired_config_rev": device.desired_config_rev,
                "is_primary": device.is_primary,
                "link_state": device.link_state,
            }

            if payload.link_state is not None and payload.link_state != device.link_state:
                raise HTTPException(status_code=409, detail="Use revogação ou substituição com prévia de impacto para alterar o vínculo.")
            if payload.is_primary is not None and bool(payload.is_primary) != bool(device.is_primary) and device.print_agent_token_id:
                raise HTTPException(status_code=409, detail="Use a transferência de impressão ou substituição com prévia para trocar o computador principal.")
            if payload.friendly_name is not None:
                device.friendly_name = sanitize_text(payload.friendly_name)
            if payload.desired_config is not None:
                device.desired_config_json = sanitize_payload(payload.desired_config)
                device.desired_config_rev = int(device.desired_config_rev or 0) + 1
            if payload.is_primary is not None:
                device.is_primary = bool(payload.is_primary)
            if payload.link_state is not None:
                if device.link_state == "revoked":
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="Dispositivo revogado não pode ser reativado diretamente; realize novo vínculo.",
                    )
                device.link_state = payload.link_state

            device.updated_at = now
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=tenant_id,
                    actor=actor,
                    action="SUPERADMIN_DEVICE_UPDATED",
                    reason=sanitize_text(payload.reason),
                    before_data=before,
                    after_data={
                        "friendly_name": device.friendly_name,
                        "desired_config_rev": device.desired_config_rev,
                        "is_primary": device.is_primary,
                        "link_state": device.link_state,
                    },
                )
            )
            db.commit()
            return _serialize_device(device, tenant_name=str(rest.nome), now=now)


@router.post("/{tenant_id}/{device_id}/commands")
def issue_device_remote_command(
    payload: IssueDeviceCommandRequest,
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:command")),
):
    """Emite comando remoto tipado com prévia de impacto (dry_run) e confirmação para ações sensíveis."""
    actor = str(admin.get("user") or "superadmin")
    actor_role = str(admin.get("sa_role") or "founder")
    is_sensitive = payload.command_type in SENSITIVE_COMMAND_TYPES
    if payload.command_type in {"revoke_device_link", "deactivate_legacy_agent"} and not has_super_admin_permission(admin, "devices:revoke"):
        raise HTTPException(status_code=403, detail="Permissão devices:revoke necessária para revogar ou desativar o equipamento.")
    if payload.command_type == "request_app_update" and not (
        has_super_admin_permission(admin, "releases:distribute")
        or has_super_admin_permission(admin, "releases:manage")
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Acesso negado: papel '{actor_role}' não possui permissão 'releases:distribute'.",
        )

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            _ensure_tenant_exists(db, tenant_id)
            device = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.id == device_id,
                )
                .with_for_update()
                .one_or_none()
            )
            if device is None:
                raise HTTPException(status_code=404, detail="Dispositivo não localizado.")

            try:
                clean_params = validate_command_params(payload.command_type, payload.params)
                required_proto = check_device_command_compatibility(
                    device,
                    payload.command_type,
                    min_protocol_version=payload.min_protocol_version,
                )
                if payload.command_type == "request_app_update":
                    if not is_remote_autonomous_update_enabled():
                        raise RemoteCommandError(
                            "autonomous_update_disabled",
                            "Atualização autônoma remota desabilitada neste ambiente até homologação física.",
                            status_code=409,
                            details={"feature_flag": "KOMA_REMOTE_AUTONOMOUS_UPDATE_ENABLED"},
                        )
                    release = validate_release_for_device_update(
                        db,
                        device=device,
                        params=clean_params,
                    )
                    clean_params["release_id"] = str(release.id)
                    required_proto = max(required_proto, int(release.min_protocol_version or 1))
            except RemoteCommandError as exc:
                raise HTTPException(
                    status_code=exc.status_code,
                    detail={"code": exc.code, "message": exc.message, "details": exc.details},
                ) from exc

            bound_params = {
                "params": clean_params, "device_state": _impact_device_state(device),
                "idempotency_key": payload.idempotency_key,
                "ttl_seconds": payload.ttl_seconds, "priority": payload.priority,
                "min_protocol_version": required_proto,
            }
            action_key = f"device_command:{payload.command_type}"
            impact_preview = build_impact_preview(
                action_key=action_key,
                impact_summary={
                    "summary": (
                        f"Executar '{payload.command_type}' em '{device.friendly_name}' "
                        f"(restaurante #{tenant_id})"
                    ),
                    "affected_tenants": [tenant_id],
                    "affected_devices": [str(device.id)],
                    "reversible": payload.command_type != "revoke_device_link",
                    "operational_disruption": is_sensitive,
                    "command_type": payload.command_type,
                    "params": clean_params,
                    "min_protocol_version": required_proto,
                    "device_online": _device_is_online(device),
                    "requires_confirm_impact": is_sensitive,
                },
                affected_count=1,
                targets=[str(device.id)],
                binding={
                    "actor_username": actor,
                    "actor_role": actor_role,
                    "tenant_id": tenant_id,
                    "target_id": str(device.id),
                    "params_payload": bound_params,
                },
            )

            if payload.dry_run:
                return {
                    "dry_run": True,
                    "sensitive": is_sensitive,
                    "impact_preview": impact_preview,
                }

            if is_sensitive:
                if payload.dry_run:
                    return {"dry_run": True, "impact_preview": impact_preview}
                if not payload.confirm_impact:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail={
                            "code": "impact_confirmation_required",
                            "message": (
                                f"O comando sensível '{payload.command_type}' exige confirmação "
                                "explícita de impacto (confirm_impact=true e impact_confirmation_token)."
                            ),
                            "impact_preview": impact_preview,
                        },
                    )
                tok_ok, tok_code, tok_msg = verify_impact_confirmation_token(
                    token=payload.impact_confirmation_token,
                    actor_username=actor,
                    actor_role=actor_role,
                    tenant_id=tenant_id,
                    target_id=str(device.id),
                    action_key=action_key,
                    params_payload=bound_params,
                )
                if not tok_ok:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail={
                            "code": tok_code,
                            "message": tok_msg,
                            "impact_preview": impact_preview,
                        },
                    )

            try:
                cmd, replayed = issue_command(
                    db,
                    restaurante_id=tenant_id,
                    device_id=device_id,
                    command_type=payload.command_type,
                    params=clean_params,
                    actor_username=actor,
                    actor_role=actor_role,
                    idempotency_key=(payload.idempotency_key or (
                        "impact-" + hashlib.sha256(payload.impact_confirmation_token.encode()).hexdigest()
                        if is_sensitive and payload.impact_confirmation_token else None
                    )),
                    correlation_id=payload.correlation_id,
                    ttl_seconds=payload.ttl_seconds,
                    priority=payload.priority,
                    min_protocol_version=required_proto,
                    audit_reason=payload.reason,
                )
                db.commit()
            except RemoteCommandError as exc:
                db.rollback()
                raise HTTPException(
                    status_code=exc.status_code,
                    detail={"code": exc.code, "message": exc.message, "details": exc.details},
                ) from exc

            return {
                "idempotent_replay": replayed,
                "impact_preview": impact_preview,
                "command": serialize_command(cmd),
            }


@router.post("/{tenant_id}/{device_id}/commands/{command_id}/cancel")
def cancel_device_remote_command(
    payload: CancelDeviceCommandRequest,
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    command_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:command")),
):
    """Cancela comando remoto antes da conclusão."""
    actor = str(admin.get("user") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            _ensure_tenant_exists(db, tenant_id)
            try:
                cmd = cancel_command(
                    db,
                    restaurante_id=tenant_id,
                    device_id=device_id,
                    command_id=command_id,
                    actor_username=actor,
                    reason=payload.reason,
                )
                db.commit()
                return {"command": serialize_command(cmd)}
            except RemoteCommandError as exc:
                db.rollback()
                raise HTTPException(
                    status_code=exc.status_code,
                    detail={"code": exc.code, "message": exc.message},
                ) from exc


@router.post("/{tenant_id}/{device_id}/revoke")
def revoke_device(
    payload: RevokeDeviceRequest,
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:revoke")),
):
    """Revoga vínculo e token do dispositivo no servidor imediatamente com confirmação de impacto."""
    actor = str(admin.get("user") or "superadmin")
    actor_role = str(admin.get("sa_role") or "founder")
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            _ensure_tenant_exists(db, tenant_id)
            _lock_print_tokens_before_devices(db, tenant_id)
            device = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.id == device_id,
                )
                .with_for_update()
                .one_or_none()
            )
            if device is None:
                raise HTTPException(status_code=404, detail="Dispositivo não localizado.")

            revoke_binding_params = {"action": "revoke", "device_id": str(device.id), "state": _impact_device_state(device)}
            impact_preview = build_impact_preview(
                action_key="device_revoke",
                impact_summary={
                    "summary": f"Revogar acesso de '{device.friendly_name}' no restaurante #{tenant_id}",
                    "affected_tenants": [tenant_id],
                    "affected_devices": [str(device.id)],
                    "reversible": False,
                    "operational_disruption": True,
                    "is_primary": bool(device.is_primary),
                    "has_print_token": bool(device.print_agent_token_id),
                    "physical_uninstall_performed": False,
                },
                affected_count=1,
                targets=[str(device.id)],
                binding={
                    "actor_username": actor,
                    "actor_role": actor_role,
                    "tenant_id": tenant_id,
                    "target_id": str(device.id),
                    "params_payload": revoke_binding_params,
                },
            )
            if payload.dry_run:
                return {"dry_run": True, "impact_preview": impact_preview}
            if not payload.confirm_impact:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "impact_confirmation_required",
                        "message": "Revogação de dispositivo exige confirm_impact=true e impact_confirmation_token.",
                        "impact_preview": impact_preview,
                    },
                )
            tok_ok, tok_code, tok_msg = verify_impact_confirmation_token(
                token=payload.impact_confirmation_token,
                actor_username=actor,
                actor_role=actor_role,
                tenant_id=tenant_id,
                target_id=str(device.id),
                action_key="device_revoke",
                params_payload=revoke_binding_params,
            )
            if not tok_ok:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": tok_code,
                        "message": tok_msg,
                        "impact_preview": impact_preview,
                    },
                )

            try:
                result = revoke_device_access(
                    db,
                    restaurante_id=tenant_id,
                    device_id=device_id,
                    actor_username=actor,
                    reason=payload.reason,
                )
                db.commit()
                result["impact_preview"] = impact_preview
                return result
            except RemoteCommandError as exc:
                db.rollback()
                raise HTTPException(
                    status_code=exc.status_code,
                    detail={"code": exc.code, "message": exc.message},
                ) from exc


@router.post("/{tenant_id}/{device_id}/replace")
def replace_device(
    payload: ReplaceDeviceRequest,
    tenant_id: int = Path(gt=0),
    device_id: str = Path(min_length=2, max_length=64),
    admin: dict[str, Any] = Depends(require_super_admin_permission("devices:manage")),
):
    """Substitui computador/agente transferindo is_primary sem afetar outros dispositivos."""
    actor = str(admin.get("user") or "superadmin")
    actor_role = str(admin.get("sa_role") or "founder")
    if not has_super_admin_permission(admin, "devices:revoke"):
        raise HTTPException(status_code=403, detail="Permissão devices:revoke necessária para substituir e desativar o equipamento antigo.")
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            _ensure_tenant_exists(db, tenant_id)
            _lock_print_tokens_before_devices(db, tenant_id)
            devices = db.query(ManagedDevice).filter(
                ManagedDevice.restaurante_id == tenant_id,
                ManagedDevice.id.in_([device_id, payload.replacement_device_id]),
            ).order_by(ManagedDevice.id).with_for_update().all()
            by_id = {str(d.id): d for d in devices}
            if len(by_id) != 2:
                raise HTTPException(status_code=404, detail="Dispositivo original ou substituto não localizado.")
            replace_binding_params = {
                "replacement_device_id": payload.replacement_device_id,
                "revoke_old": payload.revoke_old,
                "states": {key: _impact_device_state(dev) for key, dev in by_id.items()},
            }
            impact_preview = build_impact_preview(
                action_key="device_replace_revoke",
                impact_summary={
                    "summary": "Substituir dispositivo e desativar o antigo" + (" com revogação" if payload.revoke_old else ""),
                    "affected_tenants": [tenant_id],
                    "affected_devices": [device_id, payload.replacement_device_id],
                    "reversible": False,
                    "operational_disruption": True,
                },
                affected_count=2,
                targets=[device_id, payload.replacement_device_id],
                binding={
                    "actor_username": actor,
                    "actor_role": actor_role,
                    "tenant_id": tenant_id,
                    "target_id": device_id,
                    "params_payload": replace_binding_params,
                },
            )
            if payload.dry_run:
                return {"dry_run": True, "impact_preview": impact_preview}
            if not payload.confirm_impact:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "impact_confirmation_required",
                        "message": "Substituição de dispositivo exige confirm_impact=true e impact_confirmation_token.",
                        "impact_preview": impact_preview,
                    },
                )
            tok_ok, tok_code, tok_msg = verify_impact_confirmation_token(
                token=payload.impact_confirmation_token,
                actor_username=actor,
                actor_role=actor_role,
                tenant_id=tenant_id,
                target_id=device_id,
                action_key="device_replace_revoke",
                params_payload=replace_binding_params,
            )
            if not tok_ok:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": tok_code,
                        "message": tok_msg,
                        "impact_preview": impact_preview,
                    },
                )

            try:
                result = replace_device_safe(
                    db,
                    restaurante_id=tenant_id,
                    device_id=device_id,
                    replacement_device_id=payload.replacement_device_id,
                    actor_username=actor,
                    reason=payload.reason,
                    revoke_old=payload.revoke_old,
                )
                db.commit()
                return result
            except RemoteCommandError as exc:
                db.rollback()
                raise HTTPException(
                    status_code=exc.status_code,
                    detail={"code": exc.code, "message": exc.message},
                ) from exc
