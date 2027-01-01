"""Durable, single-flight TEST interruption receipt; no provider requests here."""
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import text

from ..adapters.orders.ifood_merchant import ExistingPause, Pause, _iso_utc
from ..database import SessionLocal
from .ifood_channel_settings import _channel_bindings
from .ifood_pilot import IfoodPilotBlocked
from .ifood_sandbox import _scope
from .ifood_hours_receipt import guard_historical_receipts

_BLOCKED = frozenset({"sending", "pending", "uncertain", "conflict", "expired_unconfirmed"})
_STATES = _BLOCKED | {"matched", "rejected"}


def _now():
    return datetime.now(timezone.utc).isoformat()


def blocked(receipt):
    return bool(receipt and receipt.get("status") in _BLOCKED)


def public_receipt(receipt):
    if not receipt:
        return None
    return {name: receipt[name] for name in ("id", "status", "updated_at", "action")}


def canonical(rows):
    return sorted([dict(id=r.id, description=r.description, start=_iso_utc(r.start), end=_iso_utc(r.end))
                   for r in rows], key=lambda r: r["id"])


def proposal(pause):
    return dict(description=pause.description.strip(), start=_iso_utc(pause.start), end=_iso_utc(pause.end))


def _active(rows, now):
    return [r for r in rows if datetime.fromisoformat(r["end"].replace("Z", "+00:00")) > now]


def classify(receipt, rows, now):
    """Compare exact snapshots; disappearance after natural expiry is not proof."""
    if len({r.id for r in rows}) != len(rows):
        return "conflict", None
    target = receipt["target"]
    if datetime.fromisoformat(target["end"].replace("Z", "+00:00")) <= now:
        return "expired_unconfirmed", None
    before = _active(receipt["expected"], now)
    observed = _active(canonical(rows), now)
    if receipt["action"] == "resume":
        expected = [r for r in before if r["id"] != target["id"]]
        if observed == expected:
            return "matched", target["id"]
    else:
        candidates = [r for r in observed if (receipt.get("provider_id") is None or r["id"] == receipt["provider_id"])
                      and {k:r[k] for k in ("description", "start", "end")} == target]
        if len(candidates) == 1 and [r for r in observed if r["id"] != candidates[0]["id"]] == before:
            return "matched", candidates[0]["id"]
    if observed == before:
        return "pending", None
    return "conflict", None


class PauseReceiptRepository:
    def __init__(self, scope):
        self.scope = scope

    @contextmanager
    def _binding(self):
        rid = self.scope.config.restaurant_id
        with SessionLocal(restaurante_id=rid) as db:
            if db.get_bind().dialect.name == "sqlite":
                db.execute(text("BEGIN IMMEDIATE"))
            rows = _channel_bindings(db, rid, lock=True)
            if len(rows) != 1 or _scope("merchant", rid, rows[0]) != self.scope:
                raise IfoodPilotBlocked("merchant_binding_changed")
            guard_historical_receipts(db, self.scope, rows[0])
            yield rows[0]
            db.commit()

    def validate(self, receipt):
        if receipt is None:
            return None
        if (not isinstance(receipt, dict) or type(receipt.get("version")) is not int or receipt["version"] != 1
                or not isinstance(receipt.get("status"),str) or receipt.get("status") not in _STATES
                or receipt.get("action") not in ("pause", "resume")
                or not all(isinstance(receipt.get(k), str) and receipt[k] for k in
                           ("id", "fingerprint", "binding_revision", "merchant_id", "created_at", "updated_at"))):
            raise IfoodPilotBlocked("merchant_pause_receipt_unknown")
        if receipt["merchant_id"] != str(self.scope.config.merchant_id):
            raise IfoodPilotBlocked("merchant_pause_receipt_scope_changed")
        pid = receipt.get("provider_id")
        if pid is not None and (not isinstance(pid, str) or not pid.strip()):
            raise IfoodPilotBlocked("merchant_pause_receipt_invalid")
        try:
            rows = TypeAdapter(list[ExistingPause]).validate_python(receipt["expected"])
            if canonical(rows) != receipt["expected"] or len({r.id for r in rows}) != len(rows):
                raise ValueError()
            target = receipt["target"]
            if receipt["action"] == "pause":
                if proposal(Pause.model_validate(target)) != target:
                    raise ValueError()
            elif target not in receipt["expected"] or canonical([ExistingPause.model_validate(target)])[0] != target:
                raise ValueError()
        except (ValidationError, ValueError, KeyError, TypeError):
            raise IfoodPilotBlocked("merchant_pause_receipt_invalid") from None
        return receipt

    def read(self):
        with self._binding() as row:
            return self.validate(row.merchant_pause_receipt)

    def claim(self, fingerprint, before, target, action, *, previous_id=None, hours_previous_id=None):
        from .ifood_hours_receipt import HoursReceiptRepository, blocked as hours_blocked
        with self._binding() as row:
            current = self.validate(row.merchant_pause_receipt)
            if (current["id"] if current else None) != previous_id or blocked(current):
                raise ValueError("Há uma pausa sem confirmação.")
            hours = HoursReceiptRepository(self.scope)._validate(row.merchant_hours_receipt)
            if (hours["id"] if hours else None) != hours_previous_id or hours_blocked(hours):
                raise ValueError("O recibo do horário mudou ou há um horário sem confirmação.")
            receipt = {"version":1,"id":str(uuid4()),"merchant_id":str(self.scope.config.merchant_id),
                       "binding_revision":self.scope.revision.isoformat(),"fingerprint":fingerprint,
                       "expected":before,"target":target,"action":action,"provider_id":None,
                       "status":"sending","created_at":_now(),"updated_at":_now()}
            self.validate(receipt)
            row.merchant_pause_receipt = receipt
            return receipt

    def transition(self, receipt, status, *, from_status, provider_id=None):
        with self._binding() as row:
            current = self.validate(row.merchant_pause_receipt)
            if not current or current["id"] != receipt["id"]:
                raise ValueError("O recibo de pausa mudou.")
            if current["status"] != from_status:
                return current
            current = {**current,"status":status,"updated_at":_now()}
            if provider_id is not None:
                current["provider_id"] = provider_id
            self.validate(current)
            row.merchant_pause_receipt = current
            return current

    def reconcile(self, receipt, rows, now):
        if receipt and receipt["status"] == "pending":
            if receipt["binding_revision"] != self.scope.revision.isoformat():
                return self.transition(receipt,"conflict",from_status="pending")
            status, provider_id = classify(receipt,rows,now)
            if status != "pending":
                return self.transition(receipt,status,from_status="pending",provider_id=provider_id)
        return receipt
