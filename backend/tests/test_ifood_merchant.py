import json
from datetime import datetime, timezone
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_merchant import Merchant, Pause, Shift, preview_day


def adapter(handler):
    def send(request):
        if request.url.path.endswith("/token"):
            return httpx.Response(200, json=dict(accessToken="fixture", type="bearer", expiresIn=3600))
        return handler(request)
    return Merchant(IfoodAPI(httpx.Client(transport=httpx.MockTransport(send)),
                             IfoodApplicationCredentials("fixture", "fixture")), uuid4())


def test_week_preserves_other_days_and_checks_readback():
    shifts = [dict(dayOfWeek=d, start="09:00:00", duration=60) for d in ("MONDAY", "WEDNESDAY", "FRIDAY")]
    writes = []

    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json={"shifts": [dict(id=str(i), **s) for i, s in enumerate(shifts)]})
        payload = json.loads(req.content)
        assert req.method == "PUT" and payload["storeId"] == str(store.mid)
        writes.append(payload)
        if len(writes) == 1:
            shifts[:] = payload["shifts"]
        return httpx.Response(201)

    store = adapter(handler)
    original = store.hours()
    change = Shift(dayOfWeek="WEDNESDAY", start="15:00:00", duration=75)
    preview = preview_day(original, "WEDNESDAY", [change])
    assert preview == [original[0], change, original[2]]
    assert store.update_day(original, "WEDNESDAY", [change]) == preview
    with pytest.raises(ValueError):
        store.update_day(original, "WEDNESDAY", [])
    with pytest.raises(ValueError):
        preview_day(original, "WEDNESDAY", [change, change])
    with pytest.raises(IfoodAPIError, match="readback"):
        store.update_day(preview, "WEDNESDAY", [])
    assert len(writes) == 2


def test_pause_overlap_expiry_and_delete():
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)
    rows = [dict(id="old", start="2026-12-26T10:00:00Z", end="2026-12-26T11:00:00Z", description="Teste")]

    def handler(req):
        if req.method == "POST":
            rows.append(dict(id="new", **json.loads(req.content)))
            return httpx.Response(201)
        if req.method == "DELETE":
            assert req.url.path.endswith("/interruptions/new")
            rows.pop()
            return httpx.Response(204)
        return httpx.Response(200, json=rows)

    store = adapter(handler)
    proposed = Pause(description="Teste", start="2026-12-27T10:00:00Z", end="2026-12-27T11:00:00Z")
    assert len(store.pause(proposed, now)) == 1
    with pytest.raises(ValueError):
        store.pause(proposed, now)
    with pytest.raises(ValueError):
        store.remove("old", now)
    assert store.remove("new", now) == []
