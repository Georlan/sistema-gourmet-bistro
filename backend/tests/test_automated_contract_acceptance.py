from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractInvite, RestaurantContractAcceptance
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import Categoria, ConfiguracaoRestaurante, Produto, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
from app.services.signup_notifications import process_contract_offer_reminders
from app.services.universal_provisioning import restaurant_trials
from app.support_models import SupportSession
from app.signup_models import SignupNotification

TENANT_FOUNDER = 9751
TENANT_PREP = 9752
TENANT_QA_TEST = 9753
VALID_CPF = "52998224725"


def _documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
    }


def _cleanup(db):
    from app.session_models import UserSessionVersion

    for tid in (TENANT_FOUNDER, TENANT_PREP, TENANT_QA_TEST):
        db.query(SignupNotification).filter(
            (SignupNotification.id.like(f"contract-offer-{tid}:%"))
            | (SignupNotification.id.like(f"contract-offer-{tid}-%"))
            | (SignupNotification.id.like(f"qa-owner-{tid}%"))
        ).delete(synchronize_session=False)
        db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == tid).delete(synchronize_session=False)
        db.query(ContractInvite).filter(ContractInvite.restaurante_id == tid).delete(synchronize_session=False)
        db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSBillingSetup).filter(SaaSBillingSetup.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).delete(synchronize_session=False)
        db.execute(restaurant_trials.delete().where(restaurant_trials.c.restaurante_id == tid))
        db.query(Produto).filter(Produto.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Categoria).filter(Categoria.restaurante_id == tid).delete(synchronize_session=False)
        db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == tid).delete(synchronize_session=False)
        db.query(UserSessionVersion).filter(UserSessionVersion.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Usuario).filter(Usuario.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Restaurante).filter(Restaurante.id == tid).delete(synchronize_session=False)
    db.query(ContractAcceptance).filter(
        ContractAcceptance.email.in_(["founder9751@koma.test.br", "prep9752@koma.test.br"])
    ).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")

    Base.metadata.create_all(bind=engine)
    ContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    RestaurantContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    ContractInvite.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingSetup.__table__.create(bind=engine, checkfirst=True)
    SaaSCommercialGrant.__table__.create(bind=engine, checkfirst=True)
    SaaSSubscription.__table__.create(bind=engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    restaurant_trials.create(bind=engine, checkfirst=True)

    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def test_self_accept_preserves_existing_founder_subscription_and_syncs_asaas(monkeypatch):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kwargs: NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_auto_{kwargs['tenant_id']}",
            external_reference=f"KOMA-TENANT-{kwargs['tenant_id']}",
            raw={"id": f"cus_auto_{kwargs['tenant_id']}"},
        ),
    )

    now = dt.datetime.now(dt.timezone.utc)
    trial_start = now - dt.timedelta(days=12)
    trial_end = now - dt.timedelta(days=5)
    next_due = dt.datetime(2026, 12, 30, 3, 0, tzinfo=dt.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_FOUNDER):
            db.add(
                Restaurante(
                    id=TENANT_FOUNDER,
                    nome="Quentinha Simulada",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                    account_type="real",
                    socials={"whatsapp": "85999990001"},
                    horarios_funcionamento=[{"days": "Seg", "hours": "10:00 - 15:00"}],
                )
            )
            db.flush()
            admin_user = Usuario(
                restaurante_id=TENANT_FOUNDER,
                nome="Dona Maria",
                email="founder9751@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            staff_user = Usuario(
                restaurante_id=TENANT_FOUNDER,
                nome="Garcom Joao",
                email="garcom9751@koma.test.br",
                senha_hash="hash",
                cargo="garcom",
                status="ativo",
            )
            qa_user = Usuario(
                restaurante_id=TENANT_FOUNDER,
                nome="QA Temp",
                email="qa+9751@koma.invalid",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
                qa_access_expires_at=now + dt.timedelta(hours=12),
            )
            db.add_all([admin_user, staff_user, qa_user])
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=TENANT_FOUNDER,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin",
                    reason="Founders test",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_FOUNDER,
                    provider="manual_pix",
                    payment_method_type="pix",
                    status="active",
                    billing_cycle="monthly",
                    billing_due_day=30,
                    trial_started_at=trial_start,
                    trial_ends_at=trial_end,
                    first_charge_eligible_at=next_due,
                    current_period_end=next_due,
                    delinquency_block_enabled=False,
                )
            )
            db.add(
                SupportSession(
                    id="auto-contract-support-9751",
                    restaurante_id=TENANT_FOUNDER,
                    operator="superadmin_test",
                    reason="Teste de bloqueio de aceite em Modo Suporte.",
                    duration_minutes=30,
                    token_jti="auto-contract-support-jti-9751",
                    status="active",
                    expires_at=now + dt.timedelta(minutes=30),
                )
            )
            db.commit()
            admin_id = admin_user.id
            staff_id = staff_user.id
            qa_id = qa_user.id

    client = TestClient(app)
    admin_token = create_access_token(subject=str(admin_id), restaurante_id=TENANT_FOUNDER, role="admin", token_version=1)
    staff_token = create_access_token(subject=str(staff_id), restaurante_id=TENANT_FOUNDER, role="garcom", token_version=1)
    qa_token = create_access_token(subject=str(qa_id), restaurante_id=TENANT_FOUNDER, role="admin", token_version=1)
    support_token = create_access_token(
        subject="support:superadmin_test",
        restaurante_id=TENANT_FOUNDER,
        role="admin",
        extra_claims={
            "support_mode": True,
            "support_session_id": "auto-contract-support-9751",
            "jti": "auto-contract-support-jti-9751",
        },
    )

    # 1) GET /api/subscription expõe oferta pendente para admin legítimo
    res_sub = client.get("/api/subscription", headers={"Authorization": f"Bearer {admin_token}"})
    assert res_sub.status_code == 200, res_sub.text
    offer = res_sub.json()["pendingContractOffer"]
    assert offer["required"] is True
    assert offer["isFounder"] is True
    assert offer["expectedAmount"] == "79.90"
    assert offer["billingDueDay"] == 30
    assert offer["canAccept"] is True

    accept_body = {
        "request_id": str(uuid.uuid4()),
        "contracting_party_name": "Dona Maria LTDA",
        "contracting_party_tax_id": VALID_CPF,
        "restaurant_name": "Quentinha Simulada",
        "representative_name": "Dona Maria",
        "representative_tax_id": VALID_CPF,
        "representative_role": "Proprietária",
        "email": "founder9751@koma.test.br",
        "phone": "85999990001",
        "plan": "pocket",
        "billing_cycle": "mensal",
        "payment_method_type": "pix",
        "powers_declared": True,
        "legal_version": LEGAL_VERSION,
        "legal_source_commit": LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
        "documents": _documents(),
    }

    # 2) QA, Modo Suporte e funcionário não podem aceitar
    for bad_token in (qa_token, support_token, staff_token):
        r_forbidden = client.post(
            "/api/contracts/self-accept",
            headers={"Authorization": f"Bearer {bad_token}"},
            json={**accept_body, "request_id": str(uuid.uuid4())},
        )
        assert r_forbidden.status_code == 403, r_forbidden.text

    # 3) Admin aceita pelo painel sem link; preserva Founders/trial/vencimento/bloqueio e vincula Asaas
    res_ok = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json=accept_body,
    )
    assert res_ok.status_code == 201, res_ok.text
    data = res_ok.json()
    assert data["providerCustomerId"] == f"cus_auto_{TENANT_FOUNDER}"
    assert data["asaasSyncPending"] is False
    assert data["receipt"]["commercial"]["fixedMonthlyPrice"] == "79.90"

    with SessionLocal() as db:
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_FOUNDER).one()
        assert sub.provider == "asaas"
        assert sub.provider_customer_id == f"cus_auto_{TENANT_FOUNDER}"
        assert sub.billing_due_day == 30
        assert sub.delinquency_block_enabled is False
        assert sub.status == "active"
        assert sub.trial_started_at is not None


def test_auto_email_reminders_and_asaas_failure_recovery(monkeypatch):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)

    def _fail_asaas(**kwargs):
        raise RuntimeError("Asaas timeout")

    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _fail_asaas)

    client = TestClient(app)
    super_token = create_access_token(subject="superadmin_test", restaurante_id=0, role="superadmin")
    super_headers = {"Authorization": f"Bearer {super_token}"}

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_PREP):
            db.add(
                Restaurante(
                    id=TENANT_PREP,
                    nome="Loja Preparada Email",
                    plano="pro",
                    billing_mode="subscription",
                    saas_status="active",
                    account_type="real",
                    socials={"whatsapp": "85988887777"},
                    horarios_funcionamento=[{"days": "Seg", "hours": "18:00 - 23:00"}],
                )
            )
            db.flush()
            db.add(ConfiguracaoRestaurante(restaurante_id=TENANT_PREP, tipos_pedido_ativos=["retirada"]))
            cat = Categoria(id="cat-9752", restaurante_id=TENANT_PREP, nome="Lanches")
            db.add(cat)
            db.flush()
            db.add(Produto(id="prod-9752", restaurante_id=TENANT_PREP, categoria_id="cat-9752", nome="X-Test", preco=20.0, ativo=True))
            u = Usuario(
                restaurante_id=TENANT_PREP,
                nome="Carlos Dono",
                email="prep9752@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(u)
            db.add(
                SaaSSubscription(
                    restaurante_id=TENANT_PREP,
                    provider="asaas",
                    payment_method_type="pix",
                    status="onboarding",
                    billing_cycle="monthly",
                    payer_name="Carlos Dono",
                    payer_email="prep9752@koma.test.br",
                )
            )
            db.commit()
            user_id = u.id

    # 1) Super Admin envia oferta por e-mail; reenvio e lembrete 24h respeitam idempotência
    res_send = client.post(
        f"/api/super-admin/contracts/offer/{TENANT_PREP}/send",
        headers=super_headers,
        json={"reason": "Enviar oferta inicial para loja real"},
    )
    assert res_send.status_code == 200, res_send.text
    assert res_send.json()["offerStatus"] == "invite_queued"

    with SessionLocal() as db:
        n = db.query(SignupNotification).filter(
            (SignupNotification.id.like(f"contract-offer-{TENANT_PREP}:%"))
            | (SignupNotification.id.like(f"contract-offer-{TENANT_PREP}-%"))
        ).first()
        assert n is not None
        n.status = "sent"
        n.next_attempt_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=26)
        db.commit()
        rem = process_contract_offer_reminders(db)
        assert rem["queued24h"] == 1
        assert rem["queued72h"] == 0

    # 2) Aceite com Asaas indisponível preserva o contrato e marca asaas_sync_pending
    user_token = create_access_token(subject=str(user_id), restaurante_id=TENANT_PREP, role="admin", token_version=1)
    res_accept = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {user_token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Carlos Dono",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": "Loja Preparada Email",
            "representative_name": "Carlos Dono",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietário",
            "email": "prep9752@koma.test.br",
            "phone": "85988887777",
            "plan": "pro",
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
    assert res_accept.json()["asaasSyncPending"] is True

    res_status = client.get(f"/api/super-admin/contracts/offer-status/{TENANT_PREP}", headers=super_headers)
    assert res_status.status_code == 200
    assert res_status.json()["offerStatus"] == "accepted"
    assert res_status.json()["asaasSyncStatus"] == "asaas_sync_pending"

    # 3) Recuperação Asaas posterior vincula cliente
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kwargs: NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_rec_{kwargs['tenant_id']}",
            external_reference=f"KOMA-TENANT-{kwargs['tenant_id']}",
            raw={"id": f"cus_rec_{kwargs['tenant_id']}"},
        ),
    )
    res_sync = client.post(
        f"/api/super-admin/billing/restaurants/{TENANT_PREP}/subscription/sync-asaas",
        headers=super_headers,
        json={"reason": "Recuperar cliente Asaas pendente"},
    )
    assert res_sync.status_code == 200, res_sync.text
    res_status_after = client.get(f"/api/super-admin/contracts/offer-status/{TENANT_PREP}", headers=super_headers)
    assert res_status_after.json()["asaasSyncStatus"] == "asaas_customer_linked"
    assert res_status_after.json()["providerCustomerId"] == f"cus_rec_{TENANT_PREP}"
