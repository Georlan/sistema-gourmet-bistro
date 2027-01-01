"""Durable engineering approval port; deliberately no apply, route or emission.

Only a trusted, authorized administrative caller may invoke this port. The
notice reference must come from a verified notice record; it is never sent
or invented here. Approval is pending integration and cannot change access.
"""
from dataclasses import asdict
import datetime as dt
from decimal import Decimal
import hashlib
import json

from ..database import SessionLocal
from ..models import Restaurante, DirectPixFeeInvoice, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription, SaaSCycleRealignment
from .billing_service import resolve_tenant_subscription_price
from .saas_cycle_realign import (
    CycleRealignmentConflict, PaidCycle, ExistingInvoice, preview_monthly_realign,
)


def _utc(value):
    if not isinstance(value,dt.datetime):
        raise CycleRealignmentConflict("Data obrigatória ausente.")
    # SQLite isolated fixtures return naive UTC; PostgreSQL returns aware.
    return value.replace(tzinfo=dt.timezone.utc) if value.tzinfo is None else value.astimezone(dt.timezone.utc)


def _serialize(plan):
    return {k:(v.isoformat() if isinstance(v,dt.datetime) else str(v) if isinstance(v,Decimal) else v)
            for k,v in asdict(plan).items()}


def _compute(db, rid, invoice_id, first_due, notice_at, notice_reference, now, *, lock):
    def scoped(query):
        return query.populate_existing().with_for_update() if lock else query
    rest=scoped(db.query(Restaurante).filter_by(id=rid)).one_or_none()
    sub=scoped(db.query(SaaSSubscription).filter_by(restaurante_id=rid)).one_or_none()
    invoices=scoped(db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid)).all()
    inv=next((x for x in invoices if x.id==invoice_id),None)
    if (not rest or rest.billing_mode!="subscription" or not sub or not inv
            or sub.provider!="asaas" or sub.billing_cycle not in {"monthly","mensal"}
            or sub.status!="active" or sub.grace_days!=5 or sub.provider_subscription_id
            or sub.payment_method_type!="pix" or int(sub.payment_term_days or 0)!=0
            or inv.provider!="asaas" or inv.provider_status!="RECEIVED" or inv.status!="paid"):
        raise CycleRealignmentConflict("Assinatura/fatura fora do escopo do realinhamento.")
    try:
        cycle=inv.payment_payload["asaas_paid_cycle"]
        start=_utc(dt.datetime.fromisoformat(cycle["start"]))
        end=_utc(dt.datetime.fromisoformat(cycle["end"]))
        paid=PaidCycle(rid,inv.id,inv.period,_utc(inv.subscription_due_at),_utc(inv.paid_at),
            start,end,Decimal(str(inv.subscription_amount)),inv.provider,inv.status)
        if _utc(inv.due_at)!=paid.due_at:
            raise CycleRealignmentConflict("Vencimentos históricos divergentes.")
        terms=resolve_tenant_subscription_price(db,rid,subscription=sub)
        if (terms.billing_cycle!="monthly" or not terms.contract_protocol
                or Decimal(str(terms.amount))!=paid.amount):
            raise CycleRealignmentConflict("Termos comerciais atuais divergem da proposta.")
        inventory=tuple(ExistingInvoice(x.id,x.period,_utc(x.subscription_due_at or x.due_at),x.status) for x in invoices)
        raw=preview_monthly_realign(paid,anchor_day=sub.billing_due_day,
            current_start=_utc(sub.current_period_start),current_end=_utc(sub.current_period_end),
            first_due=first_due,grace_days=sub.grace_days,invoices=inventory)
    except (KeyError,TypeError,ValueError,AttributeError,RuntimeError) as exc:
        raise CycleRealignmentConflict("Fatura/recibo histórico não sustenta o realinhamento.") from exc
    reference=str(notice_reference or "").strip()
    if bool(reference)!=(notice_at is not None) or len(reference)>128:
        raise CycleRealignmentConflict("Aviso exige horário e referência auditável.")
    if notice_at is not None and (_utc(notice_at)>_utc(now) or _utc(notice_at)<_utc(first_due)):
        raise CycleRealignmentConflict("Horário do aviso não é válido.")
    result=_serialize(raw)
    if notice_at is not None:
        deadline=max(raw.grace_deadline,_utc(notice_at)+dt.timedelta(days=5))
        result["grace_deadline"]=deadline.isoformat()
    result.update(notice_at=_utc(notice_at).isoformat() if notice_at else None,
        notice_reference=reference or None,notice_required=notice_at is None,applied=False,
        # Bind administrative approval to current state, not wall clock.
        subscription_id=sub.id,subscription_updated_at=_utc(sub.updated_at).isoformat(),
        historical_paid_at=paid.paid_at.isoformat(),
        contract_protocol=terms.contract_protocol,plan_code=terms.plan_code,
        price_source=terms.source,grant_id=terms.grant_id)
    result["revision"]=hashlib.sha256(json.dumps(result,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    return result


def preview_confirmation(restaurant_id, invoice_id, *, first_due, notice_at=None,
                         notice_reference=None, now=None):
    now=now or dt.datetime.now(dt.timezone.utc)
    with SessionLocal(restaurante_id=restaurant_id) as db:
        return _compute(db,restaurant_id,invoice_id,first_due,notice_at,notice_reference,now,lock=False)


def confirm_realignment(restaurant_id, invoice_id, *, first_due, revision, confirm_explicit,
                       actor, reason, notice_at=None, notice_reference=None, now=None):
    """Commit immutable approval and audit in one transaction; no business effects."""
    now=now or dt.datetime.now(dt.timezone.utc)
    if confirm_explicit is not True or not actor or len(actor)>255 or len(str(reason or "").strip())<5:
        raise CycleRealignmentConflict("Confirmação explícita, ator e motivo são obrigatórios.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        plan=_compute(db,restaurant_id,invoice_id,first_due,notice_at,notice_reference,now,lock=True)
        if revision!=plan["revision"]:
            raise CycleRealignmentConflict("Prévia alterada; confira novamente.")
        existing=db.query(SaaSCycleRealignment).filter_by(restaurante_id=restaurant_id,
            historical_invoice_id=invoice_id).one_or_none()
        if existing:
            if existing.revision!=revision:
                raise CycleRealignmentConflict("Já existe aprovação pendente; requer revisão.")
            return {"id":existing.id,"status":existing.status,"applied":False,"revision":revision}
        record=SaaSCycleRealignment(restaurante_id=restaurant_id,historical_invoice_id=invoice_id,
            revision=revision,status="approved_pending_integration",plan=plan,approved_by=actor,
            reason=str(reason).strip(),approved_at=_utc(now))
        db.add(record); db.flush()
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor,
            action="SAAS_CYCLE_REALIGNMENT_APPROVED",reason=str(reason).strip(),
            before_data={"historical_invoice_id":invoice_id},after_data={"approval_id":record.id,"revision":revision,"applied":False}))
        result={"id":record.id,"status":record.status,"applied":False,"revision":revision}
        db.commit()
        return result
