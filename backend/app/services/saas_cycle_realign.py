"""Pure, non-mutating design for an explicit monthly billing realignment.

No route, SQL, emission, migration, or entitlement change. An applied correction
must be persisted/audited by a future admin operation with exact revision,
row locks, explicit commercial authorization, and an integrated cycle selector.
"""
from dataclasses import dataclass
import calendar
import datetime as dt
from decimal import Decimal
from hashlib import sha256
import json
from zoneinfo import ZoneInfo

FORTALEZA = ZoneInfo("America/Fortaleza")


class CycleRealignmentConflict(ValueError):
    pass


@dataclass(frozen=True)
class PaidCycle:
    tenant_id: int
    invoice_id: str
    period: str
    due_at: dt.datetime
    paid_at: dt.datetime
    coverage_start: dt.datetime
    coverage_end: dt.datetime
    amount: Decimal
    provider: str
    status: str


@dataclass(frozen=True)
class ExistingInvoice:
    invoice_id: str
    period: str
    due_at: dt.datetime
    status: str


@dataclass(frozen=True)
class RealignmentPreview:
    tenant_id: int
    historical_invoice_id: str
    historical_period: str
    historical_start: dt.datetime
    historical_end: dt.datetime
    historical_commercial_due: dt.datetime
    historical_commercial_period: str
    first_commercial_period: str
    corrected_end: dt.datetime
    first_due: dt.datetime
    first_competence: str
    recurring_competence_offset: int
    anchor_day: int
    grace_days: int
    grace_deadline: dt.datetime
    amount: Decimal
    revision: str


def _utc(t):
    if not isinstance(t, dt.datetime) or t.tzinfo is None:
        raise CycleRealignmentConflict("Data sem fuso verificável.")
    return t.astimezone(dt.timezone.utc)


def _month_key(value, offset=0):
    local = _utc(value).astimezone(FORTALEZA)
    idx = local.year * 12 + local.month - 1 + offset
    year, zero = divmod(idx, 12)
    return f"{year:04d}-{zero+1:02d}"


def _anchor_in_month(value, day, offset=0):
    if type(day) is not int or not 1 <= day <= 31:
        raise CycleRealignmentConflict("Dia âncora inválido.")
    local = _utc(value).astimezone(FORTALEZA)
    idx = local.year * 12 + local.month - 1 + offset
    year, zero = divmod(idx, 12)
    month = zero + 1
    return local.replace(year=year,month=month,day=min(day,calendar.monthrange(year,month)[1])).astimezone(dt.timezone.utc)


def preview_monthly_realign(paid: PaidCycle, *, anchor_day: int, current_start: dt.datetime,
                            current_end: dt.datetime, first_due: dt.datetime, grace_days: int,
                            invoices: tuple[ExistingInvoice, ...]) -> RealignmentPreview:
    """Propose a shorter initial paid window without rewriting payment evidence.

    Restricted to the observed shape: one off-anchor first invoice, paid, with
    a single extra anchor boundary in the same calendar month. Future service
    cycles retain a +1 competence offset. Existing later invoices block review.
    """
    due,start,end,paid_at = map(_utc,(paid.due_at,paid.coverage_start,paid.coverage_end,paid.paid_at))
    first_due = _utc(first_due)
    if (paid.provider != "asaas" or paid.status != "paid" or not paid.amount.is_finite()
            or paid.amount <= 0 or not paid.invoice_id or type(paid.tenant_id) is not int or paid.tenant_id <= 0
            or _utc(current_start)!=start or _utc(current_end)!=end or due!=start
            or not (start <= paid_at < first_due < end)
            or paid.period != _month_key(first_due)
            or first_due != _anchor_in_month(due,anchor_day)
            or end != _anchor_in_month(first_due, anchor_day,1)
            or type(grace_days) is not int or not 0 <= grace_days <= 60):
        raise CycleRealignmentConflict("Ciclo pago não corresponde ao realinhamento mensal suportado.")
    competence = _month_key(first_due,1)
    seen = {x.invoice_id for x in invoices}
    if len(seen)!=len(invoices) or paid.invoice_id not in seen:
        raise CycleRealignmentConflict("Inventário de faturas incompleto ou repetido.")
    originals=[x for x in invoices if x.invoice_id==paid.invoice_id]
    if (originals[0].period!=paid.period or originals[0].status!="paid"
            or _utc(originals[0].due_at)!=due):
        raise CycleRealignmentConflict("Fatura histórica não coincide com o recebimento.")
    if any(x.invoice_id!=paid.invoice_id and (x.period>=paid.period or _utc(x.due_at)>=first_due) for x in invoices):
        raise CycleRealignmentConflict("Existe fatura concorrente; não altere cobrança/competência.")
    material=[paid.tenant_id,paid.invoice_id,paid.period,due.isoformat(),paid_at.isoformat(),
              start.isoformat(),end.isoformat(),first_due.isoformat(),str(paid.amount),
              anchor_day,grace_days,competence,
              sorted((x.invoice_id,x.period,_utc(x.due_at).isoformat(),x.status) for x in invoices)]
    revision=sha256(json.dumps(material,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()
    previous_anchor = _anchor_in_month(first_due, anchor_day, -1)
    return RealignmentPreview(paid.tenant_id,paid.invoice_id,paid.period,start,end,
        previous_anchor,_month_key(previous_anchor),_month_key(first_due),
        first_due,first_due,competence,1,anchor_day,grace_days,
        first_due+dt.timedelta(days=grace_days),paid.amount,revision)


def competence_for_realigned_cycle(plan: RealignmentPreview, due_at: dt.datetime) -> str:
    """Selector candidate; must be used by every invoice/worker path after approval."""
    due=_utc(due_at)
    if due<plan.first_due or due!=_anchor_in_month(due,plan.anchor_day):
        raise CycleRealignmentConflict("Vencimento fora do calendário aprovado.")
    return _month_key(due,plan.recurring_competence_offset)


def corrected_refund_window(plan: RealignmentPreview, *, tenant_id: int, invoice_id: str,
                            historical_start: dt.datetime, historical_end: dt.datetime):
    """Map exact historical invoice to corrected entitlement only after durable apply.

    The original receipt/payload is immutable. This pure helper does not
    authorize revocation or mutate the stored Asaas paid-cycle evidence.
    """
    if (tenant_id!=plan.tenant_id or invoice_id!=plan.historical_invoice_id
            or _utc(historical_start)!=plan.historical_start or _utc(historical_end)!=plan.historical_end):
        raise CycleRealignmentConflict("Estorno não pertence ao ciclo histórico realinhado.")
    return plan.historical_start,plan.corrected_end
