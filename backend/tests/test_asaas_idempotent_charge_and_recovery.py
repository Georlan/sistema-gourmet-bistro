from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractInvite, RestaurantContractAcceptance
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import (
    DirectPixFeeInvoice,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.direct_pix_billing import billing_summary
from app.services.saas_asaas import (
    NormalizedProviderCustomer,
    SaasAsaasError,
    default_saas_asaas_service,
)
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import SaaSBillingWebhookEvent

TENANT_ID = 9781
VALID_CPF = "52998224725"


def _cleanup(db):
    from app.session_models import UserSessionVersion

    db.query(SaaSBillingWebhookEvent).filter_by(restaurante_id=TENANT_ID).delete(synchronize_session=False)
    db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(UserSessionVersion).filter(UserSessionVersion.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(Usuario).filter(Usuario.restaurante_id == TENANT_ID).delete(synchronize_session=False)
    db.query(Restaurante).filter(Restaurante.id == TENANT_ID).delete(synchronize_session=False)
    db.query(ContractAcceptance).filter(ContractAcceptance.email == f"owner{TENANT_ID}@koma.test.br").delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test_key_9781")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test_9781")

    Base.metadata.create_all(bind=engine)
    ContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    RestaurantContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    ContractInvite.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingSetup.__table__.create(bind=engine, checkfirst=True)
    SaaSCommercialGrant.__table__.create(bind=engine, checkfirst=True)
    SaaSSubscription.__table__.create(bind=engine, checkfirst=True)
    DirectPixFeeInvoice.__table__.create(bind=engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingWebhookEvent.__table__.create(bind=engine, checkfirst=True)
    restaurant_trials.create(bind=engine, checkfirst=True)
    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def _seed_accepted_past_due_tenant() -> tuple[int, str]:
    now = dt.datetime.now(dt.timezone.utc)
    due_at = now - dt.timedelta(days=10)
    trial_start = now - dt.timedelta(days=20)
    trial_end = due_at
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_ID):
            db.add(
                Restaurante(
                    id=TENANT_ID,
                    nome=f"Loja Idempotencia {TENANT_ID}",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                    account_type="real",
                )
            )
            db.flush()
            admin = Usuario(
                restaurante_id=TENANT_ID,
                nome="Admin Teste",
                email=f"owner{TENANT_ID}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(admin)
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=TENANT_ID,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Test founders",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_ID,
                    provider="asaas",
                    provider_customer_id="cus_test_9781",
                    payment_method_type="pix",
                    status="past_due",
                    billing_cycle="monthly",
                    billing_due_day=due_at.day,
                    trial_started_at=trial_start,
                    trial_ends_at=trial_end,
                    first_charge_eligible_at=due_at,
                    current_period_end=due_at,
                    grace_days=5,
                    grace_until=due_at + dt.timedelta(days=5),
                    delinquency_block_enabled=True,
                )
            )
            db.commit()
            admin_id = str(admin.id)
            token = create_access_token(
                subject=str(admin_id),
                restaurante_id=TENANT_ID,
                role="admin",
                token_version=1,
            )
    client = TestClient(app)
    resp = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Empresa Teste LTDA",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": f"Loja Idempotencia {TENANT_ID}",
            "representative_name": "Admin Teste",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietário",
            "email": f"owner{TENANT_ID}@koma.test.br",
            "phone": "85999990001",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "plan": "pocket",
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "documents": {
                "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
                "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
                "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
                "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
            },
        },
    )
    assert resp.status_code == 201, resp.text
    return admin_id, token


class _AmbiguousAsaasProvider:
    """Simulates Asaas creating a charge on POST, losing the response, and lagging search visibility."""

    def __init__(self):
        self.created_payments: list[dict] = []
        self.search_visible: bool = False
        self.fail_next_post_with_timeout: bool = True

    def find_payment_by_external_reference(self, external_reference: str):
        if not self.search_visible:
            return None
        for p in self.created_payments:
            if p["externalReference"] == external_reference:
                return dict(p)
        return None

    def create_payment(self, **kwargs):
        payment_id = f"pay_ambiguous_{len(self.created_payments) + 1}"
        payment = {
            "id": payment_id,
            "customer": kwargs["customer_id"],
            "externalReference": kwargs["external_reference"],
            "status": "PENDING",
            "billingType": kwargs["billing_type"],
            "value": float(kwargs["value"]),
            "netValue": float(kwargs["value"]) - 0.79,
            "invoiceUrl": f"https://www.asaas.com/i/{payment_id}",
        }
        # Provider actually persisted the payment!
        self.created_payments.append(payment)
        if self.fail_next_post_with_timeout:
            self.fail_next_post_with_timeout = False
            raise SaasAsaasError("Read timed out waiting for Asaas response", status_code=504)
        return dict(payment)

    def get_payment(self, payment_id: str):
        for p in self.created_payments:
            if p["id"] == payment_id:
                return dict(p)
        raise SaasAsaasError("not found", status_code=404)

    def get_pix_qr_code(self, payment_id: str):
        return {
            "encodedImage": "iVBORw0KGgo=",
            "payload": f"000201PIX_{payment_id}",
            "expirationDate": "2026-12-30 23:59:59",
        }


def test_ambiguous_post_timeout_with_empty_search_must_not_create_duplicate_charge(monkeypatch):
    _, token = _seed_accepted_past_due_tenant()
    provider = _AmbiguousAsaasProvider()

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", provider.find_payment_by_external_reference)
    monkeypatch.setattr(default_saas_asaas_service, "create_payment", provider.create_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_payment", provider.get_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_pix_qr_code", provider.get_pix_qr_code)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}"}

    # 1. First POST: provider creates charge, response times out, immediate search returns empty.
    r1 = client.post("/api/subscription/asaas/charge", headers=headers, json={"billing_type": "PIX", "allow_early": True})
    assert r1.status_code == 200, r1.text
    assert r1.json()["status"] == "verifying"
    assert r1.json()["providerStatus"] == "UNCERTAIN"
    assert len(provider.created_payments) == 1

    # Account read reflects "verificando" state (survives F5 / restart)
    sub_res = client.get("/api/subscription", headers=headers)
    assert sub_res.status_code == 200, sub_res.text
    assert sub_res.json()["subscription"]["currentInvoice"]["operatorStatus"] == "verificando"
    assert sub_res.json()["subscription"]["currentInvoice"]["providerStatus"] == "UNCERTAIN"

    # 2. Retry POST while search is STILL empty (simulating lag / restart): MUST NOT create a second charge!
    r2 = client.post("/api/subscription/asaas/charge", headers=headers, json={"billing_type": "PIX", "allow_early": True})
    assert r2.status_code == 200, r2.text
    assert r2.json()["status"] == "verifying"
    assert len(provider.created_payments) == 1

    # 3. Provider search finally becomes visible; status reconciliation recovers the SAME charge without new POST.
    provider.search_visible = True
    r3 = client.get("/api/subscription/asaas/status", headers=headers)
    assert r3.status_code == 200, r3.text
    body3 = r3.json()
    assert body3["paymentId"] == "pay_ambiguous_1"
    assert body3["qrCode"] == "000201PIX_pay_ambiguous_1"
    assert len(provider.created_payments) == 1


def test_webhook_confirmation_releases_access_and_rejects_mismatches_and_out_of_order(monkeypatch):
    _, token = _seed_accepted_past_due_tenant()
    provider = _AmbiguousAsaasProvider()

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", provider.find_payment_by_external_reference)
    monkeypatch.setattr(default_saas_asaas_service, "create_payment", provider.create_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_payment", provider.get_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_pix_qr_code", provider.get_pix_qr_code)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}"}
    wh_headers = {"asaas-access-token": "whsec_test_9781"}

    # Ambiguous POST: charge created on provider, response lost
    r1 = client.post("/api/subscription/asaas/charge", headers=headers, json={"billing_type": "PIX", "allow_early": True})
    assert r1.status_code == 200
    assert r1.json()["status"] == "verifying"

    # Before payment confirmation, sales remain blocked
    with SessionLocal() as db, tenant_session_scope(db, TENANT_ID):
        summary_before = billing_summary(db, TENANT_ID)
        assert summary_before["new_sales_allowed"] is False

    # Mismatched amount webhook must be disputed and MUST NOT release access
    provider.created_payments[0]["value"] = 10.00
    bad_wh = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers=wh_headers,
        json={"id": "evt_bad_amt", "event": "PAYMENT_CONFIRMED", "payment": dict(provider.created_payments[0])},
    )
    assert bad_wh.status_code == 200
    assert bad_wh.json()["reconciled"] is False
    assert bad_wh.json()["reason"] == "amount_mismatch"

    with SessionLocal() as db, tenant_session_scope(db, TENANT_ID):
        assert billing_summary(db, TENANT_ID)["new_sales_allowed"] is False

    # Valid webhook with exact store/invoice/amount confirms and releases access (even when provider_payment_id was None!)
    provider.created_payments[0]["value"] = 79.90
    provider.created_payments[0]["status"] = "CONFIRMED"
    ok_wh = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers=wh_headers,
        json={"id": "evt_ok_1", "event": "PAYMENT_CONFIRMED", "payment": dict(provider.created_payments[0])},
    )
    assert ok_wh.status_code == 200
    assert ok_wh.json()["reconciled"] is True

    with SessionLocal() as db, tenant_session_scope(db, TENANT_ID):
        summary_after = billing_summary(db, TENANT_ID)
        assert summary_after["new_sales_allowed"] is True

    # Repeated webhook is idempotent
    dup_wh = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers=wh_headers,
        json={"id": "evt_ok_1", "event": "PAYMENT_CONFIRMED", "payment": dict(provider.created_payments[0])},
    )
    assert dup_wh.status_code == 200
    assert dup_wh.json()["duplicate"] is True
    assert dup_wh.json()["reconciled"] is False

    # Out-of-order PAYMENT_OVERDUE after paid is ignored and keeps access released
    late_overdue = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers=wh_headers,
        json={"id": "evt_late_overdue", "event": "PAYMENT_OVERDUE", "payment": {**provider.created_payments[0], "status": "OVERDUE"}},
    )
    assert late_overdue.status_code == 200
    assert late_overdue.json()["reconciled"] is False
    assert late_overdue.json()["reason"] == "overdue_after_paid"
    with SessionLocal() as db, tenant_session_scope(db, TENANT_ID):
        assert billing_summary(db, TENANT_ID)["new_sales_allowed"] is True


def test_status_reconciliation_recovers_paid_charge_without_webhook_and_without_new_pix(monkeypatch):
    _, token = _seed_accepted_past_due_tenant()
    provider = _AmbiguousAsaasProvider()

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", provider.find_payment_by_external_reference)
    monkeypatch.setattr(default_saas_asaas_service, "create_payment", provider.create_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_payment", provider.get_payment)
    monkeypatch.setattr(default_saas_asaas_service, "get_pix_qr_code", provider.get_pix_qr_code)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}"}

    r1 = client.post("/api/subscription/asaas/charge", headers=headers, json={"billing_type": "PIX", "allow_early": True})
    assert r1.status_code == 200
    assert r1.json()["status"] == "verifying"

    # Provider settles payment without webhook arriving; search becomes visible
    provider.search_visible = True
    provider.created_payments[0]["status"] = "RECEIVED"

    r_status = client.get("/api/subscription/asaas/status", headers=headers)
    assert r_status.status_code == 200, r_status.text
    assert r_status.json()["status"] == "approved"
    assert r_status.json()["reconciled"] is True
    assert len(provider.created_payments) == 1

    with SessionLocal() as db, tenant_session_scope(db, TENANT_ID):
        assert billing_summary(db, TENANT_ID)["new_sales_allowed"] is True
