from datetime import datetime, timedelta, timezone

import pytest

from app.adapters.orders.ifood_event_payload import IfoodOrderEvent
from app.adapters.orders.ifood_status import (
    IfoodOrderStatus,
    IfoodStatusDecision,
    IfoodStatusSnapshot,
    decide_ifood_status,
)


EPOCH = datetime(2026, 12, 4, tzinfo=timezone.utc)


def event(full_code, minute):
    return IfoodOrderEvent("evt", "merchant", "order", "TEST", full_code, EPOCH + timedelta(minutes=minute), None, None)


def test_confirmed_cycle_projects_each_step():
    current = None
    for minute, status in enumerate(IfoodOrderStatus):
        if status is IfoodOrderStatus.CANCELLED:
            break
        received = event(status.value, minute)
        decision, current = decide_ifood_status(current, received)
        assert decision is IfoodStatusDecision.ADVANCE
        assert current == IfoodStatusSnapshot(status, received.created_at)


@pytest.mark.parametrize("next_status", ["CANCELLATION_REQUESTED", "CANCELLATION_REQUEST_FAILED", "PLACED", "CONFIRMED"])
def test_replay_and_cancellation_requests_do_not_revert_ready_order(next_status):
    current = IfoodStatusSnapshot(IfoodOrderStatus.READY, EPOCH)
    assert decide_ifood_status(current, event(next_status, 1)) == (IfoodStatusDecision.IGNORE, current)


def test_conflicting_terminal_facts_and_missing_placement_require_reconciliation():
    current = IfoodStatusSnapshot(IfoodOrderStatus.CANCELLED, EPOCH)
    assert decide_ifood_status(current, event("CONCLUDED", 1)) == (IfoodStatusDecision.RECONCILE, current)
    assert decide_ifood_status(None, event("CONFIRMED", 1)) == (IfoodStatusDecision.RECONCILE, None)


def test_stale_advancing_event_requires_reconciliation():
    current = IfoodStatusSnapshot(IfoodOrderStatus.READY, EPOCH)
    assert decide_ifood_status(current, event("CANCELLED", -1)) == (IfoodStatusDecision.RECONCILE, current)
