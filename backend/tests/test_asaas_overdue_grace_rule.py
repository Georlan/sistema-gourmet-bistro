from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

import pytest

from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from app.saas_billing_models import SaaSSubscription
from app.services.direct_pix_billing import billing_summary
from app.services.saas_asaas import SaasAsaasService, default_saas_asaas_service
from app.services.saas_asaas_billing import reconcile_asaas_payment_event
from app.super_admin_finance_models import SaaSBillingWebhookEvent

TENANT_DEFAULT = 9791
TENANT_CUSTOM_DAYS = 9792
TENANT_EXPLICIT_UNTIL = 9793
TENANT_NO_BLOCK = 9794
ALL_TENANTS = (TENANT_DEFAULT, TENANT_CUSTOM_DAYS, TENANT_EXPLICIT_UNTIL, TENANT_NO_BLOCK)


def _cleanup(db):
    for tid in ALL_TENANTS:
        db.query(SaaSBillingWebhookEvent).filter_by(restaurante_id=tid).delete(synchronize_session=False)
        db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete(synchronize_session=False)
        db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete(synchronize_session=False)
        db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete(synchronize_session=False)
        db.query(Restaurante).filter_by(id=tid).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_grace_test")

    Base.metadata.create_all(bind=engine)
    SaaSSubscription.__table__.create(bind=engine, checkfirst=True)
    DirectPixFeeInvoice.__table__.create(bind=engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingWebhookEvent.__table__.create(bind=engine, checkfirst=True)
    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def _seed(
    tenant_id: int,
    *,
    due_at: dt.datetime,
    grace_days: int = 5,
    grace_until: dt.datetime | None = None,
    delinquency_block_enabled: bool = True,
) -> tuple[str, str]:
    inv_id = str(uuid.uuid4())
    pay_id = f"pay_overdue_{tenant_id}"
    ext_ref = f"KOMA-SAAS-INV-{tenant_id}-{inv_id}"
    with SessionLocal() as db, tenant_session_scope(db, tenant_id):
        db.add(
            Restaurante(
                id=tenant_id,
                nome=f"Loja Grace {tenant_id}",
                plano="pocket",
                billing_mode="subscription",
                saas_status="active",
                account_type="real",
            )
        )
        db.flush()
        db.add(
            SaaSSubscription(
                restaurante_id=tenant_id,
                provider="asaas",
                provider_customer_id=f"cus_{tenant_id}",
                payment_method_type="pix",
                status="active",
                billing_cycle="monthly",
                billing_due_day=due_at.day,
                trial_started_at=due_at - dt.timedelta(days=30),
                trial_ends_at=due_at - dt.timedelta(days=23),
                current_period_end=due_at,
                grace_days=grace_days,
                grace_until=grace_until,
                delinquency_block_enabled=delinquency_block_enabled,
            )
        )
        db.add(
            DirectPixFeeInvoice(
                id=inv_id,
                restaurante_id=tenant_id,
                period=due_at.strftime("%Y-%m"),
                provider="asaas",
                provider_customer_id=f"cus_{tenant_id}",
                provider_payment_id=pay_id,
                external_reference=ext_ref,
                provider_status="PENDING",
                due_at=due_at,
                subscription_due_at=due_at,
                fees=Decimal("0.00"),
                subscription_amount=Decimal("79.90"),
                status="open",
            )
        )
        db.commit()
    return inv_id, pay_id


class _OverdueAsaas(SaasAsaasService):
    def __init__(self, payment: dict):
        super().__init__()
        self.payment = payment

    def is_configured(self):
        return True

    def _ensure_ready(self):
        return None

    def get_payment(self, payment_id: str):
        return dict(self.payment)


def _trigger_overdue(tenant_id: int, inv_id: str, pay_id: str):
    payment = {
        "id": pay_id,
        "customer": f"cus_{tenant_id}",
        "externalReference": f"KOMA-SAAS-INV-{tenant_id}-{inv_id}",
        "status": "OVERDUE",
        "billingType": "PIX",
        "value": 79.90,
        "netValue": 79.11,
    }
    with SessionLocal() as db:
        return reconcile_asaas_payment_event(
            db,
            event_id=f"evt_overdue_{tenant_id}",
            event_type="PAYMENT_OVERDUE",
            payment_payload=payment,
            asaas_service=_OverdueAsaas(payment),
        )


def test_payment_overdue_uses_default_grace_days_when_standard():
    due_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)
    inv_id, pay_id = _seed(TENANT_DEFAULT, due_at=due_at, grace_days=5, delinquency_block_enabled=True)
    res = _trigger_overdue(TENANT_DEFAULT, inv_id, pay_id)
    assert res["reconciled"] is True
    with SessionLocal() as db, tenant_session_scope(db, TENANT_DEFAULT):
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_DEFAULT).one()
        assert sub.status == "past_due"
        assert sub.grace_until.replace(tzinfo=dt.timezone.utc) == (due_at + dt.timedelta(days=5))


def test_payment_overdue_preserves_store_specific_grace_days():
    due_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=7)
    inv_id, pay_id = _seed(TENANT_CUSTOM_DAYS, due_at=due_at, grace_days=15, delinquency_block_enabled=True)
    res = _trigger_overdue(TENANT_CUSTOM_DAYS, inv_id, pay_id)
    assert res["reconciled"] is True
    with SessionLocal() as db, tenant_session_scope(db, TENANT_CUSTOM_DAYS):
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_CUSTOM_DAYS).one()
        assert sub.status == "past_due"
        assert sub.grace_until.replace(tzinfo=dt.timezone.utc) == (due_at + dt.timedelta(days=15))
        assert billing_summary(db, TENANT_CUSTOM_DAYS)["new_sales_allowed"] is True


def test_payment_overdue_does_not_shorten_explicit_grace_until():
    due_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=2)
    explicit_until = due_at + dt.timedelta(days=20)
    inv_id, pay_id = _seed(
        TENANT_EXPLICIT_UNTIL,
        due_at=due_at,
        grace_days=5,
        grace_until=explicit_until,
        delinquency_block_enabled=True,
    )
    res = _trigger_overdue(TENANT_EXPLICIT_UNTIL, inv_id, pay_id)
    assert res["reconciled"] is True
    with SessionLocal() as db, tenant_session_scope(db, TENANT_EXPLICIT_UNTIL):
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_EXPLICIT_UNTIL).one()
        assert sub.grace_until.replace(tzinfo=dt.timezone.utc) == explicit_until


def test_payment_overdue_respects_delinquency_block_disabled():
    due_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=30)
    inv_id, pay_id = _seed(
        TENANT_NO_BLOCK,
        due_at=due_at,
        grace_days=5,
        grace_until=None,
        delinquency_block_enabled=False,
    )
    res = _trigger_overdue(TENANT_NO_BLOCK, inv_id, pay_id)
    assert res["reconciled"] is True
    with SessionLocal() as db, tenant_session_scope(db, TENANT_NO_BLOCK):
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=TENANT_NO_BLOCK).one()
        assert sub.grace_until is None
        assert billing_summary(db, TENANT_NO_BLOCK)["new_sales_allowed"] is True
