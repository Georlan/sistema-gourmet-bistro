"""Synthetic local-only preparation, no route or provider call."""
from uuid import uuid4

import pytest

from app.database import SessionLocal
from app.models import IfoodOnboardingRequest, MarketplaceCatalogLink, MarketplaceMerchantBinding, Produto, ProdutoGrupoModificador
from app.services.ifood_catalog_linking import preview_batch_catalog_links
from app.services.ifood_onboarding import STATUS_VERIFIED
from app.services.ifood_preparation_preview import PreparationEntry, PreparationManifest, preview_preparation
from test_ifood_catalog_linking_pr2 import catalog_env  # noqa: F401


@pytest.fixture
def prepared(catalog_env):
    rid, merchant = catalog_env["rid_a"], catalog_env["merchant_a"]
    root, option = str(uuid4()), str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid, merchant_id=merchant).one()
        binding.environment = "production"
        binding.active = False
        binding.auto_accept = False
        request = IfoodOnboardingRequest(
            id=str(uuid4()), restaurante_id=rid, source="existing", contact_name="Fixture",
            contact_email="qa@example.invalid", contact_phone="85999999999", restaurant_name="Fixture",
            cnpj="00000000000000", merchant_id=merchant, binding_id=binding.id, status=STATUS_VERIFIED,
        )
        db.add(request)
        db.commit()
        manifest = PreparationManifest(
            merchant_id=merchant, onboarding_id=request.id, binding_id=binding.id,
            source="owner_authorized_manifest", evidence_reference="ticket:123456",
            entries=(PreparationEntry(external_path_key=root, local_id=catalog_env["prod_a"]),
                     PreparationEntry(external_path_key=f"{root}/{option}", local_id=catalog_env["mod_a"])),
        )
        return rid, manifest


def test_preparation_remains_inactive_and_does_not_unlock_canonical_writer(prepared):
    rid, manifest = prepared
    with SessionLocal(restaurante_id=rid) as db:
        result = preview_preparation(db, restaurant_id=rid, manifest=manifest)
        assert len(result["new"]) == 2 and not result["conflicts"]
        assert result["promotion"] == "blocked" and not result["applied"] and not result["commercial_ready"]
        assert result["source_verification"] == "declarada_nao_verificada_no_ifood"
        assert manifest.evidence_reference not in repr(result)
        assert result == preview_preparation(db, restaurant_id=rid, manifest=manifest)
        assert not db.new and not db.dirty
        db.commit()
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid).count()
        assert db.get(MarketplaceMerchantBinding, manifest.binding_id).active is False
        with pytest.raises(ValueError):
            preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=manifest.merchant_id,
                                        entries=[item.model_dump() for item in manifest.entries])


@pytest.mark.parametrize("change", ["merchant", "binding", "onboarding", "tenant", "protected", "active", "revoked"])
def test_preparation_rejects_scope_drift(prepared, change):
    rid, manifest = prepared
    with SessionLocal(restaurante_id=rid) as db:
        if change in ("merchant", "binding", "onboarding"):
            field = change + "_id"
            manifest = manifest.model_copy(update={field: str(uuid4())})
        elif change == "tenant":
            rid += 1
        elif change == "protected":
            rid = 6
        else:
            binding = db.get(MarketplaceMerchantBinding, manifest.binding_id)
            if change == "active":
                binding.active = True
            else:
                binding.authorization_status = "action_required"
            db.commit()
        with pytest.raises(ValueError):
            preview_preparation(db, restaurant_id=rid, manifest=manifest)


def test_preparation_reuses_effective_group_guard_and_revision(prepared):
    rid, manifest = prepared
    with SessionLocal(restaurante_id=rid) as db:
        initial = preview_preparation(db, restaurant_id=rid, manifest=manifest)
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=manifest.entries[0].local_id).delete()
        db.commit()
        result = preview_preparation(db, restaurant_id=rid, manifest=manifest)
        assert result["preview_id"] != initial["preview_id"]
        assert result["conflicts"][0]["reason"] == "modifier_not_in_product_group"
        assert result["promotion"] == "blocked"


def test_preparation_missing_manifest_parent_and_cross_tenant_local_id(prepared, catalog_env):
    rid, manifest = prepared
    root, option = manifest.entries
    with SessionLocal(restaurante_id=catalog_env["rid_b"]) as other_db:
        other_id = other_db.query(Produto).filter_by(restaurante_id=catalog_env["rid_b"]).one().id
    with SessionLocal(restaurante_id=rid) as db:
        result = preview_preparation(db, restaurant_id=rid, manifest=manifest.model_copy(update={
            "entries": (option,),
        }))
        assert "manifest_parent_required" in {row["reason"] for row in result["conflicts"]}
        result = preview_preparation(db, restaurant_id=rid, manifest=manifest.model_copy(update={
            "entries": (root.model_copy(update={"local_id": other_id}), option),
        }))
        assert "local_product_not_found" in {row["reason"] for row in result["conflicts"]}
        assert not result["applied"]


def test_preparation_schema_requires_exact_path_and_declared_provenance(prepared):
    from pydantic import ValidationError
    _, manifest = prepared
    with pytest.raises(ValidationError):
        PreparationEntry(external_path_key=manifest.entries[0].external_path_key + "/", local_id="local")
    with pytest.raises(ValidationError):
        PreparationManifest.model_validate({**manifest.model_dump(), "source": "unknown"})
    with pytest.raises(ValidationError):
        PreparationManifest.model_validate({**manifest.model_dump(), "credential": "fixture"})


PREVIEW_ROUTE = "/api/integracoes/canais/ifood/onboarding/preparacao/previa"


def _seed_route_case(rid=None):
    from app.models import Categoria, GrupoModificador, OpcaoModificador, Restaurante, Usuario
    from app.security import create_access_token

    rid = rid if rid is not None else 920000 + int(uuid4().hex[:6], 16)
    suffix = uuid4().hex
    merchant, request_id, binding_id, root = (str(uuid4()) for _ in range(4))
    product = "prod-" + suffix
    option = "opt-" + suffix
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="Preparação QA", slug="prep-" + suffix, plano="premium", account_type="test"))
        db.flush()
        users = {}
        for role in ("admin", "garcom"):
            user = Usuario(id=str(uuid4()), restaurante_id=rid, nome="Fixture",
                           email=f"{role}-{suffix}@example.invalid", cargo=role, role=role, status="ativo")
            db.add(user)
            users[role] = user.id
        category, group = ("cat-" + suffix, "grp-" + suffix)
        db.add(Categoria(id=category, restaurante_id=rid, nome="Fixture"))
        db.add(GrupoModificador(id=group, restaurante_id=rid, nome="Fixture", tipo="opcional"))
        db.flush()
        db.add(Produto(id=product, restaurante_id=rid, categoria_id=category, nome="Fixture", preco=10, ativo=True))
        db.add(OpcaoModificador(id=option, restaurante_id=rid, grupo_id=group, nome="Fixture", preco_adicional=1, ativo=True))
        db.flush()
        db.add(ProdutoGrupoModificador(restaurante_id=rid, produto_id=product, grupo_id=group))
        db.add(MarketplaceMerchantBinding(id=binding_id, restaurante_id=rid, provider="ifood", merchant_id=merchant,
                                          environment="production", active=False, auto_accept=False,
                                          authorization_status="authorized", authorized_modules={"events": True, "order": True}))
        db.flush()
        db.add(IfoodOnboardingRequest(id=request_id, restaurante_id=rid, source="existing", contact_name="Fixture",
                                      contact_email="qa@example.invalid", contact_phone="85999999999", restaurant_name="Fixture",
                                      cnpj="00000000000000", merchant_id=merchant, binding_id=binding_id, status=STATUS_VERIFIED))
        db.commit()
    manifest = {"merchant_id": merchant, "onboarding_id": request_id, "binding_id": binding_id,
                "source": "owner_authorized_manifest", "evidence_reference": "ticket:123456",
                "entries": [{"external_path_key": root, "local_id": product},
                            {"external_path_key": f"{root}/{uuid4()}", "local_id": option}]}
    return rid, manifest, {role: {"Authorization": "Bearer " + create_access_token(uid, rid, role=role)}
                          for role, uid in users.items()}


def test_preparation_route_full_scope_rbac_and_privacy(monkeypatch):
    from fastapi.testclient import TestClient
    from app.adapters.orders.ifood_api import IfoodAPI
    from app.main import app
    from app.database import engine
    from sqlalchemy import text

    if engine.dialect.name == "postgresql":
        with engine.connect() as conn:
            assert int(conn.scalar(text("SHOW server_version_num"))) // 10000 == 17
            assert conn.execute(text("""
                SELECT rolsuper, rolbypassrls, pg_has_role(current_user, 'koma_app', 'member')
                  FROM pg_roles WHERE rolname = current_user
            """)).one() == (False, False, True)
            assert conn.scalar(text("""
                SELECT relrowsecurity AND relforcerowsecurity
                FROM pg_class WHERE oid='public.ifood_onboarding_requests'::regclass
            """))
    def never_call(*args, **kwargs):
        pytest.fail("provider request forbidden in structural preview")
    monkeypatch.setattr(IfoodAPI, "_request", never_call)
    rid, manifest, auth = _seed_route_case()
    other, other_manifest, other_auth = _seed_route_case()
    client = TestClient(app)
    valid = client.post(PREVIEW_ROUTE, headers=auth["admin"], json=manifest)
    assert valid.status_code == 200, valid.text
    data = valid.json()
    assert valid.headers["Cache-Control"] == "no-store"
    assert data["scope"]["restaurant_id"] == rid and len(data["new"]) == 2
    assert data["promotion"] == "blocked" and not data["commercial_ready"] and not data["applied"]
    assert "operational_release_blocked" in data["blockers"] and "não ativada" in data["message"]
    assert manifest["evidence_reference"] not in valid.text
    assert client.post(PREVIEW_ROUTE, json=manifest).status_code == 401
    assert client.post(PREVIEW_ROUTE, headers=auth["garcom"], json=manifest).status_code == 403
    assert client.post(PREVIEW_ROUTE, headers=other_auth["admin"], json=manifest).status_code == 409
    assert client.post(PREVIEW_ROUTE, headers=auth["admin"], json=other_manifest).status_code == 409
    for malformed in ({**manifest, "client_secret": "do-not-reflect"},
                      {**manifest, "customer": {"phone": "do-not-reflect"}},
                      {**manifest, "evidence_reference": "do-not-reflect@example.invalid"},
                      {**manifest, "entries": [{"external_path_key": manifest["merchant_id"], "local_id": "id",
                                                "external_payload": "do-not-reflect"}]}):
        response = client.post(PREVIEW_ROUTE, headers=auth["admin"], json=malformed)
        assert response.status_code == 422 and "do-not-reflect" not in response.text
        assert response.headers["Cache-Control"] == "no-store"
    wrong = {**manifest, "entries": [{**manifest["entries"][0], "local_id": other_manifest["entries"][0]["local_id"]}]}
    response = client.post(PREVIEW_ROUTE, headers=auth["admin"], json=wrong)
    assert response.status_code == 200 and response.json()["state"] == "preparacao_com_conflitos"
    assert other_manifest["entries"][0]["local_id"] not in response.text
    with SessionLocal(restaurante_id=rid) as db:
        assert db.get(MarketplaceMerchantBinding, manifest["binding_id"]).active is False
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid).count() == 0
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=manifest["entries"][0]["local_id"]).delete()
        db.commit()
    drift = client.post(PREVIEW_ROUTE, headers=auth["admin"], json=manifest)
    assert drift.status_code == 200 and drift.json()["preview_id"] != data["preview_id"]
    assert drift.json()["state"] == "preparacao_com_conflitos"
    with SessionLocal(restaurante_id=rid) as db:
        binding = db.get(MarketplaceMerchantBinding, manifest["binding_id"])
        binding.authorization_status = "action_required"
        db.commit()
    assert client.post(PREVIEW_ROUTE, headers=auth["admin"], json=manifest).status_code == 409
    with SessionLocal(restaurante_id=other) as db:
        assert db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid).count() == 0


def test_preparation_route_protected_scope_is_rejected():
    # Explicit synthetic protected-ID fixture in the disposable database only.
    from fastapi.testclient import TestClient
    from app.main import app
    rid, manifest, auth = _seed_route_case(rid=6)
    response = TestClient(app).post(PREVIEW_ROUTE, headers=auth["admin"], json=manifest)
    assert response.status_code == 409
    with SessionLocal(restaurante_id=rid) as db:
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid).count()
        assert db.get(MarketplaceMerchantBinding, manifest["binding_id"]).active is False
