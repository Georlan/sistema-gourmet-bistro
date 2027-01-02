"""Only isolated synthetic tenants. No real gateway or production records."""
import datetime as dt
from decimal import Decimal
from types import SimpleNamespace

import pytest
import httpx

from app.database import SessionLocal, engine
from app.models import DirectPixFeeInvoice, SuperAdminAuditLog
from app.saas_billing_models import SaaSCycleRealignmentActivation, SaaSCycleRealignmentRelease, SaaSCycleRealignmentNotice, SaaSSubscription
from app.services import saas_cycle_grace_correction as correction
from app.services import saas_asaas_billing as billing
from app.services.saas_cycle_competence import active_cycle_mapping
from app.services.saas_cycle_realign import CycleRealignmentConflict
from app.services.saas_cycle_realign_activation import preview_release, release_manual_emission, pending_publication, read_notice_history, acknowledge_published_notice
from app.services.direct_pix_billing import billing_summary
from test_saas_cycle_realign_persistence import seeded, date
from test_saas_cycle_competence_selector import activated
from test_saas_asaas_billing_v5 import FakeAsaasBackend

NOW=date(2027,1,2)
CORRECTED=date(2027,1,4)
ORIGINAL=date(2027,1,7)
CONFIRM={"actor":"qa","reason":"Retificação sintética aprovada","confirm_explicit":True}


class GraceFakeAsaasBackend(FakeAsaasBackend):
    """Own fake namespace, independent of other suites sharing the PG database."""
    def __init__(self, rid):
        super().__init__()
        self.rid=rid
        self.created=0

    def handler(self,request):
        response=super().handler(request)
        if request.method=="POST" and request.url.path.endswith("/payments") and response.status_code==200:
            payment=response.json()
            self.payments.pop(payment["id"])
            self.created+=1
            pid=f"pay_qa_grace_{self.rid}_{self.created}"
            payment["id"]=pid
            payment["invoiceUrl"]=f"https://sandbox.asaas.com/i/{pid}"
            self.payments[pid]=payment
            return httpx.Response(200,json=payment)
        return response


def release(rid):
    p=preview_release(rid,now=NOW,automatic_allowed=True)
    return release_manual_emission(rid,revision=p["revision"],now=NOW,automatic_allowed=True,**CONFIRM)


def publish(rid):
    p=correction.preview(rid,now=NOW)
    assert p["corrected_grace_until"]==CORRECTED.isoformat()
    assert p["original_grace_until"]==ORIGINAL.isoformat()
    pub=correction.publish(rid,revision=p["revision"],now=NOW,**CONFIRM)
    assert correction.publish(rid,revision=p["revision"],now=NOW,**CONFIRM)==pub
    return pub


def display(rid,pub,when=NOW):
    return correction.report_display(rid,pub["publication_id"],user_id=f"qa-admin-{rid}",
        revision=pub["revision"],confirm_seen=True,now=when)


def check_grace(rid,expected):
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        assert correction._utc(sub.grace_until)==expected
        assert active_cycle_mapping(db,rid)["transition_grace_until"]==expected
        assert active_cycle_mapping(db,rid)["original_transition_grace_until"]==ORIGINAL


@pytest.mark.parametrize("invoice_first",[False,True])
def test_correction_preserves_authorization_and_invoice(activated,monkeypatch,invoice_first):
    rid,iid=activated
    release(rid)
    if engine.dialect.name=="sqlite":
        from app.super_admin_finance_models import FinanceBase
        FinanceBase.metadata.create_all(bind=engine)
    price=SimpleNamespace(amount=Decimal("79.90"),contract_protocol="synthetic-contract",
        plan_label="QA",is_founder=True,source="contract_terms",billing_cycle="monthly",plan_code="pocket",grant_id=None)
    monkeypatch.setattr(billing,"resolve_tenant_subscription_price",lambda *a,**k:price)
    monkeypatch.setattr(billing,"_resolve_auto_billing_payer",lambda *a,**k:("qa@example.test","QA","52998224725"))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS",str(rid))
    fake=GraceFakeAsaasBackend(rid)
    def work(when=NOW,dry=False):
        with SessionLocal(restaurante_id=rid) as db:
            return billing.process_auto_billing_for_tenant(db,rid,now=when,dry_run=dry,asaas_service=fake.service())
    if invoice_first:
        first=work()
        assert first["action"]=="emitted_or_reused"
    pub=publish(rid)
    check_grace(rid,ORIGINAL)
    # GET is not presentation. Worker already authorized before publication.
    assert pending_publication(rid)["displayed_at"] is None
    with pytest.raises(CycleRealignmentConflict):
        correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
    assert work(dry=True)["action"] in {"would_emit","would_reuse"}
    with pytest.raises(CycleRealignmentConflict):
        correction.report_display(rid,pub["publication_id"],user_id="other-tenant",
            revision=pub["revision"],confirm_seen=True,now=NOW)
    assert display(rid,pub)==display(rid,pub)
    check_grace(rid,ORIGINAL)
    applied=correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
    assert applied["applied_at"]
    assert correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)==applied
    check_grace(rid,CORRECTED)
    assert pending_publication(rid,user_id=f"qa-admin-{rid}")["acknowledged_at"] is None
    acknowledge_published_notice(rid,pub["publication_id"],user_id=f"qa-admin-{rid}",
        revision=pub["revision"],confirm_ack=True,now=NOW)
    assert len(read_notice_history(rid,user_id=f"qa-admin-{rid}"))==1
    # The already-approved emission window remains valid after shorter grace.
    if not invoice_first:
        first=work(date(2027,1,5))
        assert first["action"]=="emitted_or_reused", first
    assert work(date(2027,1,5))["paymentId"]==first["paymentId"]
    assert fake.calls.count(("POST","/payments"))==1
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=rid).count()==1
        activation=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=rid).one()
        assert correction._utc(activation.transition_grace_until)==ORIGINAL
        assert db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=rid).one().automatic_allowed
        inv=db.query(DirectPixFeeInvoice).filter_by(id=iid).one()
        assert inv.status=="paid" and inv.period=="2026-12"
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==2
        assert billing_summary(db,rid,now=CORRECTED-dt.timedelta(seconds=1))["new_sales_allowed"]
        assert not billing_summary(db,rid,now=CORRECTED+dt.timedelta(seconds=1))["new_sales_allowed"]
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid,action=correction.APPLIED).count()==1
    payment=fake.payments[first["paymentId"]]
    payment.update(status="RECEIVED",paymentDate="2027-01-05",confirmedDate="2027-01-05",creditDate="2027-01-05")
    with SessionLocal(restaurante_id=rid) as db:
        invoice=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period="2027-01").one()
        billing.reconcile_asaas_invoice_status(db,restaurant_id=rid,invoice_id=invoice.id,asaas_service=fake.service())
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        assert sub.grace_until is None
        assert correction._utc(sub.current_period_end)==date(2027,1,30)
    assert correction.apply(rid,revision=pub["revision"],now=date(2027,1,30),**CONFIRM)==applied
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(SaaSSubscription).filter_by(restaurante_id=rid).one().grace_until is None
    assert work(date(2027,1,30))["action"]=="emitted_or_reused"
    assert fake.calls.count(("POST","/payments"))==2


def test_expired_correction_preserves_original(activated):
    rid,_=activated
    pub=publish(rid)
    display(rid,pub,CORRECTED)
    with pytest.raises(CycleRealignmentConflict):
        correction.apply(rid,revision=pub["revision"],now=CORRECTED,**CONFIRM)
    check_grace(rid,ORIGINAL)
    assert pending_publication(rid)["activated_at"] is None


def test_two_concurrent_applications_single_ledger(activated):
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL locks")
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    rid,_=activated
    pub=publish(rid);display(rid,pub)
    barrier=Barrier(2)
    def apply():
        barrier.wait()
        return correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
    with ThreadPoolExecutor(max_workers=2) as pool:
        a,b=list(pool.map(lambda _:apply(),range(2)))
    assert a==b
    check_grace(rid,CORRECTED)
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid,action=correction.APPLIED).count()==1

@pytest.mark.parametrize("commit_index",[1,2])
def test_worker_commit_gap_does_not_undo_or_block_correction(activated,monkeypatch,commit_index):
    """Competing correction commits while worker's durable invoice/attempt is visible."""
    from sqlalchemy import event
    rid,iid=activated
    release(rid);pub=publish(rid);display(rid,pub)
    if engine.dialect.name=="sqlite":
        pytest.skip("Requires separate PostgreSQL sessions during actual commit")
    price=SimpleNamespace(amount=Decimal("79.90"),contract_protocol="synthetic-contract",
        plan_label="QA",is_founder=True,source="contract_terms",billing_cycle="monthly",plan_code="pocket",grant_id=None)
    monkeypatch.setattr(billing,"resolve_tenant_subscription_price",lambda *a,**k:price)
    monkeypatch.setattr(billing,"_resolve_auto_billing_payer",lambda *a,**k:("qa@example.test","QA","52998224725"))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS",str(rid))
    fake=GraceFakeAsaasBackend(rid)
    calls=[]
    with SessionLocal(restaurante_id=rid) as db:
        def retify(session):
            if session.in_nested_transaction():
                return
            calls.append("commit")
            if len(calls)==commit_index:
                # Separate transaction; row locks are released by actual commit.
                correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
        event.listen(db,"after_commit",retify)
        try:
            result=billing.process_auto_billing_for_tenant(db,rid,now=NOW,asaas_service=fake.service())
        finally:
            event.remove(db,"after_commit",retify)
    assert len(calls)>=commit_index
    assert result["action"]=="emitted_or_reused",result
    assert fake.calls.count(("POST","/payments"))==1
    check_grace(rid,CORRECTED)
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==2
        assert billing.process_auto_billing_for_tenant(db,rid,now=NOW,asaas_service=fake.service())["paymentId"]==result["paymentId"]
    assert fake.calls.count(("POST","/payments"))==1

def test_original_publication_ack_history_and_new_ack_are_distinct(seeded):
    from test_saas_cycle_realign_activation import approve_with_actor
    from app.services.saas_cycle_realign_activation import preview_notice,publish_notice,acknowledge_notice,preview_activation,activate_realignment
    rid,iid,approval,actor=approve_with_actor(seeded)
    original=preview_notice(rid,approval,now=NOW)
    old=publish_notice(rid,approval,revision=original["revision"],now=NOW,**CONFIRM)
    acknowledge_notice(rid,approval,user_id=actor,revision=original["revision"],confirm_seen=True,
        publication_id=old["id"],evidence_type="displayed",now=NOW)
    acknowledge_published_notice(rid,old["id"],user_id=actor,revision=original["revision"],confirm_ack=True,now=NOW)
    activation=preview_activation(rid,approval,now=NOW)
    activate_realignment(rid,approval,revision=activation["revision"],now=NOW,**CONFIRM)
    assert read_notice_history(rid,user_id=actor)[0]["publication_id"]==old["id"]
    pub=publish(rid)
    assert pub["publication_id"]!=old["id"]
    assert pending_publication(rid,user_id=actor)["acknowledged_at"] is None
    display(rid,pub)
    correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
    assert pending_publication(rid,user_id=actor)["acknowledged_at"] is None
    acknowledge_published_notice(rid,pub["publication_id"],user_id=actor,revision=pub["revision"],confirm_ack=True,now=NOW)
    assert {r["publication_id"] for r in read_notice_history(rid,user_id=actor)}=={old["id"],pub["publication_id"]}
    assert read_notice_history(rid,user_id="another-user")==[]
    assert pending_publication(rid+999999,user_id=actor) is None


def test_http_permissions_and_display_before_apply(activated,monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.routes.super_admin import get_current_admin
    from app.security import create_access_token
    rid,_=activated;release(rid)
    monkeypatch.setattr(correction,"_now",lambda now:NOW)
    client=TestClient(app)
    base=f"/api/super-admin/billing/restaurants/{rid}/cycle-realignment"
    tenant="/api/subscription/cycle-realignment/notice"
    headers={"Authorization":"Bearer "+create_access_token(f"qa-admin-{rid}",restaurante_id=rid,role="admin")}
    payload={"revision":"0"*64,"confirm_explicit":True,"reason":"Correção sintética"}
    assert client.get(base+"/grace-correction-preview").status_code in {401,403}
    try:
        app.dependency_overrides[get_current_admin]=lambda:{"user":"qa-read","permissions":["billing:read"]}
        preview=client.get(base+"/grace-correction-preview")
        assert preview.status_code==200,preview.text
        payload["revision"]=preview.json()["revision"]
        assert client.post(base+"/grace-correction-publish",json=payload).status_code==403
        assert client.post(base+"/grace-correction-apply",json=payload).status_code==403
        app.dependency_overrides[get_current_admin]=lambda:{"user":"qa-manage"}
        pub=client.post(base+"/grace-correction-publish",json=payload)
        assert pub.status_code==200,pub.text
        pid=pub.json()["publication_id"]
        assert client.post(base+"/grace-correction-apply",json=payload).status_code==409
        got=client.get(tenant,headers=headers)
        assert got.status_code==200 and got.json()["notice"]["displayed_at"] is None
        assert "04/01/2027" in got.json()["notice"]["message"]
        wrong=client.post(f"{tenant}/{pid}/displayed",headers=headers,json={"revision":"0"*64,"displayed":True})
        assert wrong.status_code==409
        seen=client.post(f"{tenant}/{pid}/displayed",headers=headers,json={"revision":payload["revision"],"displayed":True})
        assert seen.status_code==200,seen.text
        assert client.get(tenant,headers=headers).json()["notice"]["acknowledged_at"] is None
        applied=client.post(base+"/grace-correction-apply",json=payload)
        assert applied.status_code==200,applied.text
        assert client.get(tenant,headers=headers).json()["notice"]["grace_until"]==CORRECTED.isoformat()
        assert client.get(base+"/status").json()["release"]["manual_only"] is False
    finally:
        app.dependency_overrides.pop(get_current_admin,None)


def test_clock_revalidated_after_lock_wait_and_before_commit(activated,monkeypatch):
    rid,_=activated
    pub=publish(rid);display(rid,pub)
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL lock sequencing")
    real_lock=correction._lock
    clock=[CORRECTED-dt.timedelta(seconds=1)]
    monkeypatch.setattr(correction,"_now",lambda now:now or clock[0])
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from app.models import Restaurante
    trying=Event()
    def delayed_lock(db,rid):
        trying.set()
        return real_lock(db,rid)
    monkeypatch.setattr(correction,"_lock",delayed_lock)
    def attempt():
        with pytest.raises(CycleRealignmentConflict):
            correction.apply(rid,revision=pub["revision"],**CONFIRM)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with SessionLocal(restaurante_id=rid) as blocker:
            blocker.query(Restaurante).filter_by(id=rid).with_for_update().one()
            future=pool.submit(attempt)
            assert trying.wait(timeout=5)
            assert not future.done()
            clock[0]=CORRECTED
            blocker.commit()
        future.result(timeout=5)
    check_grace(rid,ORIGINAL)
    monkeypatch.setattr(correction,"_lock",real_lock)
    times=iter([CORRECTED-dt.timedelta(seconds=1),CORRECTED])
    monkeypatch.setattr(correction,"_now",lambda now:now or next(times))
    with pytest.raises(CycleRealignmentConflict):
        correction.apply(rid,revision=pub["revision"],**CONFIRM)
    check_grace(rid,ORIGINAL)
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid,action=correction.APPLIED).count()==0


@pytest.mark.parametrize("field,value",[("provider","manual_pix"),("subscription_amount",Decimal("1.00"))])
def test_divergent_existing_invoice_refuses_shortening(activated,field,value):
    rid,_=activated; pub=publish(rid);display(rid,pub)
    with SessionLocal(restaurante_id=rid) as db:
        values={"provider":"asaas","subscription_amount":Decimal("79.90")}
        values[field]=value
        db.add(DirectPixFeeInvoice(restaurante_id=rid,period="2027-01",status="open",
            subscription_due_at=date(2026,12,30),due_at=date(2026,12,30),fees=Decimal("0"),**values))
        db.commit()
    with pytest.raises(CycleRealignmentConflict):
        correction.apply(rid,revision=pub["revision"],now=NOW,**CONFIRM)
    check_grace(rid,ORIGINAL)


def test_display_clock_cannot_precede_publication(activated):
    rid,_=activated;pub=publish(rid)
    with pytest.raises(CycleRealignmentConflict):
        display(rid,pub,NOW-dt.timedelta(seconds=1))
    assert pending_publication(rid)["displayed_at"] is None
    check_grace(rid,ORIGINAL)

def test_application_clock_cannot_precede_display(activated):
    rid,_=activated;pub=publish(rid);display(rid,pub,NOW+dt.timedelta(seconds=2))
    with pytest.raises(CycleRealignmentConflict):
        correction.apply(rid,revision=pub["revision"],now=NOW+dt.timedelta(seconds=1),**CONFIRM)
    check_grace(rid,ORIGINAL)
