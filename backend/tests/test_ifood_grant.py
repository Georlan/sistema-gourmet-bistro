from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError
from app.database import SessionLocal, engine
from app.models import IfoodOnboardingRequest, MarketplaceMerchantBinding, Restaurante
from app.services import ifood_onboarding as onboarding
from app.services.ifood_channel_settings import save_ifood_connection_request
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from scripts.verify_ifood_grant import verify_grant


def _configure(monkeypatch, rid, mid):
    for name, value in dict(
        ENVIRONMENT="production", KOMA_IFOOD_PILOT_ENABLED="0", KOMA_IFOOD_PILOT_PRESENCE="0",
        KOMA_IFOOD_PILOT_RESTAURANT_ID=str(rid), KOMA_IFOOD_PILOT_MERCHANT_ID=str(mid),
        KOMA_IFOOD_PILOT_ENVIRONMENT="production", KOMA_IFOOD_CLIENT_ID="test-commercial",
        KOMA_IFOOD_APPROVED_CLIENT_ID="test-commercial", KOMA_IFOOD_CLIENT_SECRET="fixture",
    ).items():
        monkeypatch.setenv(name, value)


@pytest.mark.parametrize("result", [200, 401, 403, "changed"])
def test_manual_portal_approval_requires_matching_fresh_intent_and_oauth(monkeypatch, result):
    rid, mid = 700_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="production")
    _configure(monkeypatch, rid, mid)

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


@pytest.fixture
def verified_store(monkeypatch):
    rid, mid = 700_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="production")
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="QA", slug=f"grant-{rid}"))
        db.flush()
        request = onboarding.create_or_reuse_existing_request(
            db, restaurante_id=rid, contact_name="QA", contact_email="qa@example.test",
            contact_phone="", cnpj="11222333000181", merchant_id=str(mid),
        )
        request_id = request.id
        db.commit()
    for action in ("mark_requested", "record_approval", "verify"):
        with SessionLocal() as db:
            onboarding.transition(
                db, request_id, actor="QA", action=action, evidence="Fixture local de teste",
                merchant_id=str(mid), modules={"events": True, "order": True},
            )
            db.commit()

    _configure(monkeypatch, rid, mid)
    return cfg, request_id


def _oauth_response():
    return httpx.Response(200, json={"type": "bearer", "accessToken": "fixture", "expiresIn": 600})


@pytest.mark.parametrize("change", ["none", "revoked", "denied", "presence"])
def test_verified_onboarding_oauth_requires_separate_fresh_confirmation(verified_store, monkeypatch, change):
    cfg, request_id = verified_store
    calls = []

    def oauth(_, request, **kwargs):
        assert request.method == "POST" and request.url.path == "/authentication/v1.0/oauth/token"
        calls.append(request.method)
        if len(calls) == 2:
            if change == "revoked":
                with SessionLocal() as db:
                    onboarding.transition(
                        db, request_id, actor="QA", action="revoke", evidence="Revogação durante OAuth",
                    )
                    db.commit()
            if change == "denied":
                return httpx.Response(403)
            if change == "presence":
                monkeypatch.setenv("KOMA_IFOOD_PILOT_PRESENCE", "1")
        return _oauth_response()

    monkeypatch.setattr(httpx.Client, "send", oauth)
    preview = verify_grant(cfg)
    assert preview["vinculo_alterado"] is False
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row = db.get(MarketplaceMerchantBinding, db.get(IfoodOnboardingRequest, request_id).binding_id)
        assert row.active is False and row.auto_accept is False
        modules = row.authorized_modules.copy()
    with pytest.raises(IfoodPilotBlocked, match="stale"):
        verify_grant(cfg, approved_revision="outra revisão")
    if change == "none":
        assert verify_grant(cfg, approved_revision=preview["revisao_pendente"])["piloto"] == "desligado"
        with pytest.raises(IfoodPilotBlocked):
            verify_grant(cfg)
    else:
        with pytest.raises(IfoodAPIError if change == "denied" else IfoodPilotBlocked):
            verify_grant(cfg, approved_revision=preview["revisao_pendente"])
    assert len(calls) == 2
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        req = db.get(IfoodOnboardingRequest, request_id)
        row = db.get(MarketplaceMerchantBinding, req.binding_id)
        assert row.active is (change == "none") and not row.auto_accept
        assert row.authorized_modules == modules
        assert req.status == (onboarding.STATUS_CANCELLED if change == "revoked" else onboarding.STATUS_VERIFIED)
        assert IfoodPilotConfig.from_environment() is None


@pytest.mark.parametrize("change", ["modules", "request", "unit", "auto_accept", "environment"])
def test_inactive_binding_alone_cannot_authorize_oauth(verified_store, monkeypatch, change):
    cfg, request_id = verified_store
    monkeypatch.setattr(httpx.Client, "send", lambda *a, **kw: pytest.fail("OAuth antes da verificação"))
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        req = db.get(IfoodOnboardingRequest, request_id)
        binding = db.get(MarketplaceMerchantBinding, req.binding_id)
        if change == "modules":
            binding.authorized_modules = {"events": True, "order": "true"}
        elif change == "request":
            req.binding_id = None
        elif change == "unit":
            req.merchant_id = str(uuid4())
        elif change == "auto_accept":
            binding.auto_accept = True
        else:
            binding.environment = "test"
        db.commit()
    with pytest.raises(IfoodPilotBlocked):
        verify_grant(cfg)


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="Requer bloqueio de linha do PG17")
def test_verified_revision_can_be_confirmed_only_once(verified_store, monkeypatch):
    cfg, _ = verified_store
    monkeypatch.setattr(httpx.Client, "send", lambda *a, **kw: _oauth_response())
    revision = verify_grant(cfg)["revisao_pendente"]
    simultaneous = Barrier(2)

    def oauth(*args, **kwargs):
        simultaneous.wait(timeout=10)
        return _oauth_response()

    monkeypatch.setattr(httpx.Client, "send", oauth)

    def confirm(_):
        try:
            return verify_grant(cfg, approved_revision=revision)["vinculo_alterado"]
        except IfoodPilotBlocked as exc:
            assert str(exc) == "single_pending_binding_required"
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(confirm, range(2))) == [False, True]
