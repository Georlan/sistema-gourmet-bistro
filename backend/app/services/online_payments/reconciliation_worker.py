from __future__ import annotations

import asyncio
import datetime
import logging
import os
import threading
import time
from sqlalchemy import or_, text
from sqlalchemy.orm import Session

from ...database import SessionLocal, tenant_session_scope
from ...models import OnlinePaymentIntent, RestaurantPaymentAccount
from ...websocket_manager import manager
from ..worker_telemetry import record_worker_cycle_async
from .pagbank.provider import PagBankError
from .service import (
    UNRESOLVED_ONLINE_PAYMENT_STATUSES,
    OnlinePaymentOriginalShiftError,
    OnlinePaymentService,
    OnlinePaymentValidationError,
)

logger = logging.getLogger("koma.online_payment_reconciliation")

_PAGBANK_REVIEW_MESSAGE = "Divergência financeira na consulta ao PagBank; revisão necessária."


def discover_active_tenant_ids(db: Session) -> list[int]:
    """Retorna IDs de restaurantes ativos com isolamento seguro."""
    bind = db.get_bind()
    if bind and bind.dialect.name == "postgresql":
        result = db.execute(
            text("SELECT id FROM koma_internal.list_public_restaurants()")
        ).scalars().all()
    else:
        result = db.execute(
            text("SELECT id FROM restaurantes")
        ).scalars().all()
    return [int(rid) for rid in result if rid is not None and int(rid) > 0]


# Process-local pagination cursor. Cross-instance financial deduplication remains
# authoritative in claim_poll_reconciliation's atomic database update.
_last_scanned_tenant_id = 0
_SWEEP_SUMMARY_LOCK = threading.Lock()
_LAST_SWEEP_SUMMARY: dict[str, object] = {"handled_errors": 0, "error_codes": []}


def _record_sweep_summary(handled_errors: int, error_codes: list[str]) -> None:
    with _SWEEP_SUMMARY_LOCK:
        _LAST_SWEEP_SUMMARY["handled_errors"] = int(handled_errors)
        _LAST_SWEEP_SUMMARY["error_codes"] = list(error_codes[:5])


def consume_last_reconciliation_summary() -> dict[str, object]:
    """Lê e zera o resumo limitado de falhas tratadas na última varredura."""
    with _SWEEP_SUMMARY_LOCK:
        summary = {
            "handled_errors": int(_LAST_SWEEP_SUMMARY.get("handled_errors") or 0),
            "error_codes": list(_LAST_SWEEP_SUMMARY.get("error_codes") or []),
        }
        _LAST_SWEEP_SUMMARY["handled_errors"] = 0
        _LAST_SWEEP_SUMMARY["error_codes"] = []
        return summary


def _allowed_reconciliation_tenants() -> set[int]:
    """Fail closed: new autonomous reconciliation needs explicit tenant opt-in."""
    raw = os.getenv("ONLINE_PAYMENT_RECONCILIATION_TENANT_IDS", "")
    values = [part.strip() for part in raw.split(",") if part.strip()]
    if any(not value.isdecimal() or int(value) < 1 for value in values):
        logger.error("Invalid ONLINE_PAYMENT_RECONCILIATION_TENANT_IDS; sweep disabled")
        return set()
    return {int(value) for value in values}


def reconcile_pending_intents(
    *, max_per_tenant: int = 3, max_tenants_per_sweep: int = 8
) -> int:
    """Bounded, fair, tenant-scoped payment recovery independent of the browser.

    A tenant must opt in explicitly. Repeatedly selecting the oldest 10 intents
    starves newer orders, so prioritize those not yet queried and rotate both
    tenants and pending intents on each pass.
    """
    global _last_scanned_tenant_id
    if max_per_tenant < 1 or max_tenants_per_sweep < 1:
        raise ValueError("Reconciliation sweep limits must be positive")

    allowed_tenants = _allowed_reconciliation_tenants()
    connected_onboarding = os.getenv('ONLINE_PAYMENT_RECONCILIATION_CONNECTED_TENANTS_ENABLED', '') == 'true'
    if not allowed_tenants and not connected_onboarding:
        return 0

    now = datetime.datetime.now(datetime.timezone.utc)
    cutoff_created = now - datetime.timedelta(hours=72)
    total_reconciled = 0
    handled_errors = 0
    error_codes: list[str] = []

    def _note_handled_error(code: str) -> None:
        nonlocal handled_errors
        handled_errors += 1
        if code and code not in error_codes and len(error_codes) < 5:
            error_codes.append(code)

    from ...database_diagnostics import db_operation_scope

    with db_operation_scope("worker:online_payment_reconciliation"):
        with SessionLocal() as scan_db:
            available_ids = discover_active_tenant_ids(scan_db)
    tenant_ids = sorted({rid for rid in available_ids if connected_onboarding or rid in allowed_tenants})
    if not tenant_ids:
        _record_sweep_summary(0, [])
        return 0

    # Round-robin avoids starving later restaurants when the number of
    # connected stores exceeds the per-cycle budget.
    ordered_ids = (
        [rid for rid in tenant_ids if rid > _last_scanned_tenant_id]
        + [rid for rid in tenant_ids if rid <= _last_scanned_tenant_id]
    )
    selected_ids = ordered_ids[:max_tenants_per_sweep]
    _last_scanned_tenant_id = selected_ids[-1]

    with db_operation_scope("worker:online_payment_reconciliation"):
        for rid in selected_ids:
            try:
                intent_targets: list[tuple[str, str]] = []
                with SessionLocal() as db:
                    with tenant_session_scope(db, rid):
                        has_active_account = db.query(RestaurantPaymentAccount.id).filter(
                            RestaurantPaymentAccount.restaurante_id == rid,
                            RestaurantPaymentAccount.status == "active",
                        ).first()
                        if not has_active_account:
                            continue
                        if rid not in allowed_tenants:
                            # General enrollment is only for one usable automatic
                            # receiver. Never query money for Sandbox or ambiguous
                            # connections through this production release switch.
                            accounts = db.query(RestaurantPaymentAccount).filter(
                                RestaurantPaymentAccount.restaurante_id == rid,
                                RestaurantPaymentAccount.status == 'active').all()
                            if (len(accounts) != 1
                                or accounts[0].provider == 'pagbank' and accounts[0].provider_environment != 'production'
                                or not OnlinePaymentService.has_active_account(db, rid)):
                                continue

                        intents = (
                            db.query(OnlinePaymentIntent.id, OnlinePaymentIntent.provider)
                            .filter(
                                OnlinePaymentIntent.restaurante_id == rid,
                                OnlinePaymentIntent.status.in_(("created", "pending", "error")),
                                OnlinePaymentIntent.provider.in_(("pagbank", "mercado_pago")),
                                OnlinePaymentIntent.external_payment_id.isnot(None),
                                OnlinePaymentIntent.created_at >= cutoff_created,
                            )
                            .order_by(
                                OnlinePaymentIntent.reconciliation_attempted_at.asc().nullsfirst(),
                                OnlinePaymentIntent.created_at.asc(),
                                OnlinePaymentIntent.id.asc(),
                            )
                            .limit(max_per_tenant)
                            .all()
                        )
                        intent_targets = [(str(row.id), str(row.provider)) for row in intents]

                for intent_id, provider_name in intent_targets:
                    with SessionLocal() as db:
                        with tenant_session_scope(db, rid):
                            intent = db.query(OnlinePaymentIntent).filter(
                                OnlinePaymentIntent.restaurante_id == rid,
                                OnlinePaymentIntent.id == intent_id,
                            ).first()
                            if intent is None:
                                continue
                            try:
                                if not OnlinePaymentService.claim_poll_reconciliation(db, intent):
                                    continue
                                account = OnlinePaymentService.account_for_intent(db, intent)
                                if account is None or account.status != "active":
                                    continue

                                result, approved = OnlinePaymentService.reconcile_provider_payment(
                                    db,
                                    account=account,
                                    external_payment_id=intent.external_payment_id,
                                )
                                if approved:
                                    total_reconciled += 1
                                    manager.queue_committed_broadcast(
                                        db, {"event": "tables_updated"}, int(rid)
                                    )
                                    manager.queue_committed_broadcast(
                                        db,
                                        {
                                            "event": "new_delivery_order",
                                            "message": "Novo pedido online pago recebido!",
                                        },
                                        int(rid),
                                    )
                                    db.commit()
                                    logger.info(
                                        "Autonomous reconciliation approved intent=%s tenant=%s provider=%s",
                                        intent_id, rid, provider_name,
                                    )
                                elif (
                                    not db.new
                                    and not db.dirty
                                    and not db.deleted
                                    and db.in_transaction()
                                ):
                                    db.rollback()
                            except Exception as exc:
                                db.rollback()
                                if provider_name == "pagbank" and (
                                    isinstance(exc, (OnlinePaymentValidationError, OnlinePaymentOriginalShiftError))
                                    or isinstance(exc, PagBankError) and exc.reason == "paid_amount_mismatch"
                                ):
                                    _note_handled_error("pagbank_divergence")
                                    # A parallel webhook can settle after the failed query. Only
                                    # mark a still-open intent and alert once per divergence.
                                    marked = db.query(OnlinePaymentIntent).filter(
                                        OnlinePaymentIntent.restaurante_id == rid,
                                        OnlinePaymentIntent.id == intent_id,
                                        OnlinePaymentIntent.provider == provider_name,
                                        OnlinePaymentIntent.status.in_(UNRESOLVED_ONLINE_PAYMENT_STATUSES),
                                        or_(
                                            OnlinePaymentIntent.last_error.is_(None),
                                            OnlinePaymentIntent.last_error != _PAGBANK_REVIEW_MESSAGE,
                                        ),
                                    ).update(
                                        {OnlinePaymentIntent.last_error: _PAGBANK_REVIEW_MESSAGE},
                                        synchronize_session=False,
                                    )
                                    db.commit()
                                    if marked:
                                        logger.error(
                                            "PAGBANK_RECONCILIATION_DIVERGENCE intent=%s tenant=%s type=%s",
                                            intent_id, rid, type(exc).__name__,
                                        )
                                else:
                                    _note_handled_error(type(exc).__name__)
                                    logger.warning(
                                        "Autonomous reconciliation failed intent=%s tenant=%s provider=%s type=%s",
                                        intent_id, rid, provider_name, type(exc).__name__,
                                    )
            except Exception as exc:
                _note_handled_error(type(exc).__name__)
                logger.warning(
                    "Autonomous reconciliation tenant scan failed tenant=%s type=%s",
                    rid, type(exc).__name__,
                )

    _record_sweep_summary(handled_errors, error_codes)
    return total_reconciled

async def run_worker(poll_interval_seconds: float = 20.0) -> None:
    """Loop assíncrono em background para conciliação automática com backoff ocioso."""
    logger.info(
        "Autonomous reconciliation worker started; enabled_tenants=%d",
        len(_allowed_reconciliation_tenants()),
    )
    base_interval = max(5.0, float(poll_interval_seconds))
    max_idle_interval = max(base_interval, 120.0)
    current_interval = base_interval
    while True:
        reconciled = 0
        cycle_started = time.monotonic()
        consume_last_reconciliation_summary()
        try:
            reconciled = int(await asyncio.to_thread(reconcile_pending_intents) or 0)
            summary = consume_last_reconciliation_summary()
            handled_errors = int(summary.get("handled_errors") or 0)
            codes = summary.get("error_codes") or []
            await record_worker_cycle_async(
                "online_payment_reconciliation",
                ok=handled_errors == 0,
                duration_ms=(time.monotonic() - cycle_started) * 1000.0,
                error_code=str(codes[0]) if handled_errors > 0 and codes else None,
            )
            if reconciled > 0:
                current_interval = base_interval
            else:
                current_interval = min(max_idle_interval, current_interval * 2.0)
            await asyncio.sleep(current_interval)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            await record_worker_cycle_async(
                "online_payment_reconciliation",
                ok=False,
                duration_ms=(time.monotonic() - cycle_started) * 1000.0,
                error_code=type(exc).__name__,
            )
            logger.exception("Error in online payment reconciliation worker loop")
            try:
                await asyncio.sleep(base_interval)
            except asyncio.CancelledError:
                break
