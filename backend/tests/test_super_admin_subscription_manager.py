"""Testes completos do gerenciador administrativo de assinaturas Super Admin V5."""
from __future__ import annotations

import datetime as dt
import json
import uuid
from decimal import Decimal
from functools import partial

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import SessionLocal, engine, tenant_session_scope
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.routes import super_admin_billing_v5
from app.routes.super_admin import get_current_admin
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services import saas_subscription_admin
from app.services.direct_pix_billing import billing_summary, new_sales_allowed
from app.services.billing_service import resolve_tenant_entitlement
from app.services.saas_asaas import SaasAsaasService
from app.services.saas_asaas_billing import (
    advance_paid_period_preserving_anchor,
    is_subscription_eligible_for_auto_billing,
)
from app.services.saas_subscription_admin import (
    cancel_unpaid_restaurant_invoice,
    emit_restaurant_eligible_invoice,
    get_restaurant_subscription_detail,
    preview_or_apply_subscription_config,
    transition_subscription_lifecycle,
)
from app.signup_models import SignupNotification
from app.super_admin_finance_models import FinanceBase

API_KEY = "$aact_hmlg_test_sub_mgr_123456"
WEBHOOK_TOKEN = "whsec_sub_mgr_test_token_123456"
# Keep this range separate from the B8 and other billing fixtures.
TENANT_IDS = (98811, 98812, 98813, 98814, 98815, 98816)


class FakeAsaasAdminBackend:
    """Simula endpoints Asaas v3 para PUT/GET/DELETE /payments e POST/DELETE /subscriptions."""

    def __init__(self):
        self.customers: dict[str, dict] = {}
        self.payments: dict[str, dict] = {}
        self.subscriptions: dict[str, dict] = {"sub_ext_01": {"id": "sub_ext_01", "status": "ACTIVE"}}
        self.calls: list[tuple[str, str]] = []
        self.fail_put_payment = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/v3")
        self.calls.append((request.method, path))

        if request.method == "GET" and path == "/customers":
            ref = request.url.params.get("externalReference", "")
            matches = [c for c in self.customers.values() if c.get("externalReference") == ref]
            return httpx.Response(200, json={"data": matches})

        if request.method == "POST" and path == "/customers":
            body = json.loads(request.content.decode())
            cid = f"cus_mgr_{len(self.customers) + 1:04d}"
            cust = {"id": cid, **body}
            self.customers[cid] = cust
            return httpx.Response(200, json=cust)

        if request.method == "GET" and path == "/payments":
            ref = request.url.params.get("externalReference", "")
            matches = [p for p in self.payments.values() if p.get("externalReference") == ref]
            return httpx.Response(200, json={"data": matches})

        if request.method == "POST" and path == "/payments":
            body = json.loads(request.content.decode())
            pid = f"pay_mgr_{len(self.payments) + 1:04d}"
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
            p = self.payments.get(pid)
            if not p:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            return httpx.Response(
                200,
                json={
                    "encodedImage": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                    "payload": f"000201010212pix/{pid}",
                    "expirationDate": "2026-12-31 23:59:59",
                },
            )

        if request.method == "GET" and path.startswith("/payments/"):
            pid = path.split("/")[2]
            p = self.payments.get(pid)
            if not p:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            return httpx.Response(200, json=p)

        if request.method == "PUT" and path.startswith("/payments/"):
            if self.fail_put_payment:
                return httpx.Response(503, json={"errors": [{"description": "Gateway unavailable"}]})
            pid = path.split("/")[2]
            p = self.payments.get(pid)
            if not p:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            body = json.loads(request.content.decode())
            p.update(body)
            return httpx.Response(200, json=p)

        if request.method == "DELETE" and path.startswith("/payments/"):
            pid = path.split("/")[2]
            p = self.payments.get(pid)
            if not p:
                return httpx.Response(404, json={"errors": [{"description": "Not found"}]})
            p["status"] = "DELETED"
            return httpx.Response(200, json={"deleted": True, "id": pid})

        if request.method == "DELETE" and path.startswith("/subscriptions/"):
            sid = path.split("/")[2]
            self.subscriptions.pop(sid, None)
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


def _cleanup_all():
    with SessionLocal() as db:
        for tid in TENANT_IDS:
            db.query(SignupNotification).filter(
                (SignupNotification.id.like(f"contract-offer-{tid}:%"))
                | (SignupNotification.id.like(f"contract-offer-{tid}-%"))
            ).delete(synchronize_session=False)
            db.commit()
            with tenant_session_scope(db, tid):
                db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
                db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
                db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
                db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
                db.query(Usuario).filter_by(restaurante_id=tid).delete()
                db.query(Restaurante).filter_by(id=tid).delete()
                db.commit()


@pytest.fixture(autouse=True)
def clean_env_and_db(monkeypatch):
    ContractEvidenceBase.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", API_KEY)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", WEBHOOK_TOKEN)
    _cleanup_all()
    with SessionLocal() as db:
        for idx, tid in enumerate(TENANT_IDS, start=1):
            with tenant_session_scope(db, tid):
                db.add(
                    Restaurante(
                        id=tid,
                        nome=f"Restaurante SubMgr {idx}",
                        plano="pocket",
                        billing_mode="subscription",
                        saas_status="active",
                    )
                )
                db.add(
                    Usuario(
                        id=f"adm-{tid}",
                        email=f"owner{idx}@submgr.test",
                        nome=f"Owner {idx}",
                        cargo="admin",
                        restaurante_id=tid,
                        status="ativo",
                    )
                )
                db.commit()
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_current_admin, None)
        _cleanup_all()


def _link_contract(
    db,
    *,
    tenant_id: int,
    amount: str,
    plan: str = "pocket",
    cycle: str = "monthly",
    tax_id: str = "52998224725",
):
    acc_id = str(uuid.uuid4())
    protocol = f"KOMA-CTR-20261201-{uuid.uuid4().hex[:12].upper()}"
    receipt = {
        "contractingParty": {"taxId": tax_id},
        "commercial": {
            "plan": plan,
            "billingCycle": cycle,
            "fixedMonthlyPrice": amount if cycle == "monthly" else "79.90",
            "billingAmount": amount,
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
            restaurant_name="Restaurante SubMgr",
            contracting_party_name="Restaurante SubMgr LTDA",
            contracting_party_tax_id_encrypted=encrypt_field(tax_id),
            contracting_party_tax_id_last4=tax_id[-4:],
            representative_name="Representante SubMgr",
            representative_tax_id_encrypted=encrypt_field(tax_id),
            representative_tax_id_last4=tax_id[-4:],
            representative_role="socio",
            email="owner@submgr.test",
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


def test_subscription_detail_fortaleza_dates_and_meu_plano_invoice_regression():
    tid = TENANT_IDS[0]
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=tid,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founder teste",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="asaas",
                    payment_method_type="pix",
                    status="trialing",
                    billing_cycle="monthly",
                    onboarding_completed_at=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    trial_started_at=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    trial_ends_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    first_charge_eligible_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    next_emission_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    billing_due_day=1,
                    payment_term_days=0,
                    grace_days=5,
                    current_period_start=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_end=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id="inv-sub-detail-1",
                    restaurante_id=tid,
                    period="2026-12",
                    provider="asaas",
                    provider_payment_id="pay_detail_01",
                    external_reference=f"KOMA-SAAS-{tid}-202612",
                    provider_status="PENDING",
                    payment_payload={"paymentMethodType": "pix"},
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("79.90"),
                    due_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    status="open",
                )
            )
            db.commit()

            detail = get_restaurant_subscription_detail(
                db, tid, now=dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc)
            )
            assert detail["timezone"] == "America/Fortaleza"
            assert detail["subscription"]["trialStartedAt"]["fortalezaDate"] == "2026-11-24"
            assert detail["subscription"]["lastFreeDay"] == "2026-11-30"
            assert detail["subscription"]["firstChargeEligibleAt"]["fortalezaDate"] == "2026-12-01"
            assert detail["subscription"]["nextDueAt"]["fortalezaDate"] == "2026-12-01"
            assert detail["subscription"]["billingDueDay"] == 1
            assert detail["subscription"]["graceDays"] == 5
            assert detail["resolvedPrice"]["amount"] == "79.90"
            assert detail["founders"]["usedHistoricalSlots"] >= 1

    # Regressão de GET /api/subscription quando há fatura real sem coluna payment_method_type
    token = create_access_token(f"adm-{tid}", restaurante_id=tid, role="admin")
    client = TestClient(app)
    resp = client.get("/api/subscription", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    body = resp.json()["subscription"]
    assert body["lastFreeDay"] == "2026-11-30"
    assert body["graceDays"] == 5
    assert body["currentInvoice"]["paymentMethodType"] == "pix"


def test_preview_apply_contract_check_and_founders_five_slot_cap():
    app.dependency_overrides[get_current_admin] = lambda: {"user": "founder@koma"}
    client = TestClient(app)
    tid = TENANT_IDS[0]

    # Sem contrato, preview mostra divergência e apply bloqueia com 409
    prev_res = client.post(
        f"/api/super-admin/billing/restaurants/{tid}/subscription/preview",
        json={
            "plan": "pocket",
            "is_founder": True,
            "billing_cycle": "monthly",
            "provider": "asaas",
            "payment_method_type": "pix",
            "status": "trialing",
            "trial_started_date": "2026-12-01",
            "last_free_day": "2026-12-07",
            "reason": "Config inicial",
        },
    )
    assert prev_res.status_code == 200
    assert prev_res.json()["canApply"] is False
    assert any("contrato" in d.lower() for d in prev_res.json()["divergences"])

    apply_fail = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "plan": "pocket",
            "is_founder": True,
            "billing_cycle": "monthly",
            "provider": "asaas",
            "payment_method_type": "pix",
            "status": "trialing",
            "trial_started_date": "2026-12-01",
            "last_free_day": "2026-12-07",
            "reason": "Tentativa sem contrato",
        },
    )
    assert apply_fail.status_code == 409

    # Vincula contrato Founder e tenta encurtar trial (<7 dias) -> 409
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.commit()

    short_trial = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "plan": "pocket",
            "is_founder": True,
            "billing_cycle": "monthly",
            "provider": "asaas",
            "payment_method_type": "pix",
            "status": "trialing",
            "trial_started_date": "2026-12-01",
            "last_free_day": "2026-12-03",
            "reason": "Encurtamento indevido",
        },
    )
    assert short_trial.status_code == 409

    # Configuração válida aplica e grava auditoria
    ok_res = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "plan": "pocket",
            "is_founder": True,
            "billing_cycle": "monthly",
            "provider": "asaas",
            "payment_method_type": "pix",
            "status": "trialing",
            "onboarding_completed_date": "2026-12-01",
            "trial_started_date": "2026-12-01",
            "last_free_day": "2026-12-07",
            "extend_free_days": 2,
            "payment_term_days": 2,
            "grace_days": 7,
            "reason": "Regularização comercial aprovada",
        },
    )
    assert ok_res.status_code == 200
    applied_sub = ok_res.json()["detail"]["subscription"]
    assert applied_sub["lastFreeDay"] == "2026-12-09"
    assert applied_sub["firstChargeEligibleAt"]["fortalezaDate"] == "2026-12-10"
    assert applied_sub["graceDays"] == 7

    # Simula 5 vagas históricas Founders (inclusive uma inativa) e bloqueia a 6ª
    with SessionLocal() as db:
        for idx, ftid in enumerate(TENANT_IDS[1:5], start=2):
            with tenant_session_scope(db, ftid):
                db.add(
                    SaaSCommercialGrant(
                        restaurante_id=ftid,
                        cohort_code="founders_5",
                        fixed_monthly_price=Decimal("79.90"),
                        free_addon_licenses=True,
                        active=(idx != 3),  # Slot histórico inativo NÃO é reutilizável
                        granted_by="superadmin",
                        reason="Slot histórico",
                    )
                )
                db.commit()

        sixth_tid = TENANT_IDS[5]
        with tenant_session_scope(db, sixth_tid):
            _link_contract(db, tenant_id=sixth_tid, amount="79.90", plan="pocket", cycle="monthly")
            db.commit()
            sixth_prev = preview_or_apply_subscription_config(
                db,
                sixth_tid,
                {
                    "plan": "pocket",
                    "is_founder": True,
                    "billing_cycle": "monthly",
                    "provider": "asaas",
                    "payment_method_type": "pix",
                    "status": "trialing",
                    "trial_started_date": "2026-12-01",
                    "last_free_day": "2026-12-07",
                    "reason": "Tentativa 6a vaga",
                },
                actor="superadmin",
                apply=False,
            )
            assert sixth_prev["canApply"] is False
            assert any("Limite histórico de 5" in d for d in sixth_prev["divergences"])


def test_open_asaas_invoice_due_date_sync_and_fail_closed_rollback():
    tid = TENANT_IDS[0]
    fake = FakeAsaasAdminBackend()
    fake.payments["pay_open_sync_1"] = {
        "id": "pay_open_sync_1",
        "customer": "cus_sync_1",
        "value": 79.90,
        "dueDate": "2026-12-10",
        "status": "PENDING",
        "externalReference": f"KOMA-SAAS-{tid}-202612",
    }
    asaas_svc = fake.service()

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=tid,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founder",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="asaas",
                    provider_customer_id="cus_sync_1",
                    payment_method_type="pix",
                    status="active",
                    billing_cycle="monthly",
                    trial_started_at=dt.datetime(2026, 11, 1, 3, 0, tzinfo=dt.timezone.utc),
                    trial_ends_at=dt.datetime(2026, 11, 8, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_start=dt.datetime(2026, 11, 10, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_end=dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc),
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id="inv-sync-1",
                    restaurante_id=tid,
                    period="2026-12",
                    provider="asaas",
                    provider_customer_id="cus_sync_1",
                    provider_payment_id="pay_open_sync_1",
                    external_reference=f"KOMA-SAAS-{tid}-202612",
                    provider_status="PENDING",
                    payment_payload={"paymentMethodType": "pix"},
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("79.90"),
                    subscription_due_at=dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc),
                    due_at=dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc),
                    status="open",
                )
            )
            db.commit()

            # Falha no Asaas PUT /payments -> deve falhar fechado (502) sem alterar DB local
            fake.fail_put_payment = True
            with pytest.raises(HTTPException) as exc_info:
                preview_or_apply_subscription_config(
                    db,
                    tid,
                    {
                        "next_due_date": "2026-12-15",
                        "sync_open_invoice_due_date": True,
                        "reason": "Prorrogação solicitada",
                    },
                    actor="superadmin",
                    apply=True,
                    asaas_service=asaas_svc,
                )
            assert exc_info.value.status_code == 502
            db.rollback()
            unchanged = db.query(DirectPixFeeInvoice).filter_by(id="inv-sync-1").one()
            assert unchanged.due_at.replace(tzinfo=dt.timezone.utc) == dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc)

            # Com Asaas saudável, atualiza remoto e local atomicamente
            fake.fail_put_payment = False
            res = preview_or_apply_subscription_config(
                db,
                tid,
                {
                    "next_due_date": "2026-12-15",
                    "sync_open_invoice_due_date": True,
                    "reason": "Prorrogação confirmada",
                },
                actor="superadmin",
                apply=True,
                asaas_service=asaas_svc,
            )
            assert res["applied"] is True
            assert fake.payments["pay_open_sync_1"]["dueDate"] == "2026-12-15"
            updated_inv = db.query(DirectPixFeeInvoice).filter_by(id="inv-sync-1").one()
            assert updated_inv.due_at.replace(tzinfo=dt.timezone.utc) == dt.datetime(2026, 12, 15, 3, 0, tzinfo=dt.timezone.utc)


def test_emit_eligible_respects_trial_and_cancel_unpaid_only():
    tid = TENANT_IDS[0]
    fake = FakeAsaasAdminBackend()
    asaas_svc = fake.service()

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=tid,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founder",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="asaas",
                    payment_method_type="pix",
                    status="trialing",
                    billing_cycle="monthly",
                    trial_started_at=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    trial_ends_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    first_charge_eligible_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_start=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_end=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                )
            )
            db.commit()

            # Durante o trial, emissão manual falha mesmo com force_early=True
            with pytest.raises(HTTPException) as exc_trial:
                emit_restaurant_eligible_invoice(
                    db,
                    tid,
                    actor="superadmin",
                    reason="Tentativa antes do fim do trial",
                    force_early=True,
                    now=dt.datetime(2026, 11, 30, 18, 0, tzinfo=dt.timezone.utc),
                    asaas_service=asaas_svc,
                )
            assert exc_trial.value.status_code == 409

            # Após o fim do período gratuito, emissão manual funciona via Asaas
            emitted = emit_restaurant_eligible_invoice(
                db,
                tid,
                actor="superadmin",
                reason="Primeira cobrança legítima pós-trial",
                now=dt.datetime(2026, 12, 1, 3, 5, tzinfo=dt.timezone.utc),
                asaas_service=asaas_svc,
            )
            assert emitted["status"] == "pending"
            inv_id = emitted["invoiceId"]
            pay_id = emitted["paymentId"]

            # Cancela fatura aberta no Asaas (DELETE /payments/{id}) e localmente
            canceled = cancel_unpaid_restaurant_invoice(
                db,
                tid,
                inv_id,
                actor="superadmin",
                reason="Fatura emitida para ajuste comercial",
                asaas_service=asaas_svc,
            )
            assert canceled["canceled"] is True
            assert canceled["providerDeleted"] is True
            assert fake.payments[pay_id]["status"] == "DELETED"

            # Fatura liquidada não pode ser cancelada
            paid_inv = DirectPixFeeInvoice(
                id="inv-paid-block",
                restaurante_id=tid,
                period="2026-11",
                provider="asaas",
                provider_payment_id="pay_paid_1",
                provider_status="RECEIVED",
                fees=Decimal("0.00"),
                subscription_amount=Decimal("79.90"),
                status="paid",
                paid_at=dt.datetime(2026, 11, 20, 3, 0, tzinfo=dt.timezone.utc),
            )
            db.add(paid_inv)
            db.commit()
            with pytest.raises(HTTPException) as exc_paid:
                cancel_unpaid_restaurant_invoice(
                    db,
                    tid,
                    "inv-paid-block",
                    actor="superadmin",
                    reason="Tentativa indevida",
                    asaas_service=asaas_svc,
                )
            assert exc_paid.value.status_code == 409


def test_lifecycle_transitions_and_worker_schedule_rules(monkeypatch):
    monkeypatch.setattr(saas_subscription_admin, "default_saas_asaas_service", FakeAsaasAdminBackend().service())
    app.dependency_overrides[get_current_admin] = lambda: {"user": "ops@koma"}
    client = TestClient(app)
    tid = TENANT_IDS[0]
    legacy_tid = TENANT_IDS[1]

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=tid,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founder",
                )
            )
            sub = SaaSSubscription(
                restaurante_id=tid,
                provider="asaas",
                provider_subscription_id=None,
                payment_method_type="pix",
                status="active",
                billing_cycle="monthly",
                trial_started_at=dt.datetime(2026, 11, 1, 3, 0, tzinfo=dt.timezone.utc),
                trial_ends_at=dt.datetime(2026, 11, 10, 3, 0, tzinfo=dt.timezone.utc),
                first_charge_eligible_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                billing_due_day=10,
                payment_term_days=5,
                next_emission_at=dt.datetime(2026, 12, 5, 3, 0, tzinfo=dt.timezone.utc),
                grace_days=10,
                current_period_start=dt.datetime(2026, 11, 10, 3, 0, tzinfo=dt.timezone.utc),
                current_period_end=dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc),
            )
            db.add(sub)
            db.commit()

            # Worker respeita next_emission_at + payment_term_days
            elig_before, reason_before, _ = is_subscription_eligible_for_auto_billing(
                db, sub, now=dt.datetime(2026, 12, 4, 12, 0, tzinfo=dt.timezone.utc)
            )
            assert elig_before is False
            assert reason_before == "before_next_emission_at"

            elig_after, reason_after, meta = is_subscription_eligible_for_auto_billing(
                db, sub, now=dt.datetime(2026, 12, 6, 12, 0, tzinfo=dt.timezone.utc)
            )
            assert elig_after is True
            assert reason_after == "eligible"
            assert meta["allowEarly"] is True

            # advance_paid_period_preserving_anchor usa billing_due_day (dia 10) e atualiza next_emission_at (-5d)
            advance_paid_period_preserving_anchor(
                sub,
                due_at=dt.datetime(2026, 12, 10, 3, 0, tzinfo=dt.timezone.utc),
                paid_at=dt.datetime(2026, 12, 9, 12, 0, tzinfo=dt.timezone.utc),
            )
            db.flush()
            assert sub.current_period_end == dt.datetime(2027, 1, 10, 3, 0, tzinfo=dt.timezone.utc)
            assert sub.next_emission_at == dt.datetime(2027, 1, 5, 3, 0, tzinfo=dt.timezone.utc)

            # billing_summary e new_sales_allowed honram grace_days=10
            assert new_sales_allowed(db, tid, now=dt.datetime(2027, 1, 18, 12, 0, tzinfo=dt.timezone.utc)) is True
            assert new_sales_allowed(db, tid, now=dt.datetime(2027, 1, 21, 12, 0, tzinfo=dt.timezone.utc)) is False
            summary = billing_summary(db, tid, now=dt.datetime(2027, 1, 18, 12, 0, tzinfo=dt.timezone.utc))
            assert summary["status"] == "overdue"
            assert summary["new_sales_allowed"] is True

        # Legacy billing_mode NÃO é restringido por new_sales_allowed mesmo com past_due expirado
        with tenant_session_scope(db, legacy_tid):
            leg_rest = db.query(Restaurante).filter_by(id=legacy_tid).one()
            leg_rest.billing_mode = "legacy"
            db.add(
                SaaSSubscription(
                    restaurante_id=legacy_tid,
                    provider="asaas",
                    payment_method_type="pix",
                    status="past_due",
                    billing_cycle="monthly",
                    trial_started_at=dt.datetime(2026, 10, 1, 3, 0, tzinfo=dt.timezone.utc),
                    trial_ends_at=dt.datetime(2026, 10, 8, 3, 0, tzinfo=dt.timezone.utc),
                    grace_until=dt.datetime(2026, 10, 13, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_end=dt.datetime(2026, 10, 8, 3, 0, tzinfo=dt.timezone.utc),
                )
            )
            db.commit()
            assert new_sales_allowed(db, legacy_tid, now=dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)) is True

    # O avanço de período acima foi exercitado sem commit; o escopo de tenant
    # reverte essa transação ao sair. As rotas operam sobre o ciclo persistido,
    # com vencimento em 10/12. Use um instante entre a elegibilidade e o
    # vencimento, em vez de deixar o relógio real mudar o resultado de reativar.
    monkeypatch.setattr(
        super_admin_billing_v5,
        "transition_subscription_lifecycle",
        partial(
            transition_subscription_lifecycle,
            now=dt.datetime(2026, 12, 6, 12, 0, tzinfo=dt.timezone.utc),
        ),
    )

    # Transições de ciclo de vida via rota HTTP Super Admin
    for action, expected_status in (
        ("suspend", "suspended"),
        ("reactivate", "active"),
        ("mark_past_due", "past_due"),
        ("cancel", "canceled"),
    ):
        resp = client.post(
            f"/api/super-admin/billing/restaurants/{tid}/subscription/lifecycle",
            json={"action": action, "grace_days": 8, "reason": f"Teste lifecycle {action}"},
        )
        assert resp.status_code == 200
        assert resp.json()["detail"]["subscription"]["status"] == expected_status


def test_delinquency_block_control_per_tenant_and_external_day30_payment():
    app.dependency_overrides[get_current_admin] = lambda: {"user": "founder@koma"}
    client = TestClient(app)
    tid = TENANT_IDS[0]

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _link_contract(db, tenant_id=tid, amount="79.90", plan="pocket", cycle="monthly")
            db.commit()

    # Configura assinatura manual_pix no dia 30 sem bloqueio automático por inadimplência
    cfg = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "plan": "pocket",
            "is_founder": True,
            "billing_cycle": "monthly",
            "provider": "manual_pix",
            "payment_method_type": "pix",
            "status": "active",
            "trial_started_date": "2026-11-01",
            "last_free_day": "2026-11-30",
            "next_due_date": "2026-11-30",
            "billing_due_day": 30,
            "grace_days": 5,
            "delinquency_block_enabled": False,
            "reason": "Pagador externo no dia 30 sem bloqueio automático",
        },
    )
    assert cfg.status_code == 200
    assert cfg.json()["detail"]["subscription"]["delinquencyBlockEnabled"] is False

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            # No dia 30: due_today=True, operação liberada
            on_due = billing_summary(db, tid, now=dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc))
            assert on_due["due_today"] is True
            assert on_due["new_sales_allowed"] is True

            # Após carência (15/12): mostra atraso/supressão nos avisos, mas NÃO barra vendas nem acesso
            overdue_suppressed = billing_summary(
                db, tid, now=dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc)
            )
            assert overdue_suppressed["status"] == "overdue"
            assert overdue_suppressed["new_sales_allowed"] is True
            assert overdue_suppressed["delinquency_block_suppressed"] is True
            assert new_sales_allowed(db, tid, now=dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc)) is True
            ent = resolve_tenant_entitlement(db, tid, now=dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc))
            assert ent.allowed is True
            assert ent.reason == "delinquency_block_suppressed_by_admin"

    # Habilita bloqueio somente a partir de 2026-12-20
    cfg_after = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "delinquency_block_enabled": True,
            "delinquency_block_after_date": "2026-12-20",
            "reason": "Permitir bloqueio somente a partir de 20/12",
        },
    )
    assert cfg_after.status_code == 200
    assert cfg_after.json()["detail"]["subscription"]["delinquencyBlockAfterAt"]["fortalezaDate"] == "2026-12-20"

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            # Antes de 20/12 segue liberado; após 20/12 bloqueia normalmente
            assert new_sales_allowed(db, tid, now=dt.datetime(2026, 12, 18, 12, 0, tzinfo=dt.timezone.utc)) is True
            assert new_sales_allowed(db, tid, now=dt.datetime(2026, 12, 21, 12, 0, tzinfo=dt.timezone.utc)) is False
            assert resolve_tenant_entitlement(db, tid, now=dt.datetime(2026, 12, 21, 12, 0, tzinfo=dt.timezone.utc)).allowed is False

    # Confirma recebimento externo referente a 30/01 -> avança para 28/02 preservando billing_due_day=30 -> 30/03
    setup_jan = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "next_due_date": "2027-01-30",
            "billing_due_day": 30,
            "delinquency_block_enabled": False,
            "clear_delinquency_block_after": True,
            "reason": "Preparar âncora dia 30 em janeiro",
        },
    )
    assert setup_jan.status_code == 200

    ext_jan = client.post(
        f"/api/super-admin/billing/restaurants/{tid}/subscription/confirm-external-payment",
        json={
            "amount": "79.90",
            "payment_reference": "PIX-EXT-JAN-30",
            "paid_date": "2027-01-30",
            "reason": "Recebimento Pix externo janeiro confirmado",
        },
    )
    assert ext_jan.status_code == 200
    assert ext_jan.json()["detail"]["subscription"]["nextDueAt"]["fortalezaDate"] == "2027-02-28"

    ext_feb = client.post(
        f"/api/super-admin/billing/restaurants/{tid}/subscription/confirm-external-payment",
        json={
            "amount": "79.90",
            "payment_reference": "PIX-EXT-FEV-28",
            "paid_date": "2027-02-28",
            "reason": "Recebimento Pix externo fevereiro confirmado",
        },
    )
    assert ext_feb.status_code == 200
    assert ext_feb.json()["detail"]["subscription"]["nextDueAt"]["fortalezaDate"] == "2027-03-30"

    # Suspensão administrativa explícita continua barrando mesmo com delinquency_block_enabled=False
    susp = client.post(
        f"/api/super-admin/billing/restaurants/{tid}/subscription/lifecycle",
        json={"action": "suspend", "reason": "Suspensão administrativa explícita"},
    )
    assert susp.status_code == 200
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            assert resolve_tenant_entitlement(db, tid).allowed is False


def test_apply_subscription_config_on_real_tenant_without_contract_queries_usuario(monkeypatch):
    """Regressão: aplicar configuração em loja real sem contrato não pode falhar com NameError de Usuario."""
    tid = TENANT_IDS[0]
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter_by(id=tid).one()
            rest.account_type = "real"
            user = db.query(Usuario).filter_by(restaurante_id=tid, cargo="admin").one()
            user.email = "dona.real@komacaseira.com.br"
            user.senha_hash = "hashed-pwd"
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="manual_pix",
                    payment_method_type="pix",
                    status="active",
                    billing_cycle="monthly",
                    billing_due_day=30,
                    trial_started_at=dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc),
                    trial_ends_at=dt.datetime(2026, 12, 1, 3, 0, tzinfo=dt.timezone.utc),
                    first_charge_eligible_at=dt.datetime(2026, 12, 30, 3, 0, tzinfo=dt.timezone.utc),
                    current_period_end=dt.datetime(2026, 12, 30, 3, 0, tzinfo=dt.timezone.utc),
                    grace_days=5,
                    delinquency_block_enabled=False,
                )
            )
            db.commit()

    app.dependency_overrides[get_current_admin] = lambda: {"user": "founder@koma"}
    client = TestClient(app)
    res = client.put(
        f"/api/super-admin/billing/restaurants/{tid}/subscription",
        json={
            "plan": "pocket",
            "is_founder": True,
            "provider": "manual_pix",
            "payment_method_type": "pix",
            "status": "active",
            "first_charge_eligible_date": "2026-12-01",
            "next_due_date": "2026-12-01",
            "billing_due_day": 30,
            "grace_days": 15,
            "delinquency_block_enabled": False,
            "reason": "Ajuste sem contrato em loja real para regressão Usuario",
        },
    )
    assert res.status_code == 200, res.text
    detail_sub = res.json()["detail"]["subscription"]
    assert detail_sub["firstChargeEligibleAt"]["fortalezaDate"] == "2026-12-01"
    assert detail_sub["nextDueAt"]["fortalezaDate"] == "2026-12-01"
    assert detail_sub["graceDays"] == 15
    assert detail_sub["delinquencyBlockEnabled"] is False

    with SessionLocal() as db:
        notif = db.query(SignupNotification).filter_by(id=f"contract-offer-{tid}:contract-offer:email").one_or_none()
        assert notif is not None



def test_anchor_mismatch_trial_cutoff_reproduces_sixty_day_coverage_and_blocks_paid_competence_collision():
    """Synthetic equivalent: last free day Nov 30, eligibility Dec 1, anchor 30."""
    tid=TENANT_IDS[0]
    due=dt.datetime(2026,12,1,3,tzinfo=dt.timezone.utc)
    paid=dt.datetime(2026,12,16,15,tzinfo=dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db,tid):
            _link_contract(db,tenant_id=tid,amount="79.90")
            sub=SaaSSubscription(restaurante_id=tid,provider="asaas",payment_method_type="pix",
                billing_cycle="monthly",status="active",trial_started_at=due-dt.timedelta(days=7),
                trial_ends_at=due,first_charge_eligible_at=due,billing_due_day=30,
                current_period_end=due,grace_days=5)
            advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid)
            assert sub.current_period_end==dt.datetime(2027,1,30,3,tzinfo=dt.timezone.utc)
            invoice=DirectPixFeeInvoice(restaurante_id=tid,period="2026-12",provider="asaas",
                provider_status="RECEIVED",subscription_due_at=due,due_at=due,confirmed_at=paid,
                paid_at=paid,fees=Decimal("0.00"),subscription_amount=Decimal("79.90"),status="paid")
            db.add_all([sub,invoice]);db.commit()
            fake=FakeAsaasAdminBackend()
            payload={"next_due_date":"2026-12-30","billing_due_day":30,
                "reason":"Corrigir ciclo com competência já paga"}
            preview=preview_or_apply_subscription_config(db,tid,payload,actor="qa",
                apply=False,asaas_service=fake.service())
            assert not preview["canApply"]
            assert any("competência" in msg and "já liquidada" in msg for msg in preview["divergences"])
            with pytest.raises(HTTPException) as exc:
                preview_or_apply_subscription_config(db,tid,payload,actor="qa",
                    apply=True,asaas_service=fake.service())
            assert exc.value.status_code==409
            db.rollback()
            db.refresh(sub);db.refresh(invoice)
            assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==dt.datetime(2027,1,30,3,tzinfo=dt.timezone.utc)
            assert invoice.status=="paid" and invoice.period=="2026-12" and fake.calls==[]


def test_hypothetical_service_competence_next_month_cannot_be_found_by_current_invoice_selector():
    """Even creating a January row with Dec 30 due would orphan it under current UTC-month lookup."""
    from app.services.direct_pix_billing import ensure_subscription_invoice
    tid=TENANT_IDS[0]
    original_due=dt.datetime(2026,12,1,3,tzinfo=dt.timezone.utc)
    next_due=dt.datetime(2026,12,30,3,tzinfo=dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db,tid):
            original=DirectPixFeeInvoice(restaurante_id=tid,period="2026-12",
                provider="asaas",status="paid",due_at=original_due,subscription_due_at=original_due,
                fees=Decimal("0"),subscription_amount=Decimal("79.90"))
            hypothetical=DirectPixFeeInvoice(restaurante_id=tid,period="2027-01",
                status="open",due_at=next_due,subscription_due_at=next_due,fees=Decimal("0"),
                subscription_amount=Decimal("79.90"))
            db.add_all([original,hypothetical]);db.commit()
            found=ensure_subscription_invoice(db,restaurant_id=tid,due_at=next_due,amount=Decimal("79.90"))
            assert found.id==original.id and found.id!=hypothetical.id
            # January 30 would instead reuse the orphan row, whose due dates
            # differ; Asaas checkout explicitly rejects either mismatch.
            january=ensure_subscription_invoice(db,restaurant_id=tid,
                due_at=dt.datetime(2027,1,30,3,tzinfo=dt.timezone.utc),amount=Decimal("79.90"))
            assert january.id==hypothetical.id
