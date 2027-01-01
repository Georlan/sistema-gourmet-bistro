"""On-demand module reads for a single explicitly authorized FOOD sandbox."""
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from math import ceil
import os
from threading import Lock
from time import monotonic
from uuid import UUID

import httpx
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from ..database import SessionLocal
from ..models import MarketplaceMerchantBinding
from .ifood_channel_settings import _channel_bindings
from .ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from .ifood_readiness import _TEST_APP, pilot_credentials


@dataclass(frozen=True)
class _Scope:
    module: str
    config: IfoodPilotConfig
    credentials: IfoodApplicationCredentials
    binding_id: str
    revision: datetime


def _scope(module: str, rid: int, binding: MarketplaceMerchantBinding | None) -> _Scope:
    if (
        binding is None or binding.restaurante_id != rid or binding.environment != "test"
        or not binding.active or binding.auto_accept or binding.authorization_status != "authorized"
        or not isinstance(binding.authorized_modules, dict)
        or not all(binding.authorized_modules.get(m) is True for m in ("order", "events", "merchant", module))
        or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "test"
        or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(rid)
        or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != binding.merchant_id
    ):
        raise IfoodPilotBlocked("merchant_not_authorized")
    try:
        cfg = IfoodPilotConfig(rid, UUID(binding.merchant_id), environment="test")
    except ValueError:
        raise IfoodPilotBlocked("invalid_merchant") from None
    credentials = pilot_credentials(cfg)
    if credentials.client_id != str(_TEST_APP):
        raise IfoodPilotBlocked("sandbox_client_required")
    return _Scope(module, cfg, credentials, binding.id, binding.updated_at)


def can_query(module: str, rid: int, binding: MarketplaceMerchantBinding | None) -> bool:
    try:
        _scope(module, rid, binding)
    except IfoodPilotBlocked:
        return False
    return True


def _current(db: Session, rid: int, module: str, *, lock=False) -> _Scope:
    bindings = _channel_bindings(db, rid, lock=lock)
    return _scope(module, rid, bindings[0] if len(bindings) == 1 else None)


class _SandboxReader:
    """Share one token per revision. Never cache a response or an error body."""
    def __init__(self):
        self.lock = Lock()
        self.scope = None
        self.client = None
        self.retry_at = 0.0

    @contextmanager
    def open(self, scope: _Scope):
        def verify():
            with SessionLocal(restaurante_id=scope.config.restaurant_id) as db:
                if _current(db, scope.config.restaurant_id, scope.module) != scope:
                    raise IfoodPilotBlocked("merchant_binding_changed")

        if not self.lock.acquire(blocking=False):
            raise IfoodAPIError("merchant", "busy", status=429, retry_after="1")
        try:
            if self.scope != scope:
                if self.client:
                    self.client.close()
                self.client = IfoodAPI(httpx.Client(), scope.credentials, before_request=verify)
                self.scope = scope
                self.retry_at = 0.0
            remaining = ceil(self.retry_at - monotonic())
            if remaining > 0:
                raise IfoodAPIError("merchant", "rate_limited", status=429, retry_after=str(remaining))
            try:
                self.client.get_merchant(scope.config.merchant_id)
                yield self.client
            except IfoodAPIError as exc:
                if exc.status == 429:
                    self.retry_at = monotonic() + int(exc.retry_after or "30")
                raise
        finally:
            self.lock.release()


_readers = {module: _SandboxReader() for module in ("merchant", "catalog", "shipping", "review", "analytics")}


def read_scoped(db, rid, module, read, *, expected=None, with_scope=False):
    scope = _current(db, rid, module)
    mid = scope.config.merchant_id
    if expected is not None and str(mid) != expected:
        raise IfoodPilotBlocked("merchant_mismatch")
    db.rollback()
    with _readers[module].open(scope) as api:
        result = read(api, mid, scope) if with_scope else read(api, mid)
    if _current(db, rid, module, lock=module == "catalog") != scope:
        raise IfoodPilotBlocked("binding_changed")
    return result


def write_scoped(db, rid, module, write_fn, *, expected=None):
    """Executa escrita apenas em sandbox autorizado; bloqueia IDs comerciais protegidos."""
    if rid in {1, 6}:
        raise IfoodPilotBlocked("protected_restaurant_write_blocked")
    scope = _current(db, rid, module)
    if scope.config.environment != "test":
        raise IfoodPilotBlocked("commercial_write_blocked")
    mid = scope.config.merchant_id
    if expected is not None and str(mid) != expected:
        raise IfoodPilotBlocked("merchant_mismatch")
    db.rollback()
    with _readers[module].open(scope) as api:
        result = write_fn(api, mid)
    if _current(db, rid, module, lock=True) != scope:
        raise IfoodPilotBlocked("binding_changed")
    return result
