"""Acompanhamento nunca converte vencimento do QR em rejeição financeira do provedor."""

from __future__ import annotations

import datetime
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.routes.order_tracking import _resolve_tracking_payment_state


@pytest.mark.parametrize("provider", ["mercado_pago", "pagbank"])
@pytest.mark.parametrize("initial_status", ["created", "pending"])
def test_tracking_expired_provider_pix_stays_pending_until_authoritative_settlement(
    provider: str, initial_status: str
):
    expired_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=40)
    intent = SimpleNamespace(
        provider=provider,
        status=initial_status,
        expires_at=expired_at,
        method="pix",
        qr_code="expired-qr-fixture",
        qr_code_base64=None,
        ticket_url=None,
    )
    db = Mock()
    db.query.return_value.filter.return_value.first.return_value = intent

    status, payment_pending, payment_failed, payment = _resolve_tracking_payment_state(
        db,
        restaurante_id=9941,
        comanda_id="fixture-order",
        delivery_status="pendente",
        fechada=False,
    )

    assert status == "aguardando_pagamento"
    assert payment_pending is True
    assert payment_failed is False
    assert payment is not None and payment["status"] == initial_status
    assert intent.status == initial_status
    db.query.assert_called_once()
    db.flush.assert_not_called()
    db.commit.assert_not_called()


@pytest.mark.parametrize("provider", ["mercado_pago", "pagbank"])
def test_tracking_only_reports_rejection_after_provider_status_is_terminal(provider: str):
    intent = SimpleNamespace(
        provider=provider,
        status="rejected",
        expires_at=datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=1),
        method="pix",
        qr_code=None,
        qr_code_base64=None,
        ticket_url=None,
    )
    db = Mock()
    db.query.return_value.filter.return_value.first.return_value = intent

    status, pending, failed, payment = _resolve_tracking_payment_state(
        db,
        restaurante_id=9941,
        comanda_id="fixture-order",
        delivery_status="pendente",
        fechada=False,
    )

    assert status == "falha_pagamento"
    assert pending is False
    assert failed is True
    assert payment is not None and payment["status"] == "rejected"
    db.flush.assert_not_called()
    db.commit.assert_not_called()


@pytest.mark.parametrize('provider', ['mercado_pago', 'pagbank'])
def test_tracking_advances_only_after_financial_approval(provider):
    intent = SimpleNamespace(provider=provider, status='pending', method='pix',
        expires_at=datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=1),
        qr_code=None,qr_code_base64=None,ticket_url=None)
    db=Mock()
    db.query.return_value.filter.return_value.first.return_value=intent
    kwargs=dict(restaurante_id=9941,comanda_id='fixture',delivery_status='pendente',fechada=False)
    assert _resolve_tracking_payment_state(db,**kwargs)[:3] == ('aguardando_pagamento',True,False)
    intent.status='approved'
    assert _resolve_tracking_payment_state(db,**kwargs)[:3] == ('pendente',False,False)
    db.flush.assert_not_called()


@pytest.mark.parametrize('claimed', [False, True])
def test_secure_tracking_reuses_atomic_reconciliation_budget_and_survives_outage(monkeypatch, claimed):
    from app.services.online_payments import OnlinePaymentService
    from app.routes.order_tracking import _tracking_payment_intent
    intent=SimpleNamespace(provider='mercado_pago',status='pending',external_payment_id='fixture')
    db=Mock()
    db.query.return_value.filter.return_value.first.return_value=intent
    claim=Mock(return_value=claimed)
    reconcile=Mock(side_effect=RuntimeError('provider unavailable'))
    monkeypatch.setattr(OnlinePaymentService,'claim_poll_reconciliation',claim)
    monkeypatch.setattr(OnlinePaymentService,'account_for_intent',Mock(return_value=object()))
    monkeypatch.setattr(OnlinePaymentService,'reconcile_provider_payment',reconcile)
    assert _tracking_payment_intent(db,restaurante_id=9941,comanda_id='fixture') is intent
    claim.assert_called_once_with(db,intent)
    assert reconcile.call_count == int(claimed)
    assert db.rollback.call_count == int(claimed)
    assert intent.status == 'pending'


def test_tracking_expired_direct_pix_commits_cancellation_and_refund_once(monkeypatch):
    from unittest.mock import MagicMock
    import app.services.inventory as inventory_mod
    import app.websocket_manager as ws_mod
    from app.models import Comanda, OnlinePaymentIntent

    expired_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)
    intent = SimpleNamespace(
        id="intent-direct-1",
        provider="direct_pix",
        status="pending",
        expires_at=expired_at,
        method="pix",
        qr_code="pix-code",
        qr_code_base64=None,
        ticket_url=None,
        reconciliation_attempted_at=None,
    )
    item = SimpleNamespace(status="ativo")
    comanda = SimpleNamespace(
        id="cmd-1",
        fechada=False,
        fechado_em=None,
        online_payment_status="pending",
        delivery_status="pendente",
        itens=[item],
    )
    refund_mock = Mock()
    broadcast_mock = Mock()
    monkeypatch.setattr(inventory_mod, "estornar_estoque_dos_itens", refund_mock)
    monkeypatch.setattr(ws_mod.manager, "queue_committed_broadcast", broadcast_mock)

    db = MagicMock()

    def query_side_effect(model):
        q = MagicMock()
        if model is OnlinePaymentIntent:
            q.filter.return_value.update.return_value = 1
        elif model is Comanda:
            q.filter.return_value.first.return_value = comanda
        return q

    db.query.side_effect = query_side_effect

    status, pending, failed, payment = _resolve_tracking_payment_state(
        db,
        restaurante_id=9941,
        comanda_id="cmd-1",
        delivery_status="pendente",
        fechada=False,
        intent=intent,
    )

    assert (status, pending, failed) == ("cancelado", False, True)
    assert payment is not None and payment["status"] == "expired"
    assert intent.status == "expired"
    assert comanda.fechada is True
    assert comanda.delivery_status == "recusado"
    assert comanda.online_payment_status == "expired"
    assert item.status == "cancelado"
    refund_mock.assert_called_once_with(db, comanda.itens)
    broadcast_mock.assert_called_once_with(db, {"event": "tables_updated"}, 9941)
    db.commit.assert_called_once()
    db.refresh.assert_called_once_with(intent)


def test_tracking_expired_direct_pix_already_claimed_is_noop(monkeypatch):
    from unittest.mock import MagicMock
    import app.services.inventory as inventory_mod

    intent = SimpleNamespace(
        id="intent-direct-2",
        provider="direct_pix",
        status="pending",
        expires_at=datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5),
        method="pix",
        qr_code="pix-code",
        qr_code_base64=None,
        ticket_url=None,
        reconciliation_attempted_at=None,
    )
    refund_mock = Mock()
    monkeypatch.setattr(inventory_mod, "estornar_estoque_dos_itens", refund_mock)

    db = MagicMock()
    db.query.return_value.filter.return_value.update.return_value = 0

    def refresh_side_effect(obj):
        obj.status = "expired"

    db.refresh.side_effect = refresh_side_effect

    status, pending, failed, _ = _resolve_tracking_payment_state(
        db,
        restaurante_id=9941,
        comanda_id="cmd-2",
        delivery_status="pendente",
        fechada=False,
        intent=intent,
    )

    assert (status, pending, failed) == ("cancelado", False, True)
    refund_mock.assert_not_called()
    db.commit.assert_not_called()
    db.refresh.assert_called_once_with(intent)


def test_tracking_expired_direct_pix_logs_broadcast_failure(monkeypatch, caplog):
    from unittest.mock import MagicMock
    import logging
    import app.services.inventory as inventory_mod
    import app.websocket_manager as ws_mod
    from app.models import Comanda, OnlinePaymentIntent

    intent = SimpleNamespace(
        id="intent-direct-3",
        provider="direct_pix",
        status="pending",
        expires_at=datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5),
        method="pix",
        qr_code="pix-code",
        qr_code_base64=None,
        ticket_url=None,
        reconciliation_attempted_at=None,
    )
    comanda = SimpleNamespace(
        id="cmd-3",
        fechada=False,
        fechado_em=None,
        online_payment_status="pending",
        delivery_status="pendente",
        itens=[],
    )
    monkeypatch.setattr(inventory_mod, "estornar_estoque_dos_itens", Mock())
    monkeypatch.setattr(
        ws_mod.manager,
        "queue_committed_broadcast",
        Mock(side_effect=RuntimeError("ws bus down")),
    )

    db = MagicMock()

    def query_side_effect(model):
        q = MagicMock()
        if model is OnlinePaymentIntent:
            q.filter.return_value.update.return_value = 1
        elif model is Comanda:
            q.filter.return_value.first.return_value = comanda
        return q

    db.query.side_effect = query_side_effect

    with caplog.at_level(logging.WARNING, logger="app.routes.order_tracking"):
        status, _, failed, _ = _resolve_tracking_payment_state(
            db,
            restaurante_id=9941,
            comanda_id="cmd-3",
            delivery_status="pendente",
            fechada=False,
            intent=intent,
        )

    assert status == "cancelado" and failed is True
    db.commit.assert_called_once()
    assert any("tracking_payment_expiry_broadcast_failed" in rec.message for rec in caplog.records)
