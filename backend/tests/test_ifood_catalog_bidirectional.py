"""Testes completos de Importação Expressa e Saída Bidirecional iFood Catalog v2."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
import uuid

from fastapi.testclient import TestClient
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError
from app.adapters.orders.ifood_catalog_publish import (
    BatchChange,
    CategoryDraft,
    ItemUpsertDraft,
    OptionDraft,
    OptionGroupDraft,
    Scope,
    Values,
    build_create_category_request,
    build_option_patch_request,
    build_upsert_item_request,
    confirmed_batch_requests,
    preview_batch_publish,
    snapshot,
)
from app.database import SessionLocal
from app.main import app
from app.models import (
    Categoria,
    GrupoModificador,
    MarketplaceCatalogLink,
    MarketplaceMerchantBinding,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services import ifood_catalog_publish as publish_service
from app.services import ifood_catalog_remote as remote_service
from app.services.ifood_catalog_groups import (
    normalize_catalog_item,
    normalize_shifts,
    validate_image_url,
)


@pytest.fixture()
def bidir_env():
    suffix = uuid.uuid4().hex[:6]
    rid_a = 82_000 + 2 * int(suffix, 16)
    rid_b = rid_a + 1
    merchant_a = str(uuid.uuid4())
    merchant_b = str(uuid.uuid4())

    user_ids = {}
    for rid, label, mid in ((rid_a, "A", merchant_a), (rid_b, "B", merchant_b)):
        # This shared fixture must also run with a restricted PostgreSQL role.
        with SessionLocal(restaurante_id=rid) as db:
            db.add(Restaurante(id=rid, nome=f"Bidir iFood {label} {suffix}", plano="premium"))
            db.flush()
            db.add(
                Usuario(
                    restaurante_id=rid,
                    nome=f"Admin {label}",
                    email=f"bidir-{label.lower()}-{suffix}@koma.local",
                    senha_hash="x",
                    role="admin",
                    cargo="admin",
                    status="ativo",
                )
            )
            cat = Categoria(id=f"cat-{label}-{suffix}", restaurante_id=rid, nome="Pizzas")
            db.add(cat)
            db.flush()
            prod = Produto(
                id=f"prod-{label}-{suffix}",
                restaurante_id=rid,
                categoria_id=cat.id,
                nome="Burger Artesanal",
                descricao="Blend 180g",
                imagem="https://static-images.ifood.com.br/image/upload/t_high/pratos/burger.jpg",
                preco=34.90,
                ativo=True,
            )
            db.add(prod)
            grp = GrupoModificador(
                id=f"grp-{label}-{suffix}",
                restaurante_id=rid,
                nome="Adicionais",
                tipo="opcional",
                min_selecoes=0,
                max_selecoes=3,
            )
            db.add(grp)
            db.flush()
            db.add(
                ProdutoGrupoModificador(
                    restaurante_id=rid,
                    produto_id=prod.id,
                    grupo_id=grp.id,
                    min_selecoes=0,
                    max_selecoes=3,
                    modo_selecao="porcoes",
                )
            )
            db.add(
                OpcaoModificador(
                    id=f"opt-{label}-{suffix}",
                    restaurante_id=rid,
                    grupo_id=grp.id,
                    nome="Cheddar Extra",
                    preco_adicional=5.50,
                    ativo=True,
                )
            )
            db.add(
                MarketplaceMerchantBinding(
                    id=str(uuid.uuid4()),
                    restaurante_id=rid,
                    provider="ifood",
                    merchant_id=mid,
                    environment="test",
                    active=True,
                    auto_accept=False,
                    authorization_status="authorized",
                    authorized_modules={"events": True, "order": True, "merchant": True, "catalog": True},
                )
            )
            db.commit()
            user_ids[rid] = str(db.query(Usuario).filter_by(restaurante_id=rid).one().id)
    return {
        "rid_a": rid_a,
        "rid_b": rid_b,
        "merchant_a": merchant_a,
        "merchant_b": merchant_b,
        "prod_a": f"prod-A-{suffix}",
        "headers_a": {"Authorization": f"Bearer {create_access_token(user_ids[rid_a], rid_a, role='admin')}"},
        "headers_b": {"Authorization": f"Bearer {create_access_token(user_ids[rid_b], rid_b, role='admin')}"},
    }


# ---------------------------------------------------------------------------
# 1. Importação Expressa: fotos, complementos/subopções, pizzas, combos, shifts, canais
# ---------------------------------------------------------------------------


def test_validate_image_url_accepts_safe_and_rejects_unsafe():
    url, err = validate_image_url("https://static-images.ifood.com.br/image/upload/t_high/pratos/item.jpg")
    assert err is None and url.startswith("https://static-images.ifood.com.br/")

    rel_url, rel_err = validate_image_url("merchant123/pizza_calabresa.webp")
    assert rel_err is None
    assert rel_url == "https://static-images.ifood.com.br/image/upload/t_high/pratos/merchant123/pizza_calabresa.webp"

    for bad in (
        "http://insecure.example.com/a.jpg",
        "javascript:alert(1)",
        "data:image/png;base64,AAA",
        "https://127.0.0.1/internal.png",
        "https://user:pass@example.com/a.jpg",
        "../etc/passwd.jpg",
        "file:///etc/hosts",
    ):
        got_url, got_err = validate_image_url(bad)
        assert got_url is None and got_err is not None


def test_normalize_shifts_supports_item_and_duration_and_rejects_malformed():
    shifts, is_24_7, err = normalize_shifts([
        {"startTime": "11:00:00", "endTime": "15:00:00", "monday": True, "tuesday": True, "friday": True},
    ])
    assert err is None and not is_24_7
    assert shifts[0]["start_time"] == "11:00" and shifts[0]["end_time"] == "15:00"
    assert shifts[0]["days"] == ["monday", "tuesday", "friday"]

    shifts_dur, is_24_7_d, err_d = normalize_shifts([
        {"startTime": "18:00", "duration": 240, "daysOfWeek": ["FRIDAY", "SATURDAY"]},
    ])
    assert err_d is None and not is_24_7_d
    assert shifts_dur[0]["end_time"] == "22:00"

    _, _, err_bad = normalize_shifts([{"startTime": "07:00"}])
    assert err_bad is not None


def test_normalize_rich_catalog_items_pizza_combo_nested_and_channels():
    # 1. Pizza multi-sabor (até 2 sabores) com matriz exata
    size_m, size_g = str(uuid.uuid4()), str(uuid.uuid4())
    flav_cal, flav_mar = str(uuid.uuid4()), str(uuid.uuid4())
    pizza_item = {
        "id": str(uuid.uuid4()),
        "name": "Pizza Tradicional",
        "status": "AVAILABLE",
        "price": {"value": 0},
        "imagePath": "pizza_tradicional.jpg",
        "shifts": [{"startTime": "18:00", "endTime": "23:30", "friday": True, "saturday": True, "sunday": True}],
        "optionGroups": [
            {
                "id": str(uuid.uuid4()),
                "name": "Tamanho",
                "min": 1,
                "max": 1,
                "status": "AVAILABLE",
                "options": [
                    {"id": size_m, "name": "Média", "price": {"value": 0}, "status": "AVAILABLE"},
                    {"id": size_g, "name": "Grande", "price": {"value": 0}, "status": "AVAILABLE"},
                ],
            },
            {
                "id": str(uuid.uuid4()),
                "name": "Sabores",
                "min": 1,
                "max": 2,
                "status": "AVAILABLE",
                "options": [
                    {"id": flav_cal, "name": "Calabresa", "price": {"value": 0}, "status": "AVAILABLE"},
                    {"id": flav_mar, "name": "Marguerita", "price": {"value": 0}, "status": "AVAILABLE"},
                ],
            },
        ],
        "customizationModifiers": [
            {"parentCustomizationOptionId": size_m, "customizationOptionId": flav_cal, "price": 40.0, "status": "AVAILABLE"},
            {"parentCustomizationOptionId": size_m, "customizationOptionId": flav_mar, "price": 44.0, "status": "AVAILABLE"},
            {"parentCustomizationOptionId": size_g, "customizationOptionId": flav_cal, "price": 55.0, "status": "AVAILABLE"},
            {"parentCustomizationOptionId": size_g, "customizationOptionId": flav_mar, "price": 59.0, "status": "AVAILABLE"},
        ],
    }
    norm_pizza = normalize_catalog_item(pizza_item, "PIZZA")
    assert norm_pizza is not None
    assert norm_pizza["structure_type"] == "PIZZA"
    assert norm_pizza["price"] == 40.0
    assert norm_pizza["pizza_fractions"]["max_flavors"] == 2
    assert len(norm_pizza["pizza_fractions"]["matrix"]) == 4
    assert norm_pizza["image_url"].endswith("/pizza_tradicional.jpg")
    assert len(norm_pizza["shifts"]) == 1

    # 2. Combo com grupos de escolha + subopção aninhada + contextos de canal distintos
    sub_opt_id = str(uuid.uuid4())
    combo_item = {
        "id": str(uuid.uuid4()),
        "name": "Combo Casal",
        "type": "COMBO",
        "status": "AVAILABLE",
        "price": {"value": 65.0},
        "contextModifiers": [
            {"catalogContext": "DEFAULT", "price": {"value": 65.0}, "status": "AVAILABLE"},
            {"catalogContext": "WHITELABEL", "price": {"value": 59.9}, "status": "AVAILABLE"},
        ],
        "optionGroups": [
            {
                "id": str(uuid.uuid4()),
                "name": "Escolha a bebida",
                "min": 1,
                "max": 1,
                "status": "AVAILABLE",
                "options": [
                    {
                        "id": sub_opt_id,
                        "name": "Refrigerante 2L",
                        "price": {"value": 0},
                        "status": "AVAILABLE",
                        "optionGroups": [
                            {
                                "id": str(uuid.uuid4()),
                                "name": "Temperatura",
                                "min": 1,
                                "max": 1,
                                "options": [{"id": str(uuid.uuid4()), "name": "Com gelo", "price": {"value": 0}}],
                            }
                        ],
                    }
                ],
            }
        ],
    }
    norm_combo = normalize_catalog_item(combo_item, "COMBO")
    assert norm_combo is not None
    assert norm_combo["structure_type"] == "COMBO"
    assert norm_combo["price"] == 65.0
    assert len(norm_combo["nested_groups_review"]) == 1
    assert norm_combo["nested_groups_review"][0]["parent_option_id"] == sub_opt_id
    assert {c["context"]: c["price"] for c in norm_combo["channel_contexts"]} == {
        "DEFAULT": 65.0,
        "WHITELABEL": 59.9,
    }
    assert any("múltiplos níveis" in note for note in norm_combo["review_notes"])
    assert any("cardápio próprio KÔMA" in note for note in norm_combo["review_notes"])


def test_remote_import_persists_photo_and_preserves_local_prices(bidir_env, monkeypatch):
    rid, mid = bidir_env["rid_a"], bidir_env["merchant_a"]
    cid, item_id = str(uuid.uuid4()), str(uuid.uuid4())
    item = {
        "id": item_id,
        "name": "Torta de Limão",
        "status": "AVAILABLE",
        "price": {"value": 18.5},
        "imagePath": "sobremesas/torta_limao.png",
        "contextModifiers": [
            {"catalogContext": "DEFAULT", "price": {"value": 18.5}, "status": "AVAILABLE"},
            {"catalogContext": "WHITELABEL", "price": {"value": 16.0}, "status": "AVAILABLE"},
        ],
    }
    categories = [{
        "id": str(uuid.uuid4()),
        "template": "DEFAULT",
        "name": "Sobremesas",
        "status": "AVAILABLE",
        "shifts": [{"startTime": "12:00", "endTime": "22:00", "monday": True, "friday": True}],
        "items": [item],
    }]
    catalogs = [{"context": ["DEFAULT"], "status": "AVAILABLE", "catalogId": cid}]
    api = SimpleNamespace(
        _get_response=lambda path, *a, **k: categories if path.endswith("categories") else catalogs,
        _json=lambda obj, *_: obj,
    )
    monkeypatch.setattr(remote_service, "read_scoped", lambda db, r, m, fn, expected: fn(api, mid))

    with SessionLocal(restaurante_id=rid) as db:
        prev = remote_service.import_food(db, rid, mid)
        assert len(prev["new"]) == 1
        row = prev["new"][0]
        assert row["image_url"].endswith("/sobremesas/torta_limao.png")
        assert len(row["shifts"]) == 1
        assert len(row["channel_contexts"]) == 2
        selection = SimpleNamespace(catalog_id=cid, preview_id=prev["preview_id"], external_path_keys=[item_id])
        res = remote_service.import_food(db, rid, mid, selection=selection, operator_id=99)
        assert res["created"] == 1
        prod = db.query(Produto).filter_by(restaurante_id=rid, nome="Torta de Limão").one()
        assert prod.ativo is False
        assert prod.imagem.endswith("/sobremesas/torta_limao.png")
        # Produto pré-existente do KÔMA continua intacto
        existing_local = db.query(Produto).filter_by(restaurante_id=rid, id=bidir_env["prod_a"]).one()
        assert float(existing_local.preco) == 34.90 and existing_local.ativo is True


# ---------------------------------------------------------------------------
# 2. Saída Bidirecional: camada pura (categoria, item, opção, lote 100+)
# ---------------------------------------------------------------------------


def test_pure_publish_builders_and_batch_100_plus():
    scope = Scope(820050, uuid.uuid4(), "rev-1", "test", True, ("DEFAULT", "WHITELABEL"))
    cid = uuid.uuid4()
    cat_req = build_create_category_request(scope, cid, CategoryDraft(name="Bebidas Geladas"))
    assert cat_req["method"] == "POST"
    assert cat_req["path"] == f"/catalog/v2.0/merchants/{scope.merchant_id}/catalogs/{cid}/categories"

    opt_id = uuid.uuid4()
    opt_req = build_option_patch_request(scope, opt_id, "DEFAULT", "price", "4.50")
    assert opt_req["method"] == "PATCH"
    assert opt_req["path"].endswith("/options/price")
    assert opt_req["json"]["priceByCatalog"] == [{"catalogContext": "DEFAULT", "value": 4.5}]

    upsert_req = build_upsert_item_request(
        scope,
        ItemUpsertDraft(
            category_id=uuid.uuid4(),
            name="X-Bacon",
            price=Decimal("29.90"),
            image_url="https://static-images.ifood.com.br/image/upload/t_high/pratos/xbacon.jpg",
            context_overrides=(("WHITELABEL", Values(Decimal("26.90"), "AVAILABLE")),),
            option_groups=(
                OptionGroupDraft(
                    name="Extras",
                    min_selections=0,
                    max_selections=2,
                    options=(OptionDraft(name="Bacon", price=Decimal("5.00")),),
                ),
            ),
        ),
    )
    assert upsert_req["method"] == "PUT"
    assert upsert_req["path"].endswith("/items")
    assert upsert_req["json"]["products"][0]["imagePath"].startswith("https://")
    assert len(upsert_req["json"]["optionGroups"]) == 1

    # Lote 125 itens (requisito oficial 100+): 120 alterados + 5 no-ops -> 2 chunks (100 + 20)
    snapshots = {}
    changes = []
    for idx in range(125):
        iid = uuid.uuid4()
        raw = {"id": str(iid), "productId": str(uuid.uuid4()), "status": "AVAILABLE", "price": {"value": 20.0}}
        snapshots[iid] = snapshot(scope, iid, raw)
        target_price = "20.00" if idx < 5 else f"{21 + (idx % 10)}.50"
        changes.append(BatchChange(item_id=iid, context="DEFAULT", field="price", value=target_price))

    plan = preview_batch_publish(scope, snapshots, changes)
    assert len(plan.items) == 120
    assert len(plan.noop_item_ids) == 5
    reqs = confirmed_batch_requests(plan, snapshots, confirmed_revision=plan.revision, chunk_size=100)
    assert len(reqs) == 2
    assert len(reqs[0]["json"]) == 100
    assert len(reqs[1]["json"]) == 20
    assert reqs[0]["path"].endswith("/products/price")


# ---------------------------------------------------------------------------
# 3. Rotas HTTP de Saída Bidirecional: sucesso, 400/403/404/409/502, lote 100+, isolamento
# ---------------------------------------------------------------------------


def test_bidirectional_http_routes_full_lifecycle_and_guards(bidir_env, monkeypatch):
    rid_a, mid_a = bidir_env["rid_a"], bidir_env["merchant_a"]
    cid = str(uuid.uuid4())
    cat_uuid = str(uuid.uuid4())
    item_uuid = str(uuid.uuid4())
    product_uuid = str(uuid.uuid4())

    remote_state = {
        "price": 30.0,
        "status": "AVAILABLE",
        "context_modifiers": [
            {"catalogContext": "WHITELABEL", "price": {"value": 28.0}, "status": "AVAILABLE"},
        ],
        "writes": [],
        "simulate_diverged_readback": False,
        "batch_status": {"batchId": "batch-120", "status": "COMPLETED", "processed": 120},
    }

    def _make_fake_api():
        def _get_response(path, op, **kwargs):
            if remote_state.pop("readback_limited", False):
                raise IfoodAPIError("categories", "rate_limited", status=429, retry_after="15")
            if path.endswith("/catalogs"):
                return [{"catalogId": cid, "context": ["DEFAULT", "WHITELABEL"], "status": "AVAILABLE"}]
            if "/categories" in path:
                return [{
                    "id": cat_uuid,
                    "name": "Lanches",
                    "template": "DEFAULT",
                    "status": "AVAILABLE",
                    "items": [{
                        "id": item_uuid,
                        "productId": product_uuid,
                        "name": "Burger iFood",
                        "status": remote_state["status"],
                        "price": {"value": remote_state["price"]},
                        "contextModifiers": list(remote_state["context_modifiers"]),
                    }, *remote_state.get("published", [])],
                }]
            if "/batch/" in path:
                return remote_state["batch_status"]
            raise AssertionError(f"Unexpected GET {path}")

        def _execute_write(spec, op="catalog_write"):
            remote_state["writes"].append((op, spec))
            if spec["method"] == "PATCH" and spec["path"].endswith("/items/price"):
                if not remote_state["simulate_diverged_readback"]:
                    entry = spec["json"]["priceByCatalog"][0]
                    ctx = entry["catalogContext"]
                    remote_state["context_modifiers"] = [
                        m for m in remote_state["context_modifiers"] if m["catalogContext"] != ctx
                    ] + [{"catalogContext": ctx, "price": {"value": entry["value"]}}]
                return None
            if spec["method"] == "PATCH" and spec["path"].endswith("/items/status"):
                entry = spec["json"]["statusByCatalog"][0]
                ctx = entry["catalogContext"]
                remote_state["context_modifiers"] = [
                    m for m in remote_state["context_modifiers"] if m["catalogContext"] != ctx
                ] + [{"catalogContext": ctx, "status": entry["status"]}]
                return None
            if spec["method"] == "PUT" and spec["path"].endswith("/items"):
                if remote_state.pop("limit_after_write", False):
                    remote_state["readback_limited"] = True
                    return {"item": {"id": published_id}}
                if "unverified_response" in remote_state:
                    return remote_state.pop("unverified_response")
                remote_state["published"] = [{
                    **spec["json"]["item"],
                    "id": published_id,
                    "name": spec["json"]["products"][0]["name"],
                    "productId": str(uuid.uuid4()),
                }]
                return {"item": {"id": published_id}}
            if spec["method"] == "POST" and spec["path"].endswith("/categories"):
                return {"id": str(uuid.uuid4()), "name": spec["json"]["name"]}
            if spec["method"] == "PATCH" and spec["path"].endswith("/products/price"):
                return {"batchId": "batch-120"}
            return None

        return SimpleNamespace(
            _get_response=_get_response,
            _json=lambda obj, *_: obj,
            execute_catalog_write=_execute_write,
        )

    monkeypatch.setattr(
        publish_service,
        "read_scoped",
        lambda db, r, m, fn, expected: fn(_make_fake_api(), uuid.UUID(expected)),
    )
    monkeypatch.setattr(
        publish_service,
        "write_scoped",
        lambda db, r, m, fn, expected: fn(_make_fake_api(), uuid.UUID(expected)),
    )

    client = TestClient(app)
    headers_a = bidir_env["headers_a"]
    headers_b = bidir_env["headers_b"]
    prev_url = "/api/integracoes/canais/ifood/catalogo/publicacao/previa"
    apply_url = "/api/integracoes/canais/ifood/catalogo/publicacao/aplicar"

    # A. Isolamento multi-tenant: tenant B não pode gerar prévia para merchant A
    r_cross = client.post(
        prev_url,
        headers=headers_b,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "price": "35.00"}},
    )
    assert r_cross.status_code == 403

    # B. 404 para item inexistente no catálogo remoto
    r_404 = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": str(uuid.uuid4()), "price": "35.00"}},
    )
    assert r_404.status_code == 404

    # C. 400 para preço inválido
    r_400 = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "price": "-5"}},
    )
    assert r_400.status_code == 400

    # D. Prévia válida + bloqueio sem confirm_explicit=True
    r_prev = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"}},
    )
    assert r_prev.status_code == 200
    prev_data = r_prev.json()
    assert prev_data["noop"] is False
    assert prev_data["summary"]["before"]["price"] == 30.0
    assert prev_data["summary"]["after"]["price"] == 35.5

    r_no_confirm = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "update_price",
            "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"},
            "preview_id": prev_data["preview_id"],
            "confirm_explicit": False,
        },
    )
    assert r_no_confirm.status_code == 403

    # E. Conflito 409 se catálogo remoto mudou entre prévia e aplicação
    remote_state["price"] = 31.0
    r_stale = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "update_price",
            "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"},
            "preview_id": prev_data["preview_id"],
            "confirm_explicit": True,
        },
    )
    assert r_stale.status_code == 409
    assert len(remote_state["writes"]) == 0

    # F. Re-gera prévia e aplica com sucesso + readback matched + idempotência (noop)
    remote_state["price"] = 30.0
    r_apply = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "update_price",
            "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"},
            "preview_id": prev_data["preview_id"],
            "confirm_explicit": True,
        },
    )
    assert r_apply.status_code == 200
    assert r_apply.json()["readback_status"] == "matched"
    assert any(
        m["catalogContext"] == "DEFAULT" and m["price"]["value"] == 35.5
        for m in remote_state["context_modifiers"]
    )

    # Repetir o mesmo valor -> noop (não faz novo PATCH)
    writes_before = len(remote_state["writes"])
    r_prev_noop = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"}},
    )
    assert r_prev_noop.json()["noop"] is True
    r_apply_noop = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "update_price",
            "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "35.50"},
            "preview_id": r_prev_noop.json()["preview_id"],
            "confirm_explicit": True,
        },
    )
    assert r_apply_noop.status_code == 200
    assert r_apply_noop.json()["noop"] is True
    assert len(remote_state["writes"]) == writes_before

    # G. Readback divergente retorna 502 (nunca mente sucesso)
    remote_state["simulate_diverged_readback"] = True
    r_prev_div = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "39.00"}},
    )
    r_div = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "update_price",
            "payload": {"external_item_id": item_uuid, "context": "DEFAULT", "price": "39.00"},
            "preview_id": r_prev_div.json()["preview_id"],
            "confirm_explicit": True,
        },
    )
    assert r_div.status_code == 502
    remote_state["simulate_diverged_readback"] = False

    # H. Upsert item do KÔMA para o iFood: persiste MarketplaceCatalogLink e não altera preço local KÔMA
    upsert_payload = {
        "local_product_id": bidir_env["prod_a"],
        "external_category_id": cat_uuid,
        "price": "41.00",
        "status": "AVAILABLE",
        "context": "DEFAULT",
    }
    r_up_prev = client.post(prev_url, headers=headers_a, json={"merchant_id": mid_a, "action": "upsert_item", "payload": upsert_payload})
    assert r_up_prev.status_code == 200
    assert r_up_prev.json()["summary"]["local_price"] == 34.90
    assert r_up_prev.json()["summary"]["ifood_price"] == 41.00
    published_id = str(uuid.uuid4())
    upsert = {
        "merchant_id": mid_a,
        "action": "upsert_item",
        "payload": upsert_payload,
        "preview_id": r_up_prev.json()["preview_id"],
        "confirm_explicit": True,
    }
    writes = len(remote_state["writes"])
    for invalid in ("true", 1):
        assert client.post(apply_url, headers=headers_a, json={**upsert, "confirm_explicit": invalid}).status_code == 422
    assert len(remote_state["writes"]) == writes
    remote_state["limit_after_write"] = True
    limited = client.post(apply_url, headers=headers_a, json=upsert)
    assert limited.status_code == 502 and "Não repita" in limited.json()["detail"]
    assert len(remote_state["writes"]) == writes + 1
    writes += 1
    # Existing foreign ID, missing ID, contradictory IDs, and unreadable new ID.
    for response in (
        {"item": {"id": item_uuid}}, {}, {"item": {"id": published_id, "itemId": item_uuid}},
        {"item": {"id": published_id}},
    ):
        remote_state["unverified_response"] = response
        stale = client.post(apply_url, headers=headers_a, json=upsert)
        assert stale.status_code == 502
        writes += 1
        assert len(remote_state["writes"]) == writes
    with SessionLocal(restaurante_id=rid_a) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(
            restaurante_id=rid_a, merchant_id=mid_a,
        ).filter(MarketplaceCatalogLink.external_path_key.in_([item_uuid, published_id])).count() == 0
    r_up_apply = client.post(
        apply_url,
        headers=headers_a,
        json={
            "merchant_id": mid_a,
            "action": "upsert_item",
            "payload": upsert_payload,
            "preview_id": r_up_prev.json()["preview_id"],
            "confirm_explicit": True,
        },
    )
    assert r_up_apply.status_code == 200
    assert r_up_apply.json()["readback_status"] == "matched"
    assert client.post(apply_url, headers=headers_a, json=upsert).status_code == 409
    assert len(remote_state["writes"]) == writes + 1
    with SessionLocal(restaurante_id=rid_a) as db:
        link = db.query(MarketplaceCatalogLink).filter_by(
            restaurante_id=rid_a, merchant_id=mid_a, external_path_key=published_id
        ).one()
        assert link.local_id == bidir_env["prod_a"]
        prod_local = db.query(Produto).filter_by(restaurante_id=rid_a, id=bidir_env["prod_a"]).one()
        assert float(prod_local.preco) == 34.90  # cardápio próprio KÔMA intacto

    # I. Consulta status de lote
    r_batch = client.get(
        "/api/integracoes/canais/ifood/catalogo/publicacao/lote/batch-120",
        params={"merchant_id": mid_a},
        headers=headers_a,
    )
    assert r_batch.status_code == 200
    assert r_batch.json()["status"] == "COMPLETED"

    # J. Bloqueio de ambiente comercial (production)
    with SessionLocal(restaurante_id=rid_a) as db:
        binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid_a, merchant_id=mid_a).one()
        binding.environment = "production"
        db.commit()
    r_prod_blocked = client.post(
        prev_url,
        headers=headers_a,
        json={"merchant_id": mid_a, "action": "update_price", "payload": {"external_item_id": item_uuid, "price": "36.00"}},
    )
    assert r_prod_blocked.status_code == 403


def test_import_blocks_unrepresentable_pizza_and_nested_choices_without_losing_preview(bidir_env, monkeypatch):
    rid, mid = bidir_env["rid_a"], bidir_env["merchant_a"]
    cid = str(uuid.uuid4())

    def option(name):
        return {"id": str(uuid.uuid4()), "name": name, "price": {"value": 0}, "status": "AVAILABLE"}

    def group(name, options, maximum=1):
        return {"id": str(uuid.uuid4()), "name": name, "min": 1, "max": maximum, "status": "AVAILABLE", "options": options}

    sizes, flavors = [option("Média"), option("Grande")], [option("Calabresa"), option("Marguerita")]
    pizza = {"id": str(uuid.uuid4()), "name": "Pizza de teste", "status": "AVAILABLE", "type": "PIZZA", "price": {"value": 0},
             "optionGroups": [group("Tamanho", sizes), group("Sabores", flavors, maximum=2)],
             "customizationModifiers": [
                 {"parentCustomizationOptionId": size["id"], "customizationOptionId": flavor["id"],
                  "price": price, "status": "AVAILABLE"}
                 for size, row in zip(sizes, ((40, 44), (55, 65)), strict=True)
                 for flavor, price in zip(flavors, row, strict=True)]}
    parent = option("Bebida")
    parent["optionGroups"] = [group("Temperatura", [option("Com gelo")])]
    nested = {"id": str(uuid.uuid4()), "name": "Escolha aninhada", "status": "AVAILABLE", "price": {"value": 12},
              "optionGroups": [group("Escolha", [parent])]}
    combo = {"id": str(uuid.uuid4()), "name": "Combo de teste", "type": "COMBO", "status": "AVAILABLE",
             "price": {"value": 15}, "optionGroups": [group("Escolha", [option("Acompanhamento")])]}
    paused_choice = option("Pausado")
    paused_choice["status"] = "UNAVAILABLE"
    unavailable = {"id": str(uuid.uuid4()), "name": "Com opção pausada", "status": "AVAILABLE", "price": {"value": 12},
                   "optionGroups": [group("Escolha", [paused_choice])]}
    categories = [{"template": "DEFAULT", "name": "QA", "status": "AVAILABLE", "items": [pizza, nested, combo, unavailable]}]
    catalogs = [{"context": ["DEFAULT"], "status": "AVAILABLE", "catalogId": cid}]
    api = SimpleNamespace(_get_response=lambda path, *a, **k: categories if path.endswith("categories") else catalogs,
                          _json=lambda obj, *_: obj)
    monkeypatch.setattr(remote_service, "read_scoped", lambda db, r, m, fn, expected: fn(api, mid))
    with SessionLocal(restaurante_id=rid) as db:
        preview = remote_service.import_food(db, rid, mid)
        assert not preview["new"]
        manual = {r["external_path_key"]: r for r in preview["unlinked"]}
        assert set(manual) == {item["id"] for item in (pizza, nested, combo, unavailable)}
        assert manual[pizza["id"]]["pizza_fractions"]["matrix"][-1]["exact_price"] in (40, 44, 55, 65)
        assert len(manual[pizza["id"]]["pizza_fractions"]["matrix"]) == 4
        assert manual[nested["id"]]["nested_groups_review"]
        assert manual[combo["id"]]["structure_type"] == "COMBO"
        for item in (pizza, nested, combo, unavailable):
            selection = SimpleNamespace(catalog_id=cid, preview_id=preview["preview_id"], external_path_keys=[item["id"]])
            with pytest.raises(remote_service.StalePreview):
                remote_service.import_food(db, rid, mid, selection=selection)
        assert not db.query(Produto).filter_by(restaurante_id=rid, nome="Pizza de teste").first()


def test_import_respects_effective_default_status_and_price(bidir_env, monkeypatch):
    rid, mid = bidir_env["rid_a"], bidir_env["merchant_a"]
    cid = str(uuid.uuid4())
    paused = {"id": str(uuid.uuid4()), "name": "Canal padrão pausado", "status": "AVAILABLE", "price": {"value": 10},
              "contextModifiers": [{"catalogContext": "DEFAULT", "price": {"value": 12}, "status": "UNAVAILABLE"}]}
    changed = {"id": str(uuid.uuid4()), "name": "Canal padrão com preço próprio", "status": "AVAILABLE", "price": {"value": 10},
               "contextModifiers": [{"catalogContext": "DEFAULT", "price": {"value": 13}, "status": "AVAILABLE"},
                                    {"catalogContext": "WHITELABEL", "status": "AVAILABLE"}]}
    categories = [{"template": "DEFAULT", "name": "QA", "status": "AVAILABLE", "items": [paused, changed]}]
    catalogs = [{"context": ["DEFAULT"], "status": "AVAILABLE", "catalogId": cid}]
    api = SimpleNamespace(_get_response=lambda path, *a, **k: categories if path.endswith("categories") else catalogs,
                          _json=lambda obj, *_: obj)
    monkeypatch.setattr(remote_service, "read_scoped", lambda db, r, m, fn, expected: fn(api, mid))
    with SessionLocal(restaurante_id=rid) as db:
        preview = remote_service.import_food(db, rid, mid)
        assert [r["external_path_key"] for r in preview["unavailable"]] == [paused["id"]]
        assert [r["external_path_key"] for r in preview["new"]] == [changed["id"]]
        assert preview["new"][0]["price"] == 13
        assert {c["context"]: c["price"] for c in preview["new"][0]["channel_contexts"]} == {"DEFAULT": 13, "WHITELABEL": 10}
        selection = SimpleNamespace(catalog_id=cid, preview_id=preview["preview_id"], external_path_keys=[changed["id"]])
        result = remote_service.import_food(db, rid, mid, selection=selection)
        assert result["created"] == 1
        local = db.query(Produto).filter_by(restaurante_id=rid, nome=changed["name"]).one()
        assert local.preco == 13 and not local.ativo


@pytest.mark.parametrize("extra", [
    {"contextModifiers": [{"catalogContext": "DEFAULT", "price": {"value": 7}, "status": "UNAVAILABLE"}]},
    {"shifts": [{"startTime": "18:00", "endTime": "23:00", "friday": True}]},
    {"customizationModifiers": [{"status": "AVAILABLE", "price": 7}]},
    {"price": {"value": 1, "originalValue": 7}},
])
def test_import_option_specific_rules_require_manual_review(bidir_env, monkeypatch, extra):
    rid, mid = bidir_env["rid_a"], bidir_env["merchant_a"]
    cid, item_id = str(uuid.uuid4()), str(uuid.uuid4())
    option = {"id": str(uuid.uuid4()), "name": "Complemento contextual", "status": "AVAILABLE", "price": {"value": 1}, **extra}
    group = {"id": str(uuid.uuid4()), "name": "Escolha", "status": "AVAILABLE", "min": 1, "max": 1, "options": [option]}
    item = {"id": item_id, "name": "Produto contextual", "status": "AVAILABLE", "price": {"value": 12}, "optionGroups": [group]}
    categories = [{"template": "DEFAULT", "name": "QA", "status": "AVAILABLE", "items": [item]}]
    catalogs = [{"context": ["DEFAULT"], "status": "AVAILABLE", "catalogId": cid}]
    api = SimpleNamespace(_get_response=lambda path, *a, **k: categories if path.endswith("categories") else catalogs,
                          _json=lambda obj, *_: obj)
    monkeypatch.setattr(remote_service, "read_scoped", lambda db, r, m, fn, expected: fn(api, mid))
    with SessionLocal(restaurante_id=rid) as db:
        prev = remote_service.import_food(db, rid, mid)
        assert not prev["new"]
        assert len(prev["unlinked"]) == 1 and prev["unlinked"][0]["external_path_key"] == item_id
        assert any("Complementos" in note for note in prev["unlinked"][0]["review_notes"])
        selection = SimpleNamespace(catalog_id=cid, preview_id=prev["preview_id"], external_path_keys=[item_id])
        with pytest.raises(remote_service.StalePreview):
            remote_service.import_food(db, rid, mid, selection=selection)
        assert not db.query(Produto).filter_by(restaurante_id=rid, nome="Produto contextual").first()
