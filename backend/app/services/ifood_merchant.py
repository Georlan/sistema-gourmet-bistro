"""Explicit operator requests in homologation only. No polling or presence."""
import hashlib
import json
import os
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.ifood_merchant import MIN_STATUS_POLL_INTERVAL_SECONDS, Merchant, Pause, Shift, preview_day, week
from .ifood_pilot import IfoodPilotBlocked
from .ifood_hours_receipt import HoursReceiptRepository, blocked, public_receipt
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

    def read(api, mid, scope):
        nonlocal store
        store = Merchant(api, mid)
        repo = HoursReceiptRepository(scope)
        receipt = repo.read()

        def schedule(hours=None, pauses=None):
            hours = store.hours() if hours is None else hours
            pauses = sorted(store.pauses(datetime.now(timezone.utc)) if pauses is None else pauses, key=lambda p: p.id)
            content = [restaurant_id, str(mid), [row.model_dump(mode="json") for row in hours + pauses]]
            # The receipt ID is a generation nonce: an old revision cannot
            # resurrect after a legitimate A→B→A schedule cycle.
            if receipt:
                content.append(receipt["id"])
            revision = hashlib.sha256(json.dumps(content).encode()).hexdigest()
            return dict(hours=hours, pauses=pauses, revision=revision)

        try:
            merchant = store.details(getattr(api, "_last_merchant_details", None))
            state = schedule()
            receipt = repo.reconcile(receipt, [row.model_dump() for row in state["hours"]])
            if change:
                is_hours = isinstance(change, (DayChange, WeekChange))
                fingerprint = hashlib.sha256(change.model_dump_json().encode()).hexdigest() if is_hours else None
                replay_pending = (is_hours and receipt and receipt["status"] == "pending"
                                  and receipt["fingerprint"] == fingerprint)
                if blocked(receipt) and not replay_pending:
                    raise ValueError("Há uma alteração de horário sem confirmação.")
                if not replay_pending:
                    if state["revision"] != change.revision:
                        raise ValueError("A agenda mudou.")
                    now = datetime.now(timezone.utc)
                    if is_hours:
                        before = state["hours"]
                        target = (preview_day(before, change.day, change.shifts)
                                  if isinstance(change, DayChange) else week(change.shifts))
                        if target != before:
                            receipt = repo.claim(fingerprint, [row.model_dump() for row in before],
                                                 [row.model_dump() for row in target],
                                                 previous_id=receipt["id"] if receipt else None)
                            try:
                                store.submit_week(before, target)
                            except ValueError:
                                repo.transition(receipt, "rejected", from_status="sending")
                                raise
                            except IfoodAPIError as exc:
                                # Definitive 4xx rejection is safe to release. An ambiguous
                                # transmission may already have applied: never replay it.
                                status = ("uncertain" if exc.reason in ("write_timeout", "write_uncertain")
                                          else "rejected")
                                repo.transition(receipt, status, from_status="sending")
                                raise
                            receipt = repo.transition(receipt, "pending", from_status="sending")
                            # One immediate read, not a potentially 40s blocking wait.
                            observed = store.hours()
                            receipt = repo.reconcile(receipt, [row.model_dump() for row in observed])
                            if receipt["status"] == "conflict":
                                raise IfoodAPIError("opening-hours", "readback_mismatch")
                            state = schedule(hours=observed)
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
            can_edit=enabled and not blocked(receipt),
            hours_reconciliation=public_receipt(receipt),
            checked_at=datetime.now(timezone.utc),
            min_poll_interval_seconds=MIN_STATUS_POLL_INTERVAL_SECONDS,
        )

    # Classify outside read_scoped so the sandbox limiter first sees any 429
    # and a binding revoked during the final scope check cannot mask acceptance.
    try:
        return read_scoped(db, restaurant_id, "merchant", read, with_scope=True)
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
