from uuid import uuid4

import httpx
import pytest

from app.database import SessionLocal
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services.ifood_channel_settings import save_ifood_connection_request
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import _COMMERCIAL_APP, _TEST_APP
from scripts.activate_ifood_test_binding import activate_test_binding


def _configure(monkeypatch, rid, mid):
    for name, value in dict(
        ENVIRONMENT="test",
        KOMA_IFOOD_PILOT_ENABLED="0",
        KOMA_IFOOD_PILOT_PRESENCE="0",
        KOMA_IFOOD_PILOT_RESTAURANT_ID=str(rid),
        KOMA_IFOOD_PILOT_MERCHANT_ID=str(mid),
        KOMA_IFOOD_PILOT_ENVIRONMENT="test",
        KOMA_IFOOD_CLIENT_ID=str(_TEST_APP),
        KOMA_IFOOD_APPROVED_CLIENT_ID=str(_COMMERCIAL_APP),
        KOMA_IFOOD_CLIENT_SECRET="fixture-secret",
    ).items():
        monkeypatch.setenv(name, value)


def _pending(rid, mid, *, environment="test"):
    with SessionLocal(restaurante_id=rid) as db:
        if not db.get(Restaurante, rid):
            db.add(Restaurante(id=rid, nome="Synthetic iFood TEST", slug=f"ifood-test-{rid}"))
            db.flush()
        row = save_ifood_connection_request(
            db, restaurant_id=rid, merchant_id=str(mid), environment=environment
        )
        db.commit()
        return row.id


def _oauth(monkeypatch, calls):
    def mock(_, request, **kwargs):
        assert request.method == "POST"
        assert request.url.path == "/authentication/v1.0/oauth/token"
        calls.append(request.method)
        return httpx.Response(
            200, json={"type": "bearer", "accessToken": "no-leak", "expiresIn": 600}
        )

    monkeypatch.setattr(httpx.Client, "send", mock)


def test_dry_run_apply_and_rollback_require_exact_revision(monkeypatch):
    rid, mid = 800_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="test")
    _configure(monkeypatch, rid, mid)
    binding_id = _pending(rid, mid)
    calls = []
    _oauth(monkeypatch, calls)

    preview = activate_test_binding(cfg)
    assert preview["estado"] == "dry_run"
    assert preview["vinculo_alterado"] is False
    assert preview["antes"]["active"] is False
    assert preview["antes"]["authorization_status"] == "pending"
    assert preview["depois_previsto"]["active"] is True
    assert preview["depois_previsto"]["authorization_status"] == "authorized"
    assert preview["depois_previsto"]["auto_accept"] is False
    assert preview["depois_previsto"]["authorized_modules"]["events"] is True
    assert preview["depois_previsto"]["authorized_modules"]["order"] is True
    assert "fixture-secret" not in str(preview)
    assert "no-leak" not in str(preview)
    with SessionLocal(restaurante_id=rid) as db:
        row = db.get(MarketplaceMerchantBinding, binding_id)
        assert row.active is False
        assert row.authorization_status == "pending"

    with pytest.raises(IfoodPilotBlocked, match="stale"):
        activate_test_binding(cfg, approved_revision="antiga")

    applied = activate_test_binding(cfg, approved_revision=preview["revisao"])
    assert applied["estado"] == "aplicado"
    assert applied["depois"]["active"] is True
    assert applied["depois"]["authorization_status"] == "authorized"
    assert applied["depois"]["auto_accept"] is False
    assert applied["piloto"] == "desligado"

    rollback_preview = activate_test_binding(cfg, deactivate=True)
    assert rollback_preview["estado"] == "dry_run"
    assert rollback_preview["depois_previsto"]["active"] is False
    assert rollback_preview["depois_previsto"]["authorization_status"] == "pending"
    rolled_back = activate_test_binding(
        cfg, approved_revision=rollback_preview["revisao"], deactivate=True
    )
    assert rolled_back["depois"]["active"] is False
    assert rolled_back["depois"]["authorization_status"] == "pending"
    assert rolled_back["depois"]["authorized_modules"]["events"] is True
    assert rolled_back["depois"]["authorized_modules"]["order"] is True
    assert calls == ["POST"] * 5


@pytest.mark.parametrize("rid", [1, 6])
def test_protected_tenants_are_refused(rid):
    with pytest.raises(IfoodPilotBlocked, match="pilot_tenant_not_eligible"):
        IfoodPilotConfig(rid, uuid4(), environment="test")


@pytest.mark.parametrize(
    "change",
    ["production", "merchant", "modules", "auto_accept", "pilot_enabled", "commercial_client"],
)
def test_unsafe_scope_or_binding_is_refused_before_oauth(monkeypatch, change):
    rid, mid = 800_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="test")
    _configure(monkeypatch, rid, mid)
    binding_id = _pending(rid, mid, environment="production" if change == "production" else "test")
    monkeypatch.setattr(
        httpx.Client, "send", lambda *a, **kw: pytest.fail("OAuth antes da trava")
    )
    if change == "production":
        monkeypatch.setenv("ENVIRONMENT", "production")
    elif change == "pilot_enabled":
        monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    elif change == "commercial_client":
        monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_COMMERCIAL_APP))
    else:
        with SessionLocal(restaurante_id=rid) as db:
            row = db.get(MarketplaceMerchantBinding, binding_id)
            if change == "merchant":
                row.merchant_id = str(uuid4())
            elif change == "modules":
                row.authorized_modules = {}
            else:
                row.auto_accept = True
            db.commit()
    with pytest.raises(IfoodPilotBlocked):
        activate_test_binding(cfg)
    with SessionLocal(restaurante_id=rid) as db:
        row = db.get(MarketplaceMerchantBinding, binding_id)
        assert row.active is False


def test_bootstrap_refuses_production_before_writing(monkeypatch):
    from scripts.bootstrap_ifood_test_bench import bootstrap_test_bench

    rid, mid = 800_000 + int(uuid4().hex[:6], 16), uuid4()
    _configure(monkeypatch, rid, mid)
    monkeypatch.setenv("ENVIRONMENT", "production")
    with pytest.raises(IfoodPilotBlocked, match="homologation"):
        bootstrap_test_bench(IfoodPilotConfig(rid, mid, environment="test"))
