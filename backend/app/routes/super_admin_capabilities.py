"""Benefícios individuais: control plane auditável, sem alteração de plano."""
from ..services.super_admin_rbac import require_super_admin_permission
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..database import SessionLocal, tenant_session_scope
from ..models import Restaurante, SuperAdminAuditLog
from ..smartpos_models import RestauranteCapability
from ..services.plan_entitlements import (
    KNOWN_ENTITLEMENTS, plan_entitlement_baseline, resolve_plan_entitlements,
)
from .super_admin import get_current_admin
from .super_admin_profile_onboarding import _parse_tenant_id

router = APIRouter()


def _validate_reason_text(value: str) -> str:
    cleaned = value.strip()
    if len(cleaned) < 3:
        raise ValueError("Informe um motivo com pelo menos 3 caracteres.")
    return cleaned


class CapabilityUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["grant", "revoke", "baseline"]
    reason: str = Field(min_length=3, max_length=1000)

    @field_validator("reason")
    @classmethod
    def clean_reason(cls, value: str) -> str:
        return _validate_reason_text(value)


class CapabilityChangeItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    capability: str = Field(min_length=1, max_length=64)
    mode: Literal["grant", "revoke", "baseline"]

    @field_validator("capability")
    @classmethod
    def validate_capability(cls, value: str) -> str:
        cleaned = value.strip()
        if cleaned not in KNOWN_ENTITLEMENTS:
            raise ValueError("Recurso desconhecido ou não administrável neste fluxo.")
        return cleaned


class CapabilityBatchUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    changes: list[CapabilityChangeItem] = Field(min_length=1, max_length=20)
    reason: str = Field(min_length=3, max_length=1000)

    @field_validator("reason")
    @classmethod
    def clean_reason(cls, value: str) -> str:
        return _validate_reason_text(value)


def _apply_capability_mode(db, tenant_id: int, capability: str, mode: Literal["grant", "revoke", "baseline"]) -> None:
    """Applies a single capability override change inside the active tenant transaction."""
    row = db.query(RestauranteCapability).filter(
        RestauranteCapability.restaurante_id == tenant_id,
        RestauranteCapability.capability == capability,
    ).one_or_none()
    if mode == "baseline":
        if row is not None:
            db.delete(row)
    elif row is None:
        db.add(RestauranteCapability(
            restaurante_id=tenant_id,
            capability=capability,
            enabled=mode == "grant",
            source="manual",
        ))
    else:
        row.enabled = mode == "grant"
        row.source = "manual"


def _snapshot(db, restaurant):
    overrides = db.query(RestauranteCapability).filter(
        RestauranteCapability.restaurante_id == restaurant.id,
        RestauranteCapability.capability.in_(KNOWN_ENTITLEMENTS),
    ).all()
    return {
        "restaurantId": str(restaurant.id),
        "plan": restaurant.plano,
        "baseline": plan_entitlement_baseline(restaurant.id, restaurant.plano),
        "overrides": {row.capability: {"enabled": row.enabled, "source": row.source} for row in overrides},
        "effective": resolve_plan_entitlements(db, restaurant.id, stored_plan=restaurant.plano),
    }


@router.get("/restaurantes/{tenant_id}/capabilities")
def get_capabilities(tenant_id: str, admin: dict = Depends(require_super_admin_permission("tenants:read"))):
    tenant_id = _parse_tenant_id(tenant_id)
    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            restaurant = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
            if restaurant is None:
                raise HTTPException(404, "Restaurante não encontrado.")
            return _snapshot(db, restaurant)
    finally:
        db.close()


@router.patch("/restaurantes/{tenant_id}/capabilities/{capability}")
def update_capability(
    tenant_id: str, capability: str, payload: CapabilityUpdate,
    admin: dict = Depends(require_super_admin_permission("capabilities:manage")),
):
    tenant_id = _parse_tenant_id(tenant_id)
    if capability not in KNOWN_ENTITLEMENTS:
        raise HTTPException(422, "Recurso desconhecido ou não administrável neste fluxo.")
    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            # Serializa alterações, inclusive a primeira concessão sem linha existente.
            restaurant = db.query(Restaurante).filter(Restaurante.id == tenant_id).with_for_update().one_or_none()
            if restaurant is None:
                raise HTTPException(404, "Restaurante não encontrado.")
            before = _snapshot(db, restaurant)
            _apply_capability_mode(db, tenant_id, capability, payload.mode)
            db.flush()
            after = _snapshot(db, restaurant)
            db.add(SuperAdminAuditLog(
                restaurante_id=tenant_id, actor=str(admin["user"]),
                action="SUPERADMIN_CAPABILITY_UPDATE", reason=payload.reason,
                before_data={"capability": capability, **before},
                after_data={"capability": capability, "mode": payload.mode, **after},
            ))
            db.commit()
            return after
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


@router.put("/restaurantes/{tenant_id}/capabilities")
def update_capabilities_batch(
    tenant_id: str, payload: CapabilityBatchUpdate,
    admin: dict = Depends(require_super_admin_permission("capabilities:manage")),
):
    """Applies multiple capability changes atomically in a single audited transaction."""
    tenant_id = _parse_tenant_id(tenant_id)
    deduped_changes: dict[str, Literal["grant", "revoke", "baseline"]] = {}
    for item in payload.changes:
        deduped_changes[item.capability] = item.mode

    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            restaurant = db.query(Restaurante).filter(Restaurante.id == tenant_id).with_for_update().one_or_none()
            if restaurant is None:
                raise HTTPException(404, "Restaurante não encontrado.")
            before = _snapshot(db, restaurant)
            for cap, mode in deduped_changes.items():
                _apply_capability_mode(db, tenant_id, cap, mode)
            db.flush()
            after = _snapshot(db, restaurant)
            changes_summary = [{"capability": cap, "mode": mode} for cap, mode in deduped_changes.items()]
            db.add(SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=str(admin["user"]),
                action="SUPERADMIN_CAPABILITY_BATCH_UPDATE",
                reason=payload.reason,
                before_data={"changes": changes_summary, **before},
                after_data={"changes": changes_summary, **after},
            ))
            db.commit()
            return after
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
