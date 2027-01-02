"""No provider or production data. Payment settles exactly its monthly cycle."""
import datetime as dt
import pytest
from app.saas_billing_models import SaaSSubscription
from app.services.saas_asaas_billing import advance_paid_period_preserving_anchor

UTC=dt.timezone.utc

def date(y,m,d):
    return dt.datetime(y,m,d,3,tzinfo=UTC)

@pytest.mark.parametrize(("anchor","due","next_due"), [
    (28,date(2027,1,28),date(2027,2,28)),
    (29,date(2028,1,29),date(2028,2,29)),
    (30,date(2027,1,30),date(2027,2,28)),
    (31,date(2028,1,31),date(2028,2,29)),
    (31,date(2028,2,29),date(2028,3,31)),
])
def test_late_payment_does_not_pay_next_cycle(anchor,due,next_due):
    sub=SaaSSubscription(restaurante_id=987001, billing_cycle="monthly",status="past_due",
        trial_ends_at=due,current_period_end=due,billing_due_day=anchor,
        grace_days=5,grace_until=due+dt.timedelta(days=5),next_emission_at=due)
    paid=next_due+dt.timedelta(days=1)
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid,now=paid,
        preserve_due_cycle=True)
    assert sub.current_period_start==due
    assert sub.current_period_end==next_due
    assert sub.next_emission_at==next_due
    assert sub.status=="past_due"
    assert sub.grace_until==next_due+dt.timedelta(days=5)
    # Replay of the older receipt cannot clear the following month's arrears.
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid,now=paid,
        preserve_due_cycle=True)
    assert sub.current_period_end==next_due
    assert sub.status=="past_due"
    assert sub.grace_until==next_due+dt.timedelta(days=5)

@pytest.mark.parametrize("paid",[date(2027,1,16),date(2027,1,30)+dt.timedelta(seconds=1)])
def test_realign_delayed_december_payment_preserves_january_due(paid):
    due=date(2026,12,30)
    sub=SaaSSubscription(restaurante_id=987002,billing_cycle="monthly",status="past_due",
        trial_ends_at=date(2026,12,1),current_period_end=due,billing_due_day=30,
        grace_days=5,next_emission_at=due)
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid,now=paid,
        preserve_due_cycle=True)
    assert sub.current_period_end==date(2027,1,30)
    assert sub.current_period_start==due
    if paid>date(2027,1,30):
        assert sub.status=="past_due" and sub.grace_until==date(2027,2,4)
    else:
        assert sub.status=="active" and sub.grace_until is None

def test_historical_legacy_remains_unmodified():
    due=date(2026,12,30)
    paid=date(2027,2,4)
    sub=SaaSSubscription(restaurante_id=987003,billing_cycle="monthly",status="past_due",
        trial_ends_at=date(2026,12,1),current_period_end=due,billing_due_day=30,grace_days=5)
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid,now=paid)
    assert sub.current_period_start==paid
    assert sub.current_period_end==date(2027,3,30)
    assert sub.status=="active"

def test_trial_and_early_payment_keep_coverage():
    due=date(2027,1,30)
    sub=SaaSSubscription(restaurante_id=987004,billing_cycle="monthly",status="trialing",
        trial_ends_at=due,current_period_end=due,billing_due_day=30,grace_days=5)
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=due-dt.timedelta(days=2),
        now=due-dt.timedelta(days=2),preserve_due_cycle=True)
    assert sub.current_period_start==due and sub.current_period_end==date(2027,2,28)
    assert sub.status=="active"
