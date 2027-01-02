"""Activation/release boundaries; strictly synthetic tenant and in-app ACK."""
import datetime as dt
import pytest
from decimal import Decimal
from app.database import SessionLocal
from app.models import Usuario, DirectPixFeeInvoice
from app.saas_billing_models import SaaSSubscription
from app.services.saas_cycle_realign import CycleRealignmentConflict
from test_saas_cycle_realign_persistence import seeded, preview, confirm, date


def approve_with_actor(seeded):
    rid,iid=seeded
    with SessionLocal(restaurante_id=rid) as db:
        actor=f"qa-admin-{rid}"
        db.add(Usuario(id=actor,restaurante_id=rid,nome="QA",email=f"qa-{rid}@example.test",
            cargo="admin",status="ativo"));db.commit()
    p=preview(rid,iid)
    approval=confirm(rid,iid,p["revision"])
    return rid,iid,approval["id"],actor


def test_activation_requires_acknowledged_notice_and_keeps_paid_invoice(seeded):
    from app.services.saas_cycle_realign_activation import (
        preview_notice, acknowledge_notice, activate_realignment, preview_activation,
    )
    from app.services.direct_pix_billing import billing_summary
    rid,iid,approval_id,actor=approve_with_actor(seeded)
    with pytest.raises(CycleRealignmentConflict):preview_activation(rid,approval_id,now=date(2027,1,2))
    notice=preview_notice(rid,approval_id,now=date(2027,1,2))
    with pytest.raises(CycleRealignmentConflict):
        acknowledge_notice(rid,approval_id,user_id="not-admin",revision=notice["revision"],
            confirm_seen=True,now=date(2027,1,2))
    ack=acknowledge_notice(rid,approval_id,user_id=actor,revision=notice["revision"],
        confirm_seen=True,now=date(2027,1,2))
    assert ack["seen_at"]==date(2027,1,2).isoformat()
    plan=preview_activation(rid,approval_id,now=date(2027,1,2))
    assert plan["grace_deadline"]==date(2027,1,7).isoformat()
    applied=activate_realignment(rid,approval_id,revision=plan["revision"],
        confirm_explicit=True,actor="qa",reason="Ativação sintética autorizada",now=date(2027,1,2))
    assert applied["applied"] is True and not applied["emission_released"]
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        historical=db.query(DirectPixFeeInvoice).filter_by(id=iid).one()
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==date(2026,12,30)
        assert sub.grace_until.replace(tzinfo=dt.timezone.utc)==date(2027,1,7)
        assert sub.grace_days==5 and sub.status=="past_due"
        assert historical.period=="2026-12" and historical.status=="paid"
        assert historical.payment_payload["asaas_paid_cycle"]["end"]==date(2027,1,30).isoformat()
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==1
        assert billing_summary(db,rid,now=date(2027,1,6))["new_sales_allowed"]
        assert not billing_summary(db,rid,now=date(2027,1,7)+dt.timedelta(seconds=1))["new_sales_allowed"]


@pytest.mark.parametrize("payment_day", ["2027-01-03", "2027-02-02"])
def test_explicit_release_fake_provider_settlement_and_refund_preserve_historical_invoice(seeded,monkeypatch,payment_day):
    from types import SimpleNamespace
    from app.services import saas_asaas_billing as service
    from app.services.saas_cycle_realign_activation import (
        preview_notice, acknowledge_notice, activate_realignment, preview_activation,
        preview_release, release_manual_emission,
    )
    from app.database import engine
    from app.super_admin_finance_models import FinanceBase
    from test_saas_asaas_billing_v5 import FakeAsaasBackend
    if engine.dialect.name=="sqlite":
        FinanceBase.metadata.create_all(bind=engine)
    rid,iid,approval,actor=approve_with_actor(seeded)
    notice=preview_notice(rid,approval,now=date(2027,1,2))
    acknowledge_notice(rid,approval,user_id=actor,revision=notice["revision"],confirm_seen=True,now=date(2027,1,2))
    plan=preview_activation(rid,approval,now=date(2027,1,2))
    activate_realignment(rid,approval,revision=plan["revision"],confirm_explicit=True,
        actor="qa",reason="Ativação sintética",now=date(2027,1,2))
    release=preview_release(rid,now=date(2027,1,2))
    assert release["competence"]=="2027-01" and release["amount"]=="79.90"
    assert release_manual_emission(rid,revision=release["revision"],confirm_explicit=True,actor="qa",
        reason="Liberação sintética",now=date(2027,1,2))["manual_only"]
    fake=FakeAsaasBackend()
    # Synthetic provider IDs are unique globally; reserve a separate fake
    # namespace from the legacy fixture's pay_000001/pay_000002 counters.
    fake.payments.update({f"reserved-{i}":{} for i in range(1000 if payment_day=="2027-01-03" else 2000)})
    baseline_payment_count=len(fake.payments)
    price=SimpleNamespace(amount=Decimal("79.90"),contract_protocol="synthetic-contract",
        plan_label="QA",is_founder=True,source="founder_grant")
    monkeypatch.setattr(service,"resolve_tenant_subscription_price",lambda *a,**k:price)
    with SessionLocal(restaurante_id=rid) as db:
        original=db.query(DirectPixFeeInvoice).filter_by(id=iid).one()
        original_payload=dict(original.payment_payload)
        for _ in range(2):
            response=service.ensure_asaas_invoice_charge(db,restaurant_id=rid,payer_email="qa@example.test",
                payer_cpf_cnpj="52998224725",now=date(2027,1,2),asaas_service=fake.service())
        assert len(fake.payments)==baseline_payment_count+1
        new=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period="2027-01").one()
        assert new.id!=iid and new.subscription_due_at.replace(tzinfo=dt.timezone.utc)==date(2026,12,30)
        payment=fake.payments[response["paymentId"]]
        assert payment["description"]=="QA — mensalidade 12/2026, vencimento 30/12/2026"
        from app.services.saas_cycle_competence import invoice_commercial_reference
        assert invoice_commercial_reference(db,rid,new)=={"commercialPeriod":"2026-12","commercialDueAt":date(2026,12,30).isoformat()}
        assert invoice_commercial_reference(db,rid,original)["commercialPeriod"]=="2026-11"
        # Keep runtime clock consistent with synthetic provider event.
        class FrozenDatetime(dt.datetime):
            @classmethod
            def now(cls, tz=None):
                value=dt.datetime.fromisoformat(payment_day).replace(hour=12,tzinfo=dt.timezone.utc)
                return value.astimezone(tz) if tz else value.replace(tzinfo=None)
        monkeypatch.setattr(service, "dt", SimpleNamespace(datetime=FrozenDatetime,
            timezone=dt.timezone, timedelta=dt.timedelta, date=dt.date))
        payment.update(status="RECEIVED",paymentDate=payment_day,confirmedDate=payment_day,creditDate=payment_day)
        for _ in range(2):
            service.reconcile_asaas_invoice_status(db,restaurant_id=rid,invoice_id=new.id,asaas_service=fake.service())
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one();db.refresh(sub)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==date(2027,1,30)
        assert sub.grace_days==5
        if payment_day=="2027-02-02":
            assert sub.status=="past_due"
            assert sub.grace_until.replace(tzinfo=dt.timezone.utc)==date(2027,2,4)
        else:
            assert sub.status=="active" and sub.grace_until is None
        db.refresh(original);assert original.payment_payload==original_payload and original.status=="paid"
        payment.update(status="REFUNDED")
        service.reconcile_asaas_invoice_status(db,restaurant_id=rid,invoice_id=new.id,refresh_settled=True,asaas_service=fake.service())
        db.refresh(new);db.refresh(original)
        assert new.status=="refunded" and original.status=="paid" and original.payment_payload==original_payload
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==2


def test_pg_parallel_activation_and_release_are_singletons(seeded):
    from app.database import engine
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL locks")
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.services.saas_cycle_realign_activation import (
        preview_notice, acknowledge_notice, activate_realignment, preview_activation,
        preview_release, release_manual_emission,
    )
    from app.saas_billing_models import SaaSCycleRealignmentActivation,SaaSCycleRealignmentRelease
    rid,iid,approval,actor=approve_with_actor(seeded)
    n=preview_notice(rid,approval,now=date(2027,1,2))
    acknowledge_notice(rid,approval,user_id=actor,revision=n["revision"],confirm_seen=True,now=date(2027,1,2))
    p=preview_activation(rid,approval,now=date(2027,1,2))
    barrier=Barrier(2)
    def activation():
        barrier.wait()
        try:
            activate_realignment(rid,approval,revision=p["revision"],confirm_explicit=True,
                actor="qa",reason="Ativação concorrente",now=date(2027,1,2))
            return True
        except CycleRealignmentConflict:
            return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _:activation(),range(2)))==[False,True]
    r=preview_release(rid,now=date(2027,1,2))
    barrier=Barrier(2)
    def release():
        barrier.wait()
        return release_manual_emission(rid,revision=r["revision"],confirm_explicit=True,actor="qa",
            reason="Liberação concorrente",now=date(2027,1,2))["released"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(lambda _:release(),range(2)))==[True,True]
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=rid).count()==1
        assert db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=rid).count()==1
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==1
