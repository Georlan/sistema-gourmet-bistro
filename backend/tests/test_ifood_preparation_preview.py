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
            source="owner_authorized_manifest", evidence_reference="fixture evidence no real account",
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
