from __future__ import annotations

import datetime as dt
from decimal import Decimal
import json
import uuid

from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractEvidenceBase, ContractInvite, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import (
    ActivityLog,
    DirectPixFeeInvoice,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.delinquency_policy import evaluate_tenant_access_policy
from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
from app.services.saas_subscription_admin import get_restaurant_subscription_detail
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent, SaaSCompanyReceipt

TENANT_A = 9891
TENANT_B = 9892
VALID_CPF = "52998224725"


def _cleanup(db, tid: int) -> None:
    db.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.restaurante_id == tid).delete(synchronize_session=False)
    db.query(SaaSCompanyReceipt).filter(SaaSCompanyReceipt.restaurante_id == tid).delete(synchronize_session=False)
    db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == tid).delete(synchronize_session=False)
    db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tid).delete(synchronize_session=False)
    db.query(ContractInvite).filter(ContractInvite.restaurante_id == tid).delete(synchronize_session=False)
    db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == tid).delete(synchronize_session=False)
    db.query(ContractAcceptance).filter(ContractAcceptance.email.like(f"%{tid}%")).delete(synchronize_session=False)
    db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == tid).delete(synchronize_session=False)
    db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).delete(synchronize_session=False)
    db.execute(restaurant_trials.delete().where(restaurant_trials.c.restaurante_id == tid))
    db.query(ActivityLog).filter(ActivityLog.restaurante_id == tid).delete(synchronize_session=False)
    db.query(Usuario).filter(Usuario.restaurante_id == tid).delete(synchronize_session=False)
    db.query(Restaurante).filter(Restaurante.id == tid).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def _setup_env(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS", f"{TENANT_A},{TENANT_B}")
    Base.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    ContractEvidenceBase.metadata.create_all(bind=engine)
    restaurant_trials.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    with SessionLocal() as db:
        for tid in (TENANT_A, TENANT_B):
            _cleanup(db, tid)
    yield
    with SessionLocal() as db:
        for tid in (TENANT_A, TENANT_B):
            _cleanup(db, tid)


def _ai_headers(username: str = "superadmin_test") -> dict[str, str]:
    token = create_access_token(
        subject=username,
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_role": "ai_agent"},
    )
    return {"Authorization": f"Bearer {token}"}


def _seed_tenant(
    tid: int,
    *,
    name: str,
    status: str = "past_due",
    trial_offset_days: int = -15,
    trial_end_offset_days: int = -8,
    period_end_offset_days: int = -6,
    billing_due_day: int = 10,
    provider_customer_id: str | None = None,
    with_open_invoice: bool = True,
) -> str | None:
    now = dt.datetime.now(dt.timezone.utc)
    invoice_id: str | None = None
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            db.add(
                Restaurante(
                    id=tid,
                    nome=name,
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                )
            )
            db.flush()
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="asaas",
                    provider_customer_id=provider_customer_id,
                    payment_method_type="pix",
                    status=status,
                    billing_cycle="monthly",
                    billing_due_day=billing_due_day,
                    trial_started_at=now + dt.timedelta(days=trial_offset_days),
                    trial_ends_at=now + dt.timedelta(days=trial_end_offset_days),
                    current_period_start=now + dt.timedelta(days=trial_end_offset_days),
                    current_period_end=now + dt.timedelta(days=period_end_offset_days),
                    delinquency_block_enabled=True,
                    payer_name=f"Pagador {name}",
                    payer_email=f"payer{tid}@koma.test.br",
                    payer_tax_id_encrypted=encrypt_field(VALID_CPF),
                )
            )
            acc_id = str(uuid.uuid4())
            db.add(
                ContractAcceptance(
                    id=acc_id,
                    protocol=f"KOMA-CTR-MCP-{tid}-{uuid.uuid4().hex[:6]}",
                    request_id=str(uuid.uuid4()),
                    contracting_party_name=f"Pagador {name}",
                    contracting_party_tax_id_encrypted=encrypt_field(VALID_CPF),
                    contracting_party_tax_id_last4=VALID_CPF[-4:],
                    restaurant_name=name,
                    representative_name=f"Rep {name}",
                    representative_tax_id_encrypted=encrypt_field(VALID_CPF),
                    representative_tax_id_last4=VALID_CPF[-4:],
                    representative_role="Proprietário",
                    email=f"payer{tid}@koma.test.br",
                    phone="85999990000",
                    plan="pocket",
                    billing_cycle="monthly",
                    fixed_monthly_price=Decimal("99.90"),
                    billing_amount=Decimal("99.90"),
                    marketplace_rate=Decimal("0.000000"),
                    legal_version=LEGAL_VERSION,
                    terms_hash="a" * 64,
                    commercial_hash="b" * 64,
                    dpa_hash="c" * 64,
                    privacy_hash="d" * 64,
                    terms_snapshot="{}",
                    commercial_snapshot="{}",
                    dpa_snapshot="{}",
                    privacy_snapshot="{}",
                    legal_source_commit=LEGAL_SOURCE_COMMIT,
                    legal_source_blob_sha=LEGAL_SOURCE_BLOB_SHA,
                    powers_declared=True,
                    source_ip_encrypted=encrypt_field("127.0.0.1"),
                    source_ip_hash="e" * 64,
                    user_agent="pytest-agent",
                    user_agent_hash="f" * 64,
                    receipt_snapshot_encrypted=encrypt_field(
                        json.dumps(
                            {
                                "commercial": {
                                    "plan": "pocket",
                                    "billingCycle": "monthly",
                                    "fixedMonthlyPrice": "99.90",
                                    "billingAmount": "99.90",
                                    "marketplaceRate": "0.000000",
                                },
                                "documents": {"version": LEGAL_VERSION},
                            }
                        )
                    ),
                )
            )
            db.flush()
            db.add(
                RestaurantContractAcceptance(
                    restaurante_id=tid,
                    acceptance_id=acc_id,
                )
            )
            if with_open_invoice:
                inv = DirectPixFeeInvoice(
                    restaurante_id=tid,
                    period=now.strftime("%Y-%m"),
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("99.90"),
                    gross_amount=Decimal("99.90"),
                    status="open",
                    provider="asaas",
                    provider_payment_id=f"pay_test_{tid}_{uuid.uuid4().hex[:8]}",
                    provider_status="OVERDUE",
                    due_at=now + dt.timedelta(days=period_end_offset_days),
                )
                db.add(inv)
                db.flush()
                invoice_id = str(inv.id)
            db.commit()
    return invoice_id


def test_mcp_billing_read_only_and_previews_have_zero_side_effects(monkeypatch):
    _seed_tenant(
        TENANT_A,
        name="Loja Preview A",
        status="trialing",
        trial_offset_days=-2,
        trial_end_offset_days=5,
        period_end_offset_days=5,
        billing_due_day=12,
        provider_customer_id=None,
    )
    asaas_called = {"ensure_customer": 0, "get_payment": 0}

    def _boom_customer(**kwargs):
        asaas_called["ensure_customer"] += 1
        raise AssertionError("Asaas ensure_customer não pode ser chamado em apply=False")

    def _boom_payment(*args, **kwargs):
        asaas_called["get_payment"] += 1
        raise AssertionError("Asaas get_payment não pode ser chamado em apply=False")

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _boom_customer)
    monkeypatch.setattr(default_saas_asaas_service, "get_payment", _boom_payment)

    client = TestClient(app, raise_server_exceptions=True)
    headers = _ai_headers()

    with SessionLocal() as db:
        sub_before = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one()
        orig_trial_end = sub_before.trial_ends_at
        orig_due_day = sub_before.billing_due_day
        orig_customer_id = sub_before.provider_customer_id
        audits_before = db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_A).count()

    # tools/list
    res_list = client.post("/api/mcp/billing", headers=headers, json={"method": "tools/list"})
    assert res_list.status_code == 200, res_list.text
    names = {t["name"] for t in res_list.json()["result"]["tools"]}
    assert names == {
        "admin_get_billing_status",
        "admin_extend_trial",
        "admin_grant_operational_release",
        "admin_adjust_due_date",
        "admin_regularize_billing",
    }

    # admin_get_billing_status (read-only)
    res_status = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_get_billing_status",
                "arguments": {"tenant_id": TENANT_A, "reason": "Auditoria read-only MCP"},
            },
        },
    )
    assert res_status.status_code == 200, res_status.text
    sc = res_status.json()["result"]["structuredContent"]
    assert sc["tenantId"] == TENANT_A
    assert sc["restaurantName"] == "Loja Preview A"
    assert sc["subscription"]["billingDueDay"] == 12
    assert len(sc["invoices"]) == 1

    # Validação de inputs inválidos
    assert (
        client.post(
            "/api/mcp/billing",
            headers=headers,
            json={"method": "tools/call", "params": {"name": "admin_get_billing_status", "arguments": {"tenant_id": True, "reason": "Bool inválido"}}},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/mcp/billing",
            headers=headers,
            json={"method": "tools/call", "params": {"name": "admin_get_billing_status", "arguments": {"tenant_id": TENANT_A, "reason": "curt"}}},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/mcp/billing",
            headers=headers,
            json={"method": "tools/call", "params": {"name": "admin_get_billing_status", "arguments": {"tenant_id": 999999, "reason": "Tenant inexistente"}}},
        ).status_code
        == 404
    )

    # Prévias apply=False: extend_trial, adjust_due_date, sync_asaas, reconcile
    for tool_name, arguments in [
        ("admin_extend_trial", {"tenant_id": TENANT_A, "extra_days": 5, "apply": False, "reason": "Prévia trial"}),
        ("admin_adjust_due_date", {"tenant_id": TENANT_A, "billing_due_day": 25, "apply": False, "reason": "Prévia vencimento"}),
        ("admin_regularize_billing", {"tenant_id": TENANT_A, "action": "sync_asaas", "apply": False, "reason": "Prévia sync"}),
        ("admin_regularize_billing", {"tenant_id": TENANT_A, "action": "reconcile", "apply": False, "reason": "Prévia reconcile"}),
    ]:
        res = client.post(
            "/api/mcp/billing",
            headers=headers,
            json={"method": "tools/call", "params": {"name": tool_name, "arguments": arguments}},
        )
        assert res.status_code == 200, f"{tool_name} failed: {res.text}"

    assert asaas_called == {"ensure_customer": 0, "get_payment": 0}
    with SessionLocal() as db:
        sub_after = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one()
        assert sub_after.trial_ends_at == orig_trial_end
        assert sub_after.billing_due_day == orig_due_day
        assert sub_after.provider_customer_id == orig_customer_id
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_A).count() == audits_before


def test_mcp_billing_trial_extension_and_30d_rolling_limit():
    _seed_tenant(
        TENANT_A,
        name="Loja Trial A",
        status="trialing",
        trial_offset_days=-2,
        trial_end_offset_days=5,
        period_end_offset_days=5,
        with_open_invoice=False,
    )
    _seed_tenant(
        TENANT_B,
        name="Loja Trial B",
        status="trialing",
        trial_offset_days=-2,
        trial_end_offset_days=5,
        period_end_offset_days=5,
        with_open_invoice=False,
    )
    client = TestClient(app, raise_server_exceptions=True)
    headers = _ai_headers()

    with SessionLocal() as db:
        orig_end_a = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one().trial_ends_at
        orig_end_b = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_B).one().trial_ends_at

    # Chamada única > 30d -> 422
    res_single_over = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_A, "extra_days": 31, "apply": True, "reason": "Acima do limite único"},
            },
        },
    )
    assert res_single_over.status_code == 422

    # 20d -> 200
    res_20 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_A, "extra_days": 20, "apply": True, "reason": "Primeira extensão 20d"},
            },
        },
    )
    assert res_20.status_code == 200, res_20.text

    # +11d (31d > 30d) -> 409
    res_over = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_A, "extra_days": 11, "apply": True, "reason": "Estoura 30d acumulado"},
            },
        },
    )
    assert res_over.status_code == 409, res_over.text

    # +10d (exatamente 30d) -> 200
    res_10 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_A, "extra_days": 10, "apply": True, "reason": "Completa 30d exatos"},
            },
        },
    )
    assert res_10.status_code == 200, res_10.text

    # +1d (31d > 30d) -> 409
    res_31 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_A, "extra_days": 1, "apply": True, "reason": "Passa de 30d"},
            },
        },
    )
    assert res_31.status_code == 409, res_31.text

    # Isolamento: TENANT_B não foi alterado e sua cota está intacta
    with SessionLocal() as db:
        sub_a = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one()
        sub_b = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_B).one()
        assert sub_a.trial_ends_at > orig_end_a
        assert sub_b.trial_ends_at == orig_end_b
        mcp_audits = (
            db.query(SuperAdminAuditLog)
            .filter_by(restaurante_id=TENANT_A, action="MCP_TRIAL_EXTENDED")
            .all()
        )
        assert len(mcp_audits) == 2
        assert all(str(a.actor).startswith("mcp_admin:ai_agent:") for a in mcp_audits)
        assert sum(int((a.after_data or {}).get("extend_trial_days") or 0) for a in mcp_audits) == 30

    res_b = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_extend_trial",
                "arguments": {"tenant_id": TENANT_B, "extra_days": 5, "apply": True, "reason": "Cota independente tenant B"},
            },
        },
    )
    assert res_b.status_code == 200, res_b.text


def test_mcp_operational_release_does_not_settle_debt_re_restricts_on_expiry_and_enforces_7d_limit():
    inv_id = _seed_tenant(TENANT_A, name="Loja Inadimplente A", status="past_due", with_open_invoice=True)
    _seed_tenant(TENANT_B, name="Loja Inadimplente B", status="past_due", with_open_invoice=True)
    client = TestClient(app, raise_server_exceptions=True)
    headers = _ai_headers()

    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        pol_before = evaluate_tenant_access_policy(db, TENANT_A, now=now)
        assert pol_before["delinquency"]["restricted"] is True

    # 1. Concede 4 dias de liberação operacional via MCP
    res_rel1 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_A, "grace_days": 4, "reason": "Acordo temporário suporte"},
            },
        },
    )
    assert res_rel1.status_code == 200, res_rel1.text

    with SessionLocal() as db:
        # Operação liberada durante a janela, mas dívida NÃO quitada
        pol_active = evaluate_tenant_access_policy(db, TENANT_A, now=now + dt.timedelta(hours=1))
        assert pol_active["delinquency"]["restricted"] is False

        inv = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_A, id=inv_id).one()
        assert inv.status == "open"
        assert inv.paid_at is None

        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one()
        assert sub.status == "past_due"
        assert sub.grace_until is not None

        detail = get_restaurant_subscription_detail(db, TENANT_A, now=now + dt.timedelta(hours=1))
        assert detail["adminReleaseBanner"] is not None
        assert "mensalidade continua pendente" in detail["adminReleaseBanner"]

        # Ao expirar a liberação operacional, volta a restringir automaticamente
        grace_until = sub.grace_until
        if grace_until.tzinfo is None:
            grace_until = grace_until.replace(tzinfo=dt.timezone.utc)
        pol_expired = evaluate_tenant_access_policy(db, TENANT_A, now=grace_until + dt.timedelta(hours=1))
        assert pol_expired["delinquency"]["restricted"] is True

        # Tenant B permanece restrito e intacto
        pol_b = evaluate_tenant_access_policy(db, TENANT_B, now=now + dt.timedelta(hours=1))
        assert pol_b["delinquency"]["restricted"] is True

    # 2. +3d (total 7d em 30d) -> 200
    res_rel2 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_A, "grace_days": 3, "reason": "Completa teto 7d"},
            },
        },
    )
    assert res_rel2.status_code == 200, res_rel2.text

    # 3. +1d (8d > 7d em 30d) -> HTTP 409
    res_rel3 = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_A, "grace_days": 1, "reason": "Excede teto 7d"},
            },
        },
    )
    assert res_rel3.status_code == 409, res_rel3.text

    # 4. Tenant B ainda consegue 3d normalmente (isolamento de cota)
    res_rel_b = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_B, "grace_days": 3, "reason": "Cota independente tenant B"},
            },
        },
    )
    assert res_rel_b.status_code == 200, res_rel_b.text

    with SessionLocal() as db:
        audits_a = (
            db.query(SuperAdminAuditLog)
            .filter_by(restaurante_id=TENANT_A, action="MCP_OPERATIONAL_RELEASE")
            .all()
        )
        assert len(audits_a) == 2
        assert all(str(a.actor).startswith("mcp_admin:ai_agent:") for a in audits_a)
        assert sum(int((a.after_data or {}).get("grace_days") or 0) for a in audits_a) == 7

        # Registro append-only antigo (>30 dias) em TENANT_B NÃO consome cota móvel atual
        db.add(
            SuperAdminAuditLog(
                restaurante_id=TENANT_B,
                actor="mcp_admin:ai_agent:superadmin_test",
                action="MCP_OPERATIONAL_RELEASE",
                reason="Liberação histórica fora da janela de 30d",
                after_data={"grace_days": 7},
                created_at=now - dt.timedelta(days=31),
            )
        )
        db.commit()

    # TENANT_B já usou 3d recentes + 7d há 31d -> ainda pode +4d (total 7d recentes)
    res_rel_after_window = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_B, "grace_days": 4, "reason": "Registro >30d não consome cota"},
            },
        },
    )
    assert res_rel_after_window.status_code == 200, res_rel_after_window.text


def test_mcp_due_date_sync_asaas_reconcile_and_audit(monkeypatch):
    inv_id = _seed_tenant(
        TENANT_A,
        name="Loja Sync A",
        status="past_due",
        billing_due_day=10,
        provider_customer_id=None,
        with_open_invoice=True,
    )
    _seed_tenant(TENANT_B, name="Loja Sync B", status="past_due", billing_due_day=10, with_open_invoice=True)

    called = {"ensure_customer": 0, "create_subscription": 0, "reconcile": 0}

    def _fake_ensure_customer(**kwargs):
        called["ensure_customer"] += 1
        return NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_mcp_{TENANT_A}",
            external_reference=f"koma-tenant-{TENANT_A}",
            raw={"id": f"cus_mcp_{TENANT_A}"},
        )

    def _forbid_create_subscription(**kwargs):
        called["create_subscription"] += 1
        raise AssertionError("ai_agent não pode criar assinatura recorrente no Asaas")

    def _fake_reconcile(db, *, restaurant_id, invoice_id=None, refresh_settled=False):
        called["reconcile"] += 1
        return {
            "restaurantId": restaurant_id,
            "invoiceId": invoice_id,
            "refreshSettled": refresh_settled,
            "checked": 1,
            "updated": 0,
        }

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _fake_ensure_customer)
    monkeypatch.setattr(default_saas_asaas_service, "create_subscription", _forbid_create_subscription)
    monkeypatch.setattr(
        "app.routes.super_admin_billing_v5.reconcile_asaas_invoice_status",
        _fake_reconcile,
    )

    client = TestClient(app, raise_server_exceptions=True)
    headers = _ai_headers()

    # 1. Ajuste de vencimento (apply=True)
    res_due = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_adjust_due_date",
                "arguments": {"tenant_id": TENANT_A, "billing_due_day": 22, "apply": True, "reason": "Ajuste de dia recorrente via MCP"},
            },
        },
    )
    assert res_due.status_code == 200, res_due.text

    # 2. Sync Asaas (apply=True) tentando passar create_recurring_subscription=True -> deve ser ignorado/forçado False
    res_sync = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_regularize_billing",
                "arguments": {
                    "tenant_id": TENANT_A,
                    "action": "sync_asaas",
                    "apply": True,
                    "create_recurring_subscription": True,
                    "reason": "Sincronizar cliente Asaas via MCP",
                },
            },
        },
    )
    assert res_sync.status_code == 200, res_sync.text
    assert called["ensure_customer"] == 1
    assert called["create_subscription"] == 0

    # 3. Reconciliação autorizada (apply=True)
    res_rec = client.post(
        "/api/mcp/billing",
        headers=headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_regularize_billing",
                "arguments": {
                    "tenant_id": TENANT_A,
                    "action": "reconcile",
                    "invoice_id": inv_id,
                    "apply": True,
                    "reason": "Reconciliar fatura via MCP",
                },
            },
        },
    )
    assert res_rec.status_code == 200, res_rec.text
    assert called["reconcile"] == 1

    with SessionLocal() as db:
        sub_a = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_A).one()
        sub_b = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_B).one()
        assert sub_a.billing_due_day == 22
        assert sub_a.provider_customer_id == f"cus_mcp_{TENANT_A}"
        # Isolamento Tenant B
        assert sub_b.billing_due_day == 10
        assert sub_b.provider_customer_id is None

        audits_a = db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_A).all()
        assert any(a.action == "MCP_INVOICE_RECONCILED" and str(a.actor).startswith("mcp_admin:ai_agent:") for a in audits_a)
        assert any(str(a.actor).startswith("mcp_admin:ai_agent:") and "Ajuste de dia recorrente" in str(a.reason or "") for a in audits_a)
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_B).count() == 0


def test_mcp_billing_403_boundaries_and_tenant_user_isolation():
    _seed_tenant(TENANT_A, name="Loja Guard A", status="past_due")
    client = TestClient(app, raise_server_exceptions=True)
    ai_headers = _ai_headers()

    # 1. ai_agent recebe 403 em /api/super-admin/* mutações/billing
    blocked_calls = [
        ("POST", "/api/super-admin/billing/mcp", {"method": "tools/list"}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription/lifecycle", {"action": "reactivate", "reason": "Teste bloqueio 403"}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription/preview", {"billingDueDay": 15, "reason": "Teste bloqueio 403"}),
        ("PUT", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription", {"billingDueDay": 15, "reason": "Teste bloqueio 403"}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription/emit-invoice", {"reason": "Teste bloqueio 403"}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/invoices/synthetic/prepare-asaas", {"reason": "Teste bloqueio 403", "external_unpaid_verified": True}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription/sync-asaas", {"reason": "Teste bloqueio 403"}),
        ("POST", f"/api/super-admin/billing/restaurants/{TENANT_A}/subscription/pull-asaas", {"reason": "Teste bloqueio 403"}),
        ("PUT", f"/api/super-admin/billing/restaurants/{TENANT_A}/payer", {"payer_name": "Teste", "reason": "Teste bloqueio 403"}),
        ("GET", "/api/super-admin/operators", None),
    ]
    for method, url, payload in blocked_calls:
        res = client.request(method, url, headers=ai_headers, json=payload)
        assert res.status_code == 403, f"Esperado 403 em {method} {url}, veio {res.status_code}: {res.text}"

    # 2. ai_agent recebe 403 em emit_invoice mesmo com confirm_impact=True
    res_emit = client.post(
        "/api/mcp/billing",
        headers=ai_headers,
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_regularize_billing",
                "arguments": {
                    "tenant_id": TENANT_A,
                    "action": "emit_invoice",
                    "confirm_impact": True,
                    "reason": "Tentativa indevida de emissão",
                },
            },
        },
    )
    assert res_emit.status_code == 403, res_emit.text

    # 3. Usuário admin de restaurante comum recebe 403 em /api/mcp/billing
    tenant_token = create_access_token(subject="user-1", restaurante_id=TENANT_A, role="admin", token_version=1)
    res_tenant_user = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {tenant_token}"},
        json={"method": "tools/list"},
    )
    assert res_tenant_user.status_code == 403, res_tenant_user.text

    # 4. Sem autenticação -> 401
    res_unauth = client.post("/api/mcp/billing", json={"method": "tools/list"})
    assert res_unauth.status_code == 401, res_unauth.text


def test_billing_status_contract_acceptance_pending_aligns_with_subscription_after_owner_handoff():
    """BUG-D1: pós owner-handoff (billing_mode='subscription' e sem SaaSSubscription ainda),
    /payments/direct-pix/billing-status deve retornar contract_acceptance_pending=True
    alinhado com GET /api/subscription (pendingContractOffer.required=True), mantendo False
    para usuário QA provisório e lojas não-subscription."""
    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            db.add(
                Restaurante(
                    id=TENANT_A,
                    nome="Loja Pos Handoff",
                    plano="pro",
                    billing_mode="subscription",
                    saas_status="active",
                )
            )
            db.flush()
            owner = Usuario(
                restaurante_id=TENANT_A,
                nome="Dono Definitivo",
                email=f"owner{TENANT_A}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
                qa_access_expires_at=None,
            )
            qa_user = Usuario(
                restaurante_id=TENANT_A,
                nome="QA Provisorio",
                email=f"qa{TENANT_A}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
                qa_access_expires_at=now + dt.timedelta(days=1),
            )
            db.add_all([owner, qa_user])
            db.flush()
            owner_id = str(owner.id)
            qa_id = str(qa_user.id)
            db.commit()

        with tenant_session_scope(db, TENANT_B):
            db.add(
                Restaurante(
                    id=TENANT_B,
                    nome="Loja Legado Sem Sub",
                    plano="pocket",
                    billing_mode="legacy",
                    saas_status="active",
                )
            )
            db.flush()
            legacy_owner = Usuario(
                restaurante_id=TENANT_B,
                nome="Dono Legado",
                email=f"legacy{TENANT_B}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(legacy_owner)
            db.flush()
            legacy_owner_id = str(legacy_owner.id)
            db.commit()

    client = TestClient(app)
    owner_tok = create_access_token(subject=owner_id, restaurante_id=TENANT_A, role="admin", token_version=1)
    qa_tok = create_access_token(subject=qa_id, restaurante_id=TENANT_A, role="admin", token_version=1)
    legacy_tok = create_access_token(subject=legacy_owner_id, restaurante_id=TENANT_B, role="admin", token_version=1)

    # 1. Dono definitivo pós owner-handoff (sem SaaSSubscription): ambos sinalizam oferta pendente
    res_status = client.get("/payments/direct-pix/billing-status", headers={"Authorization": f"Bearer {owner_tok}"})
    assert res_status.status_code == 200, res_status.text
    assert res_status.json()["subscription_status"] == "unconfigured"
    assert res_status.json()["contract_acceptance_pending"] is True

    res_sub = client.get("/api/subscription", headers={"Authorization": f"Bearer {owner_tok}"})
    assert res_sub.status_code == 200, res_sub.text
    assert res_sub.json()["pendingContractOffer"]["required"] is True

    # 2. Usuário QA provisório: NÃO exibe banner de aceite
    res_qa = client.get("/payments/direct-pix/billing-status", headers={"Authorization": f"Bearer {qa_tok}"})
    assert res_qa.status_code == 200, res_qa.text
    assert res_qa.json()["contract_acceptance_pending"] is False

    # 3. Loja não-subscription sem SaaSSubscription: continua False
    res_legacy = client.get("/payments/direct-pix/billing-status", headers={"Authorization": f"Bearer {legacy_tok}"})
    assert res_legacy.status_code == 200, res_legacy.text
    assert res_legacy.json()["contract_acceptance_pending"] is False
