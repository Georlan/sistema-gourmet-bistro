"""Bank evidence received after the operational payment window has closed.

This is a reconciliation exception, never a new sale or a mutation of a closed
cash shift. The intent row lock serializes evidence across webhook event IDs.
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import and_, exists
from sqlalchemy.orm import Session

from ...models import Comanda, OnlinePaymentIntent
from ...online_order_control_models import OnlineOrderOperationalAudit

LATE_RECEIPT_ACTION = "online_payment_late_receipt"


def _receipt_identity(restaurant_id, comanda_id, intent_id):
    audit = OnlineOrderOperationalAudit
    return (
        audit.restaurante_id == restaurant_id,
        audit.action == LATE_RECEIPT_ACTION,
        audit.after_data["intent_id"].as_string() == intent_id,
        audit.after_data["comanda_id"].as_string() == comanda_id,
        audit.after_data["evidence_code"].as_string() == "late_receipt_confirmed",
    )


def late_receipt_exists():
    """Correlated predicate for queries whose outer entity is OnlinePaymentIntent."""
    return exists().where(*_receipt_identity(
        OnlinePaymentIntent.restaurante_id, OnlinePaymentIntent.comanda_id, OnlinePaymentIntent.id,
    )).correlate(OnlinePaymentIntent)


def closed_comanda_has_late_receipt():
    """Only an already-closed order with bank evidence is exempt from shift close."""
    closed_comanda = exists().where(
        Comanda.restaurante_id == OnlinePaymentIntent.restaurante_id,
        Comanda.id == OnlinePaymentIntent.comanda_id,
        Comanda.fechada.is_(True),
    ).correlate(OnlinePaymentIntent)
    return and_(closed_comanda, late_receipt_exists())


def has_late_receipt(db: Session, intent: OnlinePaymentIntent) -> bool:
    return bool(db.query(exists().where(*_receipt_identity(
        intent.restaurante_id, intent.comanda_id, intent.id,
    ))).scalar())


def record_late_receipt(db: Session, *, intent: OnlinePaymentIntent, reason: str) -> None:
    """Caller holds the intent lock; preserve financial and operational snapshots."""
    if not has_late_receipt(db, intent):
        audit = OnlineOrderOperationalAudit(
            restaurante_id=intent.restaurante_id,
            action=LATE_RECEIPT_ACTION,
            reason="Recebimento tardio confirmado; revisar conciliação ou devolução no banco.",
            before_data={"intent_status": intent.status, "turno_id": intent.turno_id},
            after_data={
                "intent_id": intent.id,
                "comanda_id": intent.comanda_id,
                "intent_status": intent.status,
                "provider": intent.provider,
                "external_payment_id": intent.external_payment_id,
                "amount_cents": int(Decimal(str(intent.amount)) * 100),
                "source": "bank_statement" if intent.provider == "direct_pix" else "provider_snapshot",
                "evidence_code": "late_receipt_confirmed",
                "review_reason": reason,
            },
        )
        db.add(audit)
        # Autoflush is disabled in runtime sessions. A second snapshot in the
        # same transaction must observe this evidence before the final commit.
        db.flush([audit])
        # Allow a realtime worker to import its manager before loading payment services.
        from ...websocket_manager import manager

        manager.queue_committed_broadcast(db, {"event": "tables_updated"}, intent.restaurante_id)
