import base64
import io
from uuid import uuid4

from PIL import Image
import pytest

from app.adapters.orders.ifood_catalog_c1 import build_image_upload, build_simple_item, validate_upload_path
from app.adapters.orders.ifood_catalog_publish import Scope


def scope():
    return Scope(9001, uuid4(), "revision", "test", True, ("DEFAULT",))


def photo():
    stream = io.BytesIO()
    Image.new("RGB", (32, 32), "#bada55").save(stream, "PNG")
    return "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode()


def test_upload_and_item_official_contract():
    s = scope()
    upload = build_image_upload(s, photo())
    assert upload["method"] == "POST"
    assert upload["path"] == f"/catalog/v2.0/merchants/{s.merchant_id}/image/upload"
    assert upload["json"]["image"] == photo()
    path = validate_upload_path(s, {"imagePath": f"{s.merchant_id}/example.png"})
    item, product, category = uuid4(), uuid4(), uuid4()
    spec = build_simple_item(s, category, item, product, "Produto Teste", "Apenas teste", "9.90", "local-1", path)
    body = spec["json"]
    assert body["item"]["id"] == str(item)
    assert "productId" not in body["item"]  # official simple-item request uses one product in products
    assert body["item"]["status"] == "AVAILABLE"
    assert body["item"]["type"] == "DEFAULT"
    assert body["products"][0]["id"] == str(product)
    assert body["products"][0]["imagePath"] == path
    assert body["optionGroups"] == body["options"] == []


def test_reject_truncated_jpeg_that_passes_pillow_verify():
    out = io.BytesIO()
    Image.new("RGB", (64, 64), "red").save(out, "JPEG")
    data = "data:image/jpeg;base64," + base64.b64encode(out.getvalue()[:-10]).decode()
    with pytest.raises(ValueError):
        build_image_upload(scope(), data)


@pytest.mark.parametrize("image", ["https://example.test/a.png", "data:image/png;base64,invalid", "data:image/jpeg;base64,aGVsbG8="])
def test_reject_invalid_image(image):
    with pytest.raises(ValueError):
        build_image_upload(scope(), image)


@pytest.mark.parametrize("bad", ["https://example.test/a.png", "../a.png", "other/secret.png"])
def test_reject_unscoped_returned_image_path(bad):
    with pytest.raises(ValueError):
        validate_upload_path(scope(), {"imagePath": bad})


def test_reject_non_sandbox():
    s = Scope(6, uuid4(), "revision", "test", True, ("DEFAULT",))
    with pytest.raises(PermissionError):
        build_image_upload(s, photo())

from fastapi.testclient import TestClient
from types import SimpleNamespace
from app.database import SessionLocal
from app.main import app
from app.models import ProdutoGrupoModificador, MarketplaceCatalogLink
from app.services import ifood_catalog_publish as publish_service
from app.adapters.orders.ifood_api import IfoodAPIError
from app.services.ifood_catalog_remote import StalePreview
from test_ifood_catalog_bidirectional import bidir_env


def run_fake_candidate(rid, request, scoped):
    """Exercise motor directly in fake isolation; public apply remains blocked."""
    with SessionLocal(restaurante_id=rid) as db:
        try:
            result = publish_service._apply_catalog_publish_motor(
                db, restaurant_id=rid, merchant_id=request["merchant_id"],
                action=request["action"], payload=request["payload"],
                preview_id=request["preview_id"], confirm_explicit=request["confirm_explicit"],
                write_scope=scoped,
            )
            db.commit()
            return result
        except Exception:
            db.rollback()
            raise


@pytest.mark.parametrize("failure", [None, "no_category", "bad_upload", "no_photo", "put_400"])
def test_c1_full_confirmed_route_and_readback(bidir_env, monkeypatch, failure):
    mid = bidir_env["merchant_a"]
    rid = bidir_env["rid_a"]
    pid = bidir_env["prod_a"]
    with SessionLocal(restaurante_id=rid) as db:
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=pid).delete()
        db.commit()
    cid, category = str(uuid4()), str(uuid4())
    writes = []
    categories = []
    catalog_contexts = ["DEFAULT"]
    def read(path, *_args, **_kw):
        if path.endswith("/catalogs"):
            return [{"catalogId": cid, "context": catalog_contexts, "status": "AVAILABLE"}]
        assert path.endswith("/categories")
        return categories
    def write(spec, operation):
        writes.append(spec)
        if spec["path"].endswith("/categories"):
            assert spec["path"] == f"/catalog/v2.0/merchants/{mid}/catalogs/{cid}/categories"
            c = {"id": category, **spec["json"], "items": []}
            if failure != "no_category":
                categories.append(c)
            return {"id": category}
        if spec["path"].endswith("/image/upload"):
            return {"imagePath": f"{mid}/image.png" if failure != "bad_upload" else "other/image.png"}
        assert spec["path"].endswith("/items")
        if failure == "put_400":
            raise IfoodAPIError("catalog_create_simple_item", "fixture_rejection", status=400)
        body = spec["json"]
        categories[0]["items"].append({
            **body["item"], "productId": body["products"][0]["id"],
            "name": body["products"][0]["name"], "imagePath": body["products"][0]["imagePath"] if failure != "no_photo" else None,
        })
        return {}
    api = SimpleNamespace(_get_response=read, _json=lambda obj, *_: obj, execute_catalog_write=write,
        _last_merchant_details={"id": mid, "test": "TEST"})
    from uuid import UUID
    def scoped(db, rid, module, fn, expected):
        assert expected == mid and module == "catalog"
        return fn(api, UUID(expected))
    monkeypatch.setattr(publish_service, "read_scoped", scoped)
    monkeypatch.setattr(publish_service, "write_scoped", scoped)
    client = TestClient(app)
    route = "/api/integracoes/canais/ifood/catalogo/publicacao/"
    req = {"merchant_id": mid, "action": "create_simple_item", "payload": {
        "local_product_id": pid, "category_name": "Teste Homologação", "price": "9.90", "image_data": photo(),
    }}
    headers = bidir_env["headers_a"]
    # Even an authorized local test binding is not enough without live remote test marker.
    api._last_merchant_details["test"] = False
    assert client.post(route + "previa", json=req, headers=headers).status_code == 403
    api._last_merchant_details["test"] = "TEST"
    # Unknown context cannot be silently discarded to make a DEFAULT-only preview.
    catalog_contexts.append("UNKNOWN_CONTEXT")
    assert client.post(route + "previa", json=req, headers=headers).status_code == 403
    catalog_contexts.pop()
    assert client.post(route + "previa", json=req, headers=bidir_env["headers_b"]).status_code == 403
    prev = client.post(route + "previa", json=req, headers=headers)
    assert prev.status_code == 200, prev.text
    assert not writes
    token = prev.json()["preview_id"]
    assert "base64" not in str(prev.json())
    assert prev.json()["execution_blocked"] is True
    apply = {**req, "preview_id": token, "confirm_explicit": True}
    assert client.post(route + "aplicar", json={**apply, "confirm_explicit": False}, headers=headers).status_code == 403
    changed = {**apply, "payload": {**req["payload"], "price": "10.90"}}
    with pytest.raises(StalePreview):
        run_fake_candidate(rid, changed, scoped)
    assert not writes
    api._last_merchant_details["test"] = False
    with pytest.raises(PermissionError):
        run_fake_candidate(rid, apply, scoped)
    api._last_merchant_details["test"] = "TEST"
    assert not writes
    if failure:
        with pytest.raises(IfoodAPIError, match="unconfirmed"):
            run_fake_candidate(rid, apply, scoped)
        expected_writes = {"no_category": 1, "bad_upload": 2, "no_photo": 3, "put_400": 3}
        assert len(writes) == expected_writes[failure]
        # A partial/ambiguous attempt can never be replayed via the real route.
        for _ in range(2):
            assert client.post(route + "aplicar", json=apply, headers=headers).status_code == 403
        assert len(writes) == expected_writes[failure]
        with SessionLocal(restaurante_id=rid) as db:
            assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, merchant_id=mid, local_id=pid).count() == 0
        return
    result = run_fake_candidate(rid, apply, scoped)
    assert result["readback_status"] == "matched"
    assert [w["path"].split("/")[-1] for w in writes] == ["categories", "upload", "items"]
    assert client.post(route + "aplicar", json=apply, headers=headers).status_code == 403
    assert len(writes) == 3
    with SessionLocal(restaurante_id=rid) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, merchant_id=mid, local_id=pid).count() == 1


@pytest.mark.parametrize(("name","description","price"), [
    ("A"*101,"valid",9.9), ("valid","D"*501,9.9), ("valid","desc",0),
])
def test_c1_rejects_official_homologation_limits(name,description,price):
    s=scope()
    with pytest.raises(ValueError):
        build_simple_item(s,uuid4(),uuid4(),uuid4(),name,description,price,"local-1",
                          f"{s.merchant_id}/example.png")


def test_c1_accepts_official_limit_boundaries():
    s=scope()
    spec=build_simple_item(s,uuid4(),uuid4(),uuid4(),"A"*100,"D"*500,"0.01","local-1",
                          f"{s.merchant_id}/example.png")
    assert len(spec["json"]["products"][0]["name"])==100
    assert len(spec["json"]["products"][0]["description"])==500
