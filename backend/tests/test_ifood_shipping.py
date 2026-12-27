"""Synthetic Food Shipping previews. No requests outside MockTransport."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4
from types import SimpleNamespace

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError
from app.database import SessionLocal
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services import ifood_sandbox
from app.services.ifood_pilot import IfoodPilotBlocked
from app.services.ifood_readiness import _TEST_APP
from app.services.ifood_shipping import preview_shipping


@pytest.fixture
def quote(monkeypatch):
    rid, mid = 300_000_000 + uuid4().int % 1_000_000, str(uuid4())
    now = datetime.now(timezone.utc)
    data = dict(id=str(uuid4()), createdAt=now.isoformat(), expirationAt=(now + timedelta(minutes=2)).isoformat(),
                quote={"grossValue": 9.99, "discount": 1, "raise": 0.05, "netValue": 9.04},
                deliveryTime={"min": 900, "max": 1800})
    calls = []

    def handler(req):
        calls.append(req.url.path)
        if req.url.path.endswith("/token"):
            return httpx.Response(200, json=dict(accessToken="fixture", type="bearer", expiresIn=3600))
        assert req.method == "GET"
        if req.url.path == f"/merchant/v1.0/merchants/{mid}":
            return httpx.Response(200, json={"id": mid})
        assert req.url.path == f"/shipping/v1.0/merchants/{mid}/deliveryAvailabilities"
        assert dict(req.url.params) == {"latitude": "-23.55", "longitude": "-46.63"}
        return httpx.Response(200, json=data)

    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", mid)
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_TEST_APP))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "fixture")
    monkeypatch.setitem(ifood_sandbox._readers, "shipping", ifood_sandbox._SandboxReader())
    with httpx.Client(transport=httpx.MockTransport(handler)) as client, SessionLocal(restaurante_id=rid) as db:
        monkeypatch.setattr(ifood_sandbox, "httpx", SimpleNamespace(Client=lambda: client))
        db.add(Restaurante(id=rid, nome="Synthetic", account_type="test"))
        db.flush()
        binding = MarketplaceMerchantBinding(
            restaurante_id=rid, provider="ifood", merchant_id=mid,
            environment="test", authorization_status="authorized", active=True, auto_accept=False,
            authorized_modules={"order": True, "events": True, "merchant": True, "shipping": True},
        )
        db.add(binding)
        db.commit()
        yield db, rid, binding, data, calls


def test_shipping_sandbox_read_only(quote):
    db, rid, binding, data, calls = quote
    result = preview_shipping(db, rid, latitude=-23.55, longitude=-46.63)
    assert result.net == Decimal("9.04") and result.maximum_seconds == 1800
    assert data["id"] not in repr(result) and len(calls) == 3
    binding.authorized_modules = {"order": True, "events": True, "merchant": True}
    db.commit()
    with pytest.raises(IfoodPilotBlocked):
        preview_shipping(db, rid, latitude=-23.55, longitude=-46.63)
    assert len(calls) == 3


@pytest.mark.parametrize("issue", ["coordinates", "tenant", "production", "precision", "missing",
                                   "merchant", "total", "expired", "range"])
def test_invalid_shipping_cannot_generate_preview(quote, issue):
    db, rid, binding, data, calls = quote
    if issue == "merchant":
        data["merchantId"] = str(uuid4())
    elif issue == "precision":
        data["quote"]["grossValue"] = 9.991
    elif issue == "missing":
        del data["quote"]["discount"]
    elif issue == "total":
        data["quote"]["netValue"] = 8
    elif issue == "expired":
        data["expirationAt"] = data["createdAt"]
    elif issue == "range":
        data["deliveryTime"]["max"] = 100
    elif issue == "production":
        binding.environment = "production"
        db.commit()
    elif issue == "tenant":
        rid += 1
    error = (ValueError if issue == "coordinates" else IfoodPilotBlocked
             if issue in {"tenant", "production"} else IfoodAPIError)
    with pytest.raises(error):
        preview_shipping(db, rid, latitude=True if issue == "coordinates" else -23.55, longitude=-46.63)
    if issue in {"coordinates", "tenant", "production"}:
        assert not calls
