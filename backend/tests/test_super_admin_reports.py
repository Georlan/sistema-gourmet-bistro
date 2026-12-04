"""Tests for KÔMA Central operational intelligence, 5 report domains, action queue, CSV export, and 3-domain finance separation."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.central_control_models import ManagedDevice, SuperAdminIncidentState
from app.contract_models import ContractEvidenceBase
from app.database import Base
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfigFidelizacao,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    IntegrationOutbox,
    Lancamento,
    OnlinePaymentIntent,
    OnlinePaymentWebhookEvent,
    Pagamento,
    PrintAgentToken,
    PrintJob,
    Produto,
    RestaurantPaymentAccount,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.restaurant_profile_models import RestauranteOperationProfile
from app.routes import super_admin_finance, super_admin_reports
from app.saas_billing_models import (
    SaaSBillingSetup,
    SaaSCommercialGrant,
    SaaSPlanChange,
    SaaSSubscription,
)
from app.security import create_access_token
from app.services import super_admin_reports as reports_service
from app.services.super_admin_reports import (
    build_overview_action_queue,
    export_report_csv,
)
from app.signup_models import SignupBase
from app.smartpos_models import RestauranteCapability, SmartPosPaymentIntent
from app.super_admin_finance_models import (
    FinanceBase,
    OwnerFinanceAudit,
    OwnerFinanceMonth,
    SaaSCompanyReceipt,
)
from app.support_models import (
    CustomerSupportFeedback,
    SupportInvestigation,
    SupportSession,
)

REQUIRED_METRIC_FIELDS = {
    "key",
    "label",
    "value",
    "unit",
    "dataQuality",
    "formula",
    "source",
    "period",
    "updatedAt",
}


@pytest.fixture()
def reports_env(monkeypatch):
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    ContractEvidenceBase.metadata.create_all(engine)
    SignupBase.metadata.create_all(engine)
    FinanceBase.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM restaurantes"))
        conn.execute(text("DROP TABLE IF EXISTS remote_device_commands"))
        conn.execute(text("DROP TABLE IF EXISTS managed_devices"))
        conn.execute(text("DROP TABLE IF EXISTS super_admin_incident_states"))

    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    monkeypatch.setattr(super_admin_reports, "SessionLocal", Session)
    monkeypatch.setattr(super_admin_finance, "SessionLocal", Session)
    monkeypatch.setattr(
        reports_service,
        "_discover_restaurant_ids",
        lambda db: [row[0] for row in db.query(Restaurante.id).order_by(Restaurante.id).all()],
    )
    monkeypatch.setattr(
        super_admin_finance,
        "_discover_restaurant_ids",
        lambda db: [row[0] for row in db.query(Restaurante.id).order_by(Restaurante.id).all()],
    )

    app = FastAPI()
    app.include_router(super_admin_reports.router, prefix="/api/super-admin")
    app.include_router(super_admin_finance.router)
    app.dependency_overrides[super_admin_reports.get_current_admin] = lambda: {
        "user": "founder@koma.test",
        "role": "superadmin",
    }
    app.dependency_overrides[super_admin_finance.get_current_admin] = lambda: {
        "user": "founder@koma.test",
        "role": "superadmin",
    }

    return Session, TestClient(app), app, engine


def _seed_canonical_data(Session):
    t0 = dt.datetime(2026, 11, 1, 12, 0, tzinfo=dt.timezone.utc)
    now = dt.datetime.now(dt.timezone.utc)
    with Session() as db:
        # Tenant 1: Paying Pro, active, orders, sales, cash closed, failures, support
        db.add(Restaurante(id=1, nome="Bistro Alfa", slug="bistro-alfa", plano="pro", billing_mode="subscription", saas_status="active"))
        db.add(SaaSSubscription(
            restaurante_id=1,
            provider="asaas",
            status="active",
            billing_cycle="monthly",
            created_at=t0,
            trial_started_at=t0,
            current_period_start=t0,
            current_period_end=now + dt.timedelta(days=20),
        ))
        db.add(Usuario(id="u1", nome="Dono Alfa", email="alfa@test.local", cargo="admin", restaurante_id=1, status="ativo", created_at=t0))
        db.add(Categoria(id="cat1", nome="Pratos", restaurante_id=1))
        db.add(Produto(id="prod1", nome="Prato Feito", categoria_id="cat1", preco=35.0, restaurante_id=1, ativo=True))
        db.add(RestauranteOperationProfile(restaurante_id=1, profile_key="alacarte"))
        db.add(ConfiguracaoRestaurante(restaurante_id=1, delivery_ativo=True))
        db.add(ConfigFidelizacao(restaurante_id=1, ativo=True))
        db.add(RestauranteCapability(restaurante_id=1, capability="kds", enabled=True, source="plano"))
        db.add(RestauranteCapability(restaurante_id=1, capability="printing", enabled=True, source="plano"))
        db.add(RestaurantPaymentAccount(id="pa1", restaurante_id=1, provider="mercado_pago", status="active", access_token="tok-test", webhook_secret="sec-test"))

        turno1 = CaixaTurno(
            id=1,
            restaurante_id=1,
            aberto_por_id="u1",
            aberto_em=t0 + dt.timedelta(hours=1),
            fechado_em=t0 + dt.timedelta(hours=6),
            fechado_por_id="u1",
            saldo_inicial=100.0,
            status="fechado",
        )
        db.add(turno1)
        db.add(Comanda(id="com1", restaurante_id=1, mesa_id=None, garcom_id="u1", tipo="Entrega", numero_pedido=1, criado_em=t0 + dt.timedelta(hours=2)))
        db.add(Comanda(id="com2", restaurante_id=1, mesa_id=None, garcom_id="u1", tipo="Consumo no Local", numero_pedido=2, criado_em=t0 + dt.timedelta(hours=3)))
        db.add(Lancamento(id="lan1", restaurante_id=1, comanda_id="com1", garcom_id="u1", origem="cardapio", status="finalizado", timestamp=t0 + dt.timedelta(hours=2)))
        db.add(Lancamento(id="lan2", restaurante_id=1, comanda_id="com2", garcom_id="u1", origem="garcom", status="finalizado", timestamp=t0 + dt.timedelta(days=24)))
        db.add(Lancamento(id="lan3_canceled", restaurante_id=1, comanda_id="com2", garcom_id="u1", origem="caixa", status="cancelado", timestamp=t0 + dt.timedelta(hours=3)))
        db.add(Pagamento(id="pag1", restaurante_id=1, comanda_id="com1", turno_id=1, valor=120.50, metodo="pix", status="aprovado", criado_em=t0 + dt.timedelta(hours=3)))
        db.add(Pagamento(id="pag2", restaurante_id=1, comanda_id="com2", turno_id=1, valor=80.00, metodo="cartao", status="aprovado", criado_em=t0 + dt.timedelta(hours=4)))

        # SaaS billing receipt for Tenant 1
        db.add(DirectPixFeeInvoice(
            id="inv-1",
            restaurante_id=1,
            period="2026-11",
            provider="asaas",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("179.90"),
            status="paid",
            paid_at=t0 + dt.timedelta(days=2),
        ))

        # Reliability events for Tenant 1
        db.add(PrintJob(
            id="pj1", restaurante_id=1, document_type="producao", destination="COZINHA",
            source_type="pedido", source_id="lan1", payload_text="x", status="failed", attempts=3,
            idempotency_key="pj1", created_at=t0 + dt.timedelta(hours=2), last_error="Paper out",
        ))
        db.add(PrintJob(
            id="pj2", restaurante_id=1, document_type="producao", destination="COZINHA",
            source_type="pedido", source_id="lan2", payload_text="y", status="printed", attempts=1,
            idempotency_key="pj2", created_at=t0 + dt.timedelta(hours=3), printed_at=t0 + dt.timedelta(hours=3),
        ))
        db.add(OnlinePaymentWebhookEvent(
            id="wh1", restaurante_id=1, provider="mercado_pago", request_id="req1",
            external_payment_id="ext1", status="failed", received_at=t0 + dt.timedelta(hours=4),
            last_error="Timeout",
        ))
        db.add(OnlinePaymentIntent(
            id="opi1", restaurante_id=1, comanda_id="com1", turno_id=1, provider="mercado_pago",
            method="pix", status="rejected", amount=Decimal("120.50"), idempotency_key="opi1",
            created_at=t0 + dt.timedelta(hours=3),
        ))
        db.add(SmartPosPaymentIntent(
            id="spi1", restaurante_id=1, turno_id=1, mesa_id=1, operador_id="u1",
            valor=Decimal("50.00"), metodo="credito", idempotency_key="spi1", status="expirada",
            criado_em=t0 + dt.timedelta(hours=4),
        ))
        db.add(IntegrationOutbox(
            id="ob1", restaurante_id=1, event_id="ev1", event_name="koma.order.created",
            aggregate_type="order", aggregate_id="lan1", payload={}, status="dead_letter",
            attempts=5, max_attempts=5, created_at=t0 + dt.timedelta(hours=2),
        ))
        # Primary offline agent + non-primary stale phantom agent (> 7 days)
        db.add(PrintAgentToken(
            id="ag1", restaurante_id=1, agent_id="caixa-principal", token_hash="h1",
            ativo=True, is_primary=True, last_seen_at=now - dt.timedelta(minutes=5),
        ))
        db.add(PrintAgentToken(
            id="ag2", restaurante_id=1, agent_id="pc-antigo", token_hash="h2",
            ativo=True, is_primary=False, last_seen_at=now - dt.timedelta(days=20),
        ))

        # Support records for Tenant 1
        db.add(SupportInvestigation(
            id="sinv1", restaurante_id=1, source="customer_support", dedup_key="dk1",
            domain="impressao", severity="high", status="completed",
            evidence_status="spooler_offline", occurrence_count=3,
            agent_result={"root_cause_hypothesis": "Spooler parado", "confidence": "high"},
            created_at=t0 + dt.timedelta(hours=5),
            last_seen_at=t0 + dt.timedelta(hours=5),
        ))
        db.add(SupportSession(
            id="ss1", restaurante_id=1, operator="founder@koma.test",
            reason="Verificação de impressão", duration_minutes=30,
            token_jti="jti-1", status="ended",
            started_at=t0 + dt.timedelta(hours=5),
            expires_at=t0 + dt.timedelta(hours=5, minutes=30),
        ))
        db.add(SuperAdminAuditLog(
            restaurante_id=1, actor="founder@koma.test",
            action="SUPERADMIN_PLAYBOOK_EXECUTE", reason="Retry print jobs",
            created_at=t0 + dt.timedelta(hours=5),
        ))
        db.add(CustomerSupportFeedback(
            id="fb1", restaurante_id=1, reporter_user_id="u1",
            reporter_name="=SUM(A1:A2)", reporter_role="admin",
            kind="problem", message="@cmd|calc Erro na impressora", status="resolved",
            created_at=t0 + dt.timedelta(hours=4),
        ))

        # Tenant 2: Trialing Pocket, active without orders for > 14 days (inactivity signal)
        db.add(Restaurante(id=2, nome="-HackTenant", slug="hack-tenant", plano="pocket", billing_mode="subscription", saas_status="active"))
        db.add(SaaSSubscription(
            restaurante_id=2,
            provider="asaas",
            status="trialing",
            billing_cycle="monthly",
            created_at=t0 - dt.timedelta(days=20),
            trial_started_at=t0 - dt.timedelta(days=20),
            trial_ends_at=now + dt.timedelta(days=10),
        ))

        # Tenant 3: Onboarding (em preparação) + overdue invoice
        db.add(Restaurante(id=3, nome="Casa Beta", slug="casa-beta", plano="pocket", billing_mode="subscription", saas_status="active"))
        db.add(SaaSSubscription(
            restaurante_id=3,
            provider="asaas",
            status="onboarding",
            billing_cycle="monthly",
            created_at=t0 + dt.timedelta(days=1),
        ))
        db.add(DirectPixFeeInvoice(
            id="inv-3",
            restaurante_id=3,
            period="2026-11",
            provider="asaas",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("99.90"),
            status="open",
            due_at=t0 - dt.timedelta(days=2),
        ))

        # Tenant 4: Canceled / suspended
        db.add(Restaurante(id=4, nome="Ex Loja", slug="ex-loja", plano="pocket", billing_mode="subscription", saas_status="suspended"))
        db.add(SaaSSubscription(
            restaurante_id=4,
            provider="asaas",
            status="canceled",
            billing_cycle="monthly",
            created_at=t0 - dt.timedelta(days=10),
        ))

        db.commit()


def _assert_metric_contract(metric: dict):
    assert REQUIRED_METRIC_FIELDS.issubset(metric.keys())
    assert metric["dataQuality"] in {"real", "unavailable", "stale", "estimated"}
    if metric["dataQuality"] == "unavailable":
        assert metric["value"] is None


def test_all_five_report_domains_and_unavailable_contract(reports_env):
    Session, client, _, _ = reports_env
    _seed_canonical_data(Session)
    params = {"start": "2026-11-01", "end": "2026-11-30"}

    # 1. Business (with incomplete OwnerFinanceMonth -> costs and margin must be None / unavailable, NEVER 0)
    biz = client.get("/api/super-admin/reports/business", params=params)
    assert biz.status_code == 200, biz.text
    biz_body = biz.json()
    for m in biz_body["metrics"]:
        _assert_metric_contract(m)
    m_biz = biz_body["metricsByKey"]
    assert m_biz["active_restaurants"]["value"] == 3
    assert m_biz["paying_restaurants"]["value"] == 1
    assert m_biz["onboarding_restaurants"]["value"] == 1
    assert m_biz["trialing_restaurants"]["value"] == 1
    assert m_biz["delinquent_restaurants"]["value"] == 1
    assert m_biz["canceled_restaurants"]["value"] == 1
    # conversion_base = paying(1) + trialing(1) + canceled(1) = 3 => 1/3 = 33.33%
    assert m_biz["trial_to_paid_conversion_rate"]["value"] == pytest.approx(33.33, abs=0.01)
    assert m_biz["mrr_contracted"]["value"] == pytest.approx(179.90, abs=0.01)
    assert m_biz["saas_receipts_period"]["value"] == pytest.approx(179.90, abs=0.01)
    assert m_biz["company_costs_period"]["value"] is None
    assert m_biz["company_costs_period"]["dataQuality"] == "unavailable"
    assert m_biz["company_margin_period"]["value"] is None
    assert m_biz["company_margin_period"]["dataQuality"] == "unavailable"
    assert biz_body["domainSeparation"]["restaurant_consumer_payments_excluded_from_koma_revenue"] is True

    # Supply complete costs for 2026-11 -> costs and margin become real
    with Session() as db:
        db.add(OwnerFinanceMonth(
            period="2026-11",
            costs={"chatgpt": "30.00", "database": "10.00", "railway": "25.00", "tools": "5.00", "taxes": "9.90", "other": "0.00"},
            actor="founder@koma.test",
            reason="Custos fechados",
        ))
        db.commit()
    biz2 = client.get("/api/super-admin/reports/business", params=params).json()["metricsByKey"]
    assert biz2["company_costs_period"]["value"] == pytest.approx(79.90, abs=0.01)
    assert biz2["company_costs_period"]["dataQuality"] == "real"
    assert biz2["company_margin_period"]["value"] == pytest.approx(100.00, abs=0.01)
    assert biz2["company_margin_period"]["dataQuality"] == "real"

    # 2. Activation
    act = client.get("/api/super-admin/reports/activation", params=params)
    assert act.status_code == 200
    act_body = act.json()
    for m in act_body["metrics"]:
        _assert_metric_contract(m)
    m_act = act_body["metricsByKey"]
    # Usuario lacks last_login_at and Produto lacks created_at -> must be None + unavailable, NEVER 0
    assert m_act["time_to_first_access_avg_hours"]["value"] is None
    assert m_act["time_to_first_access_avg_hours"]["dataQuality"] == "unavailable"
    assert m_act["time_to_menu_published_avg_hours"]["value"] is None
    assert m_act["time_to_menu_published_avg_hours"]["dataQuality"] == "unavailable"
    assert m_act["tenants_with_active_user"]["value"] == 1
    assert m_act["tenants_with_published_menu"]["value"] == 1
    assert m_act["tenants_with_first_order"]["value"] == 1
    assert m_act["time_to_first_order_avg_hours"]["value"] == pytest.approx(2.0, abs=0.01)
    assert m_act["time_to_first_sale_avg_hours"]["value"] == pytest.approx(3.0, abs=0.01)
    assert m_act["time_to_first_cash_close_avg_hours"]["value"] == pytest.approx(6.0, abs=0.01)

    # 3. Operation (GMV belongs to restaurants, NOT KÔMA revenue; 14d inactivity on Tenant 2)
    op = client.get("/api/super-admin/reports/operation", params=params)
    assert op.status_code == 200
    op_body = op.json()
    for m in op_body["metrics"]:
        _assert_metric_contract(m)
    m_op = op_body["metricsByKey"]
    assert m_op["orders_volume"]["value"] == 2
    assert m_op["restaurant_gmv_gross"]["value"] == pytest.approx(200.50, abs=0.01)
    assert "não é receita KÔMA" in m_op["restaurant_gmv_gross"]["label"]
    assert op_body["domainSeparation"]["excludedFromKomaRevenue"] is True
    assert m_op["orders_delivery"]["value"] == 1
    assert m_op["orders_balcao"]["value"] == 1
    assert m_op["orders_mesa"]["value"] == 0
    assert m_op["inactive_active_tenants_14d"]["value"] == 1
    assert op_body["breakdown"]["featureAdoption"]["printing"] == 1
    assert op_body["breakdown"]["featureAdoption"]["loyalty"] == 1
    assert op_body["breakdown"]["featureAdoption"]["kds"] == 1

    # 4. Reliability (graceful fallback to print_agent_tokens when managed_devices does not exist)
    rel = client.get("/api/super-admin/reports/reliability", params=params)
    assert rel.status_code == 200
    rel_body = rel.json()
    for m in rel_body["metrics"]:
        _assert_metric_contract(m)
    m_rel = rel_body["metricsByKey"]
    assert m_rel["print_jobs_failed"]["value"] == 1
    assert m_rel["print_failure_rate_percent"]["value"] == pytest.approx(50.0, abs=0.01)
    assert m_rel["payment_failures_total"]["value"] == 3
    assert m_rel["outbox_failed_dead_letter"]["value"] == 1
    assert m_rel["devices_offline"]["value"] == 2
    assert m_rel["devices_outdated"]["value"] is None
    assert m_rel["devices_outdated"]["dataQuality"] == "unavailable"
    assert m_rel["incidents_acknowledged"]["value"] is None
    assert m_rel["incidents_acknowledged"]["dataQuality"] == "unavailable"

    # 5. Support
    sup = client.get("/api/super-admin/reports/support", params=params)
    assert sup.status_code == 200
    sup_body = sup.json()
    for m in sup_body["metrics"]:
        _assert_metric_contract(m)
    m_sup = sup_body["metricsByKey"]
    assert m_sup["problems_diagnosed"]["value"] == 1
    assert m_sup["problems_resolved_with_evidence"]["value"] == 1
    assert m_sup["evidence_resolution_rate_percent"]["value"] == pytest.approx(100.0, abs=0.01)
    assert m_sup["recurring_causes_count"]["value"] == 1
    assert m_sup["playbook_actions_count"]["value"] == 1
    assert m_sup["manual_interventions_count"]["value"] == 1
    assert m_sup["customer_feedbacks_total"]["value"] == 1
    assert m_sup["customer_feedback_resolution_rate_percent"]["value"] == pytest.approx(100.0, abs=0.01)


def test_period_and_tenant_filters_and_empty_base_returns_unavailable(reports_env):
    Session, client, _, _ = reports_env
    _seed_canonical_data(Session)

    # Filter to tenant 2 in empty future period -> conversion/rates/times must be unavailable (None), not 0
    res = client.get("/api/super-admin/reports/operation", params={"start": "2027-05-01", "end": "2027-05-31", "tenant_id": 2})
    assert res.status_code == 200
    op_m = res.json()["metricsByKey"]
    assert op_m["orders_volume"]["value"] == 0
    assert op_m["restaurant_average_ticket_gmv"]["value"] is None
    assert op_m["restaurant_average_ticket_gmv"]["dataQuality"] == "unavailable"

    # Tenant filter on business makes company costs/margin unavailable (global to KÔMA)
    biz_t1 = client.get("/api/super-admin/reports/business", params={"start": "2026-11-01", "end": "2026-11-30", "tenant_id": 1})
    assert biz_t1.status_code == 200
    assert biz_t1.json()["metricsByKey"]["company_costs_period"]["dataQuality"] == "unavailable"
    assert len(biz_t1.json()["rows"]) == 1

    # Invalid tenant_id -> 404; invalid date -> 422
    assert client.get("/api/super-admin/reports/business", params={"tenant_id": 99999}).status_code == 404
    assert client.get("/api/super-admin/reports/business", params={"start": "2026-11-10", "end": "2026-11-01"}).status_code == 422
    assert client.get("/api/super-admin/reports/business", params={"start": "bad-date"}).status_code == 422


def test_csv_export_utf8_bom_and_anti_csv_injection(reports_env):
    Session, client, _, _ = reports_env
    _seed_canonical_data(Session)

    resp = client.get("/api/super-admin/reports/business/export.csv", params={"start": "2026-11-01", "end": "2026-11-30"})
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/csv")
    assert "attachment" in resp.headers["content-disposition"]
    raw_bytes = resp.content
    assert raw_bytes.startswith(b"\xef\xbb\xbf")
    text_csv = raw_bytes.decode("utf-8-sig")
    # Tenant 2 has name "-HackTenant" -> must be escaped with leading apostrophe
    assert "'-HackTenant" in text_csv

    # Direct unit test on export_report_csv against =, +, -, @ prefixes
    payload = {
        "metrics": [
            {
                "key": "=1+1",
                "label": "+cmd|' /C calc'!A0",
                "value": None,
                "unit": "BRL",
                "dataQuality": "unavailable",
                "formula": "@SUM(A1:A2)",
                "source": "-source",
                "period": {"start": "2026-11-01T00:00:00+00:00", "end": "2026-12-01T00:00:00+00:00"},
                "updatedAt": "2026-11-01T00:00:00+00:00",
            }
        ],
        "rows": [{"tenantName": "=HYPERLINK(\"http://evil\")"}],
    }
    csv_out = export_report_csv("business", payload)
    assert csv_out.startswith("\ufeff")
    assert "'=1+1" in csv_out
    assert "'+cmd|' /C calc'!A0" in csv_out
    assert "'@SUM(A1:A2)" in csv_out
    assert "'-source" in csv_out
    assert "'=HYPERLINK" in csv_out
    assert "Indisponível" in csv_out


def test_overview_action_queue_excludes_phantom_agents_and_surfaces_real_actions(reports_env):
    Session, client, _, _ = reports_env
    _seed_canonical_data(Session)
    now = dt.datetime.now(dt.timezone.utc)
    with Session() as db:
        db.get(PrintJob, "pj1").created_at = now - dt.timedelta(hours=1)
        db.get(IntegrationOutbox, "ob1").created_at = now - dt.timedelta(days=8)
        db.commit()

    res = client.get("/api/super-admin/reports/overview-action-queue")
    assert res.status_code == 200
    body = res.json()
    ids = {item["id"] for item in body["items"]}

    # Primary offline agent (ag1) IS included; stale non-primary phantom agent (ag2) is NOT an incident
    assert "primary_agent_offline:1:ag1" in ids
    assert not any("ag2" in item_id for item_id in ids)
    # Billing and onboarding still require action; company costs live in Finance.
    assert any(item["category"] == "saas_billing" and item["tenantId"] == "3" for item in body["items"])
    assert any(item["category"] == "signup_review" and item["tenantId"] == "3" for item in body["items"])
    assert not any(item["category"] == "pending_company_costs" for item in body["items"])
    assert any(
        item["id"] == "incident:print_job_failed_pj1" and item["category"] == "critical_incident"
        for item in body["items"]
    )
    assert not any("ob1" in item_id for item_id in ids)

    # Alias route /overview/action-queue also works
    alias = client.get("/api/super-admin/reports/overview/action-queue")
    assert alias.status_code == 200
    assert alias.json()["total"] == body["total"]


def test_reliability_uses_managed_devices_and_incident_states_when_present(reports_env):
    Session, client, _, engine = reports_env
    _seed_canonical_data(Session)
    now = dt.datetime.now(dt.timezone.utc)

    ManagedDevice.__table__.create(engine, checkfirst=True)
    SuperAdminIncidentState.__table__.create(engine, checkfirst=True)

    with Session() as db:
        db.add(
            ManagedDevice(
                id="dev-1",
                restaurante_id=1,
                device_uid="uid-dev-1",
                friendly_name="Caixa PC",
                device_type="print_agent_pc",
                os_family="windows",
                app_name="print-agent",
                app_version="1.0.0",
                protocol_version=1,
                link_state="active",
                observed_state="offline",
                is_primary=True,
                last_seen_at=now - dt.timedelta(minutes=10),
            )
        )
        db.add(
            SuperAdminIncidentState(
                id="st-1",
                restaurante_id=1,
                incident_key="print_job_failed_pj1",
                group_key="print_failed",
                state="resolved",
                resolved_by="founder@koma.test",
                resolved_at=dt.datetime(2026, 11, 2, 12, 0, tzinfo=dt.timezone.utc),
                resolution_evidence="Substituída bobina de papel",
                updated_at=dt.datetime(2026, 11, 2, 12, 0, tzinfo=dt.timezone.utc),
            )
        )
        db.commit()

    rel = client.get("/api/super-admin/reports/reliability", params={"start": "2026-11-01", "end": "2026-11-30"})
    assert rel.status_code == 200
    m = rel.json()["metricsByKey"]
    assert m["devices_offline"]["value"] == 1
    assert m["devices_outdated"]["value"] == 1
    assert m["devices_outdated"]["dataQuality"] == "real"
    assert m["incidents_resolved"]["value"] == 1
    assert m["incidents_resolved"]["dataQuality"] == "real"

    # Resolved incident is excluded from action queue, while managed_devices primary offline appears
    with Session() as db:
        q = build_overview_action_queue(db)
    q_ids = {item["id"] for item in q["items"]}
    assert "incident:print_job_failed_pj1" not in q_ids
    assert "primary_device_offline:1:dev-1" in q_ids


def test_finance_domain_separation_excludes_consumer_gmv_from_koma_revenue(reports_env):
    Session, client, _, _ = reports_env
    _seed_canonical_data(Session)

    fin = client.get("/api/super-admin/finance?period=2026-11")
    assert fin.status_code == 200
    body = fin.json()
    # KÔMA received ONLY the R$ 179.90 SaaS invoice, NEVER the R$ 200.50 consumer GMV!
    assert body["received"] == "179.90"
    assert "domain_separation" in body
    assert body["domain_separation"]["restaurant_consumer_payments_excluded_from_koma_revenue"]["excluded_from_koma_revenue"] is True
    assert body["domains_health"]["restaurant_consumer_payments_excluded_from_koma_revenue"]["gmv_approved"] == "200.50"
    assert body["domains_health"]["koma_company_finance"]["data_quality"] == "unavailable"

    dh = client.get("/api/super-admin/finance/domains-health?period=2026-11")
    assert dh.status_code == 200
    assert dh.json()["domains_health"]["saas_subscription_billing"]["gross_received"] == "179.90"

    cfo = client.get("/api/super-admin/finance/cfo-summary?period=2026-11")
    assert cfo.status_code == 200
    assert "domain_separation" in cfo.json()


def test_reports_require_superadmin_auth_and_granular_rbac(reports_env):
    Session, client, app, _ = reports_env
    _seed_canonical_data(Session)
    app.dependency_overrides.clear()
    assert client.get("/api/super-admin/reports/business").status_code == 401
    non_admin_token = create_access_token(subject="caixa@test", restaurante_id=1, role="caixa")
    res = client.get(
        "/api/super-admin/reports/business",
        headers={"Authorization": f"Bearer {non_admin_token}"},
    )
    assert res.status_code == 403

    # Granular RBAC roles on reports & finance
    app.dependency_overrides[super_admin_reports.get_current_admin] = lambda: {
        "user": "sup@koma.test",
        "role": "superadmin",
        "sa_role": "support",
    }
    assert client.get("/api/super-admin/reports/support", params={"start": "2026-11-01", "end": "2026-11-30"}).status_code == 200
    assert client.get("/api/super-admin/reports/reliability", params={"start": "2026-11-01", "end": "2026-11-30"}).status_code == 200
    assert client.get("/api/super-admin/reports/business").status_code == 403
    assert client.get("/api/super-admin/reports/support/export.csv").status_code == 403

    app.dependency_overrides[super_admin_reports.get_current_admin] = lambda: {
        "user": "fin@koma.test",
        "role": "superadmin",
        "sa_role": "finance",
    }
    app.dependency_overrides[super_admin_finance.get_current_admin] = lambda: {
        "user": "fin@koma.test",
        "role": "superadmin",
        "sa_role": "finance",
    }
    assert client.get("/api/super-admin/reports/business", params={"start": "2026-11-01", "end": "2026-11-30"}).status_code == 200
    assert client.get("/api/super-admin/reports/business/export.csv", params={"start": "2026-11-01", "end": "2026-11-30"}).status_code == 200
    assert client.get("/api/super-admin/reports/reliability").status_code == 403
    assert client.get("/api/super-admin/reports/reliability/export.csv").status_code == 403
    assert client.get("/api/super-admin/finance?period=2026-11").status_code == 200

    app.dependency_overrides[super_admin_finance.get_current_admin] = lambda: {
        "user": "ai@koma.test",
        "role": "superadmin",
        "sa_role": "ai_agent",
    }
    assert client.get("/api/super-admin/finance?period=2026-11").status_code == 403
