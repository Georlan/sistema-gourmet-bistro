from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.database import SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_VERSION, get_pj_transition_readiness
from app.main import app
from app.models import CaixaTurno, Comanda, DirectPixFeeInvoice, OnlinePaymentIntent, Restaurante, SuperAdminAuditLog, Usuario
from app.routes.super_admin import get_current_admin
from app.saas_billing_models import SaaSSubscription
from app.services import saas_revenue_reconciliation as recon_svc
from app.super_admin_finance_models import FinanceBase, OwnerFinanceAudit

client = TestClient(app)


@pytest.fixture(autouse=True)
def clear_admin_override():
    prev = app.dependency_overrides.pop(get_current_admin, None)
    yield
    app.dependency_overrides.pop(get_current_admin, None)
    if prev is not None:
        app.dependency_overrides[get_current_admin] = prev


def _authorize():
    app.dependency_overrides[get_current_admin] = lambda: {"user": "owner@qa.test", "role": "superadmin"}


@pytest.fixture()
def saas_reconciliation_fixture():
    FinanceBase.metadata.create_all(engine)
    now = dt.datetime.now(dt.timezone.utc)
    past_due = now - dt.timedelta(days=10)
    future_due = now + dt.timedelta(days=10)

    with SessionLocal() as db:
        for tid in (966101, 966102, 966103):
            with tenant_session_scope(db, tid):
                db.query(OnlinePaymentIntent).filter_by(restaurante_id=tid).delete()
                db.query(Comanda).filter_by(restaurante_id=tid).delete()
                db.query(CaixaTurno).filter_by(restaurante_id=tid).delete()
                db.query(Usuario).filter_by(restaurante_id=tid).delete()
                db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
                db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
                db.query(Restaurante).filter_by(id=tid).delete()
                db.commit()
        db.query(OwnerFinanceAudit).filter_by(period="2097-05").delete()
        db.commit()

        for tid in (966101, 966102, 966103):
            with tenant_session_scope(db, tid):
                db.add(Restaurante(id=tid, nome=f"SaaS Recon {tid}", slug=f"saas-recon-{tid}", plano="pro"))
                db.commit()

        # Tenant 1: active subscription + paid Asaas invoice + consumer payment (must be excluded)
        with tenant_session_scope(db, 966101):
            db.add(
                SaaSSubscription(
                    restaurante_id=966101,
                    provider="asaas",
                    provider_customer_id="cus_recon_1",
                    status="active",
                    billing_cycle="monthly",
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id="inv-recon-paid-1",
                    restaurante_id=966101,
                    period="2097-05",
                    provider="asaas",
                    provider_customer_id="cus_recon_1",
                    provider_payment_id="pay_asaas_1",
                    external_reference="KOMA-SAAS-INV-966101-inv-recon-paid-1",
                    provider_status="RECEIVED",
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("179.90"),
                    gross_amount=Decimal("179.90"),
                    provider_fee_amount=Decimal("1.99"),
                    net_amount=Decimal("177.91"),
                    status="paid",
                    paid_at=dt.datetime(2097, 5, 10, 15, 0, tzinfo=dt.timezone.utc),
                    due_at=future_due,
                )
            )
            garcom = Usuario(
                id="garcom-966101",
                restaurante_id=966101,
                nome="Garcom QA",
                email="garcom966101@qa.test",
                senha_hash="hash",
                role="garcom",
            )
            db.add(garcom)
            db.flush()
            turno = CaixaTurno(id=96610101, restaurante_id=966101, aberto_por_id=garcom.id, saldo_inicial=0)
            db.add(turno)
            comanda = Comanda(id=96610101, restaurante_id=966101, garcom_id=garcom.id, numero_pedido=1, onboarding_test=False)
            db.add(comanda)
            db.flush()
            db.add(
                OnlinePaymentIntent(
                    id="opi-recon-966101",
                    restaurante_id=966101,
                    comanda_id=comanda.id,
                    turno_id=turno.id,
                    provider="pagbank",
                    method="pix",
                    idempotency_key="idem-opi-recon-966101",
                    amount=Decimal("5000.00"),
                    status="approved",
                    approved_at=dt.datetime(2097, 5, 10, 16, 0, tzinfo=dt.timezone.utc),
                )
            )
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=966101,
                    actor="owner@qa.test",
                    action="SUPERADMIN_BILLING_RECONCILE",
                    reason="Conciliação manual de teste",
                    before_data={"status": "open"},
                    after_data={"status": "paid"},
                    created_at=dt.datetime(2097, 5, 10, 15, 5, tzinfo=dt.timezone.utc),
                )
            )
            db.commit()

        # Tenant 2: past_due subscription + overdue Asaas invoice missing provider_payment_id
        with tenant_session_scope(db, 966102):
            db.add(
                SaaSSubscription(
                    restaurante_id=966102,
                    provider="asaas",
                    provider_customer_id="cus_recon_2",
                    status="past_due",
                    billing_cycle="monthly",
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id="inv-recon-overdue-2",
                    restaurante_id=966102,
                    period="2097-05",
                    provider="asaas",
                    provider_customer_id="cus_recon_2",
                    provider_payment_id=None,
                    external_reference="KOMA-SAAS-INV-966102-inv-recon-overdue-2",
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("179.90"),
                    gross_amount=Decimal("179.90"),
                    status="open",
                    due_at=past_due,
                )
            )
            db.commit()

        # Tenant 3: canceled subscription + canceled invoice
        with tenant_session_scope(db, 966103):
            db.add(
                SaaSSubscription(
                    restaurante_id=966103,
                    provider="asaas",
                    status="canceled",
                    billing_cycle="monthly",
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id="inv-recon-canceled-3",
                    restaurante_id=966103,
                    period="2097-05",
                    provider="asaas",
                    provider_payment_id="pay_asaas_3",
                    external_reference="KOMA-SAAS-INV-966103-inv-recon-canceled-3",
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("179.90"),
                    gross_amount=Decimal("179.90"),
                    status="canceled",
                )
            )
            db.commit()

        db.add(
            OwnerFinanceAudit(
                id="audit-recon-cost-1",
                period="2097-05",
                before_data=None,
                after_data={"railway": "25.00"},
                actor="owner@qa.test",
                reason="Lançamento de custo mensal",
                created_at=dt.datetime(2097, 5, 12, 12, 0, tzinfo=dt.timezone.utc),
            )
        )
        db.commit()

    yield

    with SessionLocal() as db:
        for tid in (966101, 966102, 966103):
            with tenant_session_scope(db, tid):
                db.query(OnlinePaymentIntent).filter_by(restaurante_id=tid).delete()
                db.query(Comanda).filter_by(restaurante_id=tid).delete()
                db.query(CaixaTurno).filter_by(restaurante_id=tid).delete()
                db.query(Usuario).filter_by(restaurante_id=tid).delete()
                db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
                db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
                db.query(Restaurante).filter_by(id=tid).delete()
                db.commit()
        db.query(OwnerFinanceAudit).filter_by(period="2097-05").delete()
        db.commit()

        for tid in (966101, 966102, 966103):
            with tenant_session_scope(db, tid):
                db.query(OnlinePaymentIntent).filter_by(restaurante_id=tid).delete()
                db.query(Comanda).filter_by(restaurante_id=tid).delete()
                db.query(CaixaTurno).filter_by(restaurante_id=tid).delete()
                db.query(Usuario).filter_by(restaurante_id=tid).delete()
                db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
                db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
                db.query(Restaurante).filter_by(id=tid).delete()
                db.commit()
        db.query(OwnerFinanceAudit).filter_by(period="2097-05").delete()
        db.commit()


def test_saas_reconciliation_summary_isolation_and_local_divergences(saas_reconciliation_fixture):
    assert client.get("/api/super-admin/finance/reconciliation?period=2097-05").status_code == 401
    _authorize()

    res = client.get("/api/super-admin/finance/reconciliation?period=2097-05")
    assert res.status_code == 200, res.text
    body = res.json()

    summary = body["summary"]
    # 2 paying (active + past_due) * 179.90 = 359.80 (tolerates other test tenants in shared SQLite CI)
    assert summary["expected_monthly"]["count"] >= 2
    assert Decimal(summary["expected_monthly"]["amount"]) >= Decimal("359.80")
    assert summary["emitted_total"]["count"] == 3
    assert summary["emitted_active"]["count"] == 2
    assert summary["received_gross"]["count"] == 1
    # Consumer 5000.00 MUST NOT leak into KÔMA SaaS revenue
    assert Decimal(summary["received_gross"]["amount"]) == Decimal("179.90")
    assert Decimal(summary["gateway_fees_total"]) == Decimal("1.99")
    assert Decimal(summary["net_received_after_fees"]) == Decimal("177.91")
    assert summary["overdue"]["count"] == 1
    assert Decimal(summary["overdue"]["amount"]) == Decimal("179.90")
    assert summary["canceled"]["invoices_count"] == 1
    assert summary["canceled"]["subscriptions_count"] == 1
    assert body["domain_separation"]["restaurant_consumer_payments_excluded_from_koma_revenue"] is True

    div_types = {d["type"] for d in body["divergences"]}
    assert "missing_provider_payment_id" in div_types


def test_saas_reconciliation_detects_remote_asaas_divergences(saas_reconciliation_fixture, monkeypatch):
    _authorize()

    class _FakeAsaas:
        def is_configured(self):
            return True

        def list_payments(self, **kwargs):
            return [
                # Status and fee mismatch for inv-recon-paid-1 (local=paid, fee=1.99; asaas=REFUNDED, fee=3.50)
                {
                    "id": "pay_asaas_1",
                    "customer": "cus_recon_1",
                    "externalReference": "KOMA-SAAS-INV-966101-inv-recon-paid-1",
                    "status": "REFUNDED",
                    "value": 179.90,
                    "netValue": 176.40,
                },
                # Extra Asaas payment with no local invoice
                {
                    "id": "pay_asaas_orphan",
                    "customer": "cus_recon_1",
                    "externalReference": "KOMA-SAAS-INV-966101-orphan",
                    "status": "RECEIVED",
                    "value": 99.90,
                    "netValue": 97.90,
                },
            ]

    monkeypatch.setattr(recon_svc, "default_saas_asaas_service", _FakeAsaas())
    res = client.get("/api/super-admin/finance/reconciliation?period=2097-05&compare_asaas=true")
    assert res.status_code == 200, res.text
    body = res.json()

    assert body["asaas_remote"]["checked"] is True
    assert body["asaas_remote"]["payments_fetched"] == 2
    div_types = {d["type"] for d in body["divergences"]}
    assert "status_mismatch" in div_types
    assert "fee_mismatch" in div_types
    assert "missing_local" in div_types


def test_saas_finance_audit_history_combines_costs_and_billing_actions(saas_reconciliation_fixture):
    _authorize()
    res = client.get("/api/super-admin/finance/audit-history?period=2097-05")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["count"] >= 2
    sources = {e["source"] for e in body["events"]}
    assert "owner_finance_audit" in sources
    assert "super_admin_audit" in sources
    actions = {e["action"] for e in body["events"]}
    assert "OWNER_COSTS_UPDATE" in actions
    assert "SUPERADMIN_BILLING_RECONCILE" in actions


def test_pj_transition_readiness_preserves_legal_38_and_separates_blockers(monkeypatch):
    monkeypatch.delenv("KOMA_LEGAL_PROVIDER_PJ_ENABLED", raising=False)
    readiness = get_pj_transition_readiness()
    assert readiness["activeLegalVersion"] == LEGAL_VERSION == "3.8"
    assert readiness["pjApprovedBundleConfigured"] is False
    assert readiness["transitionAllowed"] is False
    assert set(readiness["blockers"].keys()) == {"thirdParty", "technical"}
    assert len(readiness["blockers"]["thirdParty"]) >= 4
    assert any(b["id"] == "legal_3_9_bundle_publication" for b in readiness["blockers"]["technical"])

    # Even with complete PJ env vars, Legal 3.8 bundle lock prevents activation
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_NAME", "KOMA INOVA SIMPLES")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_TAX_ID", "11222333000181")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_ADDRESS", "Rua Teste, 10")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_LOCATION", "Limoeiro do Norte/CE")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_IDENTITY_VERSION", "pj-v1")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_EFFECTIVE_AT", "2026-12-20T00:00:00-03:00")
    readiness_with_env = get_pj_transition_readiness()
    assert readiness_with_env["pjEnvComplete"] is True
    assert readiness_with_env["transitionAllowed"] is False
    assert "11222333000181" not in str(readiness_with_env)

    assert client.get("/api/super-admin/lgpd/pj-readiness").status_code == 401
    _authorize()
    res = client.get("/api/super-admin/lgpd/pj-readiness")
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["activeLegalVersion"] == "3.8"
    assert payload["candidateManifest"]["candidateRevision"] == "3.9.0-rc.2"
    assert payload["candidateManifest"]["publishable"] is False
    assert payload["candidateManifest"]["activationAllowed"] is False


def test_posted_asaas_refund_is_not_double_counted(saas_reconciliation_fixture):
    from app.super_admin_finance_models import SaaSCompanyReceipt

    _authorize()
    with SessionLocal() as db:
        with tenant_session_scope(db, 966101):
            inv = db.query(DirectPixFeeInvoice).filter_by(id="inv-recon-paid-1").one()
            inv.status = "refunded"
            inv.payment_payload = {"asaas_posted_refund_total": "179.90"}
            db.commit()
        db.add(
            SaaSCompanyReceipt(
                id="rec-refund-1",
                restaurante_id=966101,
                source_type="asaas_subscription_refund",
                provider="asaas",
                external_reference="asaas_refund:pay_asaas_1",
                payment_method="pix",
                status="refunded",
                competence_period="2097-05",
                gross_amount=Decimal("179.90"),
                received_at=dt.datetime(2097, 5, 11, 12, 0, tzinfo=dt.timezone.utc),
            )
        )
        db.commit()

    try:
        res = client.get("/api/super-admin/finance/reconciliation?period=2097-05")
        assert res.status_code == 200, res.text
        summary = res.json()["summary"]
        assert summary["received_gross"]["count"] == 1
        assert Decimal(summary["received_gross"]["amount"]) == Decimal("179.90")
        assert summary["refunded"]["count"] == 1
        assert Decimal(summary["refunded"]["amount"]) == Decimal("179.90")
        assert Decimal(summary["net_received_before_fees"]) == Decimal("0.00")
    finally:
        with SessionLocal() as db:
            db.query(SaaSCompanyReceipt).filter_by(id="rec-refund-1").delete()
            db.commit()


def test_cross_period_due_date_does_not_produce_false_missing_divergences(saas_reconciliation_fixture, monkeypatch):
    _authorize()
    with SessionLocal() as db:
        with tenant_session_scope(db, 966101):
            # Previous month invoice whose dueDate fell in 2097-05
            db.add(
                DirectPixFeeInvoice(
                    id="inv-recon-prev-month",
                    restaurante_id=966101,
                    period="2097-04",
                    provider="asaas",
                    provider_customer_id="cus_recon_1",
                    provider_payment_id="pay_asaas_prev",
                    external_reference="KOMA-SAAS-INV-966101-inv-recon-prev-month",
                    provider_status="RECEIVED",
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("179.90"),
                    gross_amount=Decimal("179.90"),
                    provider_fee_amount=Decimal("1.99"),
                    net_amount=Decimal("177.91"),
                    status="paid",
                )
            )
            db.commit()

    class _CrossPeriodAsaas:
        def is_configured(self):
            return True

        def list_payments(self, **kwargs):
            # Returns only prev-month invoice whose dueDate is in 2097-05;
            # pay_asaas_1 has dueDate in 2097-06 so it's absent from list_payments.
            return [
                {
                    "id": "pay_asaas_prev",
                    "customer": "cus_recon_1",
                    "externalReference": "KOMA-SAAS-INV-966101-inv-recon-prev-month",
                    "status": "RECEIVED",
                    "value": 179.90,
                    "netValue": 177.91,
                }
            ]

        def get_payment(self, payment_id: str):
            assert payment_id == "pay_asaas_1"
            return {
                "id": "pay_asaas_1",
                "customer": "cus_recon_1",
                "externalReference": "KOMA-SAAS-INV-966101-inv-recon-paid-1",
                "status": "RECEIVED",
                "value": 179.90,
                "netValue": 177.91,
            }

    monkeypatch.setattr(recon_svc, "default_saas_asaas_service", _CrossPeriodAsaas())
    res = client.get("/api/super-admin/finance/reconciliation?period=2097-05&compare_asaas=true")
    assert res.status_code == 200, res.text
    div_types = {d["type"] for d in res.json()["divergences"]}
    assert "missing_local" not in div_types
    assert "missing_in_asaas" not in div_types


def test_audit_history_filters_before_limit(saas_reconciliation_fixture):
    _authorize()
    with SessionLocal() as db:
        with tenant_session_scope(db, 966101):
            for idx in range(5):
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=966101,
                        actor="owner@qa.test",
                        action="SUPERADMIN_UNRELATED_ACTION",
                        reason=f"Unrelated {idx}",
                        created_at=dt.datetime(2097, 5, 20, 12, idx, tzinfo=dt.timezone.utc),
                    )
                )
            db.commit()

    res = client.get("/api/super-admin/finance/audit-history?period=2097-05&limit=2")
    assert res.status_code == 200, res.text
    actions = {e["action"] for e in res.json()["events"]}
    assert "SUPERADMIN_BILLING_RECONCILE" in actions
    assert "SUPERADMIN_UNRELATED_ACTION" not in actions
