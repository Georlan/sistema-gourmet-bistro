"""Testes de inadimplência granular, RBAC de avisos, Super Admin Billing V5 e Financeiro."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.database import SessionLocal
from app.main import app
from app.models import CaixaTurno, Comanda, Cupom, DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.routes import super_admin_finance
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.delinquency_policy import evaluate_tenant_access_policy
from app.services.direct_pix_billing import SUBSCRIPTION_GRACE_DAYS
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent

# Keep this ID separate from the B8 and other billing fixtures.
TENANT_ID = 98831


@pytest.fixture(autouse=True)
def setup_delinquency_tenant(monkeypatch):
    from app.database import engine

    FinanceBase.metadata.create_all(bind=engine)
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test_key")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test_delinquency")

    db = SessionLocal()
    try:
        db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Cupom).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Comanda).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(CaixaTurno).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(SaaSCommercialGrant).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Usuario).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Restaurante).filter_by(id=TENANT_ID).delete()
        db.query(SaaSBillingWebhookEvent).delete()
        db.commit()

        db.add(
            Restaurante(
                id=TENANT_ID,
                nome="Restaurante Politica Inadimplencia",
                plano="premium",
                billing_mode="subscription",
                saas_status="active",
            )
        )
        db.flush()
        db.add_all(
            [
                Usuario(
                    id=f"admin-{TENANT_ID}",
                    email="admin@delinquency.test",
                    nome="Admin",
                    cargo="admin",
                    restaurante_id=TENANT_ID,
                    status="ativo",
                ),
                Usuario(
                    id=f"waiter-{TENANT_ID}",
                    email="garcom@delinquency.test",
                    nome="Garcom",
                    cargo="garcom",
                    restaurante_id=TENANT_ID,
                    status="ativo",
                ),
            ]
        )
        db.flush()
        db.add(
            SaaSCommercialGrant(
                restaurante_id=TENANT_ID,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="superadmin",
                reason="Founder teste",
            )
        )
        due_expired = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=SUBSCRIPTION_GRACE_DAYS + 1)
        db.add(
            SaaSSubscription(
                restaurante_id=TENANT_ID,
                provider="asaas",
                payment_method_type="pix",
                billing_cycle="monthly",
                status="past_due",
                trial_started_at=due_expired - dt.timedelta(days=7),
                trial_ends_at=due_expired,
                current_period_start=due_expired - dt.timedelta(days=7),
                current_period_end=due_expired,
                grace_until=due_expired + dt.timedelta(days=SUBSCRIPTION_GRACE_DAYS),
            )
        )
        inv = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=TENANT_ID,
            period="2026-11",
            provider="asaas",
            provider_payment_id="pay_overdue_test_1",
            provider_status="OVERDUE",
            hosted_invoice_url="https://sandbox.asaas.com/i/pay_overdue_test_1",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("79.90"),
            due_at=due_expired,
            subscription_due_at=due_expired,
            status="open",
        )
        db.add(inv)
        db.add(
            CaixaTurno(
                restaurante_id=TENANT_ID,
                aberto_por_id=f"admin-{TENANT_ID}",
                saldo_inicial=Decimal("100.00"),
                status="aberto",
            )
        )
        db.commit()
        yield inv.id
    finally:
        db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Cupom).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Comanda).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(CaixaTurno).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(SaaSCommercialGrant).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Usuario).filter_by(restaurante_id=TENANT_ID).delete()
        db.query(Restaurante).filter_by(id=TENANT_ID).delete()
        db.query(SaaSBillingWebhookEvent).delete()
        db.commit()
        db.close()


def test_delinquency_separates_restrictions_preserves_essentials_and_restores_on_payment(setup_delinquency_tenant):
    invoice_id = setup_delinquency_tenant
    admin_token = create_access_token(f"admin-{TENANT_ID}", TENANT_ID, role="admin")
    waiter_token = create_access_token(f"waiter-{TENANT_ID}", TENANT_ID, role="garcom")

    with TestClient(app) as client:
        # 1. RBAC: garçom não vê valores nem invoice_id em billing-status
        r_waiter = client.get("/payments/direct-pix/billing-status", headers={"Authorization": f"Bearer {waiter_token}"})
        assert r_waiter.status_code == 200
        waiter_body = r_waiter.json()
        assert waiter_body["can_manage_billing"] is False
        assert waiter_body["open_total"] is None
        assert waiter_body["invoice_id"] is None
        assert waiter_body["status"] == "restricted"

        # 2. Admin vê detalhes completos + política separando as 3 categorias
        r_admin = client.get("/payments/direct-pix/billing-status", headers={"Authorization": f"Bearer {admin_token}"})
        assert r_admin.status_code == 200
        admin_body = r_admin.json()
        assert admin_body["can_manage_billing"] is True
        assert admin_body["plan_label"] == "KÔMA Founders"
        assert admin_body["expected_amount"] == "79.90"

        r_policy = client.get("/api/subscription/access-policy", headers={"Authorization": f"Bearer {admin_token}"})
        assert r_policy.status_code == 200
        policy = r_policy.json()
        assert policy["delinquency"]["restricted"] is True
        assert "campaigns" in policy["delinquency"]["restricted_scopes"]
        assert "cash_shift_close" in policy["delinquency"]["preserved_scopes"]
        assert "connect_ifood" in policy["unhomologated_modules"]
        assert policy["unhomologated_modules"]["connect_ifood"]["category"] == "not_homologated"

        # 3. Ações administrativas de campanha/meta são bloqueadas com 402 reversível
        r_coupon = client.post(
            "/caixa/cupons",
            json={"codigo": "NATAL10", "tipo_desconto": "porcentagem", "valor_desconto": 10},
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert r_coupon.status_code == 402
        assert r_coupon.json()["detail"]["category"] == "delinquency_restricted"

        r_meta = client.post(
            "/relatorios/meta-mensal",
            json={"meta_mensal": 25000},
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert r_meta.status_code == 402

        # 4. Leitura de histórico, faturas e assinatura continuam liberadas
        assert client.get("/caixa/cupons", headers={"Authorization": f"Bearer {admin_token}"}).status_code == 200
        assert client.get("/payments/direct-pix/invoices", headers={"Authorization": f"Bearer {admin_token}"}).status_code == 200
        assert client.get("/api/subscription", headers={"Authorization": f"Bearer {admin_token}"}).status_code == 200

        # 5. Quitação restaura imediatamente sem alterar unhomologated_modules
        db = SessionLocal()
        inv = db.query(DirectPixFeeInvoice).filter_by(id=invoice_id).one()
        inv.status = "paid"
        inv.paid_at = dt.datetime.now(dt.timezone.utc)
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
        sub.status = "active"
        sub.current_period_end = dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=30)
        sub.grace_until = None
        db.commit()
        db.close()

        r_coupon_after = client.post(
            "/caixa/cupons",
            json={"codigo": "VOLTOU10", "tipo_desconto": "porcentagem", "valor_desconto": 10},
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert r_coupon_after.status_code == 201
        policy_after = evaluate_tenant_access_policy(SessionLocal(), TENANT_ID)
        assert policy_after["delinquency"]["restricted"] is False
        assert policy_after["unhomologated_modules"]["connect_ifood"]["category"] == "not_homologated"


@pytest.mark.parametrize(("paid_at_utc", "period", "adjacent_period"), [
    pytest.param("2026-12-01T02:59:59+00:00", "2026-11", "2026-12", id="before-billing-midnight"),
    pytest.param("2026-12-01T03:00:00+00:00", "2026-12", "2026-11", id="at-billing-midnight"),
])
def test_super_admin_billing_v5_and_finance_monthly_contract_no_double_count(
    monkeypatch, paid_at_utc, period, adjacent_period,
):
    from app.routes import super_admin_billing_v5

    # Both instants are in December UTC; only the second is in December BRT.
    paid_at = dt.datetime.fromisoformat(paid_at_utc)
    db = SessionLocal()
    inv = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).one()
    inv.status = "paid"
    inv.provider_status = "CONFIRMED"
    inv.confirmed_at = paid_at - dt.timedelta(seconds=1)
    inv.paid_at = None
    inv.gross_amount = Decimal("79.90")
    inv.provider_fee_amount = Decimal("0.99")
    inv.net_amount = Decimal("78.91")
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_ID).one()
    sub.status = "active"
    sub.current_period_end = paid_at + dt.timedelta(days=30)
    db.add(
        SaaSBillingWebhookEvent(
            id=str(uuid.uuid4()),
            provider="asaas",
            provider_event_id="evt_sa_test_1",
            event_type="PAYMENT_RECEIVED",
            provider_payment_id="pay_overdue_test_1",
            restaurante_id=TENANT_ID,
            invoice_id=inv.id,
            processing_status="processed",
            processing_reason="settled:PAYMENT_RECEIVED",
        )
    )
    db.commit()
    db.close()

    monkeypatch.setattr(super_admin_billing_v5, "_discover_restaurant_ids", lambda _db: [TENANT_ID])
    monkeypatch.setattr(super_admin_finance, "_discover_restaurant_ids", lambda _db: [TENANT_ID])

    sa_app = FastAPI()
    sa_app.include_router(super_admin_billing_v5.router, prefix="/api/super-admin")
    sa_app.include_router(super_admin_finance.router)
    sa_app.dependency_overrides[super_admin_billing_v5.get_current_admin] = lambda: {"user": "superadmin@koma.test"}
    sa_app.dependency_overrides[super_admin_finance.get_current_admin] = lambda: {"user": "superadmin@koma.test"}

    with TestClient(sa_app) as client:
        ov = client.get("/api/super-admin/billing/overview")
        assert ov.status_code == 200
        ov_body = ov.json()
        assert ov_body["counts"]["founders"] == 1
        assert ov_body["tenants"][0]["latestInvoice"]["netAmount"] == "78.91"

        confirmed_only = client.get(f"/api/super-admin/finance?period={period}")
        assert confirmed_only.status_code == 200
        assert confirmed_only.json()["received"] == "0.00"

        with SessionLocal() as db:
            settled = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_ID).one()
            settled.provider_status = "RECEIVED"
            settled.paid_at = paid_at
            db.commit()

        wh = client.get("/api/super-admin/billing/webhooks")
        assert wh.status_code == 200
        assert len(wh.json()["events"]) == 1

        fin = client.get(f"/api/super-admin/finance?period={period}")
        assert fin.status_code == 200
        fin_body = fin.json()
        assert fin_body["received"] == "79.90"
        assert fin_body["gateway_fees_total"] == "0.99"
        assert fin_body["net_received_after_gateway"] == "78.91"

        adjacent = client.get(f"/api/super-admin/finance?period={adjacent_period}")
        assert adjacent.status_code == 200
        assert adjacent.json()["received"] == "0.00"
        assert adjacent.json()["gateway_fees_total"] == "0.00"
        assert adjacent.json()["net_received_after_gateway"] == "0.00"


def test_super_admin_pricing_simulation_is_read_only_and_preserves_founder_pix_total():
    from app.routes import super_admin_billing_v5

    sa_app = FastAPI()
    sa_app.include_router(super_admin_billing_v5.router, prefix="/api/super-admin")
    endpoint = "/api/super-admin/billing/pricing-simulation"
    with TestClient(sa_app) as client:
        assert client.get(endpoint, params={"plan": "founders", "cycle": "monthly", "method": "pix"}).status_code in {401, 403}
        sa_app.dependency_overrides[super_admin_billing_v5.get_current_admin] = lambda: {"user": "qa@sintetico.test"}
        founder = client.get(endpoint, params={"plan": "founders", "cycle": "monthly", "method": "pix", "absorption": "0"})
        assert founder.status_code == 200
        result = founder.json()
        assert result["total"] == "79.90" and result["gatewayFeeEstimate"] == "1.59" and result["netAfterGatewayEstimate"] == "78.31"
        card = client.get(endpoint, params={"plan": "pocket", "cycle": "annual", "method": "credit_card", "installments": 11, "absorption": "0"})
        assert card.status_code == 200
        result = card.json()
        assert sum(map(Decimal, result["installments"])) == Decimal(result["total"])
        assert result["feeAbsorbedEstimate"] == "0.00"
        promote = client.get(endpoint, params={"plan": "pocket", "cycle": "annual", "method": "credit_card", "installments": 11, "absorption": "0", "fee_period": "promotional"})
        assert promote.status_code == 200
        comparison = promote.json()
        assert comparison["total"] == result["total"]
        assert comparison["installments"] == result["installments"]
        assert Decimal(comparison["effectiveGatewayFeeEstimate"]) <= Decimal(result["gatewayFeeEstimate"])
        wrong = client.get(endpoint, params={"plan": "pocket", "cycle": "monthly", "method": "boleto", "installments": 2})
        assert wrong.status_code == 422
