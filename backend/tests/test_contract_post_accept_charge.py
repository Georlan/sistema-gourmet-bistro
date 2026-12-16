from __future__ import annotations

import datetime as dt
import json
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractInvite, RestaurantContractAcceptance
from app.crypt import decrypt_field
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import (
    Categoria,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    Produto,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.direct_pix_billing import billing_summary
from app.services.saas_asaas import (
    NormalizedProviderCustomer,
    SaasAsaasError,
    default_saas_asaas_service,
)
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import SaaSBillingWebhookEvent

TENANT_SELF_OVERDUE = 9761
TENANT_INVITE_OVERDUE = 9762
TENANT_FUTURE_DUE = 9763
TENANT_PROVIDER_FAIL = 9764
ALL_TENANTS = (TENANT_SELF_OVERDUE, TENANT_INVITE_OVERDUE, TENANT_FUTURE_DUE, TENANT_PROVIDER_FAIL)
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

    emails = [f"owner{tid}@koma.test.br" for tid in ALL_TENANTS]
    for tid in ALL_TENANTS:
        db.query(SaaSBillingWebhookEvent).filter_by(restaurante_id=tid).delete(synchronize_session=False)
        db.query(SignupNotification).filter(
            (SignupNotification.id.like(f"contract-offer-{tid}:%"))
            | (SignupNotification.id.like(f"contract-offer-{tid}-%"))
            | (SignupNotification.id.like(f"qa-owner-{tid}%"))
        ).delete(synchronize_session=False)
        db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tid).delete(synchronize_session=False)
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
    db.query(ContractAcceptance).filter(ContractAcceptance.email.in_(emails)).delete(synchronize_session=False)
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
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", ",".join(str(t) for t in ALL_TENANTS))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test_key_9761")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test_post_accept_9761")

    Base.metadata.create_all(bind=engine)
    ContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    RestaurantContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    ContractInvite.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingSetup.__table__.create(bind=engine, checkfirst=True)
    SaaSCommercialGrant.__table__.create(bind=engine, checkfirst=True)
    SaaSSubscription.__table__.create(bind=engine, checkfirst=True)
    DirectPixFeeInvoice.__table__.create(bind=engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingWebhookEvent.__table__.create(bind=engine, checkfirst=True)
    restaurant_trials.create(bind=engine, checkfirst=True)

    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def _seed_tenant(
    *,
    tenant_id: int,
    trial_started_at: dt.datetime,
    trial_ends_at: dt.datetime,
    due_at: dt.datetime,
    grace_days: int = 15,
    delinquency_block_enabled: bool = False,
    founder: bool = True,
    provider: str = "manual_pix",
) -> int:
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            db.add(
                Restaurante(
                    id=tenant_id,
                    nome=f"Loja Post Accept {tenant_id}",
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
                restaurante_id=tenant_id,
                nome=f"Dona {tenant_id}",
                email=f"owner{tenant_id}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(admin_user)
            if founder:
                db.add(
                    SaaSCommercialGrant(
                        restaurante_id=tenant_id,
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
                    restaurante_id=tenant_id,
                    provider=provider,
                    payment_method_type="pix",
                    status="active",
                    billing_cycle="monthly",
                    billing_due_day=due_at.day,
                    trial_started_at=trial_started_at,
                    trial_ends_at=trial_ends_at,
                    first_charge_eligible_at=due_at,
                    current_period_end=due_at,
                    grace_days=grace_days,
                    delinquency_block_enabled=delinquency_block_enabled,
                )
            )
            db.commit()
            return admin_user.id


def _patch_asaas_ok(monkeypatch, created_calls: list[dict]):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kwargs: NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_post_{kwargs['tenant_id']}",
            external_reference=f"KOMA-TENANT-{kwargs['tenant_id']}",
            raw={"id": f"cus_post_{kwargs['tenant_id']}"},
        ),
    )
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", lambda ref: None)

    def _create_payment(**kwargs):
        created_calls.append(kwargs)
        return {
            "id": f"pay_post_{len(created_calls)}",
            "customer": kwargs["customer_id"],
            "externalReference": kwargs["external_reference"],
            "status": "PENDING",
            "billingType": kwargs["billing_type"],
            "value": float(kwargs["value"]),
            "netValue": float(kwargs["value"]) - 0.79,
            "invoiceUrl": f"https://www.asaas.com/i/post_{len(created_calls)}",
        }

    monkeypatch.setattr(default_saas_asaas_service, "create_payment", _create_payment)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "get_pix_qr_code",
        lambda payment_id: {
            "encodedImage": "iVBORw0KGgo=",
            "payload": f"000201PIX_{payment_id}",
            "expirationDate": "2026-12-30 23:59:59",
        },
    )


def _accept_payload(tenant_id: int, *, token: str | None = None) -> dict:
    payload = {
        "request_id": str(uuid.uuid4()),
        "contracting_party_name": f"Empresa {tenant_id} LTDA",
        "contracting_party_tax_id": VALID_CPF,
        "restaurant_name": f"Loja Post Accept {tenant_id}",
        "representative_name": f"Dona {tenant_id}",
        "representative_tax_id": VALID_CPF,
        "representative_role": "Proprietária",
        "email": f"owner{tenant_id}@koma.test.br",
        "phone": "85999990001",
        "powers_declared": True,
        "legal_version": LEGAL_VERSION,
        "legal_source_commit": LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
        "documents": _documents(),
    }
    if token is not None:
        payload["token"] = token
    else:
        payload.update(
            {
                "plan": "pocket",
                "billing_cycle": "mensal",
                "payment_method_type": "pix",
            }
        )
    return payload


def _assert_legal_receipt_remains_frozen_after_charge(body):
    receipt = body["receipt"]
    assert receipt["provider"]["taxIdKind"] == "cpf"
    assert receipt["provider"]["taxId"] == VALID_CPF
    assert receipt["commercial"]["billingAmount"] == "79.90"
    with SessionLocal() as db:
        acceptance = db.query(ContractAcceptance).filter_by(protocol=body["protocol"]).one()
        stored = json.loads(decrypt_field(acceptance.receipt_snapshot_encrypted))
        for key in ("provider", "commercial", "documents"):
            assert stored[key] == receipt[key]
        assert acceptance.terms_hash == receipt["documents"]["terms"]["hash"]


def test_self_accept_emits_overdue_charge_immediately_without_blocking(monkeypatch):
    created_calls: list[dict] = []
    _patch_asaas_ok(monkeypatch, created_calls)

    trial_start = dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc)
    trial_end = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    due_at = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    admin_id = _seed_tenant(
        tenant_id=TENANT_SELF_OVERDUE,
        trial_started_at=trial_start,
        trial_ends_at=trial_end,
        due_at=due_at,
        grace_days=15,
        delinquency_block_enabled=False,
    )

    client = TestClient(app)
    admin_token = create_access_token(
        subject=str(admin_id),
        restaurante_id=TENANT_SELF_OVERDUE,
        role="admin",
        token_version=1,
    )

    auth = {"Authorization": f"Bearer {admin_token}"}
    before = client.get("/api/subscription", headers=auth)
    assert before.status_code == 200, before.text
    assert before.json()["contractAccepted"] is False

    res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json=_accept_payload(TENANT_SELF_OVERDUE),
    )
    fresh = client.get("/api/subscription", headers=auth)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["contractAccepted"] is True
    assert fresh.json()["pendingContractOffer"] is None

    assert res.status_code == 201, res.text
    body = res.json()
    assert body["autoCharge"]["action"] == "emitted"
    assert body["autoCharge"]["period"] == "2026-11"
    assert body["autoCharge"]["paymentId"] == "pay_post_1"
    _assert_legal_receipt_remains_frozen_after_charge(body)
    assert len(created_calls) == 1
    assert Decimal(str(created_calls[0]["value"])) == Decimal("79.90")

    with SessionLocal() as db:
        inv = (
            db.query(DirectPixFeeInvoice)
            .filter(
                DirectPixFeeInvoice.restaurante_id == TENANT_SELF_OVERDUE,
                DirectPixFeeInvoice.period == "2026-11",
            )
            .one()
        )
        assert inv.provider == "asaas"
        assert inv.provider_payment_id == "pay_post_1"
        assert inv.subscription_amount == Decimal("79.90")
        assert inv.due_at.replace(tzinfo=dt.timezone.utc) == due_at

        summary = billing_summary(
            db,
            TENANT_SELF_OVERDUE,
            now=dt.datetime(2026, 12, 7, 4, 0, tzinfo=dt.timezone.utc),
        )
        assert summary["status"] == "overdue"
        assert summary["new_sales_allowed"] is True
        assert summary["open_total"] == "79.90"
        assert summary["delinquency_block_enabled"] is False


def test_invite_accept_emits_overdue_charge_immediately_without_blocking(monkeypatch):
    created_calls: list[dict] = []
    _patch_asaas_ok(monkeypatch, created_calls)

    trial_start = dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc)
    trial_end = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    due_at = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    _seed_tenant(
        tenant_id=TENANT_INVITE_OVERDUE,
        trial_started_at=trial_start,
        trial_ends_at=trial_end,
        due_at=due_at,
        grace_days=15,
        delinquency_block_enabled=False,
    )

    client = TestClient(app)
    superadmin_token = create_access_token(subject="superadmin_test", restaurante_id=0, role="superadmin")
    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers={"Authorization": f"Bearer {superadmin_token}"},
        json={
            "restaurant_id": TENANT_INVITE_OVERDUE,
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "expires_hours": 48,
        },
    )
    assert res_invite.status_code == 201, res_invite.text
    token = res_invite.json()["token"]

    res_accept = client.post(
        "/api/contracts/invite/accept",
        json=_accept_payload(TENANT_INVITE_OVERDUE, token=token),
    )
    assert res_accept.status_code == 201, res_accept.text
    body = res_accept.json()
    assert body["autoCharge"]["action"] == "emitted"
    assert body["autoCharge"]["period"] == "2026-11"
    assert body["autoCharge"]["paymentId"] == "pay_post_1"
    _assert_legal_receipt_remains_frozen_after_charge(body)
    assert len(created_calls) == 1

    with SessionLocal() as db:
        summary = billing_summary(
            db,
            TENANT_INVITE_OVERDUE,
            now=dt.datetime(2026, 12, 7, 4, 0, tzinfo=dt.timezone.utc),
        )
        assert summary["status"] == "overdue"
        assert summary["new_sales_allowed"] is True
        assert summary["open_total"] == "79.90"


def test_self_accept_skips_auto_charge_when_due_date_is_in_future(monkeypatch):
    created_calls: list[dict] = []
    _patch_asaas_ok(monkeypatch, created_calls)

    now = dt.datetime.now(dt.timezone.utc)
    future_due = now + dt.timedelta(days=20)
    admin_id = _seed_tenant(
        tenant_id=TENANT_FUTURE_DUE,
        trial_started_at=now - dt.timedelta(days=10),
        trial_ends_at=now - dt.timedelta(days=3),
        due_at=future_due,
        grace_days=5,
        delinquency_block_enabled=True,
    )

    client = TestClient(app)
    admin_token = create_access_token(
        subject=str(admin_id),
        restaurante_id=TENANT_FUTURE_DUE,
        role="admin",
        token_version=1,
    )

    res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json=_accept_payload(TENANT_FUTURE_DUE),
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["autoCharge"]["action"] == "skipped"
    assert len(created_calls) == 0

    with SessionLocal() as db:
        invoices = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=TENANT_FUTURE_DUE).all()
        assert invoices == []


def test_self_accept_succeeds_and_logs_audit_when_post_accept_charge_fails(monkeypatch):
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kwargs: NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_fail_{kwargs['tenant_id']}",
            external_reference=f"KOMA-TENANT-{kwargs['tenant_id']}",
            raw={"id": f"cus_fail_{kwargs['tenant_id']}"},
        ),
    )
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", lambda ref: None)

    def _boom(**kwargs):
        raise SaasAsaasError("Asaas indisponível temporariamente", status_code=503)

    monkeypatch.setattr(default_saas_asaas_service, "create_payment", _boom)

    trial_start = dt.datetime(2026, 11, 24, 3, 0, tzinfo=dt.timezone.utc)
    trial_end = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    due_at = dt.datetime(2026, 11, 30, 3, 0, tzinfo=dt.timezone.utc)
    admin_id = _seed_tenant(
        tenant_id=TENANT_PROVIDER_FAIL,
        trial_started_at=trial_start,
        trial_ends_at=trial_end,
        due_at=due_at,
        grace_days=15,
        delinquency_block_enabled=False,
    )

    client = TestClient(app)
    admin_token = create_access_token(
        subject=str(admin_id),
        restaurante_id=TENANT_PROVIDER_FAIL,
        role="admin",
        token_version=1,
    )

    res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json=_accept_payload(TENANT_PROVIDER_FAIL),
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["autoCharge"] == {"action": "deferred", "reason": "provider_error"}
    _assert_legal_receipt_remains_frozen_after_charge(body)

    with SessionLocal() as db:
        link = db.query(RestaurantContractAcceptance).filter_by(restaurante_id=TENANT_PROVIDER_FAIL).one()
        assert link.acceptance_id is not None
        audit = (
            db.query(SuperAdminAuditLog)
            .filter(
                SuperAdminAuditLog.restaurante_id == TENANT_PROVIDER_FAIL,
                SuperAdminAuditLog.action == "SAAS_AUTO_BILLING_POST_ACCEPT_FAILED",
            )
            .first()
        )
        assert audit is not None



@pytest.mark.parametrize("scenario", ["replaceable", "qr", "external_payment", "missing_review"])
def test_prepare_legacy_manual_invoice_for_post_accept_asaas(monkeypatch, scenario):
    from fastapi import HTTPException
    from app.services import saas_subscription_admin

    created_calls: list[dict] = []
    _patch_asaas_ok(monkeypatch, created_calls)
    tenant_id = TENANT_SELF_OVERDUE
    due_at = dt.datetime(2026, 11, 30, 3, tzinfo=dt.timezone.utc)
    admin_id = _seed_tenant(
        tenant_id=tenant_id, trial_started_at=due_at-dt.timedelta(days=7),
        trial_ends_at=due_at, due_at=due_at, delinquency_block_enabled=True,
    )
    invoice_id = str(uuid.uuid4())
    reference = f"manual-{invoice_id}"
    with SessionLocal() as db, tenant_session_scope(db, tenant_id):
        subscription = db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one()
        subscription.status = "past_due"
        subscription.grace_until = due_at
        subscription.delinquency_block_after_at = due_at
        db.add(DirectPixFeeInvoice(
            id=invoice_id, restaurante_id=tenant_id, period="2026-11",
            subscription_due_at=due_at, due_at=due_at, status="open", provider="manual_pix",
            provider_payment_id=reference, fees=Decimal("0"), subscription_amount=Decimal("79.90"),
            payment_payload={
                "provider": "manual_pix", "status": "pending", "paymentId": reference,
                "invoiceId": invoice_id, "qrCode": "real-pix" if scenario == "qr" else None,
                "qrCodeBase64": "", "ticketUrl": None,
                **({"externalPaymentReference": "observed-transaction"} if scenario == "external_payment" else {}),
            },
        ))
        db.commit()
        kwargs = dict(
            actor="synthetic:operator", reason="Conferido sem pagamento no extrato de teste",
            external_unpaid_verified=scenario != "missing_review",
        )
        if scenario != "replaceable":
            with pytest.raises(HTTPException) as exc:
                saas_subscription_admin.prepare_manual_invoice_for_asaas(db, tenant_id, invoice_id, **kwargs)
            assert exc.value.status_code in {409, 422}
            assert db.get(DirectPixFeeInvoice, invoice_id).provider_payment_id == reference
            assert not created_calls
            return
        result = saas_subscription_admin.prepare_manual_invoice_for_asaas(db, tenant_id, invoice_id, **kwargs)
        assert result["prepared"]
        assert saas_subscription_admin.prepare_manual_invoice_for_asaas(db, tenant_id, invoice_id, **kwargs)["alreadyPrepared"]
        assert not created_calls
        assert db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one().provider == "manual_pix"
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=tenant_id, action="SUPERADMIN_PREPARE_MANUAL_ASAAS").count() == 1

    token = create_access_token(subject=str(admin_id), restaurante_id=tenant_id, role="admin", token_version=1)
    res = TestClient(app).post(
        "/api/contracts/self-accept", headers={"Authorization": f"Bearer {token}"},
        json=_accept_payload(tenant_id),
    )
    assert res.status_code == 201, res.text
    assert res.json()["autoCharge"]["action"] == "emitted"
    assert len(created_calls) == 1
    with SessionLocal() as db, tenant_session_scope(db, tenant_id):
        invoice = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tenant_id).one()
        assert invoice.id == invoice_id
        assert invoice.provider == "asaas"
        assert invoice.previous_payment_ids == [reference]
        assert invoice.subscription_amount == Decimal("79.90")
        assert invoice.status == "open"
        assert billing_summary(db, tenant_id)["new_sales_allowed"] is False
        payment = {
            "id": invoice.provider_payment_id,
            "customer": invoice.provider_customer_id,
            "externalReference": invoice.external_reference,
            "status": "RECEIVED",
            "billingType": "PIX",
            "value": 79.90,
            "netValue": 79.11,
            "paymentDate": dt.datetime.now(dt.timezone.utc).date().isoformat(),
        }
        monkeypatch.setattr(default_saas_asaas_service, "get_payment", lambda payment_id: payment)
        from app.services.saas_asaas_billing import reconcile_asaas_payment_event

        first = reconcile_asaas_payment_event(
            db, event_id=f"payment-event-{invoice_id}", event_type="PAYMENT_RECEIVED",
            payment_payload=payment,
        )
        assert first["reconciled"] is True, first
        replay = reconcile_asaas_payment_event(
            db, event_id=f"payment-event-{invoice_id}", event_type="PAYMENT_RECEIVED",
            payment_payload=payment,
        )
        assert replay["duplicate"] is True
        assert billing_summary(db, tenant_id)["new_sales_allowed"] is True
