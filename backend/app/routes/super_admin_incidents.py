import logging
import datetime
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from ..database import SessionLocal, tenant_session_scope
from ..services.incident_service import (
    IncidentItem,
    IncidentSeverity,
    IncidentSource,
    diagnose_all_incidents,
    execute_incident_action,
)
from ..services.super_admin_rbac import require_super_admin_permission
from ..services.support_playbooks import (
    PLAYBOOK_CATALOG,
    PlaybookExecutionError,
    acknowledge_incident,
    execute_support_playbook,
    group_incidents,
    resolve_incident,
)
from .super_admin import _discover_restaurant_ids, get_current_admin

logger = logging.getLogger("koma.super_admin.incidents")
router = APIRouter(prefix="/incidents", tags=["SuperAdminIncidents"])


class IncidentActionRequest(BaseModel):
    tenant_id: int = Field(gt=0)
    action_type: str = Field(min_length=3, max_length=64)
    target_id: str = Field(min_length=1, max_length=128)
    reason: str = Field(min_length=3, max_length=1000)

    model_config = ConfigDict(extra="forbid")

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 3:
            raise ValueError("reason deve ter ao menos 3 caracteres úteis")
        return normalized


class IncidentSummaryResponse(BaseModel):
    total: int
    by_severity: Dict[str, int]
    by_source: Dict[str, int]


def _incident_tenant_ids(db, requested_tenant_id: Optional[int]) -> List[int]:
    discovered_ids = _discover_restaurant_ids(db)
    if requested_tenant_id is None:
        return discovered_ids
    if requested_tenant_id not in discovered_ids:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Restaurante '{requested_tenant_id}' não encontrado.",
        )
    return [requested_tenant_id]


@router.get("", response_model=List[IncidentItem])
def list_incidents(
    tenant_id: Optional[int] = Query(None, description="Filtrar por ID do restaurante"),
    source: Optional[str] = Query(None, description="Filtrar por origem (outbox, mercado_pago, asaas_saas, impressao, acesso, tenant)"),
    severity: Optional[str] = Query(None, description="Filtrar por severidade (critical, high, medium, low, info)"),
    admin: dict = Depends(require_super_admin_permission("incidents:read")),
):
    """Diagnostica e lista incidentes operacionais reais do KÔMA."""
    if source and source not in [s.value for s in IncidentSource]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Origem inválida: {source}",
        )
    if severity and severity not in [s.value for s in IncidentSeverity]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Severidade inválida: {severity}",
        )

    db = SessionLocal()
    try:
        return diagnose_all_incidents(
            db,
            tenant_ids=_incident_tenant_ids(db, tenant_id),
            filter_source=source,
            filter_severity=severity,
        )
    finally:
        db.close()


ATTENTION_ORDER = {"critical": 0, "incident": 1, "blocked": 2, "unverified": 3, "no_attention": 4}


def _attention_item(tenant_id, snapshot, incidents, unavailable_sources):
    # Presentation of existing canonical evidence, never a second readiness policy.
    blockers = snapshot["readiness"]["blockers"] if snapshot is not None else []
    primary = incidents[0] if incidents else None
    priority = (
        "critical" if primary and primary.severity == IncidentSeverity.CRITICAL
        else "incident" if primary
        else "blocked" if blockers
        else "unverified" if unavailable_sources
        else "no_attention"
    )
    return {
        "tenant_id": str(tenant_id),
        "priority": priority,
        "blockers": blockers,
        "release_state": snapshot["onboarding"]["releaseState"] if snapshot else None,
        "incident_count": len(incidents),
        "incident_sources": sorted({item.source.value for item in incidents}),
        "primary_incident": ({
            "id": primary.id, "source": primary.source.value,
            "severity": primary.severity.value, "title": primary.title,
            "detected_at": primary.detected_at,
            "recommended_action": primary.recommended_action,
        } if primary else None),
        "unavailable_sources": unavailable_sources,
    }


@router.get("/attention")
def get_operational_attention(admin: dict = Depends(require_super_admin_permission("incidents:read"))):
    """Consolida blockers e incidentes existentes; GET sem mutações ou polling."""
    from .onboarding import _build_onboarding_status

    db = SessionLocal()
    try:
        tenant_ids = _discover_restaurant_ids(db)
    finally:
        db.close()
    items = []
    for tenant_id in tenant_ids:
        db = SessionLocal()
        snapshot, incidents, unavailable = None, [], []
        try:
            try:
                with tenant_session_scope(db, tenant_id):
                    snapshot = _build_onboarding_status(db, current_user=SimpleNamespace(is_support_mode=False))
            except Exception:
                db.rollback()
                unavailable.append("onboarding")
                logger.exception("SUPERADMIN ATTENTION onboarding unavailable tenant=%s", tenant_id)
            try:
                incidents = diagnose_all_incidents(db, tenant_ids=[tenant_id])
            except Exception:
                db.rollback()
                unavailable.append("incidents")
                logger.exception("SUPERADMIN ATTENTION incidents unavailable tenant=%s", tenant_id)
            items.append(_attention_item(tenant_id, snapshot, incidents, unavailable))
        finally:
            db.close()
    items.sort(key=lambda item: ATTENTION_ORDER[item["priority"]])
    return {"checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "items": items}


@router.get("/summary", response_model=IncidentSummaryResponse)
def get_incidents_summary(
    tenant_id: Optional[int] = Query(None),
    admin: dict = Depends(require_super_admin_permission("incidents:read")),
):
    """Retorna contadores consolidados de incidentes por severidade e origem."""
    db = SessionLocal()
    try:
        all_incidents = diagnose_all_incidents(
            db,
            tenant_ids=_incident_tenant_ids(db, tenant_id),
        )
    finally:
        db.close()

    by_severity = {sev.value: 0 for sev in IncidentSeverity}
    by_source = {src.value: 0 for src in IncidentSource}

    for inc in all_incidents:
        by_severity[inc.severity.value] = by_severity.get(inc.severity.value, 0) + 1
        by_source[inc.source.value] = by_source.get(inc.source.value, 0) + 1

    return IncidentSummaryResponse(
        total=len(all_incidents),
        by_severity=by_severity,
        by_source=by_source,
    )


@router.post("/action")
def perform_incident_action(
    payload: IncidentActionRequest,
    admin: dict = Depends(require_super_admin_permission("playbooks:execute")),
):
    """Executa ação corretiva canônica auditada sobre um incidente operacional."""
    operator = str(admin.get("user") or "superadmin")
    db = SessionLocal()
    try:
        _incident_tenant_ids(db, payload.tenant_id)
        with tenant_session_scope(db, payload.tenant_id):
            return execute_incident_action(
                db,
                tenant_id=payload.tenant_id,
                action_type=payload.action_type,
                target_id=payload.target_id,
                reason=payload.reason,
                operator=operator,
            )
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        )
    finally:
        db.close()


class IncidentAckRequest(BaseModel):
    group_key: Optional[str] = Field(default=None, max_length=128)
    notes: Optional[str] = Field(default=None, max_length=1000)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class IncidentResolveRequest(BaseModel):
    evidence: str = Field(min_length=10, max_length=2000)
    group_key: Optional[str] = Field(default=None, max_length=128)
    notes: Optional[str] = Field(default=None, max_length=1000)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("evidence")
    @classmethod
    def validate_evidence(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 10:
            raise ValueError("evidence deve conter ao menos 10 caracteres úteis.")
        return normalized


class PlaybookExecuteRequest(BaseModel):
    tenant_id: int = Field(gt=0)
    playbook_key: str = Field(min_length=3, max_length=64)
    target_id: Optional[str] = Field(default=None, max_length=128)
    params: Dict[str, Any] = Field(default_factory=dict)
    reason: str = Field(min_length=3, max_length=1000)
    confirm_impact: bool = False

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


@router.get("/grouped")
def list_grouped_incidents(
    tenant_id: Optional[int] = Query(default=None, gt=0),
    source: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
    include_resolved: bool = Query(default=True),
    include_stale_legacy: bool = Query(default=True),
    admin: dict = Depends(require_super_admin_permission("incidents:read")),
):
    """Retorna incidentes agrupados por causa, com hipótese, playbook sugerido e estado ack/resolved."""
    _ = admin
    if source and source not in [s.value for s in IncidentSource]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Origem inválida: {source}",
        )
    if severity and severity not in [s.value for s in IncidentSeverity]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Severidade inválida: {severity}",
        )

    db = SessionLocal()
    try:
        raw_incidents = diagnose_all_incidents(
            db,
            tenant_ids=_incident_tenant_ids(db, tenant_id),
            filter_source=source,
            filter_severity=severity,
        )
        return group_incidents(
            raw_incidents,
            include_resolved=include_resolved,
            include_stale_legacy=include_stale_legacy,
        )
    finally:
        db.close()


@router.get("/playbooks")
def list_support_playbooks(
    admin: dict = Depends(require_super_admin_permission("incidents:read")),
):
    """Lista catálogo fechado de playbooks operacionais do Super Admin."""
    _ = admin
    return {"items": list(PLAYBOOK_CATALOG.values())}


@router.post("/playbooks/execute")
def execute_playbook_endpoint(
    payload: PlaybookExecuteRequest,
    admin: dict = Depends(require_super_admin_permission("playbooks:execute")),
):
    """Executa playbook fechado auditado no escopo do tenant informado."""
    operator = str(admin.get("user") or "superadmin")
    actor_role = str(admin.get("sa_role") or "founder")
    db = SessionLocal()
    try:
        _incident_tenant_ids(db, payload.tenant_id)
        with tenant_session_scope(db, payload.tenant_id):
            return execute_support_playbook(
                db,
                tenant_id=payload.tenant_id,
                playbook_key=payload.playbook_key,
                actor=operator,
                actor_role=actor_role,
                reason=payload.reason,
                target_id=payload.target_id,
                params=payload.params,
                confirm_impact=payload.confirm_impact,
            )
    except PlaybookExecutionError as exc:
        db.rollback()
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message, "details": exc.details},
        ) from exc
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    finally:
        db.close()


@router.post("/{tenant_id}/{incident_key}/ack")
def acknowledge_incident_endpoint(
    tenant_id: int = Path(gt=0),
    incident_key: str = Path(min_length=2, max_length=192),
    payload: IncidentAckRequest = IncidentAckRequest(),
    admin: dict = Depends(require_super_admin_permission("incidents:ack")),
):
    """Marca incidente como reconhecido (ack) para triagem sem marcá-lo como resolvido."""
    operator = str(admin.get("user") or "superadmin")
    db = SessionLocal()
    try:
        _incident_tenant_ids(db, tenant_id)
        with tenant_session_scope(db, tenant_id):
            return acknowledge_incident(
                db,
                tenant_id=tenant_id,
                incident_key=incident_key,
                group_key=payload.group_key,
                actor=operator,
                notes=payload.notes,
            )
    finally:
        db.close()


@router.post("/{tenant_id}/{incident_key}/resolve")
def resolve_incident_endpoint(
    payload: IncidentResolveRequest,
    tenant_id: int = Path(gt=0),
    incident_key: str = Path(min_length=2, max_length=192),
    admin: dict = Depends(require_super_admin_permission("incidents:resolve")),
):
    """Marca incidente como resolvido mediante evidência obrigatória (>= 10 caracteres)."""
    operator = str(admin.get("user") or "superadmin")
    db = SessionLocal()
    try:
        _incident_tenant_ids(db, tenant_id)
        with tenant_session_scope(db, tenant_id):
            return resolve_incident(
                db,
                tenant_id=tenant_id,
                incident_key=incident_key,
                group_key=payload.group_key,
                actor=operator,
                evidence=payload.evidence,
                notes=payload.notes,
            )
    except PlaybookExecutionError as exc:
        db.rollback()
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message},
        ) from exc
    finally:
        db.close()
