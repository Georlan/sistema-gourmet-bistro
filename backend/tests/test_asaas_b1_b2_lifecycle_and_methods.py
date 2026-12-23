from __future__ import annotations

import datetime as dt
import json
import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.database import SessionLocal
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, Usuario
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.saas_asaas import SaasAsaasError
from app.services.saas_asaas_billing import (
    asaas_invoice_reference,
    ensure_asaas_invoice_charge,
    reconcile_asaas_payment_event,
    recover_missed_asaas_events,
)
from app.services.saas_pricing_catalog import method_availability_flags
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent


class _FakeAsaasB1B2:
    def __init__(
        self,
        *,
        payments_by_ref: dict[str, dict] | None = None,
        payments_by_id: dict[str, dict] | None = None,
        sub_payments: dict[str, list[dict]] | None = None,
        subs_by_id: dict[str, dict] | None = None,
    ):
        self.asaas_env = "sandbox"
        self.payments_by_ref = payments_by_ref or {}
        self.payments_by_id = payments_by_id or {}
        self.sub_payments = sub_payments or {}
        self.subs_by_id = subs_by_id or {}
        self.created_payments: list[dict] = []
        self.canceled_payments: list[str] = []
        self.canceled_subscriptions: list[str] = []

    def is_configured(self) -> bool:
        return True

    def _ensure_ready(self) -> None:
        return None

    def ensure_customer(self, **kwargs):
        class _Cust:
            customer_id = "cus_b1b2_001"
        return _Cust()

    def find_payment_by_external_reference(self, external_reference: str):
        return self.payments_by_ref.get(external_reference)

    def get_payment(self, payment_id: str):
        pmt = self.payments_by_id.get(payment_id)
        if pmt is None:
            raise SaasAsaasError("Not found", status_code=404)
        return pmt

    def list_subscription_payments(self, subscription_id: str, *, limit: int = 10):
        return self.sub_payments.get(subscription_id, [])[:limit]

    def get_subscription(self, subscription_id: str):
        sub = self.subs_by_id.get(subscription_id)
        if sub is None:
            raise SaasAsaasError("Not found", status_code=404)
        return sub

    def create_payment(self, **kwargs):
        pid = f"pay_b1b2_{len(self.created_payments) + 1}"
        rec = {
            "id": pid,
            "customer": kwargs["customer_id"],
            "billingType": kwargs["billing_type"],
            "value": kwargs["value"],
            "status": "PENDING",
            "externalReference": kwargs["external_reference"],
            "invoiceUrl": f"https://sandbox.asaas.com/i/{pid}",
        }
        self.created_payments.append(rec)
        self.payments_by_id[pid] = rec
        self.payments_by_ref[kwargs["external_reference"]] = rec
        return rec

    def get_pix_qr_code(self, payment_id: str):
        return {
            "payload": f"000201PIX-{payment_id}",
            "encodedImage": "YmFzZTY0",
            "expirationDate": "2026-12-31 23:59:59",
        }

    def cancel_payment(self, payment_id: str):
        self.canceled_payments.append(payment_id)
        return {"id": payment_id, "deleted": True}

    def cancel_subscription(self, subscription_id: str):
        self.canceled_subscriptions.append(subscription_id)
        return {"id": subscription_id, "deleted": True}

    def normalize_payment(self, payment: dict, *, pix_qr: dict | None = None):
        from app.services.saas_asaas import SaasAsaasService

        return SaasAsaasService(enabled=True, api_key="k", webhook_token="t").normalize_payment(
            payment, pix_qr=pix_qr
        )


def _seed_asaas_tenant(
    db,
    *,
    slug: str,
    plan: str = "pro",
    is_founder: bool = False,
    payment_method_type: str = "pix",
    status: str = "past_due",
    provider_subscription_id: str | None = None,
    grace_days: int = 5,
    delinquency_block_enabled: bool = True,
) -> tuple[Restaurante, Usuario, SaaSSubscription]:
    ContractEvidenceBase.metadata.create_all(bind=db.get_bind())
    FinanceBase.metadata.create_all(bind=db.get_bind())
    now = dt.datetime.now(dt.timezone.utc)
    rest = Restaurante(
        nome=f"Restaurante {slug}",
        slug=slug,
        billing_mode="subscription",
        saas_status="active",
        plano=plan,
    )
    db.add(rest)
    db.flush()

    user = Usuario(
        restaurante_id=rest.id,
        nome="Admin Teste",
        email=f"admin-{slug}@koma.dev",
        senha_hash="$2b$12$test_hash_not_used_for_login",
        cargo="admin",
    )
    db.add(user)
    db.flush()

    from app.crypt import encrypt_field
    from app.subscription import FOUNDERS_MONTHLY_PRICE, subscription_monthly_price

    monthly_amount = FOUNDERS_MONTHLY_PRICE if is_founder else Decimal(str(subscription_monthly_price(plan)))
    acc_id = str(uuid.uuid4())
    protocol = f"KOMA-2026-{uuid.uuid4().hex[:8].upper()}"
    receipt_json = json.dumps(
        {
            "protocol": protocol,
            "commercial": {
                "plan": plan,
                "billingCycle": "mensal",
                "fixedMonthlyPrice": f"{monthly_amount:.2f}",
                "billingAmount": f"{monthly_amount:.2f}",
                "marketplaceRate": "0.000000",
            },
            "documents": {"version": "3.8"},
        }
    )
    acc = ContractAcceptance(
        id=acc_id,
        protocol=protocol,
        request_id=str(uuid.uuid4()),
        contracting_party_name="Empresa Teste LTDA",
        contracting_party_tax_id_encrypted="enc",
        contracting_party_tax_id_last4="0001",
        restaurant_name=rest.nome,
        representative_name="Admin Teste",
        representative_tax_id_encrypted="enc",
        representative_tax_id_last4="1234",
        representative_role="Sócio",
        email=user.email,
        phone="85999999999",
        plan=plan,
        billing_cycle="mensal",
        fixed_monthly_price=monthly_amount,
        billing_amount=monthly_amount,
        annual_monthly_equivalent=None,
        marketplace_rate=Decimal("0.000000"),
        legal_version="3.8",
        terms_hash="h1",
        commercial_hash="h2",
        dpa_hash="h3",
        privacy_hash="h4",
        terms_snapshot="t",
        commercial_snapshot="c",
        dpa_snapshot="d",
        privacy_snapshot="p",
        legal_source_commit="abc123",
        legal_source_blob_sha="def456",
        powers_declared=True,
        accepted_at=now - dt.timedelta(days=10),
        source_ip_encrypted="enc",
        source_ip_hash="iph",
        user_agent="pytest",
        user_agent_hash="uah",
        receipt_snapshot_encrypted=encrypt_field(receipt_json),
    )
    db.add(acc)
    db.flush()

    db.add(
        RestaurantContractAcceptance(
            id=str(uuid.uuid4()),
            restaurante_id=rest.id,
            acceptance_id=acc_id,
            linked_at=now - dt.timedelta(days=10),
        )
    )

    sub = SaaSSubscription(
        restaurante_id=rest.id,
        provider="asaas",
        provider_customer_id="cus_b1b2_001",
        provider_subscription_id=provider_subscription_id,
        payment_method_type=payment_method_type,
        status=status,
        billing_cycle="monthly",
        trial_started_at=now - dt.timedelta(days=10),
        trial_ends_at=now - dt.timedelta(days=3),
        current_period_start=now - dt.timedelta(days=10),
        current_period_end=now - dt.timedelta(days=3),
        grace_days=grace_days,
        delinquency_block_enabled=delinquency_block_enabled,
        payer_name="Empresa Teste LTDA",
        payer_email=user.email,
    )
    db.add(sub)
    if is_founder:
        db.add(
            SaaSCommercialGrant(
                id=str(uuid.uuid4()),
                restaurante_id=rest.id,
                cohort_code="founders_5",
                fixed_monthly_price=FOUNDERS_MONTHLY_PRICE,
                active=True,
                granted_by="pytest",
                reason="Teste B2 Founder",
            )
        )
    db.commit()
    return rest, user, sub


def test_b2_method_availability_respects_official_asaas_maturity(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test")
    monkeypatch.delenv("KOMA_SAAS_ASAAS_BOLETO_ENABLED", raising=False)
    monkeypatch.delenv("KOMA_SAAS_ASAAS_CREDIT_CARD_ENABLED", raising=False)

    flags_default = method_availability_flags()
    assert flags_default["pix"][0] is True
    assert flags_default["boleto"][0] is False
    assert flags_default["credit_card"][0] is False
    assert flags_default["debit_card"][0] is False
    assert flags_default["pix_automatic"] == (
        False,
        "blocked_kyc",
        "Aguardando desbloqueio KYC/Open Finance (HTTP 403 em /v3/pix/automatic/authorizations) e homologação no Asaas.",
    )

    monkeypatch.setenv("KOMA_SAAS_ASAAS_BOLETO_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_CREDIT_CARD_ENABLED", "true")
    flags_sandbox = method_availability_flags()
    assert flags_sandbox["boleto"][0] is True
    assert flags_sandbox["credit_card"][0] is True
    # Débito direto via API e Pix Automático continuam bloqueados sem simulação
    assert flags_sandbox["debit_card"][0] is False
    assert flags_sandbox["pix_automatic"][0] is False


def test_b2_boleto_pass_through_vs_founder_absorption_and_settlement(monkeypatch):
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_BOLETO_ENABLED", "true")

    with SessionLocal() as db:
        rest, user, sub = _seed_asaas_tenant(
            db,
            slug=f"b2-boleto-{uuid.uuid4().hex[:6]}",
            plan="pro",
            is_founder=False,
            payment_method_type="boleto",
        )
        fake = _FakeAsaasB1B2()
        res = ensure_asaas_invoice_charge(
            db,
            restaurant_id=rest.id,
            payer_email=user.email,
            billing_type="BOLETO",
            asaas_service=fake,
        )
        assert res["billingType"] == "BOLETO"
        assert res["baseAmount"] == "179.90"
        assert Decimal(res["feePassThroughAmount"]) > Decimal("0.00")
        assert Decimal(res["grossAmount"]) == Decimal(res["baseAmount"]) + Decimal(res["feePassThroughAmount"])
        assert res["estimatedProviderFeeAmount"] is not None
        assert res["estimatedNetAmount"] is not None

        # Founder com Boleto preserva preço contratado (R$ 79,90) sem repasse de tarifa
        rest_f, user_f, _ = _seed_asaas_tenant(
            db,
            slug=f"b2-founder-{uuid.uuid4().hex[:6]}",
            plan="pro",
            is_founder=True,
            payment_method_type="boleto",
        )
        res_f = ensure_asaas_invoice_charge(
            db,
            restaurant_id=rest_f.id,
            payer_email=user_f.email,
            billing_type="BOLETO",
            asaas_service=fake,
        )
        assert res_f["baseAmount"] == "79.90"
        assert res_f["feePassThroughAmount"] == "0.00"
        assert res_f["grossAmount"] == "79.90"

        # Simula confirmação financeira via webhook Asaas com valor bruto + tarifa real
        pmt_id = res["paymentId"]
        gross_val = float(res["grossAmount"])
        fake.payments_by_id[pmt_id] = {
            "id": pmt_id,
            "customer": "cus_b1b2_001",
            "billingType": "BOLETO",
            "value": gross_val,
            "netValue": round(gross_val - 0.79, 2),
            "status": "RECEIVED",
            "externalReference": res["externalReference"],
            "confirmedDate": "2026-12-16",
            "paymentDate": "2026-12-16",
        }
        wh_res = reconcile_asaas_payment_event(
            db,
            event_id=f"evt_b2_{uuid.uuid4().hex[:8]}",
            event_type="PAYMENT_RECEIVED",
            payment_payload={"id": pmt_id, "customer": "cus_b1b2_001"},
            asaas_service=fake,
        )
        assert wh_res["reconciled"] is True
        inv = db.query(DirectPixFeeInvoice).filter_by(id=res["invoiceId"]).one()
        assert inv.status == "paid"
        assert inv.gross_amount == Decimal(res["grossAmount"])
        assert inv.provider_fee_amount == Decimal("0.79")
        assert inv.net_amount == Decimal(res["grossAmount"]) - Decimal("0.79")

        # Estorno integral com repasse inclui feePassThroughAmount no valor estornável
        fake.payments_by_id[pmt_id] = {
            **fake.payments_by_id[pmt_id],
            "status": "REFUNDED",
            "refunds": [{"status": "DONE", "value": gross_val}],
        }
        refund_res = reconcile_asaas_payment_event(
            db,
            event_id=f"evt_b2_ref_{uuid.uuid4().hex[:8]}",
            event_type="PAYMENT_REFUNDED",
            payment_payload={"id": pmt_id, "customer": "cus_b1b2_001"},
            asaas_service=fake,
        )
        assert refund_res["reconciled"] is True
        db.refresh(inv)
        assert inv.status == "refunded"


def test_b1_recover_missed_events_orphans_subscription_overdue_and_stuck_webhooks(monkeypatch):
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test")

    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        # 1) Fatura órfã sem provider_payment_id cujo pagamento já foi liquidado no Asaas
        rest1, _, sub1 = _seed_asaas_tenant(
            db,
            slug=f"b1-orphan-{uuid.uuid4().hex[:6]}",
            plan="pocket",
            payment_method_type="pix",
            status="past_due",
        )
        inv1 = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=rest1.id,
            period="2026-12",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("69.90"),
            status="open",
            provider="asaas",
            provider_payment_id=None,
            provider_status="UNCERTAIN",
            due_at=sub1.current_period_end,
            subscription_due_at=sub1.current_period_end,
        )
        db.add(inv1)
        db.flush()
        inv1.external_reference = asaas_invoice_reference(rest1.id, inv1.id)
        db.commit()

        fake1 = _FakeAsaasB1B2(
            payments_by_ref={
                inv1.external_reference: {
                    "id": "pay_orphan_settled_1",
                    "customer": "cus_b1b2_001",
                    "billingType": "PIX",
                    "value": 69.90,
                    "netValue": 69.11,
                    "status": "RECEIVED",
                    "externalReference": inv1.external_reference,
                    "confirmedDate": "2026-12-16",
                    "paymentDate": "2026-12-16",
                }
            }
        )
        rec1 = recover_missed_asaas_events(db, restaurant_id=rest1.id, now=now, asaas_service=fake1)
        assert rec1["recoveredOrphans"] == 1
        db.refresh(inv1)
        db.refresh(sub1)
        assert inv1.status == "paid"
        assert inv1.provider_payment_id == "pay_orphan_settled_1"
        assert sub1.status == "active"

        # 2) Assinatura recorrente com cobrança OVERDUE cujo webhook foi perdido
        rest2, _, sub2 = _seed_asaas_tenant(
            db,
            slug=f"b1-subovd-{uuid.uuid4().hex[:6]}",
            plan="pro",
            payment_method_type="pix",
            status="active",
            provider_subscription_id="sub_asaas_rec_2",
            grace_days=7,
            delinquency_block_enabled=True,
        )
        due_str = sub2.current_period_end.date().isoformat()
        fake2 = _FakeAsaasB1B2(
            sub_payments={
                "sub_asaas_rec_2": [
                    {
                        "id": "pay_sub_overdue_2",
                        "customer": "cus_b1b2_001",
                        "subscription": "sub_asaas_rec_2",
                        "billingType": "PIX",
                        "value": 119.00,
                        "status": "OVERDUE",
                        "dueDate": due_str,
                        "externalReference": f"koma-sub-{rest2.id}",
                    }
                ]
            }
        )
        rec2 = recover_missed_asaas_events(db, restaurant_id=rest2.id, now=now, asaas_service=fake2)
        assert rec2["recoveredSubscriptionPayments"] == 1
        db.refresh(sub2)
        assert sub2.status == "past_due"
        assert sub2.grace_until is not None

        # 3) Webhook preso em 'received' antigo (>5min) recuperado automaticamente
        ev_id = f"evt_stuck_{uuid.uuid4().hex[:8]}"
        rest3, _, sub3 = _seed_asaas_tenant(
            db,
            slug=f"b1-stuck-{uuid.uuid4().hex[:6]}",
            plan="pocket",
            payment_method_type="pix",
            status="past_due",
        )
        inv3 = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=rest3.id,
            period="2026-12",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("69.90"),
            status="open",
            provider="asaas",
            provider_payment_id="pay_stuck_3",
            provider_status="PENDING",
            due_at=sub3.current_period_end,
            subscription_due_at=sub3.current_period_end,
        )
        db.add(inv3)
        db.flush()
        inv3.external_reference = asaas_invoice_reference(rest3.id, inv3.id)
        stuck_ev = SaaSBillingWebhookEvent(
            id=str(uuid.uuid4()),
            provider="asaas",
            provider_event_id=ev_id,
            event_type="PAYMENT_RECEIVED",
            provider_payment_id="pay_stuck_3",
            provider_customer_id="cus_b1b2_001",
            external_reference=inv3.external_reference,
            restaurante_id=rest3.id,
            invoice_id=inv3.id,
            processing_status="received",
            received_at=now - dt.timedelta(minutes=15),
        )
        db.add(stuck_ev)
        db.commit()

        fake3 = _FakeAsaasB1B2(
            payments_by_id={
                "pay_stuck_3": {
                    "id": "pay_stuck_3",
                    "customer": "cus_b1b2_001",
                    "billingType": "PIX",
                    "value": 69.90,
                    "netValue": 69.11,
                    "status": "RECEIVED",
                    "externalReference": inv3.external_reference,
                    "confirmedDate": "2026-12-16",
                    "paymentDate": "2026-12-16",
                }
            }
        )
        rec3 = recover_missed_asaas_events(db, restaurant_id=rest3.id, now=now, asaas_service=fake3)
        assert rec3["reprocessedWebhooks"] == 1
        db.refresh(inv3)
        db.refresh(stuck_ev)
        assert inv3.status == "paid"
        assert stuck_ev.processing_status == "processed"


def test_b1_cancel_subscription_cancels_pending_asaas_invoice(monkeypatch):
    fake = _FakeAsaasB1B2(
        payments_by_id={
            "pay_pending_cancel_1": {
                "id": "pay_pending_cancel_1",
                "customer": "cus_b1b2_001",
                "status": "PENDING",
            }
        }
    )
    monkeypatch.setattr("app.routes.subscription_account.default_saas_asaas_service", fake)

    with SessionLocal() as db:
        rest, user, sub = _seed_asaas_tenant(
            db,
            slug=f"b1-cancel-{uuid.uuid4().hex[:6]}",
            plan="pocket",
            payment_method_type="pix",
            status="active",
        )
        inv = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=rest.id,
            period="2026-12",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("69.90"),
            status="open",
            provider="asaas",
            provider_payment_id="pay_pending_cancel_1",
            provider_status="PENDING",
            external_reference="ref_cancel_1",
            due_at=sub.current_period_end,
            subscription_due_at=sub.current_period_end,
        )
        db.add(inv)
        db.commit()
        inv_id = inv.id
        from app.routes.subscription_account import cancel_subscription

        res = cancel_subscription(user=user, db=db)
        assert res["status"] == "canceled"
        assert "pay_pending_cancel_1" in fake.canceled_payments
        inv_after = db.query(DirectPixFeeInvoice).filter_by(id=inv.id).one()
        assert inv_after.status == "canceled"
        assert inv_after.provider_status == "DELETED"


def test_b1_super_admin_reprocess_webhook_accepts_subscription_and_stuck_received(monkeypatch):
    from app.routes.super_admin_billing_v5 import super_admin_reprocess_webhook
    from app.services import saas_asaas_billing

    with SessionLocal() as db:
        rest, _, sub = _seed_asaas_tenant(
            db,
            slug=f"b1-reproc-{uuid.uuid4().hex[:6]}",
            plan="pro",
            payment_method_type="pix",
            status="active",
        )
        ev = SaaSBillingWebhookEvent(
            id=str(uuid.uuid4()),
            provider="asaas",
            provider_event_id=f"evt_sub_{uuid.uuid4().hex[:8]}",
            event_type="SUBSCRIPTION_UPDATED",
            provider_payment_id=None,
            provider_customer_id="cus_b1b2_001",
            external_reference=f"koma-sub-{rest.id}",
            restaurante_id=rest.id,
            processing_status="failed",
            processing_reason="gateway_lookup_failed:502",
            payload_summary={"subscriptionId": "sub_reproc_1"},
        )
        db.add(ev)
        db.commit()
        ev_id = ev.id
        rest_id = rest.id

    fake = _FakeAsaasB1B2(
        subs_by_id={
            "sub_reproc_1": {
                "id": "sub_reproc_1",
                "customer": "cus_b1b2_001",
                "status": "ACTIVE",
                "cycle": "MONTHLY",
                "value": 179.90,
                "externalReference": f"koma-sub-{rest_id}",
            }
        }
    )
    monkeypatch.setattr(saas_asaas_billing, "default_saas_asaas_service", fake)

    res = super_admin_reprocess_webhook(event_id=ev_id, admin={"user": "superadmin"})
    assert res["reprocessed"] is True
    assert res["reconciled"] is True
    with SessionLocal() as db:
        sub_after = db.query(SaaSSubscription).filter_by(restaurante_id=rest_id).one()
        ev_after = db.query(SaaSBillingWebhookEvent).filter_by(id=ev_id).one()
        assert sub_after.provider_subscription_id == "sub_reproc_1"
        assert ev_after.processing_status == "processed"


def test_b1_recover_failed_webhook_without_tenant_id_and_retryable_cancel(monkeypatch):
    from fastapi import HTTPException
    from app.routes.subscription_account import cancel_subscription

    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        rest, user, sub = _seed_asaas_tenant(
            db,
            slug=f"b1-nulltid-{uuid.uuid4().hex[:6]}",
            plan="pro",
            payment_method_type="pix",
            status="active",
            provider_subscription_id="sub_null_tid_1",
        )
        ev = SaaSBillingWebhookEvent(
            id=str(uuid.uuid4()),
            provider="asaas",
            provider_event_id=f"evt_null_tid_{uuid.uuid4().hex[:8]}",
            event_type="SUBSCRIPTION_INACTIVATED",
            provider_payment_id=None,
            provider_customer_id="cus_b1b2_001",
            external_reference=None,
            restaurante_id=None,
            processing_status="failed",
            processing_reason="gateway_lookup_failed:502",
            payload_summary={"subscriptionId": "sub_null_tid_1"},
            received_at=now - dt.timedelta(minutes=10),
        )
        db.add(ev)
        db.commit()
        ev_id = ev.id
        rest_id = rest.id

        fake_sub = _FakeAsaasB1B2(
            subs_by_id={
                "sub_null_tid_1": {
                    "id": "sub_null_tid_1",
                    "customer": "cus_b1b2_001",
                    "status": "INACTIVE",
                    "deleted": True,
                    "externalReference": f"koma-sub-{rest_id}",
                }
            }
        )
        rec = recover_missed_asaas_events(db, restaurant_id=rest_id, now=now, asaas_service=fake_sub)
        assert rec["reprocessedWebhooks"] == 1
        db.refresh(sub)
        db.refresh(ev)
        assert sub.provider_subscription_id is None
        assert ev.processing_status == "processed"
        assert ev.restaurante_id == rest_id

        # Agora testa cancel_subscription mantendo retryable se cancel_payment falhar (5xx/timeout)
        inv = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=rest_id,
            period="2026-12",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("179.90"),
            status="open",
            provider="asaas",
            provider_payment_id="pay_fail_cancel_1",
            provider_status="PENDING",
            external_reference="ref_fail_cancel_1",
            due_at=sub.current_period_end,
            subscription_due_at=sub.current_period_end,
        )
        db.add(inv)
        db.commit()

        class _FailingCancelAsaas(_FakeAsaasB1B2):
            def cancel_payment(self, payment_id: str):
                raise SaasAsaasError("Timeout no Asaas", status_code=504)

        monkeypatch.setattr(
            "app.routes.subscription_account.default_saas_asaas_service",
            _FailingCancelAsaas(
                payments_by_id={"pay_fail_cancel_1": {"id": "pay_fail_cancel_1", "status": "PENDING"}}
            ),
        )
        with pytest.raises(HTTPException) as exc_info:
            cancel_subscription(user=user, db=db)
        assert exc_info.value.status_code == 502
        db.rollback()
        db.refresh(sub)
        db.refresh(inv)
        assert sub.status == "active"
        assert inv.status == "open"
