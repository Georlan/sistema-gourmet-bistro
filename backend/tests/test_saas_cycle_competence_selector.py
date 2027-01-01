"""Canonical selector with a synthetic, explicitly activated adjustment fixture."""
from decimal import Decimal
import datetime as dt
import pytest
from app.database import SessionLocal
from app.models import DirectPixFeeInvoice
from app.services.direct_pix_billing import ensure_subscription_invoice
from test_saas_cycle_realign_persistence import seeded, preview, confirm, date


def test_pending_approval_does_not_change_existing_selector(seeded):
    from app.services.saas_cycle_competence import subscription_competence
    rid,iid=seeded
    p=preview(rid,iid)
    confirm(rid,iid,p["revision"])
    with SessionLocal(restaurante_id=rid) as db:
        assert subscription_competence(db,rid,date(2026,12,30))=="2026-12"


@pytest.fixture
def activated(seeded):
    from app.database import engine
    from app.saas_billing_models import SaaSCycleRealignmentActivation
    rid,iid=seeded
    p=preview(rid,iid,notice_at=date(2027,1,2),notice_reference="synthetic-proof")
    approval=confirm(rid,iid,p["revision"],notice_at=date(2027,1,2),notice_reference="synthetic-proof")
    values=dict(restaurante_id=rid,approval_id=approval["id"],effective_due_at=date(2026,12,30),
        notice_at=date(2027,1,2),notice_reference="synthetic-proof",transition_grace_until=date(2027,1,7),
        activated_at=date(2027,1,2),activated_by="qa")
    if engine.dialect.name=="postgresql":
        import os
        from sqlalchemy import create_engine
        from sqlalchemy.engine import make_url
        from sqlalchemy.exc import DBAPIError
        url=make_url(os.environ["REALIGNMENT_PG_BOOTSTRAP_TEST_URL"])
        assert url.host in {"127.0.0.1","localhost"} and url.database=="koma_cycle_realign_test"
        assert engine.url.host==url.host and engine.url.port==url.port and engine.url.database==url.database
        with SessionLocal(restaurante_id=rid) as db:
            with pytest.raises(DBAPIError):
                db.add(SaaSCycleRealignmentActivation(**values));db.flush()
            db.rollback()
        bootstrap=create_engine(url)
        try:
            with bootstrap.begin() as conn:
                conn.execute(SaaSCycleRealignmentActivation.__table__.insert().values(**values))
        finally:
            bootstrap.dispose()
    else:
        with SessionLocal(restaurante_id=rid) as db:
            db.add(SaaSCycleRealignmentActivation(**values));db.commit()
    return rid,iid


def test_active_mapping_selects_next_service_competence_without_overwriting_paid_invoice(activated):
    from app.services.saas_cycle_competence import subscription_competence
    rid,iid=activated
    with SessionLocal(restaurante_id=rid) as db:
        assert subscription_competence(db,rid,date(2026,12,1))=="2026-12"
        assert subscription_competence(db,rid,date(2026,12,30))=="2027-01"
        assert subscription_competence(db,rid,date(2027,1,30))=="2027-02"
        assert subscription_competence(db,rid,date(2027,2,28))=="2027-03"
        next_invoice=ensure_subscription_invoice(db,restaurant_id=rid,
            due_at=date(2026,12,30),amount=Decimal("79.90"))
        assert next_invoice.period=="2027-01" and next_invoice.id!=iid
        assert ensure_subscription_invoice(db,restaurant_id=rid,due_at=date(2026,12,30),
            amount=Decimal("79.90")).id==next_invoice.id
        original=db.query(DirectPixFeeInvoice).filter_by(id=iid).one()
        assert original.status=="paid" and original.period=="2026-12" and original.payment_payload["asaas_paid_cycle"]["end"]==date(2027,1,30).isoformat()


def test_worker_dry_run_uses_service_competence_and_refund_maps_original_cycle(activated,monkeypatch):
    from types import SimpleNamespace
    from app.saas_billing_models import SaaSSubscription
    from app.models import Restaurante
    from app.services import saas_asaas_billing as service
    from app.services.direct_pix_billing import close_month
    rid,iid=activated
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        sub.current_period_end=date(2026,12,30);db.flush()
        inv=db.query(DirectPixFeeInvoice).filter_by(id=iid).one()
        assert service._refund_access_window(inv,sub,db=db)==(date(2026,12,1),date(2026,12,30))
        # Verify worker uses the same selector with no provider, not just a helper.
        meta={"dueAt":date(2026,12,30),"resolvedPrice":SimpleNamespace(amount=Decimal("79.90"),
            plan_label="QA",is_founder=False),"restaurant":db.query(Restaurante).filter_by(id=rid).one(),"method":"pix"}
        monkeypatch.setattr(service,"is_subscription_eligible_for_auto_billing",lambda *a,**k:(True,"eligible",meta))
        monkeypatch.setattr(service,"_resolve_auto_billing_payer",lambda *a,**k:("qa@example.test","qa","synthetic"))
        result=service.process_auto_billing_for_tenant(db,rid,now=date(2027,1,2),dry_run=True)
        assert result["action"]=="would_emit" and result["period"]=="2027-01"
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==1
        with pytest.raises(ValueError):close_month(db,restaurant_id=rid,period="2026-12")


def test_no_provider_emission_for_realigned_candidate(activated):
    from fastapi import HTTPException
    from app.services.saas_asaas_billing import ensure_asaas_invoice_charge
    rid,_=activated
    with SessionLocal(restaurante_id=rid) as db:
        with pytest.raises(HTTPException) as exc:
            ensure_asaas_invoice_charge(db,restaurant_id=rid,payer_email="qa@example.test",
                asaas_service=object())  # not even a provider client
        assert exc.value.status_code==409 and "autorização" in exc.value.detail
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==1
