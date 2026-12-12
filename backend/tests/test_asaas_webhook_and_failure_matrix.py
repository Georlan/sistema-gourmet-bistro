"""Matriz 02.09 / 02.10: 13 eventos Asaas, modos de falha, worker e alertas com cooldown."""
from __future__ import annotations

import datetime as dt
import json
import threading
import uuid
from decimal import Decimal

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import SessionLocal
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.routes import saas_asaas_webhook
from app.services.super_admin_rbac import ROLE_PERMISSIONS, get_current_admin_principal
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.services import saas_asaas_billing
from app.services.direct_pix_billing_worker import sweep
from app.services.saas_asaas import SaasAsaasService
from app.services.saas_asaas_billing import (
    asaas_invoice_reference,
    ensure_asaas_invoice_charge,
    process_auto_billing_for_tenant,
    reconcile_asaas_payment_event,
    reconcile_asaas_subscription_event,
)
from app.services.sanitized_ops_notifier import clear_ops_alert_cooldowns, notify_ops_channels
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent

TENANT_ID = 99101
WEBHOOK_TOKEN = "whsec_koma_matrix_test_token_1234567890"
API_KEY = "$aact_hmlg_matrix_test_key_9876543210"


class _MatrixAsaasBackend:
    """Simula Asaas API v3 com controle de falhas 429/500/401/timeout e estados."""

    def __init__(self) -> None:
        self.customers: dict[str, dict] = {}
        self.payments: dict[str, dict] = {}
        self.subscriptions: dict[str, dict] = {}
        self.calls: list[tuple[str, str]] = []
        self.forced_status: int | None = None
        self.forced_timeout: bool = False
        self.forced_status_sequence: list[int] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/v3")
        self.calls.append((request.method, path))

        if self.forced_timeout:
            raise httpx.ReadTimeout("Simulated Asaas timeout", request=request)
        if self.forced_status_sequence:
            code = self.forced_status_sequence.pop(0)
            if code >= 400:
                return httpx.Response(code, json={"errors": [{"description": f"Forced HTTP {code}"}]})
        if self.forced_status is not None:
            return httpx.Response(self.forced_status, json={"errors": [{"description": f"Forced HTTP {self.forced_status}"}]})
        if request.headers.get("access_token") != API_KEY:
            return httpx.Response(401, json={"errors": [{"description": "Invalid access_token"}]})

        if request.method == "GET" and path == "/customers":
            ref = request.url.params.get("externalReference", "")
            return httpx.Response(200, json={"data": [c for c in self.customers.values() if c.get("externalReference") == ref]})
        if request.method == "POST" and path == "/customers":
            body = json.loads(request.content.decode())
            cid = f"cus_{len(self.customers) + 1:06d}"
            self.customers[cid] = {"id": cid, **body}
            return httpx.Response(200, json=self.customers[cid])
        if request.method == "GET" and path == "/payments":
            ref = request.url.params.get("externalReference", "")
            return httpx.Response(200, json={"data": [p for p in self.payments.values() if p.get("externalReference") == ref]})
        if request.method == "POST" and path == "/payments":
            body = json.loads(request.content.decode())
            pid = f"pay_{len(self.payments) + 1:06d}"
            payment = {
                "id": pid,
                "status": "PENDING",
                "billingType": body.get("billingType", "PIX"),
                "value": body["value"],
                "netValue": round(float(body["value"]) - 0.99, 2),
                "dueDate": body["dueDate"],
                "customer": body["customer"],
                "externalReference": body["externalReference"],
                "invoiceUrl": f"https://sandbox.asaas.com/i/{pid}",
                "deleted": False,
            }
            self.payments[pid] = payment
            return httpx.Response(200, json=payment)
        if request.method == "GET" and path.startswith("/payments/") and path.endswith("/pixQrCode"):
            pid = path.split("/")[2]
            return httpx.Response(200, json={"payload": f"000201PIX{pid}", "encodedImage": "iVBORw0KGgo=", "expirationDate": "2026-12-31 23:59:59"})
        if request.method == "GET" and path.startswith("/payments/"):
            pid = path.split("/")[2]
            if pid not in self.payments:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            return httpx.Response(200, json=self.payments[pid])
        if request.method == "GET" and path.startswith("/subscriptions/"):
            sid = path.split("/")[2]
            if sid not in self.subscriptions:
                return httpx.Response(404, json={"errors": [{"description": "Subscription not found"}]})
            return httpx.Response(200, json=self.subscriptions[sid])
        return httpx.Response(404, json={"errors": [{"description": f"Unmocked {request.method} {path}"}]})

    def service(self, *, api_key: str = API_KEY) -> SaasAsaasService:
        return SaasAsaasService(
            api_key=api_key,
            webhook_token=WEBHOOK_TOKEN,
            asaas_env="sandbox",
            enabled=True,
            transport=httpx.MockTransport(self.handler),
        )


@pytest.fixture(scope="module", autouse=True)
def _ensure_matrix_tables():
    with SessionLocal() as s:
        ContractEvidenceBase.metadata.create_all(bind=s.get_bind())
        FinanceBase.metadata.create_all(bind=s.get_bind())


@pytest.fixture()
def db(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(TENANT_ID))
    clear_ops_alert_cooldowns()
    saas_asaas_webhook._WEBHOOK_ALERT_LAST_SENT.clear()

    session = SessionLocal()
    _cleanup(session, TENANT_ID)
    yield session
    session.rollback()
    _cleanup(session, TENANT_ID)
    session.close()


def _cleanup(session, tenant_id: int) -> None:
    session.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.provider_event_id.like("evt_matrix_%")).delete(synchronize_session=False)
    session.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(SaaSBillingSetup).filter(SaaSBillingSetup.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(Usuario).filter(Usuario.restaurante_id == tenant_id).delete(synchronize_session=False)
    session.query(Restaurante).filter(Restaurante.id == tenant_id).delete(synchronize_session=False)
    session.commit()


def _seed_tenant(session, *, due_at: dt.datetime, with_sub_id: str | None = None) -> None:
    trial_start = due_at - dt.timedelta(days=7)
    tax_id = "52998224725"
    rest = Restaurante(
        id=TENANT_ID,
        nome="Restaurante Matrix",
        plano="pro",
        billing_mode="subscription",
        saas_status="active",
    )
    user = Usuario(
        id=f"adm-{TENANT_ID}",
        restaurante_id=TENANT_ID,
        nome="Dono Matrix",
        email="matrix@sintetico.test",
        cargo="admin",
        status="ativo",
    )
    sub = SaaSSubscription(
        restaurante_id=TENANT_ID,
        billing_cycle="monthly",
        status="active",
        provider="asaas",
        payment_method_type="pix",
        provider_customer_id="cus_000001",
        provider_subscription_id=with_sub_id,
        trial_started_at=trial_start,
        trial_ends_at=due_at,
        current_period_start=trial_start,
        current_period_end=due_at,
    )
    acc_id = str(uuid.uuid4())
    protocol = f"KOMA-MATRIX-{TENANT_ID}-{uuid.uuid4().hex[:8].upper()}"
    receipt = {
        "contractingParty": {"taxId": tax_id},
        "commercial": {
            "plan": "pro",
            "billingCycle": "monthly",
            "fixedMonthlyPrice": "99.90",
            "billingAmount": "99.90",
            "annualMonthlyEquivalent": None,
            "marketplaceRate": "0.000000",
            "pricingVersion": "2026-11-business-v4",
        },
        "documents": {"version": "v3.7"},
    }
    ca = ContractAcceptance(
        id=acc_id,
        protocol=protocol,
        request_id=str(uuid.uuid4()),
        restaurant_name="Restaurante Matrix",
        contracting_party_name="Restaurante Matrix LTDA",
        contracting_party_tax_id_encrypted=encrypt_field(tax_id),
        contracting_party_tax_id_last4=tax_id[-4:],
        representative_name="Dono Matrix",
        representative_tax_id_encrypted=encrypt_field(tax_id),
        representative_tax_id_last4=tax_id[-4:],
        representative_role="socio",
        email="matrix@sintetico.test",
        phone="85999990000",
        plan="pro",
        billing_cycle="monthly",
        fixed_monthly_price=Decimal("99.90"),
        billing_amount=Decimal("99.90"),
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
    rca = RestaurantContractAcceptance(
        id=str(uuid.uuid4()),
        acceptance_id=acc_id,
        restaurante_id=TENANT_ID,
    )
    session.add_all([rest, user, sub, ca])
    session.flush()
    session.add(rca)
    session.commit()


def test_all_13_asaas_webhook_events_supported_via_http(db, monkeypatch):
    backend = _MatrixAsaasBackend()
    svc = backend.service()
    monkeypatch.setattr(saas_asaas_webhook, "default_saas_asaas_service", svc)
    monkeypatch.setattr(saas_asaas_billing, "default_saas_asaas_service", svc)

    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_tenant(db, due_at=due)
    charge = ensure_asaas_invoice_charge(db, restaurant_id=TENANT_ID, payer_email="matrix@sintetico.test", now=due, asaas_service=svc)
    pid = charge["paymentId"]
    inv_id = charge["invoiceId"]
    ext_ref = asaas_invoice_reference(TENANT_ID, inv_id)

    client = TestClient(app)
    headers = {"asaas-access-token": WEBHOOK_TOKEN}

    # 1. PAYMENT_OVERDUE
    backend.payments[pid]["status"] = "OVERDUE"
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_1", "event": "PAYMENT_OVERDUE", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 2. PAYMENT_CONFIRMED
    backend.payments[pid]["status"] = "CONFIRMED"
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_2", "event": "PAYMENT_CONFIRMED", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 3. PAYMENT_RECEIVED
    backend.payments[pid]["status"] = "RECEIVED"
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_3", "event": "PAYMENT_RECEIVED", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["event"] == "PAYMENT_RECEIVED"

    # 4. PAYMENT_REFUND_IN_PROGRESS
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_4", "event": "PAYMENT_REFUND_IN_PROGRESS", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reason"] == "payment_refund_in_progress"

    # 5. PAYMENT_REFUND_DENIED
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_5", "event": "PAYMENT_REFUND_DENIED", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reason"] == "payment_refund_denied"

    # 6. PAYMENT_PARTIALLY_REFUNDED
    backend.payments[pid]["refunds"] = [{"status": "DONE", "value": 10.00, "dateCreated": "2026-12-02"}]
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_6", "event": "PAYMENT_PARTIALLY_REFUNDED", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 7. PAYMENT_REFUNDED
    backend.payments[pid]["status"] = "REFUNDED"
    backend.payments[pid]["refunds"] = [{"status": "DONE", "value": 99.90, "dateCreated": "2026-12-02"}]
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_7", "event": "PAYMENT_REFUNDED", "payment": backend.payments[pid]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 8. PAYMENT_DELETED (nova fatura aberta)
    inv_del_id = str(uuid.uuid4())
    inv_del_ref = asaas_invoice_reference(TENANT_ID, inv_del_id)
    inv_del = DirectPixFeeInvoice(
        id=inv_del_id, restaurante_id=TENANT_ID, period="2027-01",
        fees=Decimal("0.00"), subscription_amount=Decimal("99.90"), status="open",
        provider="asaas", provider_payment_id="pay_del_1", provider_customer_id="cus_000001",
        external_reference=inv_del_ref, due_at=due, subscription_due_at=due,
    )
    db.add(inv_del)
    db.commit()
    backend.payments["pay_del_1"] = {
        "id": "pay_del_1", "status": "PENDING", "deleted": True, "value": 99.90,
        "customer": "cus_000001", "externalReference": inv_del_ref,
    }
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_8", "event": "PAYMENT_DELETED", "payment": backend.payments["pay_del_1"]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 9. PAYMENT_CHARGEBACK_REQUESTED
    inv_cb_id = str(uuid.uuid4())
    inv_cb_ref = asaas_invoice_reference(TENANT_ID, inv_cb_id)
    inv_cb = DirectPixFeeInvoice(
        id=inv_cb_id, restaurante_id=TENANT_ID, period="2027-02",
        fees=Decimal("0.00"), subscription_amount=Decimal("99.90"), status="paid",
        provider="asaas", provider_payment_id="pay_cb_1", provider_customer_id="cus_000001",
        external_reference=inv_cb_ref, due_at=due, subscription_due_at=due,
    )
    db.add(inv_cb)
    db.commit()
    backend.payments["pay_cb_1"] = {
        "id": "pay_cb_1", "status": "CHARGEBACK_REQUESTED", "deleted": False, "value": 99.90,
        "customer": "cus_000001", "externalReference": inv_cb_ref,
    }
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_9", "event": "PAYMENT_CHARGEBACK_REQUESTED", "payment": backend.payments["pay_cb_1"]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # 10..13. SUBSCRIPTION_CREATED, SUBSCRIPTION_UPDATED, SUBSCRIPTION_INACTIVATED, SUBSCRIPTION_DELETED
    sub_payload = {
        "id": "sub_matrix_1", "status": "ACTIVE", "cycle": "MONTHLY", "value": 99.90,
        "customer": "cus_000001", "externalReference": f"KOMA-SUB-{TENANT_ID}", "deleted": False,
    }
    backend.subscriptions["sub_matrix_1"] = dict(sub_payload)

    for idx, ev in enumerate(["SUBSCRIPTION_CREATED", "SUBSCRIPTION_UPDATED"], start=10):
        r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": f"evt_matrix_{idx}", "event": ev, "subscription": sub_payload})
        assert r.status_code == 200 and r.json()["reconciled"] is True

    backend.subscriptions["sub_matrix_1"]["status"] = "INACTIVE"
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_12", "event": "SUBSCRIPTION_INACTIVATED", "subscription": backend.subscriptions["sub_matrix_1"]})
    assert r.status_code == 200 and r.json()["reconciled"] is True

    # Re-link subscription and test SUBSCRIPTION_DELETED (even if Asaas returns 404 after deletion)
    sub_row = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    sub_row.provider_subscription_id = "sub_matrix_del"
    db.commit()
    del_sub_payload = {
        "id": "sub_matrix_del", "status": "INACTIVE", "cycle": "MONTHLY", "value": 99.90,
        "customer": "cus_000001", "externalReference": f"KOMA-SUB-{TENANT_ID}", "deleted": True,
    }
    r = client.post("/api/integrations/saas-billing/asaas/webhook", headers=headers, json={"id": "evt_matrix_13", "event": "SUBSCRIPTION_DELETED", "subscription": del_sub_payload})
    assert r.status_code == 200 and r.json()["reconciled"] is True
    db.refresh(sub_row)
    assert sub_row.provider_subscription_id is None



def test_asaas_webhook_amount_divergence_reaches_incident_center_without_paying_invoice(db, monkeypatch):
    backend = _MatrixAsaasBackend()
    svc = backend.service()
    monkeypatch.setattr(saas_asaas_webhook, "default_saas_asaas_service", svc)
    monkeypatch.setattr(saas_asaas_billing, "default_saas_asaas_service", svc)
    monkeypatch.setattr(saas_asaas_billing, "notify_ops_channels", lambda **_: None)
    app.dependency_overrides[get_current_admin_principal] = lambda: {
        "user": "qa-founder", "sa_role": "founder", "permissions": ROLE_PERMISSIONS["founder"]
    }

    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_tenant(db, due_at=due)
    charge = ensure_asaas_invoice_charge(
        db, restaurant_id=TENANT_ID, payer_email="matrix@sintetico.test", now=due, asaas_service=svc,
    )
    payment = backend.payments[charge["paymentId"]]
    payment.update(status="RECEIVED", value=float(payment["value"]) + 1)
    event = {"id": "evt_matrix_incident", "event": "PAYMENT_RECEIVED", "payment": payment}

    client = TestClient(app)
    webhook = "/api/integrations/saas-billing/asaas/webhook"
    headers = {"asaas-access-token": WEBHOOK_TOKEN}
    response = client.post(webhook, headers=headers, json=event)
    assert response.status_code == 200 and response.json()["reason"] == "amount_mismatch"
    replay = client.post(webhook, headers=headers, json=event)
    assert replay.status_code == 200 and replay.json()["duplicate"] is True
    assert db.get(DirectPixFeeInvoice, charge["invoiceId"]).status == "open"
    inbox = db.query(SaaSBillingWebhookEvent).filter_by(provider_event_id=event["id"]).one()
    assert (inbox.restaurante_id, inbox.processing_status) == (TENANT_ID, "disputed")

    central = client.get(f"/api/super-admin/incidents?source=asaas_saas&tenant_id={TENANT_ID}")
    assert central.status_code == 200
    assert [item["evidence"] for item in central.json()] == [
        {"inbox_id": inbox.id, "processing_status": "disputed"}
    ]


def test_failure_modes_429_500_timeout_db_error_and_worker_restart_recovery(db, monkeypatch):
    backend = _MatrixAsaasBackend()
    svc = backend.service()
    monkeypatch.setattr(saas_asaas_billing, "default_saas_asaas_service", svc)
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_tenant(db, due_at=due)

    # 1. Falha temporária 429 -> 500 -> sucesso em process_auto_billing_for_tenant (429 NÃO é rejeição permanente!)
    backend.forced_status_sequence = [429, 500]
    res = process_auto_billing_for_tenant(db, TENANT_ID, now=due, dry_run=False, max_retries=3, asaas_service=svc)
    assert res["action"] == "emitted_or_reused"
    pid = res["paymentId"]

    # 2. Falha após Asaas criar cobrança antes do KÔMA gravar resposta (DB commit falha pós-create_payment)
    inv_id = res["invoiceId"]
    inv = db.get(DirectPixFeeInvoice, inv_id)
    inv.provider_payment_id = None
    inv.payment_payload = None
    db.commit()
    recovered = ensure_asaas_invoice_charge(db, restaurant_id=TENANT_ID, payer_email="matrix@sintetico.test", now=due, asaas_service=svc)
    assert recovered["paymentId"] == pid
    assert len(backend.payments) == 1

    # 3. Webhook falha por 429/500/timeout -> grava failed (502) -> redelivery posterior reprocessa com sucesso!
    backend.payments[pid]["status"] = "RECEIVED"
    backend.forced_status = 429
    with pytest.raises(HTTPException) as exc_429:
        reconcile_asaas_payment_event(db, event_id="evt_matrix_retry_429", event_type="PAYMENT_RECEIVED", payment_payload=backend.payments[pid], asaas_service=svc)
    assert exc_429.value.status_code == 502
    inbox = db.query(SaaSBillingWebhookEvent).filter_by(provider_event_id="evt_matrix_retry_429").one()
    assert inbox.processing_status == "failed"

    backend.forced_status = None
    retried = reconcile_asaas_payment_event(db, event_id="evt_matrix_retry_429", event_type="PAYMENT_RECEIVED", payment_payload=backend.payments[pid], asaas_service=svc)
    assert retried["reconciled"] is True
    db.refresh(inbox)
    assert inbox.processing_status == "processed"

    # 4. Subscription webhook retry after failed (500 -> 502 -> retry succeeds)
    backend.subscriptions["sub_retry_1"] = {
        "id": "sub_retry_1", "status": "ACTIVE", "cycle": "MONTHLY", "value": 99.90,
        "customer": "cus_000001", "externalReference": f"KOMA-SUB-{TENANT_ID}", "deleted": False,
    }
    backend.forced_status = 500
    with pytest.raises(HTTPException) as exc_sub_500:
        reconcile_asaas_subscription_event(db, event_id="evt_matrix_sub_retry", event_type="SUBSCRIPTION_CREATED", subscription_payload=backend.subscriptions["sub_retry_1"], asaas_service=svc)
    assert exc_sub_500.value.status_code == 502
    backend.forced_status = None
    sub_retried = reconcile_asaas_subscription_event(db, event_id="evt_matrix_sub_retry", event_type="SUBSCRIPTION_CREATED", subscription_payload=backend.subscriptions["sub_retry_1"], asaas_service=svc)
    assert sub_retried["reconciled"] is True

    # 5. Reinício de worker durante processamento: linha ficou em 'received' -> redelivery finaliza!
    stale_received = SaaSBillingWebhookEvent(
        id=str(uuid.uuid4()),
        provider="asaas",
        provider_event_id="evt_matrix_crashed_worker",
        event_type="PAYMENT_CONFIRMED",
        provider_payment_id=pid,
        provider_customer_id="cus_000001",
        external_reference=asaas_invoice_reference(TENANT_ID, inv_id),
        processing_status="received",
        restaurante_id=TENANT_ID,
        invoice_id=inv_id,
    )
    db.add(stale_received)
    db.commit()
    res_crash = reconcile_asaas_payment_event(db, event_id="evt_matrix_crashed_worker", event_type="PAYMENT_CONFIRMED", payment_payload=backend.payments[pid], asaas_service=svc)
    assert res_crash["reconciled"] is True
    db.refresh(stale_received)
    assert stale_received.processing_status == "processed"

    # 6. Indisponibilidade do banco durante emissão -> OperationalError propagado sem criar cobrança no Asaas
    count_before = len(backend.payments)
    original_query = db.query

    def _broken_query(*args, **kwargs):
        raise OperationalError("SELECT 1", {}, Exception("db down"))

    monkeypatch.setattr(db, "query", _broken_query)
    with pytest.raises(OperationalError):
        ensure_asaas_invoice_charge(db, restaurant_id=TENANT_ID, payer_email="matrix@sintetico.test", now=due, asaas_service=svc)
    monkeypatch.setattr(db, "query", original_query)
    assert len(backend.payments) == count_before


def test_ops_alert_coverage_and_cooldown_deduplication(db, monkeypatch):
    dispatched: list[dict] = []

    class _FakeResp:
        status_code = 200

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            dispatched.append(json)
            return _FakeResp()

    from types import SimpleNamespace

    monkeypatch.setenv("KOMA_OPS_SLACK_WEBHOOK_URL", "https://hooks.slack.test/services/T00/B00/XXX")
    monkeypatch.delenv("KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL", raising=False)
    monkeypatch.setattr("app.services.sanitized_ops_notifier.httpx", SimpleNamespace(Client=_FakeClient))

    clear_ops_alert_cooldowns()
    # Cooldown deduplica alertas repetidos para mesma chave
    r1 = notify_ops_channels(event_type="SAAS_AUTO_BILLING_TRANSIENT_ERROR", severity="error", tenant_id=TENANT_ID, summary="Falha 1", cooldown_seconds=300.0, dedup_key="2026-12")
    r2 = notify_ops_channels(event_type="SAAS_AUTO_BILLING_TRANSIENT_ERROR", severity="error", tenant_id=TENANT_ID, summary="Falha 2", cooldown_seconds=300.0, dedup_key="2026-12")
    assert r1["sent"] is True
    assert r2["skipped"] is True and r2["reason"] == "cooldown_active"
    assert len(dispatched) == 1

    # Worker financeiro indisponível dispara SAAS_BILLING_WORKER_UNAVAILABLE
    monkeypatch.setenv("DIRECT_PIX_BILLING_TENANT_IDS", str(TENANT_ID))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS", str(TENANT_ID))
    monkeypatch.setattr("app.services.direct_pix_billing_worker.maintain_tenant", lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("worker boom")))
    monkeypatch.setattr("app.services.direct_pix_billing_worker.reconcile_tenant_invoices", lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("reconcile boom")))
    sweep()

    worker_alerts = [d["koma_event"] for d in dispatched if d["koma_event"]["event_type"] == "SAAS_BILLING_WORKER_UNAVAILABLE"]
    assert len(worker_alerts) == 2
    assert {a["details"]["stage"] for a in worker_alerts} == {"maintain_tenant", "saas_billing_maintenance"}

    # Credencial Asaas inválida (401) na emissão automática dispara SAAS_PROVIDER_INVALID_CREDENTIALS
    backend = _MatrixAsaasBackend()
    bad_svc = backend.service(api_key="$aact_hmlg_invalid_key_000")
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    _seed_tenant(db, due_at=due)
    res_auth = process_auto_billing_for_tenant(db, TENANT_ID, now=due, dry_run=False, max_retries=1, asaas_service=bad_svc)
    assert res_auth["action"] == "failed", res_auth
    assert any(d["koma_event"]["event_type"] == "SAAS_PROVIDER_INVALID_CREDENTIALS" for d in dispatched)
