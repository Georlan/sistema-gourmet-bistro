"""Explicit operator requests in homologation only. No polling or presence."""
from datetime import datetime, timezone

from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.ifood_merchant import Merchant
from .ifood_sandbox import read_scoped


def snapshot(db, restaurant_id: int):
    def read(api, mid):
        store = Merchant(api, mid)
        try:
            operations = store.status()
            hours = store.hours()
            pauses = store.pauses(datetime.now(timezone.utc))
        except ValueError:
            raise IfoodAPIError("merchant", "invalid_response") from None
        return dict(operations=operations, hours=hours, pauses=pauses, checked_at=datetime.now(timezone.utc))

    return read_scoped(db, restaurant_id, "merchant", read)
