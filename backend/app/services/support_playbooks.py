"""Playbooks operacionais fechados, agrupamento e ciclo ack/resolve de incidentes."""
from __future__ import annotations

import datetime
import re
import uuid
from typing import Any

from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from ..central_control_models import ManagedDevice, SuperAdminIncidentState
from ..integrations.sanitizer import sanitize_payload, sanitize_text
from ..models import PrintAgentToken, PrintJob, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription
from ..support_models import SupportSession
from .incident_service import (
    SEVERITY_ORDER,
    IncidentItem,
    IncidentSeverity,
    execute_incident_action,
)
from .outbox.dispatcher import recover_stale_outbox_claims
from .remote_command_engine import (
    RemoteCommandError,
    issue_command,
    revoke_device_access,
    serialize_command,
)

_SAFE_TARGET_RE = re.compile(r"^[a-z0-9][a-z0-9_]{1,63}$")

CANONICAL_SUPPORT_IR_TARGETS = frozenset(
    {
        "online_pedidos",
        "online_entrega",
        "online_pagamentos",
        "online_cardapio",
        "config_impressao",
        "config_mesas",
        "config_implantacao",
        "config_horarios",
        "config_perfil",
        "caixa_turno_atual",
        "caixa_kanban",
        "caixa_historico",
        "cardapio_produtos",
        "cardapio_categorias",
        "cardapio_complementos",
        "equipe_usuarios",
        "assinatura_meu_plano",
        "assinatura_contrato_documentos",
        "vendas_cozinha",
    }
)

PLAYBOOK_CATALOG: dict[str, dict[str, Any]] = {
    "deactivate_stale_agents": {
        "key": "deactivate_stale_agents",
        "title": "Desativar agentes legados obsoletos (>7 dias)",
        "description": (
            "Marca tokens não primários sem heartbeat há mais de 7 dias como ativo=false, "
            "preservando integralmente o histórico de impressão."
        ),
        "requires_confirm_impact": False,
        "verification_hint": "Conferir ausência de alertas fantasmas em /incidents/grouped e preservação dos PrintJobs.",
    },
    "retry_failed_print_jobs": {
        "key": "retry_failed_print_jobs",
        "title": "Reenfileirar PrintJobs com falha",
        "description": "Retorna jobs falhos ou presos para status pending preservando idempotência.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar claim e transição para printed pelo agente ativo.",
    },
    "reclaim_stale_outbox": {
        "key": "reclaim_stale_outbox",
        "title": "Liberar claims stale do Outbox",
        "description": "Desbloqueia eventos presos em processing e agenda reenvio imediato.",
        "requires_confirm_impact": False,
        "verification_hint": "Conferir drenagem da fila outbox do restaurante.",
    },
    "sync_device_config": {
        "key": "sync_device_config",
        "title": "Sincronizar configuração desejada no dispositivo",
        "description": "Emite comando tipado sync_config ao dispositivo gerenciado alvo.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar applied_config_rev == desired_config_rev após poll do agente.",
    },
    "request_device_diagnostics": {
        "key": "request_device_diagnostics",
        "title": "Solicitar diagnóstico do dispositivo",
        "description": "Emite comando tipado request_diagnostics para coletar hardware/spooler/rede.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar diagnostics_json atualizado e last_working_at recente.",
    },
    "revoke_replaced_device": {
        "key": "revoke_replaced_device",
        "title": "Revogar acesso de dispositivo substituído",
        "description": "Revoga link_state e token PrintAgent no servidor para máquina substituída.",
        "requires_confirm_impact": True,
        "verification_hint": "Confirmar link_state='revoked' e PrintAgentToken.ativo=false.",
    },
    "reconcile_subscription_status": {
        "key": "reconcile_subscription_status",
        "title": "Reconciliar status da assinatura SaaS",
        "description": "Inspeciona assinatura e faturas Asaas/MP sem forjar pagamento.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar estado real da assinatura e eventuais faturas pendentes.",
    },
    "clear_stale_support_sessions": {
        "key": "clear_stale_support_sessions",
        "title": "Encerrar sessões de suporte expiradas",
        "description": "Marca sessões de suporte com expires_at vencido como expired.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar 0 sessões vencidas ainda marcadas como active.",
    },
    "verify_support_link": {
        "key": "verify_support_link",
        "title": "Validar deep-link canônico de suporte (/ir/<target>)",
        "description": "Verifica sintaxe, catálogo canônico e destino de navegação do suporte.",
        "requires_confirm_impact": False,
        "verification_hint": "Confirmar caminho /ir/<target> resolvido e válido para o restaurante.",
    },
}


class PlaybookExecutionError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int = 400, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


def _utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _ensure_incident_states_table(db: Session) -> None:
    bind = db.get_bind()
    if bind is not None and not sa_inspect(bind).has_table("super_admin_incident_states"):
        SuperAdminIncidentState.__table__.create(bind, checkfirst=True)


def group_incidents(
    incidents: list[IncidentItem],
    *,
    include_resolved: bool = True,
    include_stale_legacy: bool = True,
) -> dict[str, Any]:
    """Agrupa incidentes por causa raiz/group_key separando alertas fantasmas legados."""
    buckets: dict[tuple[int, str], list[IncidentItem]] = {}
    for inc in incidents:
        is_stale_legacy = inc.action_type == "deactivate_stale_agents"
        if not include_stale_legacy and is_stale_legacy:
            continue
        if not include_resolved and inc.state == "resolved":
            continue
        gkey = inc.group_key or inc.id
        buckets.setdefault((inc.tenant_id, gkey), []).append(inc)

    groups: list[dict[str, Any]] = []
    stale_legacy_count = 0
    active_critical_count = 0

    for (tenant_id, gkey), members in buckets.items():
        members_sorted = sorted(
            members,
            key=lambda item: (SEVERITY_ORDER.get(item.severity, 99), item.detected_at),
        )
        lead = members_sorted[0]
        is_stale_legacy = all(m.action_type == "deactivate_stale_agents" for m in members_sorted)
        if is_stale_legacy:
            stale_legacy_count += len(members_sorted)
        elif lead.state != "resolved" and lead.severity in {IncidentSeverity.CRITICAL, IncidentSeverity.HIGH}:
            active_critical_count += len(members_sorted)

        states = {m.state for m in members_sorted}
        if states == {"resolved"}:
            group_state = "resolved"
        elif "open" not in states and "acknowledged" in states:
            group_state = "acknowledged"
        else:
            group_state = "open"

        playbook_key = lead.playbook_key
        groups.append(
            {
                "group_key": gkey,
                "tenant_id": tenant_id,
                "tenant_name": lead.tenant_name,
                "source": lead.source.value,
                "severity": lead.severity.value,
                "state": group_state,
                "stale_legacy": is_stale_legacy,
                "count": len(members_sorted),
                "title": lead.title if len(members_sorted) == 1 else f"{lead.title} (+{len(members_sorted) - 1})",
                "hypothesis": lead.hypothesis or lead.detail,
                "recommended_action": lead.recommended_action,
                "recovery_evidence_hint": lead.recovery_evidence_hint,
                "playbook_key": playbook_key,
                "playbook": PLAYBOOK_CATALOG.get(playbook_key) if playbook_key else None,
                "primary_incident_id": lead.id,
                "acknowledged_by": lead.acknowledged_by,
                "acknowledged_at": lead.acknowledged_at,
                "resolved_by": lead.resolved_by,
                "resolved_at": lead.resolved_at,
                "resolution_evidence": lead.resolution_evidence,
                "items": [item.model_dump() for item in members_sorted],
            }
        )

    groups.sort(
        key=lambda grp: (
            1 if grp["state"] == "resolved" else 0,
            1 if grp["stale_legacy"] else 0,
            SEVERITY_ORDER.get(IncidentSeverity(grp["severity"]), 99),
            grp["tenant_id"],
        )
    )
    return {
        "total_groups": len(groups),
        "total_incidents": sum(g["count"] for g in groups),
        "active_critical_count": active_critical_count,
        "stale_legacy_count": stale_legacy_count,
        "groups": groups,
    }


def acknowledge_incident(
    db: Session,
    *,
    tenant_id: int,
    incident_key: str,
    group_key: str | None = None,
    actor: str,
    notes: str | None = None,
) -> dict[str, Any]:
    """Reconhece incidente sem marcá-lo como resolvido."""
    _ensure_incident_states_table(db)
    now = _utc_now()
    clean_key = incident_key.strip()[:192]
    clean_group = (group_key or clean_key).strip()[:128]
    clean_notes = sanitize_text(notes.strip()) if notes else None

    row = (
        db.query(SuperAdminIncidentState)
        .filter(
            SuperAdminIncidentState.restaurante_id == tenant_id,
            SuperAdminIncidentState.incident_key == clean_key,
        )
        .one_or_none()
    )
    if row is None:
        row = SuperAdminIncidentState(
            id=str(uuid.uuid4()),
            restaurante_id=tenant_id,
            incident_key=clean_key,
            group_key=clean_group,
            state="acknowledged",
            acknowledged_by=actor[:128],
            acknowledged_at=now,
            notes=clean_notes,
            updated_at=now,
        )
        db.add(row)
    else:
        if row.state != "resolved":
            row.state = "acknowledged"
        row.acknowledged_by = row.acknowledged_by or actor[:128]
        row.acknowledged_at = row.acknowledged_at or now
        if clean_notes:
            row.notes = clean_notes
        row.updated_at = now

    db.add(
        SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=actor,
            action="SUPERADMIN_INCIDENT_ACKNOWLEDGED",
            reason=clean_notes or f"Incidente '{clean_key}' reconhecido para triagem",
            after_data={"incident_key": clean_key, "group_key": clean_group, "state": row.state},
        )
    )
    db.commit()
    return {
        "tenant_id": tenant_id,
        "incident_key": clean_key,
        "group_key": row.group_key,
        "state": row.state,
        "acknowledged_by": row.acknowledged_by,
        "acknowledged_at": _as_utc(row.acknowledged_at).isoformat() if row.acknowledged_at else None,
        "notes": row.notes,
    }


def resolve_incident(
    db: Session,
    *,
    tenant_id: int,
    incident_key: str,
    group_key: str | None = None,
    actor: str,
    evidence: str,
    notes: str | None = None,
) -> dict[str, Any]:
    """Resolve incidente exigindo evidência não vazia (>= 10 caracteres) e auditoria."""
    clean_evidence = sanitize_text((evidence or "").strip())
    if len(clean_evidence) < 10:
        raise PlaybookExecutionError(
            "evidence_required",
            "Evidência de verificação obrigatória (mínimo 10 caracteres úteis).",
            status_code=422,
        )

    _ensure_incident_states_table(db)
    now = _utc_now()
    clean_key = incident_key.strip()[:192]
    clean_group = (group_key or clean_key).strip()[:128]
    clean_notes = sanitize_text(notes.strip()) if notes else None

    row = (
        db.query(SuperAdminIncidentState)
        .filter(
            SuperAdminIncidentState.restaurante_id == tenant_id,
            SuperAdminIncidentState.incident_key == clean_key,
        )
        .one_or_none()
    )
    if row is None:
        row = SuperAdminIncidentState(
            id=str(uuid.uuid4()),
            restaurante_id=tenant_id,
            incident_key=clean_key,
            group_key=clean_group,
            state="resolved",
            acknowledged_by=actor[:128],
            acknowledged_at=now,
            resolved_by=actor[:128],
            resolved_at=now,
            resolution_evidence=clean_evidence,
            notes=clean_notes,
            updated_at=now,
        )
        db.add(row)
    else:
        row.state = "resolved"
        row.acknowledged_by = row.acknowledged_by or actor[:128]
        row.acknowledged_at = row.acknowledged_at or now
        row.resolved_by = actor[:128]
        row.resolved_at = now
        row.resolution_evidence = clean_evidence
        if clean_notes:
            row.notes = clean_notes
        row.updated_at = now

    db.add(
        SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=actor,
            action="SUPERADMIN_INCIDENT_RESOLVED",
            reason=clean_evidence,
            after_data={
                "incident_key": clean_key,
                "group_key": clean_group,
                "state": "resolved",
                "resolution_evidence": clean_evidence,
            },
        )
    )
    db.commit()
    return {
        "tenant_id": tenant_id,
        "incident_key": clean_key,
        "group_key": row.group_key,
        "state": "resolved",
        "resolved_by": row.resolved_by,
        "resolved_at": now.isoformat(),
        "resolution_evidence": row.resolution_evidence,
    }


def execute_support_playbook(
    db: Session,
    *,
    tenant_id: int,
    playbook_key: str,
    actor: str,
    actor_role: str = "founder",
    reason: str,
    target_id: str | None = None,
    params: dict[str, Any] | None = None,
    confirm_impact: bool = False,
) -> dict[str, Any]:
    """Executa um playbook fechado do catálogo oficial com auditoria e evidência."""
    if playbook_key not in PLAYBOOK_CATALOG:
        raise PlaybookExecutionError(
            "unknown_playbook",
            f"Playbook '{playbook_key}' não pertence ao catálogo fechado.",
            status_code=422,
        )

    restaurante = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
    if restaurante is None:
        raise PlaybookExecutionError("tenant_not_found", f"Restaurante #{tenant_id} não encontrado.", status_code=404)

    clean_reason = sanitize_text(reason.strip())
    if len(clean_reason) < 3:
        raise PlaybookExecutionError("invalid_reason", "Motivo obrigatório (mínimo 3 caracteres).", status_code=422)

    opts = dict(params or {})
    now = _utc_now()

    if playbook_key == "deactivate_stale_agents":
        result = execute_incident_action(
            db,
            tenant_id=tenant_id,
            action_type="deactivate_stale_agents",
            target_id=target_id or "all",
            reason=clean_reason,
            operator=actor,
        )
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": result["message"],
            "changes": result,
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key == "retry_failed_print_jobs":
        jobs_query = db.query(PrintJob).filter(
            PrintJob.restaurante_id == tenant_id,
            PrintJob.status == "failed",
        )
        if target_id:
            jobs_query = jobs_query.filter(PrintJob.id == target_id)
        jobs = jobs_query.order_by(PrintJob.created_at.desc()).limit(25).all()
        retried_ids: list[str] = []
        for job in jobs:
            job.status = "pending"
            job.attempts = 0
            job.agent_id = None
            job.printer_name = None
            job.claimed_at = None
            job.printed_at = None
            job.last_error = None
            retried_ids.append(str(job.id))
        db.add(
            SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=actor,
                action="SUPERADMIN_PLAYBOOK_RETRY_PRINT_JOBS",
                reason=clean_reason,
                after_data={"retried_job_ids": retried_ids, "count": len(retried_ids)},
            )
        )
        db.commit()
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": f"{len(retried_ids)} job(s) de impressão reenfileirado(s).",
            "changes": {"retried_job_ids": retried_ids, "retried_count": len(retried_ids)},
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key == "reclaim_stale_outbox":
        recovered = recover_stale_outbox_claims(db, stale_timeout_seconds=60, restaurant_id=tenant_id)
        db.add(
            SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=actor,
                action="SUPERADMIN_PLAYBOOK_RECLAIM_OUTBOX",
                reason=clean_reason,
                after_data={"recovered_count": recovered},
            )
        )
        db.commit()
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": f"{recovered} evento(s) stale do outbox liberado(s).",
            "changes": {"recovered_count": recovered},
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key in {"sync_device_config", "request_device_diagnostics"}:
        device_id = target_id
        if not device_id:
            dev = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == tenant_id,
                    ManagedDevice.link_state.in_(["paired", "active"]),
                )
                .order_by(ManagedDevice.is_primary.desc(), ManagedDevice.updated_at.desc())
                .first()
            )
            if dev is None:
                raise PlaybookExecutionError(
                    "device_not_found",
                    "Nenhum dispositivo ativo vinculado encontrado para este restaurante.",
                    status_code=404,
                )
            device_id = str(dev.id)

        cmd_type = "sync_config" if playbook_key == "sync_device_config" else "request_diagnostics"
        try:
            cmd, replayed = issue_command(
                db,
                restaurante_id=tenant_id,
                device_id=device_id,
                command_type=cmd_type,
                params=opts,
                actor_username=actor,
                actor_role=actor_role,
                audit_reason=clean_reason,
            )
            db.commit()
        except RemoteCommandError as exc:
            db.rollback()
            raise PlaybookExecutionError(exc.code, exc.message, status_code=exc.status_code, details=exc.details) from exc
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": f"Comando '{cmd_type}' emitido para dispositivo '{device_id}'.",
            "changes": {"idempotent_replay": replayed, "command": serialize_command(cmd)},
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key == "revoke_replaced_device":
        if not target_id:
            raise PlaybookExecutionError("target_required", "Informe target_id do dispositivo a revogar.", status_code=422)
        if not confirm_impact:
            raise PlaybookExecutionError(
                "impact_confirmation_required",
                "Playbook 'revoke_replaced_device' exige confirm_impact=true.",
                status_code=409,
            )
        try:
            res = revoke_device_access(
                db,
                restaurante_id=tenant_id,
                device_id=target_id,
                actor_username=actor,
                reason=clean_reason,
            )
            db.commit()
        except RemoteCommandError as exc:
            db.rollback()
            raise PlaybookExecutionError(exc.code, exc.message, status_code=exc.status_code) from exc
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": f"Dispositivo '{target_id}' revogado no servidor.",
            "changes": res,
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key == "reconcile_subscription_status":
        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == tenant_id)
            .one_or_none()
        )
        summary_data = {
            "has_subscription": sub is not None,
            "subscription_status": sub.status if sub else None,
            "payment_method_type": sub.payment_method_type if sub else None,
            "billing_cycle": sub.billing_cycle if sub else None,
            "trial_started_at": _as_utc(sub.trial_started_at).isoformat() if (sub and sub.trial_started_at) else None,
            "trial_ends_at": _as_utc(sub.trial_ends_at).isoformat() if (sub and sub.trial_ends_at) else None,
            "tenant_saas_status": restaurante.saas_status,
        }
        db.add(
            SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=actor,
                action="SUPERADMIN_PLAYBOOK_RECONCILE_SUBSCRIPTION",
                reason=clean_reason,
                after_data=summary_data,
            )
        )
        db.commit()
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": "Diagnóstico/conciliação de assinatura SaaS registrado sem mutação financeira artificial.",
            "changes": summary_data,
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    if playbook_key == "clear_stale_support_sessions":
        active_sessions = (
            db.query(SupportSession)
            .filter(
                SupportSession.restaurante_id == tenant_id,
                SupportSession.status == "active",
            )
            .all()
        )
        expired_ids: list[str] = []
        for sess in active_sessions:
            exp = _as_utc(sess.expires_at)
            if exp is not None and exp <= now:
                sess.status = "expired"
                expired_ids.append(str(sess.id))
        db.add(
            SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=actor,
                action="SUPERADMIN_PLAYBOOK_CLEAR_STALE_SUPPORT_SESSIONS",
                reason=clean_reason,
                after_data={"expired_session_ids": expired_ids, "count": len(expired_ids)},
            )
        )
        db.commit()
        return {
            "success": True,
            "playbook_key": playbook_key,
            "tenant_id": tenant_id,
            "summary": f"{len(expired_ids)} sessão(ões) de suporte vencida(s) encerrada(s).",
            "changes": {"expired_session_ids": expired_ids, "expired_count": len(expired_ids)},
            "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
        }

    # verify_support_link
    raw_target = str(target_id or opts.get("target") or "").strip().lower()
    if raw_target.startswith("/ir/"):
        raw_target = raw_target[4:]
    if not _SAFE_TARGET_RE.fullmatch(raw_target) or raw_target not in CANONICAL_SUPPORT_IR_TARGETS:
        raise PlaybookExecutionError(
            "invalid_support_link_target",
            f"Destino de suporte '{raw_target}' não pertence ao catálogo canônico /ir/<target>.",
            status_code=422,
            details={"allowed_targets": sorted(CANONICAL_SUPPORT_IR_TARGETS)},
        )
    link_path = f"/ir/{raw_target}"
    db.add(
        SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=actor,
            action="SUPERADMIN_PLAYBOOK_VERIFY_SUPPORT_LINK",
            reason=clean_reason,
            after_data={"target": raw_target, "ir_path": link_path, "valid": True},
        )
    )
    db.commit()
    return {
        "success": True,
        "playbook_key": playbook_key,
        "tenant_id": tenant_id,
        "summary": f"Link canônico '{link_path}' verificado para o restaurante #{tenant_id}.",
        "changes": sanitize_payload({"target": raw_target, "ir_path": link_path, "valid": True}),
        "verification_evidence": PLAYBOOK_CATALOG[playbook_key]["verification_hint"],
    }
