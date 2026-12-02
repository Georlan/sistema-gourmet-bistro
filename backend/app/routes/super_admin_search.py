"""Busca global administrativa KÔMA (tenants, dispositivos e incidentes ativos, zero PII)."""
from __future__ import annotations

import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import inspect as sa_inspect

from ..database import SessionLocal, tenant_session_scope
from ..models import PrintAgentToken, Restaurante
from ..services.incident_service import diagnose_all_incidents
from ..services.super_admin_rbac import require_super_admin_permission
from .super_admin import _discover_restaurant_ids

router = APIRouter(tags=["SuperAdmin"])


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


@router.get("/search")
def global_super_admin_search(
    q: str = Query(default="", min_length=1, max_length=120),
    limit: int = Query(default=20, ge=1, le=50),
    admin: dict[str, Any] = Depends(require_super_admin_permission("search:read")),
):
    """Busca global por restaurante (ID/nome/slug), dispositivo (device_uid/nome) e incidentes ativos."""
    _ = admin
    query_raw = q.strip()
    query_lower = query_raw.lower()
    now = datetime.datetime.now(datetime.timezone.utc)

    tenants: list[dict[str, Any]] = []
    devices: list[dict[str, Any]] = []

    with SessionLocal() as db:
        all_ids = _discover_restaurant_ids(db)
        has_managed_devices = bool(sa_inspect(db.get_bind()).has_table("managed_devices"))

        for tid in all_ids:
            with tenant_session_scope(db, tid):
                rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
                if rest is None:
                    continue
                tenant_name = str(rest.nome or f"Restaurante #{tid}")
                tenant_slug = str(rest.slug or "")
                if (
                    query_lower == str(tid)
                    or query_lower in str(tid)
                    or query_lower in tenant_name.lower()
                    or query_lower in tenant_slug.lower()
                ):
                    if len(tenants) < limit:
                        tenants.append(
                            {
                                "id": tid,
                                "name": tenant_name,
                                "slug": tenant_slug,
                                "plan": str(rest.plano or ""),
                                "saas_status": str(rest.saas_status or "active"),
                                "path": f"/super-admin?tenant={tid}",
                            }
                        )

                if has_managed_devices and len(devices) < limit:
                    from ..central_control_models import ManagedDevice

                    dev_rows = (
                        db.query(ManagedDevice)
                        .filter(ManagedDevice.restaurante_id == tid)
                        .all()
                    )
                    for dev in dev_rows:
                        haystack = " ".join(
                            [
                                str(dev.device_uid or ""),
                                str(dev.friendly_name or ""),
                                str(dev.device_type or ""),
                                str(dev.app_name or ""),
                                tenant_name,
                                str(tid),
                            ]
                        ).lower()
                        if query_lower in haystack:
                            last_seen = _as_utc(dev.last_seen_at)
                            online = (
                                str(dev.link_state) != "revoked"
                                and last_seen is not None
                                and (now - last_seen).total_seconds() <= 90
                            )
                            devices.append(
                                {
                                    "id": str(dev.id),
                                    "tenant_id": tid,
                                    "tenant_name": tenant_name,
                                    "device_uid": str(dev.device_uid),
                                    "friendly_name": str(dev.friendly_name),
                                    "device_type": str(dev.device_type),
                                    "link_state": str(dev.link_state),
                                    "observed_state": str(dev.observed_state),
                                    "online": online,
                                    "working": str(dev.observed_state) == "working" and str(dev.link_state) == "active",
                                }
                            )
                            if len(devices) >= limit:
                                break
                elif not has_managed_devices and len(devices) < limit:
                    agent_rows = (
                        db.query(PrintAgentToken)
                        .filter(PrintAgentToken.restaurante_id == tid)
                        .all()
                    )
                    for ag in agent_rows:
                        if query_lower in f"{ag.agent_id} {tenant_name} {tid}".lower():
                            devices.append(
                                {
                                    "id": str(ag.id),
                                    "tenant_id": tid,
                                    "tenant_name": tenant_name,
                                    "device_uid": str(ag.agent_id),
                                    "friendly_name": str(ag.agent_id),
                                    "device_type": "print_agent_pc",
                                    "link_state": "active" if ag.ativo else "revoked",
                                    "observed_state": "unverified",
                                    "online": False,
                                    "working": False,
                                }
                            )
                            if len(devices) >= limit:
                                break

        all_incidents = diagnose_all_incidents(db, tenant_ids=all_ids)
        incidents: list[dict[str, Any]] = []
        for inc in all_incidents:
            if inc.state == "resolved":
                continue
            haystack = " ".join(
                [
                    inc.id,
                    str(inc.tenant_id),
                    inc.tenant_name,
                    inc.source.value,
                    inc.title,
                    inc.detail,
                ]
            ).lower()
            if query_lower in haystack:
                incidents.append(
                    {
                        "id": inc.id,
                        "tenant_id": inc.tenant_id,
                        "tenant_name": inc.tenant_name,
                        "source": inc.source.value,
                        "severity": inc.severity.value,
                        "state": inc.state,
                        "title": inc.title,
                    }
                )
                if len(incidents) >= limit:
                    break

    return {
        "query": query_raw,
        "tenants": tenants,
        "devices": devices,
        "incidents": incidents,
        "total": len(tenants) + len(devices) + len(incidents),
    }
