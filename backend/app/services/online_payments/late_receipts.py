"""Bank evidence received after the operational payment window has closed.

This is a reconciliation exception, never a new sale or a mutation of a closed
cash shift. The intent row lock serializes evidence across webhook event IDs.
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy.orm import Session

from ...models import OnlinePaymentIntent
from ...online_order_control_models import OnlineOrderOperationalAudit
from ...websocket_manager import manager

LATE_RECEIPT_ACTION = "online_payment_late_receipt"
# Tailwind scans repository text; keep this diagnostic value out of CSS candidates.
LATE_RECEIPT_MARKER = "[" + "meta:stage=late_receipt" + "]"


def late_receipt_audit(db: Session, intent: OnlinePaymentIntent):
    return db.query(OnlineOrderOperationalAudit).filter(
        OnlineOrderOperationalAudit.restaurante_id == intent.restaurante_id,
        OnlineOrderOperationalAudit.action == LATE_RECEIPT_ACTION,
        OnlineOrderOperationalAudit.after_data["intent_id"].as_string() == intent.id,
    ).first()


def record_late_receipt(db: Session, *, intent: OnlinePaymentIntent, reason: str) -> None:
    """Caller holds the intent lock; preserve financial and operational snapshots."""
    if late_receipt_audit(db, intent) is None:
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
        manager.queue_committed_broadcast(db, {"event": "tables_updated"}, intent.restaurante_id)
    intent.last_error = (
        "Recebimento tardio confirmado. Revise a conciliação ou devolução no banco; "
        "pedido e fechamento de caixa foram preservados. " + LATE_RECEIPT_MARKER
    )
