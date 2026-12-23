"""Project confirmed iFood status from Order events before applying local effects."""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum

from .ifood_event_payload import IfoodOrderEvent


class IfoodOrderStatus(StrEnum):
    PLACED = "PLACED"
    CONFIRMED = "CONFIRMED"
    PREPARING = "SEPARATION_STARTED"
    READY = "READY_TO_PICKUP"
    DISPATCHED = "DISPATCHED"
    CONCLUDED = "CONCLUDED"
    CANCELLED = "CANCELLED"


class IfoodStatusDecision(StrEnum):
    ADVANCE = "advance"
    IGNORE = "ignore"
    RECONCILE = "reconcile"


_PROGRESS = {
    IfoodOrderStatus.PLACED: 0,
    IfoodOrderStatus.CONFIRMED: 1,
    IfoodOrderStatus.PREPARING: 2,
    IfoodOrderStatus.READY: 3,
    IfoodOrderStatus.DISPATCHED: 4,
    IfoodOrderStatus.CONCLUDED: 5,
    IfoodOrderStatus.CANCELLED: 5,
}
_TERMINAL = {IfoodOrderStatus.CONCLUDED, IfoodOrderStatus.CANCELLED}


@dataclass(frozen=True)
class IfoodStatusSnapshot:
    status: IfoodOrderStatus
    occurred_at: datetime


def decide_ifood_status(
    current: IfoodStatusSnapshot | None, event: IfoodOrderEvent,
) -> tuple[IfoodStatusDecision, IfoodStatusSnapshot | None]:
    """Evaluate one event for the same merchant and order as the current snapshot."""
    try:
        incoming = (IfoodOrderStatus.PREPARING if event.full_code == "PREPARATION_STARTED"
                    else IfoodOrderStatus(event.full_code))
    except ValueError:
        return IfoodStatusDecision.IGNORE, current

    if current is None:
        if incoming != IfoodOrderStatus.PLACED:
            return IfoodStatusDecision.RECONCILE, None
        return IfoodStatusDecision.ADVANCE, IfoodStatusSnapshot(incoming, event.created_at)

    if incoming == current.status:
        return IfoodStatusDecision.IGNORE, current
    if incoming in _TERMINAL and current.status in _TERMINAL:
        return IfoodStatusDecision.RECONCILE, current
    if _PROGRESS[incoming] <= _PROGRESS[current.status]:
        return IfoodStatusDecision.IGNORE, current
    if event.created_at < current.occurred_at:
        return IfoodStatusDecision.RECONCILE, current
    return IfoodStatusDecision.ADVANCE, IfoodStatusSnapshot(incoming, event.created_at)
