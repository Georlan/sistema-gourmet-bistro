"""Explicit operator requests in homologation only. No polling or presence."""
import hashlib
import json
import os
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.ifood_merchant import MIN_STATUS_POLL_INTERVAL_SECONDS, Merchant, Pause, Shift
from .ifood_pilot import IfoodPilotBlocked
from .ifood_sandbox import read_scoped


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: str = Field(pattern="^[a-f0-9]{64}$")
    confirm: Literal["sandbox"]


class DayChange(Change):
    action: Literal["hours"]
    day: str
    shifts: list[Shift] = Field(max_length=48)


class WeekChange(Change):
    action: Literal["week_hours"]
    shifts: list[Shift] = Field(max_length=168)


class SchedulePause(Change):
    action: Literal["pause"]
    pause: Pause


class Resume(Change):
    action: Literal["resume"]
    pause_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")


def _enabled(rid):
    return (os.getenv("ENVIRONMENT") == "test"
            and os.getenv("KOMA_IFOOD_MERCHANT_WRITES") == "sandbox"
            and os.getenv("KOMA_IFOOD_PILOT_ENABLED") == "0"
            and os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "0"
            and rid not in (1, 6))


def list_authorized_merchants(db, restaurant_id: int, *, page: int = 1, size: int = 100):
    def read(api, _mid):
        try:
            items = Merchant.list_units(api, page=page, size=size)
        except ValidationError:
            raise IfoodAPIError("merchants", "invalid_response") from None
        return dict(items=items, page=page, size=size, checked_at=datetime.now(timezone.utc))

    return read_scoped(db, restaurant_id, "merchant", read)


def snapshot(db, restaurant_id: int, change: DayChange | WeekChange | SchedulePause | Resume | None = None):
    enabled = _enabled(restaurant_id)
    if change and not enabled:
        raise IfoodPilotBlocked("sandbox_writes_disabled")

    store: Merchant | None = None

    def read(api, mid):
        nonlocal store
        store = Merchant(api, mid)

        def schedule(hours=None, pauses=None):
            hours = store.hours() if hours is None else hours
            pauses = sorted(store.pauses(datetime.now(timezone.utc)) if pauses is None else pauses, key=lambda p: p.id)
            content = [restaurant_id, str(mid), [row.model_dump(mode="json") for row in hours + pauses]]
            revision = hashlib.sha256(json.dumps(content).encode()).hexdigest()
            return dict(hours=hours, pauses=pauses, revision=revision)

        try:
            merchant = store.details(getattr(api, "_last_merchant_details", None))
            state = schedule()
            if change:
                if state["revision"] != change.revision:
                    raise ValueError("A agenda mudou.")
                now = datetime.now(timezone.utc)
                if isinstance(change, DayChange):
                    state = schedule(hours=store.update_day(state["hours"], change.day, change.shifts))
                elif isinstance(change, WeekChange):
                    state = schedule(hours=store.update_week(state["hours"], change.shifts))
                elif isinstance(change, SchedulePause):
                    state = schedule(pauses=store.pause(change.pause, now))
                else:
                    state = schedule(pauses=store.remove(change.pause_id, now))
            operations = store.status()
        except ValidationError:
            raise IfoodAPIError("merchant", "invalid_response") from None
        return dict(
            merchant=merchant,
            operations=operations,
            **state,
            can_edit=enabled,
            checked_at=datetime.now(timezone.utc),
            min_poll_interval_seconds=MIN_STATUS_POLL_INTERVAL_SECONDS,
        )

    # Classify outside read_scoped so the sandbox limiter first sees any 429
    # and a binding revoked during the final scope check cannot mask acceptance.
    try:
        return read_scoped(db, restaurant_id, "merchant", read)
    except (IfoodAPIError, IfoodPilotBlocked, ValueError) as exc:
        if store is None or not store.write_accepted:
            raise
        if isinstance(exc, IfoodAPIError):
            if exc.reason == "readback_mismatch":
                raise
            if exc.status == 429:
                raise IfoodAPIError("merchant", "readback_rate_limited", retry_after=exc.retry_after) from None
            if exc.reason == "timeout" or exc.status in (408, 504):
                raise IfoodAPIError("merchant", "readback_timeout") from None
        raise IfoodAPIError("merchant", "readback_failed") from None
