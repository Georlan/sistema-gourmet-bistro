"""Prospective legal 3.8.1 engineering candidate; all tenants/providers synthetic."""
import datetime as dt
from decimal import Decimal
import pytest
from fastapi import HTTPException

from app.database import SessionLocal, tenant_session_scope
from app.models import Restaurante, DirectPixFeeInvoice, SuperAdminAuditLog
from app.saas_billing_models import SaaSSubscription
from app.services.acceptance_trial_policy import (
    ACCEPTANCE_TRIAL_ACTION, acceptance_anchored_calendar_started,
    materialize_acceptance_trial, utc, first_contract_policy, pending_acceptance_trial_preview,
)
from app.services.commercial_auto_billing_scope import maybe_start_ready_trial, commercial_block_reason
from app.services.saas_asaas_billing import process_auto_billing_for_tenant, _apply_overdue_grace_rule
from app.services.saas_subscription_admin import preview_or_apply_subscription_config,transition_subscription_lifecycle
from app.services.direct_pix_billing import billing_summary,new_sales_allowed
from app.config import settings
from app.routes import onboarding
from test_trial_calendar_cancellation_qa import (
    clean_qa_tenants,_seed_contract_and_sub,QA_TENANT_1,QA_TENANT_2,QA_TENANT_3,FakeAsaasBackend,
)


def seed(db,rid,accepted,version="3.8.1"):
    return _seed_contract_and_sub(db,rid,status="onboarding",accepted_at=accepted.isoformat(),legal_version=version)[0]


@pytest.fixture(autouse=True)
def prospective_scope(monkeypatch):
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED","true")
    monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",False)


def test_new_acceptance_starts_without_configuration_and_reaccept_never_resets(monkeypatch):
    now=dt.datetime.now(dt.timezone.utc)
    accepted=now-dt.timedelta(days=2)
    rid=QA_TENANT_1
    fake=FakeAsaasBackend()
    # Real readiness is false. The legal policy deliberately does not wait.
    monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":False}})
    with SessionLocal() as db, tenant_session_scope(db,rid):
        sub=seed(db,rid,accepted)
        assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="trial_started"
        db.refresh(sub);end=accepted+dt.timedelta(days=7)
        assert utc(sub.trial_started_at)==accepted and utc(sub.trial_ends_at)==end
        assert utc(sub.first_charge_eligible_at)==end and utc(sub.next_emission_at)==end
        assert sub.onboarding_completed_at is None
        assert sub.status=="trialing" and acceptance_anchored_calendar_started(db,sub)
        from app.services.restaurant_provisioning import is_prepared_tenant_awaiting_commercial_release
        assert is_prepared_tenant_awaiting_commercial_release(db,rid)
        assert not new_sales_allowed(db,rid,now=now)
        preview=preview_or_apply_subscription_config(db,rid,{"reason":"Revisão sintética","onboarding_completed_date":now.date().isoformat()},actor="synthetic",apply=False,now=now)
        assert not preview["canApply"]
        # Even a raw field drift without the setup proof cannot unlock sales.
        sub.onboarding_completed_at=now;db.commit()
        assert not new_sales_allowed(db,rid,now=now)
        assert is_prepared_tenant_awaiting_commercial_release(db,rid)
        sub.onboarding_completed_at=None;db.commit()
        assert process_auto_billing_for_tenant(db,rid,now=end-dt.timedelta(seconds=1),dry_run=True,asaas_service=fake.service())["reason"]=="before_due_at"
        assert process_auto_billing_for_tenant(db,rid,now=end,dry_run=True,asaas_service=fake.service())["action"]=="would_emit"
        assert not fake.calls
        monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":True}})
        assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="setup_completed"
        assert not is_prepared_tenant_awaiting_commercial_release(db,rid)
        assert new_sales_allowed(db,rid,now=now)
        _seed_contract_and_sub(db,rid,status="onboarding",accepted_at=now.isoformat(),legal_version="3.8.1",reuse_subscription=True)
        repeated=materialize_acceptance_trial(db,rid,actor="self_accept:synthetic",now=now)
        assert utc(repeated["trial_started_at"])==accepted and utc(repeated["trial_ends_at"])==end
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid,action=ACCEPTANCE_TRIAL_ACTION).count()==1
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==0
        # Drift invalidates the strict recorded dates even if a fabricated
        # legacy setup ledger now matches them.
        from app.services.universal_provisioning import restaurant_trials
        drift=accepted+dt.timedelta(days=1)
        sub.trial_started_at=drift;sub.trial_ends_at=drift+dt.timedelta(days=7)
        sub.onboarding_completed_at=drift
        db.execute(restaurant_trials.update().where(restaurant_trials.c.restaurante_id==rid).values(
            trial_started_at=drift,trial_ends_at=drift+dt.timedelta(days=7)))
        db.commit()
        assert commercial_block_reason(db,db.query(Restaurante).filter_by(id=rid).one(),sub)=="trial_evidence_incomplete"


def test_legacy_38_and_test_tenant_do_not_adopt_new_policy(monkeypatch):
    now=dt.datetime.now(dt.timezone.utc)
    accepted=now-dt.timedelta(days=2)
    monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":False}})
    with SessionLocal() as db:
        with tenant_session_scope(db,QA_TENANT_1):
            legacy=seed(db,QA_TENANT_1,accepted,"3.8")
            from app.services.acceptance_trial_policy import first_trial_offer_available
            assert not first_trial_offer_available(db,QA_TENANT_1)
            assert maybe_start_ready_trial(db,QA_TENANT_1,actor="worker:synthetic")=="configuration_incomplete"
            assert materialize_acceptance_trial(db,QA_TENANT_1,actor="worker:synthetic",now=now) is None
            db.refresh(legacy);assert legacy.trial_started_at is None
            monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":True}})
            assert maybe_start_ready_trial(db,QA_TENANT_1,actor="worker:synthetic")=="trial_started"
            db.refresh(legacy)
            assert utc(legacy.trial_started_at)>accepted+dt.timedelta(days=1)
            assert not acceptance_anchored_calendar_started(db,legacy)
            old_start=utc(legacy.trial_started_at)
            _seed_contract_and_sub(db,QA_TENANT_1,status="onboarding",accepted_at=dt.datetime.now(dt.timezone.utc).isoformat(),legal_version="3.8.1",reuse_subscription=True)
            repeated=materialize_acceptance_trial(db,QA_TENANT_1,actor="self_accept:synthetic",now=now)
            assert utc(repeated["trial_started_at"])==old_start
            assert not acceptance_anchored_calendar_started(db,legacy)
            result=process_auto_billing_for_tenant(db,QA_TENANT_1,now=utc(legacy.trial_ends_at),dry_run=True,asaas_service=FakeAsaasBackend().service())
            assert result["action"]=="would_emit", result
        with tenant_session_scope(db,QA_TENANT_2):
            rest=db.query(Restaurante).filter_by(id=QA_TENANT_2).one()
            rest.account_type="test";db.commit()
            sub=seed(db,QA_TENANT_2,accepted)
            assert maybe_start_ready_trial(db,QA_TENANT_2,actor="worker:synthetic")=="non_real_tenant"
            assert materialize_acceptance_trial(db,QA_TENANT_2,actor="worker:synthetic",now=now) is None
            db.refresh(sub);assert sub.trial_started_at is None


def test_delayed_materialization_and_grace_are_due_based_not_notice_or_pix_issue():
    now=dt.datetime.now(dt.timezone.utc)
    accepted=now-dt.timedelta(days=9)
    rid=QA_TENANT_3
    with SessionLocal() as db, tenant_session_scope(db,rid):
        sub=seed(db,rid,accepted)
        result=materialize_acceptance_trial(db,rid,actor="worker:synthetic",now=now)
        due=accepted+dt.timedelta(days=7);deadline=due+dt.timedelta(days=5)
        assert result["status"]=="past_due"
        db.refresh(sub)
        assert utc(sub.current_period_end)==due and utc(sub.grace_until)==deadline
        assert commercial_block_reason(db,db.query(Restaurante).filter_by(id=rid).one(),sub) is None
        from app.services.acceptance_trial_policy import record_acceptance_setup_completed
        assert record_acceptance_setup_completed(db,rid,configuration_complete=True,actor="qa:synthetic")
        invoice=DirectPixFeeInvoice(restaurante_id=rid,period=due.strftime("%Y-%m"),subscription_amount=Decimal("129.90"),
            fees=Decimal("0"),subscription_due_at=due,due_at=now,provider="asaas",status="open")
        db.add(invoice);db.commit()
        # Asaas reports actual Pix issue/due later than the contractual date.
        _apply_overdue_grace_rule(sub,due_at=now,contractual_due_at=due,now=now,db=db)
        assert utc(sub.grace_until)==deadline
        db.commit()
        assert billing_summary(db,rid,now=deadline)["new_sales_allowed"]
        assert not billing_summary(db,rid,now=deadline+dt.timedelta(seconds=1))["new_sales_allowed"]
        assert new_sales_allowed(db,rid,now=deadline)
        assert not new_sales_allowed(db,rid,now=deadline+dt.timedelta(seconds=1))
        # Admin marking overdue after the cutoff cannot restart grace.
        transition_subscription_lifecycle(db,rid,action="mark_past_due",actor="synthetic",reason="Revisão sintética",emit_charge=False,now=deadline+dt.timedelta(days=1))
        db.refresh(sub);assert utc(sub.grace_until)==deadline
        preview=preview_or_apply_subscription_config(db,rid,{"reason":"Revisão sintética","grace_days":9},actor="synthetic",apply=False,now=now)
        assert not preview["canApply"]


def test_manual_hold_then_recovery_preserves_acceptance_and_missing_identity_blocks_charge(monkeypatch):
    now=dt.datetime.now(dt.timezone.utc)
    accepted=now-dt.timedelta(days=9)
    rid=QA_TENANT_1
    fake=FakeAsaasBackend()
    with SessionLocal() as db, tenant_session_scope(db,rid):
        sub=seed(db,rid,accepted)
        monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",True)
        anchor=materialize_acceptance_trial(db,rid,actor="self_accept:synthetic",now=now,anchor_only=True)
        assert anchor["materialized"] is False and anchor["trial_started_at"]==accepted
        db.commit()
        _seed_contract_and_sub(db,rid,status="onboarding",accepted_at=now.isoformat(),legal_version="3.8.1",reuse_subscription=True)
        assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="manual_release_required"
        db.refresh(sub);assert sub.trial_started_at is None
        preview=pending_acceptance_trial_preview(db,sub)
        assert preview["trialAnchorAt"]==accepted and preview["trialAnchorEndsAt"]==accepted+dt.timedelta(days=7)
        monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",False)
        assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="trial_started"
        db.refresh(sub)
        assert utc(sub.trial_started_at)==accepted
        # No valid customer/fiscal identity => no provider operation, even if due.
        sub.payer_tax_id_encrypted=None;sub.provider_customer_id=None;db.commit()
        from app.services import saas_asaas_billing as service
        monkeypatch.setattr(service,"_resolve_auto_billing_payer",lambda *a,**k:("qa@example.test","QA",None))
        result=process_auto_billing_for_tenant(db,rid,now=now,asaas_service=fake.service())
        assert result["reason"]=="missing_customer_or_fiscal_identity" and not fake.calls
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==0


def test_prior_pending_legacy_acceptance_remains_setup_anchored_and_metadata_is_tenant_scoped(monkeypatch):
    now=dt.datetime.now(dt.timezone.utc)
    accepted=now-dt.timedelta(days=2)
    with SessionLocal() as db:
        with tenant_session_scope(db,QA_TENANT_1):
            sub=seed(db,QA_TENANT_1,accepted,"3.8")
            first=first_contract_policy(db,QA_TENANT_1)
            assert first["legal_version"]=="3.8" and utc(first["accepted_at"])==accepted
            _seed_contract_and_sub(db,QA_TENANT_1,status="onboarding",accepted_at=now.isoformat(),legal_version="3.8.1",reuse_subscription=True)
            monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":False}})
            assert maybe_start_ready_trial(db,QA_TENANT_1,actor="worker:synthetic")=="configuration_incomplete"
            db.refresh(sub);assert sub.trial_started_at is None
            monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":True}})
            assert maybe_start_ready_trial(db,QA_TENANT_1,actor="worker:synthetic")=="trial_started"
            db.refresh(sub)
            assert utc(sub.trial_started_at)>accepted+dt.timedelta(days=1)
            assert not acceptance_anchored_calendar_started(db,sub)
        with tenant_session_scope(db,QA_TENANT_2):
            seed(db,QA_TENANT_2,now-dt.timedelta(days=1))
            other=first_contract_policy(db,QA_TENANT_2)
            assert other["legal_version"]=="3.8.1" and other["protocol"]!=first["protocol"]
            if db.get_bind().dialect.name=="postgresql":
                from sqlalchemy import text
                # No tenant parameter in SQL: caller cannot query tenant 1
                # while scoped to tenant 2. No global evidence-table SELECT.
                assert first_contract_policy(db,QA_TENANT_1) is None
                assert db.execute(text("SELECT has_table_privilege(current_user, 'public.contract_acceptances', 'SELECT')")).scalar() is False
                assert db.execute(text("SELECT NOT EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid='koma_internal.first_contract_policy()'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE')")).scalar() is True
        if db.get_bind().dialect.name=="postgresql":
            from sqlalchemy import text
            assert first_contract_policy(db,QA_TENANT_1) is None
            assert db.execute(text("SELECT * FROM koma_internal.first_contract_policy()")).first() is None
