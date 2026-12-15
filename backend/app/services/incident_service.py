import datetime
import logging
from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel
from sqlalchemy import and_, case, inspect as sa_inspect, literal, or_
from sqlalchemy.orm import Session

from ..application.printing.diagnostics import TARGETED_TEST_PRINT_SOURCE_TYPES
from ..application.printing.failure_lifecycle import actionable_print_failure, print_retry_cutoff
from ..database import tenant_session_scope
from ..models import (
    IntegrationOutbox,
    OnlinePaymentIntent,
    OnlinePaymentWebhookEvent,
    PrintAgentToken,
    PrintJob,
    RestaurantPaymentAccount,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from ..super_admin_finance_models import SaaSBillingWebhookEvent
from .outbox.dispatcher import recover_stale_outbox_claims

logger = logging.getLogger("koma.services.incident_service")


class IncidentSeverity(str, Enum):
    CRITICAL = "critical"
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"
    INFO = "info"


class IncidentSource(str, Enum):
    OUTBOX = "outbox"
    MERCADO_PAGO = "mercado_pago"
    ASAAS_SAAS = "asaas_saas"
    IMPRESSAO = "impressao"
    ACESSO = "acesso"
    TENANT = "tenant"


class IncidentItem(BaseModel):
    id: str
    tenant_id: int
    tenant_name: str
    source: IncidentSource
    severity: IncidentSeverity
    title: str
    detail: str
    evidence: Dict[str, Any]
    detected_at: str
    last_seen_at: Optional[str] = None
    recommended_action: str
    action_available: bool = False
    action_type: Optional[str] = None
    action_target_id: Optional[str] = None
    group_key: Optional[str] = None
    hypothesis: Optional[str] = None
    recovery_evidence_hint: Optional[str] = None
    playbook_key: Optional[str] = None
    state: str = "open"
    acknowledged_by: Optional[str] = None
    acknowledged_at: Optional[str] = None
    resolved_by: Optional[str] = None
    resolved_at: Optional[str] = None
    resolution_evidence: Optional[str] = None


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _load_incident_states(db: Session, tenant_id: int) -> Dict[str, Any]:
    bind = db.get_bind()
    if bind is None or not sa_inspect(bind).has_table("super_admin_incident_states"):
        return {}
    from ..central_control_models import SuperAdminIncidentState

    rows = (
        db.query(SuperAdminIncidentState)
        .filter(SuperAdminIncidentState.restaurante_id == tenant_id)
        .all()
    )
    return {str(row.incident_key): row for row in rows}


SEVERITY_ORDER = {
    IncidentSeverity.CRITICAL: 0,
    IncidentSeverity.HIGH: 1,
    IncidentSeverity.MEDIUM: 2,
    IncidentSeverity.LOW: 3,
    IncidentSeverity.INFO: 4,
}


def diagnose_all_incidents(
    db: Session,
    *,
    tenant_ids: List[int],
    filter_source: Optional[str] = None,
    filter_severity: Optional[str] = None,
) -> List[IncidentItem]:
    """Diagnostica incidentes por tenant sem desativar o isolamento RLS.

    Os IDs devem ser descobertos antes por ``koma_internal.list_public_restaurants``.
    Cada leitura é executada dentro do escopo do próprio restaurante, inclusive
    quando o chamador é um superadministrador cross-tenant.
    """
    incidents: List[IncidentItem] = []
    for tenant_id in tenant_ids:
        with tenant_session_scope(db, tenant_id):
            incidents.extend(
                _diagnose_tenant_incidents(
                    db,
                    tenant_id=tenant_id,
                    filter_source=filter_source,
                    filter_severity=filter_severity,
                )
            )

    incidents.sort(
        key=lambda inc: (SEVERITY_ORDER.get(inc.severity, 99), inc.detected_at),
        reverse=False,
    )
    return incidents



def _asaas_saas_incidents(db: Session, tenant_id: int) -> list[IncidentItem]:
    from ..central_control_models import SuperAdminIncidentState

    inbox = SaaSBillingWebhookEvent
    operational_state = SuperAdminIncidentState
    inbox_id_prefix = "saas_asaas_webhook_"
    # Some SQLite benches do not install billing metadata. Production provides it
    # via migrations; do not swallow an unavailable source there.
    inspector = sa_inspect(db.connection()) if db.get_bind().dialect.name == "sqlite" else None
    if inspector is not None and not inspector.has_table(inbox.__tablename__):
        return []

    candidates = db.query(inbox.id, inbox.processing_status, inbox.received_at).filter(
        inbox.restaurante_id == tenant_id,
        inbox.provider == "asaas",
        inbox.processing_status.in_(("failed", "disputed")),
    )
    if inspector is None or inspector.has_table(operational_state.__tablename__):
        # Resolve state in the existing tenant + incident unique index before
        # LIMIT: 50 recent closed incidents must not hide an older open one.
        candidates = candidates.outerjoin(
            operational_state,
            and_(
                operational_state.restaurante_id == tenant_id,
                operational_state.incident_key == literal(inbox_id_prefix) + inbox.id,
            ),
        ).order_by(case((operational_state.state == "resolved", 1), else_=0))
    rows = candidates.order_by(inbox.received_at.desc(), inbox.id.desc()).limit(50).all()
    return [
        IncidentItem(
            id=f"{inbox_id_prefix}{inbox_id}",
            tenant_id=tenant_id,
            tenant_name=f"Tenant #{tenant_id}",
            source=IncidentSource.ASAAS_SAAS,
            severity=IncidentSeverity.HIGH,
            title=(
                "Asaas: divergência em evento da assinatura"
                if status == "disputed"
                else "Asaas: falha ao processar evento da assinatura"
            ),
            detail="O estado foi registrado na fila de eventos de cobrança do KÔMA.",
            evidence={"inbox_id": inbox_id, "processing_status": status},
            detected_at=_as_utc(received_at).isoformat(),
            recommended_action="Conferir o evento no painel Asaas do KÔMA antes de registrar a resolução.",
            hypothesis="A fila de cobrança registrou uma falha ou divergência ainda não tratada nesta triagem.",
            recovery_evidence_hint="Registrar a evidência da conferência; resolver o incidente não altera a cobrança.",
        )
        for inbox_id, status, received_at in rows
    ]


def _diagnose_tenant_incidents(
    db: Session,
    *,
    tenant_id: int,
    filter_source: Optional[str] = None,
    filter_severity: Optional[str] = None,
) -> List[IncidentItem]:
    """Diagnostica fontes reais de um único tenant já vinculado à sessão.

    Nenhum dado é mockado ou inventado. Se o subsistema estiver sem anomalias,
    nenhum incidente será gerado para ele.
    """
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    incidents: List[IncidentItem] = []

    # Mapeamento de estabelecimentos
    tenants_query = db.query(Restaurante).filter(Restaurante.id == tenant_id)
    tenants_map = {r.id: r for r in tenants_query.all()}

    if not tenants_map:
        return []

    tenant_ids = list(tenants_map.keys())

    # 1. OUTBOX: Eventos com falha, dead-letter, claims stale ou represamento
    if not filter_source or filter_source == IncidentSource.OUTBOX.value:
        stale_cutoff = now_utc - datetime.timedelta(minutes=5)
        backlog_cutoff = now_utc - datetime.timedelta(minutes=15)

        outbox_events = (
            db.query(IntegrationOutbox)
            .filter(
                IntegrationOutbox.restaurante_id.in_(tenant_ids),
                or_(
                    IntegrationOutbox.status.in_(["failed", "dead_letter"]),
                    (
                        (IntegrationOutbox.status == "processing")
                        & or_(
                            IntegrationOutbox.locked_at.is_(None),
                            IntegrationOutbox.locked_at <= stale_cutoff,
                        )
                    ),
                    (
                        (IntegrationOutbox.status == "pending")
                        & (IntegrationOutbox.created_at <= backlog_cutoff)
                    ),
                ),
            )
            .order_by(IntegrationOutbox.created_at.desc())
            .limit(100)
            .all()
        )

        for ev in outbox_events:
            tenant = tenants_map.get(ev.restaurante_id)
            tenant_name = tenant.nome if tenant else f"Tenant #{ev.restaurante_id}"

            if ev.status in ("failed", "dead_letter"):
                is_critical = ev.attempts >= (ev.max_attempts or 5)
                sev = IncidentSeverity.CRITICAL if is_critical else IncidentSeverity.HIGH
                incidents.append(
                    IncidentItem(
                        id=f"outbox_failed_{ev.id}",
                        tenant_id=ev.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.OUTBOX,
                        severity=sev,
                        title=f"Outbox: evento {ev.status} ({ev.event_name})",
                        detail=f"Evento '{ev.event_name}' (agregado {ev.aggregate_type} #{ev.aggregate_id}) falhou após {ev.attempts} tentativas: {ev.last_error or 'Erro não detalhado'}.",
                        evidence={
                            "outbox_id": ev.id,
                            "event_id": ev.event_id,
                            "event_name": ev.event_name,
                            "aggregate_type": ev.aggregate_type,
                            "aggregate_id": ev.aggregate_id,
                            "attempts": ev.attempts,
                            "max_attempts": ev.max_attempts,
                            "last_error": ev.last_error,
                            "status": ev.status,
                            "response_status_code": ev.response_status_code,
                        },
                        detected_at=ev.created_at.isoformat() if ev.created_at else now_utc.isoformat(),
                        last_seen_at=ev.processed_at.isoformat() if ev.processed_at else None,
                        recommended_action="Reprocessar evento para restabelecer sincronização com integração externa.",
                        action_available=True,
                        action_type="reprocess_outbox_event",
                        action_target_id=ev.id,
                        group_key=f"outbox_failed:{ev.restaurante_id}:{ev.event_name}",
                        hypothesis="Falha temporária ou rejeição no webhook/integração externa ao entregar evento.",
                        recovery_evidence_hint="Confirmar status 'sent'/'processed' no outbox após reprocessamento.",
                        playbook_key="reclaim_stale_outbox",
                    )
                )
            elif ev.status == "processing":
                incidents.append(
                    IncidentItem(
                        id=f"outbox_stale_{ev.id}",
                        tenant_id=ev.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.OUTBOX,
                        severity=IncidentSeverity.MEDIUM,
                        title=f"Outbox: claim stale em '{ev.event_name}'",
                        detail=f"Evento bloqueado pelo worker '{ev.locked_by or 'desconhecido'}' há mais de 5 minutos sem conclusão.",
                        evidence={
                            "outbox_id": ev.id,
                            "event_id": ev.event_id,
                            "locked_by": ev.locked_by,
                            "locked_at": ev.locked_at.isoformat() if ev.locked_at else None,
                            "attempts": ev.attempts,
                        },
                        detected_at=ev.locked_at.isoformat() if ev.locked_at else now_utc.isoformat(),
                        recommended_action="Liberar claim stale para permitir nova tentativa de envio.",
                        action_available=True,
                        action_type="reclaim_outbox_stale",
                        action_target_id=str(ev.restaurante_id),
                        group_key=f"outbox_stale:{ev.restaurante_id}",
                        hypothesis="Worker de outbox reiniciou durante o processamento deixando lock expirado.",
                        recovery_evidence_hint="Confirmar fila sem eventos presos em 'processing' há > 5 minutos.",
                        playbook_key="reclaim_stale_outbox",
                    )
                )
            elif ev.status == "pending":
                incidents.append(
                    IncidentItem(
                        id=f"outbox_delayed_{ev.id}",
                        tenant_id=ev.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.OUTBOX,
                        severity=IncidentSeverity.LOW,
                        title=f"Outbox: evento pendente atrasado ({ev.event_name})",
                        detail=f"Evento gerado há mais de 15 minutos aguardando processamento do worker.",
                        evidence={
                            "outbox_id": ev.id,
                            "event_id": ev.event_id,
                            "created_at": ev.created_at.isoformat() if ev.created_at else None,
                            "next_retry_at": ev.next_retry_at.isoformat() if ev.next_retry_at else None,
                        },
                        detected_at=ev.created_at.isoformat() if ev.created_at else now_utc.isoformat(),
                        recommended_action="Reprocessar imediatamente o lote do outbox.",
                        action_available=True,
                        action_type="reprocess_outbox_event",
                        action_target_id=ev.id,
                        group_key=f"outbox_delayed:{ev.restaurante_id}",
                        hypothesis="Backlog ou backoff de retry no worker de notificações.",
                        recovery_evidence_hint="Verificar drenagem da fila pendente no outbox.",
                        playbook_key="reclaim_stale_outbox",
                    )
                )

    # 2. MERCADO PAGO / PAGAMENTOS ONLINE: Webhooks com falha e contas desconectadas
    if not filter_source or filter_source == IncidentSource.MERCADO_PAGO.value:
        failed_webhooks = (
            db.query(OnlinePaymentWebhookEvent)
            .filter(
                OnlinePaymentWebhookEvent.restaurante_id.in_(tenant_ids),
                OnlinePaymentWebhookEvent.status == "failed",
            )
            .order_by(OnlinePaymentWebhookEvent.received_at.desc())
            .limit(50)
            .all()
        )
        for wh in failed_webhooks:
            tenant = tenants_map.get(wh.restaurante_id)
            tenant_name = tenant.nome if tenant else f"Tenant #{wh.restaurante_id}"
            incidents.append(
                IncidentItem(
                    id=f"mp_webhook_failed_{wh.id}",
                    tenant_id=wh.restaurante_id,
                    tenant_name=tenant_name,
                    source=IncidentSource.MERCADO_PAGO,
                    severity=IncidentSeverity.HIGH,
                    title="Mercado Pago: falha ao processar notificação de webhook",
                    detail=f"Webhook para pagamento externo '{wh.external_payment_id}' falhou: {wh.last_error or 'Erro interno'}.",
                    evidence={
                        "webhook_id": wh.id,
                        "request_id": wh.request_id,
                        "external_payment_id": wh.external_payment_id,
                        "provider": wh.provider,
                        "received_at": wh.received_at.isoformat() if wh.received_at else None,
                        "last_error": wh.last_error,
                    },
                    detected_at=wh.received_at.isoformat() if wh.received_at else now_utc.isoformat(),
                    last_seen_at=wh.processed_at.isoformat() if wh.processed_at else None,
                    recommended_action="Reconciliar o pagamento correspondente com base no ID externo.",
                    action_available=False,
                    group_key=f"mp_webhook_failed:{wh.restaurante_id}",
                    hypothesis="Falha na validação HMAC ou payload divergente na notificação de pagamento online.",
                    recovery_evidence_hint="Verificar evento marcado como processado/pago após conciliação.",
                    playbook_key="reconcile_subscription_status",
                )
            )

        payment_accounts = (
            db.query(RestaurantPaymentAccount)
            .filter(
                RestaurantPaymentAccount.restaurante_id.in_(tenant_ids),
                RestaurantPaymentAccount.provider == "mercado_pago",
                RestaurantPaymentAccount.status.in_(["error", "disconnected"]),
            )
            .all()
        )
        for acc in payment_accounts:
            tenant = tenants_map.get(acc.restaurante_id)
            tenant_name = tenant.nome if tenant else f"Tenant #{acc.restaurante_id}"
            sev = IncidentSeverity.HIGH if acc.status == "error" else IncidentSeverity.MEDIUM
            incidents.append(
                IncidentItem(
                    id=f"mp_account_status_{acc.id}",
                    tenant_id=acc.restaurante_id,
                    tenant_name=tenant_name,
                    source=IncidentSource.MERCADO_PAGO,
                    severity=sev,
                    title=f"Mercado Pago: conta em estado '{acc.status}'",
                    detail=f"A conexão com o Mercado Pago para o restaurante '{tenant_name}' está '{acc.status}'. Pagamentos Pix online estão indisponíveis.",
                    evidence={
                        "account_id": acc.id,
                        "provider": acc.provider,
                        "status": acc.status,
                        "live_mode": acc.live_mode,
                        "updated_at": acc.updated_at.isoformat() if acc.updated_at else None,
                    },
                    detected_at=acc.updated_at.isoformat() if acc.updated_at else now_utc.isoformat(),
                    recommended_action="Solicitar reconexão OAuth da conta Mercado Pago nas configurações do caixa.",
                    action_available=False,
                    group_key=f"mp_account_disconnected:{acc.restaurante_id}",
                    hypothesis="Token OAuth da conta do restaurante expirou ou foi desconectado.",
                    recovery_evidence_hint="Confirmar conta Mercado Pago com status 'active' no painel de pagamentos.",
                    playbook_key="verify_support_link",
                )
            )

    # 3. IMPRESSÃO: PrintJobs com falha, retidos ou agentes offline
    if not filter_source or filter_source == IncidentSource.IMPRESSAO.value:
        print_stale_cutoff = now_utc - datetime.timedelta(minutes=15)
        failed_or_delayed_jobs = (
            db.query(PrintJob)
            .filter(
                PrintJob.restaurante_id.in_(tenant_ids),
                ~PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
                or_(
                    actionable_print_failure(print_retry_cutoff(now_utc)),
                    and_(
                        PrintJob.status == "pending",
                        PrintJob.created_at <= print_stale_cutoff,
                        PrintJob.created_at >= print_retry_cutoff(now_utc),
                    ),
                ),
            )
            .order_by(PrintJob.created_at.desc())
            .limit(50)
            .all()
        )
        for pj in failed_or_delayed_jobs:
            tenant = tenants_map.get(pj.restaurante_id)
            tenant_name = tenant.nome if tenant else f"Tenant #{pj.restaurante_id}"

            if pj.status == "failed":
                incidents.append(
                    IncidentItem(
                        id=f"print_job_failed_{pj.id}",
                        tenant_id=pj.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.IMPRESSAO,
                        severity=IncidentSeverity.HIGH,
                        title=f"Impressão: documento de {pj.document_type} falhou",
                        detail=f"Comanda/pedido '{pj.source_type} #{pj.source_id}' com destino '{pj.destination}' falhou após {pj.attempts} tentativas: {pj.last_error or 'Falha de comunicação com impressora'}.",
                        evidence={
                            "job_id": pj.id,
                            "document_type": pj.document_type,
                            "destination": pj.destination,
                            "source_type": pj.source_type,
                            "source_id": pj.source_id,
                            "attempts": pj.attempts,
                            "last_error": pj.last_error,
                            "printer_name": pj.printer_name,
                            "agent_id": pj.agent_id,
                        },
                        detected_at=pj.created_at.isoformat() if pj.created_at else now_utc.isoformat(),
                        recommended_action="Confira se a via saiu no papel antes de reenviar o documento.",
                        action_available=True,
                        action_type="retry_print_job",
                        action_target_id=pj.id,
                        group_key=f"print_job_failed:{pj.restaurante_id}:{pj.destination}",
                        hypothesis="Impressora sem papel, desligada ou erro de comunicação USB/rede com o agente.",
                        recovery_evidence_hint="Confirmar PrintJob em status 'printed' após reenvio e agente online.",
                        playbook_key="retry_failed_print_jobs",
                    )
                )
            elif pj.status == "pending":
                incidents.append(
                    IncidentItem(
                        id=f"print_job_delayed_{pj.id}",
                        tenant_id=pj.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.IMPRESSAO,
                        severity=IncidentSeverity.MEDIUM,
                        title=f"Impressão: documento retido na fila ({pj.document_type})",
                        detail=f"Documento para '{pj.destination}' aguarda impressão há mais de 15 minutos.",
                        evidence={
                            "job_id": pj.id,
                            "document_type": pj.document_type,
                            "destination": pj.destination,
                            "source_id": pj.source_id,
                            "created_at": pj.created_at.isoformat() if pj.created_at else None,
                        },
                        detected_at=pj.created_at.isoformat() if pj.created_at else now_utc.isoformat(),
                        recommended_action="Verificar status do agente de impressão ou reenviar documento.",
                        action_available=True,
                        action_type="retry_print_job",
                        action_target_id=pj.id,
                        group_key=f"print_job_delayed:{pj.restaurante_id}:{pj.destination}",
                        hypothesis="Agente de impressão não está consumindo a fila FIFO para este destino.",
                        recovery_evidence_hint="Confirmar claim e conclusão do PrintJob pelo agente ativo.",
                        playbook_key="retry_failed_print_jobs",
                    )
                )

        agent_heartbeat_cutoff = now_utc - datetime.timedelta(minutes=10)
        ghost_agent_cutoff = now_utc - datetime.timedelta(days=7)
        stale_agents = (
            db.query(PrintAgentToken)
            .filter(
                PrintAgentToken.restaurante_id.in_(tenant_ids),
                PrintAgentToken.ativo.is_(True),
                or_(
                    PrintAgentToken.last_seen_at.is_(None),
                    PrintAgentToken.last_seen_at <= agent_heartbeat_cutoff,
                ),
            )
            .all()
        )
        for ag in stale_agents:
            tenant = tenants_map.get(ag.restaurante_id)
            tenant_name = tenant.nome if tenant else f"Tenant #{ag.restaurante_id}"
            is_primary = bool(getattr(ag, "is_primary", False))
            ref_seen = _as_utc(ag.last_seen_at) or _as_utc(ag.created_at)
            is_stale_legacy_ghost = (
                not is_primary
                and ref_seen is not None
                and ref_seen <= ghost_agent_cutoff
            )

            if is_stale_legacy_ghost:
                incidents.append(
                    IncidentItem(
                        id=f"print_agent_stale_legacy_{ag.id}",
                        tenant_id=ag.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.IMPRESSAO,
                        severity=IncidentSeverity.LOW,
                        title=f"Impressão: agente secundário legado '{ag.agent_id}' sem atividade há >7 dias",
                        detail=(
                            f"Token não primário '{ag.agent_id}' segue ativo no cadastro mas não envia "
                            "heartbeat há mais de 7 dias; provável instalação antiga substituída."
                        ),
                        evidence={
                            "token_id": ag.id,
                            "agent_id": ag.agent_id,
                            "ativo": ag.ativo,
                            "is_primary": False,
                            "stale_legacy_ghost": True,
                            "last_seen_at": ag.last_seen_at.isoformat() if ag.last_seen_at else None,
                            "created_at": ag.created_at.isoformat() if ag.created_at else None,
                        },
                        detected_at=ag.last_seen_at.isoformat() if ag.last_seen_at else (ag.created_at.isoformat() if ag.created_at else now_utc.isoformat()),
                        recommended_action="Desativar tokens não primários obsoletos mantendo histórico de impressão.",
                        action_available=True,
                        action_type="deactivate_stale_agents",
                        action_target_id=ag.id,
                        group_key=f"stale_legacy_print_agent:{ag.restaurante_id}",
                        hypothesis="Instalação antiga ou computador substituído deixou token secundário ativo sem uso.",
                        recovery_evidence_hint="Confirmar PrintAgentToken legado marcado como ativo=false preservando histórico.",
                        playbook_key="deactivate_stale_agents",
                    )
                )
            else:
                incidents.append(
                    IncidentItem(
                        id=f"print_agent_offline_{ag.id}",
                        tenant_id=ag.restaurante_id,
                        tenant_name=tenant_name,
                        source=IncidentSource.IMPRESSAO,
                        severity=IncidentSeverity.HIGH,
                        title=f"Impressão: Print Agent '{ag.agent_id}' sem heartbeat",
                        detail=f"O agente de impressão '{ag.agent_id}' está ativo mas não envia heartbeat há mais de 10 minutos.",
                        evidence={
                            "token_id": ag.id,
                            "agent_id": ag.agent_id,
                            "ativo": ag.ativo,
                            "is_primary": is_primary,
                            "last_seen_at": ag.last_seen_at.isoformat() if ag.last_seen_at else None,
                            "created_at": ag.created_at.isoformat() if ag.created_at else None,
                        },
                        detected_at=ag.last_seen_at.isoformat() if ag.last_seen_at else (ag.created_at.isoformat() if ag.created_at else now_utc.isoformat()),
                        recommended_action="Certificar que o aplicativo Print Agent está em execução na máquina de impressão.",
                        action_available=False,
                        group_key=f"print_agent_offline:{ag.restaurante_id}",
                        hypothesis="Computador desligado, aplicativo Print Agent fechado ou perda de rede no restaurante.",
                        recovery_evidence_hint="Confirmar novo heartbeat <= 90s e diagnóstico de impressora pronta.",
                        playbook_key="request_device_diagnostics",
                    )
                )

    # 4. ACESSO E EQUIPE: Tenants sem administrador ou sem nenhum usuário ativo
    if not filter_source or filter_source == IncidentSource.ACESSO.value:
        for tenant_id, tenant in tenants_map.items():
            if getattr(tenant, "saas_status", "active") == "suspended":
                continue

            users = (
                db.query(Usuario)
                .filter(Usuario.restaurante_id == tenant_id)
                .all()
            )
            active_users = [u for u in users if str(u.status or "").lower().strip() == "ativo"]
            active_admins = [
                u for u in active_users
                if (str(u.role or u.cargo or "").lower().strip() in ("admin", "superadmin"))
            ]

            if not active_users:
                incidents.append(
                    IncidentItem(
                        id=f"access_no_users_{tenant_id}",
                        tenant_id=tenant_id,
                        tenant_name=tenant.nome,
                        source=IncidentSource.ACESSO,
                        severity=IncidentSeverity.CRITICAL,
                        title="Acesso: restaurante sem nenhum usuário ativo",
                        detail=f"O estabelecimento '{tenant.nome}' possui {len(users)} usuário(s) cadastrado(s), mas nenhum com status ativo.",
                        evidence={
                            "total_users": len(users),
                            "active_users": 0,
                            "pending_or_inactive": len(users),
                        },
                        detected_at=tenant.created_at.isoformat() if hasattr(tenant, "created_at") and tenant.created_at else now_utc.isoformat(),
                        recommended_action="Criar ou ativar um usuário na aba Acessos e equipe.",
                        action_available=False,
                        group_key=f"access_no_users:{tenant_id}",
                        hypothesis="Cadastro sem operador ativo ou convite inicial ainda não ativado.",
                        recovery_evidence_hint="Confirmar ao menos 1 usuário com status 'ativo' no restaurante.",
                        playbook_key="verify_support_link",
                    )
                )
            elif not active_admins:
                incidents.append(
                    IncidentItem(
                        id=f"access_no_admin_{tenant_id}",
                        tenant_id=tenant_id,
                        tenant_name=tenant.nome,
                        source=IncidentSource.ACESSO,
                        severity=IncidentSeverity.HIGH,
                        title="Acesso: restaurante sem administrador ativo",
                        detail=f"O estabelecimento '{tenant.nome}' possui {len(active_users)} usuário(s) ativo(s), mas nenhum possui cargo de 'admin'.",
                        evidence={
                            "active_users": len(active_users),
                            "active_admins": 0,
                            "roles_present": list(set(str(u.role or u.cargo or "garcom") for u in active_users)),
                        },
                        detected_at=now_utc.isoformat(),
                        recommended_action="Promover ao menos um operador ao cargo de 'admin' na aba Acessos e equipe.",
                        action_available=False,
                        group_key=f"access_no_admin:{tenant_id}",
                        hypothesis="Equipe possui apenas operadores de salão/caixa sem perfil administrador ativo.",
                        recovery_evidence_hint="Confirmar ao menos 1 operador ativo com cargo 'admin'.",
                        playbook_key="verify_support_link",
                    )
                )

    # 5. TENANT / SAAS STATUS: Tenants suspensos
    if not filter_source or filter_source == IncidentSource.TENANT.value:
        for tenant_id, tenant in tenants_map.items():
            if getattr(tenant, "saas_status", "active") == "suspended":
                incidents.append(
                    IncidentItem(
                        id=f"tenant_suspended_{tenant_id}",
                        tenant_id=tenant_id,
                        tenant_name=tenant.nome,
                        source=IncidentSource.TENANT,
                        severity=IncidentSeverity.MEDIUM,
                        title=f"Tenant: estabelecimento '{tenant.nome}' suspenso",
                        detail="O acesso operacional e o cardápio público estão bloqueados devido a suspensão SaaS.",
                        evidence={
                            "tenant_id": tenant.id,
                            "saas_status": tenant.saas_status,
                            "subdomain": getattr(tenant, "subdomain", None),
                        },
                        detected_at=now_utc.isoformat(),
                        recommended_action="Reativar o estabelecimento na aba Restaurantes após regularização comercial.",
                        action_available=False,
                        group_key=f"tenant_suspended:{tenant_id}",
                        hypothesis="Suspensão administrativa ou inadimplência SaaS bloqueando operação.",
                        recovery_evidence_hint="Confirmar assinatura SaaS regularizada e saas_status='active'.",
                        playbook_key="reconcile_subscription_status",
                    )
                )

    if not filter_source or filter_source == IncidentSource.ASAAS_SAAS.value:
        incidents.extend(_asaas_saas_incidents(db, tenant_id))

    states_map = _load_incident_states(db, tenant_id)
    if states_map:
        for inc in incidents:
            state_row = states_map.get(inc.id) or (
                states_map.get(inc.group_key) if inc.group_key else None
            )
            if state_row is not None:
                inc.state = str(state_row.state or "open")
                inc.acknowledged_by = state_row.acknowledged_by
                inc.acknowledged_at = (
                    _as_utc(state_row.acknowledged_at).isoformat()
                    if state_row.acknowledged_at
                    else None
                )
                inc.resolved_by = state_row.resolved_by
                inc.resolved_at = (
                    _as_utc(state_row.resolved_at).isoformat()
                    if state_row.resolved_at
                    else None
                )
                inc.resolution_evidence = state_row.resolution_evidence

    if filter_severity:
        incidents = [inc for inc in incidents if inc.severity.value == filter_severity]

    return incidents


def execute_incident_action(
    db: Session,
    *,
    tenant_id: int,
    action_type: str,
    target_id: str,
    reason: str,
    operator: str,
) -> Dict[str, Any]:
    """Executa ação de recuperação canônica e auditada sobre um incidente."""
    clean_reason = reason.strip()
    if len(clean_reason) < 3:
        raise ValueError("O motivo da ação deve ter ao menos 3 caracteres.")
    now_utc = datetime.datetime.now(datetime.timezone.utc)

    if action_type == "reprocess_outbox_event":
        event = (
            db.query(IntegrationOutbox)
            .filter(
                IntegrationOutbox.restaurante_id == tenant_id,
                IntegrationOutbox.id == target_id,
            )
            .first()
        )
        if not event:
            raise ValueError(f"Evento do outbox '{target_id}' não encontrado.")

        old_status = event.status
        event.status = "pending"
        event.attempts = 0
        event.next_retry_at = now_utc
        event.locked_at = None
        event.locked_by = None
        event.last_error = f"Reprocessamento solicitado por {operator}: {clean_reason}"

        audit = SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=operator,
            action="SUPERADMIN_INCIDENT_REPROCESS_OUTBOX",
            reason=clean_reason,
            after_data={
                "outbox_id": event.id,
                "event_id": event.event_id,
                "event_name": event.event_name,
                "previous_status": old_status,
            },
        )
        db.add(audit)
        db.commit()

        logger.info(
            "Evento do outbox %s (tenant=%s) reprocessado pelo operador %s",
            event.id,
            tenant_id,
            operator,
        )
        return {
            "success": True,
            "action": action_type,
            "target_id": target_id,
            "message": f"Evento '{event.event_name}' agendado para reprocessamento imediato.",
        }

    elif action_type == "reclaim_outbox_stale":
        try:
            target_tenant_id = int(target_id)
        except ValueError:
            raise ValueError(f"ID de tenant inválido: {target_id}")
        if target_tenant_id != tenant_id:
            raise ValueError("O incidente não pertence ao restaurante informado.")

        recovered_count = recover_stale_outbox_claims(
            db,
            stale_timeout_seconds=60,
            restaurant_id=tenant_id,
        )

        audit = SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=operator,
            action="SUPERADMIN_INCIDENT_RECLAIM_STALE_OUTBOX",
            reason=clean_reason,
            after_data={
                "recovered_count": recovered_count,
            },
        )
        db.add(audit)
        db.commit()

        logger.info(
            "Recuperados %d eventos stale do outbox para tenant %s por %s",
            recovered_count,
            tenant_id,
            operator,
        )
        return {
            "success": True,
            "action": action_type,
            "target_id": target_id,
            "recovered_count": recovered_count,
            "message": f"{recovered_count} evento(s) travado(s) liberado(s) com sucesso.",
        }

    elif action_type == "retry_print_job":
        job = (
            db.query(PrintJob)
            .filter(
                PrintJob.restaurante_id == tenant_id,
                PrintJob.id == target_id,
                ~PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
                or_(
                    actionable_print_failure(print_retry_cutoff(now_utc)),
                    and_(
                        PrintJob.status == "pending",
                        PrintJob.created_at >= print_retry_cutoff(now_utc),
                        PrintJob.payload_text != "",
                    ),
                ),
            )
            .with_for_update()
            .first()
        )
        if not job:
            raise ValueError("O trabalho não existe ou já saiu da janela de recuperação.")

        old_status = job.status
        job.status = "pending"
        job.attempts = 0
        job.agent_id = None
        job.printer_name = None
        job.claimed_at = None
        job.printed_at = None
        job.last_error = None

        audit = SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=operator,
            action="SUPERADMIN_INCIDENT_RETRY_PRINT_JOB",
            reason=clean_reason,
            after_data={
                "job_id": job.id,
                "document_type": job.document_type,
                "destination": job.destination,
                "previous_status": old_status,
            },
        )
        db.add(audit)
        db.commit()

        logger.info(
            "Job de impressão %s (tenant=%s) reprocessado pelo operador %s",
            job.id,
            tenant_id,
            operator,
        )
        return {
            "success": True,
            "action": action_type,
            "target_id": target_id,
            "message": f"Documento de impressão '{job.document_type}' retornado à fila de impressão.",
        }

    elif action_type == "deactivate_stale_agents":
        cutoff = now_utc - datetime.timedelta(days=7)
        candidates = (
            db.query(PrintAgentToken)
            .filter(
                PrintAgentToken.restaurante_id == tenant_id,
                PrintAgentToken.ativo.is_(True),
            )
            .all()
        )
        deactivated_ids: list[str] = []
        for ag in candidates:
            if target_id not in {"all", str(tenant_id)} and ag.id != target_id:
                continue
            if bool(getattr(ag, "is_primary", False)):
                continue
            ref_seen = _as_utc(ag.last_seen_at) or _as_utc(ag.created_at)
            if ref_seen is None or ref_seen > cutoff:
                continue
            ag.ativo = False
            deactivated_ids.append(str(ag.id))
            try:
                from ..routes.print_agents import (
                    _forget_agent_token_tenant,
                    _remember_invalid_agent_token,
                )

                _forget_agent_token_tenant(ag.token_hash)
                _remember_invalid_agent_token(ag.token_hash)
            except Exception:
                pass

        if target_id not in {"all", str(tenant_id)} and not deactivated_ids:
            raise ValueError(
                f"Agente legado obsoleto '{target_id}' não encontrado ou não elegível para desativação."
            )

        audit = SuperAdminAuditLog(
            restaurante_id=tenant_id,
            actor=operator,
            action="SUPERADMIN_INCIDENT_DEACTIVATE_STALE_AGENTS",
            reason=clean_reason,
            after_data={
                "deactivated_token_ids": deactivated_ids,
                "count": len(deactivated_ids),
                "history_preserved": True,
            },
        )
        db.add(audit)
        db.commit()
        return {
            "success": True,
            "action": action_type,
            "target_id": target_id,
            "deactivated_count": len(deactivated_ids),
            "deactivated_token_ids": deactivated_ids,
            "history_preserved": True,
            "message": f"{len(deactivated_ids)} agente(s) legado(s) desativado(s) preservando histórico.",
        }

    else:
        raise ValueError(f"Tipo de ação desconhecido: '{action_type}'")
