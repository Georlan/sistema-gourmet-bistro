from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError
from app.database import SessionLocal
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services.ifood_channel_settings import save_ifood_connection_request
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from scripts.verify_ifood_grant import verify_grant


@pytest.mark.parametrize("result", [200, 401, 403, "changed"])
def test_manual_portal_approval_requires_matching_fresh_intent_and_oauth(monkeypatch, result):
    rid, mid = 700_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="production")
    for name, value in dict(
        ENVIRONMENT="production", KOMA_IFOOD_PILOT_ENABLED="0", KOMA_IFOOD_PILOT_PRESENCE="0",
        KOMA_IFOOD_PILOT_RESTAURANT_ID=str(rid), KOMA_IFOOD_PILOT_MERCHANT_ID=str(mid),
        KOMA_IFOOD_PILOT_ENVIRONMENT="production", KOMA_IFOOD_CLIENT_ID="test-commercial",
        KOMA_IFOOD_APPROVED_CLIENT_ID="test-commercial", KOMA_IFOOD_CLIENT_SECRET="fixture",
    ).items():
        monkeypatch.setenv(name, value)

    def pending(merchant):
        with SessionLocal(restaurante_id=rid) as db:
            if not db.get(Restaurante, rid):
                db.add(Restaurante(id=rid, nome="Synthetic grant"))
                db.flush()
            save_ifood_connection_request(db, restaurant_id=rid, merchant_id=str(merchant), environment="production")
            db.commit()

    pending(mid)
    calls = []

    def mock(_, request, **kwargs):
        assert request.url.path.endswith("/oauth/token")
        calls.append(request.method)
        if len(calls) == 2:
            if result == "changed":
                pending(uuid4())
            elif result != 200:
                return httpx.Response(result)
        return httpx.Response(200, json={"accessToken": "no-leak", "expiresIn": 600, "type": "bearer"})

    monkeypatch.setattr(httpx.Client, "send", mock)
    preview = verify_grant(cfg)
    assert not preview["vinculo_alterado"] and "no-leak" not in str(preview)
    with pytest.raises(IfoodPilotBlocked, match="stale"):
        verify_grant(cfg, approved_revision="antiga")
    revision = preview["revisao_pendente"]
    if result == 200:
        assert verify_grant(cfg, approved_revision=revision)["piloto"] == "desligado"
        with pytest.raises(IfoodPilotBlocked, match="single_pending"):
            verify_grant(cfg, approved_revision=revision)
    else:
        with pytest.raises(IfoodPilotBlocked if result == "changed" else IfoodAPIError):
            verify_grant(cfg, approved_revision=revision)
    assert calls == ["POST", "POST"]
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid).one()
        assert row.active == (result == 200)
        assert row.auto_accept is False
        if row.active:
            assert row.authorized_modules == {"order": True, "events": True}
