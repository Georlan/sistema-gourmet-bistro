"""Consumidor durável, econômico e tenant-scoped para inbox de marketplaces.

Orquestra descoberta de tenants com trabalho vencido, claim concorrente com
``FOR UPDATE SKIP LOCKED`` (PostgreSQL) e fallback atômico em SQLite, busca
externa fora de transação e commit único atômico para pedido + referência +
outbox + conclusão do envelope.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import logging
import math
from typing import Any, Callable, Optional

import httpx
from sqlalchemy import and_, case, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError, OperationalError, SQLAlchemyError
from sqlalchemy.orm import Session

logger = logging.getLogger("koma.marketplace.inbox")

from ..adapters.orders.ifood_event_payload import IfoodOrderEvent
from ..adapters.orders.ifood_status import IfoodOrderStatus, IfoodStatusDecision, IfoodStatusSnapshot, decide_ifood_status
from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.provider_adapter import resolve_external_reference
from ..application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding as IngressMerchantBinding,
    MarketplaceOrderIntake,
    UnauthorizedMarketplaceMerchantError,
    UnmappedMarketplaceItemError,
)
from ..database import TenantScopeError, _effective_tenant_id
from ..domain.orders.errors import OrderValidationError
from ..domain.orders.types import OrderStatus
from ..models import (
    IfoodInboxEvent,
    MarketplaceMerchantBinding as MarketplaceMerchantBindingModel,
)


class MarketplaceTransientError(RuntimeError):
    """Falha transitória de rede/provedor elegível a backoff exponencial."""


DetailsFetcher = Callable[[str, str, str], Optional[MarketplaceOrderIntake]]
BindingGuard = Callable[[Session], MarketplaceMerchantBindingModel]

_STATUS_EVENT_MAP: dict[str, OrderStatus] = {
    "CONFIRMED": OrderStatus.ACCEPTED,
    "SEPARATION_STARTED": OrderStatus.PREPARING,
    "PREPARATION_STARTED": OrderStatus.PREPARING,
    "READY_TO_PICKUP": OrderStatus.READY,
    "DISPATCHED": OrderStatus.DISPATCHED,
    "CONCLUDED": OrderStatus.COMPLETED,
    "CANCELLED": OrderStatus.CANCELLED,
}

_PLACED_CODES = frozenset({"PLACED", "PLC"})
_ORDER_NOT_FOUND = "ifood_order_404"
_DETAIL_RETRY_WINDOW = timedelta(minutes=10)


@dataclass(frozen=True)
class ClaimedInboxEvent:
    """Snapshot imutável de um evento reservado por um worker."""

    restaurante_id: int
    merchant_id: str
    event_id: str
    order_id: str
    code: str
    full_code: str
    occurred_at: datetime
    processing_status: str
    attempts: int
    locked_by: Optional[str]
    locked_at: Optional[datetime]
    received_at: datetime | None = None
    last_error: str | None = None


@dataclass(frozen=True)
class InboxEventProcessResult:
    """Resultado determinístico do processamento de um evento da inbox."""

    restaurante_id: int
    merchant_id: str
    event_id: str
    order_id: str
    status: str  # "completed" | "retry_scheduled" | "dead_letter" | "needs_review" | "lease_lost"
    created: bool = False
    deduplicated: bool = False
    applied_status: Optional[str] = None
    error: Optional[str] = None


def _utc_now(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


def _due_filter(now_utc: datetime, lease_cutoff: datetime):
    return or_(
        and_(
            IfoodInboxEvent.processing_status == "pending",
            or_(
                IfoodInboxEvent.next_attempt_at.is_(None),
                IfoodInboxEvent.next_attempt_at <= now_utc,
            ),
        ),
        and_(
            IfoodInboxEvent.processing_status == "processing",
            IfoodInboxEvent.locked_at.is_not(None),
            IfoodInboxEvent.locked_at <= lease_cutoff,
        ),
    )


def _require_tenant_scope(db: Session, restaurant_id: int) -> int:
    tenant_id = _effective_tenant_id(db)
    if tenant_id is None or int(tenant_id) != int(restaurant_id):
        raise TenantScopeError("Operação na inbox de marketplace fora do tenant da sessão.")
    return int(tenant_id)


def _missing_order(exc: Exception) -> bool:
    return isinstance(exc, IfoodAPIError) and exc.operation == "order" and exc.status == 404


def _detail_window_elapsed(event: ClaimedInboxEvent, now: datetime) -> bool:
    return event.received_at is None or now >= _utc_now(event.received_at) + _DETAIL_RETRY_WINDOW


def _format_error(exc: Exception) -> str:
    if _missing_order(exc):
        return _ORDER_NOT_FOUND
    # Database errors may carry the entire SQL payload, including customer data.
    if isinstance(exc, SQLAlchemyError):
        return f"{type(exc).__name__}: database_error"
    msg = str(exc).strip() or type(exc).__name__
    return f"{type(exc).__name__}: {msg}"[:1000]


def _normalize_error_code(exc: Exception) -> str:
    if isinstance(exc, UnmappedMarketplaceItemError):
        return "unmapped_item"
    if isinstance(exc, UnauthorizedMarketplaceMerchantError):
        return "unauthorized_binding"
    if isinstance(exc, OrderValidationError):
        return "validation_error"
    if isinstance(exc, IntegrityError):
        return "integrity_conflict"
    if isinstance(exc, IfoodAPIError):
        if exc.status == 429:
            return "transient_rate_limit"
        if exc.status is not None and exc.status >= 500:
            return "transient_upstream_5xx"
        if exc.status is None:
            return "transient_network"
        return f"provider_http_{exc.status}"
    if isinstance(exc, (httpx.TimeoutException, TimeoutError)):
        return "transient_timeout"
    if isinstance(exc, (httpx.NetworkError, ConnectionError, OperationalError, MarketplaceTransientError)):
        return "transient_network"
    return "unexpected_error"


def _ms_between(start: Optional[datetime], end: datetime) -> Optional[float]:
    if start is None:
        return None
    s = start.replace(tzinfo=timezone.utc) if start.tzinfo is None else start.astimezone(timezone.utc)
    e = end.replace(tzinfo=timezone.utc) if end.tzinfo is None else end.astimezone(timezone.utc)
    return round(max(0.0, (e - s).total_seconds() * 1000.0), 2)


def _emit_inbox_log(
    *,
    restaurant_id: int,
    channel: str,
    merchant_id: str,
    event_id: str,
    order_id: str,
    phase: str,
    attempt: int,
    result: str,
    normalized_error: Optional[str] = None,
    lag_ms: Optional[float] = None,
    queue_age_ms: Optional[float] = None,
    operator_id: Optional[str | int] = None,
) -> None:
    payload = {
        "event": "marketplace_inbox",
        "restaurante_id": int(restaurant_id),
        "channel": str(channel),
        "merchant_id": str(merchant_id),
        "event_id": str(event_id),
        "order_id": str(order_id),
        "phase": phase,
        "attempt": int(attempt),
        "result": result,
        "normalized_error": normalized_error,
        "lag_ms": lag_ms,
        "queue_age_ms": queue_age_ms,
    }
    if operator_id is not None:
        payload["operator_id"] = str(operator_id)
    logger.info(json.dumps(payload, ensure_ascii=False))


def _percentile_ms(values: list[float], pct: float) -> Optional[float]:
    if not values:
        return None
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 2)


def summarize_inbox_metrics(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: Optional[str] = None,
    window_hours: int = 24,
    limit: int = 500,
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """Calcula métricas sanitizadas da fila inbox para um tenant dentro de uma janela."""
    _require_tenant_scope(db, restaurant_id)
    now_utc = _utc_now(now)
    bounded_hours = max(1, int(window_hours))
    bounded_limit = max(1, min(2000, int(limit)))
    window_start = now_utc - timedelta(hours=bounded_hours)
    query = db.query(
        IfoodInboxEvent.processing_status, IfoodInboxEvent.attempts,
        IfoodInboxEvent.received_at, IfoodInboxEvent.completed_at,
    ).filter(
        IfoodInboxEvent.restaurante_id == int(restaurant_id),
        IfoodInboxEvent.received_at >= window_start,
    )
    if merchant_id is not None:
        query = query.filter(IfoodInboxEvent.merchant_id == merchant_id)
    rows = query.order_by(IfoodInboxEvent.received_at.desc(), IfoodInboxEvent.event_id).limit(bounded_limit + 1).all()
    truncated = len(rows) > bounded_limit
    rows = rows[:bounded_limit]

    backlog_ages: list[float] = []
    persist_to_processed: list[float] = []
    counts = {"pending": 0, "processing": 0, "completed": 0, "needs_review": 0, "dead_letter": 0}
    total_attempts = 0
    retries_count = 0

    for row in rows:
        status = str(row.processing_status or "pending")
        counts[status] = counts.get(status, 0) + 1
        attempts = int(row.attempts or 0)
        total_attempts += attempts
        if attempts > 1:
            retries_count += attempts - 1
        if status in {"pending", "processing"}:
            age = _ms_between(row.received_at, now_utc)
            if age is not None:
                backlog_ages.append(age)
        # completed_at mede o fim do processamento da inbox (não visibilidade no Caixa).
        if status == "completed" and row.completed_at is not None:
            proc = _ms_between(row.received_at, row.completed_at)
            if proc is not None:
                persist_to_processed.append(proc)

    return {
        "restaurant_id": int(restaurant_id),
        "window_hours": bounded_hours,
        "sampled_count": len(rows),
        "sample_limit": bounded_limit,
        "sample_truncated": truncated,
        "backlog_count": counts["pending"] + counts["processing"],
        "pending_count": counts["pending"],
        "processing_count": counts["processing"],
        "completed_count": counts["completed"],
        "needs_review_count": counts["needs_review"],
        "dead_letter_count": counts["dead_letter"],
        "retries_count": retries_count,
        "total_attempts": total_attempts,
        "queue_age_p50_ms": _percentile_ms(backlog_ages, 50),
        "queue_age_p95_ms": _percentile_ms(backlog_ages, 95),
        "queue_age_p99_ms": _percentile_ms(backlog_ages, 99),
        "persist_to_processed_p50_ms": _percentile_ms(persist_to_processed, 50),
        "persist_to_processed_p95_ms": _percentile_ms(persist_to_processed, 95),
        "persist_to_processed_p99_ms": _percentile_ms(persist_to_processed, 99),
    }


def _is_transient_error(exc: Exception) -> bool:
    if isinstance(exc, (UnmappedMarketplaceItemError, UnauthorizedMarketplaceMerchantError, OrderValidationError, ValueError)):
        return False
    if isinstance(exc, IfoodAPIError):
        return exc.status is None or exc.status == 429 or exc.status >= 500
    if isinstance(
        exc,
        (
            MarketplaceTransientError,
            TimeoutError,
            ConnectionError,
            httpx.TimeoutException,
            httpx.NetworkError,
            OperationalError,
        ),
    ):
        return True
    return True


def _to_claimed(row: Any) -> ClaimedInboxEvent:
    return ClaimedInboxEvent(
        restaurante_id=int(row.restaurante_id),
        merchant_id=str(row.merchant_id),
        event_id=str(row.event_id),
        order_id=str(row.order_id),
        code=str(row.code),
        full_code=str(row.full_code),
        occurred_at=row.occurred_at,
        processing_status=str(row.processing_status),
        attempts=int(row.attempts),
        locked_by=row.locked_by,
        locked_at=row.locked_at,
        received_at=row.received_at,
        last_error=row.last_error,
    )


def discover_due_tenants(
    db: Session,
    *,
    now: Optional[datetime] = None,
    lease_seconds: int = 60,
    limit: int = 100,
) -> list[int]:
    """Descobre tenants com eventos pendentes vencidos ou com lease expirado.

    Quando não há trabalho vencido, retorna ``[]`` sem disparar chamadas HTTP.
    """
    if limit <= 0:
        return []
    now_utc = _utc_now(now)
    lease_cutoff = now_utc - timedelta(seconds=max(1, int(lease_seconds)))
    if db.get_bind().dialect.name == "postgresql":
        return list(db.scalars(
            text("SELECT id FROM koma_internal.marketplace_inbox_due_restaurants(:due, :stale, :limit)"),
            {"due": now_utc, "stale": lease_cutoff, "limit": limit},
        ))
    stmt = (
        select(IfoodInboxEvent.restaurante_id)
        .where(_due_filter(now_utc, lease_cutoff))
        .group_by(IfoodInboxEvent.restaurante_id)
        .order_by(func.min(IfoodInboxEvent.occurred_at).asc(), IfoodInboxEvent.restaurante_id.asc())
        .limit(limit)
    )
    return [int(rid) for rid in db.scalars(stmt).all()]


def claim_due_events(
    db: Session,
    *,
    restaurant_id: int,
    worker_id: str,
    merchant_id: str | None = None,
    batch_size: int = 10,
    lease_seconds: int = 60,
    now: Optional[datetime] = None,
) -> list[ClaimedInboxEvent]:
    """Reserva lote de eventos vencidos para um worker e faz commit imediato.

    Usa ``FOR UPDATE SKIP LOCKED`` no PostgreSQL e atualização condicional
    atômica no SQLite, liberando os locks de linha antes de qualquer chamada HTTP.
    """
    _require_tenant_scope(db, restaurant_id)
    clean_worker = str(worker_id).strip()
    if not clean_worker:
        raise ValueError("worker_id é obrigatório para reservar eventos.")
    if batch_size <= 0:
        return []

    now_utc = _utc_now(now)
    lease_cutoff = now_utc - timedelta(seconds=max(1, int(lease_seconds)))
    dialect = db.get_bind().dialect.name

    claimed: list[ClaimedInboxEvent] = []
    if dialect == "postgresql":
        rows = db.execute(
            text(
                """
                WITH due AS (
                    SELECT restaurante_id, merchant_id, event_id
                    FROM ifood_inbox_events
                    WHERE restaurante_id = :rid
                      AND (CAST(:merchant AS text) IS NULL OR merchant_id = :merchant)
                      AND (
                          (processing_status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= :now))
                          OR (processing_status = 'processing' AND locked_at IS NOT NULL AND locked_at <= :lease_cutoff)
                      )
                    ORDER BY occurred_at ASC, received_at ASC, event_id ASC
                    LIMIT :batch_size
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE ifood_inbox_events AS e
                SET processing_status = 'processing',
                    locked_by = :worker_id,
                    locked_at = :now,
                    attempts = e.attempts + 1
                FROM due
                WHERE e.restaurante_id = due.restaurante_id
                  AND e.merchant_id = due.merchant_id
                  AND e.event_id = due.event_id
                RETURNING e.restaurante_id, e.merchant_id, e.event_id, e.order_id,
                          e.code, e.full_code, e.occurred_at, e.received_at, e.processing_status,
                          e.attempts, e.locked_by, e.locked_at, e.last_error
                """
            ),
            {
                "rid": int(restaurant_id),
                "merchant": merchant_id,
                "now": now_utc,
                "lease_cutoff": lease_cutoff,
                "batch_size": int(batch_size),
                "worker_id": clean_worker,
            },
        ).all()
        if rows:
            db.commit()
            # UPDATE ... RETURNING does not preserve the order of the SKIP LOCKED selection.
            rows.sort(key=lambda row: (row.occurred_at, row.received_at, row.event_id))
            claimed = [_to_claimed(row) for row in rows]
        else:
            db.rollback()
        return claimed

    # Fallback SQLite: seleção de candidatos + UPDATE condicional atômico por chave primária
    candidates = db.scalars(
        select(IfoodInboxEvent)
        .where(
            IfoodInboxEvent.restaurante_id == int(restaurant_id),
            IfoodInboxEvent.merchant_id == merchant_id if merchant_id is not None else True,
            _due_filter(now_utc, lease_cutoff),
        )
        .order_by(
            IfoodInboxEvent.occurred_at.asc(),
            IfoodInboxEvent.received_at.asc(),
            IfoodInboxEvent.event_id.asc(),
        )
        .limit(int(batch_size))
    ).all()

    if not candidates:
        db.rollback()
        return []

    for cand in candidates:
        orig_attempts = int(cand.attempts)
        res = db.execute(
            update(IfoodInboxEvent)
            .where(
                IfoodInboxEvent.restaurante_id == cand.restaurante_id,
                IfoodInboxEvent.merchant_id == cand.merchant_id,
                IfoodInboxEvent.event_id == cand.event_id,
                _due_filter(now_utc, lease_cutoff),
            )
            .values(
                processing_status="processing",
                locked_by=clean_worker,
                locked_at=now_utc,
                attempts=IfoodInboxEvent.attempts + 1,
            )
            .execution_options(synchronize_session=False)
        )
        if res.rowcount == 1:
            claimed.append(
                ClaimedInboxEvent(
                    restaurante_id=int(cand.restaurante_id),
                    merchant_id=str(cand.merchant_id),
                    event_id=str(cand.event_id),
                    order_id=str(cand.order_id),
                    code=str(cand.code),
                    full_code=str(cand.full_code),
                    occurred_at=cand.occurred_at,
                    processing_status="processing",
                    attempts=orig_attempts + 1,
                    locked_by=clean_worker,
                    locked_at=now_utc,
                    received_at=cand.received_at,
                    last_error=cand.last_error,
                )
            )
    if claimed:
        db.commit()
    else:
        db.rollback()
    return claimed


def _resolve_active_binding(
    db: Session,
    *,
    restaurant_id: int,
    provider: str,
    merchant_id: str,
    binding_guard: BindingGuard | None = None,
) -> Optional[IngressMerchantBinding]:
    row = binding_guard(db) if binding_guard else (
        db.query(MarketplaceMerchantBindingModel)
        .filter(
            MarketplaceMerchantBindingModel.restaurante_id == int(restaurant_id),
            MarketplaceMerchantBindingModel.provider == provider.strip().lower(),
            MarketplaceMerchantBindingModel.merchant_id == str(merchant_id).strip(),
            MarketplaceMerchantBindingModel.active.is_(True),
        )
        .first()
    )
    if (row is None or not row.active or row.restaurante_id != restaurant_id
            or row.provider != provider or row.merchant_id != merchant_id):
        return None
    return IngressMerchantBinding(
        provider=row.provider,
        merchant_id=row.merchant_id,
        restaurant_id=int(row.restaurante_id),
        active=bool(row.active),
        auto_accept=bool(row.auto_accept),
    )


def _finalize_inbox_event(
    db: Session,
    event: ClaimedInboxEvent,
    *,
    processing_status: str,
    next_attempt_at: Optional[datetime] = None,
    last_error: Optional[str] = None,
    completed_at: Optional[datetime] = None,
) -> bool:
    res = db.execute(
        update(IfoodInboxEvent)
        .where(
            IfoodInboxEvent.restaurante_id == event.restaurante_id,
            IfoodInboxEvent.merchant_id == event.merchant_id,
            IfoodInboxEvent.event_id == event.event_id,
            IfoodInboxEvent.processing_status == "processing",
            IfoodInboxEvent.locked_by == event.locked_by,
            # A restarted worker may reuse a name. Only this claim may settle.
            IfoodInboxEvent.attempts == event.attempts,
            IfoodInboxEvent.locked_at == event.locked_at,
        )
        .values(
            processing_status=processing_status,
            next_attempt_at=next_attempt_at,
            locked_by=None,
            locked_at=None,
            last_error=last_error,
            completed_at=completed_at,
        )
    )
    return res.rowcount == 1


def _handle_failure(
    db: Session,
    event: ClaimedInboxEvent,
    exc: Exception,
    *,
    max_attempts: int,
    base_backoff_seconds: int,
    max_backoff_seconds: int,
    now_utc: datetime,
) -> InboxEventProcessResult:
    if db.in_transaction():
        db.rollback()

    err_msg = _format_error(exc)
    norm_err = _normalize_error_code(exc)
    lag_ms = _ms_between(event.occurred_at, now_utc)
    missing = _missing_order(exc)
    if _is_transient_error(exc) or (missing and not _detail_window_elapsed(event, now_utc)):
        if event.attempts >= (min(max_attempts, 5) if missing else max_attempts):
            updated = _finalize_inbox_event(
                db,
                event,
                processing_status="dead_letter",
                next_attempt_at=None,
                last_error=err_msg,
                completed_at=None,
            )
            if not updated:
                db.rollback()
                return InboxEventProcessResult(
                    restaurante_id=event.restaurante_id,
                    merchant_id=event.merchant_id,
                    event_id=event.event_id,
                    order_id=event.order_id,
                    status="lease_lost",
                    error=err_msg,
                )
            db.commit()
            _emit_inbox_log(
                restaurant_id=event.restaurante_id,
                channel="marketplace",
                merchant_id=event.merchant_id,
                event_id=event.event_id,
                order_id=event.order_id,
                phase="apply",
                attempt=event.attempts,
                result="dead_letter",
                normalized_error=norm_err,
                lag_ms=lag_ms,
            )
            return InboxEventProcessResult(
                restaurante_id=event.restaurante_id,
                merchant_id=event.merchant_id,
                event_id=event.event_id,
                order_id=event.order_id,
                status="dead_letter",
                error=err_msg,
            )

        backoff = min(
            max(1, int(max_backoff_seconds)),
            max(1, int(base_backoff_seconds)) * (2 ** max(0, event.attempts - 1)),
        )
        if isinstance(exc, IfoodAPIError) and exc.retry_after is not None:
            # Parsed by the HTTP adapter as bounded delta-seconds.
            backoff = max(backoff, int(exc.retry_after))
        next_attempt = now_utc + timedelta(seconds=backoff)
        updated = _finalize_inbox_event(
            db,
            event,
            processing_status="pending",
            next_attempt_at=next_attempt,
            last_error=err_msg,
            completed_at=None,
        )
        if not updated:
            db.rollback()
            return InboxEventProcessResult(
                restaurante_id=event.restaurante_id,
                merchant_id=event.merchant_id,
                event_id=event.event_id,
                order_id=event.order_id,
                status="lease_lost",
                error=err_msg,
            )
        db.commit()
        _emit_inbox_log(
            restaurant_id=event.restaurante_id,
            channel="marketplace",
            merchant_id=event.merchant_id,
            event_id=event.event_id,
            order_id=event.order_id,
            phase="apply",
            attempt=event.attempts,
            result="retry_scheduled",
            normalized_error=norm_err,
            lag_ms=lag_ms,
        )
        return InboxEventProcessResult(
            restaurante_id=event.restaurante_id,
            merchant_id=event.merchant_id,
            event_id=event.event_id,
            order_id=event.order_id,
            status="retry_scheduled",
            error=err_msg,
        )

    updated = _finalize_inbox_event(
        db,
        event,
        processing_status="needs_review",
        next_attempt_at=None,
        last_error=err_msg,
        completed_at=None,
    )
    if not updated:
        db.rollback()
        return InboxEventProcessResult(
            restaurante_id=event.restaurante_id,
            merchant_id=event.merchant_id,
            event_id=event.event_id,
            order_id=event.order_id,
            status="lease_lost",
            error=err_msg,
        )
    db.commit()
    _emit_inbox_log(
        restaurant_id=event.restaurante_id,
        channel="marketplace",
        merchant_id=event.merchant_id,
        event_id=event.event_id,
        order_id=event.order_id,
        phase="apply",
        attempt=event.attempts,
        result="needs_review",
        normalized_error=norm_err,
        lag_ms=lag_ms,
    )
    return InboxEventProcessResult(
        restaurante_id=event.restaurante_id,
        merchant_id=event.merchant_id,
        event_id=event.event_id,
        order_id=event.order_id,
        status="needs_review",
        error=err_msg,
    )


def _confirm_ifood_event(db: Session, event: ClaimedInboxEvent) -> bool:
    ref = resolve_external_reference(db, event.restaurante_id, "ifood", event.order_id, merchant_id=event.merchant_id)
    if ref is None:
        raise MarketplaceTransientError("O pedido do evento de status ainda não foi importado.")
    db.refresh(ref, with_for_update=True)
    meta = dict(ref.raw_payload or {})
    sync = dict(meta.get("external_sync") or {})
    status = IfoodOrderStatus(str(sync.get("external_status") or "placed").upper())
    previous_time = sync.get("external_confirmed_at")
    previous = IfoodStatusSnapshot(status, datetime.fromisoformat(previous_time) if previous_time
                                   else datetime.min.replace(tzinfo=timezone.utc))
    incoming = IfoodOrderEvent(event.event_id, event.merchant_id, event.order_id, event.code,
                               event.full_code, _utc_now(event.occurred_at), None, None)
    decision, snapshot = decide_ifood_status(previous, incoming)
    if decision == IfoodStatusDecision.RECONCILE:
        raise OrderValidationError("ifood_external_status_conflict")
    command = {"CONFIRMED": "confirm", "PREPARATION_STARTED": "start_preparation",
               "SEPARATION_STARTED": "start_preparation", "READY_TO_PICKUP": "ready_to_pickup",
               "DISPATCHED": "dispatch", "CANCELLED": "request_cancellation"}.get(event.full_code)
    commands = dict(sync.get("commands") or {})
    if command in commands:
        commands[command] = {"status": "confirmed", "event_id": event.event_id}
        sync["commands"] = commands
        if sync.get("outbound_command") == command:
            sync.update(outbound_status="confirmed", last_error=None)
    if decision == IfoodStatusDecision.ADVANCE:
        sync.update(external_status=snapshot.status.value.lower(), external_event_id=event.event_id,
                    external_confirmed_at=snapshot.occurred_at.isoformat())
    ref.raw_payload = {**meta, "external_sync": sync}
    return decision == IfoodStatusDecision.ADVANCE


def process_claimed_event(
    db: Session,
    event: ClaimedInboxEvent,
    *,
    details_fetcher: DetailsFetcher,
    provider: str = "ifood",
    binding_guard: BindingGuard | None = None,
    stop_on_error: tuple[type[Exception], ...] = (),
    max_attempts: int = 5,
    base_backoff_seconds: int = 10,
    max_backoff_seconds: int = 300,
    now: Optional[datetime] = None,
) -> InboxEventProcessResult:
    """Processa um evento já reservado: busca externa fora da transação e commit único."""
    _require_tenant_scope(db, event.restaurante_id)
    now_utc = _utc_now(now)
    provider_clean = provider.strip().lower()
    full_code_upper = event.full_code.strip().upper()
    code_upper = event.code.strip().upper()

    is_placed = full_code_upper in _PLACED_CODES or code_upper in _PLACED_CODES
    target_status = _STATUS_EVENT_MAP.get(full_code_upper)

    # 1. Busca externa estritamente FORA de transação aberta
    intake: Optional[MarketplaceOrderIntake] = None
    if is_placed:
        if db.in_transaction():
            db.rollback()
        try:
            # Um evento já reservado pode sobreviver à revogação. Não buscar
            # dados do cliente sem vínculo. A gravação revalida após a rede.
            if _resolve_active_binding(
                db, restaurant_id=event.restaurante_id,
                provider=provider_clean, merchant_id=event.merchant_id,
                binding_guard=binding_guard,
            ) is None:
                raise UnauthorizedMarketplaceMerchantError("Vínculo ausente ou inativo.")
            db.rollback()
            if event.last_error == _ORDER_NOT_FOUND and _detail_window_elapsed(event, now_utc):
                raise OrderValidationError("ifood_order_404_window_expired")
            intake = details_fetcher(provider_clean, event.merchant_id, event.order_id)
        except Exception as exc:
            outcome = _handle_failure(
                db,
                event,
                exc,
                max_attempts=max_attempts,
                base_backoff_seconds=base_backoff_seconds,
                max_backoff_seconds=max_backoff_seconds,
                now_utc=_utc_now(now),
            )
            # A supervised poller must stop on an upstream error even when the
            # detail fetch failed after ACK. Remaining claims expire normally.
            if isinstance(exc, stop_on_error) and not _missing_order(exc):
                raise
            return outcome

    def complete() -> bool:
        updated = _finalize_inbox_event(
            db, event, processing_status="completed", completed_at=_utc_now(now),
        )
        if updated and is_placed and provider_clean == "ifood" and binding_guard is not None:
            from .ifood_order_recovery import clear_recovery

            clear_recovery(db, restaurant_id=event.restaurante_id, merchant_id=event.merchant_id,
                           order_id=event.order_id)
        return updated

    # 2. Transação única atômica: binding + ingestão/status + conclusão da inbox
    try:
        binding = _resolve_active_binding(
            db,
            restaurant_id=event.restaurante_id,
            provider=provider_clean,
            merchant_id=event.merchant_id,
            binding_guard=binding_guard,
        )
        if binding is None:
            raise UnauthorizedMarketplaceMerchantError(
                f"Vínculo inativo, ausente ou de outro tenant para {provider_clean}:{event.merchant_id}."
            )

        created = False
        deduplicated = False
        applied_status: Optional[str] = None

        if is_placed and intake is not None:
            if intake.external_order_id.strip() != event.order_id.strip():
                raise OrderValidationError("Detalhes externos não correspondem ao pedido do evento.")
            result = MarketplaceIngressService.ingest_order(
                db,
                intake,
                binding=binding,
                commit=False,
                broadcast=True,
            )
            created = result.created
            deduplicated = result.deduplicated
        elif is_placed:
            # A replay can carry a new event ID. Do not fetch an already imported
            # order again or trust a missing detail without an exact reference.
            ref = resolve_external_reference(
                db, event.restaurante_id, provider_clean, event.order_id, merchant_id=event.merchant_id,
            ) if binding_guard is not None else None
            if ref is None or ref.merchant_id != event.merchant_id:
                raise OrderValidationError("Detalhes do pedido não retornados pelo provedor.")
            deduplicated = True
        elif target_status is not None and (provider_clean != "ifood" or _confirm_ifood_event(db, event)):
            status_res = MarketplaceIngressService.apply_external_status(
                db,
                provider=provider_clean,
                merchant_id=event.merchant_id,
                external_order_id=event.order_id,
                target_status=target_status,
                binding=binding,
                reason=f"Evento externo {full_code_upper}",
                commit=False,
            )
            if status_res.get("reason") == "reference_not_found":
                raise MarketplaceTransientError("O pedido do evento de status ainda não foi importado.")
            applied_status = str(status_res.get("current_status") or status_res.get("reason") or "")

        if not complete():
            db.rollback()
            return InboxEventProcessResult(
                restaurante_id=event.restaurante_id,
                merchant_id=event.merchant_id,
                event_id=event.event_id,
                order_id=event.order_id,
                status="lease_lost",
            )

        db.commit()
        _emit_inbox_log(
            restaurant_id=event.restaurante_id,
            channel=provider_clean,
            merchant_id=event.merchant_id,
            event_id=event.event_id,
            order_id=event.order_id,
            phase="apply",
            attempt=event.attempts,
            result="deduplicated" if deduplicated else "completed",
            lag_ms=_ms_between(event.occurred_at, now_utc),
        )
        return InboxEventProcessResult(
            restaurante_id=event.restaurante_id,
            merchant_id=event.merchant_id,
            event_id=event.event_id,
            order_id=event.order_id,
            status="completed",
            created=created,
            deduplicated=deduplicated,
            applied_status=applied_status,
        )
    except IntegrityError as exc:
        db.rollback()
        existing_ref = resolve_external_reference(
            db=db,
            restaurant_id=event.restaurante_id,
            provider=provider_clean,
            external_order_id=event.order_id,
            merchant_id=event.merchant_id,
        ) if is_placed else None
        if existing_ref is not None and existing_ref.merchant_id == event.merchant_id:
            if binding_guard is not None:
                binding_guard(db)
            if complete():
                db.commit()
                return InboxEventProcessResult(
                    restaurante_id=event.restaurante_id,
                    merchant_id=event.merchant_id,
                    event_id=event.event_id,
                    order_id=event.order_id,
                    status="completed",
                    created=False,
                    deduplicated=True,
                )
            db.rollback()
            return InboxEventProcessResult(
                restaurante_id=event.restaurante_id,
                merchant_id=event.merchant_id,
                event_id=event.event_id,
                order_id=event.order_id,
                status="lease_lost",
            )
        return _handle_failure(
            db,
            event,
            exc,
            max_attempts=max_attempts,
            base_backoff_seconds=base_backoff_seconds,
            max_backoff_seconds=max_backoff_seconds,
            now_utc=now_utc,
        )
    except Exception as exc:
        if isinstance(exc, stop_on_error):
            db.rollback()
            raise
        return _handle_failure(
            db,
            event,
            exc,
            max_attempts=max_attempts,
            base_backoff_seconds=base_backoff_seconds,
            max_backoff_seconds=max_backoff_seconds,
            now_utc=now_utc,
        )


def consume_tenant_inbox(
    db: Session,
    *,
    restaurant_id: int,
    worker_id: str,
    details_fetcher: DetailsFetcher,
    provider: str = "ifood",
    merchant_id: str | None = None,
    binding_guard: BindingGuard | None = None,
    stop_on_error: tuple[type[Exception], ...] = (),
    batch_size: int = 10,
    lease_seconds: int = 60,
    max_attempts: int = 5,
    base_backoff_seconds: int = 10,
    max_backoff_seconds: int = 300,
    now: Optional[datetime] = None,
) -> list[InboxEventProcessResult]:
    """Reserva e processa até ``batch_size`` eventos vencidos de um tenant."""
    claimed = claim_due_events(
        db,
        restaurant_id=restaurant_id,
        worker_id=worker_id,
        merchant_id=merchant_id,
        batch_size=batch_size,
        lease_seconds=lease_seconds,
        now=now,
    )
    if not claimed:
        return []
    return [
        process_claimed_event(
            db,
            event,
            details_fetcher=details_fetcher,
            provider=provider,
            binding_guard=binding_guard,
            stop_on_error=stop_on_error,
            max_attempts=max_attempts,
            base_backoff_seconds=base_backoff_seconds,
            max_backoff_seconds=max_backoff_seconds,
            now=now,
        )
        for event in claimed
    ]


def run_inbox_cycle(
    session_factory: Callable[..., Session],
    *,
    worker_id: str,
    details_fetcher: DetailsFetcher,
    provider: str = "ifood",
    tenant_limit: int = 100,
    batch_size: int = 10,
    lease_seconds: int = 60,
    max_attempts: int = 5,
    base_backoff_seconds: int = 10,
    max_backoff_seconds: int = 300,
    now: Optional[datetime] = None,
) -> dict[int, list[InboxEventProcessResult]]:
    """Executa um ciclo completo: descobre tenants vencidos e consome em escopo isolado."""
    with session_factory() as discovery_db:
        due_tenants = discover_due_tenants(
            discovery_db,
            now=now,
            lease_seconds=lease_seconds,
            limit=tenant_limit,
        )
    if not due_tenants:
        return {}

    outcomes: dict[int, list[InboxEventProcessResult]] = {}
    for rid in due_tenants:
        with session_factory(restaurante_id=rid) as tenant_db:
            outcomes[rid] = consume_tenant_inbox(
                tenant_db,
                restaurant_id=rid,
                worker_id=worker_id,
                details_fetcher=details_fetcher,
                provider=provider,
                batch_size=batch_size,
                lease_seconds=lease_seconds,
                max_attempts=max_attempts,
                base_backoff_seconds=base_backoff_seconds,
                max_backoff_seconds=max_backoff_seconds,
                now=now,
            )
    return outcomes


def reprocess_inbox_event(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    event_id: str,
    operator_id: Optional[str | int] = None,
    reason: Optional[str] = None,
    commit: bool = True,
) -> bool:
    """Reabilita um evento em ``needs_review`` ou ``dead_letter`` com auditoria explícita."""
    _require_tenant_scope(db, restaurant_id)
    res = db.execute(
        update(IfoodInboxEvent)
        .where(
            IfoodInboxEvent.restaurante_id == int(restaurant_id),
            IfoodInboxEvent.merchant_id == str(merchant_id).strip(),
            IfoodInboxEvent.event_id == str(event_id).strip(),
            IfoodInboxEvent.processing_status.in_(("needs_review", "dead_letter")),
        )
        .values(
            processing_status="pending",
            next_attempt_at=None,
            locked_by=None,
            locked_at=None,
            last_error=None,
            completed_at=None,
            attempts=0,
        )
    )
    if commit:
        db.commit()
    if res.rowcount == 1:
        _emit_inbox_log(
            restaurant_id=int(restaurant_id),
            channel="marketplace",
            merchant_id=str(merchant_id).strip(),
            event_id=str(event_id).strip(),
            order_id="reprocess",
            phase="reprocess",
            attempt=0,
            result="requeued",
            normalized_error=str(reason or "manual_reprocess")[:120],
            operator_id=operator_id,
        )
    return res.rowcount == 1
