from contextlib import nullcontext
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes import restaurant_features as features


def test_public_schedule_exposes_operational_zone_without_changing_admin_contract(monkeypatch):
    app = FastAPI()
    app.include_router(features.router)
    session = object()
    app.dependency_overrides[features.get_db] = lambda: session
    monkeypatch.setattr(features, "OPERATIONAL_TIMEZONE", ZoneInfo("America/Manaus"))
    monkeypatch.setattr(features, "resolve_restaurant_id", lambda value, slug, db: int(value))
    monkeypatch.setattr(features, "tenant_session_scope", lambda db, rid: nullcontext())
    monkeypatch.setattr(
        features, "has_capability",
        lambda db, rid, capability: db is session and rid == 991 and capability == "scheduled_orders",
    )
    with TestClient(app) as client:
        for tenant, enabled in [(991, True), (992, False)]:
            response = client.get("/api/restaurant-features/public/scheduled-orders", params={"restaurante_id": tenant})
            assert response.status_code == 200
            assert response.json() == {"enabled": enabled, "time_zone": "America/Manaus"}
    assert features.FeatureToggleResponse(enabled=True).model_dump() == {"enabled": True}
