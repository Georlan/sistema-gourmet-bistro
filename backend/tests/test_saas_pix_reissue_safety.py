"""Exercise the billing endpoint with isolated provider/DB fixtures."""
import datetime as dt
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from app.routes import saas_pix
from app.saas_billing_models import SaaSSubscription


@pytest.fixture
def billing(monkeypatch):
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    now = dt.datetime.now(dt.timezone.utc)
    due = now - dt.timedelta(days=1)
    subscription = SaaSSubscription(
        restaurante_id=9941, provider='mercado_pago', payment_method_type='pix',
        provider_subscription_id='previous-pix', status='past_due', billing_cycle='monthly',
        trial_started_at=now - dt.timedelta(days=40), trial_ends_at=due,
        current_period_start=due - dt.timedelta(days=30), current_period_end=due,
    )
    db = Mock()
    query = Mock()
    query.filter.return_value.with_for_update.return_value.one_or_none.return_value = subscription
    empty = Mock()
    empty.filter.return_value.one_or_none.return_value = None
    db.query.side_effect = lambda model: query if model is SaaSSubscription else empty
    monkeypatch.setattr(saas_pix, '_subscription_amount', lambda *_: Decimal('179.90'))
    monkeypatch.setattr(saas_pix, '_reconcile_pix_payment', lambda *_a, **_k: False)
    return SimpleNamespace(db=db, subscription=subscription, due=due,
        user=SimpleNamespace(restaurante_id=9941, email='fixture@example.test'))


def billing_unexpected_client(*args, **kwargs):
    pytest.fail('Legacy Mercado Pago creation client must never be called')


def provider(monkeypatch, payment):
    monkeypatch.setattr(saas_pix, 'default_saas_mp_service',
        SimpleNamespace(get_payment=lambda _: payment, _client=billing_unexpected_client))


@pytest.mark.parametrize('status', ['pending','in_process','authorized'])
def test_expired_qr_never_starts_second_unsettled_charge(monkeypatch, billing, status):
    provider(monkeypatch, {'id':'previous-pix','status':status,
        'date_of_expiration': (billing.due-dt.timedelta(days=1)).isoformat()})
    result = saas_pix.generate_or_get_subscription_pix(billing.user, billing.db)
    assert result['paymentId'] == 'previous-pix'
    assert result['status'] == status
    billing.db.commit.assert_not_called()


@pytest.mark.parametrize('status', ['cancelled','rejected','expired'])
def test_provider_terminal_status_requires_migration_not_new_mp_charge(monkeypatch, billing, status):
    provider(monkeypatch, {'id':'previous-pix','status':status})
    with pytest.raises(HTTPException) as exc:
        saas_pix.generate_or_get_subscription_pix(billing.user, billing.db)
    assert exc.value.status_code == 409
    assert billing.subscription.provider_subscription_id == 'previous-pix'


@pytest.mark.parametrize('status', ['approved', 'refunded', 'charged_back', '', 'unexpected'])
def test_unreconciled_or_unknown_payment_blocks_new_charge(monkeypatch, billing, status):
    provider(monkeypatch, {'id':'previous-pix','status':status})
    with pytest.raises(HTTPException) as exc:
        saas_pix.generate_or_get_subscription_pix(billing.user, billing.db)
    assert exc.value.status_code == 409


def test_paid_previous_cycle_does_not_block_next_month(monkeypatch, billing):
    provider(monkeypatch, {'id':'previous-pix','status':'approved',
        'external_reference':saas_pix._pix_reference(9941,billing.subscription.current_period_start)})
    with pytest.raises(HTTPException) as exc:
        saas_pix.generate_or_get_subscription_pix(billing.user,billing.db)
    assert exc.value.status_code == 409


def test_current_approved_payment_returns_reconciliation_without_reissue(monkeypatch, billing):
    provider(monkeypatch, {'id':'previous-pix','status':'approved'})
    monkeypatch.setattr(saas_pix,'_reconcile_pix_payment',lambda *_a,**_k: True)
    assert saas_pix.generate_or_get_subscription_pix(billing.user,billing.db)['status'] == 'approved'


def test_repeated_missing_legacy_payment_never_creates_another_charge(monkeypatch, billing):
    provider(monkeypatch, {'id': 'previous-pix', 'status': 'expired'})
    for _ in range(2):
        with pytest.raises(HTTPException) as exc:
            saas_pix.generate_or_get_subscription_pix(billing.user, billing.db)
        assert exc.value.status_code == 409
    assert billing.subscription.provider_subscription_id == 'previous-pix'
    billing.db.commit.assert_not_called()


def test_v4_unavailable_mp_does_not_auto_generate_a_new_manual_pix(monkeypatch, billing):
    monkeypatch.delenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED")
    billing.subscription.provider_subscription_id = None

    def unavailable():
        from app.services.saas_mercadopago import SaasMercadoPagoError

        raise SaasMercadoPagoError("provider temporarily unavailable", status_code=503)

    monkeypatch.setattr(saas_pix, "default_saas_mp_service",
                        SimpleNamespace(_ensure_provider_ready=unavailable))

    def unexpected(*args, **kwargs):
        pytest.fail("Ordinary Pix cannot generate new manual billing while Mercado Pago is unavailable")

    monkeypatch.setattr("app.services.direct_pix_billing.ensure_subscription_invoice", unexpected)
    monkeypatch.setattr("app.services.direct_pix_billing.create_invoice_pix", unexpected)
    with pytest.raises(HTTPException) as exc:
        saas_pix.generate_or_get_subscription_pix(billing.user, billing.db)
    assert exc.value.status_code == 503
    assert "nenhuma cobrança" in exc.value.detail
    billing.db.commit.assert_not_called()
