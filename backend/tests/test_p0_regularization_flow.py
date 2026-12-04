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
