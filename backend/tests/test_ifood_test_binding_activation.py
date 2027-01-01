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
            db.add(Restaurante(id=rid, nome="Synthetic iFood TEST", slug=f"ifood-test-{rid}", account_type="test"))
            db.flush()
        row = save_ifood_connection_request(
            db, restaurant_id=rid, merchant_id=str(mid), environment=environment
        )
        db.commit()
        return row.id


def _oauth(monkeypatch, calls, *, marker="TEST"):
    def mock(_, request, **kwargs):
        calls.append(request.method)
        if request.method=="POST":
            assert request.url.path == "/authentication/v1.0/oauth/token"
            return httpx.Response(200,json={"type":"bearer","accessToken":"no-leak","expiresIn":600})
        assert request.method=="GET"
        mid=request.url.path.rsplit("/",1)[-1]
        assert request.url.path==f"/merchant/v1.0/merchants/{mid}"
        return httpx.Response(200,json={"id":mid,"test":marker})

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
    assert preview["depois_previsto"]["authorized_modules"]["merchant"] is True
    assert preview["depois_previsto"]["authorized_modules"]["catalog"] is True
    assert "fixture-secret" not in str(preview)
    assert "no-leak" not in str(preview)
    assert calls == ["POST","GET"]
    with SessionLocal(restaurante_id=rid) as db:
        row = db.get(MarketplaceMerchantBinding, binding_id)
        assert row.active is False
        assert row.authorization_status == "pending"

    with pytest.raises(IfoodPilotBlocked, match="stale"):
        activate_test_binding(cfg, approved_revision="antiga")
    # Revisão stale é recusada antes de usar a credencial: sem nova chamada OAuth.
    assert calls == ["POST","GET"]

    applied = activate_test_binding(cfg, approved_revision=preview["revisao"])
    assert applied["estado"] == "aplicado"
    assert applied["depois"]["active"] is True
    assert applied["depois"]["authorization_status"] == "authorized"
    assert applied["depois"]["auto_accept"] is False
    assert applied["piloto"] == "desligado"
    assert calls == ["POST","GET"] * 2

    rollback_preview = activate_test_binding(cfg, deactivate=True)
    assert rollback_preview["estado"] == "dry_run"
    assert rollback_preview["depois_previsto"]["active"] is False
    assert rollback_preview["depois_previsto"]["authorization_status"] == "pending"
    assert calls == ["POST","GET"] * 2 + ["POST"]
    rolled_back = activate_test_binding(
        cfg, approved_revision=rollback_preview["revisao"], deactivate=True
    )
    assert rolled_back["depois"]["active"] is False
    assert rolled_back["depois"]["authorization_status"] == "pending"
    assert rolled_back["depois"]["authorized_modules"]["events"] is True
    assert rolled_back["depois"]["authorized_modules"]["order"] is True
    assert rolled_back["depois"]["authorized_modules"]["merchant"] is True
    assert rolled_back["depois"]["authorized_modules"]["catalog"] is True
    # 4 validações OAuth: dry-run, apply, dry-run rollback e rollback.
    # A tentativa com revisão stale não chama OAuth (assert acima).
    assert calls == ["POST","GET"] * 2 + ["POST","POST"]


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


def _bench_tenant(rid, mid, *, modules=None):
    from app.models import Cardapio, Categoria, Produto, Usuario

    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="Bench", slug=f"bench-{rid}", account_type="test"))
        db.flush()
        db.add(Usuario(
            id=f"op-{rid}", restaurante_id=rid, nome="Operador",
            email=f"ifood-test-bench-{rid}@koma.local", role="admin", cargo="admin",
            status="ativo",
        ))
        db.add(Cardapio(
            id=f"menu-{rid}", restaurante_id=rid, nome="Sintético",
            identificador="ifood-test-bench",
        ))
        db.add(Categoria(id=f"cat-{rid}", restaurante_id=rid, nome="Categoria"))
        db.add(MarketplaceMerchantBinding(
            id=f"bind-{rid}", restaurante_id=rid, provider="ifood",
            merchant_id=str(mid), environment="test", active=True,
            auto_accept=False, authorization_status="authorized",
            authorized_modules=modules or {
                "order": True, "events": True, "merchant": True, "catalog": True,
            },
        ))
        db.commit()


def test_catalog_import_is_idempotent_and_keeps_local_price(monkeypatch):
    from app.models import Cardapio, Categoria, MarketplaceCatalogLink, Produto
    from scripts import import_ifood_test_catalog as bench

    rid, mid, external = 800_000 + int(uuid4().hex[:6], 16), uuid4(), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="test")
    _configure(monkeypatch, rid, mid)
    _bench_tenant(rid, mid)
    monkeypatch.setattr(bench, "_require_bench_scope", lambda cfg: None)
    state = {"applied": False}

    def fake_import(db, restaurant_id, merchant_id, *, selection=None, operator_id=None):
        if selection is None:
            bucket = "existing" if state["applied"] else "new"
            return {
                "catalog_id": "catalog-test", "preview_id": "preview-test",
                "new": [{"external_path_key": str(external), "name": "Item"}] if bucket == "new" else [],
                "existing": [{"external_path_key": str(external), "name": "Item"}] if bucket == "existing" else [],
                "conflicts": [], "unavailable": [], "unlinked": [], "updates": [],
            }
        assert selection.external_path_keys == [str(external)]
        db.add(Produto(
            id=f"prod-{rid}", restaurante_id=rid, categoria_id=f"cat-{rid}",
            nome="Item", preco=21.0, ativo=False,
        ))
        db.add(MarketplaceCatalogLink(
            id=f"link-{rid}", restaurante_id=rid, provider="ifood",
            merchant_id=str(mid), external_path_key=str(external),
            item_kind="product", local_id=f"prod-{rid}",
        ))
        db.flush()
        state["applied"] = True
        return {"created": 1}

    monkeypatch.setattr(bench, "import_food", fake_import)
    first = bench.import_test_catalog(cfg)
    second = bench.import_test_catalog(cfg)
    assert first["estado"] == second["estado"] == "catalogo_importado"
    assert first["criados"] == 1 and second["criados"] == 0
    assert second["contagens"]["existing"] == 1
    with SessionLocal(restaurante_id=rid) as db:
        product = db.query(Produto).filter_by(restaurante_id=rid).one()
        assert product.ativo is True
        assert product.cardapio_id == f"menu-{rid}"
        assert float(product.preco) == 21.0  # snapshot do pedido não reescreve preço local


@pytest.mark.parametrize("bucket", ["conflicts", "unavailable", "unlinked", "updates"])
def test_catalog_import_fails_closed_on_blockers(monkeypatch, bucket):
    from scripts import import_ifood_test_catalog as bench

    rid, mid = 800_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="test")
    _configure(monkeypatch, rid, mid)
    _bench_tenant(rid, mid)
    monkeypatch.setattr(bench, "_require_bench_scope", lambda cfg: None)
    preview = {
        "catalog_id": "catalog-test", "preview_id": "preview-test",
        "new": [], "existing": [], "conflicts": [], "unavailable": [],
        "unlinked": [], "updates": [],
    }
    preview[bucket] = [{
        "external_path_key": str(uuid4()), "name": "Item", "reason": "requires_review",
    }]
    monkeypatch.setattr(bench, "import_food", lambda *a, **kw: preview)
    report = bench.import_test_catalog(cfg)
    assert report["estado"] == "bloqueado_catalogo"
    assert report["aplicado"] is False
    assert report["bloqueios"][0]["bucket"] == bucket


def test_catalog_import_refuses_missing_catalog_module_before_network(monkeypatch):
    from scripts import import_ifood_test_catalog as bench

    rid, mid = 800_000 + int(uuid4().hex[:6], 16), uuid4()
    cfg = IfoodPilotConfig(rid, mid, environment="test")
    _configure(monkeypatch, rid, mid)
    _bench_tenant(rid, mid, modules={
        "order": True, "events": True, "merchant": True, "catalog": False,
    })
    monkeypatch.setattr(bench, "_require_bench_scope", lambda cfg: None)
    monkeypatch.setattr(
        bench, "import_food", lambda *a, **kw: pytest.fail("rede antes da trava")
    )
    with pytest.raises(IfoodPilotBlocked, match="modules_required"):
        bench.import_test_catalog(cfg)


@pytest.mark.parametrize("marker",[False,None,"PRODUCTION"])
def test_activation_rejects_non_test_remote_marker(monkeypatch,marker):
    rid,mid=800_000+int(uuid4().hex[:6],16),uuid4()
    _configure(monkeypatch,rid,mid);binding_id=_pending(rid,mid);calls=[]
    _oauth(monkeypatch,calls,marker=marker)
    with pytest.raises(IfoodPilotBlocked,match="ifood_remote_test_merchant_required"):
        activate_test_binding(IfoodPilotConfig(rid,mid,environment="test"))
    assert calls==["POST","GET"]
    with SessionLocal(restaurante_id=rid) as db:assert db.get(MarketplaceMerchantBinding,binding_id).active is False


def test_activation_rejects_real_account_before_network(monkeypatch):
    rid,mid=800_000+int(uuid4().hex[:6],16),uuid4()
    _configure(monkeypatch,rid,mid);_pending(rid,mid)
    with SessionLocal(restaurante_id=rid) as db:
        db.get(Restaurante,rid).account_type="real";db.commit()
    monkeypatch.setattr(httpx.Client,"send",lambda *a,**kw: pytest.fail("network not allowed"))
    with pytest.raises(IfoodPilotBlocked,match="synthetic_test_tenant_required"):
        activate_test_binding(IfoodPilotConfig(rid,mid,environment="test"))


def test_runtime_guard_machine_json_does_not_pollute_stdout(monkeypatch,capsys):
    from scripts import ifood_bench_guards as guards
    monkeypatch.setattr(guards,"validate_postgres_runtime_role",lambda: print("diagnóstico PostgreSQL"))
    guards.validate_json_cli_runtime_role()
    print('{"estado":"ok"}')
    out=capsys.readouterr()
    assert out.out=='{"estado":"ok"}\n' and "diagnóstico" in out.err
