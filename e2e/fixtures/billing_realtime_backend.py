"""Isolated FastAPI test backend wrapper for billing realtime E2E homologation.

Mounts the real `app.main:app` with SQLite in ENVIRONMENT=test and exposes
only deterministic test-harness helpers under `/__test/*` (never loaded in prod).
"""
from __future__ import annotations

import inspect
import json
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.main import app
from app.models import (
    DirectPixFeeInvoice,
    Restaurante,
)
from app.saas_billing_models import SaaSSubscription
from app.services.saas_asaas import default_saas_asaas_service
from app.services.saas_asaas_billing import notify_saas_billing_realtime
from app.websocket_manager import manager

_TEST_PAYMENT_STATUS: dict[str, str] = {
    "pay_e2e_store_a_901": "PENDING",
    "pay_e2e_store_b_902": "PENDING",
}


def _fake_get_payment(payment_id: str) -> dict:
    tid = 902 if "902" in payment_id else 901
    status = _TEST_PAYMENT_STATUS.get(payment_id, "PENDING")
    today = datetime.now(timezone.utc).date().isoformat()
    external_ref = f"KOMA-SAAS-INV-{tid}-missing"
    with SessionLocal() as db:
        inv = (
            db.query(DirectPixFeeInvoice)
            .filter(DirectPixFeeInvoice.provider_payment_id == payment_id)
            .first()
        )
        if inv and inv.external_reference:
            external_ref = str(inv.external_reference)
        elif inv:
            external_ref = f"KOMA-SAAS-INV-{tid}-{inv.id}"
    payload: dict = {
        "id": payment_id,
        "customer": f"cus_e2e_{tid}",
        "status": status,
        "billingType": "PIX",
        "externalReference": external_ref,
        "value": 99.90,
        "netValue": 99.11,
        "invoiceUrl": f"https://sandbox.asaas.com/i/{payment_id}",
        "dueDate": today,
    }
    if status in {"RECEIVED", "CONFIRMED"}:
        payload["confirmedDate"] = today
        payload["paymentDate"] = today
    return payload


default_saas_asaas_service.get_payment = _fake_get_payment  # type: ignore[method-assign]


@app.middleware("http")
async def _sync_fake_asaas_from_webhook(request: Request, call_next):
    if request.url.path == "/api/integrations/saas-billing/asaas/webhook" and request.method == "POST":
        body = await request.body()
        try:
            data = json.loads(body.decode("utf-8"))
            payment = data.get("payment") or {}
            pid = str(payment.get("id") or "").strip()
            ev = str(data.get("event") or "").upper()
            if pid and ev in {"PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"}:
                _TEST_PAYMENT_STATUS[pid] = "RECEIVED"
        except Exception:
            pass
    return await call_next(request)


@app.post("/__test/trigger-rollback/{restaurant_id}")
def trigger_billing_rollback(restaurant_id: int, db: Session = Depends(get_db)):
    """Queue a billing_updated broadcast inside a transaction and immediately roll it back."""
    sig = inspect.signature(notify_saas_billing_realtime)
    supports_db = "db" in sig.parameters
    if supports_db:
        notify_saas_billing_realtime(
            restaurant_id,
            event_type="rollback_probe",
            invoice_id="inv-rollback-probe",
            status="paid",
            db=db,
        )
    else:
        manager.queue_committed_broadcast(
            db,
            {
                "event": "billing_updated",
                "event_type": "rollback_probe",
                "invoice_id": "inv-rollback-probe",
                "status": "paid",
            },
            int(restaurant_id),
        )
    db.rollback()
    return {
        "rolled_back": True,
        "supports_db_param": supports_db,
        "restaurant_id": restaurant_id,
    }


@app.post("/__test/reopen-invoice/{restaurant_id}")
def reopen_test_invoice(
    restaurant_id: int,
    provider_payment_id: str | None = None,
    db: Session = Depends(get_db),
):
    """Reset a test tenant's invoice back to open/overdue for subsequent isolated scenarios."""
    now_utc = datetime.now(timezone.utc)
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .first()
    )
    if sub:
        sub.status = "past_due"
        sub.current_period_end = now_utc - timedelta(days=1)

    rest = db.query(Restaurante).filter(Restaurante.id == restaurant_id).first()
    if rest:
        rest.saas_status = "active"

    inv = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.restaurante_id == restaurant_id)
        .order_by(DirectPixFeeInvoice.created_at.desc())
        .first()
    )
    if inv:
        inv.status = "open"
        inv.paid_at = None
        inv.confirmed_at = None
        inv.due_at = now_utc - timedelta(days=1)
        inv.provider_status = "PENDING"
        if provider_payment_id:
            inv.provider_payment_id = provider_payment_id
        if inv.provider_payment_id:
            _TEST_PAYMENT_STATUS[str(inv.provider_payment_id)] = "PENDING"
    db.commit()
    return {"reset": True, "restaurant_id": restaurant_id, "invoice_id": inv.id if inv else None}


@app.post("/__test/broadcast-duplicate/{restaurant_id}")
def broadcast_duplicate_event(restaurant_id: int, db: Session = Depends(get_db)):
    """Emit duplicate billing_updated events to verify idempotent UI handling."""
    payload = {
        "event": "billing_updated",
        "event_type": "payment_received",
        "invoice_id": f"inv-dup-{restaurant_id}",
        "status": "paid",
    }
    manager.queue_committed_broadcast(db, payload, int(restaurant_id))
    manager.queue_committed_broadcast(db, payload, int(restaurant_id))
    db.commit()
    return {"sent": 2, "restaurant_id": restaurant_id}
