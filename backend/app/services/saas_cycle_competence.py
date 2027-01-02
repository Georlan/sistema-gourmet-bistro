"""Shared competence selector; historical UTC-month behavior remains default.

Activation is an explicit, audited internal transaction; never inferred from approval.
"""
import datetime as dt
from decimal import Decimal
from typing import Any

from ..saas_billing_models import SaaSCycleRealignment, SaaSCycleRealignmentActivation, SaaSCycleRealignmentNotice
from .saas_cycle_realign import CycleRealignmentConflict, _anchor_in_month, _month_key


def _utc(value):
    if not isinstance(value, dt.datetime):
        raise CycleRealignmentConflict("Data de competência inválida.")
    return value.replace(tzinfo=dt.timezone.utc) if value.tzinfo is None else value.astimezone(dt.timezone.utc)


def active_cycle_mapping(db, restaurant_id: int) -> dict[str, Any] | None:
    activation=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=restaurant_id).one_or_none()
    if activation is None:
        return None
    approval=db.query(SaaSCycleRealignment).filter_by(restaurante_id=restaurant_id,id=activation.approval_id).one_or_none()
    if not approval or not isinstance(approval.plan,dict):
        raise CycleRealignmentConflict("Ativação sem aprovação vinculada.")
    p=approval.plan
    notice_record=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,
        approval_id=approval.id,id=activation.notice_reference).one_or_none()
    from .saas_cycle_realign_activation import _digest,_notice
    if (not notice_record or notice_record.revision!=_digest([approval.revision,_notice(approval)])
            or _utc(notice_record.seen_at)!=_utc(activation.notice_at)):
        raise CycleRealignmentConflict("Ativação sem confirmação auditável de aviso.")
    try:
        first=_utc(dt.datetime.fromisoformat(p["first_due"]))
        notice=_utc(activation.notice_at)
        deadline=max(first+dt.timedelta(days=5),notice+dt.timedelta(days=5))
        if (p["tenant_id"]!=restaurant_id or p["revision"]!=approval.revision
                or p["recurring_competence_offset"]!=1 or p["grace_days"]!=5
                or _utc(activation.effective_due_at)!=first or notice<first
                or notice>_utc(activation.activated_at) or not activation.notice_reference
                or _utc(activation.transition_grace_until)!=deadline
                or p["first_competence"]!=_month_key(first,1)
                or p["first_commercial_period"]!=_month_key(first)
                or _utc(dt.datetime.fromisoformat(p["historical_commercial_due"]))!=_anchor_in_month(first,p["anchor_day"],-1)
                or p["historical_commercial_period"]!=_month_key(first,-1)
                or first!=_anchor_in_month(first,p["anchor_day"])):
            raise ValueError
    except (KeyError,TypeError,ValueError,AttributeError) as exc:
        raise CycleRealignmentConflict("Ativação de competência inválida.") from exc
    from .saas_cycle_grace_correction import corrected_mapping
    return corrected_mapping(db,restaurant_id,{"first_due":first,"anchor_day":p["anchor_day"],"offset":1,
        "historical_invoice_id":approval.historical_invoice_id,"plan":p,
        "approval_id":approval.id,"activated_at":_utc(activation.activated_at),
        "transition_grace_until":deadline})


def subscription_competence(db, restaurant_id: int, due_at: dt.datetime) -> str:
    mapping=active_cycle_mapping(db,restaurant_id)
    if mapping is None:
        return due_at.strftime("%Y-%m")  # preserve legacy historical behavior
    due=_utc(due_at)
    if due<mapping["first_due"]:
        return due_at.strftime("%Y-%m")
    if due!=_anchor_in_month(due,mapping["anchor_day"]):
        raise CycleRealignmentConflict("Vencimento fora do calendário realinhado.")
    return _month_key(due,mapping["offset"])


def invoice_commercial_reference(db, restaurant_id: int, invoice) -> dict:
    """Display-only reference; never mutate period/provider payload or receipt.

    An approved realignment distinguishes the prior contractual anchor from
    the historical provider due date. Future invoices display their original
    contractual due date, not an internal shifted key or a reissued Pix date.
    """
    mapping=active_cycle_mapping(db,restaurant_id)
    if not mapping:
        return {}
    if invoice.id==mapping["historical_invoice_id"]:
        due=_utc(dt.datetime.fromisoformat(mapping["plan"]["historical_commercial_due"]))
    else:
        if invoice.subscription_due_at is None:
            return {}
        due=_utc(invoice.subscription_due_at)
        if (due<mapping["first_due"] or due!=_anchor_in_month(due,mapping["anchor_day"])
                or subscription_competence(db,restaurant_id,due)!=invoice.period):
            return {}
    return {"commercialPeriod":_month_key(due),"commercialDueAt":due.isoformat()}


def authorized_cycle_release(db, restaurant_id: int, mapping):
    """Return only the immutable release that matches this exact activation."""
    from ..saas_billing_models import SaaSCycleRealignmentRelease
    release = db.query(SaaSCycleRealignmentRelease).filter_by(
        restaurante_id=restaurant_id, approval_id=mapping["approval_id"],
    ).one_or_none()
    if release is None:
        return None
    if (_utc(release.due_at) != mapping["first_due"]
            or release.competence != mapping["plan"]["first_competence"]
            or Decimal(str(release.amount)) != Decimal(mapping["plan"]["amount"])
            or not mapping["activated_at"] <= _utc(release.released_at) < mapping["original_transition_grace_until"]):
        raise CycleRealignmentConflict("Liberação não corresponde à aprovação e carência auditadas.")
    return release


def realigned_emission_block_reason(db, restaurant_id, subscription, due_at,
                                    resolved_price, *, now, automatic, billing_type="PIX", mapping=None):
    """Shared preflight and locked emission gate; no writes or provider calls.

    A manual release never authorizes the first automatic charge. Once the
    exact corrective invoice is settled, subsequent cycles use the ordinary
    worker gates with their current accepted commercial terms.
    """
    from ..models import DirectPixFeeInvoice
    if mapping is None:
        mapping = active_cycle_mapping(db, restaurant_id)
    if mapping is None:
        return None
    due = _utc(due_at)
    release = authorized_cycle_release(db, restaurant_id, mapping)
    if not release or billing_type != "PIX" or due < mapping["first_due"]:
        return "realigned_cycle_emission_not_authorized"
    if (subscription.billing_due_day != mapping["anchor_day"]
            or subscription.grace_days != 5
            or int(subscription.payment_term_days or 0) != 0
            or due != _anchor_in_month(due, mapping["anchor_day"])):
        return "realigned_cycle_calendar_conflict"
    if due == mapping["first_due"]:
        if automatic and not release.automatic_allowed:
            return "realigned_cycle_manual_only"
        if automatic and _utc(now) >= mapping["original_transition_grace_until"]:
            return "realigned_cycle_authorization_window_expired"
        if (Decimal(str(release.amount)) != resolved_price.amount
                or resolved_price.contract_protocol != mapping["plan"]["contract_protocol"]
                or _utc(subscription.grace_until) != mapping["transition_grace_until"]):
            return "realigned_cycle_terms_conflict"
        return None
    first_invoice = db.query(DirectPixFeeInvoice).filter_by(
        restaurante_id=restaurant_id, period=release.competence, status="paid",
    ).one_or_none()
    if (not first_invoice or not first_invoice.subscription_due_at
            or _utc(first_invoice.subscription_due_at) != mapping["first_due"]
            or Decimal(str(first_invoice.subscription_amount or 0)) != Decimal(str(release.amount))):
        return "realigned_cycle_first_invoice_not_settled"
    return None



def first_cycle_view(db, restaurant_id: int, subscription) -> dict | None:
    """First corrected cycle as recognized by the committed activation.

    The legacy invoice belongs to an earlier commercial month. A future
    invoice is located by the approved technical competence and due date.
    """
    from ..models import DirectPixFeeInvoice

    mapping = active_cycle_mapping(db, restaurant_id)
    if not mapping or not subscription.current_period_end:
        return None
    due = mapping["first_due"]
    if _utc(subscription.current_period_end) != due:
        return None
    technical_period = mapping["plan"]["first_competence"]
    invoice = db.query(DirectPixFeeInvoice).filter_by(
        restaurante_id=restaurant_id, period=technical_period,
    ).one_or_none()
    if invoice and (not invoice.subscription_due_at or _utc(invoice.subscription_due_at) != due):
        # Display-only projection: expose the anomaly without treating a
        # mismatched invoice as paid or payable. Mutation guards stay strict.
        state = "review"
    elif invoice is None:
        state = "authorized_pending_emission" if authorized_cycle_release(db, restaurant_id, mapping) else "pending_emission"
    elif invoice.status == "paid":
        state = "paid"
    elif invoice.status == "open":
        state = "open"
    else:
        state = "review"
    return {
        "commercialPeriod": mapping["plan"]["first_commercial_period"],
        "dueAt": due.isoformat(),
        "graceUntil": _utc(subscription.grace_until).isoformat() if subscription.grace_until else None,
        "nextCycleDueAt": _anchor_in_month(due, mapping["anchor_day"], 1).isoformat(),
        "amount": mapping["plan"]["amount"],
        "status": state,
    }
