"""Isolated synthetic confirmation ledger; no charge or customer interaction."""
import datetime as dt
from decimal import Decimal
from uuid import uuid4
import pytest
from app.database import SessionLocal, engine
from app.models import Restaurante, DirectPixFeeInvoice, SuperAdminAuditLog
from app.saas_billing_models import SaaSSubscription
from app.services.saas_cycle_realign import CycleRealignmentConflict


def date(y,m,d):
    return dt.datetime(y,m,d,3,tzinfo=dt.timezone.utc)


@pytest.fixture
def seeded(monkeypatch):
    from types import SimpleNamespace
    from app.services import saas_cycle_realign_persistence as service
    monkeypatch.setattr(service,"resolve_tenant_subscription_price",lambda *a,**k:
        SimpleNamespace(amount=Decimal("79.90"),billing_cycle="monthly",contract_protocol="synthetic-contract",
            plan_code="pocket",source="contract_terms",grant_id=None))
    rid=980000+int(uuid4().hex[:5],16)
    iid=str(uuid4());due=date(2026,12,1);end=date(2027,1,30)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA realinhamento",slug="qa-"+uuid4().hex,plano="pocket",billing_mode="subscription"))
        db.flush()
        db.add(SaaSSubscription(restaurante_id=rid,provider="asaas",payment_method_type="pix",billing_cycle="monthly",
            status="active",trial_started_at=date(2026,11,24),trial_ends_at=due,first_charge_eligible_at=due,
            current_period_start=due,current_period_end=end,billing_due_day=30,grace_days=5))
        db.add(DirectPixFeeInvoice(id=iid,restaurante_id=rid,period="2026-12",provider="asaas",
            provider_status="RECEIVED",subscription_due_at=due,due_at=due,status="paid",
            subscription_amount=Decimal("79.90"),fees=Decimal("0"),paid_at=date(2026,12,16),
            confirmed_at=date(2026,12,16),payment_payload={"asaas_paid_cycle":{"start":due.isoformat(),"end":end.isoformat()}}))
        db.commit()
    return rid,iid


def preview(rid,iid,**kwargs):
    from app.services.saas_cycle_realign_persistence import preview_confirmation
    return preview_confirmation(rid,iid,first_due=date(2026,12,30),now=date(2027,1,2),**kwargs)


def confirm(rid,iid,revision,**kwargs):
    from app.services.saas_cycle_realign_persistence import confirm_realignment
    return confirm_realignment(rid,iid,first_due=date(2026,12,30),revision=revision,
        confirm_explicit=True,actor="qa",reason="Correção aprovada sintética",now=date(2027,1,2),**kwargs)


def test_confirmation_is_durable_and_never_changes_access_or_invoice(seeded):
    from app.saas_billing_models import SaaSCycleRealignment
    rid,iid=seeded
    p=preview(rid,iid)
    assert not p["applied"] and p["grace_deadline"]==date(2027,1,4).isoformat()
    result=confirm(rid,iid,p["revision"])
    assert result["status"]=="approved_pending_integration" and not result["applied"]
    assert confirm(rid,iid,p["revision"])["id"]==result["id"]
    with SessionLocal(restaurante_id=rid) as db:
        row=db.query(SaaSCycleRealignment).filter_by(restaurante_id=rid).one()
        assert row.status=="approved_pending_integration"
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        inv=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).one()
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==date(2027,1,30)
        assert inv.id==iid and inv.status=="paid" and inv.period=="2026-12"
        assert inv.payment_payload["asaas_paid_cycle"]["end"]==date(2027,1,30).isoformat()
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid,action="SAAS_CYCLE_REALIGNMENT_APPROVED").count()==1


def test_drift_and_cross_tenant_block_confirmation(seeded):
    rid,iid=seeded;p=preview(rid,iid)
    with pytest.raises(CycleRealignmentConflict):confirm(rid+999999,iid,p["revision"])
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        sub.grace_days=6;db.commit()
    with pytest.raises(CycleRealignmentConflict):confirm(rid,iid,p["revision"])


def test_verified_notice_extends_transition_only(seeded):
    rid,iid=seeded
    p=preview(rid,iid,notice_at=date(2027,1,2),notice_reference="synthetic-approved-notice")
    assert p["grace_deadline"]==date(2027,1,7).isoformat()
    assert confirm(rid,iid,p["revision"],notice_at=date(2027,1,2),
        notice_reference="synthetic-approved-notice")["applied"] is False
    with pytest.raises(CycleRealignmentConflict):preview(rid,iid,notice_at=date(2027,1,2))


def test_pg_concurrent_confirmation_and_immutable_rls(seeded):
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL locks and RLS")
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    rid,iid=seeded
    revision=preview(rid,iid)["revision"]
    barrier=Barrier(2)
    def approve():
        barrier.wait()
        return confirm(rid,iid,revision)["id"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        ids=list(pool.map(lambda _:approve(),range(2)))
    assert ids[0]==ids[1]
    with SessionLocal(restaurante_id=rid) as db:
        assert db.execute(text("SELECT count(*) FROM saas_cycle_realignments")).scalar()==1
        with pytest.raises(DBAPIError):
            db.execute(text("UPDATE saas_cycle_realignments SET status='active' WHERE id=:id"),{"id":ids[0]})
        db.rollback()
    with SessionLocal(restaurante_id=rid+999999) as db:
        assert db.execute(text("SELECT count(*) FROM saas_cycle_realignments")).scalar()==0


def test_approval_is_immutable_in_orm(seeded):
    from app.saas_billing_models import SaaSCycleRealignment
    rid,iid=seeded
    p=preview(rid,iid)
    result=confirm(rid,iid,p["revision"])
    with SessionLocal(restaurante_id=rid) as db:
        row=db.query(SaaSCycleRealignment).filter_by(id=result["id"]).one()
        row.reason="alteração não autorizada"
        with pytest.raises(PermissionError):db.flush()
        db.rollback()
        row=db.query(SaaSCycleRealignment).filter_by(id=result["id"]).one()
        db.delete(row)
        with pytest.raises(PermissionError):db.flush()
        db.rollback()
