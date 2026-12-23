from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text

from app.contract_models import ContractAcceptance, ContractEvidenceBase, ContractInvite, RestaurantContractAcceptance
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.mcp_ops_queries import get_restaurant_billing_and_contract_summary
from app.models import ActivityLog, Categoria, ConfiguracaoRestaurante, DirectPixFeeInvoice, Produto, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.delinquency_policy import evaluate_tenant_access_policy
from app.services.onboarding_trial import ensure_trial_started_after_onboarding
from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
from app.services.saas_asaas_billing import ensure_asaas_invoice_charge, reconcile_asaas_payment_event
from app.services.saas_subscription_admin import (
    get_restaurant_subscription_detail,
    preview_or_apply_subscription_config,
    transition_subscription_lifecycle,
)
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent, SaaSCompanyReceipt

TENANT_INCOMPLETE = 9871
TENANT_OLD_TRIAL = 9872
TENANT_RELEASE = 9873
VALID_CPF = "52998224725"


def _documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
    }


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
    db.query(Produto).filter(Produto.restaurante_id == tid).delete(synchronize_session=False)
    db.query(Categoria).filter(Categoria.restaurante_id == tid).delete(synchronize_session=False)
    db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == tid).delete(synchronize_session=False)
    db.query(ActivityLog).filter(ActivityLog.restaurante_id == tid).delete(synchronize_session=False)
    db.query(Usuario).filter(Usuario.restaurante_id == tid).delete(synchronize_session=False)
    db.query(Restaurante).filter(Restaurante.id == tid).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def _clean_p0_mission(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")
    monkeypatch.setenv("KOMA_SAAS_MANUAL_RELEASE_REQUIRED", "false")
    Base.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    ContractEvidenceBase.metadata.create_all(bind=engine)
    restaurant_trials.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    with SessionLocal() as db:
        for tid in (TENANT_INCOMPLETE, TENANT_OLD_TRIAL, TENANT_RELEASE):
            _cleanup(db, tid)
    yield
    with SessionLocal() as db:
        for tid in (TENANT_INCOMPLETE, TENANT_OLD_TRIAL, TENANT_RELEASE):
            _cleanup(db, tid)


def test_incomplete_setup_waits_then_auto_starts_trial_when_essential_config_completes(monkeypatch):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kwargs: NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_p0_{kwargs['tenant_id']}",
            external_reference=f"KOMA-TENANT-{kwargs['tenant_id']}",
            raw={"id": f"cus_p0_{kwargs['tenant_id']}"},
        ),
    )

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_INCOMPLETE):
            db.add(
                Restaurante(
                    id=TENANT_INCOMPLETE,
                    nome="Loja Incompleta",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                    socials={"whatsapp": "85999991111"},
                    horarios_funcionamento=[{"days": "Seg", "hours": "10:00 - 22:00"}],
                )
            )
            db.flush()
            # Sem tipos_pedido_ativos configurados ainda -> configuração essencial incompleta
            db.add(ConfiguracaoRestaurante(restaurante_id=TENANT_INCOMPLETE, tipos_pedido_ativos=[]))
            cat = Categoria(id="cat-9871", restaurante_id=TENANT_INCOMPLETE, nome="Pizzas")
            db.add(cat)
            db.flush()
            db.add(Produto(id="prod-9871", restaurante_id=TENANT_INCOMPLETE, categoria_id="cat-9871", nome="Calabresa", preco=40.0, ativo=True))
            user = Usuario(
                restaurante_id=TENANT_INCOMPLETE,
                nome="Dono Novo",
                email=f"dono{TENANT_INCOMPLETE}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            db.commit()
            user_id = str(user.id)

    client = TestClient(app)
    token = create_access_token(subject=user_id, restaurante_id=TENANT_INCOMPLETE, role="admin", token_version=1)

    res_accept = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Dono Novo LTDA",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": "Loja Incompleta",
            "representative_name": "Dono Novo",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietário",
            "email": f"dono{TENANT_INCOMPLETE}@koma.test.br",
            "phone": "85999991111",
            "plan": "pocket",
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": _documents(),
        },
    )
    assert res_accept.status_code == 201, res_accept.text
    assert res_accept.json()["trialStarted"] is False
    assert res_accept.json()["releasePendingReason"] == "configuration_incomplete"

    # Agora conclui a configuração essencial -> trial de 7 dias inicia automaticamente
    res_ops = client.put(
        "/api/onboarding/operations",
        headers={"Authorization": f"Bearer {token}"},
        json={"order_types": ["retirada", "delivery"]},
    )
    assert res_ops.status_code == 200, res_ops.text

    with SessionLocal() as db:
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_INCOMPLETE).one()
        assert sub.status == "trialing"
        assert sub.trial_started_at is not None
        assert sub.trial_ends_at is not None


def test_old_restaurant_never_restarts_trial_and_shows_regularization():
    now = dt.datetime.now(dt.timezone.utc)
    old_start = now - dt.timedelta(days=20)
    old_end = now - dt.timedelta(days=13)

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_OLD_TRIAL):
            db.add(Restaurante(id=TENANT_OLD_TRIAL, nome="Restaurante Antigo", plano="pocket", billing_mode="subscription", saas_status="active"))
            db.flush()
            user = Usuario(
                restaurante_id=TENANT_OLD_TRIAL,
                nome="Dono Antigo",
                email=f"antigo{TENANT_OLD_TRIAL}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            db.execute(
                restaurant_trials.insert().values(
                    restaurante_id=TENANT_OLD_TRIAL,
                    trial_started_at=old_start,
                    trial_ends_at=old_end,
                    trial_status="active",
                    created_at=old_start,
                    updated_at=old_end,
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_OLD_TRIAL,
                    provider="asaas",
                    payment_method_type="pix",
                    status="onboarding",
                    billing_cycle="monthly",
                )
            )
            db.commit()
            user_id = str(user.id)

            res = ensure_trial_started_after_onboarding(db, restaurante_id=TENANT_OLD_TRIAL, actor="test")
            assert res is not None
            assert res["status"] == "past_due"
            db.commit()

    client = TestClient(app)
    token = create_access_token(subject=user_id, restaurante_id=TENANT_OLD_TRIAL, role="admin", token_version=1)
    res_sub = client.get("/api/subscription", headers={"Authorization": f"Bearer {token}"})
    assert res_sub.status_code == 200
    offer = res_sub.json()["pendingContractOffer"]
    assert offer["required"] is True
    assert offer["trialEnded"] is True


def test_admin_release_banner_expiration_payment_and_mcp_summary():
    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_RELEASE):
            db.add(Restaurante(id=TENANT_RELEASE, nome="Loja Release Banner", plano="pocket", billing_mode="subscription", saas_status="active"))
            db.flush()
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=TENANT_RELEASE,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Release test",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_RELEASE,
                    provider="asaas",
                    payment_method_type="pix",
                    status="past_due",
                    billing_cycle="monthly",
                    trial_started_at=now - dt.timedelta(days=15),
                    trial_ends_at=now - dt.timedelta(days=8),
                    current_period_start=now - dt.timedelta(days=8),
                    current_period_end=now - dt.timedelta(days=6),
                    delinquency_block_enabled=True,
                    payer_name="Loja Release",
                    payer_email=f"rel{TENANT_RELEASE}@koma.test.br",
                )
            )
            db.commit()

            # Restringido inicialmente
            pol_before = evaluate_tenant_access_policy(db, TENANT_RELEASE, now=now)
            assert pol_before["delinquency"]["restricted"] is True

            # Liberação administrativa por 2 dias sem quitar a mensalidade
            transition_subscription_lifecycle(
                db,
                TENANT_RELEASE,
                action="reactivate",
                grace_days=2,
                emit_charge=False,
                actor="superadmin",
                reason="Liberação temporária sem quitação",
                now=now,
            )
            detail = get_restaurant_subscription_detail(db, TENANT_RELEASE, now=now)
            assert detail["adminReleaseBanner"] is not None
            assert "mensalidade continua pendente" in detail["adminReleaseBanner"]
            assert any(st["label"] == "Operação liberada administrativamente" for st in detail["operationalStates"])

            # Expiração da liberação retoma restrição
            pol_expired = evaluate_tenant_access_policy(db, TENANT_RELEASE, now=now + dt.timedelta(days=3))
            assert pol_expired["delinquency"]["restricted"] is True

            # MCP read-only consulta sem PII
            mcp_summary = get_restaurant_billing_and_contract_summary(db, TENANT_RELEASE, now=now)
            assert mcp_summary["tenant_id"] == TENANT_RELEASE
            assert mcp_summary["is_founder"] is True
            assert mcp_summary["coverage"]["pii_included"] is False

    # MCP admin endpoint: founder/superadmin executa em /api/super-admin/billing/mcp; ai_agent recebe 403 lá, mas opera com limites granulares em /api/mcp/billing
    client = TestClient(app)
    super_token = create_access_token(subject="superadmin_test", restaurante_id=0, role="superadmin")
    ai_token = create_access_token(
        subject="superadmin_test",
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_role": "ai_agent"},
    )

    res_list = client.post(
        "/api/super-admin/billing/mcp",
        headers={"Authorization": f"Bearer {super_token}"},
        json={"method": "tools/list"},
    )
    assert res_list.status_code == 200, res_list.text
    tool_names = [t["name"] for t in res_list.json()["result"]["tools"]]
    assert "admin_extend_trial" in tool_names
    assert "admin_grant_operational_release" in tool_names
    assert "admin_adjust_due_date" in tool_names
    assert "admin_regularize_billing" in tool_names

    res_ai_super_denied = client.post(
        "/api/super-admin/billing/mcp",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={"method": "tools/call", "params": {"name": "admin_grant_operational_release", "arguments": {"tenant_id": TENANT_RELEASE, "grace_days": 2, "reason": "Tentativa sem billing:manage"}}},
    )
    assert res_ai_super_denied.status_code == 403

    # ai_agent autenticado em /api/mcp/billing consegue liberar operação (<=7d), prorrogar trial (<=30d) e ajustar vencimento
    res_ai_release = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_RELEASE, "grace_days": 3, "reason": "Liberação delegada via MCP"},
            },
        },
    )
    assert res_ai_release.status_code == 200, res_ai_release.text

    # Limite de dias para ai_agent (grace_days > 7 -> 422) e ação de alto impacto (emit_invoice -> 403)
    res_ai_limit = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_grant_operational_release",
                "arguments": {"tenant_id": TENANT_RELEASE, "grace_days": 15, "reason": "Excede limite de agente"},
            },
        },
    )
    assert res_ai_limit.status_code == 422

    res_ai_high_impact = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_regularize_billing",
                "arguments": {"tenant_id": TENANT_RELEASE, "action": "emit_invoice", "reason": "Emissão financeira alto impacto"},
            },
        },
    )
    assert res_ai_high_impact.status_code == 403

    res_ai_due_preview = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {
                "name": "admin_adjust_due_date",
                "arguments": {"tenant_id": TENANT_RELEASE, "billing_due_day": 15, "apply": False, "reason": "Prévia ajuste vencimento via MCP"},
            },
        },
    )
    assert res_ai_due_preview.status_code == 200, res_ai_due_preview.text

    with SessionLocal() as db:
        audits = db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_RELEASE).all()
        assert any(str(a.actor or "").startswith("mcp_admin:ai_agent:") for a in audits)


def test_founder_annual_discount_and_self_accept_payer_synced_false_on_asaas_error(monkeypatch):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)

    def _fail_asaas(**kwargs):
        raise RuntimeError("Asaas offline")

    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _fail_asaas)

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_INCOMPLETE):
            db.add(Restaurante(id=TENANT_INCOMPLETE, nome="Founder Anual", plano="pocket", billing_mode="subscription", saas_status="active"))
            db.flush()
            user = Usuario(
                restaurante_id=TENANT_INCOMPLETE,
                nome="Dona Founder",
                email=f"founder{TENANT_INCOMPLETE}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=TENANT_INCOMPLETE,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founder anual test",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_INCOMPLETE,
                    provider="asaas",
                    payment_method_type="pix",
                    status="onboarding",
                    billing_cycle="annual",
                )
            )
            db.commit()
            user_id = str(user.id)

    client = TestClient(app)
    token = create_access_token(subject=user_id, restaurante_id=TENANT_INCOMPLETE, role="admin", token_version=1)
    res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Dona Founder LTDA",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": "Founder Anual",
            "representative_name": "Dona Founder",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietária",
            "email": f"founder{TENANT_INCOMPLETE}@koma.test.br",
            "phone": "85999991111",
            "plan": "pocket",
            "billing_cycle": "anual",
            "payment_method_type": "pix",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": _documents(),
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["asaasSyncPending"] is True
    assert body["payerSynced"] is False
    assert body["receipt"]["commercial"]["billingAmount"] == "862.92"
    assert body["receipt"]["commercial"]["annualMonthlyEquivalent"] == "71.91"


def test_contract_offer_status_uses_signup_delivery_status_on_postgresql(monkeypatch):
    from app.routes import super_admin_contracts as sac

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_RELEASE):
            if db.query(Restaurante).filter_by(id=TENANT_RELEASE).one_or_none() is None:
                db.add(Restaurante(id=TENANT_RELEASE, nome="Teste Offer Status"))
                db.flush()
            monkeypatch.setattr(sac, "_is_postgresql_dialect", lambda _db: True)
            orig_execute = db.execute

            def _fake_execute(stmt, *args, **kwargs):
                sql = str(stmt)
                if "koma_internal.signup_delivery_status" in sql:
                    class _FakeResult:
                        def mappings(self):
                            return self

                        def all(self):
                            return [
                                {
                                    "id": f"contract-offer-{TENANT_RELEASE}:abc",
                                    "status": "sent",
                                    "attempts": 1,
                                    "last_error": None,
                                }
                            ]

                    return _FakeResult()
                return orig_execute(stmt, *args, **kwargs)

            monkeypatch.setattr(db, "execute", _fake_execute)
            status_payload = sac._build_contract_offer_status(db, TENANT_RELEASE)
            assert status_payload["restaurantId"] == str(TENANT_RELEASE)
            assert status_payload["history"][0]["id"] == f"contract-offer-{TENANT_RELEASE}:abc"
            assert status_payload["history"][0]["status"] == "sent"


def test_mcp_billing_read_preview_vs_mutation_and_rolling_limits():
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_RELEASE):
            if db.query(Restaurante).filter_by(id=TENANT_RELEASE).one_or_none() is None:
                db.add(Restaurante(id=TENANT_RELEASE, nome="MCP Limits", plano="pocket", billing_mode="subscription"))
                db.flush()
            if db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_RELEASE).one_or_none() is None:
                db.add(SaaSSubscription(restaurante_id=TENANT_RELEASE, status="past_due", provider="asaas", billing_cycle="monthly"))
                db.commit()

    ai_token = create_access_token(
        subject="superadmin_test",
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_role": "ai_agent"},
    )
    client = TestClient(app)

    # 1. Consulta somente leitura do status contratual/financeiro
    res_status = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {"name": "admin_get_billing_status", "arguments": {"tenant_id": TENANT_RELEASE, "reason": "Consulta status via MCP"}},
        },
    )
    assert res_status.status_code == 200, res_status.text
    assert res_status.json()["result"]["structuredContent"]["tenantId"] == TENANT_RELEASE

    # 2. Prévia de regularização (apply=False) não muta e funciona com billing:regularize:preview
    res_preview = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {"name": "admin_regularize_billing", "arguments": {"tenant_id": TENANT_RELEASE, "action": "sync_asaas", "apply": False, "reason": "Prévia sync Asaas"}},
        },
    )
    assert res_preview.status_code == 200, res_preview.text
    assert res_preview.json()["result"]["structuredContent"]["preview"] is True

    # 3. Liberações repetidas acima do teto acumulado de 7 dias em 30 dias são bloqueadas (409)
    res_rel_1 = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {"name": "admin_grant_operational_release", "arguments": {"tenant_id": TENANT_RELEASE, "grace_days": 5, "reason": "Primeira liberação 5d"}},
        },
    )
    assert res_rel_1.status_code == 200, res_rel_1.text
    res_rel_2 = client.post(
        "/api/mcp/billing",
        headers={"Authorization": f"Bearer {ai_token}"},
        json={
            "method": "tools/call",
            "params": {"name": "admin_grant_operational_release", "arguments": {"tenant_id": TENANT_RELEASE, "grace_days": 4, "reason": "Tentativa exceder teto 7d"}},
        },
    )
    assert res_rel_2.status_code == 409, res_rel_2.text
