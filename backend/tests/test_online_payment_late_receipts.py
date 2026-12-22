"""Financial evidence must survive a late approval without repeating operation."""
import datetime as dt
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine

from app.database import Base, SessionLocal, current_restaurante_id
from app.models import (Restaurante, Usuario, CaixaTurno, Comanda, OnlinePaymentIntent,
                        Pagamento, PrintJob, IntegrationOutbox, DirectPixReceipt)
from app.online_order_control_models import OnlineOrderOperationalAudit
from app.routes.direct_pix import confirm_receipt, cancel_pending, ReceiptConfirmation, PendingCancellation
from app.services.online_payments.base import ProviderPayment
from app.services.online_payments.service import OnlinePaymentService, OnlinePaymentValidationError
from app.services.online_payments.pending_review import build_pending_review_payload, shift_financial_pending_metrics

ACTION = "online_payment_late_receipt"


@pytest.fixture
def late_env():
    url = os.getenv("LATE_RECEIPTS_TEST_POSTGRES_URL")
    if url:
        target = urlsplit(url)
        if target.hostname != "127.0.0.1" or target.path != "/koma_payments_test":
            raise RuntimeError("Only disposable local PostgreSQL koma_payments_test is allowed")
    engine = create_engine(url or "sqlite:///:memory:")
    if not url:
        Base.metadata.create_all(engine)
    rid = 800000 + uuid.uuid4().int % 100000
    token = current_restaurante_id.set(rid)
    db = SessionLocal(bind=engine)
    uid = f"late-{uuid.uuid4().hex}"
    db.add(Restaurante(id=rid, nome="Synthetic late receipt", plano="pro"))
    db.flush()
    db.add(Usuario(id=uid, restaurante_id=rid, nome="Operator", cargo="admin", role="admin", status="ativo", senha_hash="unused"))
    db.flush()
    shift = CaixaTurno(restaurante_id=rid, aberto_por_id=uid, saldo_inicial=0, status="aberto")
    db.add(shift)
    db.flush()
    order = Comanda(id=f"late-order-{uuid.uuid4().hex}", restaurante_id=rid, garcom_id=uid,
                    numero_pedido=1, tipo="Retirada", fechada=False,
                    delivery_status="pendente", online_payment_status="pending", valor_pago=0)
    db.add(order)
    db.flush()
    intent = OnlinePaymentIntent(restaurante_id=rid, comanda_id=order.id, turno_id=shift.id,
                                 provider="direct_pix", method="pix", status="pending", amount=10.05,
                                 marketplace_fee=0, idempotency_key=f"late-{uuid.uuid4().hex}")
    db.add(intent)
    db.flush()
    intent.external_payment_id = f"direct:{intent.id}"
    db.commit()
    yield db, rid, uid, shift, order, intent, engine
    db.close()
    current_restaurante_id.reset(token)
    engine.dispose()


def _snapshot(intent, status="approved", amount=Decimal("10.05")):
    return ProviderPayment(external_id=intent.external_payment_id, status=status,
                           amount=amount, external_reference=intent.id)


@pytest.mark.parametrize("reason", ["cancelled", "expired", "closed_order", "closed_shift", "provider_expired"])
def test_late_approval_is_recorded_once_without_operational_or_cash_effects(late_env, reason):
    db, rid, uid, shift, order, intent, _ = late_env
    if reason in {"cancelled", "expired"}:
        intent.status = reason
        order.online_payment_status = reason
        order.fechada = True
        order.delivery_status = "recusado"
    elif reason == "closed_order":
        order.fechada = True
    elif reason == "closed_shift":
        shift.status = "fechado"
    else:
        intent.provider = "pagbank"
        intent.status = "expired"
        order.online_payment_status = "expired"
        order.fechada = True
        intent.expires_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=1)
    db.commit()
    before = (intent.status, order.fechada, order.delivery_status, order.online_payment_status, shift.status)
    account = SimpleNamespace(restaurante_id=rid, provider=intent.provider)
    for status in ("approved", "approved", "pending", "cancelled", "approved"):
        _, applied = OnlinePaymentService.apply_provider_snapshot_in_session(
            db, account=account, intent=intent, payment=_snapshot(intent, status))
        assert applied is False
        db.commit()
    assert (intent.status, order.fechada, order.delivery_status, order.online_payment_status, shift.status) == before
    assert Decimal(str(order.valor_pago)) == Decimal("0")
    assert db.query(Pagamento).filter_by(restaurante_id=rid).count() == db.query(PrintJob).filter_by(restaurante_id=rid).count() == db.query(IntegrationOutbox).filter_by(restaurante_id=rid).count() == 0
    rows = db.query(OnlineOrderOperationalAudit).filter_by(restaurante_id=rid, action=ACTION).all()
    assert len(rows) == 1
    assert rows[0].after_data["amount_cents"] == 1005
    assert rows[0].after_data["external_payment_id"] == intent.external_payment_id
    payload = build_pending_review_payload(db, restaurant_id=rid, include_resolved=True)
    item = payload["items"][0]
    assert item["evidence_code"] == "late_receipt_confirmed"
    assert "Recebimento tardio confirmado" in item["reason_title"]
    assert item["requires_manual_escalation"] and not item["can_direct_pix_confirm"]
    assert payload["summary"]["blocking_total_amount"] == "10.05"
    assert payload["history_items"] == []
    assert shift_financial_pending_metrics(db, restaurant_id=rid, current_shift_id=shift.id)["pendencias_financeiras_count"] == 1


def test_static_pix_cancelled_receipt_can_be_reviewed_after_lost_response(late_env):
    db, rid, uid, shift, order, intent, _ = late_env
    cancel_pending(intent.id, PendingCancellation(checked_no_receipt=True), db, SimpleNamespace(id=uid))
    history = build_pending_review_payload(db, restaurant_id=rid, include_resolved=True)["history_items"]
    assert history[0]["can_direct_pix_confirm"]  # static QR remains payable at the bank
    request = ReceiptConfirmation(received_amount="10.05", checked_bank_statement=True)
    response = confirm_receipt(intent.id, request, db, SimpleNamespace(id=uid))
    assert response == {"status":"approved", "already_confirmed":False, "late_receipt":True, "requires_manual_review":True}
    assert confirm_receipt(intent.id, request, db, SimpleNamespace(id=uid))["already_confirmed"]
    assert db.query(DirectPixReceipt).filter_by(restaurante_id=rid).count() == 1
    assert db.query(OnlineOrderOperationalAudit).filter_by(restaurante_id=rid, action=ACTION).count() == 1
    assert order.fechada and order.delivery_status == "recusado" and order.online_payment_status == "cancelled"
    with pytest.raises(HTTPException, match="tardio"):
        cancel_pending(intent.id, PendingCancellation(checked_no_receipt=True), db, SimpleNamespace(id=uid))
    assert db.query(Pagamento).filter_by(restaurante_id=rid).count() == db.query(PrintJob).filter_by(restaurante_id=rid).count() == 0


def test_two_snapshots_before_commit_keep_one_durable_audit(late_env):
    db, rid, uid, shift, order, intent, _ = late_env
    intent.status = "cancelled"
    order.fechada = True
    db.commit()
    for _ in range(2):
        OnlinePaymentService.apply_provider_snapshot_in_session(db,
            account=SimpleNamespace(restaurante_id=rid, provider="direct_pix"),
            intent=intent, payment=_snapshot(intent))
    db.flush()
    assert db.query(OnlineOrderOperationalAudit).filter_by(restaurante_id=rid, action=ACTION).count() == 1
    db.commit()
    assert db.query(Pagamento).filter_by(restaurante_id=rid).count() == db.query(PrintJob).filter_by(restaurante_id=rid).count() == 0


def test_late_evidence_still_requires_matching_amount_and_tenant(late_env):
    db, rid, uid, shift, order, intent, _ = late_env
    intent.status = "cancelled"
    db.commit()
    with pytest.raises(OnlinePaymentValidationError):
        OnlinePaymentService.apply_provider_snapshot_in_session(db, account=SimpleNamespace(restaurante_id=rid, provider="direct_pix"),
            intent=intent, payment=_snapshot(intent, amount=Decimal("9.05")))
    db.rollback()
    other = current_restaurante_id.set(rid + 1)
    try:
        with pytest.raises(HTTPException) as denied:
            confirm_receipt(intent.id, ReceiptConfirmation(received_amount="10.05", checked_bank_statement=True), db, SimpleNamespace(id=uid))
        assert denied.value.status_code == 404
    finally:
        current_restaurante_id.reset(other)
    assert db.query(OnlineOrderOperationalAudit).filter_by(restaurante_id=rid, action=ACTION).count() == 0


def test_postgres_concurrent_distinct_events_for_same_charge_record_one_receipt(late_env):
    db, rid, uid, shift, order, intent, engine = late_env
    if engine.dialect.name != "postgresql":
        pytest.skip("requires disposable PostgreSQL for independent transactions")
    intent.status = "cancelled"
    order.fechada = True
    db.commit()
    intent_id = intent.id
    barrier = Barrier(2)

    def receive():
        ctx = current_restaurante_id.set(rid)
        session = SessionLocal(bind=engine)
        try:
            barrier.wait(timeout=10)
            return confirm_receipt(intent_id, ReceiptConfirmation(received_amount="10.05", checked_bank_statement=True), session, SimpleNamespace(id=uid))
        finally:
            session.close()
            current_restaurante_id.reset(ctx)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: receive(), range(2)))
    assert sorted(row["already_confirmed"] for row in responses) == [False, True]
    assert db.query(DirectPixReceipt).filter_by(intent_id=intent_id).count() == 1
    assert db.query(OnlineOrderOperationalAudit).filter_by(restaurante_id=rid, action=ACTION).count() == 1
    assert db.query(Pagamento).filter_by(restaurante_id=rid).count() == db.query(PrintJob).filter_by(restaurante_id=rid).count() == 0
