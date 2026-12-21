"""Local preflight and OAuth failures. No HTTP, real credentials or shared store."""
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError
from app.database import SessionLocal
from app.models import (
    Categoria, MarketplaceCatalogLink, MarketplaceCatalogPendingItem,
    MarketplaceMerchantBinding, Produto, Restaurante, Usuario,
)
from app.services import ifood_cancellation as channel
from app.services.ifood_channel_settings import disconnect_ifood_channel, save_ifood_connection_request
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import diagnose_pilot, pilot_credentials, verify_preflight


@pytest.fixture
def pilot(monkeypatch):
    rid, mid = 90_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, True, environment="production", detail_recovery_verified=True)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome=f"QA {rid}", plano="premium"))
        db.flush()
        db.add(MarketplaceMerchantBinding(
            restaurante_id=rid, provider="ifood", merchant_id=str(mid), environment="production",
            active=True, auto_accept=False, authorization_status="authorized",
            authorized_modules={"order": True, "events": True},
        ))
        db.commit()

    # Never allow this synthetic configuration to reach a provider.
    monkeypatch.setattr(httpx.Client, "send", lambda *_a, **_kw: pytest.fail("Unexpected HTTP"))
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "production")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(mid))
    monkeypatch.setenv("KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED", "1")
    monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", "qa-commercial")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", "qa-commercial")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "qa-only")
    yield cfg
    channel._cached_api.cache_clear()


def test_preflight_is_read_only_scoped_and_reports_all_blockers_even_if_disabled(pilot, monkeypatch):
    rid, mid = pilot.restaurant_id, pilot.merchant_id

    def check():
        with SessionLocal(restaurante_id=rid) as db:
            result = diagnose_pilot(db, restaurant_id=rid, merchant_id=mid)
            assert not (db.new or db.dirty or db.deleted)
            assert all(s not in str(result) for s in ("qa-commercial", "qa-only", str(mid)))
            return result

    with monkeypatch.context() as patch:
        for name in ("PILOT_ENABLED", "CLIENT_SECRET", "DETAIL_RECOVERY_VERIFIED"):
            patch.delenv(f"KOMA_IFOOD_{name}")
        patch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(uuid4()))
        assert check()["bloqueios"] == [
            "desligado", "credencial_ausente", "escopo_divergente", "catalogo_pendente", "recuperacao_pendente",
        ]
        assert IfoodPilotConfig.from_environment() is None
    assert check()["estado"] == "catalogo_pendente"
    with SessionLocal(restaurante_id=rid) as db:
        with pytest.raises(IfoodPilotBlocked, match="catalogo_pendente"):
            verify_preflight(db, pilot)
        category = Categoria(id=f"cat-{rid}", restaurante_id=rid, nome="QA")
        db.add(category)
        db.flush()
        product = Produto(id=f"prod-{rid}", restaurante_id=rid, categoria_id=category.id, nome="QA", preco=10)
        db.add(product)
        link = MarketplaceCatalogLink(
            restaurante_id=rid, provider="ifood", merchant_id=str(uuid4()),
            external_path_key=str(uuid4()), item_kind="product", local_id=product.id,
        )
        db.add(link)
        db.commit()
        assert check()["estado"] == "catalogo_pendente"
        link.merchant_id = str(mid)
        db.commit()
        assert check()["estado"] == "operador_ausente"
        with pytest.raises(IfoodPilotBlocked, match="operador_ausente"):
            verify_preflight(db, pilot)
        db.add(Usuario(restaurante_id=rid, nome="Operadora", email=f"qa{rid}@example.test",
                       senha_hash="x", role="caixa", cargo="caixa", status="ativo"))
        db.commit()
        verify_preflight(db, pilot)
        assert check()["estado"] == "pronto_para_piloto"
        db.add(MarketplaceCatalogPendingItem(
            restaurante_id=rid, provider="ifood", merchant_id=str(mid), external_path_key=str(uuid4()),
            item_kind="product", external_name="QA", error_code="missing_link", status="pending",
        ))
        db.commit()
        assert check()["estado"] == "catalogo_pendente"
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(mid)).one()
        row.authorized_modules = {"order": "false", "events": True}
        db.commit()
        assert check()["estado"] == "loja_nao_autorizada"


def test_credential_scope_and_recovery_proof_cannot_be_inferred(pilot, monkeypatch):
    with monkeypatch.context() as patch:
        patch.delenv("KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED")
        with pytest.raises(IfoodPilotBlocked, match="official_detail_recovery_required"):
            IfoodPilotConfig.from_environment()
        with pytest.raises(IfoodAPIError, match="official_detail_recovery_required"):
            channel.application_api()
    for client, pin in [
        ("another-app", "qa-commercial"),
        ("qa-commercial", ""),
        ("8bc6826f-3cef-4738-a04c-7dfa57214f07", "8bc6826f-3cef-4738-a04c-7dfa57214f07"),
    ]:
        monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", client)
        monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", pin)
        with pytest.raises(IfoodPilotBlocked, match="credencial_divergente"):
            pilot_credentials(pilot)
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    with pytest.raises(IfoodAPIError, match="credencial_divergente"):
        channel.application_api()


@pytest.mark.parametrize("status,attempts", [(401, 2), (403, 1)])
def test_denial_disables_only_this_authorization_and_reapproval_needs_fresh_token(
    pilot, monkeypatch, status, attempts,
):
    rid, mid = pilot.restaurant_id, pilot.merchant_id
    requests = []
    denial = True

    def send(_client, request, **_kwargs):
        if request.url.path.endswith("/oauth/token"):
            requests.append("auth")
            return httpx.Response(200, json={"type": "bearer", "accessToken": "qa-token", "expiresIn": 3600})
        requests.append("post")
        return httpx.Response(status if denial else 202, text="never-persist-this")

    monkeypatch.setattr(httpx.Client, "send", send)
    old = channel.application_api()
    with pytest.raises(IfoodAPIError) as exc:
        old.confirm_order(uuid4())
    assert exc.value.status == status
    assert requests == ["auth", "post"] * attempts
    ref = SimpleNamespace(restaurante_id=rid, merchant_id=str(mid), created_at=datetime.now(timezone.utc))
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(mid)).one()
        assert not row.active and row.authorization_status == "action_required"
        assert "never-persist-this" not in row.last_sync_error
        with pytest.raises(IfoodAPIError, match="inactive_binding"):
            channel.require_active_binding(db, ref)
        save_ifood_connection_request(db, restaurant_id=rid, merchant_id=str(mid), environment="production")
        db.commit()
        assert not row.active and row.authorization_status == "pending"
        with pytest.raises(IfoodAPIError, match="inactive_binding"):
            channel.application_api()

        # Only the trusted authorization process can confirm the same merchant again.
        row.active = True
        row.authorization_status = "authorized"
        row.authorized_modules = {"events": True, "order": True}
        row.updated_at = datetime.now(timezone.utc)
        db.commit()
        denial = False
        with pytest.raises(IfoodAPIError, match="order_predates_authorization"):
            channel.require_active_binding(db, ref)
        with pytest.raises(IfoodAPIError, match="authorization_changed"):
            old.confirm_order(uuid4())
        assert requests == ["auth", "post"] * attempts
        new = channel.application_api()
        new.confirm_order(uuid4())
        assert channel.application_api() is new
        new.confirm_order(uuid4())
        assert requests == ["auth", "post"] * attempts + ["auth", "post", "post"]
        disconnect_ifood_channel(db, restaurant_id=rid)
        save_ifood_connection_request(db, restaurant_id=rid, merchant_id=str(uuid4()), environment="production")
        db.commit()
        with pytest.raises(IfoodAPIError, match="inactive_binding"):
            new.confirm_order(uuid4())
        assert not row.active and not any(row.authorized_modules.values())
        old.close()
        new.close()


@pytest.mark.parametrize("status", [401, 403])
def test_old_response_cannot_refresh_or_disarm_a_new_authorization(pilot, monkeypatch, status):
    calls = []

    def send(_client, request, **_kwargs):
        calls.append(request.url.path)
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={"type": "bearer", "accessToken": "qa-token", "expiresIn": 60})
        # Trusted reauthorization happens while the previous request is in flight.
        with SessionLocal(restaurante_id=pilot.restaurant_id) as db:
            row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(pilot.merchant_id)).one()
            row.updated_at = datetime.now(timezone.utc)
            db.commit()
        return httpx.Response(status)

    monkeypatch.setattr(httpx.Client, "send", send)
    api = channel.application_api(before_request=lambda: None)
    try:
        with pytest.raises(IfoodAPIError) as refused:
            api.poll_events([pilot.merchant_id])
        assert refused.value.reason == ("authorization_changed" if status == 401 else "forbidden")
        assert len(calls) == 2
        with SessionLocal(restaurante_id=pilot.restaurant_id) as db:
            row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(pilot.merchant_id)).one()
            assert row.active and row.authorization_status == "authorized"
    finally:
        api.close()
