"""Explicit authorization and return to regular billing; synthetic PG/Asaas."""
import datetime as dt
from decimal import Decimal
from types import SimpleNamespace
import pytest

from app.database import SessionLocal, engine
from app.models import DirectPixFeeInvoice
from app.saas_billing_models import SaaSSubscription
from app.services import saas_asaas_billing as service
from app.services.saas_cycle_competence import first_cycle_view
from app.services.saas_cycle_realign import CycleRealignmentConflict
from app.services.saas_cycle_realign_activation import preview_release, release_manual_emission
from test_saas_cycle_realign_persistence import seeded, date
from test_saas_cycle_competence_selector import activated
from test_saas_asaas_billing_v5 import FakeAsaasBackend


@pytest.mark.parametrize("automatic", [False, True])
def test_first_release_and_later_worker(activated, monkeypatch, automatic):
    rid, iid = activated
    from app.super_admin_finance_models import FinanceBase
    if engine.dialect.name == "sqlite":
        FinanceBase.metadata.create_all(bind=engine)
    price = SimpleNamespace(amount=Decimal("79.90"), contract_protocol="synthetic-contract",
        plan_label="QA", is_founder=True, source="contract_terms",
        billing_cycle="monthly", plan_code="pocket", grant_id=None)
    monkeypatch.setattr(service, "resolve_tenant_subscription_price", lambda *a, **k: price)
    monkeypatch.setattr(service, "_resolve_auto_billing_payer", lambda *a, **k:
                        ("qa@example.test", "QA", "52998224725"))
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(rid))
    fake = FakeAsaasBackend()
    fake.payments.update({f"reserved-{i}": {} for i in range(3000 if automatic else 4000)})
    now = date(2027,1,2)

    def work(db, when=now, dry=False, **kwargs):
        return service.process_auto_billing_for_tenant(db,rid,now=when,dry_run=dry,
            asaas_service=fake.service(), **kwargs)

    with SessionLocal(restaurante_id=rid) as db:
        assert work(db, dry=True)["reason"] == "realigned_cycle_emission_not_authorized"
        assert work(db)["reason"] == "realigned_cycle_emission_not_authorized"
        assert not fake.calls
    manual_preview = preview_release(rid,now=now)
    plan=preview_release(rid,now=now,automatic_allowed=automatic)
    if automatic:
        assert plan["revision"] != manual_preview["revision"]
        with pytest.raises(CycleRealignmentConflict):
            release_manual_emission(rid, revision=manual_preview["revision"], confirm_explicit=True,
                reason="Liberação sintética",actor="qa",now=now,automatic_allowed=True)
    assert release_manual_emission(rid, revision=plan["revision"], confirm_explicit=True,
        reason="Liberação sintética",actor="qa",now=now,automatic_allowed=automatic)["manual_only"] is not automatic
    with pytest.raises(CycleRealignmentConflict):
        release_manual_emission(rid, revision=plan["revision"],confirm_explicit=True,
            reason="Liberação sintética",actor="qa",now=now,automatic_allowed=not automatic)
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        assert first_cycle_view(db,rid,sub)["status"]=="authorized_pending_emission"
        if automatic:
            monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS","999999")
            assert work(db,respect_auto_billing_gate=False)["reason"]=="tenant_not_in_allowlist"
            monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS",str(rid))
            assert work(db,when=date(2027,1,7))["reason"]=="realigned_cycle_authorization_window_expired"
            assert not fake.calls
            assert work(db,dry=True)["action"]=="would_emit"
            response=work(db)
            assert response["action"]=="emitted_or_reused", response
            assert work(db)["paymentId"]==response["paymentId"]
        else:
            assert work(db,dry=True)["reason"]=="realigned_cycle_manual_only"
            assert work(db)["reason"]=="realigned_cycle_manual_only"
            assert not fake.calls
            response=service.ensure_asaas_invoice_charge(db,restaurant_id=rid,payer_email="qa@example.test",
                payer_cpf_cnpj="52998224725",now=now,asaas_service=fake.service())
        payment=fake.payments[response["paymentId"]]
        assert payment["dueDate"]=="2027-01-02"
        assert fake.calls.count(("POST","/payments"))==1
        first=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period="2027-01").one()
        assert first.subscription_due_at.replace(tzinfo=dt.timezone.utc)==date(2026,12,30)
        assert first.id!=iid
        payment.update(status="RECEIVED",paymentDate="2027-01-03",confirmedDate="2027-01-03",creditDate="2027-01-03")
        service.reconcile_asaas_invoice_status(db,restaurant_id=rid,invoice_id=first.id,asaas_service=fake.service())
        db.refresh(sub)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==date(2027,1,30)
        assert work(db,when=date(2027,1,29))["action"]=="skipped"
        # Simulate provider timeout after persistence: replay must reuse the one
        # external reference, not create another invoice/payment.
        fake.fail_next_post_payment_timeout=True
        fake.create_timeout_but_persisted=True
        next_response=work(db,when=date(2027,1,30))
        assert next_response["action"] in ("emitted_or_reused","verifying"), next_response
        second=work(db,when=date(2027,1,30))
        assert second["paymentId"]
        assert work(db,when=date(2027,1,30))["paymentId"]==second["paymentId"]
        assert fake.calls.count(("POST","/payments"))==2
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==3
        assert db.query(DirectPixFeeInvoice).filter_by(id=iid).one().status=="paid"
