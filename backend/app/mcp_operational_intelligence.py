"""Consolidated, read-only, zero-PII operational intelligence journeys for KÔMA MCP V2."""

from __future__ import annotations

import os
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import func, text
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from .application.printing.failure_lifecycle import (
    actionable_print_failure,
    print_retry_cutoff,
)
from .catalog_addons import find_unfeasible_required_modifier_groups
from .central_control_models import ManagedDevice, SuperAdminIncidentState
from .database import tenant_session_scope
from .mcp_catalog import MCP_CATALOG_VERSION
from .mcp_db_guard import DEFAULT_STATEMENT_TIMEOUT_MS, configure_readonly_tx
from .mcp_health import _deployment_commit, build_in_memory_system_health
from .mcp_ops_queries import (
    AGENT_ONLINE_THRESHOLD_SECONDS,
    EXCLUDED_PROTECTED_RESTAURANT_IDS,
    _as_utc,
    _discover_restaurant_ids,
    _query_cutoff,
    get_checkout_outcomes,
    get_print_flow_summary,
    get_restaurant_billing_and_contract_summary,
    get_restaurant_readiness_summary,
)
from .models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Insumo,
    IntegrationOutbox,
    Item,
    Lancamento,
    OnlinePaymentIntent,
    OnlinePaymentWebhookEvent,
    Pagamento,
    PrintAgentToken,
    PrintJob,
    Produto,
    RestaurantDirectPixConfig,
    Restaurante,
    RestaurantPaymentAccount,
)
from .product_catalog import load_product_catalog
from .services.incident_service import IncidentSource, _diagnose_tenant_incidents
from .services.online_order_policy import evaluate_online_order_policy, schedule_is_open
from .services.sanitized_ops_notifier import mask_operational_text
from .services.support_diagnostics import build_tenant_self_diagnosis
from .services.support_playbooks import CANONICAL_SUPPORT_IR_TARGETS, PLAYBOOK_CATALOG

_RELEASE_CACHE_LOCK = threading.Lock()
_RELEASE_PROBE_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_RELEASE_PROBE_TTL_SECONDS = 60.0


def _table_exists(db: Session, table_name: str) -> bool:
    bind = db.get_bind()
    if bind is None:
        return False
    return bool(sa_inspect(bind).has_table(table_name))


def _iso_or_none(dt: datetime | None) -> str | None:
    utc = _as_utc(dt)
    return utc.isoformat() if utc is not None else None


def get_platform_overview(
    db: Session,
    *,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Consolidate in-memory runtime health, checkout, print flow, tenants, and open incidents."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    system_health = build_in_memory_system_health(now=ref_now)
    checkout_60m = get_checkout_outcomes(db, window_minutes=60, now=ref_now, statement_timeout_ms=statement_timeout_ms)
    print_flow = get_print_flow_summary(db, now=ref_now, statement_timeout_ms=statement_timeout_ms)

    restaurant_ids = _discover_restaurant_ids(db, exclude=EXCLUDED_PROTECTED_RESTAURANT_IDS)
    tenants_by_saas_status: dict[str, int] = {}
    incidents_open_count = 0
    critical_incidents_count = 0

    for rid in restaurant_ids[:50]:
        with tenant_session_scope(db, rid):
            configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
            rest = db.query(Restaurante.saas_status).filter(Restaurante.id == rid).one_or_none()
            if rest is not None:
                key = str(rest[0] or "active")
                tenants_by_saas_status[key] = tenants_by_saas_status.get(key, 0) + 1
            if _table_exists(db, "super_admin_incident_states"):
                open_rows = (
                    db.query(SuperAdminIncidentState.state, SuperAdminIncidentState.group_key)
                    .filter(
                        SuperAdminIncidentState.restaurante_id == rid,
                        SuperAdminIncidentState.state != "resolved",
                    )
                    .all()
                )
                incidents_open_count += len(open_rows)
            for inc in _diagnose_tenant_incidents(db, tenant_id=rid):
                if inc.severity.value == "critical":
                    critical_incidents_count += 1

    bottlenecks: list[str] = []
    if system_health.get("overall_status") == "degraded":
        bottlenecks.append("in_memory_runtime_degraded")
    if print_flow.get("status") == "degraded":
        bottlenecks.append("print_queue_or_agents_degraded")
    if checkout_60m.get("status") == "degraded":
        bottlenecks.append("online_checkout_degraded")
    if critical_incidents_count > 0:
        bottlenecks.append("critical_incidents_open")

    overall = "degraded" if bottlenecks else ("normal" if system_health.get("overall_status") == "normal" else "unknown")

    return {
        "status": overall,
        "observed_at": ref_now.isoformat(),
        "published_sha": _deployment_commit(),
        "catalog_version": MCP_CATALOG_VERSION,
        "system_health": system_health,
        "checkout_last_60m": checkout_60m,
        "print_flow": print_flow,
        "tenants_summary": {
            "total_scanned_excluding_protected": len(restaurant_ids),
            "by_saas_status": tenants_by_saas_status,
        },
        "incidents": {
            "persisted_open_count": incidents_open_count,
            "critical_count": critical_incidents_count,
        },
        "bottlenecks": bottlenecks,
        "unavailable_sources": [],
        "next_steps": (
            [f"Investigar gargalo: {item}" for item in bottlenecks]
            if bottlenecks
            else ["Sistema sem gargalos detectados na janela atual; validar loja específica com ops_get_restaurant_360."]
        ),
        "coverage": {
            "source": "authoritative_database_readonly_and_memory",
            "protected_tenants_excluded_before_aggregation": True,
            "pii_included": False,
        },
    }


def get_restaurant_360(
    db: Session,
    tenant_id: int,
    *,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Central 360 consolidated read-only view for an authorized tenant without PII."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    readiness = get_restaurant_readiness_summary(db, tenant_id, now=ref_now, statement_timeout_ms=statement_timeout_ms)
    if readiness.get("exists") is not True:
        return readiness

    billing = get_restaurant_billing_and_contract_summary(db, tenant_id, now=ref_now)
    cutoff_24h = _query_cutoff(db, ref_now - timedelta(hours=24))
    online_cutoff = _query_cutoff(db, ref_now - timedelta(seconds=AGENT_ONLINE_THRESHOLD_SECONDS))

    with tenant_session_scope(db, tenant_id):
        configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
        rest = db.query(Restaurante).filter(Restaurante.id == int(tenant_id)).one()
        config = (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == int(tenant_id))
            .one_or_none()
        )
        self_diag = build_tenant_self_diagnosis(db, int(tenant_id), now=ref_now)
        online_policy = evaluate_online_order_policy(rest, config, now=ref_now)
        incidents = [
            inc for inc in _diagnose_tenant_incidents(db, tenant_id=int(tenant_id))
            if inc.source != IncidentSource.ASAAS_SAAS or inc.state != "resolved"
        ]

        orders_24h = int(
            db.query(func.count(Comanda.id))
            .filter(
                Comanda.restaurante_id == int(tenant_id),
                Comanda.criado_em >= cutoff_24h,
                Comanda.onboarding_test.is_(False),
            )
            .scalar()
            or 0
        )
        open_comandas = int(
            db.query(func.count(Comanda.id))
            .filter(
                Comanda.restaurante_id == int(tenant_id),
                Comanda.fechada.is_(False),
                Comanda.onboarding_test.is_(False),
            )
            .scalar()
            or 0
        )
        open_shift = (
            db.query(CaixaTurno.id, CaixaTurno.aberto_em)
            .filter(
                CaixaTurno.restaurante_id == int(tenant_id),
                CaixaTurno.status == "aberto",
            )
            .order_by(CaixaTurno.aberto_em.desc())
            .first()
        )
        kds_preparing = int(
            db.query(func.count(Item.id))
            .filter(Item.restaurante_id == int(tenant_id), Item.status == "preparando")
            .scalar()
            or 0
        )
        kds_ready = int(
            db.query(func.count(Item.id))
            .filter(Item.restaurante_id == int(tenant_id), Item.status == "pronto")
            .scalar()
            or 0
        )

        devices: list[dict[str, Any]] = []
        if _table_exists(db, "managed_devices"):
            device_rows = (
                db.query(ManagedDevice)
                .filter(
                    ManagedDevice.restaurante_id == int(tenant_id),
                    ManagedDevice.link_state != "revoked",
                )
                .order_by(ManagedDevice.is_primary.desc(), ManagedDevice.created_at.desc())
                .limit(20)
                .all()
            )
            for dev in device_rows:
                devices.append(
                    {
                        "id": str(dev.id),
                        "friendly_name": str(dev.friendly_name),
                        "device_type": str(dev.device_type),
                        "os_family": str(dev.os_family),
                        "app_version": dev.app_version,
                        "link_state": str(dev.link_state),
                        "observed_state": str(dev.observed_state),
                        "is_primary": bool(dev.is_primary),
                        "online_within_90s": bool(
                            (seen := _as_utc(dev.last_seen_at)) is not None and seen >= _as_utc(online_cutoff)
                        ),
                        "last_seen_at": _iso_or_none(dev.last_seen_at),
                    }
                )

    return {
        "exists": True,
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id),
        "status": "degraded" if (incidents or billing.get("divergences")) else (
            "needs_attention" if readiness.get("missingEssentialSteps") else "normal"
        ),
        "readiness": readiness,
        "billing": billing,
        "online_ordering_policy": {
            "allowed": bool(getattr(online_policy, "accepting_orders", False)),
            "delivery_enabled": bool(getattr(online_policy, "delivery_enabled", False)),
            "pickup_enabled": bool(getattr(online_policy, "pickup_enabled", False)),
            "reason": getattr(online_policy, "reason", None),
            "source": getattr(online_policy, "source", "automatic"),
            "store_open_by_schedule": bool(schedule_is_open(rest.horarios_funcionamento, now=ref_now)),
        },
        "orders_summary": {
            "persisted_last_24h": orders_24h,
            "open_comandas_count": open_comandas,
        },
        "cash_shift": {
            "open": open_shift is not None,
            "shift_id": int(open_shift[0]) if open_shift else None,
            "opened_at": _iso_or_none(open_shift[1]) if open_shift else None,
        },
        "kds_queue": {
            "preparing_items": kds_preparing,
            "ready_items": kds_ready,
        },
        "devices": devices,
        "alerts": [
            {
                "id": inc.id,
                "source": inc.source.value,
                "severity": inc.severity.value,
                "title": mask_operational_text(inc.title),
                "hypothesis": mask_operational_text(inc.hypothesis or ""),
            }
            for inc in incidents[:15]
        ],
        "self_diagnosis_issues": self_diag.get("issues", []) if isinstance(self_diag, dict) else [],
        "physical_output_verified": False,
        "coverage": {
            "source": "authoritative_database_readonly",
            "pii_included": False,
        },
    }


def trace_order_journey(
    db: Session,
    tenant_id: int,
    order_reference: str,
    *,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Reconstruct chronological order lifecycle from persisted records without inventing missing steps."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    raw_ref = str(order_reference or "").strip()
    if not raw_ref:
        return {
            "status": "unknown",
            "error": {"code": "VALIDATION_ERROR", "message": "order_reference is required.", "retryable": False},
        }

    with tenant_session_scope(db, int(tenant_id)):
        configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
        comanda = db.query(Comanda).filter(Comanda.restaurante_id == int(tenant_id), Comanda.id == raw_ref).one_or_none()
        if comanda is None:
            digits = raw_ref.lstrip("#")
            if digits.isdigit():
                comanda = (
                    db.query(Comanda)
                    .filter(
                        Comanda.restaurante_id == int(tenant_id),
                        Comanda.numero_pedido == int(digits),
                    )
                    .order_by(Comanda.criado_em.desc())
                    .first()
                )
        if comanda is None:
            return {
                "exists": False,
                "observed_at": ref_now.isoformat(),
                "tenant_id": int(tenant_id),
                "order_reference": raw_ref,
                "events": [],
                "gaps": ["order_not_found_in_tenant"],
                "coverage": {"source": "authoritative_database_readonly", "pii_included": False},
            }

        lancamentos = (
            db.query(Lancamento)
            .filter(Lancamento.restaurante_id == int(tenant_id), Lancamento.comanda_id == comanda.id)
            .order_by(Lancamento.timestamp.asc())
            .all()
        )
        itens = (
            db.query(Item)
            .filter(Item.restaurante_id == int(tenant_id), Item.comanda_id == comanda.id)
            .all()
        )
        intents = (
            db.query(OnlinePaymentIntent)
            .filter(OnlinePaymentIntent.restaurante_id == int(tenant_id), OnlinePaymentIntent.comanda_id == comanda.id)
            .order_by(OnlinePaymentIntent.created_at.asc())
            .all()
        )
        ext_ids = [i.external_payment_id for i in intents if i.external_payment_id]
        webhooks = (
            db.query(OnlinePaymentWebhookEvent)
            .filter(
                OnlinePaymentWebhookEvent.restaurante_id == int(tenant_id),
                OnlinePaymentWebhookEvent.external_payment_id.in_(ext_ids),
            )
            .order_by(OnlinePaymentWebhookEvent.received_at.asc())
            .all()
            if ext_ids
            else []
        )
        pagamentos = (
            db.query(Pagamento)
            .filter(Pagamento.restaurante_id == int(tenant_id), Pagamento.comanda_id == comanda.id)
            .order_by(Pagamento.criado_em.asc())
            .all()
        )
        source_ids = [comanda.id, *(l.id for l in lancamentos)]
        print_jobs = (
            db.query(PrintJob)
            .filter(PrintJob.restaurante_id == int(tenant_id), PrintJob.source_id.in_(source_ids))
            .order_by(PrintJob.created_at.asc())
            .all()
        )
        outbox_rows = (
            db.query(IntegrationOutbox)
            .filter(IntegrationOutbox.restaurante_id == int(tenant_id), IntegrationOutbox.aggregate_id == comanda.id)
            .order_by(IntegrationOutbox.created_at.asc())
            .all()
        )

    events: list[dict[str, Any]] = []
    if comanda.criado_em is not None:
        events.append({
            "at": _iso_or_none(comanda.criado_em),
            "stage": "persisted",
            "source": "comandas",
            "detail": f"tipo={comanda.tipo}, numero_pedido={comanda.numero_pedido}",
        })
    for lanc in lancamentos:
        events.append({
            "at": _iso_or_none(lanc.timestamp),
            "stage": "lancamento",
            "source": "lancamentos",
            "detail": f"id={lanc.id}, status={lanc.status}",
        })
    for intent in intents:
        events.append({
            "at": _iso_or_none(intent.created_at),
            "stage": "online_payment_intent",
            "source": "online_payment_intents",
            "detail": f"provider={intent.provider}, method={intent.method}, status={intent.status}, amount={float(intent.amount):.2f}",
        })
        if intent.approved_at is not None:
            events.append({
                "at": _iso_or_none(intent.approved_at),
                "stage": "online_payment_approved",
                "source": "online_payment_intents",
                "detail": f"provider={intent.provider}, external_id_present={bool(intent.external_payment_id)}",
            })
    for wh in webhooks:
        events.append({
            "at": _iso_or_none(wh.received_at),
            "stage": "payment_webhook",
            "source": "online_payment_webhook_events",
            "detail": f"provider={wh.provider}, status={wh.status}, error={mask_operational_text(wh.last_error or '')}",
        })
    for pag in pagamentos:
        events.append({
            "at": _iso_or_none(pag.criado_em),
            "stage": "payment_settled_record",
            "source": "pagamentos",
            "detail": f"metodo={pag.metodo}, status={pag.status}, valor={float(pag.valor):.2f}",
        })
    for pj in print_jobs:
        events.append({
            "at": _iso_or_none(pj.created_at),
            "stage": "print_job_created",
            "source": "print_jobs",
            "detail": f"destination={pj.destination}, status={pj.status}, attempts={pj.attempts}",
        })
        if pj.claimed_at is not None:
            events.append({
                "at": _iso_or_none(pj.claimed_at),
                "stage": "print_job_claimed",
                "source": "print_jobs",
                "detail": f"destination={pj.destination}",
            })
        if pj.printed_at is not None:
            events.append({
                "at": _iso_or_none(pj.printed_at),
                "stage": "print_job_software_printed",
                "source": "print_jobs",
                "detail": f"destination={pj.destination} (physical_output_verified=false)",
            })
    for ev in outbox_rows:
        events.append({
            "at": _iso_or_none(ev.created_at),
            "stage": "integration_outbox",
            "source": "integration_outbox",
            "detail": f"event={ev.event_name}, status={ev.status}, http={ev.response_status_code}",
        })
    if comanda.fechado_em is not None:
        events.append({
            "at": _iso_or_none(comanda.fechado_em),
            "stage": "order_closed",
            "source": "comandas",
            "detail": "fechada=true",
        })

    events.sort(key=lambda item: item.get("at") or "")

    gaps: list[str] = []
    if not lancamentos:
        gaps.append("no_lancamentos_recorded")
    if intents and not webhooks and any(i.status in ("created", "pending", "pending_released") for i in intents):
        gaps.append("online_payment_pending_without_webhook_event")
    if comanda.online_payment_status == "approved" and not pagamentos:
        gaps.append("online_payment_approved_without_pagamento_row")
    if not print_jobs and (comanda.delivery_status in ("aceito", "producao", "pronto", "finalizado") or lancamentos):
        gaps.append("no_print_jobs_recorded_for_accepted_or_in_store_order")
    if any(pj.status in ("pending", "failed") for pj in print_jobs):
        gaps.append("print_job_not_completed")

    item_counts: dict[str, int] = {}
    for item in itens:
        key = str(item.status or "unknown")
        item_counts[key] = item_counts.get(key, 0) + 1

    return {
        "exists": True,
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id),
        "order": {
            "comanda_id": str(comanda.id),
            "numero_pedido": int(comanda.numero_pedido),
            "tipo": str(comanda.tipo),
            "fechada": bool(comanda.fechada),
            "status_comanda": comanda.status_comanda,
            "delivery_status": comanda.delivery_status,
            "online_payment_status": comanda.online_payment_status,
            "valor_pago": float(comanda.valor_pago or 0.0),
            "items_by_status": item_counts,
        },
        "events": events,
        "gaps": gaps,
        "physical_output_verified": False,
        "coverage": {
            "source": "authoritative_database_readonly",
            "pii_included": False,
            "pre_persistence_requests_covered": False,
        },
    }


def get_payment_diagnostics(
    db: Session,
    tenant_id: int,
    *,
    window_minutes: int = 1440,
    order_reference: str | None = None,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Diagnose consumer payment connections, online intents, webhooks, duplicates, and divergences."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    if window_minutes not in (15, 60, 1440, 4320):
        return {
            "status": "unknown",
            "error": {"code": "VALIDATION_ERROR", "message": "window_minutes must be 15, 60, 1440, or 4320.", "retryable": False},
        }
    cutoff = _query_cutoff(db, ref_now - timedelta(minutes=window_minutes))

    with tenant_session_scope(db, int(tenant_id)):
        configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
        rest = db.query(Restaurante).filter(Restaurante.id == int(tenant_id)).one_or_none()
        if rest is None:
            return {"exists": False, "observed_at": ref_now.isoformat(), "tenant_id": int(tenant_id)}

        accounts = (
            db.query(RestaurantPaymentAccount)
            .filter(RestaurantPaymentAccount.restaurante_id == int(tenant_id))
            .all()
        )
        direct_pix = (
            db.query(RestaurantDirectPixConfig)
            .filter(RestaurantDirectPixConfig.restaurante_id == int(tenant_id))
            .one_or_none()
        )
        intent_q = db.query(OnlinePaymentIntent).filter(
            OnlinePaymentIntent.restaurante_id == int(tenant_id),
            OnlinePaymentIntent.created_at >= cutoff,
        )
        if order_reference:
            raw_ref = str(order_reference).strip()
            comanda = db.query(Comanda.id).filter(Comanda.restaurante_id == int(tenant_id), Comanda.id == raw_ref).one_or_none()
            target_comanda_id = str(comanda[0]) if comanda else raw_ref
            intent_q = intent_q.filter(OnlinePaymentIntent.comanda_id == target_comanda_id)
        intents = intent_q.order_by(OnlinePaymentIntent.created_at.desc()).limit(100).all()

        webhooks = (
            db.query(OnlinePaymentWebhookEvent)
            .filter(
                OnlinePaymentWebhookEvent.restaurante_id == int(tenant_id),
                OnlinePaymentWebhookEvent.received_at >= cutoff,
            )
            .order_by(OnlinePaymentWebhookEvent.received_at.desc())
            .limit(50)
            .all()
        )

        comanda_ids = list({i.comanda_id for i in intents})
        comandas_map = {
            c.id: c
            for c in (
                db.query(Comanda)
                .filter(Comanda.restaurante_id == int(tenant_id), Comanda.id.in_(comanda_ids))
                .all()
                if comanda_ids
                else []
            )
        }

    by_status: dict[str, int] = {}
    by_provider: dict[str, int] = {}
    seen_pairs: dict[tuple[str, float], list[str]] = {}
    divergences: list[dict[str, Any]] = []

    for intent in intents:
        st = str(intent.status or "unknown")
        prov = str(intent.provider or "unknown")
        by_status[st] = by_status.get(st, 0) + 1
        by_provider[prov] = by_provider.get(prov, 0) + 1
        seen_pairs.setdefault((intent.comanda_id, round(float(intent.amount or 0.0), 2)), []).append(st)

        comanda_row = comandas_map.get(intent.comanda_id)
        if comanda_row is not None and st == "approved" and comanda_row.online_payment_status not in ("approved", None):
            divergences.append({
                    "type": "intent_approved_order_not_updated",
                    "comanda_id": str(intent.comanda_id),
                    "intent_status": st,
                    "order_online_payment_status": comanda_row.online_payment_status,
                })

    duplicate_suspects = [
        {"comanda_id": cid, "amount": amt, "statuses": sts}
        for (cid, amt), sts in seen_pairs.items()
        if len(sts) > 1
    ]

    webhook_errors = [
        {
            "provider": wh.provider,
            "status": wh.status,
            "received_at": _iso_or_none(wh.received_at),
            "last_error": mask_operational_text(wh.last_error or ""),
        }
        for wh in webhooks
        if wh.status == "failed" or wh.last_error
    ]

    connections = [
        {
            "provider": acc.provider,
            "status": acc.status,
            "environment": acc.provider_environment,
            "token_expires_at": _iso_or_none(acc.token_expires_at),
        }
        for acc in accounts
    ]
    if direct_pix is not None:
        connections.append({
            "provider": "direct_pix",
            "status": "configured",
            "key_type": getattr(direct_pix, "key_type", None),
        })

    has_issues = bool(divergences or webhook_errors or duplicate_suspects or any(a.status == "error" for a in accounts))
    return {
        "exists": True,
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id),
        "window_minutes": window_minutes,
        "status": "degraded" if has_issues else "normal",
        "saas_billing_separated": True,
        "domain_note": "Diagnóstico exclusivo de pagamentos dos consumidores do restaurante (não confundir com assinatura SaaS Asaas).",
        "connections": connections,
        "intents_summary": {
            "total": len(intents),
            "by_status": by_status,
            "by_provider": by_provider,
        },
        "webhook_failures": webhook_errors[:10],
        "duplicate_suspects": duplicate_suspects[:10],
        "divergences": divergences,
        "coverage": {
            "source": "authoritative_database_readonly",
            "external_psp_live_query_executed": False,
            "pii_included": False,
        },
    }


def get_operations_floor_diagnostics(
    db: Session,
    tenant_id: int,
    *,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Inspect open shifts, closing divergences, kitchen queue, stock, catalog, and print devices."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    online_cutoff = _query_cutoff(db, ref_now - timedelta(seconds=AGENT_ONLINE_THRESHOLD_SECONDS))
    stale_7d_cutoff = _query_cutoff(db, ref_now - timedelta(days=7))
    retry_cutoff = print_retry_cutoff(ref_now)

    with tenant_session_scope(db, int(tenant_id)):
        configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
        rest = db.query(Restaurante).filter(Restaurante.id == int(tenant_id)).one_or_none()
        if rest is None:
            return {"exists": False, "observed_at": ref_now.isoformat(), "tenant_id": int(tenant_id)}

        open_shifts = (
            db.query(CaixaTurno)
            .filter(CaixaTurno.restaurante_id == int(tenant_id), CaixaTurno.status == "aberto")
            .all()
        )
        closed_shifts = (
            db.query(CaixaTurno)
            .filter(CaixaTurno.restaurante_id == int(tenant_id), CaixaTurno.status == "fechado")
            .order_by(CaixaTurno.fechado_em.desc())
            .limit(5)
            .all()
        )
        pending_bill_comandas = int(
            db.query(func.count(Comanda.id))
            .filter(
                Comanda.restaurante_id == int(tenant_id),
                Comanda.fechada.is_(False),
                Comanda.status_comanda == "aguardando_pagamento",
            )
            .scalar()
            or 0
        )

        # Kitchen & routing
        preparing_items = int(
            db.query(func.count(Item.id))
            .filter(Item.restaurante_id == int(tenant_id), Item.status == "preparando")
            .scalar()
            or 0
        )
        ready_items = int(
            db.query(func.count(Item.id))
            .filter(Item.restaurante_id == int(tenant_id), Item.status == "pronto")
            .scalar()
            or 0
        )
        unrouted_products_count = int(
            db.query(func.count(Produto.id))
            .join(Categoria, (Categoria.id == Produto.categoria_id) & (Categoria.restaurante_id == Produto.restaurante_id))
            .filter(
                Produto.restaurante_id == int(tenant_id),
                Produto.ativo.is_(True),
                Categoria.destino_impressao == "NENHUM",
            )
            .scalar()
            or 0
        )

        # Stock anomalies
        insumos = db.query(Insumo).filter(Insumo.restaurante_id == int(tenant_id)).all()
        zero_stock = [str(i.nome) for i in insumos if float(i.estoque_atual or 0.0) <= 0.0]
        below_min = [
            str(i.nome)
            for i in insumos
            if 0.0 < float(i.estoque_atual or 0.0) < float(i.estoque_minimo or 0.0)
        ]

        # Catalog modifier anomalies for this tenant
        catalog_anomalies = find_unfeasible_required_modifier_groups(db, int(tenant_id))

        # Print tokens & managed devices
        tokens = (
            db.query(PrintAgentToken)
            .filter(PrintAgentToken.restaurante_id == int(tenant_id), PrintAgentToken.ativo.is_(True))
            .all()
        )
        tokens_online = sum(1 for t in tokens if (s := _as_utc(t.last_seen_at)) is not None and s >= _as_utc(online_cutoff))
        legacy_stale_tokens = sum(1 for t in tokens if (s := _as_utc(t.last_seen_at)) is None or s < _as_utc(stale_7d_cutoff))

        print_jobs = (
            db.query(PrintJob)
            .filter(
                PrintJob.restaurante_id == int(tenant_id),
                PrintJob.status.in_(("pending", "claimed", "printing")),
            )
            .order_by(PrintJob.created_at.desc())
            .limit(100)
            .all()
        )
        pending_jobs = len(print_jobs)
        actionable_failed_jobs = int(
            db.query(func.count(PrintJob.id))
            .filter(
                PrintJob.restaurante_id == int(tenant_id),
                actionable_print_failure(_query_cutoff(db, retry_cutoff)),
            )
            .scalar()
            or 0
        )

        devices_count = 0
        devices_online = 0
        if _table_exists(db, "managed_devices"):
            devs = (
                db.query(ManagedDevice)
                .filter(ManagedDevice.restaurante_id == int(tenant_id), ManagedDevice.link_state != "revoked")
                .all()
            )
            devices_count = len(devs)
            devices_online = sum(1 for d in devs if (s := _as_utc(d.last_seen_at)) is not None and s >= _as_utc(online_cutoff))

        store_open_now = bool(schedule_is_open(rest.horarios_funcionamento, now=ref_now))

    shift_details = []
    stale_shift = False
    for sh in open_shifts:
        opened = _as_utc(sh.aberto_em)
        age_h = round((ref_now - opened).total_seconds() / 3600, 2) if opened else 0.0
        if age_h >= 24.0:
            stale_shift = True
        shift_details.append({"id": int(sh.id), "opened_at": _iso_or_none(opened), "age_hours": age_h})

    needs_attention = bool(
        stale_shift
        or actionable_failed_jobs > 0
        or catalog_anomalies
        or (store_open_now and pending_jobs > 0 and tokens_online == 0)
    )

    return {
        "exists": True,
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id),
        "status": "degraded" if needs_attention else "normal",
        "store_open_by_schedule": store_open_now,
        "cashier": {
            "open_shifts_count": len(open_shifts),
            "open_shifts": shift_details,
            "stale_shift_gt_24h": stale_shift,
            "recent_closed_shifts_count": len(closed_shifts),
            "pending_payment_comandas": pending_bill_comandas,
        },
        "kitchen": {
            "preparing_items": preparing_items,
            "ready_items": ready_items,
            "active_products_with_destino_nenhum": unrouted_products_count,
        },
        "inventory": {
            "ingredients_total": len(insumos),
            "out_of_stock_count": len(zero_stock),
            "below_minimum_count": len(below_min),
            "out_of_stock_sample": zero_stock[:10],
            "below_minimum_sample": below_min[:10],
        },
        "catalog_anomalies_count": len(catalog_anomalies),
        "printing_and_devices": {
            "active_print_tokens": len(tokens),
            "online_within_90s": tokens_online,
            "legacy_stale_tokens_gt_7d": legacy_stale_tokens,
            "managed_devices_total": devices_count,
            "managed_devices_online_90s": devices_online,
            "pending_or_printing_jobs": pending_jobs,
            "actionable_failed_jobs": actionable_failed_jobs,
            "physical_output_verified": False,
        },
        "coverage": {
            "source": "authoritative_database_readonly",
            "pii_included": False,
        },
    }


def _probe_release_endpoints() -> dict[str, Any]:
    now_mono = time.monotonic()
    with _RELEASE_CACHE_LOCK:
        cached = _RELEASE_PROBE_CACHE.get("release")
        if cached is not None and now_mono < cached[0]:
            return dict(cached[1])

    app_url = (os.getenv("KOMA_PUBLIC_APP_URL") or "https://app.komafood.com.br").strip().rstrip("/")
    frontend_info: dict[str, Any] = {"status": "source_unavailable", "sha": None}
    github_info: dict[str, Any] = {"status": "source_unavailable", "main_sha": None}

    try:
        with httpx.Client(timeout=2.0, follow_redirects=False) as client:
            fe_res = client.get(f"{app_url}/meta.json")
            if fe_res.status_code == 200:
                fe_data = fe_res.json()
                frontend_info = {
                    "status": "available",
                    "sha": str(fe_data.get("sha") or "")[:12] or None,
                    "built_at": fe_data.get("builtAt"),
                }
            else:
                frontend_info = {"status": "source_unavailable", "http_status": fe_res.status_code, "sha": None}

            gh_headers = {"Accept": "application/vnd.github+json", "User-Agent": "koma-mcp-v2"}
            gh_token = (os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or "").strip()
            if gh_token:
                gh_headers["Authorization"] = f"Bearer {gh_token}"
            gh_res = client.get(
                "https://api.github.com/repos/Georlan/sistema-gourmet-bistro/commits/main",
                headers=gh_headers,
            )
            if gh_res.status_code == 200:
                gh_data = gh_res.json()
                github_info = {
                    "status": "available",
                    "main_sha": str(gh_data.get("sha") or "")[:12] or None,
                }
            else:
                github_info = {"status": "source_unavailable", "http_status": gh_res.status_code, "main_sha": None}
    except httpx.HTTPError:
        pass

    result = {"frontend": frontend_info, "github": github_info}
    with _RELEASE_CACHE_LOCK:
        _RELEASE_PROBE_CACHE["release"] = (now_mono + _RELEASE_PROBE_TTL_SECONDS, result)
    return result


def get_release_status(
    db: Session,
    *,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Cross backend SHA, Alembic version, product contract, catalog version, frontend, and GitHub main."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)

    alembic_head: str | None = None
    if _table_exists(db, "alembic_version"):
        alembic_head = db.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar_one_or_none()

    backend_sha = _deployment_commit()
    contract = load_product_catalog()
    probes = _probe_release_endpoints()

    divergences: list[dict[str, Any]] = []
    main_sha = probes["github"].get("main_sha")
    fe_sha = probes["frontend"].get("sha")
    if backend_sha and main_sha and not main_sha.startswith(backend_sha) and not backend_sha.startswith(main_sha):
        divergences.append({
            "kind": "backend_vs_github_main",
            "backend_sha": backend_sha,
            "github_main_sha": main_sha,
            "note": "Commits que não alteram /backend/** podem ser pulados pelos watch-paths do Railway.",
        })
    if backend_sha and fe_sha and not fe_sha.startswith(backend_sha) and not backend_sha.startswith(fe_sha):
        divergences.append({
            "kind": "backend_vs_frontend",
            "backend_sha": backend_sha,
            "frontend_sha": fe_sha,
        })

    return {
        "status": "normal" if not divergences else "degraded",
        "observed_at": ref_now.isoformat(),
        "backend": {
            "runtime_sha": backend_sha,
            "alembic_head": str(alembic_head) if alembic_head else None,
            "mcp_catalog_version": MCP_CATALOG_VERSION,
            "product_contract_version": contract.get("version"),
            "oauth_issuer_configured": bool(os.getenv("KOMA_MCP_ISSUER")),
        },
        "frontend": probes["frontend"],
        "github": probes["github"],
        "divergences": divergences,
        "homologation_verified_by_deploy": False,
        "coverage": {
            "source": "authoritative_database_readonly_and_external_probes",
            "pii_included": False,
        },
    }


def build_guided_support_diagnosis(
    db: Session,
    tenant_id: int,
    *,
    area: str | None = None,
    incident_time: str | None = None,
    incident_ref: str | None = None,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Guided support triage combining self-diagnosis, incidents, playbooks, and safe deep links."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    normalized_area = str(area or "geral").strip().lower()

    with tenant_session_scope(db, int(tenant_id)):
        configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
        rest = db.query(Restaurante).filter(Restaurante.id == int(tenant_id)).one_or_none()
        if rest is None:
            return {"exists": False, "observed_at": ref_now.isoformat(), "tenant_id": int(tenant_id)}
        self_diag = build_tenant_self_diagnosis(db, int(tenant_id), now=ref_now)
        incidents = [
            inc for inc in _diagnose_tenant_incidents(db, tenant_id=int(tenant_id))
            if inc.source != IncidentSource.ASAAS_SAAS or inc.state != "resolved"
        ]

    floor = get_operations_floor_diagnostics(db, tenant_id, now=ref_now, statement_timeout_ms=statement_timeout_ms)
    billing = get_restaurant_billing_and_contract_summary(db, tenant_id, now=ref_now)

    proven_causes: list[dict[str, Any]] = []
    for issue in self_diag.get("issues", []) if isinstance(self_diag, dict) else []:
        proven_causes.append({
            "code": issue.get("code"),
            "severity": issue.get("severity"),
            "summary": mask_operational_text(str(issue.get("title") or issue.get("message") or "")),
            "source": "build_tenant_self_diagnosis",
        })

    hypotheses: list[dict[str, Any]] = []
    applicable_playbooks: list[dict[str, Any]] = []
    seen_pb: set[str] = set()
    for inc in incidents:
        if inc.hypothesis:
            hypotheses.append({
                "incident_id": inc.id,
                "source": inc.source.value,
                "severity": inc.severity.value,
                "hypothesis": mask_operational_text(inc.hypothesis),
                "verification_hint": mask_operational_text(inc.recovery_evidence_hint or ""),
            })
        if inc.playbook_key and inc.playbook_key in PLAYBOOK_CATALOG and inc.playbook_key not in seen_pb:
            seen_pb.add(inc.playbook_key)
            pb = PLAYBOOK_CATALOG[inc.playbook_key]
            applicable_playbooks.append({
                "key": pb["key"],
                "title": pb["title"],
                "verification_hint": pb["verification_hint"],
            })

    target_candidates = {
        "impressao": ["config_impressao", "caixa_turno_atual"],
        "pagamentos": ["online_pagamentos", "assinatura_meu_plano"],
        "delivery": ["online_entrega", "online_pedidos"],
        "entrega": ["online_entrega", "online_pedidos"],
        "cardapio": ["cardapio_produtos", "cardapio_complementos"],
        "caixa": ["caixa_turno_atual", "caixa_kanban"],
        "assinatura": ["assinatura_meu_plano", "assinatura_contrato_documentos"],
    }.get(normalized_area, ["config_implantacao", "caixa_turno_atual", "config_impressao"])

    support_links = [
        f"/ir/{target}" for target in target_candidates if target in CANONICAL_SUPPORT_IR_TARGETS
    ]

    pending_verifications = [
        "Confirmar saída física térmica localmente se o chamado envolver impressão."
        if normalized_area == "impressao" or floor["printing_and_devices"]["actionable_failed_jobs"] > 0
        else "Validar comportamento reportado no terminal do operador após aplicar ação."
    ]
    if incident_ref:
        pending_verifications.append(f"Cruzar referência '{mask_operational_text(incident_ref)}' com ops_trace_order.")

    return {
        "exists": True,
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id),
        "area": normalized_area,
        "incident_time": incident_time,
        "incident_ref": mask_operational_text(incident_ref) if incident_ref else None,
        "verified_evidence": {
            "saas_status": rest.saas_status,
            "plan": rest.plano,
            "subscription_status": (billing.get("subscription") or {}).get("status"),
            "store_open_by_schedule": floor.get("store_open_by_schedule"),
            "cashier_open_shifts": floor["cashier"]["open_shifts_count"],
            "print_agents_online_90s": floor["printing_and_devices"]["online_within_90s"],
            "actionable_failed_print_jobs": floor["printing_and_devices"]["actionable_failed_jobs"],
        },
        "proven_causes": proven_causes,
        "hypotheses": hypotheses,
        "pending_verifications": pending_verifications,
        "applicable_playbooks": applicable_playbooks,
        "support_links": support_links,
        "coverage": {
            "source": "authoritative_database_readonly",
            "pii_included": False,
        },
    }
