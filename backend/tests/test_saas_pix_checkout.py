from __future__ import annotations

import datetime as dt
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import app.routes.saas_pix as saas_pix
from app.routes.saas_pix import (
    _advance_paid_period,
    _payment_qr_payload,
    _pix_reference,
    _subscription_amount,
)
from app.saas_billing_models import SaaSSubscription
from app.services.saas_billing_policy import (
    CHECKOUT_PAYMENT_METHODS,
    is_recurring_trial_payment_method,
    is_trial_eligible_payment_method,
)


def test_checkout_contract_has_only_card_and_pix():
    assert CHECKOUT_PAYMENT_METHODS == {"credit_card", "pix"}
    assert is_trial_eligible_payment_method("pix") is True
    assert saas_pix._checkout_methods_payload()["account_money"] is False
    assert is_recurring_trial_payment_method("pix") is False


@pytest.mark.parametrize(
    ("provider", "enabled", "key", "token", "app_env", "expected_provider", "expected_mode"),
    [
        ("asaas", "false", "", "", "test", "unavailable", "unavailable"),
        ("manual_pix", "false", "", "", "test", "manual_pix", "manual_post_trial"),
        ("asaas", "true", "sandbox-key", "webhook-token", "test", "asaas", "universal_qr"),
        ("asaas", "true", "sandbox-key", "", "test", "unavailable", "unavailable"),
        ("asaas", "true", "same-token", "same-token", "test", "unavailable", "unavailable"),
        ("asaas", "true", "$aact_prod_example", "webhook-token", "test", "unavailable", "unavailable"),
        ("asaas", "true", "sandbox-key", "webhook-token", "production", "unavailable", "unavailable"),
        ("mercado_pago", "false", "", "", "test", "unavailable", "unavailable"),
    ],
)
def test_checkout_provider_configuration_is_consistent(
    monkeypatch, provider, enabled, key, token, app_env, expected_provider, expected_mode
):
    from app.config import settings
    from app.services.saas_billing_provider import (
        SaaSBillingProviderError,
        resolve_new_saas_subscription_provider,
    )

    monkeypatch.setattr(settings, "KOMA_SAAS_ASAAS_API_KEY", "")
    monkeypatch.setattr(settings, "KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "")
    monkeypatch.setenv("ENVIRONMENT", app_env)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", provider)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", enabled)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", key)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", token)

    payload = saas_pix._checkout_methods_payload()
    checkout = saas_pix.public_contract_payment_options(plan="pocket", billing_cycle="mensal", as_of=None)
    assert payload["pixMode"] == expected_mode
    assert payload["pix"] is (expected_provider != "unavailable")
    assert payload["providerAuthReady"] is (expected_provider == "asaas")
    assert not any(payload[method] for method in ("credit_card", "boleto", "pixAutomatic", "account_money"))
    pix_quote = next(option for option in checkout["options"] if option["method"] == "pix")
    assert pix_quote["available"] is payload["pix"]

    if expected_provider == "unavailable":
        with pytest.raises(SaaSBillingProviderError) as exc:
            resolve_new_saas_subscription_provider()
        assert exc.value.status_code == 503
    else:
        assert resolve_new_saas_subscription_provider() == expected_provider


def test_prior_pix_uncertainty_does_not_start_a_second_payment(monkeypatch):
    from app.services.saas_mercadopago import SaasMercadoPagoError

    def unavailable(_payment_id):
        raise SaasMercadoPagoError("Provider temporary error", status_code=503)

    monkeypatch.setattr(saas_pix, "default_saas_mp_service",
                        SimpleNamespace(get_payment=unavailable))
    with pytest.raises(HTTPException) as exc:
        saas_pix._get_existing_pix_payment_or_fail("old-pix")
    assert exc.value.status_code == 502
    assert "Tente novamente" in str(exc.value.detail)


def test_missing_prior_pix_returns_none_for_migration_review(monkeypatch):
    from app.services.saas_mercadopago import SaasMercadoPagoError

    def missing(_payment_id):
        raise SaasMercadoPagoError("Not found", status_code=404)

    monkeypatch.setattr(saas_pix, "default_saas_mp_service",
                        SimpleNamespace(get_payment=missing))
    assert saas_pix._get_existing_pix_payment_or_fail("old-pix") is None


def test_pix_reference_is_deterministic_per_tenant_and_due_date():
    due = dt.datetime(2026, 10, 1, 12, 30, tzinfo=dt.timezone.utc)
    assert _pix_reference(42, due) == "KOMA-SAAS-PIX-42-20261001"


def test_qr_payload_exposes_qr_copy_paste_and_no_automatic_renewal():
    due = dt.datetime(2026, 10, 1, tzinfo=dt.timezone.utc)
    payment = {
        "id": "123",
        "status": "pending",
        "date_of_expiration": "2026-10-02T00:00:00Z",
        "point_of_interaction": {
            "transaction_data": {
                "qr_code": "000201-koma",
                "qr_code_base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
                "ticket_url": "https://www.mercadopago.com.br/payments/123/ticket",
            }
        },
    }
    result = _payment_qr_payload(payment, due_at=due, amount=Decimal("129.00"))
    assert result["paymentMethodType"] == "pix"
    assert result["automaticRenewal"] is False
    assert result["qrCode"] == "000201-koma"
    assert result["qrCodeBase64"].startswith("iVBOR")
    assert result["amount"] == "129.00"


class _FakeRestaurantQuery:
    def __init__(self, restaurant):
        self.restaurant = restaurant

    def filter(self, *_args, **_kwargs):
        return self

    def one_or_none(self):
        return self.restaurant


class _FakeDb:
    def __init__(self, restaurant):
        self.restaurant = restaurant

    def query(self, _model):
        return _FakeRestaurantQuery(self.restaurant)


def test_saas_pix_uses_signed_legacy_billing_amount_after_catalog_changes(monkeypatch):
    db = _FakeDb(SimpleNamespace(id=10, plano="pro"))
    subscription = SaaSSubscription(
        restaurante_id=10,
        provider="mercado_pago",
        payment_method_type="pix",
        status="active",
        billing_cycle="monthly",
    )
    monkeypatch.setattr(
        saas_pix,
        "tenant_commercial_terms",
        lambda _db, _restaurant_id: SimpleNamespace(
            billing_amount=Decimal("209.00")
        ),
    )

    assert _subscription_amount(db, subscription, 10) == Decimal("209.00")


def test_saas_pix_legacy_without_acceptance_uses_frozen_v25_price(monkeypatch):
    db = _FakeDb(SimpleNamespace(id=11, plano="pro", billing_mode="legacy"))
    subscription = SaaSSubscription(
        restaurante_id=11,
        provider="mercado_pago",
        payment_method_type="pix",
        status="active",
        billing_cycle="monthly",
    )
    monkeypatch.setattr(
        saas_pix,
        "tenant_commercial_terms",
        lambda _db, _restaurant_id: None,
    )

    # O catálogo vigente é R$ 179,90, mas o fallback pré-aceite permanece R$ 209.
    assert _subscription_amount(db, subscription, 11) == Decimal("209.00")


def test_saas_pix_subscription_tenant_without_acceptance_fails_closed(monkeypatch):
    db = _FakeDb(
        SimpleNamespace(id=13, plano="pro", billing_mode="subscription")
    )
    subscription = SaaSSubscription(
        restaurante_id=13,
        provider="mercado_pago",
        payment_method_type="pix",
        status="active",
        billing_cycle="monthly",
    )
    monkeypatch.setattr(
        saas_pix,
        "tenant_commercial_terms",
        lambda _db, _restaurant_id: None,
    )

    with pytest.raises(HTTPException) as exc_info:
        _subscription_amount(db, subscription, 13)
    assert exc_info.value.status_code == 409
    assert "sem aceite comercial" in str(exc_info.value.detail)


@pytest.mark.parametrize(
    ("plan", "cycle", "signed_amount"),
    [
        ("pocket", "monthly", "99.90"),
        ("pocket", "annual", "1078.92"),
        ("pro", "monthly", "179.90"),
        ("pro", "annual", "1942.92"),
        ("premium", "monthly", "299.90"),
        ("premium", "annual", "3238.92"),
    ],
)
def test_saas_pix_uses_signed_amount_for_each_new_plan_and_cycle(monkeypatch, plan, cycle, signed_amount):
    db = _FakeDb(SimpleNamespace(id=12, plano=plan))
    subscription = SaaSSubscription(
        restaurante_id=12,
        provider="mercado_pago",
        payment_method_type="pix",
        status="active",
        billing_cycle=cycle,
    )
    monkeypatch.setattr(
        saas_pix,
        "tenant_commercial_terms",
        lambda _db, _restaurant_id: SimpleNamespace(
            billing_amount=Decimal(signed_amount)
        ),
    )

    assert _subscription_amount(db, subscription, 12) == Decimal(signed_amount)


def test_approved_monthly_pix_advances_one_month_but_never_reactivates_canceled_subscription():
    paid_at = dt.datetime(2026, 10, 31, 12, 0, tzinfo=dt.timezone.utc)
    subscription = SaaSSubscription(
        restaurante_id=1,
        provider="mercado_pago",
        payment_method_type="pix",
        status="canceled",
        billing_cycle="monthly",
    )
    _advance_paid_period(subscription, paid_at)
    assert subscription.status == "canceled"
    assert subscription.current_period_end == dt.datetime(2026, 11, 30, 12, 0, tzinfo=dt.timezone.utc)


def test_approved_annual_pix_advances_twelve_months():
    paid_at = dt.datetime(2026, 10, 15, 8, 0, tzinfo=dt.timezone.utc)
    subscription = SaaSSubscription(
        restaurante_id=1,
        provider="mercado_pago",
        payment_method_type="pix",
        status="past_due",
        billing_cycle="annual",
    )
    _advance_paid_period(subscription, paid_at)
    assert subscription.status == "active"
    assert subscription.current_period_end == dt.datetime(2027, 10, 15, 8, 0, tzinfo=dt.timezone.utc)
