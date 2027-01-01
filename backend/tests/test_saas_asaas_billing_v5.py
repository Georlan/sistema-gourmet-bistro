"""Matriz completa de testes KÔMA Billing V5 — Asaas, Founder, Fatura Única e Webhooks."""
from __future__ import annotations

import datetime as dt
import json
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.config import settings
from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.routes import super_admin_finance
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services import saas_asaas_billing
from app.services.billing_service import (
    FounderPriceConflictError,
    asaas_refund_restricts_sales,
    resolve_tenant_entitlement,
    resolve_tenant_subscription_price,
)
from app.services.direct_pix_billing import billing_summary, new_sales_allowed, utc
from app.services.saas_asaas import SaasAsaasError, SaasAsaasService
from app.services.saas_asaas_billing import (
    _refund_access_window,
    advance_paid_period_preserving_anchor,
    asaas_invoice_reference,
    ensure_asaas_invoice_charge,
    migrate_tenant_to_asaas,
    reconcile_asaas_invoice_status,
    reconcile_asaas_payment_event,
)
from app.services.saas_billing_provider import resolve_active_saas_provider
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent, SaaSCompanyReceipt

TENANT_ID = 98701
OTHER_TENANT_ID = 98702
WEBHOOK_TOKEN = "whsec_koma_asaas_test_token_1234567890abcdef"
API_KEY = "$aact_hmlg_test_api_key_9876543210"


class FakeAsaasBackend:
    """Simula a API v3 oficial do Asaas via httpx.MockTransport."""

    def __init__(self):
        self.customers: dict[str, dict] = {}
        self.payments: dict[str, dict] = {}
        self.subscriptions: dict[str, dict] = {}
        self.calls: list[tuple[str, str]] = []
        self.fail_next_post_payment_timeout = False
        self.create_timeout_but_persisted = False
        self.unavailable = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/v3")
        self.calls.append((request.method, path))

        if request.headers.get("access_token") != API_KEY:
            return httpx.Response(401, json={"errors": [{"description": "Invalid access_token"}]})

        if self.unavailable:
            return httpx.Response(503, json={"errors": [{"description": "Service Unavailable"}]})

        if request.method == "GET" and path == "/customers":
            ref = request.url.params.get("externalReference", "")
            matches = [c for c in self.customers.values() if c.get("externalReference") == ref]
            return httpx.Response(200, json={"data": matches})

        if request.method == "POST" and path == "/customers":
            body = json.loads(request.content.decode())
            cid = f"cus_{len(self.customers) + 1:06d}"
            customer = {"id": cid, **body}
            self.customers[cid] = customer
            return httpx.Response(200, json=customer)

        if request.method == "GET" and path == "/payments":
            ref = request.url.params.get("externalReference", "")
            matches = [p for p in self.payments.values() if p.get("externalReference") == ref]
            return httpx.Response(200, json={"data": matches})

        if request.method == "POST" and path == "/payments":
            body = json.loads(request.content.decode())
            if self.fail_next_post_payment_timeout:
                self.fail_next_post_payment_timeout = False
                if self.create_timeout_but_persisted:
                    self.create_timeout_but_persisted = False
                    pid = f"pay_{len(self.payments) + 1:06d}"
                    self.payments[pid] = {
                        "id": pid,
                        "status": "PENDING",
                        "invoiceUrl": f"https://sandbox.asaas.com/i/{pid}",
                        "netValue": round(float(body["value"]) - 0.99, 2),
                        **body,
                    }
                raise httpx.ReadTimeout("Simulated read timeout")
            pid = f"pay_{len(self.payments) + 1:06d}"
            payment = {
                "id": pid,
                "status": "PENDING",
                "invoiceUrl": f"https://sandbox.asaas.com/i/{pid}",
                "netValue": round(float(body["value"]) - 0.99, 2),
                **body,
            }
            self.payments[pid] = payment
            return httpx.Response(200, json=payment)

        if request.method == "GET" and path.startswith("/payments/") and path.endswith("/pixQrCode"):
            pid = path.split("/")[2]
            if pid not in self.payments:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            p = self.payments[pid]
            return httpx.Response(
                200,
                json={
                    "encodedImage": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                    "payload": f"00020101021226830014br.gov.bcb.pix2561sandbox.asaas.com/{pid}5204000053039865405{p['value']:.2f}5802BR",
                    "expirationDate": "2026-12-31 23:59:59",
                },
            )

        if request.method == "GET" and path.startswith("/payments/"):
            pid = path.split("/")[2]
            if pid not in self.payments:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            return httpx.Response(200, json=self.payments[pid])

        if request.method == "POST" and path.startswith("/sandbox/payment/") and path.endswith("/confirm"):
            pid = path.split("/")[3]
            if pid not in self.payments:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            self.payments[pid]["status"] = "RECEIVED"
            self.payments[pid]["confirmedDate"] = "2026-11-30"
            self.payments[pid]["paymentDate"] = "2026-11-30"
            return httpx.Response(200, json=self.payments[pid])

        if request.method == "DELETE" and path.startswith("/subscriptions/"):
            sid = path.split("/")[2]
            return httpx.Response(200, json={"deleted": True, "id": sid})

        return httpx.Response(404, json={"errors": [{"description": f"Unhandled {request.method} {path}"}]})

    def service(self) -> SaasAsaasService:
        return SaasAsaasService(
            api_key=API_KEY,
            webhook_token=WEBHOOK_TOKEN,
            asaas_env="sandbox",
            enabled=True,
            transport=httpx.MockTransport(self.handler),
        )


@pytest.fixture(autouse=True)
def setup_clean_tenants(monkeypatch):
    from app.database import engine

    ContractEvidenceBase.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", API_KEY)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", WEBHOOK_TOKEN)

    db = SessionLocal()
    try:
        for tid in (TENANT_ID, OTHER_TENANT_ID):
            db.query(SaaSCompanyReceipt).filter_by(restaurante_id=tid).delete()
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(SaaSBillingSetup).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
        db.query(SaaSBillingWebhookEvent).delete()
        db.commit()

        r1 = Restaurante(id=TENANT_ID, nome="Restaurante Founder Sintetico", plano="pocket", billing_mode="subscription", saas_status="active")
        r2 = Restaurante(id=OTHER_TENANT_ID, nome="Restaurante Isolado B", plano="pro", billing_mode="subscription", saas_status="active")
        db.add_all([r1, r2])
        u1 = Usuario(id=f"adm-{TENANT_ID}", email="founder@sintetico.test", nome="Founder Admin", cargo="admin", restaurante_id=TENANT_ID, status="ativo")
        u2 = Usuario(id=f"adm-{OTHER_TENANT_ID}", email="outro@sintetico.test", nome="Outro Admin", cargo="admin", restaurante_id=OTHER_TENANT_ID, status="ativo")
        db.add_all([u1, u2])
        db.commit()
        yield
    finally:
        db.query(SaaSBillingWebhookEvent).delete()
        for tid in (TENANT_ID, OTHER_TENANT_ID):
            db.query(SaaSCompanyReceipt).filter_by(restaurante_id=tid).delete()
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(SaaSBillingSetup).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
        db.commit()
        db.close()


def _link_contract(db, *, tenant_id: int, amount: str, plan: str = "pocket", cycle: str = "monthly", tax_id: str = "52998224725"):
    acc_id = str(uuid.uuid4())
    protocol = f"KOMA-CTR-20261129-{uuid.uuid4().hex[:12].upper()}"
    receipt = {
        "contractingParty": {"taxId": tax_id},
        "commercial": {
            "plan": plan,
            "billingCycle": cycle,
            "fixedMonthlyPrice": amount if cycle == "monthly" else "79.90",
            "billingAmount": amount,
            "annualMonthlyEquivalent": "71.91" if cycle == "annual" else None,
            "marketplaceRate": "0.000000",
            "pricingVersion": "2026-11-business-v4",
        },
        "documents": {"version": "v3.7"},
    }
    db.add(
        ContractAcceptance(
            id=acc_id,
            protocol=protocol,
            request_id=str(uuid.uuid4()),
            restaurant_name="Restaurante Sintetico",
            contracting_party_name="Restaurante Sintetico LTDA",
            contracting_party_tax_id_encrypted=encrypt_field(tax_id),
            contracting_party_tax_id_last4=tax_id[-4:],
            representative_name="Representante Sintetico",
            representative_tax_id_encrypted=encrypt_field(tax_id),
            representative_tax_id_last4=tax_id[-4:],
            representative_role="socio",
            email="founder@sintetico.test",
            phone="85999990000",
            plan=plan,
            billing_cycle=cycle,
            fixed_monthly_price=Decimal(amount),
            billing_amount=Decimal(amount),
            marketplace_rate=Decimal("0.000000"),
            legal_version="v3.7",
            terms_hash="a" * 64,
            commercial_hash="b" * 64,
            dpa_hash="c" * 64,
            privacy_hash="d" * 64,
            terms_snapshot="{}",
            commercial_snapshot="{}",
            dpa_snapshot="{}",
            privacy_snapshot="{}",
            legal_source_commit="0" * 40,
            legal_source_blob_sha="0" * 40,
            source_ip_encrypted=encrypt_field("127.0.0.1"),
            source_ip_hash="e" * 64,
            user_agent="pytest",
            user_agent_hash="f" * 64,
            receipt_snapshot_encrypted=encrypt_field(json.dumps(receipt)),
        )
    )
    db.add(
        RestaurantContractAcceptance(
            id=str(uuid.uuid4()),
            acceptance_id=acc_id,
            restaurante_id=tenant_id,
        )
    )
    db.flush()
    return protocol


def _seed_founder_subscription(db, *, tenant_id: int = TENANT_ID, trial_end: dt.datetime, cycle: str = "monthly", with_contract: str | None = "79.90"):
    if with_contract is not None:
        _link_contract(db, tenant_id=tenant_id, amount=with_contract, cycle=cycle)
    db.add(
        SaaSCommercialGrant(
            restaurante_id=tenant_id,
            cohort_code="founders_5",
            fixed_monthly_price=Decimal("79.90"),
            free_addon_licenses=True,
            active=True,
            granted_by="superadmin",
            reason="Founder historico sintetico",
        )
    )
    sub = SaaSSubscription(
        restaurante_id=tenant_id,
        provider="asaas",
        payment_method_type="pix",
        billing_cycle=cycle,
        status="trialing",
        trial_started_at=trial_end - dt.timedelta(days=7),
        trial_ends_at=trial_end,
        current_period_start=trial_end - dt.timedelta(days=7),
        current_period_end=trial_end,
    )
    db.add(sub)
    db.commit()
    return sub


@pytest.fixture
def db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


def test_environment_guardrails_reject_sandbox_in_production_and_matching_tokens(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    svc = SaasAsaasService(api_key="$aact_hmlg_123", webhook_token="tok_abc", asaas_env="sandbox", enabled=True)
    with pytest.raises(SaasAsaasError, match="proibido em ambiente de produção"):
        svc._ensure_ready()

    monkeypatch.setenv("ENVIRONMENT", "test")
    same = SaasAsaasService(api_key="secret123", webhook_token="secret123", asaas_env="sandbox", enabled=True)
    with pytest.raises(SaasAsaasError, match="não pode ser igual"):
        same._ensure_ready()

    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "false")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "false")
    assert resolve_active_saas_provider() == "mercado_pago"
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    assert resolve_active_saas_provider() == "unavailable"
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "manual_pix")
    assert resolve_active_saas_provider() == "manual_pix"


def test_founder_price_resolution_and_conflict_fail_closed(db):
    trial_end = dt.datetime(2026, 12, 1, 2, 59, 59, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=trial_end, with_contract="79.90")
    resolved = resolve_tenant_subscription_price(db, TENANT_ID)
    assert resolved.amount == Decimal("79.90")
    assert resolved.is_founder is True
    assert resolved.plan_label == "KÔMA Founders"

    # Divergência entre grant (79.90) e contrato (99.90) deve abortar emissão automática
    _link_contract(db, tenant_id=OTHER_TENANT_ID, amount="99.90")
    db.add(
        SaaSCommercialGrant(
            restaurante_id=OTHER_TENANT_ID,
            cohort_code="founders_5",
            fixed_monthly_price=Decimal("79.90"),
            free_addon_licenses=True,
            active=True,
            granted_by="superadmin",
            reason="Conflito proposital",
        )
    )
    db.commit()
    with pytest.raises(FounderPriceConflictError):
        resolve_tenant_subscription_price(db, OTHER_TENANT_ID)


def test_founder_full_lifecycle_no_charge_during_trial_and_grace_restoration(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    # Último dia grátis: 30/11/2026 inteiro em Fortaleza.
    trial_end = dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=trial_end)

    last_free_day = dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc)
    summary_free = billing_summary(db, TENANT_ID, now=last_free_day)
    assert summary_free["last_trial_day"] is True
    assert summary_free["new_sales_allowed"] is True

    # A janela de pagamento antecipado de renovações não autoriza cobrar no trial.
    with tenant_session_scope(db, TENANT_ID):
        before_due = ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            allow_early=True,
            now=trial_end - dt.timedelta(microseconds=1),
            asaas_service=svc,
        )
    assert before_due["status"] == "not_due"
    assert not fake.payments
    assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).count() == 0

    with tenant_session_scope(db, TENANT_ID):
        charge = ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            allow_early=True,
            now=trial_end,
            asaas_service=svc,
        )
    assert charge["amount"] == "79.90"
    assert charge["hostedInvoiceUrl"].startswith("https://sandbox.asaas.com/i/")
    assert "000201" in charge["qrCode"]
    assert charge["isFounder"] is True

    # Repetição idempotente retorna a mesma cobrança
    with tenant_session_scope(db, TENANT_ID):
        charge_repeat = ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            allow_early=True,
            now=trial_end,
            asaas_service=svc,
        )
    assert charge_repeat["paymentId"] == charge["paymentId"]
    assert len(fake.payments) == 1

    # Confirma via sandbox -> webhook PAYMENT_CONFIRMED -> preserva período integral até 31/12 BRT
    svc.confirm_sandbox_payment(charge["paymentId"])
    fake.payments[charge["paymentId"]]["status"] = "CONFIRMED"
    fake.unavailable = True
    with pytest.raises(HTTPException) as unavailable:
        reconcile_asaas_payment_event(
            db, event_id="evt_first_cycle_1", event_type="PAYMENT_CONFIRMED",
            payment_payload=fake.payments[charge["paymentId"]], asaas_service=svc,
        )
    assert unavailable.value.status_code == 502
    fake.unavailable = False
    res = reconcile_asaas_payment_event(
        db,
        event_id="evt_first_cycle_1",
        event_type="PAYMENT_CONFIRMED",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    assert res["reconciled"] is True
    inbox = db.query(SaaSBillingWebhookEvent).filter_by(provider_event_id="evt_first_cycle_1").one()
    assert inbox.processing_status == "processed"
    assert inbox.payload_summary["retry_count"] == 1
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    assert sub.status == "active"
    start_utc = sub.current_period_start.replace(tzinfo=dt.timezone.utc) if sub.current_period_start.tzinfo is None else sub.current_period_start
    end_utc = sub.current_period_end.replace(tzinfo=dt.timezone.utc) if sub.current_period_end.tzinfo is None else sub.current_period_end
    assert start_utc == trial_end  # Não perdeu o último dia grátis!
    assert end_utc == dt.datetime(2027, 1, 1, 3, 0, tzinfo=dt.timezone.utc)

    invoice = db.get(DirectPixFeeInvoice, charge["invoiceId"])
    assert invoice.confirmed_at and invoice.paid_at is None
    # Webhook duplicado e PAYMENT_RECEIVED subsequente NÃO estendem novamente
    dup = reconcile_asaas_payment_event(
        db,
        event_id="evt_first_cycle_1",
        event_type="PAYMENT_CONFIRMED",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    assert dup["duplicate"] is True
    fake.payments[charge["paymentId"]].update(status="RECEIVED", creditDate="2026-12-02")
    received = reconcile_asaas_payment_event(
        db,
        event_id="evt_early_2",
        event_type="PAYMENT_RECEIVED",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    assert received["reconciled"] is True
    db.refresh(invoice)
    assert invoice.paid_at.date() == dt.date(2026, 12, 2)
    db.refresh(sub)
    end_after = sub.current_period_end.replace(tzinfo=dt.timezone.utc) if sub.current_period_end.tzinfo is None else sub.current_period_end
    assert end_after == end_utc


def test_grace_expiration_restores_after_payment_and_ignores_out_of_order_overdue(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)

    with tenant_session_scope(db, TENANT_ID):
        charge = ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            now=due,
            asaas_service=svc,
        )
    # Durante carência de 5 dias: vendas permitidas
    assert new_sales_allowed(db, TENANT_ID, now=due + dt.timedelta(days=5)) is True
    # Após 5 dias: restrito
    expired = due + dt.timedelta(days=5, seconds=1)
    assert new_sales_allowed(db, TENANT_ID, now=expired) is False
    assert billing_summary(db, TENANT_ID, now=expired)["status"] == "restricted"

    fake.payments[charge["paymentId"]]["status"] = "OVERDUE"
    # Webhook PAYMENT_OVERDUE marca past_due com grace_until
    reconcile_asaas_payment_event(
        db,
        event_id="evt_overdue_1",
        event_type="PAYMENT_OVERDUE",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    assert sub.status == "past_due"

    # Pagamento confirmado restaura imediatamente
    svc.confirm_sandbox_payment(charge["paymentId"])
    reconcile_asaas_payment_event(
        db,
        event_id="evt_paid_1",
        event_type="PAYMENT_CONFIRMED",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    db.refresh(sub)
    assert sub.status == "active"
    assert sub.grace_until is None
    assert new_sales_allowed(db, TENANT_ID, now=expired) is True

    # Webhook OVERDUE fora de ordem após quitação é ignorado
    ooo = reconcile_asaas_payment_event(
        db,
        event_id="evt_ooo_overdue",
        event_type="PAYMENT_OVERDUE",
        payment_payload=fake.payments[charge["paymentId"]],
        asaas_service=svc,
    )
    assert ooo["reconciled"] is False
    assert ooo["reason"] == "overdue_after_paid"
    db.refresh(sub)
    assert sub.status == "active"


def test_timeout_recovery_by_external_reference_and_concurrent_requests(db):
    fake = FakeAsaasBackend()
    fake.fail_next_post_payment_timeout = True
    fake.create_timeout_but_persisted = True
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)

    # Primeira chamada sofre ReadTimeout depois que Asaas criou a cobrança;
    # recuperação imediata por externalReference localiza a cobrança sem duplicar no Asaas!
    recovered = ensure_asaas_invoice_charge(
        db,
        restaurant_id=TENANT_ID,
        payer_email="founder@sintetico.test",
        now=due,
        asaas_service=svc,
    )
    assert len(fake.payments) == 1
    assert recovered["paymentId"] == next(iter(fake.payments))

    # Segunda chamada reutiliza a mesma cobrança sem duplicar no Asaas!
    reused = ensure_asaas_invoice_charge(
        db,
        restaurant_id=TENANT_ID,
        payer_email="founder@sintetico.test",
        now=due,
        asaas_service=svc,
    )
    assert len(fake.payments) == 1
    assert reused["paymentId"] == recovered["paymentId"]
    assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).count() == 1


def test_webhook_security_cross_tenant_amount_mismatch_refund_and_chargeback(db, monkeypatch):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)

    charge = ensure_asaas_invoice_charge(
        db,
        restaurant_id=TENANT_ID,
        payer_email="founder@sintetico.test",
        now=due,
        asaas_service=svc,
    )
    pid = charge["paymentId"]

    # Webhook HTTP sem token válido -> 401
    with TestClient(app) as client:
        r_bad = client.post(
            "/api/integrations/saas-billing/asaas/webhook",
            json={"id": "evt_unauth", "event": "PAYMENT_CONFIRMED", "payment": {"id": pid}},
            headers={"asaas-access-token": "wrong_token"},
        )
        assert r_bad.status_code == 401

    # Valor divergente no provedor -> disputed, não quita
    fake.payments[pid]["value"] = 50.00
    fake.payments[pid]["status"] = "RECEIVED"
    mismatch = reconcile_asaas_payment_event(
        db,
        event_id="evt_mismatch",
        event_type="PAYMENT_RECEIVED",
        payment_payload=fake.payments[pid],
        asaas_service=svc,
    )
    assert mismatch["reconciled"] is False
    assert mismatch["reason"] == "amount_mismatch"
    assert db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one().status == "open"

    # Pagamento pertencente a outro customer -> disputed
    fake.payments[pid]["value"] = 79.90
    orig_customer = fake.payments[pid]["customer"]
    fake.payments[pid]["customer"] = "cus_other_tenant_hijack"
    hijack = reconcile_asaas_payment_event(
        db,
        event_id="evt_hijack",
        event_type="PAYMENT_RECEIVED",
        payment_payload=fake.payments[pid],
        asaas_service=svc,
    )
    assert hijack["reconciled"] is False
    assert hijack["reason"] == "customer_mismatch"

    # Restaura customer legítimo e confirma -> quita -> estorno e chargeback auditados
    fake.payments[pid]["customer"] = orig_customer
    reconcile_asaas_payment_event(
        db,
        event_id="evt_ok",
        event_type="PAYMENT_RECEIVED",
        payment_payload=fake.payments[pid],
        asaas_service=svc,
    )
    assert db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one().status == "paid"

    fake.payments[pid]["status"] = "REFUNDED"
    ref_res = reconcile_asaas_payment_event(
        db,
        event_id="evt_refund",
        event_type="PAYMENT_REFUNDED",
        payment_payload=fake.payments[pid],
        asaas_service=svc,
    )
    assert ref_res["reconciled"] is True
    assert db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one().status == "refunded"
    assert db.query(SaaSCommercialGrant).filter_by(restaurante_id=TENANT_ID, active=True).count() == 1

    fake.payments[pid]["status"] = "CHARGEBACK_REQUESTED"
    cb_res = reconcile_asaas_payment_event(
        db,
        event_id="evt_cb",
        event_type="PAYMENT_CHARGEBACK_REQUESTED",
        payment_payload=fake.payments[pid],
        asaas_service=svc,
    )
    assert cb_res["reconciled"] is True
    assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_ID, action="SAAS_ASAAS_CHARGEBACK").count() == 1


def _new_refund_test_charge(db, *, due, svc):
    _seed_founder_subscription(db, trial_end=due)
    with tenant_session_scope(db, TENANT_ID):
        return ensure_asaas_invoice_charge(
            db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test",
            now=due, asaas_service=svc,
        )


def test_partial_asaas_refunds_use_only_new_verified_completed_amounts(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    payment["status"] = "RECEIVED"

    def webhook(event_id, event_type="PAYMENT_PARTIALLY_REFUNDED"):
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type, payment_payload=payment, asaas_service=svc,
        )

    assert webhook("evt_paid", "PAYMENT_RECEIVED")["reconciled"] is True
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    paid_until = sub.current_period_end
    payment["refunds"] = [{"status": "PENDING", "value": 10}, {"status": "CANCELLED", "value": 9}]
    assert webhook("evt_pending")["reconciled"] is False
    assert webhook("evt_processing", "PAYMENT_REFUND_IN_PROGRESS")["reason"] == "payment_refund_in_progress"
    assert webhook("evt_denied", "PAYMENT_REFUND_DENIED")["reason"] == "payment_refund_denied"
    assert not db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count()

    payment["refunds"][0]["status"] = "DONE"
    assert webhook("evt_done")["reconciled"] is True
    assert webhook("evt_done_again")["reconciled"] is False

    payment["refunds"].append({"status": "DONE", "value": 5})
    recovered = reconcile_asaas_invoice_status(
        db, restaurant_id=TENANT_ID, invoice_id=charge["invoiceId"],
        asaas_service=svc, refresh_settled=True,
    )
    assert recovered["reconciled"] is True
    assert webhook("evt_new_refund_late")["reconciled"] is False
    payment["refunds"].append({"status": "DONE", "value": 100})
    assert webhook("evt_excess")["reason"] == "invalid_partial_refund_amount"

    invoice = db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one()
    assert invoice.status == "paid"
    assert invoice.payment_payload["asaas_settled_partial_refund_total"] == "15.00"
    assert sub.current_period_end == paid_until
    audit = db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_PARTIAL_REFUND",
    ).all()
    assert sorted(row.after_data["refunded_delta"] for row in audit) == ["10.00", "5.00"]
    assert invoice.payment_payload["asaas_posted_refund_total"] == "15.00"
    entries = db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).all()
    assert sorted(row.gross_amount for row in entries) == [Decimal("5.00"), Decimal("10.00")]
    assert {row.status for row in entries} == {"refunded"}
    assert {row.source_type for row in entries} == {"asaas_subscription_refund"}
    assert all(row.received_at and row.fee_amount is None and row.net_amount is None for row in entries)


@pytest.mark.parametrize(("refund_at_utc", "refund_period"), [
    pytest.param("2026-12-01T02:59:59+00:00", "2026-11", id="before-billing-midnight"),
    pytest.param("2026-12-01T03:00:00+00:00", "2026-12", id="at-billing-midnight"),
])
def test_full_refund_posts_only_remaining_credited_cash_and_preserves_original_period(
    db, monkeypatch, refund_at_utc, refund_period,
):
    fake = FakeAsaasBackend()
    svc = fake.service()
    refund_at = dt.datetime.fromisoformat(refund_at_utc)

    class RefundClock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return refund_at.astimezone(tz) if tz else refund_at.astimezone().replace(tzinfo=None)

    # Freeze only the billing module clock. UTC has already crossed into December
    # at both instants, but the refund ledger follows America/Sao_Paulo.
    monkeypatch.setattr(saas_asaas_billing, "dt", SimpleNamespace(
        datetime=RefundClock, date=dt.date, timedelta=dt.timedelta, timezone=dt.timezone,
    ))
    original_period = "2026-10"
    due = dt.datetime.fromisoformat(f"{original_period}-02T12:00:00+00:00")
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    payment.update(status="RECEIVED", creditDate=f"{original_period}-02")

    def webhook(event_id, event_type):
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type, payment_payload=payment, asaas_service=svc,
        )

    assert webhook("evt_cash_credit", "PAYMENT_RECEIVED")["reconciled"]
    payment["refunds"] = [{"status": "DONE", "value": "20.00"}]
    assert webhook("evt_first_cash_refund", "PAYMENT_PARTIALLY_REFUNDED")["reconciled"]

    # A contradictory terminal response is disputed: preserve the invoice and cash ledger.
    payment["status"] = "REFUNDED"
    payment["refunds"].append({"status": "PENDING", "value": "59.90"})
    assert webhook("evt_full_pending", "PAYMENT_REFUNDED")["reason"] == "full_refund_amount_mismatch"
    inv = db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one()
    assert inv.status == "paid"
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count() == 1

    payment["refunds"][1]["status"] = "DONE"
    assert webhook("evt_complete_cash_refund", "PAYMENT_REFUNDED")["reconciled"]
    assert webhook("evt_complete_cash_refund", "PAYMENT_REFUNDED")["duplicate"]
    assert not webhook("evt_complete_cash_refund_again", "PAYMENT_REFUNDED")["reconciled"]
    payment["status"] = "RECEIVED"
    assert webhook("evt_cash_credit_late", "PAYMENT_RECEIVED")["reason"] == "event_after_refund"

    entries = db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).all()
    assert sorted(row.gross_amount for row in entries) == [Decimal("20.00"), Decimal("59.90")]
    assert {row.competence_period for row in entries} == {refund_period}
    monkeypatch.setattr(super_admin_finance, "_discover_restaurant_ids", lambda _db: [TENANT_ID])
    original = super_admin_finance._build_finance_snapshot(db, original_period)
    assert original["received"] == "79.90"
    assert original["net_received_after_gateway"] == "78.91"
    assert original["invoices"]["refunded"]["amount"] == "0.00"
    refunded = super_admin_finance._build_finance_snapshot(db, refund_period)
    assert refunded["received"] == "0.00"
    assert refunded["invoices"]["refunded"]["amount"] == "79.90"
    assert refunded["net_received"] == "-79.90"


def test_postgres_refund_webhook_and_manual_reconciliation_post_once(db):
    if db.bind.dialect.name != "postgresql":
        pytest.skip("requires isolated PostgreSQL row locks")
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    payment["status"] = "RECEIVED"
    assert reconcile_asaas_payment_event(
        db, event_id="evt_pg_credit", event_type="PAYMENT_RECEIVED",
        payment_payload=payment, asaas_service=svc,
    )["reconciled"]
    payment.update(status="REFUNDED", refunds=[{"status": "DONE", "value": "79.90"}])

    start = threading.Barrier(2)

    def callback():
        with SessionLocal() as session:
            start.wait(timeout=5)
            return reconcile_asaas_payment_event(
                session, event_id="evt_pg_refund", event_type="PAYMENT_REFUNDED",
                payment_payload=payment, asaas_service=svc,
            )["reconciled"]

    def recovery():
        with SessionLocal() as session, tenant_session_scope(session, TENANT_ID):
            start.wait(timeout=5)
            return reconcile_asaas_invoice_status(
                session, restaurant_id=TENANT_ID, invoice_id=charge["invoiceId"],
                asaas_service=svc, refresh_settled=True,
            )["reconciled"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [pool.submit(callback), pool.submit(recovery)]
        assert sorted([result.result(timeout=15) for result in pending]) == [False, True]

    db.expire_all()
    reversal = db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).one()
    assert reversal.gross_amount == Decimal("79.90")
    assert db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_PAYMENT_REFUNDED",
    ).count() == 1


def test_refund_before_credit_is_audited_without_fabricating_cash_debit(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    payment["status"] = "CONFIRMED"

    def webhook(event_id, event_type):
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type, payment_payload=payment, asaas_service=svc,
        )

    assert webhook("evt_confirmed_no_credit", "PAYMENT_CONFIRMED")["reconciled"]
    payment["refunds"] = [{"status": "DONE", "value": "10.00"}]
    assert webhook("evt_partial_no_credit", "PAYMENT_PARTIALLY_REFUNDED")["reconciled"]
    payment["status"] = "REFUNDED"
    payment["refunds"].append({"status": "DONE", "value": "69.90"})
    assert webhook("evt_full_no_credit", "PAYMENT_REFUNDED")["reconciled"]
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count() == 0
    invoice = db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one()
    assert invoice.status == "refunded" and invoice.paid_at is None
    audit = db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_PAYMENT_REFUNDED",
    ).one()
    assert not audit.after_data["original_credit_recorded"]
    assert audit.after_data["cash_reversal_posted"] == "0.00"


def test_partial_refund_waits_for_credit_before_posting_cash(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    payment["status"] = "CONFIRMED"

    def webhook(event_id, event_type):
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type, payment_payload=payment, asaas_service=svc,
        )

    assert webhook("evt_partial_confirmed", "PAYMENT_CONFIRMED")["reconciled"]
    payment["refunds"] = [{"status": "DONE", "value": "5.00"}]
    assert webhook("evt_partial_not_cash", "PAYMENT_PARTIALLY_REFUNDED")["reconciled"]
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count() == 0

    payment["status"] = "RECEIVED"
    assert webhook("evt_partial_credited", "PAYMENT_RECEIVED")["reconciled"]
    assert not webhook("evt_partial_duplicate", "PAYMENT_PARTIALLY_REFUNDED")["reconciled"]
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).one().gross_amount == Decimal("5.00")
    assert db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_PARTIAL_REFUND",
    ).count() == 1
    assert db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_REFUND_CASH_POSTED",
    ).count() == 1


@pytest.fixture
def enforce_refund_for_test_tenant(monkeypatch):
    monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED", True)
    monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS", f"{TENANT_ID}, 6")


def test_legacy_full_refund_is_backfilled_only_after_provider_validation(db, enforce_refund_for_test_tenant):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    payment = fake.payments[charge["paymentId"]]
    # Simulate the historic payment on the invoice due date, not the real clock.
    # Without provider dates this becomes a late shifted cycle after January 1,
    # for which legacy access backfill must intentionally fail closed.
    payment.update(status="RECEIVED", confirmedDate=due.isoformat(),
                   paymentDate=due.isoformat(), creditDate=due.isoformat())
    assert reconcile_asaas_payment_event(
        db, event_id="evt_legacy_paid", event_type="PAYMENT_RECEIVED",
        payment_payload=payment, asaas_service=svc,
    )["reconciled"]
    invoice = db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one()
    invoice.status, invoice.provider_status = "refunded", "REFUNDED"
    invoice.payment_payload = {k: v for k, v in invoice.payment_payload.items() if k != "asaas_paid_cycle"}
    db.commit()

    def recovery(*, refresh_settled=True):
        return reconcile_asaas_invoice_status(
            db, restaurant_id=TENANT_ID, invoice_id=charge["invoiceId"],
            asaas_service=svc, refresh_settled=refresh_settled,
        )

    assert recovery() == {"status": "refunded", "invoiceId": invoice.id, "reconciled": False}
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count() == 0
    payment["status"] = "REFUNDED"
    assert not recovery(refresh_settled=False)["reconciled"]
    assert recovery()["reconciled"]
    assert not recovery()["reconciled"]
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).one().gross_amount == Decimal("79.90")
    assert db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_REFUNDED_ACCESS_RECONCILED",
    ).count() == 1
    assert not new_sales_allowed(db, TENANT_ID, now=due + dt.timedelta(days=1))


def test_admin_reconciles_refund_without_webhook_and_ignores_late_receipt(db, enforce_refund_for_test_tenant):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    pid = charge["paymentId"]
    # This scenario represents payment on the due date, independent of CI date.
    fake.payments[pid].update(status="RECEIVED", confirmedDate=due.isoformat(),
                              paymentDate=due.isoformat(), creditDate=due.isoformat())
    def webhook(event_id, event_type):
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type,
            payment_payload=fake.payments[pid], asaas_service=svc,
        )

    assert webhook("evt_first_receipt", "PAYMENT_RECEIVED")["reconciled"] is True
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    paid_until = sub.current_period_end
    fake.payments[pid]["status"] = "REFUNDED"
    result = reconcile_asaas_invoice_status(
        db, restaurant_id=TENANT_ID, invoice_id=charge["invoiceId"],
        asaas_service=svc, refresh_settled=True,
    )
    assert result["status"] == "refunded"
    assert result["reconciled"] is True
    assert webhook("evt_refund_arrived_late", "PAYMENT_REFUNDED")["reconciled"] is False

    fake.payments[pid]["status"] = "RECEIVED"
    late_receipt = webhook("evt_late_receipt", "PAYMENT_RECEIVED")
    assert late_receipt["reason"] == "event_after_refund"
    invoice = db.query(DirectPixFeeInvoice).filter_by(id=charge["invoiceId"]).one()
    assert invoice.status == "refunded"
    assert invoice.provider_status == "REFUNDED"
    assert sub.current_period_end == paid_until
    assert not new_sales_allowed(db, TENANT_ID, now=due + dt.timedelta(days=1))
    assert resolve_tenant_entitlement(db, TENANT_ID, now=due + dt.timedelta(days=1)).reason == "asaas_paid_period_refunded"
    assert db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=TENANT_ID, action="SAAS_ASAAS_PAYMENT_REFUNDED",
    ).count() == 1
    reversal = db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).one()
    assert reversal.gross_amount == Decimal("79.90")


def test_asaas_refunded_access_at_authenticated_webhook_and_billing_status(db, monkeypatch):
    from app.routes import saas_asaas_webhook
    from app.services import saas_asaas_billing

    monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED", False)
    monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS", str(TENANT_ID))
    fake = FakeAsaasBackend()
    svc = fake.service()
    monkeypatch.setattr(saas_asaas_webhook, "default_saas_asaas_service", svc)
    monkeypatch.setattr(saas_asaas_billing, "default_saas_asaas_service", svc)
    due = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=2)
    charge = _new_refund_test_charge(db, due=due, svc=svc)
    pid = charge["paymentId"]
    payment = fake.payments[pid]
    payment.update(status="RECEIVED", paymentDate=due.isoformat())
    token = create_access_token(f"adm-{TENANT_ID}", TENANT_ID, role="admin")
    headers = {"Authorization": f"Bearer {token}"}
    # Exercise the real routes without running unrelated background workers in the test lifespan.
    client = TestClient(app)
    def post_event(event_id, event_type):
        return client.post(
            "/api/integrations/saas-billing/asaas/webhook",
            json={"id": event_id, "event": event_type, "payment": {"id": pid}},
            headers={"asaas-access-token": WEBHOOK_TOKEN},
        )

    received = post_event("evt_access_received", "PAYMENT_RECEIVED")
    assert received.status_code == 200 and received.json()["reconciled"]
    before = client.get("/payments/direct-pix/billing-status", headers=headers)
    assert before.status_code == 200 and before.json()["new_sales_allowed"]
    payment.update(status="REFUNDED", refunds=[{"status": "DONE", "value": "79.90"}])
    refunded = post_event("evt_access_refunded", "PAYMENT_REFUNDED")
    assert refunded.status_code == 200 and refunded.json()["reconciled"]
    reversal = db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).one()
    assert reversal.gross_amount == Decimal("79.90")
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).populate_existing().one()
    assert sub.asaas_refunded_period_start == sub.current_period_start

    # The callback always reconciles the obligation. Only a pilot allowlisted
    # under active enforcement can consume that evidence as a restriction.
    for enabled, ids, allowed in (
        (False, str(TENANT_ID), True),
        (True, "", True),
        (True, str(OTHER_TENANT_ID), True),
        (True, f" {TENANT_ID} ,{OTHER_TENANT_ID}", False),
        (False, str(TENANT_ID), True),  # Reversible without erasing the reversal.
    ):
        monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED", enabled)
        monkeypatch.setattr(settings, "KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS", ids)
        after = client.get("/payments/direct-pix/billing-status", headers=headers)
        assert after.status_code == 200
        assert after.json()["new_sales_allowed"] is allowed
        assert after.json()["restriction_reason"] == (None if allowed else "asaas_paid_period_refunded")
        assert after.json()["payment_state"] == "refunded"
        assert after.json()["hosted_invoice_url"] is None
        assert new_sales_allowed(db, TENANT_ID) is allowed
        assert resolve_tenant_entitlement(db, TENANT_ID).allowed is allowed
    assert db.query(SaaSCompanyReceipt).filter_by(restaurante_id=TENANT_ID).count() == 1


@pytest.mark.parametrize("refund_current", [False, True])
def test_asaas_refund_only_revokes_the_exact_paid_cycle_across_month_rollover(db, refund_current, enforce_refund_for_test_tenant):
    fake = FakeAsaasBackend()
    svc = fake.service()
    end_of_trial = dt.datetime(2027, 1, 31, 3, 0, tzinfo=dt.timezone.utc)
    first = _new_refund_test_charge(db, due=end_of_trial, svc=svc)

    def webhook(charge, event_id, event_type, provider_status, payment_at=None):
        payment = fake.payments[charge["paymentId"]]
        payment["status"] = provider_status
        if payment_at is not None:
            payment["paymentDate"] = payment_at.isoformat()
        return reconcile_asaas_payment_event(
            db, event_id=event_id, event_type=event_type,
            payment_payload=payment, asaas_service=svc,
        )

    assert webhook(first, "rollover-first-paid", "PAYMENT_RECEIVED", "RECEIVED", end_of_trial)["reconciled"]
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    start_second = utc(sub.current_period_end)
    assert start_second == dt.datetime(2027, 2, 28, 3, 0, tzinfo=dt.timezone.utc)
    previous_now = start_second - dt.timedelta(days=1)
    with tenant_session_scope(db, TENANT_ID):
        second = ensure_asaas_invoice_charge(
            db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test",
            now=previous_now, allow_early=True, asaas_service=svc,
        )
    assert webhook(second, "rollover-second-paid", "PAYMENT_RECEIVED", "RECEIVED", previous_now)["reconciled"]
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    assert utc(sub.current_period_end) == dt.datetime(2027, 3, 31, 3, 0, tzinfo=dt.timezone.utc)

    current_now = start_second + dt.timedelta(days=1)
    payment = fake.payments[second["paymentId"]]
    payment["refunds"] = [{"status": "DONE", "value": "5.00"}]
    assert webhook(second, "rollover-partial", "PAYMENT_PARTIALLY_REFUNDED", "RECEIVED")["reconciled"]
    assert new_sales_allowed(db, TENANT_ID, now=current_now)
    assert resolve_tenant_entitlement(db, TENANT_ID, now=current_now).allowed

    target = second if refund_current else first
    fake.payments[target["paymentId"]]["refunds"] = [{"status": "DONE", "value": "79.90"}]
    assert webhook(target, "rollover-refunded", "PAYMENT_REFUNDED", "REFUNDED")["reconciled"]
    assert webhook(target, "rollover-refunded", "PAYMENT_REFUNDED", "REFUNDED")["duplicate"]
    assert webhook(target, "rollover-late-paid", "PAYMENT_RECEIVED", "RECEIVED")["reason"] == "event_after_refund"

    # Prepaying does not move the boundary: the earlier cycle still owns
    # access until then. A refund affects only the interval it paid for.
    assert new_sales_allowed(db, TENANT_ID, now=previous_now) is refund_current
    for when in (start_second, current_now):
        assert new_sales_allowed(db, TENANT_ID, now=when) is (not refund_current)
        status = billing_summary(db, TENANT_ID, now=when)
        assert status["new_sales_allowed"] is (not refund_current)
        assert status["restriction_reason"] == ("asaas_paid_period_refunded" if refund_current else None)
        assert resolve_tenant_entitlement(db, TENANT_ID, now=when).allowed is (not refund_current)

    grant = db.query(SaaSCommercialGrant).filter_by(restaurante_id=TENANT_ID, active=True).one()
    assert grant.fixed_monthly_price == Decimal("79.90")
    assert new_sales_allowed(db, OTHER_TENANT_ID, now=current_now)

    if refund_current:
        # The next regularly scheduled paid cycle regains access; no purchase is
        # created from the refund callback itself and no previous cycle reopens.
        assert len(fake.payments) == 2
        with tenant_session_scope(db, TENANT_ID):
            third = ensure_asaas_invoice_charge(
                db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test",
                now=dt.datetime(2027, 3, 31, 3, 0, tzinfo=dt.timezone.utc), asaas_service=svc,
            )
        assert webhook(
            third, "rollover-third-paid", "PAYMENT_RECEIVED", "RECEIVED",
            dt.datetime(2027, 3, 31, 3, 0, tzinfo=dt.timezone.utc),
        )["reconciled"]
        assert new_sales_allowed(db, TENANT_ID, now=dt.datetime(2027, 4, 1, tzinfo=dt.timezone.utc))


def test_refund_access_eligibility_cannot_change_protected_historical_tenant(enforce_refund_for_test_tenant):
    start = dt.datetime(2027, 2, 28, 3, 0, tzinfo=dt.timezone.utc)
    end = dt.datetime(2027, 3, 31, 3, 0, tzinfo=dt.timezone.utc)
    invoice = SimpleNamespace(
        restaurante_id=6, provider="asaas", status="paid", subscription_amount=Decimal("79.90"),
        payment_payload={"asaas_paid_cycle": {"start": start.isoformat(), "end": end.isoformat()}},
    )
    protected = SaaSSubscription(
        restaurante_id=6, provider="asaas", status="active",
        current_period_start=start, current_period_end=end,
        asaas_refunded_period_start=start, asaas_refunded_period_end=end,
    )
    assert not _refund_access_window(invoice, protected)
    assert not asaas_refund_restricts_sales(protected, start)


def test_mp_conflict_prevention_and_safe_migration_to_asaas(db, monkeypatch):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _link_contract(db, tenant_id=TENANT_ID, amount="99.90")
    sub = SaaSSubscription(
        restaurante_id=TENANT_ID,
        provider="mercado_pago",
        provider_subscription_id="mp_preapproval_active_1",
        payment_method_type="credit_card",
        billing_cycle="monthly",
        status="active",
        trial_started_at=due - dt.timedelta(days=30),
        trial_ends_at=due - dt.timedelta(days=23),
        current_period_start=due - dt.timedelta(days=30),
        current_period_end=due,
    )
    db.add(sub)
    db.commit()

    mp_state = {"status": "authorized"}
    monkeypatch.setattr(
        "app.services.saas_asaas_billing.default_saas_mp_service.get_preapproval",
        lambda _id: {"id": _id, "status": mp_state["status"]},
    )

    with pytest.raises(HTTPException) as conflict_exc:
        ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            now=due,
            asaas_service=svc,
        )
    assert conflict_exc.value.status_code == 409

    # Após cancelamento da recorrência MP, migração para Asaas funciona sem perder datas
    mp_state["status"] = "cancelled"
    mig = migrate_tenant_to_asaas(
        db,
        restaurant_id=TENANT_ID,
        actor="superadmin",
        reason="Migração para Asaas após encerramento MP",
        payer_email="founder@sintetico.test",
        asaas_service=svc,
    )
    assert mig["provider"] == "asaas"
    db.refresh(sub)
    assert sub.provider == "asaas"
    assert sub.provider_subscription_id is None
    assert sub.current_period_end is not None


def test_february_leap_30_31_and_annual_brt_period_advancement():
    sub_monthly = SaaSSubscription(
        restaurante_id=TENANT_ID,
        billing_cycle="monthly",
        status="active",
        trial_ends_at=dt.datetime(2026, 1, 31, 15, 0, tzinfo=dt.timezone.utc),
    )
    # Jan 31 -> Fev 28 (2026 não é bissexto) -> Mar 31 (recupera âncora 31!)
    advance_paid_period_preserving_anchor(
        sub_monthly,
        due_at=dt.datetime(2026, 1, 31, 15, 0, tzinfo=dt.timezone.utc),
        paid_at=dt.datetime(2026, 1, 31, 16, 0, tzinfo=dt.timezone.utc),
    )
    assert sub_monthly.current_period_end.astimezone(dt.timezone(dt.timedelta(hours=-3))).date() == dt.date(2026, 2, 28)

    advance_paid_period_preserving_anchor(
        sub_monthly,
        due_at=sub_monthly.current_period_end,
        paid_at=sub_monthly.current_period_end + dt.timedelta(minutes=5),
    )
    assert sub_monthly.current_period_end.astimezone(dt.timezone(dt.timedelta(hours=-3))).date() == dt.date(2026, 3, 31)

    # Anual
    sub_annual = SaaSSubscription(
        restaurante_id=TENANT_ID,
        billing_cycle="annual",
        status="trialing",
        trial_ends_at=dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc),
    )
    advance_paid_period_preserving_anchor(
        sub_annual,
        due_at=dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc),
        paid_at=dt.datetime(2026, 11, 30, 15, 1, tzinfo=dt.timezone.utc),
    )
    assert sub_annual.current_period_end.astimezone(dt.timezone(dt.timedelta(hours=-3))).date() == dt.date(2027, 11, 30)


def test_asaas_unavailable_and_restart_recovery_and_cancel(db):
    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)

    fake.unavailable = True
    with pytest.raises(HTTPException) as exc_down:
        ensure_asaas_invoice_charge(
            db,
            restaurant_id=TENANT_ID,
            payer_email="founder@sintetico.test",
            now=due,
            asaas_service=svc,
        )
    assert exc_down.value.status_code == 503
    db.rollback()

    # Gateway volta -> emissão e consulta funcionam normalmente
    fake.unavailable = False
    charge = ensure_asaas_invoice_charge(
        db,
        restaurant_id=TENANT_ID,
        payer_email="founder@sintetico.test",
        now=due,
        asaas_service=svc,
    )
    svc.confirm_sandbox_payment(charge["paymentId"])
    # Simula reinício de backend (reconciliação via /status sem webhook)
    status_res = reconcile_asaas_invoice_status(db, restaurant_id=TENANT_ID, invoice_id=charge["invoiceId"], asaas_service=svc)
    assert status_res["status"] == "approved"
    assert status_res["reconciled"] is True

    # Cancelamento via /api/subscription/cancel funciona para assinatura Asaas
    token = create_access_token(f"adm-{TENANT_ID}", TENANT_ID, role="admin")
    with TestClient(app) as client:
        r_cancel = client.post("/api/subscription/cancel", headers={"Authorization": f"Bearer {token}"})
        assert r_cancel.status_code == 200
        assert r_cancel.json()["status"] == "canceled"


def test_concurrent_charge_requests_and_manual_pix_contingency_guards(db):
    from app.routes.super_admin import ManualPixPaymentRequest, confirm_invoice_manual_pix

    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)

    # Duas solicitações paralelas/concorrentes para o mesmo ciclo -> apenas 1 fatura e 1 cobrança no Asaas
    results: list[dict] = []
    errors: list[Exception] = []
    lock = threading.Lock()

    def _worker():
        worker_db = SessionLocal()
        try:
            res = ensure_asaas_invoice_charge(
                worker_db,
                restaurant_id=TENANT_ID,
                payer_email="founder@sintetico.test",
                now=due,
                asaas_service=svc,
            )
            with lock:
                results.append(res)
        except Exception as exc:
            with lock:
                errors.append(exc)
        finally:
            worker_db.close()

    t1 = threading.Thread(target=_worker)
    t2 = threading.Thread(target=_worker)
    t1.start()
    t2.start()
    t1.join()
    t2.join()
    assert not errors
    assert len(results) == 2
    assert results[0]["invoiceId"] == results[1]["invoiceId"]
    assert results[0]["paymentId"] == results[1]["paymentId"]
    assert len(fake.payments) == 1

    # Contingência manual Pix NÃO pode duplicar cobrança Asaas ativa
    with pytest.raises(HTTPException) as manual_block:
        confirm_invoice_manual_pix(
            restaurant_id=TENANT_ID,
            invoice_id=results[0]["invoiceId"],
            payload=ManualPixPaymentRequest(
                amount=Decimal("79.90"),
                bank_reference="E2E_DUP_ASAAS_0001",
                reason="Tentativa indevida com Asaas ativo",
            ),
            admin={"user": "superadmin", "role": "superadmin"},
        )
    assert manual_block.value.status_code == 409

    # Em faturas manuais (sem Asaas), reutilizar mesma referência bancária em outra fatura é bloqueado
    inv_a = DirectPixFeeInvoice(
        restaurante_id=OTHER_TENANT_ID,
        period="2026-11",
        fees=Decimal("0.00"),
        subscription_amount=Decimal("99.90"),
        due_at=due,
        status="open",
    )
    inv_b = DirectPixFeeInvoice(
        restaurante_id=OTHER_TENANT_ID,
        period="2026-12",
        fees=Decimal("0.00"),
        subscription_amount=Decimal("99.90"),
        due_at=due + dt.timedelta(days=30),
        status="open",
    )
    db.add_all([inv_a, inv_b])
    db.commit()

    confirm_invoice_manual_pix(
        restaurant_id=OTHER_TENANT_ID,
        invoice_id=inv_a.id,
        payload=ManualPixPaymentRequest(
            amount=Decimal("99.90"),
            bank_reference="E2E_UNIQUE_BANK_REF_999",
            reason="Recebimento verificado no extrato oficial.",
        ),
        admin={"user": "superadmin", "role": "superadmin"},
    )
    with pytest.raises(HTTPException) as dup_ref_exc:
        confirm_invoice_manual_pix(
            restaurant_id=OTHER_TENANT_ID,
            invoice_id=inv_b.id,
            payload=ManualPixPaymentRequest(
                amount=Decimal("99.90"),
                bank_reference="E2E_UNIQUE_BANK_REF_999",
                reason="Tentativa de reuso de comprovante bancário.",
            ),
            admin={"user": "superadmin", "role": "superadmin"},
        )
    assert dup_ref_exc.value.status_code == 409


def test_worker_reconciles_without_webhook_and_finishes_credit_without_advancing_twice(db, monkeypatch):
    from app.services.direct_pix_billing_worker import reconcile_tenant_invoices

    fake = FakeAsaasBackend()
    svc = fake.service()
    monkeypatch.setattr("app.services.saas_asaas_billing.default_saas_asaas_service", svc)
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)
    with tenant_session_scope(db, TENANT_ID):
        charge = ensure_asaas_invoice_charge(
            db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test", now=due, asaas_service=svc,
        )
        payment = fake.payments[charge["paymentId"]]
        payment["status"] = "CONFIRMED"
        poll = due + dt.timedelta(days=6)
        assert not new_sales_allowed(db, TENANT_ID, now=poll)
        reconcile_tenant_invoices(db, TENANT_ID, now=poll)
        invoice = db.get(DirectPixFeeInvoice, charge["invoiceId"])
        subscription = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
        assert invoice.status == "paid" and invoice.paid_at is None
        assert new_sales_allowed(db, TENANT_ID, now=poll)
        end = subscription.current_period_end

        payment["status"] = "RECEIVED"
        reconcile_tenant_invoices(db, TENANT_ID, now=poll + dt.timedelta(hours=1))
        assert invoice.paid_at is not None
        assert invoice.net_amount == Decimal("78.91") and invoice.provider_fee_amount == Decimal("0.99")
        assert subscription.current_period_end == end
        assert len(fake.payments) == 1


def test_automatic_billing_does_not_reissue_provider_cancellation(db):
    from app.services.saas_asaas_billing import process_auto_billing_for_tenant

    fake = FakeAsaasBackend()
    svc = fake.service()
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)
    with tenant_session_scope(db, TENANT_ID):
        charge = ensure_asaas_invoice_charge(
            db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test", now=due, asaas_service=svc,
        )
        fake.payments[charge["paymentId"]]["status"] = "DELETED"
        result = process_auto_billing_for_tenant(db, TENANT_ID, now=due, asaas_service=svc)
        assert result["action"] != "emitted_or_reused"
        assert fake.calls.count(("POST", "/payments")) == 1


def test_billing_rollback_sweep_keeps_open_asaas_invoice_in_original_provider(db, monkeypatch):
    """Both issuance gates off still recover an already-open obligation."""
    from app.services import direct_pix_billing_worker as worker

    fake = FakeAsaasBackend()
    svc = fake.service()
    monkeypatch.setattr("app.services.saas_asaas_billing.default_saas_asaas_service", svc)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(TENANT_ID))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS", str(TENANT_ID))
    monkeypatch.setenv("DIRECT_PIX_BILLING_TENANT_IDS", "")
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_founder_subscription(db, trial_end=due)
    assert worker._auto_billing_enabled()
    with tenant_session_scope(db, TENANT_ID):
        charge = ensure_asaas_invoice_charge(
            db, restaurant_id=TENANT_ID, payer_email="founder@sintetico.test",
            now=due, asaas_service=svc,
        )
        invoice = db.get(DirectPixFeeInvoice, charge["invoiceId"])
        assert invoice.status == "open"
        provider_identity = invoice.provider, invoice.provider_payment_id
        assert provider_identity == ("asaas", charge["paymentId"])
        previous_due = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one().current_period_end
    calls_before_rollback = len(fake.calls)
    assert fake.calls.count(("POST", "/payments")) == 1

    # Stop new issuance and withdraw its allowlist, leaving only reconciliation
    # and the original provider's transport in service.
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "false")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "false")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", "")
    assert not worker._auto_billing_enabled()
    fake.payments[charge["paymentId"]].update(
        status="RECEIVED", paymentDate="2026-12-01", creditDate="2026-12-01",
    )
    worker.sweep()
    db.expire_all()
    with tenant_session_scope(db, TENANT_ID):
        invoice = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).one()
        assert (invoice.provider, invoice.provider_payment_id) == provider_identity
        assert invoice.status == "paid" and invoice.provider_status == "RECEIVED"
        assert invoice.gross_amount == Decimal("79.90")
        assert invoice.provider_fee_amount == Decimal("0.99")
        assert invoice.net_amount == Decimal("78.91")
        renewed_due = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one().current_period_end
        assert renewed_due > previous_due

    worker.sweep()
    db.expire_all()
    with tenant_session_scope(db, TENANT_ID):
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).count() == 1
        assert db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one().current_period_end == renewed_due
    assert fake.calls.count(("POST", "/payments")) == 1
    rollback_calls = fake.calls[calls_before_rollback:]
    assert ("GET", f"/payments/{charge['paymentId']}") in rollback_calls
    assert not any(method != "GET" for method, _path in rollback_calls)
