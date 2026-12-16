from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

from fastapi import HTTPException
import pytest

from app.database import SessionLocal, tenant_session_scope
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.services.direct_pix_billing import billing_summary, new_sales_allowed
from app.services.saas_asaas_billing import grant_temporary_operational_release
from app.services.saas_subscription_admin import transition_subscription_lifecycle


def _seed_tenant(db, *, restaurant_id: int, status: str, trial_offset_days: int, founder: bool = False):
    now = dt.datetime.now(dt.timezone.utc)
    rest = Restaurante(
        id=restaurant_id,
        nome=f"Restaurante {restaurant_id}",
        plano="pocket",
        billing_mode="subscription",
        saas_status="active",
    )
    db.add(rest)
    db.add(
        Usuario(
            restaurante_id=restaurant_id,
            nome=f"Admin {restaurant_id}",
            email=f"admin{restaurant_id}@example.com",
            senha_hash="x",
            cargo="admin",
        )
    )
    if founder:
        db.add(
            SaaSCommercialGrant(
                restaurante_id=restaurant_id,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="superadmin",
                reason="Founder test",
            )
        )
    trial_start = now + dt.timedelta(days=trial_offset_days - 7)
    trial_end = now + dt.timedelta(days=trial_offset_days)
    db.add(
        SaaSSubscription(
            restaurante_id=restaurant_id,
            provider="asaas",
            billing_cycle="monthly",
            payment_method_type="pix",
            status=status,
            trial_started_at=trial_start,
            trial_ends_at=trial_end,
            first_charge_eligible_at=trial_end,
            current_period_start=trial_start,
            current_period_end=trial_end,
            grace_days=5,
            delinquency_block_enabled=True,
        )
    )
    db.commit()


def test_mark_past_due_blocks_active_trial_and_paid_cycle():
    rid_trial = 9101
    rid_paid = 9102
    with SessionLocal() as db:
        with tenant_session_scope(db, rid_trial):
            _seed_tenant(db, restaurant_id=rid_trial, status="trialing", trial_offset_days=5)
            with pytest.raises(HTTPException) as exc:
                transition_subscription_lifecycle(
                    db,
                    rid_trial,
                    action="mark_past_due",
                    actor="admin",
                    reason="Tentativa indevida em trial",
                    emit_charge=False,
                )
            assert exc.value.status_code == 409

        with tenant_session_scope(db, rid_paid):
            _seed_tenant(db, restaurant_id=rid_paid, status="active", trial_offset_days=-10)
            sub = db.query(SaaSSubscription).filter_by(restaurante_id=rid_paid).one()
            sub.current_period_end = dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=20)
            db.add(
                DirectPixFeeInvoice(
                    id=str(uuid.uuid4()),
                    restaurante_id=rid_paid,
                    period="2026-12",
                    provider="asaas",
                    status="paid",
                    fees=Decimal("0"),
                    subscription_amount=Decimal("99.90"),
                    gross_amount=Decimal("99.90"),
                    paid_at=dt.datetime.now(dt.timezone.utc),
                )
            )
            db.commit()
            with pytest.raises(HTTPException) as exc2:
                transition_subscription_lifecycle(
                    db,
                    rid_paid,
                    action="mark_past_due",
                    actor="admin",
                    reason="Tentativa indevida em ciclo pago",
                    emit_charge=False,
                )
            assert exc2.value.status_code == 409


def test_mark_past_due_isolates_tenants_and_temporary_release_is_once_per_invoice():
    rid_a = 9103
    rid_b = 9104
    now = dt.datetime.now(dt.timezone.utc)
    inv_id = str(uuid.uuid4())
    with SessionLocal() as db:
        with tenant_session_scope(db, rid_a):
            _seed_tenant(db, restaurant_id=rid_a, status="active", trial_offset_days=-10, founder=True)
            db.add(
                DirectPixFeeInvoice(
                    id=inv_id,
                    restaurante_id=rid_a,
                    period="2026-12",
                    provider="asaas",
                    status="overdue",
                    fees=Decimal("0"),
                    subscription_amount=Decimal("79.90"),
                    gross_amount=Decimal("79.90"),
                    due_at=now - dt.timedelta(days=7),
                )
            )
            db.commit()
            res = transition_subscription_lifecycle(
                db,
                rid_a,
                action="mark_past_due",
                actor="admin",
                reason="Mensalidade vencida legitima",
                grace_days=0,
                emit_charge=False,
                now=now,
            )
            assert res["detail"]["subscription"]["status"] == "past_due"
            assert res["detail"]["resolvedPrice"]["amount"] == "79.90"

            # Antes da liberação temporária, grace_days=0 bloqueia novas vendas
            assert new_sales_allowed(db, rid_a, now=now + dt.timedelta(minutes=5)) is False

            # Escolher pagamento concede liberação operacional temporária uma única vez por fatura
            first = grant_temporary_operational_release(
                db,
                restaurant_id=rid_a,
                invoice_id=inv_id,
                billing_type="PIX",
                now=now,
            )
            assert first["granted"] is True
            assert new_sales_allowed(db, rid_a, now=now + dt.timedelta(minutes=5)) is True

            # Re-clicar / recarregar NÃO renova nem estende a tolerância
            second = grant_temporary_operational_release(
                db,
                restaurant_id=rid_a,
                invoice_id=inv_id,
                billing_type="PIX",
                now=now + dt.timedelta(hours=10),
            )
            assert second["granted"] is False
            assert second["releaseUntil"] == first["releaseUntil"]
            logs = (
                db.query(SuperAdminAuditLog)
                .filter_by(restaurante_id=rid_a, action="TENANT_TEMPORARY_RELEASE_GRANTED")
                .all()
            )
            assert len(logs) == 1

        with tenant_session_scope(db, rid_b):
            _seed_tenant(db, restaurant_id=rid_b, status="trialing", trial_offset_days=5)
            summary_b = billing_summary(db, rid_b, now=now)
            assert summary_b["status"] != "overdue"
            assert summary_b["invoice_id"] is None
            assert new_sales_allowed(db, rid_b, now=now) is True


@pytest.mark.parametrize("charge_status", ["open", "overdue", "pending"])
def test_payment_selection_keeps_overdue_restaurant_blocked_until_payment(monkeypatch, charge_status):
    from app.routes import saas_asaas_webhook as route

    rid = {"open": 9115, "overdue": 9116, "pending": 9117}[charge_status]
    now = dt.datetime.now(dt.timezone.utc)
    invoice_id = str(uuid.uuid4())
    pending_charge = {"invoiceId": invoice_id, "status": charge_status, "qrCode": "synthetic-brcode"}
    monkeypatch.setattr(route, "ensure_asaas_invoice_charge", lambda *args, **kwargs: pending_charge.copy())
    with SessionLocal() as db, tenant_session_scope(db, rid):
        _seed_tenant(db, restaurant_id=rid, status="past_due", trial_offset_days=-10)
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        sub.delinquency_block_after_at = now - dt.timedelta(days=1)
        db.add(
            DirectPixFeeInvoice(
                id=invoice_id,
                restaurante_id=rid,
                period="2026-12",
                provider="asaas",
                status="open",
                fees=Decimal("0"),
                subscription_amount=Decimal("99.90"),
                due_at=now - dt.timedelta(days=10),
            )
        )
        db.commit()
        db.refresh(sub)
        original_cutoff = sub.delinquency_block_after_at
        admin = db.query(Usuario).filter_by(restaurante_id=rid).one()
        assert new_sales_allowed(db, rid, now=now) is False

        response = route.create_or_get_asaas_subscription_charge(
            route.AsaasChargeRequest(billing_type="PIX"), user=admin, db=db
        )

        db.refresh(sub)
        assert sub.delinquency_block_after_at == original_cutoff
        assert sub.status == "past_due"
        assert new_sales_allowed(db, rid, now=now) is False
        assert not db.query(SuperAdminAuditLog).filter_by(
            restaurante_id=rid, action="TENANT_TEMPORARY_RELEASE_GRANTED"
        ).count()
        assert response == pending_charge


def test_payment_deleted_webhook_safe_reissue_and_sync_asaas(monkeypatch):
    from fastapi import HTTPException
    from app.models import DirectPixFeeInvoice
    from app.services.direct_pix_billing import ensure_subscription_invoice
    from app.services.saas_asaas_billing import (
        reconcile_asaas_payment_event,
    )
    from app.services.saas_subscription_admin import (
        emit_restaurant_eligible_invoice,
        sync_subscription_with_asaas,
    )

    rid = 9703
    now = dt.datetime.now(dt.timezone.utc)

    from app.services.saas_asaas import NormalizedProviderCustomer, SaasAsaasService

    class _FakeAsaas(SaasAsaasService):
        def __init__(self):
            super().__init__()
            self.payments = {}
            self.counter = 0

        def is_configured(self):
            return True

        def _ensure_ready(self):
            return None

        def verify_webhook_token(self, token):
            return True

        def ensure_customer(self, *, tenant_id, name, cpf_cnpj, email, mobile_phone=None):
            return NormalizedProviderCustomer(
                provider="asaas",
                customer_id=f"cus_fake_{tenant_id}",
                external_reference=f"KOMA-TENANT-{tenant_id}",
                raw={"id": f"cus_fake_{tenant_id}"},
            )

        def get_payment(self, payment_id):
            return self.payments[payment_id]

        def find_payment_by_external_reference(self, reference):
            return None

        def create_payment(self, **kwargs):
            self.counter += 1
            pid = f"pay_fake_{self.counter}"
            self.payments[pid] = {
                "id": pid,
                "status": "PENDING",
                "value": float(kwargs["value"]),
                "billingType": kwargs.get("billing_type", "PIX"),
                "customer": kwargs["customer_id"],
                "externalReference": kwargs["external_reference"],
                "invoiceUrl": f"https://www.asaas.com/i/{pid}",
                "dueDate": kwargs["due_date"].isoformat(),
            }
            return self.payments[pid]

        def get_pix_qr_code(self, payment_id):
            return {"payload": f"000201{payment_id}", "encodedImage": "YmFzZTY0"}

    fake_asaas = _FakeAsaas()
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")

    with SessionLocal() as db:
        with tenant_session_scope(db, rid):
            import json
            from app.contract_models import ContractAcceptance, RestaurantContractAcceptance
            from app.crypt import encrypt_field
            from app.database import engine
            from app.super_admin_finance_models import SaaSBillingWebhookEvent
            ContractAcceptance.__table__.create(bind=engine, checkfirst=True)
            RestaurantContractAcceptance.__table__.create(bind=engine, checkfirst=True)
            SaaSBillingWebhookEvent.__table__.create(bind=engine, checkfirst=True)
            _seed_tenant(db, restaurant_id=rid, status="past_due", trial_offset_days=-5, founder=True)
            acc_id = str(uuid.uuid4())
            protocol = f"KOMA-CTR-TEST-{rid}"
            receipt = {
                "protocol": protocol,
                "commercial": {
                    "plan": "pocket",
                    "billingCycle": "mensal",
                    "fixedMonthlyPrice": "79.90",
                    "billingAmount": "79.90",
                    "marketplaceRate": "0.000000",
                    "pricingVersion": "2026-11-business-v4",
                },
                "documents": {"version": "v3.8"},
            }
            db.add(
                ContractAcceptance(
                    id=acc_id,
                    protocol=protocol,
                    request_id=str(uuid.uuid4()),
                    restaurant_name=f"Restaurante {rid}",
                    contracting_party_name=f"Restaurante {rid} LTDA",
                    contracting_party_tax_id_encrypted=encrypt_field("52998224725"),
                    contracting_party_tax_id_last4="4725",
                    representative_name="Pagador Teste",
                    representative_tax_id_encrypted=encrypt_field("52998224725"),
                    representative_tax_id_last4="4725",
                    representative_role="socio",
                    email="pagador9703@example.com",
                    phone="85999990000",
                    plan="pocket",
                    billing_cycle="mensal",
                    fixed_monthly_price=Decimal("79.90"),
                    billing_amount=Decimal("79.90"),
                    marketplace_rate=Decimal("0.000000"),
                    legal_version="v3.8",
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
            db.add(RestaurantContractAcceptance(id=str(uuid.uuid4()), acceptance_id=acc_id, restaurante_id=rid))
            sub_seed = db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
            sub_seed.payer_name = "Pagador Teste 9703"
            sub_seed.payer_email = "pagador9703@example.com"
            sub_seed.payer_tax_id_encrypted = encrypt_field("52998224725")
            db.flush()
            # 1) sync_subscription_with_asaas não deve dar TypeError/HTTP 500
            sync_res = sync_subscription_with_asaas(
                db,
                rid,
                actor="superadmin",
                reason="Sincronizar cliente no Asaas",
                now=now,
                asaas_service=fake_asaas,
            )
            assert sync_res["providerCustomerId"] == f"cus_fake_{rid}"

            # 2) Emitir cobrança inicial
            first_charge = emit_restaurant_eligible_invoice(
                db,
                rid,
                actor="superadmin",
                reason="Primeira emissão elegível",
                force_early=True,
                now=now,
                asaas_service=fake_asaas,
            )
            inv_id = first_charge["invoiceId"]
            first_pid = first_charge["paymentId"]
            assert first_pid == "pay_fake_1"

            # 3) Webhook PAYMENT_DELETED marca canceled + DELETED (não unhandled_event)
            fake_asaas.payments[first_pid]["status"] = "DELETED"
            wh_res = reconcile_asaas_payment_event(
                db,
                event_id="evt_del_1",
                event_type="PAYMENT_DELETED",
                payment_payload=dict(fake_asaas.payments[first_pid]),
                asaas_service=fake_asaas,
            )
            assert wh_res["reconciled"] is True
            assert wh_res["event"] == "PAYMENT_DELETED"
            inv = db.query(DirectPixFeeInvoice).filter_by(id=inv_id).one()
            assert inv.status == "canceled"
            assert inv.provider_status == "DELETED"

            # 4) Reemissão sem allow_reissue é bloqueada; com allow_reissue=True preserva histórico e reutiliza mesma competência
            with pytest.raises(HTTPException) as exc_info:
                emit_restaurant_eligible_invoice(
                    db,
                    rid,
                    actor="superadmin",
                    reason="Tentativa sem allow_reissue",
                    force_early=True,
                    allow_reissue=False,
                    now=now,
                    asaas_service=fake_asaas,
                )
            assert exc_info.value.status_code == 409

            reissued = emit_restaurant_eligible_invoice(
                db,
                rid,
                actor="superadmin",
                reason="Reemissão segura após DELETED",
                force_early=True,
                allow_reissue=True,
                now=now,
                asaas_service=fake_asaas,
            )
            assert reissued["invoiceId"] == inv_id
            assert reissued["paymentId"] == "pay_fake_2"
            inv_after = db.query(DirectPixFeeInvoice).filter_by(id=inv_id).one()
            assert inv_after.status == "open"
            assert inv_after.provider_status == "PENDING"
            assert first_pid in (inv_after.previous_payment_ids or [])
            assert inv_after.payment_attempt == 1
            assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count() == 1
