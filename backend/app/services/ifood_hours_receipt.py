"""One durable, tenant-bound receipt for the latest sandbox Merchant hours write.

A claim is committed before any upstream PUT; reads never replay a write.
Accepted but stale reads remain pending. A crash/ambiguous send or conflicting
read is intentionally fail-closed, requiring supervised resolution.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import text
from pydantic import TypeAdapter, ValidationError

from ..adapters.orders.ifood_merchant import Shift, week

from ..database import SessionLocal
from ..models import MarketplaceMerchantBinding
from .ifood_channel_settings import _channel_bindings
from .ifood_pilot import IfoodPilotBlocked
from .ifood_sandbox import _scope

_BLOCKED = frozenset({"sending", "pending", "uncertain", "conflict"})
_STATES = _BLOCKED | {"matched", "rejected"}


def _now():
    return datetime.now(timezone.utc).isoformat()


def blocked(receipt):
    return bool(receipt and receipt.get("status") in _BLOCKED)


def public_receipt(receipt):
    if not receipt:
        return None
    return {name: receipt[name] for name in ("id", "status", "updated_at")}


def guard_historical_receipts(db, scope, current):
    """Revocation stays possible, but re-pairing cannot erase an uncertain send.

    The current binding is already locked; the historical rows are scoped to
    the exact same tenant, provider, TEST merchant, never another unit.
    """
    from .ifood_pause_receipt import PauseReceiptRepository, blocked as pause_blocked
    historical = db.query(MarketplaceMerchantBinding).filter(
        MarketplaceMerchantBinding.restaurante_id == scope.config.restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.merchant_id == str(scope.config.merchant_id),
        MarketplaceMerchantBinding.environment == "test",
        MarketplaceMerchantBinding.id != current.id,
    ).with_for_update().all()
    for row in historical:
        # Unknown or malformed receipts fail closed as on the current binding.
        hours = HoursReceiptRepository(scope)._validate(row.merchant_hours_receipt)
        pause = PauseReceiptRepository(scope).validate(row.merchant_pause_receipt)
        if blocked(hours) or pause_blocked(pause):
            raise IfoodPilotBlocked("merchant_historical_receipt_unresolved")


class HoursReceiptRepository:
    def __init__(self, scope):
        self.scope = scope

    @contextmanager
    def _binding(self):
        rid = self.scope.config.restaurant_id
        with SessionLocal(restaurante_id=rid) as db:
            # SQLite only for isolated development; PostgreSQL uses row lock/RLS.
            if db.get_bind().dialect.name == "sqlite":
                db.execute(text("BEGIN IMMEDIATE"))
            rows = _channel_bindings(db, rid, lock=True)
            if len(rows) != 1 or _scope("merchant", rid, rows[0]) != self.scope:
                raise IfoodPilotBlocked("merchant_binding_changed")
            guard_historical_receipts(db, self.scope, rows[0])
            yield rows[0]
            db.commit()

    def read(self):
        with self._binding() as row:
            return self._validate(row.merchant_hours_receipt)

    def _validate(self, receipt):
        if receipt is None:
            return None
        # Unknown versions cannot be overwritten by an older code deployment.
        if (not isinstance(receipt, dict) or type(receipt.get("version")) is not int or receipt["version"] != 1
                or not isinstance(receipt.get("status"), str) or receipt["status"] not in _STATES
                or not all(isinstance(receipt.get(key), str) and receipt[key] for key in
                           ("id", "fingerprint", "binding_revision", "merchant_id", "created_at", "updated_at"))):
            raise IfoodPilotBlocked("merchant_hours_receipt_unknown")
        if receipt.get("merchant_id") != str(self.scope.config.merchant_id):
            raise IfoodPilotBlocked("merchant_hours_receipt_scope_changed")
        try:
            for key in ("expected", "target"):
                rows = week(TypeAdapter(list[Shift]).validate_python(receipt.get(key)))
                if [row.model_dump() for row in rows] != receipt[key]:
                    raise ValueError("snapshot not canonical")
        except (ValidationError, ValueError, KeyError):
            raise IfoodPilotBlocked("merchant_hours_receipt_invalid") from None
        return receipt

    def claim(self, fingerprint, expected, target, *, previous_id=None, pause_previous_id=None):
        with self._binding() as row:
            current = self._validate(row.merchant_hours_receipt)
            if (current["id"] if current else None) != previous_id or blocked(current):
                raise ValueError("Há uma alteração de horário sem confirmação.")
            from .ifood_pause_receipt import PauseReceiptRepository, blocked as pause_blocked
            pause = PauseReceiptRepository(self.scope).validate(row.merchant_pause_receipt)
            if (pause["id"] if pause else None) != pause_previous_id or pause_blocked(pause):
                raise ValueError("O recibo da pausa mudou ou há uma pausa sem confirmação.")
            receipt = {
                "version": 1, "id": str(uuid4()), "merchant_id": str(self.scope.config.merchant_id),
                "binding_revision": self.scope.revision.isoformat(), "fingerprint": fingerprint,
                "expected": expected, "target": target,
                "status": "sending", "created_at": _now(), "updated_at": _now(),
            }
            row.merchant_hours_receipt = receipt
            return receipt

    def transition(self, receipt, status, *, from_status):
        with self._binding() as row:
            current = self._validate(row.merchant_hours_receipt)
            if not current or current["id"] != receipt["id"]:
                raise ValueError("O recibo de horário mudou.")
            if current["status"] != from_status:
                # A simultaneous read may have already completed reconciliation.
                return current
            current = {**current, "status": status, "updated_at": _now()}
            row.merchant_hours_receipt = current
            return current

    def reconcile(self, receipt, observed):
        if receipt and receipt["status"] == "pending":
            if receipt["binding_revision"] != self.scope.revision.isoformat():
                return self.transition(receipt, "conflict", from_status="pending")
            if observed == receipt["target"]:
                return self.transition(receipt, "matched", from_status="pending")
            if observed != receipt["expected"]:
                return self.transition(receipt, "conflict", from_status="pending")
        return receipt
