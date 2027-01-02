"""Prospective commercial trial policy. Legal 3.8 and earlier remain unchanged.

The candidate version is not the live checkout version. Only its authenticated
commercial receipt can select this policy, so merging engineering support alone
cannot activate it, rewrite a historical trial, or alter a paid subscription.
"""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

from sqlalchemy import select, text

from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription
from .billing_service import tenant_commercial_terms, resolve_tenant_subscription_price
from .universal_provisioning import restaurant_trials

LEGAL_ACCEPTANCE_TRIAL_VERSION = "3.8.1"
ACCEPTANCE_TRIAL_ANCHOR_ACTION = "SAAS_TRIAL_FIRST_COMMERCIAL_ACCEPTANCE"
ACCEPTANCE_TRIAL_ACTION = "SAAS_TRIAL_START_AFTER_COMMERCIAL_ACCEPTANCE"
ACCEPTANCE_SETUP_COMPLETED_ACTION = "SAAS_ACCEPTANCE_TRIAL_SETUP_COMPLETED"
ACCEPTANCE_TRIAL_POLICY = "acceptance_anchored_v1"
FORTALEZA = ZoneInfo("America/Fortaleza")


def utc(value):
    if value is None:
        return None
    return value.replace(tzinfo=dt.timezone.utc) if value.tzinfo is None else value.astimezone(dt.timezone.utc)


def uses_acceptance_trial_version(version) -> bool:
    return str(version or "") == LEGAL_ACCEPTANCE_TRIAL_VERSION


def uses_acceptance_trial_terms(terms) -> bool:
    return terms is not None and uses_acceptance_trial_version(terms.legal_version)


def first_contract_policy(db, tenant_id):
    """Read only first linked acceptance metadata, never global PII or raw receipt."""
    if db.get_bind().dialect.name == "postgresql":
        from ..database import current_restaurante_id
        if current_restaurante_id.get() != tenant_id:
            return None
        return db.execute(text("SELECT * FROM koma_internal.first_contract_policy()")).mappings().one_or_none()
    from ..contract_models import RestaurantContractAcceptance, ContractAcceptance
    return db.execute(select(ContractAcceptance.protocol, ContractAcceptance.legal_version,
                             ContractAcceptance.accepted_at).join(
        RestaurantContractAcceptance, RestaurantContractAcceptance.acceptance_id == ContractAcceptance.id
    ).where(RestaurantContractAcceptance.restaurante_id == tenant_id).order_by(
        ContractAcceptance.accepted_at, RestaurantContractAcceptance.linked_at, RestaurantContractAcceptance.id
    ).limit(1)).mappings().one_or_none()


def acceptance_policy_applies(db, tenant_id, terms):
    if not uses_acceptance_trial_terms(terms):
        return False
    first = first_contract_policy(db, tenant_id)
    return bool(first and uses_acceptance_trial_version(first["legal_version"]))


def accepted_trial_start(terms, *, now):
    if not uses_acceptance_trial_terms(terms) or not terms.protocol or not terms.receipt_accepted_at:
        return None
    try:
        value=dt.datetime.fromisoformat(str(terms.receipt_accepted_at).replace("Z","+00:00"))
    except (ValueError,TypeError):
        return None
    if value.tzinfo is None or value > utc(now):
        return None
    return utc(value)


def has_acceptance_anchored_calendar(db, subscription) -> bool:
    """Ever adopted this regime? An edit must not silently restore legacy grace."""
    return bool(subscription and db.query(SuperAdminAuditLog.id).filter(
        SuperAdminAuditLog.restaurante_id==subscription.restaurante_id,
        SuperAdminAuditLog.action==ACCEPTANCE_TRIAL_ACTION,
    ).first())


def acceptance_anchored_calendar_started(db, subscription) -> bool:
    """Immutable provenance; never infer a new regime from a newer re-acceptance."""
    if not subscription or not subscription.trial_started_at or not subscription.trial_ends_at:
        return False
    start=utc(subscription.trial_started_at)
    end=utc(subscription.trial_ends_at)
    rows=db.query(SuperAdminAuditLog).filter(
        SuperAdminAuditLog.restaurante_id==subscription.restaurante_id,
        SuperAdminAuditLog.action==ACCEPTANCE_TRIAL_ACTION,
    ).order_by(SuperAdminAuditLog.id.desc()).limit(10).all()
    for row in rows:
        data=row.after_data if isinstance(row.after_data,dict) else {}
        if (data.get("calendar_policy")!=ACCEPTANCE_TRIAL_POLICY or
                data.get("legal_version")!=LEGAL_ACCEPTANCE_TRIAL_VERSION or not data.get("contract_protocol")):
            continue
        try:
            recorded=dt.datetime.fromisoformat(str(data.get("trial_started_at","")))
            recorded_end=dt.datetime.fromisoformat(str(data.get("trial_ends_at","")))
        except ValueError:
            continue
        if recorded.tzinfo is not None and recorded_end.tzinfo is not None and recorded==start and recorded_end==end:
            return end==start+dt.timedelta(days=7)
    return False


def materialize_acceptance_trial(db, tenant_id, *, actor, now=None, anchor_only=False):
    """Materialize first commercial trial at its accepted timestamp, never charge.

    Re-entry after a delayed provisioning/approval uses the same date. Historical
    trial, paid cycle, renewal and administrative/QA evidence cannot reset it.
    """
    now=utc(now or dt.datetime.now(dt.timezone.utc))
    rest=db.query(Restaurante).filter_by(id=tenant_id).with_for_update().populate_existing().one_or_none()
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).with_for_update().populate_existing().one_or_none()
    if not rest or rest.account_type!="real" or rest.billing_mode!="subscription" or rest.saas_status!="active" or not sub:
        return None
    if sub.trial_started_at is not None or sub.status in {"trialing","active","past_due","canceled"}:
        return {"status":sub.status,"trial_started_at":sub.trial_started_at,"trial_ends_at":sub.trial_ends_at}
    if sub.status!="onboarding" or sub.provider!="asaas" or sub.payment_method_type!="pix" or sub.provider_subscription_id:
        return None
    from .restaurant_provisioning import clear_operational_qa_cache,is_superadmin_operational_qa_active
    clear_operational_qa_cache(db,tenant_id)
    if is_superadmin_operational_qa_active(db,tenant_id):
        return None
    terms=tenant_commercial_terms(db,tenant_id)
    start=accepted_trial_start(terms,now=now)
    first=first_contract_policy(db,tenant_id)
    if start is None or not first or not uses_acceptance_trial_version(first["legal_version"]):
        return None
    original_start=utc(first["accepted_at"])
    if not original_start or original_start > start:
        return None
    if first["protocol"] == terms.protocol and original_start != start:
        return None
    if db.execute(select(restaurant_trials.c.restaurante_id).where(
        restaurant_trials.c.restaurante_id==tenant_id)).first():
        return None
    if db.query(DirectPixFeeInvoice.id).filter_by(restaurante_id=tenant_id).first():
        return None
    # Never turn an existing explicit calendar/admin grant into a new trial.
    if any(getattr(sub,key,None) is not None for key in
            ("trial_ends_at","current_period_start","current_period_end","first_charge_eligible_at","next_emission_at")):
        return None
    try:
        price=resolve_tenant_subscription_price(db,tenant_id,subscription=sub)
        if price.contract_protocol!=terms.protocol or price.amount<=0:
            return None
    except (ValueError,RuntimeError):
        return None
    # New acceptance program is for the documented contractual calendar only.
    # Other payment terms/individual schedules require a new scoped approval.
    if int(sub.payment_term_days or 0)!=0 or int(sub.grace_days or 0)!=5:
        return None
    if str(terms.billing_cycle).lower() not in {"monthly","mensal","annual","anual"}:
        return None
    if (str(terms.billing_cycle).lower() in {"annual","anual"}) != (str(sub.billing_cycle).lower() in {"annual","anual"}):
        return None
    # Record the first verified receipt, even when materialization is held.
    anchor = db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=tenant_id, action=ACCEPTANCE_TRIAL_ANCHOR_ACTION
    ).order_by(SuperAdminAuditLog.id).first()
    if anchor:
        data = anchor.after_data if isinstance(anchor.after_data, dict) else {}
        try:
            first_start = dt.datetime.fromisoformat(str(data.get("accepted_at", "")))
        except ValueError:
            return None
        if (data.get("calendar_policy") != ACCEPTANCE_TRIAL_POLICY or
                data.get("legal_version") != LEGAL_ACCEPTANCE_TRIAL_VERSION or
                data.get("contract_protocol") != first["protocol"] or first_start.tzinfo is None or
                first_start != original_start):
            return None
        start = utc(first_start)
        anchor_protocol = str(data["contract_protocol"])
    else:
        # First materialization requires a receipt explicitly granting this
        # first-use policy. A no-new-trial/review receipt cannot be promoted.
        if (first["protocol"]!=terms.protocol or
                terms.receipt_trial_policy!=ACCEPTANCE_TRIAL_POLICY or
                not terms.receipt_trial_starts_at):
            return None
        try:
            receipt_start=dt.datetime.fromisoformat(str(terms.receipt_trial_starts_at))
        except ValueError:
            return None
        if receipt_start.tzinfo is None or receipt_start!=original_start:
            return None
        start = original_start
        anchor_protocol = first["protocol"]
        db.add(SuperAdminAuditLog(
            restaurante_id=tenant_id, actor=actor, action=ACCEPTANCE_TRIAL_ANCHOR_ACTION,
            reason="Primeiro aceite comercial verificado; preserva a data mesmo sob espera de materialização.",
            after_data={"accepted_at": start.isoformat(), "legal_version": terms.legal_version,
                        "contract_protocol": anchor_protocol, "calendar_policy": ACCEPTANCE_TRIAL_POLICY},
        ))
    end=start+dt.timedelta(days=7)
    if anchor_only:
        return {"status":sub.status,"trial_started_at":start,"trial_ends_at":end,
                "trial_policy":ACCEPTANCE_TRIAL_POLICY,"materialized":False}
    ended=now>=end
    db.execute(restaurant_trials.insert().values(restaurante_id=tenant_id,
        trial_started_at=start,trial_ends_at=end,trial_status="ended" if ended else "active",
        created_at=now,updated_at=now))
    sub.status="past_due" if ended else "trialing"
    sub.trial_started_at=start
    sub.trial_ends_at=end
    sub.current_period_start=start
    sub.current_period_end=end
    sub.first_charge_eligible_at=end
    sub.next_emission_at=end
    sub.billing_due_day=end.astimezone(FORTALEZA).day
    sub.grace_until=end+dt.timedelta(days=5) if ended else None
    sub.updated_at=now
    db.add(SuperAdminAuditLog(restaurante_id=tenant_id,actor=actor,action=ACCEPTANCE_TRIAL_ACTION,
        reason="Primeira contratação comercial: sete dias a partir do aceite registrado.",
        before_data={"status":"onboarding","trial_started_at":None},
        after_data={"status":sub.status,"trial_started_at":start.isoformat(),"trial_ends_at":end.isoformat(),
            "accepted_at":start.isoformat(),"legal_version":terms.legal_version,"contract_protocol":anchor_protocol,
            "calendar_policy":ACCEPTANCE_TRIAL_POLICY,"trial_days":7,"grace_days":5}))
    from .saas_asaas_billing import notify_saas_billing_realtime
    notify_saas_billing_realtime(tenant_id,event_type="trial_started",status=sub.status,db=db)
    db.commit()
    db.info.setdefault("_koma_acceptance_setup_pending_by_rid", {})[tenant_id] = True
    return {"status":sub.status,"trial_started_at":start,"trial_ends_at":end,"trial_policy":ACCEPTANCE_TRIAL_POLICY}


def has_acceptance_setup_completed(db, subscription):
    if not subscription or subscription.onboarding_completed_at is None:
        return False
    return db.query(SuperAdminAuditLog.id).filter_by(
        restaurante_id=subscription.restaurante_id,action=ACCEPTANCE_SETUP_COMPLETED_ACTION
    ).first() is not None


def record_acceptance_setup_completed(db, tenant_id, *, configuration_complete, actor):
    """Persist verified operational readiness without moving the billing clock."""
    if not configuration_complete:
        return False
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).with_for_update().populate_existing().one_or_none()
    if not sub or not acceptance_anchored_calendar_started(db,sub):
        return False
    if has_acceptance_setup_completed(db,sub):
        return True
    now=dt.datetime.now(dt.timezone.utc)
    sub.onboarding_completed_at=now
    db.add(SuperAdminAuditLog(restaurante_id=tenant_id,actor=actor,
        action=ACCEPTANCE_SETUP_COMPLETED_ACTION,
        reason="Implantação operacional concluída sem alterar o início do período grátis.",
        after_data={"onboarding_completed_at":now.isoformat(),"calendar_policy":ACCEPTANCE_TRIAL_POLICY}))
    db.commit()
    db.info.setdefault("_koma_acceptance_setup_pending_by_rid", {})[tenant_id] = False
    return True


def pending_acceptance_trial_preview(db, subscription):
    """Read-only anchor dates while materialization is held; not a charge grant."""
    if not subscription or subscription.trial_started_at is not None or subscription.status != "onboarding":
        return None
    anchor = db.query(SuperAdminAuditLog).filter_by(
        restaurante_id=subscription.restaurante_id, action=ACCEPTANCE_TRIAL_ANCHOR_ACTION
    ).order_by(SuperAdminAuditLog.id).first()
    if anchor is None:
        return None
    data=anchor.after_data if isinstance(anchor.after_data,dict) else {}
    first=first_contract_policy(db,subscription.restaurante_id)
    if (not first or not uses_acceptance_trial_version(first["legal_version"]) or
            data.get("calendar_policy")!=ACCEPTANCE_TRIAL_POLICY or data.get("contract_protocol")!=first["protocol"]):
        return None
    start=utc(first["accepted_at"])
    return {"trialPolicy":ACCEPTANCE_TRIAL_POLICY,"trialAnchorAt":start,
            "trialAnchorEndsAt":start+dt.timedelta(days=7),"trialMaterializationPending":True}


def pre_activation_policy(db, protocol):
    """Exact unguessable checkout protocol; only policy metadata, not PII."""
    if db.get_bind().dialect.name == "postgresql":
        return db.execute(text("SELECT * FROM koma_internal.contract_policy_for_activation(:protocol)"),
                          {"protocol":protocol}).mappings().one_or_none()
    from ..contract_models import ContractAcceptance
    row=db.query(ContractAcceptance).filter_by(protocol=protocol).one_or_none()
    if row is None:
        return None
    if not uses_acceptance_trial_version(row.legal_version):
        return {"legal_version":row.legal_version,"accepted_at":row.accepted_at,"cancelled":False}
    db.execute(text("CREATE TABLE IF NOT EXISTS contract_pre_activation_cancellations (acceptance_id VARCHAR(36) PRIMARY KEY, cancelled_at DATETIME NOT NULL)"))
    cancelled=db.execute(text("SELECT 1 FROM contract_pre_activation_cancellations WHERE acceptance_id=:id"),{"id":row.id}).first() is not None
    if not cancelled:
        from ..contract_models import RestaurantContractAcceptance
        cancelled=db.query(SuperAdminAuditLog.id).join(
            RestaurantContractAcceptance,RestaurantContractAcceptance.restaurante_id==SuperAdminAuditLog.restaurante_id
        ).filter(RestaurantContractAcceptance.acceptance_id==row.id,
                 SuperAdminAuditLog.action=="SAAS_SIGNUP_LINKED_CANCEL").first() is not None
    return {"legal_version":row.legal_version,"accepted_at":row.accepted_at,"cancelled":cancelled}


def guard_prospective_activation(db, protocol):
    """Lock commercial acceptance transaction before linking to a tenant."""
    from fastapi import HTTPException
    if db.get_bind().dialect.name == "postgresql":
        state=db.execute(text("SELECT koma_internal.guard_contract_activation(:protocol)"),{"protocol":protocol}).scalar()
    else:
        policy=pre_activation_policy(db,protocol)
        state="cancelled" if policy and policy["cancelled"] else "ready" if policy else "missing"
    if state=="cancelled":
        raise HTTPException(409,"Contratação cancelada antes da ativação. Nenhuma nova cobrança é autorizada.")
    if state=="missing":
        raise HTTPException(404,"Aceite contratual não encontrado.")


def prospective_pre_activation_clock(policy):
    if not policy or not uses_acceptance_trial_version(policy.get("legal_version")):
        return {}
    start=utc(policy.get("accepted_at"))
    if start is None:
        return {}
    end=start+dt.timedelta(days=7)
    return {"trialPolicy":ACCEPTANCE_TRIAL_POLICY,"trialStartedAt":start,
        "trialEndsAt":end,"firstChargeEligibleAt":end,"graceUntil":end+dt.timedelta(days=5),
        "trialMaterializationPending":True,"trialStartsAfterSetup":False}


def materialize_linked_first_acceptance(db, tenant_id, *, actor):
    """Current contract receipt selects prospective calendar only; preserve old."""
    from ..config import settings
    db.flush()
    terms=tenant_commercial_terms(db,tenant_id)
    if not acceptance_policy_applies(db,tenant_id,terms):
        return None
    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED:
        return materialize_acceptance_trial(db,tenant_id,actor=actor,anchor_only=True)
    return materialize_acceptance_trial(db,tenant_id,actor=actor)


def first_trial_offer_available(db, tenant_id):
    """No new free trial on previously used calendar, administrative ledger, QA/test or paid cycle."""
    rest=db.query(Restaurante).filter_by(id=tenant_id).one_or_none()
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one_or_none()
    if not rest or rest.account_type!="real":
        return False
    from ..contract_models import RestaurantContractAcceptance
    if db.query(RestaurantContractAcceptance.id).filter_by(restaurante_id=tenant_id).first():
        return False
    if sub and (sub.status!="onboarding" or any(getattr(sub,key,None) is not None for key in
        ("trial_started_at","trial_ends_at","current_period_start","current_period_end","first_charge_eligible_at","next_emission_at"))):
        return False
    if db.query(DirectPixFeeInvoice.id).filter_by(restaurante_id=tenant_id).first():
        return False
    return db.execute(select(restaurant_trials.c.restaurante_id).where(
        restaurant_trials.c.restaurante_id==tenant_id)).first() is None


def linked_acceptance_trial_clock(db, tenant_id):
    """Use materialized/verified calendar on replay, never infer from newest legal version."""
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one_or_none()
    if not sub:
        return {}
    if acceptance_anchored_calendar_started(db,sub):
        return {"trialPolicy":ACCEPTANCE_TRIAL_POLICY,"trialStartedAt":sub.trial_started_at,
                "trialEndsAt":sub.trial_ends_at,"trialMaterializationPending":False,
                "trialStartsAfterSetup":False}
    pending=pending_acceptance_trial_preview(db,sub)
    if pending:
        return {**pending,"trialStartedAt":pending["trialAnchorAt"],"trialEndsAt":pending["trialAnchorEndsAt"],
                "trialStartsAfterSetup":False}
    return {}


def cancel_linked_pending_first_trial(db, tenant_id, receipt):
    """The original signup capability may cancel an unused, pending-admin
    first trial before expiry and before any invoice/mandate exists.
    A real account, payment, or later cycle uses ordinary authenticated cancellation.
    """
    from fastapi import HTTPException
    from ..models import Usuario
    first=first_contract_policy(db,tenant_id)
    if not first or first["protocol"]!=receipt.get("protocol") or not uses_acceptance_trial_version(first["legal_version"]):
        return False
    start=utc(first["accepted_at"])
    now=dt.datetime.now(dt.timezone.utc)
    if not start or now>=start+dt.timedelta(days=7):
        return False
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).with_for_update().populate_existing().one_or_none()
    if not sub or sub.provider!="asaas" or sub.provider_subscription_id or sub.payment_method_type!="pix":
        return False
    email=str(receipt.get("contractingParty",{}).get("email") or "").lower()
    user=db.query(Usuario).filter_by(restaurante_id=tenant_id,cargo="admin",email=email).with_for_update().one_or_none()
    if not user or user.status!="pendente_ativacao" or user.senha_hash:
        return False
    if db.query(DirectPixFeeInvoice.id).filter_by(restaurante_id=tenant_id).first():
        return False
    if sub.status=="canceled":
        return db.query(SuperAdminAuditLog.id).filter_by(restaurante_id=tenant_id,action="SAAS_SIGNUP_LINKED_CANCEL").first() is not None
    if sub.status not in {"onboarding","trialing"}:
        return False
    previous=sub.status
    sub.status="canceled";sub.updated_at=now
    user.token_convite=None;user.token_expira_em=None
    db.add(SuperAdminAuditLog(restaurante_id=tenant_id,actor="signup_capability",action="SAAS_SIGNUP_LINKED_CANCEL",
        reason="Cancelamento da primeira contratação solicitado pelo titular da inscrição, antes de ativar a conta e antes de qualquer cobrança.",
        before_data={"status":previous},after_data={"status":"canceled","protocol":first["protocol"]}))
    from .signup_notifications import cancel_pending_subscription_reminders
    from .saas_asaas_billing import notify_saas_billing_realtime
    cancel_pending_subscription_reminders(db,tenant_id)
    notify_saas_billing_realtime(tenant_id,event_type="subscription_canceled",status="canceled",db=db)
    db.commit()
    return True
