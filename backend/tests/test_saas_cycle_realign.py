from dataclasses import replace
from decimal import Decimal
import datetime as dt
import pytest
from app.services.saas_cycle_realign import (
    PaidCycle, ExistingInvoice, CycleRealignmentConflict, preview_monthly_realign,
    competence_for_realigned_cycle, corrected_refund_window,
)


def date(y,m,d):
    return dt.datetime(y,m,d,3,tzinfo=dt.timezone.utc)


@pytest.fixture
def paid():
    return PaidCycle(98890,"synthetic-original","2026-12",date(2026,12,1),
        date(2026,12,16),date(2026,12,1),date(2027,1,30),Decimal("79.90"),"asaas","paid")


def preview(paid, invoices=None, **overrides):
    kwargs=dict(anchor_day=30,current_start=paid.coverage_start,current_end=paid.coverage_end,
        first_due=date(2026,12,30),grace_days=5,invoices=invoices if invoices is not None else (
        ExistingInvoice(paid.invoice_id,paid.period,paid.due_at,"paid"),))
    kwargs.update(overrides)
    return preview_monthly_realign(paid,**kwargs)


def test_december_realign_preserves_receipt_and_future_competence(paid):
    before=paid
    plan=preview(paid)
    assert plan.historical_end==date(2027,1,30) and plan.corrected_end==date(2026,12,30)
    assert plan.grace_deadline==date(2027,1,4)
    assert plan.first_competence=="2027-01"
    assert [competence_for_realigned_cycle(plan,date(*d)) for d in
        [(2026,12,30),(2027,1,30),(2027,2,28),(2027,3,30)]]==[
        "2027-01","2027-02","2027-03","2027-04"]
    assert paid==before and preview(paid).revision==plan.revision
    assert corrected_refund_window(plan,tenant_id=paid.tenant_id,invoice_id=paid.invoice_id,
        historical_start=paid.coverage_start,historical_end=paid.coverage_end)==(paid.coverage_start,plan.corrected_end)


@pytest.mark.parametrize("status",["paid","open","canceled"])
def test_collision_blocks_preview(paid,status):
    with pytest.raises(CycleRealignmentConflict):
        preview(paid,invoices=(ExistingInvoice(paid.invoice_id,paid.period,paid.due_at,"paid"),
            ExistingInvoice("collision","2027-01",date(2027,1,30),status)))


def test_drift_and_refund_mismatch_fail_closed(paid):
    with pytest.raises(CycleRealignmentConflict):preview(paid,current_end=date(2027,2,28))
    with pytest.raises(CycleRealignmentConflict):preview(paid,first_due=date(2026,12,29))
    with pytest.raises(CycleRealignmentConflict):preview(replace(paid,status="open"))
    plan=preview(paid)
    with pytest.raises(CycleRealignmentConflict):competence_for_realigned_cycle(plan,date(2027,2,27))
    with pytest.raises(CycleRealignmentConflict):corrected_refund_window(plan,tenant_id=paid.tenant_id,
        invoice_id="other",historical_start=paid.coverage_start,historical_end=paid.coverage_end)
