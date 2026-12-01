from __future__ import annotations

import datetime
import json
import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import settings
from app.contract_models import ContractAcceptance, RestaurantContractAcceptance
from app.crypt import decrypt_field, encrypt_field
from app.database import get_db
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.models import ConfiguracaoRestaurante, Restaurante, SuperAdminAuditLog, Usuario
from app.restaurant_profile_models import RestauranteOperationProfile
from app.routes import contracts, saas_billing, saas_pix
from app.routes.super_admin_onboarding import restaurant_trials
from app.saas_billing_models import SaaSBillingSetup, SaaSSubscription
from app.services.billing_service import (
    get_billing_setup,
    resolve_tenant_entitlement,
    upsert_billing_setup,
)
from app.services.saas_mercadopago import SaasMercadoPagoError
from app.subscription import subscription_annual_total, subscription_monthly_price

VALID_CPF = "52998224725"
VALID_CNPJ = "11222333000181"


def _documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "title": "Termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "title": "Planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "title": "DPA", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "title": "Privacidade", "version": LEGAL_VERSION, "sections": []},
    }


def _contract_payload(plan: str = "pro", billing_cycle: str = "mensal") -> dict[str, Any]:
    return {
        "request_id": str(uuid.uuid4()),
        "contracting_party_name": "Bistrô Recorrente Ltda",
        "contracting_party_tax_id": VALID_CNPJ,
        "restaurant_name": "Bistrô Recorrente",
        "representative_name": "Gestor Recorrente",
        "representative_tax_id": VALID_CPF,
        "representative_role": "Administrador",
        "email": f"recorrente-{uuid.uuid4().hex[:8]}@example.com",
        "phone": "85988887777",
        "plan": plan,
        "billing_cycle": billing_cycle,
        "powers_declared": True,
        "legal_version": LEGAL_VERSION,
        "legal_source_commit": LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
        "documents": _documents(),
    }


@pytest.fixture()
def client_and_session(monkeypatch):
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "manual_pix")
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Restaurante.__table__.create(engine)
    RestauranteOperationProfile.__table__.create(engine)
    ConfiguracaoRestaurante.__table__.create(engine)
    Usuario.__table__.create(engine)
    SuperAdminAuditLog.__table__.create(engine)
    restaurant_trials.create(engine)
    ContractAcceptance.__table__.create(engine)
    from app.signup_models import SignupBase
    SignupBase.metadata.create_all(engine)
    RestaurantContractAcceptance.__table__.create(engine)
    SaaSBillingSetup.__table__.create(engine)
    SaaSSubscription.__table__.create(engine)

    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(contracts, "SessionLocal", Session)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "Prestador de Teste")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Endereço jurídico de teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Limoeiro do Norte/CE")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", False)

    state: dict[str, Any] = {}
    service = saas_billing.default_saas_mp_service
    monkeypatch.setattr(
        service,
        "checkout_capabilities",
        lambda: {
            "credit_card": True,
            "pix_automatic": True,
            "account_money": True,
            "pix": False,
            "publicKey": "TEST-public",
            "environment": "test",
            "isTestMode": True,
            "trialDays": 7,
            "upfrontPaymentAllowed": False,
        },
    )

    def recurring_response(kwargs: dict[str, Any], *, subscription_id: str, payment_method_id: str) -> dict[str, Any]:
        return {
            "id": subscription_id,
            "status": "authorized",
            "payer_id": "payer-test",
            "payment_method_id": payment_method_id,
            "external_reference": kwargs["protocol"],
            "auto_recurring": {
                "frequency": 12 if kwargs["billing_cycle"] == "annual" else 1,
                "frequency_type": "months",
                "transaction_amount": float(kwargs["amount"]),
                "currency_id": "BRL",
                "free_trial": {"frequency": 7, "frequency_type": "days"},
            },
        }

    def create_card(**kwargs):
        response = recurring_response(kwargs, subscription_id=f"sub-card-{uuid.uuid4().hex[:8]}", payment_method_id="visa")
        state[response["id"]] = response
        return response

    def create_pix_auto(**kwargs):
        sub_id = f"sub-pix-auto-{uuid.uuid4().hex[:8]}"
        authorized = recurring_response(kwargs, subscription_id=sub_id, payment_method_id="pix")
        state[sub_id] = authorized
        return {
            **authorized,
            "status": "pending",
            "payment_method_id": None,
            "init_point": f"https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id={sub_id}",
        }

    def create_account_money(**kwargs):
        sub_id = f"sub-acc-money-{uuid.uuid4().hex[:8]}"
        authorized = recurring_response(kwargs, subscription_id=sub_id, payment_method_id="account_money")
        state[sub_id] = authorized
        return {
            **authorized,
            "status": "pending",
            "payment_method_id": None,
            "init_point": f"https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id={sub_id}",
        }

    monkeypatch.setattr(service, "create_preapproval", create_card)
    monkeypatch.setattr(service, "create_pix_automatic_preapproval", create_pix_auto)
    monkeypatch.setattr(service, "create_account_money_preapproval", create_account_money)
    def get_preapproval_mock(sub_id: str):
        if sub_id in state:
            return state[sub_id]
        raise SaasMercadoPagoError("Assinatura não encontrada", status_code=404)

    monkeypatch.setattr(service, "get_preapproval", get_preapproval_mock)
    monkeypatch.setattr(
        service,
        "get_authorized_payment",
        lambda inv_id: (_ for _ in ()).throw(SaasMercadoPagoError("Fatura não encontrada", status_code=404)),
    )
    monkeypatch.setattr(service, "verify_webhook_signature", lambda **_kwargs: True)
    monkeypatch.setattr(
        service,
        "update_preapproval_next_payment_date",
        lambda preapproval_id, next_payment_date: {
            "id": preapproval_id,
            "next_payment_date": next_payment_date.isoformat(),
            "status": "authorized",
        },
    )

    app = FastAPI()
    app.include_router(contracts.router)
    app.include_router(saas_billing.router)
    app.include_router(saas_billing.webhook_router)
    app.include_router(saas_pix.contract_router)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), Session


def _accept(client: TestClient, plan: str = "pro", cycle: str = "mensal") -> str:
    response = client.post("/api/contracts/accept", json=_contract_payload(plan, cycle))
    assert response.status_code == 201, response.text
    return str(response.json()["protocol"])


def _legacy_free_pocket(client: TestClient, Session) -> str:
    """Simula um aceite Pocket R$ 0 já gravado antes do novo catálogo."""
    protocol = _accept(client, "pocket", "mensal")
    with Session() as db:
        acceptance = db.query(ContractAcceptance).filter_by(protocol=protocol).one()
        receipt = json.loads(decrypt_field(acceptance.receipt_snapshot_encrypted))
        receipt["commercial"].update({
            "pricingVersion": "2026-09-vnext",
            "fixedMonthlyPrice": "0.00",
            "billingAmount": "0.00",
            "fixedBillingRequired": False,
            "trialDays": 0,
            "trialWaivesFixedFeeOnly": False,
        })
        receipt["documents"]["version"] = "2.6"
        acceptance.fixed_monthly_price = 0
        acceptance.billing_amount = 0
        acceptance.legal_version = "2.6"
        acceptance.receipt_snapshot_encrypted = encrypt_field(json.dumps(receipt, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
        db.commit()
    return protocol


def test_pocket_zero_activates_without_provider_recurrence(client_and_session, monkeypatch):
    client, Session = client_and_session
    protocol = _legacy_free_pocket(client, Session)

    service = saas_billing.default_saas_mp_service

    def _provider_must_not_run(**_kwargs):
        raise AssertionError("Pocket R$0 não pode criar recorrência no Mercado Pago")

    monkeypatch.setattr(service, "create_preapproval", _provider_must_not_run)
    monkeypatch.setattr(service, "create_account_money_preapproval", _provider_must_not_run)

    response = client.post(f"/api/contracts/{protocol}/billing/activate-free")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["status"] == "ready"
    assert data["amountDueToday"] == 0
    assert data["trialDays"] == 0
    assert data["fixedBillingRequired"] is False

    tenant_id = int(data["restaurantId"])
    with Session() as db:
        assert get_billing_setup(db, protocol) is None
        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == tenant_id)
            .one()
        )
        assert sub.status == "active"
        assert sub.provider_subscription_id is None
        assert sub.payment_method_type is None
        assert sub.trial_started_at is None
        assert sub.trial_ends_at is None
        entitlement = resolve_tenant_entitlement(db, tenant_id)
        assert entitlement.allowed is True
        assert entitlement.billing_status == "active"


def test_pocket_zero_rejects_any_preexisting_billing_setup(client_and_session):
    client, Session = client_and_session
    protocol = _legacy_free_pocket(client, Session)

    with Session() as db:
        upsert_billing_setup(
            db,
            protocol=protocol,
            payment_method_type="credit_card",
            status="failed",
            billing_cycle="monthly",
        )
        db.commit()

    response = client.post(f"/api/contracts/{protocol}/billing/activate-free")
    assert response.status_code == 409
    assert "encerrada explicitamente" in response.text

    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert setup is not None
        assert setup.status == "failed"
        assert db.query(Restaurante).count() == 0
        assert db.query(SaaSSubscription).count() == 0


def test_pocket_zero_rejects_paid_billing_setup_before_provider_call(client_and_session, monkeypatch):
    client, Session = client_and_session
    protocol = _legacy_free_pocket(client, Session)
    provider_called = False

    def _unexpected_provider(**_kwargs):
        nonlocal provider_called
        provider_called = True
        raise AssertionError("provider should not be called")

    monkeypatch.setattr(
        saas_billing.default_saas_mp_service,
        "create_preapproval",
        _unexpected_provider,
    )
    response = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "credit_card", "card_token_id": "tok_test"},
    )
    assert response.status_code == 410
    assert provider_called is False
    with Session() as db:
        assert get_billing_setup(db, protocol) is None
        assert db.query(SaaSSubscription).count() == 0


@pytest.mark.parametrize(
    ("method", "extra"),
    [
        ("credit_card", {"card_token_id": "tok_decommissioned"}),
        ("account_money", {}),
    ],
)
def test_legacy_billing_setup_endpoint_returns_410_and_creates_no_mandate(
    client_and_session, method, extra
):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "mensal")
    response = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": method, **extra},
    )
    assert response.status_code == 410, response.text
    assert "Meio recorrente antigo indisponível" in response.text
    with Session() as db:
        assert get_billing_setup(db, protocol) is None
        assert db.query(SaaSSubscription).count() == 0


@pytest.mark.parametrize(
    ("plan", "cycle", "expected_amount", "expected_cycle"),
    [
        ("pocket", "mensal", 99.90, "monthly"),
        ("pocket", "anual", 1078.92, "annual"),
        ("pro", "mensal", 179.90, "monthly"),
        ("pro", "anual", 1942.92, "annual"),
        ("premium", "mensal", 299.90, "monthly"),
        ("premium", "anual", 3238.92, "annual"),
    ],
)
def test_pix_selection_preserves_signed_amount_without_creating_payment(
    client_and_session, monkeypatch, plan, cycle, expected_amount, expected_cycle
):
    client, Session = client_and_session
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "sandbox-test-key")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "sandbox-test-webhook")
    protocol = _accept(client, plan, cycle)
    response = client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert response.status_code == 200, response.text
    assert response.json()["trialDays"] == 7
    with Session() as db:
        acceptance = db.query(ContractAcceptance).filter_by(protocol=protocol).one()
        receipt = json.loads(decrypt_field(acceptance.receipt_snapshot_encrypted))
        assert float(receipt["commercial"]["billingAmount"]) == expected_amount
        setup = get_billing_setup(db, protocol)
        assert setup is not None
        assert setup.payment_method_type == "pix"
        assert setup.billing_cycle == expected_cycle
        assert setup.provider_subscription_id is None


def test_pix_selection_waits_for_essential_setup_before_starting_trial(client_and_session):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "mensal")

    response = client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["status"] == "ready"
    assert data["trialDays"] == 7

    tenant_id = int(data["restaurantId"])
    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert setup is not None
        assert setup.payment_method_type == "pix"
        assert setup.provider != "mercado_pago"
        assert setup.status == "ready"
        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one()
        assert sub.status == "onboarding"
        assert sub.trial_started_at is None
        assert sub.trial_ends_at is None
        assert sub.current_period_end is None
        entitlement = resolve_tenant_entitlement(db, tenant_id)
        assert entitlement.allowed is True
        assert entitlement.reason == "onboarding_setup"


def test_pix_automatic_cannot_start_a_new_monthly_contract(client_and_session):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "mensal")

    response = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "pix_automatic"},
    )
    assert response.status_code == 410, response.text

    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert setup is None
        assert db.query(SaaSSubscription).count() == 0


def test_pix_automatic_cannot_start_a_new_annual_contract(client_and_session):
    client, _Session = client_and_session
    protocol = _accept(client, "premium", "anual")

    response = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "pix_automatic"},
    )
    assert response.status_code == 410, response.text
    assert float(subscription_annual_total("premium")) > float(subscription_monthly_price("premium"))


def test_legacy_upfront_pix_is_rejected_even_for_annual_contract(client_and_session):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "anual")

    response = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "pix"},
    )
    assert response.status_code in (410, 422)

    with Session() as db:
        assert get_billing_setup(db, protocol) is None
        assert db.query(Restaurante).count() == 0


@pytest.mark.parametrize(
    ("prior_status", "payment_reference", "subscription_reference", "customer_reference"),
    [
        ("pending", None, None, None),
        ("ready", None, None, None),
        ("failed", "legacy-pix-ref", None, None),
        ("failed", None, "legacy-sub-ref", None),
        ("failed", None, None, "legacy-customer-ref"),
    ],
)
def test_pix_selection_preserves_setup_during_provider_change(
    client_and_session, monkeypatch, prior_status, payment_reference, subscription_reference, customer_reference
):
    client, Session = client_and_session
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "manual_pix")
    protocol = _accept(client, "pro", "mensal")
    with Session.begin() as db:
        upsert_billing_setup(
            db,
            protocol=protocol,
            provider="mercado_pago",
            payment_method_type="pix",
            status=prior_status,
            provider_payment_method_reference=payment_reference,
            provider_subscription_id=subscription_reference,
            provider_customer_id=customer_reference,
        )

    response = client.post(f"/api/contracts/{protocol}/billing/pix/select")

    assert response.status_code == 409
    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert setup.provider == "mercado_pago"
        assert setup.status == prior_status
        assert setup.provider_payment_method_reference == payment_reference
        assert setup.provider_subscription_id == subscription_reference
        assert setup.provider_customer_id == customer_reference
        assert db.query(Restaurante).count() == 0


def test_pix_select_is_idempotent_after_activation(client_and_session):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "mensal")
    first = client.post(f"/api/contracts/{protocol}/billing/pix/select")
    second = client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["status"] == "already_activated"
    assert second.json()["restaurantId"] == first.json()["restaurantId"]

    with Session() as db:
        assert db.query(Restaurante).count() == 1
        assert db.query(SaaSSubscription).count() == 1


def test_payment_capabilities_do_not_advertise_upfront_pix_or_mp_keys(client_and_session):
    client, _Session = client_and_session
    response = client.get("/api/contracts/payment-methods")
    assert response.status_code == 200
    data = response.json()
    assert data["provider"] == "asaas"
    assert data["credit_card"] is False
    assert data["account_money"] is False
    assert data["pix"] is True
    assert data["publicKey"] == ""
    assert data["trialDays"] == 7
    assert data["upfrontPaymentAllowed"] is False


def test_legacy_mp_webhook_does_not_activate_unlinked_setup(client_and_session):
    client, Session = client_and_session
    protocol = _accept(client, "pro", "mensal")
    webhook = client.post(
        "/api/integrations/saas-billing/mercado-pago/webhook?data.id=legacy-sub-1&type=subscription_preapproval",
        json={"action": "updated", "data": {"id": "legacy-sub-1"}},
    )
    assert webhook.status_code == 200
    with Session() as db:
        assert db.query(Restaurante).count() == 0


@pytest.mark.parametrize(("cycle", "frequency", "amount"), [
    ("mensal", 1, 99.90),
    ("anual", 12, 1078.92),
])
def test_published_card_checkout_is_unchanged_when_cutover_off(
    client_and_session, monkeypatch, cycle, frequency, amount,
):
    client, Session = client_and_session
    monkeypatch.delenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "false")
    paused = []
    original_pause = saas_billing._pause_authorized_mandate_until_setup

    def record_pause(mandate_id):
        paused.append(mandate_id)
        original_pause(mandate_id)

    monkeypatch.setattr(saas_billing, "_pause_authorized_mandate_until_setup", record_pause)
    caps = client.get("/api/contracts/payment-methods-v2").json()
    assert caps["credit_card"] and caps["publicKey"] == "TEST-public"
    assert "checkoutVersion" not in caps
    assert client.get("/api/contracts/payment-options").status_code == 404

    protocol = _accept(client, "pocket", cycle)
    body = {"payment_method_type": "credit_card", "card_token_id": "tok_synthetic"}
    initial = client.post(f"/api/contracts/{protocol}/billing/setup", json=body)
    retry = client.post(f"/api/contracts/{protocol}/billing/setup", json=body)
    assert initial.status_code == 200, initial.text
    assert initial.json()["trialDays"] == 7
    assert retry.json()["status"] == "already_activated"
    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert setup.provider == "mercado_pago"
        result = saas_billing.default_saas_mp_service.get_preapproval(setup.provider_subscription_id)
        assert paused == [setup.provider_subscription_id]
        assert result["auto_recurring"]["frequency"] == frequency
        assert result["auto_recurring"]["transaction_amount"] == amount
        assert result["auto_recurring"]["free_trial"] == {"frequency": 7, "frequency_type": "days"}
        assert db.query(SaaSSubscription).count() == 1


def test_published_pix_and_card_cannot_switch_to_cutover_while_contract_is_financially_bound(
    client_and_session, monkeypatch,
):
    client, Session = client_and_session
    monkeypatch.delenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED")
    protocol = _accept(client, "pocket", "mensal")
    with Session.begin() as db:
        upsert_billing_setup(db, protocol=protocol, provider="asaas",
                             payment_method_type="pix", status="pending",
                             provider_payment_method_reference="asaas-fixture")

    def unexpected_call(**_kwargs):
        pytest.fail("An Asaas-bound contract must not call Mercado Pago")

    monkeypatch.setattr(saas_billing.default_saas_mp_service, "create_preapproval", unexpected_call)
    assert client.post(f"/api/contracts/{protocol}/billing/pix/select").status_code == 409
    assert client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "credit_card", "card_token_id": "tok_synthetic"},
    ).status_code == 409
    with Session() as db:
        setup = get_billing_setup(db, protocol)
        assert (setup.provider, setup.provider_payment_method_reference) == ("asaas", "asaas-fixture")
        assert db.query(Restaurante).count() == 0


def test_configured_cutover_with_asaas_off_never_falls_back_to_published_mp(
    client_and_session, monkeypatch,
):
    client, Session = client_and_session
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "false")

    protocol = _accept(client, "pocket", "mensal")
    assert client.get("/api/contracts/payment-methods-v2").json()["checkoutVersion"] == "v5"
    assert client.get("/api/contracts/payment-methods-v2").json()["pix"] is False
    assert client.post(f"/api/contracts/{protocol}/billing/pix/select").status_code == 503
    assert client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "credit_card", "card_token_id": "tok_synthetic"},
    ).status_code == 410
    with Session() as db:
        assert get_billing_setup(db, protocol) is None
        assert db.query(SaaSSubscription).count() == 0
