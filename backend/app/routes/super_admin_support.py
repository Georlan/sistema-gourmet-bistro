import datetime
import logging
import re
import uuid

from types import SimpleNamespace
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from ..database import SessionLocal, get_db, tenant_session_scope
from ..integrations.sanitizer import sanitize_payload, sanitize_text
from ..models import (
    IntegrationOutbox,
    OnlinePaymentWebhookEvent,
    PrintAgentToken,
    PrintJob,
    Restaurante,
    SuperAdminAuditLog,
)
from ..security import create_access_token, get_current_user_for_support_action
from ..services.incident_service import _diagnose_tenant_incidents
from ..services.super_admin_rbac import require_super_admin_permission
from ..services.support_diagnostics import build_tenant_self_diagnosis
from ..services.support_investigation_service import (
    build_investigation_triage_bundle,
    record_investigation_agent_result,
)
from ..services.support_playbooks import CANONICAL_SUPPORT_IR_TARGETS, PLAYBOOK_CATALOG
from ..support_models import CustomerSupportFeedback, SupportInvestigation, SupportSession
from .super_admin import get_current_admin

_IR_TARGET_RE = re.compile(r"^[a-z0-9][a-z0-9_]{1,63}$")

logger = logging.getLogger("koma.super_admin.support")
router = APIRouter(prefix="/support", tags=["SuperAdminSupport"])


class SupportSessionStartRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=1000)
    duration_minutes: int = Field(default=30, ge=5, le=120)
    target: Optional[str] = Field(default=None, max_length=64)

    model_config = ConfigDict(extra="forbid")

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 5:
            raise ValueError("O motivo precisa ter pelo menos 5 caracteres úteis.")
        return normalized

    @field_validator("target")
    @classmethod
    def normalize_target(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = value.strip().lower()
        if clean.startswith("/ir/"):
            clean = clean[4:]
        if not clean:
            return None
        if not _IR_TARGET_RE.fullmatch(clean):
            raise ValueError("Destino /ir/<target> inválido.")
        return clean


class SupportSessionEndRequest(BaseModel):
    reason: str = Field(
        default="Encerramento manual da sessão pelo operador.",
        min_length=3,
        max_length=1000,
    )

    model_config = ConfigDict(extra="forbid")

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 3:
            raise ValueError("O motivo precisa ter pelo menos 3 caracteres úteis.")
        return normalized


def _parse_tenant_id(tenant_id: str) -> int:
    try:
        parsed = int(tenant_id)
        if parsed <= 0:
            raise ValueError()
        return parsed
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="ID do restaurante inválido.",
        )


@router.post("/{tenant_id}/start")
def start_support_session(
    tenant_id: str,
    payload: SupportSessionStartRequest,
    admin: dict = Depends(require_super_admin_permission("support:manage")),
):
    """Inicia uma sessão de suporte administrativo temporária e auditada no tenant.

    O Super Admin autentica com restaurante_id=0, portanto toda leitura/escrita
    tenant-owned deste fluxo precisa entrar explicitamente no escopo do tenant alvo
    antes de tocar tabelas protegidas por RLS.
    """
    target_tenant_id = _parse_tenant_id(tenant_id)
    operator = str(admin.get("user") or "superadmin")
    clean_reason = payload.reason

    with SessionLocal() as db:
        with tenant_session_scope(db, target_tenant_id):
            # O lock do restaurante serializa inícios concorrentes mesmo quando ainda
            # não existe uma support_session ativa para bloquear.
            restaurante = (
                db.query(Restaurante)
                .filter(Restaurante.id == target_tenant_id)
                .with_for_update()
                .one_or_none()
            )
            if restaurante is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Estabelecimento não localizado.",
                )

            tenant_name = str(restaurante.nome or f"Restaurante {target_tenant_id}")
            now_utc = datetime.datetime.now(datetime.timezone.utc)
            expires_at = now_utc + datetime.timedelta(minutes=payload.duration_minutes)
            session_id = uuid.uuid4().hex
            token_jti = uuid.uuid4().hex

            active_sessions = (
                db.query(SupportSession)
                .filter(
                    SupportSession.restaurante_id == target_tenant_id,
                    SupportSession.status == "active",
                )
                .with_for_update()
                .all()
            )
            superseded_sessions: list[str] = []
            for session_rec in active_sessions:
                session_rec.status = "ended"
                session_rec.ended_at = now_utc
                superseded_sessions.append(str(session_rec.id))
                db.info.setdefault("revoked_websocket_sessions", set()).add(
                    (target_tenant_id, f"support:{session_rec.operator}")
                )

            support_record = SupportSession(
                id=session_id,
                restaurante_id=target_tenant_id,
                operator=operator,
                reason=clean_reason,
                duration_minutes=payload.duration_minutes,
                token_jti=token_jti,
                status="active",
                started_at=now_utc,
                expires_at=expires_at,
            )
            db.add(support_record)
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=target_tenant_id,
                    actor=operator,
                    action="SUPERADMIN_SUPPORT_SESSION_START",
                    reason=clean_reason,
                    after_data={
                        "session_id": session_id,
                        "duration_minutes": payload.duration_minutes,
                        "expires_at": expires_at.isoformat(),
                        "tenant_name": tenant_name,
                        "superseded_sessions": superseded_sessions,
                    },
                )
            )
            db.commit()

        access_token = create_access_token(
            subject=f"support:{operator}",
            restaurante_id=target_tenant_id,
            role="admin",
            expires_delta=datetime.timedelta(minutes=payload.duration_minutes),
            extra_claims={
                "support_mode": True,
                "support_session_id": session_id,
                "jti": token_jti,
            },
        )

        logger.info(
            "Sessão de suporte iniciada para restaurante %s pelo operador %s "
            "(sessão=%s, duração=%s min)",
            target_tenant_id,
            operator,
            session_id,
            payload.duration_minutes,
        )

        ir_target_url = f"/ir/{payload.target}" if payload.target else None
        support_url = f"{ir_target_url}?support=1" if ir_target_url else "/?view=caixa&support=1"
        return {
            "session_id": session_id,
            "access_token": access_token,
            "token_type": "bearer",
            "restaurant_id": target_tenant_id,
            "restaurant_name": tenant_name,
            "operator": operator,
            "reason": clean_reason,
            "duration_minutes": payload.duration_minutes,
            "expires_at": expires_at.isoformat(),
            "support_url": support_url,
            "ir_target_url": ir_target_url,
            "search_url": "/super-admin/search",
        }


@router.post("/{tenant_id}/end")
def end_support_session(
    tenant_id: str,
    payload: SupportSessionEndRequest = SupportSessionEndRequest(),
    admin: dict = Depends(require_super_admin_permission("support:manage")),
):
    """Encerra as sessões de suporte ativas de um restaurante pelo Super Admin."""
    target_tenant_id = _parse_tenant_id(tenant_id)
    operator = str(admin.get("user") or "superadmin")
    clean_reason = payload.reason
    now_utc = datetime.datetime.now(datetime.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, target_tenant_id):
            active_sessions = (
                db.query(SupportSession)
                .filter(
                    SupportSession.restaurante_id == target_tenant_id,
                    SupportSession.status == "active",
                )
                .with_for_update()
                .all()
            )

            if not active_sessions:
                return {
                    "message": "Nenhuma sessão de suporte ativa para este restaurante.",
                    "closed_count": 0,
                }

            closed_ids: list[str] = []
            for session_rec in active_sessions:
                session_rec.status = "ended"
                session_rec.ended_at = now_utc
                closed_ids.append(str(session_rec.id))
                db.info.setdefault("revoked_websocket_sessions", set()).add(
                    (target_tenant_id, f"support:{session_rec.operator}")
                )

            db.add(
                SuperAdminAuditLog(
                    restaurante_id=target_tenant_id,
                    actor=operator,
                    action="SUPERADMIN_SUPPORT_SESSION_END",
                    reason=clean_reason,
                    after_data={
                        "closed_sessions": closed_ids,
                        "ended_at": now_utc.isoformat(),
                    },
                )
            )
            db.commit()

        logger.info(
            "Sessões de suporte encerradas para restaurante %s pelo operador %s: %s",
            target_tenant_id,
            operator,
            closed_ids,
        )

        return {
            "message": "Sessão de suporte encerrada com sucesso.",
            "closed_count": len(closed_ids),
            "closed_sessions": closed_ids,
        }


@router.get("/{tenant_id}/active")
def get_active_support_session(
    tenant_id: str,
    admin: dict = Depends(require_super_admin_permission("support:read")),
):
    """Consulta se há sessão de suporte ativa para o restaurante."""
    target_tenant_id = _parse_tenant_id(tenant_id)
    now_utc = datetime.datetime.now(datetime.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, target_tenant_id):
            session_rec = (
                db.query(SupportSession)
                .filter(
                    SupportSession.restaurante_id == target_tenant_id,
                    SupportSession.status == "active",
                )
                .order_by(SupportSession.started_at.desc())
                .first()
            )

            if session_rec is None:
                return {"active": False, "session": None}

            expires_at = session_rec.expires_at
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=datetime.timezone.utc)

            if now_utc > expires_at:
                session_rec.status = "expired"
                db.commit()
                return {"active": False, "session": None}

            remaining_seconds = max(0, int((expires_at - now_utc).total_seconds()))
            payload = {
                "active": True,
                "session": {
                    "id": session_rec.id,
                    "operator": session_rec.operator,
                    "reason": session_rec.reason,
                    "started_at": session_rec.started_at.isoformat(),
                    "expires_at": expires_at.isoformat(),
                    "remaining_seconds": remaining_seconds,
                },
            }

        return payload


@router.post("/end-current")
def end_current_support_session(
    payload: SupportSessionEndRequest = SupportSessionEndRequest(),
    current_user=Depends(get_current_user_for_support_action),
    db: Session = Depends(get_db),
):
    """Permite ao operador encerrar sua própria sessão pelo banner operacional."""
    if not getattr(current_user, "is_support_mode", False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A sessão atual não é uma sessão de suporte administrativo.",
        )

    session_id = str(getattr(current_user, "support_session_id", ""))
    target_tenant_id = int(current_user.restaurante_id)
    operator = str(getattr(current_user, "support_operator", current_user.id))
    clean_reason = payload.reason
    now_utc = datetime.datetime.now(datetime.timezone.utc)

    session_rec = (
        db.query(SupportSession)
        .filter(
            SupportSession.id == session_id,
            SupportSession.restaurante_id == target_tenant_id,
        )
        .first()
    )

    if session_rec:
        session_rec.status = "ended"
        session_rec.ended_at = now_utc
        db.info.setdefault("revoked_websocket_sessions", set()).add(
            (target_tenant_id, f"support:{session_rec.operator}")
        )

    db.add(
        SuperAdminAuditLog(
            restaurante_id=target_tenant_id,
            actor=operator,
            action="SUPERADMIN_SUPPORT_SESSION_END",
            reason=clean_reason,
            after_data={
                "session_id": session_id,
                "ended_by": "operator_banner",
                "ended_at": now_utc.isoformat(),
            },
        )
    )
    db.commit()

    logger.info(
        "Sessão de suporte %s encerrada pelo próprio operador %s no restaurante %s",
        session_id,
        operator,
        target_tenant_id,
    )

    return {"message": "Sessão de suporte encerrada com sucesso.", "session_id": session_id}


@router.get("/{tenant_id}/feedbacks")
def list_tenant_support_feedbacks(
    tenant_id: str,
    limit: int = Query(default=20, ge=1, le=50),
    admin: dict = Depends(require_super_admin_permission("support:read")),
):
    """Lista chamados recentes de Ajuda e feedback de um restaurante (somente leitura)."""
    _ = admin
    target_tenant_id = _parse_tenant_id(tenant_id)
    with SessionLocal() as db:
        with tenant_session_scope(db, target_tenant_id):
            rows = (
                db.query(CustomerSupportFeedback)
                .filter(CustomerSupportFeedback.restaurante_id == target_tenant_id)
                .order_by(CustomerSupportFeedback.created_at.desc())
                .limit(limit)
                .all()
            )
            items = [
                {
                    "id": str(row.id),
                    "kind": str(row.kind),
                    "message": str(row.message),
                    "pagePath": row.page_path,
                    "reporterName": row.reporter_name,
                    "reporterRole": row.reporter_role,
                    "status": str(row.status),
                    "context": dict(row.context_metadata) if isinstance(row.context_metadata, dict) else {},
                    "createdAt": row.created_at.isoformat() if row.created_at else None,
                }
                for row in rows
            ]
    return {"tenantId": str(target_tenant_id), "items": items}


class InvestigationAgentResultInput(BaseModel):
    executor_mode: Literal["codex-readonly", "simulated", "dry-run", "manual"]
    simulated: bool = False
    root_cause_hypothesis: str = Field(..., min_length=5, max_length=2000)
    confidence: Literal["high", "medium", "low"]
    affected_components: list[str] = Field(default_factory=list, max_length=15)
    requires_human_approval: bool = True
    recommended_actions: list[str] = Field(default_factory=list, max_length=10)
    safe_customer_guidance_go_id: Optional[str] = Field(None, max_length=64)
    summary: Optional[str] = Field(None, max_length=2000)
    next_status: Literal["completed", "failed"] = "completed"

    model_config = ConfigDict(extra="forbid")


@router.get("/investigations")
def list_support_investigations(
    tenant_id: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    severity: Optional[str] = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
    admin: dict = Depends(require_super_admin_permission("support:read")),
):
    """Lista investigações de suporte duráveis para triagem do fundador e agentes."""
    _ = admin
    with SessionLocal() as db:
        if tenant_id is not None:
            target_tid = _parse_tenant_id(tenant_id)
            with tenant_session_scope(db, target_tid):
                q = db.query(SupportInvestigation).filter(
                    SupportInvestigation.restaurante_id == target_tid
                )
                if status_filter:
                    q = q.filter(SupportInvestigation.status == status_filter.strip().lower())
                if severity:
                    q = q.filter(SupportInvestigation.severity == severity.strip().lower())
                rows = q.order_by(SupportInvestigation.last_seen_at.desc()).limit(limit).all()
                return {"items": [build_investigation_triage_bundle(r) for r in rows]}

        q = db.query(SupportInvestigation)
        if status_filter:
            q = q.filter(SupportInvestigation.status == status_filter.strip().lower())
        if severity:
            q = q.filter(SupportInvestigation.severity == severity.strip().lower())
        rows = q.order_by(SupportInvestigation.last_seen_at.desc()).limit(limit).all()
        return {"items": [build_investigation_triage_bundle(r) for r in rows]}


@router.get("/investigations/{investigation_id}")
def get_support_investigation_bundle(
    investigation_id: str,
    admin: dict = Depends(require_super_admin_permission("support:read")),
):
    """Retorna o pacote estruturado da investigação para ops:triage e agentes."""
    _ = admin
    with SessionLocal() as db:
        inv = db.get(SupportInvestigation, investigation_id.strip())
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Investigação não encontrada.",
            )
        return build_investigation_triage_bundle(inv)


@router.post("/investigations/{investigation_id}/result")
def submit_support_investigation_result(
    investigation_id: str,
    payload: InvestigationAgentResultInput,
    admin: dict = Depends(require_super_admin_permission("support:manage")),
):
    """Registra resultado estruturado de um executor de agente com limite de tentativas."""
    _ = admin
    with SessionLocal() as db:
        inv = db.get(SupportInvestigation, investigation_id.strip())
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Investigação não encontrada.",
            )
        result_dict: dict[str, Any] = payload.model_dump(exclude={"next_status"})
        updated = record_investigation_agent_result(
            db,
            inv,
            result_payload=result_dict,
            next_status=payload.next_status,
        )
        db.commit()
        return build_investigation_triage_bundle(updated)


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


@router.get("/restaurantes/{tenant_id}/context")
def get_restaurant_support_context(
    tenant_id: str,
    admin: dict = Depends(require_super_admin_permission("support:read")),
):
    """Diagnóstico contextual consolidado do restaurante (zero PII)."""
    _ = admin
    target_tenant_id = _parse_tenant_id(tenant_id)
    now = datetime.datetime.now(datetime.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, target_tenant_id):
            rest = (
                db.query(Restaurante)
                .filter(Restaurante.id == target_tenant_id)
                .one_or_none()
            )
            if rest is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Estabelecimento não localizado.",
                )

            incidents = _diagnose_tenant_incidents(db, tenant_id=target_tenant_id)
            self_diagnosis: dict[str, Any] | None = None
            try:
                self_diagnosis = build_tenant_self_diagnosis(
                    db,
                    current_user=SimpleNamespace(
                        id=0,
                        restaurante_id=target_tenant_id,
                        role="admin",
                        cargo="admin",
                        is_support_mode=False,
                    ),
                )
            except Exception:
                logger.exception("SUPPORT CONTEXT self-diagnosis unavailable tenant=%s", target_tenant_id)

            onboarding_status: dict[str, Any] | None = None
            try:
                from .onboarding import _build_onboarding_status

                onboarding_status = _build_onboarding_status(
                    db,
                    current_user=SimpleNamespace(is_support_mode=False),
                )
            except Exception:
                logger.exception("SUPPORT CONTEXT onboarding unavailable tenant=%s", target_tenant_id)

            failed_print_jobs = (
                db.query(PrintJob)
                .filter(
                    PrintJob.restaurante_id == target_tenant_id,
                    PrintJob.status == "failed",
                )
                .order_by(PrintJob.created_at.desc())
                .limit(10)
                .all()
            )
            failed_outbox = (
                db.query(IntegrationOutbox)
                .filter(
                    IntegrationOutbox.restaurante_id == target_tenant_id,
                    IntegrationOutbox.status.in_(["failed", "dead_letter"]),
                )
                .order_by(IntegrationOutbox.created_at.desc())
                .limit(10)
                .all()
            )
            failed_webhooks = (
                db.query(OnlinePaymentWebhookEvent)
                .filter(
                    OnlinePaymentWebhookEvent.restaurante_id == target_tenant_id,
                    OnlinePaymentWebhookEvent.status == "failed",
                )
                .order_by(OnlinePaymentWebhookEvent.received_at.desc())
                .limit(10)
                .all()
            )

            # Dispositivos vinculados (ManagedDevice com fallback para PrintAgentToken).
            devices_summary: list[dict[str, Any]] = []
            bind = db.get_bind()
            if bind is not None and sa_inspect(bind).has_table("managed_devices"):
                from ..central_control_models import ManagedDevice

                dev_rows = (
                    db.query(ManagedDevice)
                    .filter(ManagedDevice.restaurante_id == target_tenant_id)
                    .order_by(ManagedDevice.is_primary.desc(), ManagedDevice.updated_at.desc())
                    .all()
                )
                for dev in dev_rows:
                    last_seen = _as_utc(dev.last_seen_at)
                    online = (
                        str(dev.link_state) != "revoked"
                        and last_seen is not None
                        and (now - last_seen).total_seconds() <= 90
                    )
                    devices_summary.append(
                        {
                            "id": str(dev.id),
                            "device_uid": str(dev.device_uid),
                            "friendly_name": str(dev.friendly_name),
                            "device_type": str(dev.device_type),
                            "os_family": str(dev.os_family),
                            "app_version": dev.app_version,
                            "protocol_version": int(dev.protocol_version or 1),
                            "link_state": str(dev.link_state),
                            "observed_state": str(dev.observed_state),
                            "online": online,
                            "working": str(dev.observed_state) == "working" and str(dev.link_state) == "active",
                            "is_primary": bool(dev.is_primary),
                            "last_seen_at": last_seen.isoformat() if last_seen else None,
                        }
                    )
            else:
                agent_rows = (
                    db.query(PrintAgentToken)
                    .filter(PrintAgentToken.restaurante_id == target_tenant_id)
                    .order_by(PrintAgentToken.created_at.desc())
                    .all()
                )
                for ag in agent_rows:
                    last_seen = _as_utc(ag.last_seen_at)
                    online = bool(ag.ativo) and last_seen is not None and (now - last_seen).total_seconds() <= 90
                    devices_summary.append(
                        {
                            "id": str(ag.id),
                            "device_uid": str(ag.agent_id),
                            "friendly_name": str(ag.agent_id),
                            "device_type": "print_agent_pc",
                            "os_family": "unknown",
                            "app_version": None,
                            "protocol_version": 1,
                            "link_state": "active" if ag.ativo else "revoked",
                            "observed_state": "working" if online else "offline",
                            "online": online,
                            "working": online,
                            "is_primary": bool(getattr(ag, "is_primary", False)),
                            "last_seen_at": last_seen.isoformat() if last_seen else None,
                        }
                    )

            recent_audits = (
                db.query(SuperAdminAuditLog)
                .filter(SuperAdminAuditLog.restaurante_id == target_tenant_id)
                .order_by(SuperAdminAuditLog.id.desc())
                .limit(15)
                .all()
            )
            recent_feedbacks = (
                db.query(CustomerSupportFeedback)
                .filter(CustomerSupportFeedback.restaurante_id == target_tenant_id)
                .order_by(CustomerSupportFeedback.created_at.desc())
                .limit(10)
                .all()
            )

            hypotheses: list[dict[str, Any]] = []
            applicable_playbooks: list[dict[str, Any]] = []
            seen_pb: set[str] = set()
            for inc in incidents:
                if inc.hypothesis:
                    hypotheses.append(
                        {
                            "incident_id": inc.id,
                            "source": inc.source.value,
                            "severity": inc.severity.value,
                            "hypothesis": inc.hypothesis,
                            "verification_hint": inc.recovery_evidence_hint,
                        }
                    )
                if inc.playbook_key and inc.playbook_key not in seen_pb and inc.playbook_key in PLAYBOOK_CATALOG:
                    seen_pb.add(inc.playbook_key)
                    applicable_playbooks.append(PLAYBOOK_CATALOG[inc.playbook_key])

            affected_channels = sorted({inc.source.value for inc in incidents})
            if self_diagnosis:
                for issue in self_diagnosis.get("issues") or []:
                    code = str(issue.get("code") or "")
                    if code:
                        affected_channels.append(code.lower())

            return {
                "checked_at": now.isoformat(),
                "tenant": {
                    "id": target_tenant_id,
                    "name": str(rest.nome or f"Restaurante #{target_tenant_id}"),
                    "slug": rest.slug,
                    "plan": rest.plano,
                    "saas_status": rest.saas_status,
                },
                "stage": {
                    "onboarding_stage": onboarding_status.get("onboarding", {}).get("stage") if onboarding_status else None,
                    "release_state": onboarding_status.get("onboarding", {}).get("releaseState") if onboarding_status else None,
                    "readiness_blockers": onboarding_status.get("readiness", {}).get("blockers", []) if onboarding_status else [],
                    "operation_modes": onboarding_status.get("operations", {}).get("orderTypes", []) if onboarding_status else [],
                    "affected_channels": sorted(set(affected_channels)),
                },
                "current_problems": [inc.model_dump() for inc in incidents],
                "self_diagnosis": self_diagnosis,
                "recent_failures": {
                    "print_jobs": [
                        {
                            "id": str(pj.id),
                            "document_type": pj.document_type,
                            "destination": pj.destination,
                            "last_error": sanitize_text(pj.last_error or ""),
                            "created_at": _as_utc(pj.created_at).isoformat() if pj.created_at else None,
                        }
                        for pj in failed_print_jobs
                    ],
                    "outbox": [
                        {
                            "id": str(ev.id),
                            "event_name": ev.event_name,
                            "status": ev.status,
                            "last_error": sanitize_text(ev.last_error or ""),
                            "created_at": _as_utc(ev.created_at).isoformat() if ev.created_at else None,
                        }
                        for ev in failed_outbox
                    ],
                    "webhooks": [
                        {
                            "id": str(wh.id),
                            "provider": wh.provider,
                            "external_payment_id": wh.external_payment_id,
                            "last_error": sanitize_text(wh.last_error or ""),
                            "received_at": _as_utc(wh.received_at).isoformat() if wh.received_at else None,
                        }
                        for wh in failed_webhooks
                    ],
                },
                "devices": devices_summary,
                "recent_events": [
                    {
                        "type": "audit",
                        "action": a.action,
                        "actor": a.actor,
                        "reason": sanitize_text(a.reason or ""),
                        "created_at": _as_utc(a.created_at).isoformat() if hasattr(a, "created_at") and a.created_at else None,
                    }
                    for a in recent_audits
                ] + [
                    {
                        "type": "customer_feedback",
                        "id": str(fb.id),
                        "kind": str(fb.kind),
                        "status": str(fb.status),
                        "page_path": fb.page_path,
                        "message": sanitize_text(str(fb.message or ""))[:240],
                        "created_at": _as_utc(fb.created_at).isoformat() if fb.created_at else None,
                    }
                    for fb in recent_feedbacks
                ],
                "hypotheses": hypotheses,
                "applicable_playbooks": applicable_playbooks,
                "verification_hints": sorted(
                    {inc.recovery_evidence_hint for inc in incidents if inc.recovery_evidence_hint}
                ),
                "links": {
                    "search": "/super-admin/search",
                    "ir_base": "/ir/",
                    "suggested_ir_targets": [
                        f"/ir/{t}"
                        for t in (
                            "config_impressao",
                            "online_pedidos",
                            "online_entrega",
                            "online_pagamentos",
                            "caixa_turno_atual",
                            "config_implantacao",
                        )
                        if t in CANONICAL_SUPPORT_IR_TARGETS
                    ],
                },
            }
