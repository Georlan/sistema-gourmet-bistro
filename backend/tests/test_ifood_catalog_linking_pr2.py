"""Testes do PR 2: fila de produtos/complementos sem vínculo e prévia de importação."""

from __future__ import annotations

import uuid

from fastapi.testclient import TestClient
import pytest

from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogMappingError
from app.adapters.orders.ifood_order_payload import parse_ifood_order
from app.database import SessionLocal
from app.main import app
from app.models import (
    Categoria,
    Comanda,
    GrupoModificador,
    MarketplaceMerchantBinding,
    MarketplaceCatalogLink,
    MarketplaceCatalogPendingItem,
    OpcaoModificador,
    PrintJob,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.ifood_catalog_linking import (
    list_catalog_linking_state,
    resolve_order_or_queue_pending,
)


@pytest.fixture()
def catalog_env():
    suffix = uuid.uuid4().hex[:6]
    rid_a = 70_000 + 2 * int(suffix, 16)
    rid_b = rid_a + 1
    merchant_a = str(uuid.uuid4())
    merchant_b = str(uuid.uuid4())

    with SessionLocal() as db:
        for rid, label, mid in ((rid_a, "A", merchant_a), (rid_b, "B", merchant_b)):
            db.add(Restaurante(id=rid, nome=f"Catálogo iFood {label} {suffix}", plano="premium"))
            db.flush()
            user = Usuario(
                restaurante_id=rid,
                nome=f"Admin {label}",
                email=f"cat-{label.lower()}-{suffix}@koma.local",
                senha_hash="x",
                role="admin",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            cat = Categoria(id=f"cat-{label}-{suffix}", restaurante_id=rid, nome="Lanches")
            db.add(cat)
            db.flush()
            db.add(
                Produto(
                    id=f"prod-{label}-{suffix}",
                    restaurante_id=rid,
                    categoria_id=cat.id,
                    nome="X-Burger Especial",
                    preco=32.0,
                    ativo=True,
                )
            )
            grp = GrupoModificador(id=f"grp-{label}-{suffix}", restaurante_id=rid, nome="Extras", tipo="opcional")
            db.add(grp)
            db.flush()
            db.add(
                OpcaoModificador(
                    id=f"mod-{label}-{suffix}",
                    restaurante_id=rid,
                    grupo_id=grp.id,
                    nome="Bacon Crocante",
                    preco_adicional=6.0,
                    ativo=True,
                )
            )
            db.add(ProdutoGrupoModificador(restaurante_id=rid, produto_id=f"prod-{label}-{suffix}", grupo_id=grp.id))
            db.add(
                MarketplaceMerchantBinding(
                    id=str(uuid.uuid4()),
                    restaurante_id=rid,
                    provider="ifood",
                    merchant_id=mid,
                    active=True,
                    authorization_status="authorized",
                    authorized_modules={"events": True, "order": True, "catalog": False},
                )
            )
        db.commit()
        user_a = db.query(Usuario).filter(Usuario.restaurante_id == rid_a).one()
        user_b = db.query(Usuario).filter(Usuario.restaurante_id == rid_b).one()
        return {
            "rid_a": rid_a,
            "rid_b": rid_b,
            "merchant_a": merchant_a,
            "merchant_b": merchant_b,
            "prod_a": f"prod-A-{suffix}",
            "mod_a": f"mod-A-{suffix}",
            "headers_a": {"Authorization": f"Bearer {create_access_token(str(user_a.id), rid_a, role='admin')}"},
            "headers_b": {"Authorization": f"Bearer {create_access_token(str(user_b.id), rid_b, role='admin')}"},
        }


def _sample_ifood_order_json(*, merchant_id: str, order_id: str, item_id: str, option_id: str) -> dict:
    return {
        "id": order_id,
        "displayId": "1042",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "orderType": "TAKEOUT",
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-08T02:00:00Z",
        "takeout": {"mode": "DEFAULT", "takeoutDateTime": "2026-12-08T02:15:00Z"},
        "merchant": {"id": merchant_id, "name": "Loja Teste"},
        "customer": {"id": str(uuid.uuid4()), "name": "Cliente Teste"},
        "items": [
            {
                "id": item_id,
                "uniqueId": str(uuid.uuid4()),
                "index": 1,
                "name": "X-Burger Especial",
                "quantity": 1,
                "unitPrice": 32.0,
                "price": 32.0,
                "optionsPrice": 6.0,
                "totalPrice": 38.0,
                "options": [
                    {
                        "id": option_id,
                        "index": 1,
                        "name": "Bacon Crocante",
                        "quantity": 1,
                        "unitPrice": 6.0,
                        "price": 6.0,
                    }
                ],
            }
        ],
        "total": {
            "subTotal": 38.0,
            "deliveryFee": 0.0,
            "benefits": 0.0,
            "additionalFees": 0.0,
            "orderAmount": 38.0,
        },
        "payments": {
            "prepaid": 38.0,
            "pending": 0.0,
            "methods": [{"value": 38.0, "currency": "BRL", "type": "ONLINE", "method": "PIX"}],
        },
    }


def test_queue_requires_one_current_binding_and_exact_merchant(catalog_env):
    client = TestClient(app, headers=catalog_env["headers_a"])
    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    path = "/api/integracoes/canais/ifood/catalogo/pendencias"

    def queue(merchant=mid):
        return client.get(path, params={"merchant_id": merchant})

    assert client.get(path).status_code == 422
    assert queue("").status_code == 422
    assert queue("   ").status_code == 403
    assert queue(catalog_env["merchant_b"]).status_code == 403
    assert queue().status_code == 200
    for changes in (
        {"active": False}, {"authorization_status": "pending"}, {"auto_accept": True},
        {"authorized_modules": {"events": True, "order": False}},
        {"authorized_modules": {"events": "true", "order": True}}, {"environment": "other"},
        {},
    ):
        with SessionLocal(restaurante_id=rid) as db:
            db.query(MarketplaceMerchantBinding).filter_by(merchant_id=mid).update({
                "active": True, "authorization_status": "authorized", "auto_accept": False,
                "environment": "production", "authorized_modules": {"events": True, "order": True}, **changes,
            })
            db.commit()
        assert queue().status_code == (403 if changes else 200)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(MarketplaceMerchantBinding(restaurante_id=rid, provider="ifood", merchant_id=str(uuid.uuid4()), active=True))
        db.commit()
    assert queue().status_code == 403


def test_missing_link_queues_pending_item_with_suggestion_and_batch_preview_resolves(catalog_env):
    client = TestClient(app)
    rid_a = catalog_env["rid_a"]
    merchant_a = catalog_env["merchant_a"]
    headers_a = catalog_env["headers_a"]
    headers_b = catalog_env["headers_b"]

    order_id = str(uuid.uuid4())
    item_uuid = str(uuid.uuid4())
    option_uuid = str(uuid.uuid4())
    raw_order = _sample_ifood_order_json(
        merchant_id=merchant_a,
        order_id=order_id,
        item_id=item_uuid,
        option_id=option_uuid,
    )
    parsed = parse_ifood_order(
        raw_order,
        expected_merchant_id=uuid.UUID(merchant_a),
        expected_order_id=uuid.UUID(order_id),
    )

    # 1. Pedido sem vínculo falha fechado e grava pendência visível (sem comanda/estoque/impressão)
    with SessionLocal() as db:
        with pytest.raises(IfoodCatalogMappingError) as exc_info:
            resolve_order_or_queue_pending(db, order=parsed, restaurant_id=rid_a)
        assert exc_info.value.code == "missing_link"
        db.commit()

        assert db.query(Comanda).filter(Comanda.restaurante_id == rid_a).count() == 0
        assert db.query(PrintJob).filter(PrintJob.restaurante_id == rid_a).count() == 0

    # 2. Fila de pendências visível no tenant A (com sugestão por nome, auto_confirmed=False) e isolada do tenant B
    r_queue_a = client.get("/api/integracoes/canais/ifood/catalogo/pendencias", params={"merchant_id": merchant_a}, headers=headers_a)
    assert r_queue_a.status_code == 200
    pending = r_queue_a.json()["pending_items"]
    assert len(pending) == 1
    assert pending[0]["external_path_key"] == item_uuid
    assert pending[0]["suggested_local_id"] == catalog_env["prod_a"]
    assert pending[0]["auto_confirmed"] is False

    r_queue_b = client.get("/api/integracoes/canais/ifood/catalogo/pendencias", params={"merchant_id": catalog_env["merchant_b"]}, headers=headers_b)
    assert r_queue_b.status_code == 200
    assert r_queue_b.json()["pending_items"] == []

    # 3. Prévia e aplicação em lote de produto + opção
    entries = [
        {"external_path_key": item_uuid, "local_id": catalog_env["prod_a"], "external_name": "X-Burger Especial"},
        {"external_path_key": f"{item_uuid}/{option_uuid}", "local_id": catalog_env["mod_a"], "external_name": "Bacon Crocante"},
    ]
    r_prev = client.post(
        "/api/integracoes/canais/ifood/catalogo/vinculos/previa",
        json={"merchant_id": merchant_a, "entries": entries},
        headers=headers_a,
    )
    assert r_prev.status_code == 200
    assert len(r_prev.json()["new"]) == 2
    assert r_prev.json()["conflicts"] == []

    r_apply = client.post(
        "/api/integracoes/canais/ifood/catalogo/vinculos/aplicar",
        json={"merchant_id": merchant_a, "entries": entries},
        headers=headers_a,
    )
    assert r_apply.status_code == 200
    assert r_apply.json()["applied"] == 2

    # 4. Conflito detectado ao tentar vincular o mesmo path a outro item sem overwrite
    r_conflict = client.post(
        "/api/integracoes/canais/ifood/catalogo/vinculos/previa",
        json={
            "merchant_id": merchant_a,
            "entries": [{"external_path_key": f"{item_uuid}/{option_uuid}", "local_id": "outro-mod-inexistente"}],
        },
        headers=headers_a,
    )
    assert r_conflict.status_code == 200
    assert len(r_conflict.json()["conflicts"]) == 1

    # 5. Agora o resolvedor resolve o pedido sem falhas
    with SessionLocal() as db:
        resolved = resolve_order_or_queue_pending(db, order=parsed, restaurant_id=rid_a)
        assert resolved.items[0].product_id == catalog_env["prod_a"]
        assert resolved.items[0].options[0].modifier_id == catalog_env["mod_a"]


def test_authorized_catalog_import_blocks_unauthorized_and_prevents_duplicates(catalog_env):
    client = TestClient(app)
    rid_a = catalog_env["rid_a"]
    merchant_a = catalog_env["merchant_a"]
    merchant_b = catalog_env["merchant_b"]
    headers_a = catalog_env["headers_a"]

    import_items = [
        {"external_path_key": str(uuid.uuid4()), "name": "Refrigerante Lata", "price": 8.0, "category_name": "Bebidas"},
        {"external_path_key": str(uuid.uuid4()), "name": "X-Burger Especial", "price": 32.0},  # conflito por nome
    ]

    # 1. Bloqueado quando módulo catalog=False
    r_forbidden = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/previa",
        json={"merchant_id": merchant_a, "items": import_items},
        headers=headers_a,
    )
    assert r_forbidden.status_code == 403

    # 2. Autoriza módulo catalog na loja A; tentativa em merchant_b (loja alheia) continua bloqueada
    with SessionLocal() as db:
        binding = db.query(MarketplaceMerchantBinding).filter(
            MarketplaceMerchantBinding.restaurante_id == rid_a,
            MarketplaceMerchantBinding.merchant_id == merchant_a,
        ).one()
        binding.authorized_modules = {"events": True, "order": True, "catalog": True}
        db.commit()

    r_other_store = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/previa",
        json={"merchant_id": merchant_b, "items": import_items},
        headers=headers_a,
    )
    assert r_other_store.status_code == 403

    # 3. Prévia identifica 1 novo e 1 conflito (sem sobrescrita silenciosa)
    r_prev = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/previa",
        json={"merchant_id": merchant_a, "items": import_items},
        headers=headers_a,
    )
    assert r_prev.status_code == 200
    assert len(r_prev.json()["new"]) == 1
    assert len(r_prev.json()["conflicts"]) == 1

    path = import_items[0]["external_path_key"]
    bad_batch = [
        import_items[0],
        {**import_items[0], "external_path_key": path.upper()},
        {"external_path_key": f"{path}/{uuid.uuid4()}", "name": "Bacon"},
        {"external_path_key": f"{path}/{uuid.uuid4()}/{uuid.uuid4()}", "name": "Ponto"},
    ]
    bad_payload = {"merchant_id": merchant_a, "items": bad_batch}
    bad_preview = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/previa", json=bad_payload, headers=headers_a,
    )
    assert bad_preview.status_code == 200
    assert [conflict["reason"] for conflict in bad_preview.json()["conflicts"]] == [
        "duplicate_in_batch", "modifier_path_requires_manual_link", "modifier_path_requires_manual_link",
    ]
    rejected = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/aplicar", json=bad_payload, headers=headers_a,
    )
    assert rejected.status_code == 422

    # 4. Importar apenas o item sem conflito e repetir é idempotente (não duplica)
    clean_item = [import_items[0]]
    r_imp1 = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/aplicar",
        json={"merchant_id": merchant_a, "items": clean_item},
        headers=headers_a,
    )
    assert r_imp1.status_code == 200
    assert r_imp1.json()["created"] == 1

    r_imp2 = client.post(
        "/api/integracoes/canais/ifood/catalogo/importar/aplicar",
        json={"merchant_id": merchant_a, "items": clean_item},
        headers=headers_a,
    )
    assert r_imp2.status_code == 200
    assert r_imp2.json()["created"] == 0
    assert r_imp2.json()["skipped_existing"] == 1


def test_import_preview_protects_price_identity_and_local_menu(catalog_env):
    client = TestClient(app)
    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    with SessionLocal() as db:
        binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid).one()
        binding.authorized_modules = {"catalog": True, "order": True, "events": True}
        db.commit()

    def post(action, *items):
        return client.post(
            f"/api/integracoes/canais/ifood/catalogo/importar/{action}",
            json={"merchant_id": mid, "items": list(items)}, headers=catalog_env["headers_a"],
        )

    key = str(uuid.uuid4())
    row = {"external_path_key": key, "item_id": key, "product_id": str(uuid.uuid4()),
           "name": "Suco da casa", "price": "8.50", "category_name": "Bebidas", "description": "Sem açúcar"}
    for price in (None, 0, -1, "NaN", "Infinity", "0.001", "invalido", True, "1000000000000"):
        invalid = dict(row, price=price)
        assert post("previa", invalid).json()["conflicts"][0]["reason"] == "invalid_price"
        assert post("aplicar", invalid).status_code == 422
    assert post("aplicar", dict(row, external_path_key=row["product_id"])).status_code == 422
    assert post("aplicar", dict(row, option_groups=[{"name": "Escolhas"}])).status_code == 422
    assert post("aplicar", dict(row, available=False)).status_code == 422
    assert post("aplicar", row, dict(row, item_id=None, external_path_key=str(uuid.uuid4()))).status_code == 422
    assert post("aplicar", row).json()["created"] == 1
    assert post("aplicar", row).json()["skipped_existing"] == 1
    updated = dict(row, price="9.75")
    assert post("previa", updated).json()["updates"][0]["changes"]["price"] == {"local": 8.5, "external": 9.75}
    assert post("aplicar", updated).status_code == 422
    with SessionLocal() as db:
        product = db.query(Produto).filter_by(restaurante_id=rid, nome=row["name"]).one()
        assert product.preco == 8.5 and not product.ativo and product.descricao == row["description"]
        assert product.categoria.nome == "Bebidas"
        assert not db.query(Categoria).filter_by(restaurante_id=rid, nome="Importados iFood").count()
        queue = list_catalog_linking_state(db, restaurant_id=rid, merchant_id=mid)
        assert [link["external_path_key"] for link in queue["links"]] == [key]
        assert product.categoria.destino_impressao == "NENHUM"
        assert product.cardapio_id is None
        # Uma linha sem opções é resolvida pelo ID de item, mesmo com outro productId.
        oid = str(uuid.uuid4())
        raw = _sample_ifood_order_json(merchant_id=mid, order_id=oid, item_id=key, option_id=str(uuid.uuid4()))
        raw["items"][0].update(options=[], optionsPrice=0, unitPrice=38, price=38)
        order = parse_ifood_order(raw, expected_merchant_id=mid, expected_order_id=oid)
        resolved = resolve_order_or_queue_pending(db, order=order, restaurant_id=rid)
        assert resolved.items[0].product_id == product.id
        raw["items"][0]["id"] = row["product_id"]
        other = parse_ifood_order(raw, expected_merchant_id=mid, expected_order_id=oid)
        with pytest.raises(IfoodCatalogMappingError, match="missing_link"):
            resolve_order_or_queue_pending(db, order=other, restaurant_id=rid)


def test_remote_catalog_selection_rechecks_source_and_local_revision(catalog_env, monkeypatch):
    from app.services import ifood_catalog_remote as remote
    from app.services.ifood_pilot import IfoodPilotBlocked

    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    cid, key, other = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    rows = [{"external_path_key": key, "name": "Novo", "category_name": "Bebidas", "price": 7},
            {"external_path_key": other, "name": "Combo", "category_name": "Bebidas", "options": True}]

    def read(db, tenant, module, fn, *, expected):
        if (tenant, expected, module) != (rid, mid, "catalog"):
            raise IfoodPilotBlocked("mismatch")
        return cid, rows

    monkeypatch.setattr(remote, "read_scoped", read)
    client = TestClient(app)
    path = "/api/integracoes/canais/ifood/catalogo/importacao/ifood"
    payload = {"merchant_id": mid}
    headers = catalog_env["headers_a"]
    assert client.post(path, headers=catalog_env["headers_b"], json=payload).status_code == 403
    assert client.post(path, headers=headers, json=payload).status_code == 403
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=mid).one()
        row.authorized_modules = dict(row.authorized_modules, catalog=True)
        db.commit()
    preview = client.post(path, headers=headers, json=payload).json()
    assert len(preview["new"]) == len(preview["unlinked"]) == 1
    selection = dict(**payload, catalog_id=cid, preview_id=preview["preview_id"], external_path_keys=[key])

    def apply(**kwargs):
        return client.post(path + "/aplicar", headers=headers, json={**selection, **kwargs})

    assert apply(external_path_keys=[other]).status_code == 409
    assert apply(external_path_keys=[key, key]).status_code == 409
    rows[0]["price"] = 9
    assert apply().status_code == 409
    rows[0]["price"] = 7
    assert apply().json()["created"] == 1
    assert apply().status_code == 409
    assert len(client.post(path, headers=headers, json=payload).json()["existing"]) == 1
    with SessionLocal(restaurante_id=rid) as db:
        product = db.query(Produto).filter_by(restaurante_id=rid, nome="Novo").one()
        assert not product.ativo and product.preco == 7


def _choice_group(name):
    return dict(id=str(uuid.uuid4()), name=name, min=1, max=1, status="AVAILABLE", options=[
        dict(id=str(uuid.uuid4()), name=f"{name} {i}", price={"value": 0}, status="AVAILABLE") for i in range(2)
    ])


def test_pizza_single_selection_requires_exact_price_grid():
    from app.services.ifood_catalog_groups import normalize_groups

    sizes, flavors = _choice_group("Tamanho"), _choice_group("Sabor")
    grid = [dict(parentCustomizationOptionId=size["id"], customizationOptionId=flavor["id"],
                 price=10 + 10 * s + 2 * f, status="AVAILABLE")
            for s, size in enumerate(sizes["options"]) for f, flavor in enumerate(flavors["options"])]
    item = dict(price={"value": 0}, optionGroups=[sizes, flavors], customizationModifiers=grid)
    base, groups = normalize_groups(item, "PIZZA")
    assert base == 10
    assert [[o["price"] for o in g["options"]] for g in groups] == [[0, 10], [0, 2]]
    assert normalize_groups(dict(item, customizationModifiers=grid[:-1]), "PIZZA") is None
    assert normalize_groups(dict(item, shifts=[{"startTime": "07:00"}]), "PIZZA") is None
    grid[0]["price"] += 1
    assert normalize_groups(item, "PIZZA") is None
    grid[0]["price"] -= 1
    flavors["max"] = 2
    assert normalize_groups(item, "PIZZA") is None


def test_remote_groups_create_paused_with_option_paths(catalog_env, monkeypatch):
    from types import SimpleNamespace

    from app.models import MarketplaceCatalogLink, ProdutoGrupoModificador
    from app.services import ifood_catalog_remote as remote

    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    cid, key = str(uuid.uuid4()), str(uuid.uuid4())
    group = dict(_choice_group("Extras do almoço"), max=5)
    option = group["options"][0]
    option.update(externalCode="extra-1", price={"value": 1.25})
    days = "monday tuesday wednesday thursday friday saturday sunday".split()
    shifts = [dict(startTime="00:00", endTime="23:59", **dict.fromkeys(days, True))]
    item = dict(id=key, name="Almoço", price={"value": 15}, status="AVAILABLE", shifts=shifts, optionGroups=[group])
    categories = [dict(template="DEFAULT", name="Pratos", status="AVAILABLE", items=[item])]
    catalogs = [dict(context=["DEFAULT"], status="AVAILABLE", catalogId=cid)]
    api = SimpleNamespace(
        _get_response=lambda path, *a, **k: categories if path.endswith("categories") else catalogs,
        _json=lambda obj, *_: obj,
    )
    monkeypatch.setattr(remote, "read_scoped", lambda db, r, m, fn, expected: fn(api, mid))
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=mid).one()
        row.authorized_modules = dict(row.authorized_modules, catalog=True)
        db.flush()
        preview = remote.import_food(db, rid, mid)
        assert preview["new"][0]["groups"][0]["max"] == 5
        selection = SimpleNamespace(catalog_id=cid, preview_id=preview["preview_id"], external_path_keys=[key])
        option["status"] = "UNAVAILABLE"
        with pytest.raises(remote.StalePreview):
            remote.import_food(db, rid, mid, selection=selection)
        option["status"] = "AVAILABLE"
        assert remote.import_food(db, rid, mid, selection=selection, operator_id=77)["created"] == 1
        product = db.query(Produto).filter_by(restaurante_id=rid, nome="Almoço").one()
        assert not product.ativo
        rule = db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=product.id).one()
        assert (rule.min_selecoes, rule.max_selecoes, rule.modo_selecao) == (1, 5, "porcoes")
        link = db.query(MarketplaceCatalogLink).filter_by(
            restaurante_id=rid, merchant_id=mid, external_path_key=key + "/" + option["id"]).one()
        assert link.external_code == "extra-1" and link.confirmed_by_operator_id == "77"
        assert db.get(OpcaoModificador, link.local_id).preco_adicional == 1.25
        assert len(remote.import_food(db, rid, mid)["existing"]) == 1
        with pytest.raises(remote.StalePreview):
            remote.import_food(db, rid, mid, selection=selection)


def test_modifier_link_must_match_effective_group_and_not_resolve_wrong_pending(catalog_env):
    from app.services.ifood_catalog_linking import apply_batch_catalog_links, preview_batch_catalog_links

    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    root, ext_option, event = (str(uuid.uuid4()) for _ in range(3))
    wrong_group, wrong_option = str(uuid.uuid4()), str(uuid.uuid4())
    order = parse_ifood_order(_sample_ifood_order_json(
        merchant_id=mid, order_id=event, item_id=root, option_id=ext_option),
        expected_merchant_id=uuid.UUID(mid), expected_order_id=uuid.UUID(event))
    path = f"{root}/{ext_option}"
    parent = {"external_path_key": root, "local_id": catalog_env["prod_a"]}
    wrong = {"external_path_key": path, "local_id": wrong_option}
    correct = {"external_path_key": path, "local_id": catalog_env["mod_a"]}
    with SessionLocal(restaurante_id=rid) as db:
        db.add(GrupoModificador(id=wrong_group, restaurante_id=rid, nome="Outro grupo", tipo="opcional"))
        db.flush()
        db.add(OpcaoModificador(id=wrong_option, restaurante_id=rid, grupo_id=wrong_group,
                               nome="Bacon Crocante", preco_adicional=6, ativo=True))
        db.commit()
        # Wrong companion must be refused even when the parent appears later in the batch.
        preview = preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[wrong, parent])
        assert any(row["reason"] == "modifier_not_in_product_group" for row in preview["conflicts"])
        with pytest.raises(ValueError, match="complemento"):
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[wrong, parent])
        db.rollback()
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, merchant_id=mid).count() == 0

        assert apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[parent])["applied"] == 1
        db.commit()
        with pytest.raises(IfoodCatalogMappingError):
            resolve_order_or_queue_pending(db, order=order, restaurant_id=rid)
        db.commit()
        queue = list_catalog_linking_state(db, restaurant_id=rid, merchant_id=mid)
        pending = queue["pending_items"][0]
        assert pending["suggested_local_id"] == catalog_env["mod_a"]
        assert pending["external_path_key"] == path

        # Through the actual administrative POST; the incorrect mapping must
        # not mark the pending item resolved or create a local link.
        client = TestClient(app)
        payload = {"merchant_id": mid, "entries": [wrong]}
        response = client.post("/api/integracoes/canais/ifood/catalogo/vinculos/aplicar",
                               headers=catalog_env["headers_a"], json=payload)
        assert response.status_code == 422
        assert "complemento" in response.json()["detail"]
        db.expire_all()
        pending = db.query(MarketplaceCatalogPendingItem).filter_by(restaurante_id=rid, external_path_key=path).one()
        assert pending.status == "pending"
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=path).first()
        response = client.post("/api/integracoes/canais/ifood/catalogo/vinculos/aplicar",
                               headers=catalog_env["headers_a"], json={"merchant_id": mid, "entries": [correct]})
        assert response.status_code == 200
        db.expire_all()
        assert db.query(MarketplaceCatalogPendingItem).filter_by(restaurante_id=rid, external_path_key=path).one().status == "resolved"
        assert resolve_order_or_queue_pending(db, order=order, restaurant_id=rid).items[0].options[0].modifier_id == catalog_env["mod_a"]


def test_modifier_link_rechecks_group_drift_and_protects_existing_root_children(catalog_env):
    from app.services.ifood_catalog_linking import apply_batch_catalog_links, preview_batch_catalog_links

    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    root, ext_opt, ext_opt2 = (str(uuid.uuid4()) for _ in range(3))
    child_path, later_path = f"{root}/{ext_opt}", f"{root}/{ext_opt2}"
    parent = {"external_path_key": root, "local_id": catalog_env["prod_a"]}
    child = {"external_path_key": child_path, "local_id": catalog_env["mod_a"]}
    later = {"external_path_key": later_path, "local_id": catalog_env["mod_a"]}
    with SessionLocal(restaurante_id=rid) as db:
        assert not preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[child, parent])["conflicts"]
        assert apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[child, parent])["applied"] == 2
        db.commit()

        # Overwriting just the root would orphan the child's valid mapping.
        product = db.query(Produto).filter_by(restaurante_id=rid, id=catalog_env["prod_a"]).one()
        other_id = str(uuid.uuid4())
        db.add(Produto(id=other_id, restaurante_id=rid, categoria_id=product.categoria_id,
                       nome="Outro produto", preco=11, ativo=True))
        db.commit()
        overwrite = {"external_path_key": root, "local_id": other_id}
        with pytest.raises(ValueError, match="complemento"):
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[overwrite], allow_overwrite=True)
        db.rollback()
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=root).one().local_id == catalog_env["prod_a"]

        # Preview valid, then the relationship changes before confirmation.
        assert not preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[later])["conflicts"]
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=catalog_env["prod_a"]).delete()
        db.commit()
        with pytest.raises(ValueError, match="complemento"):
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[later])
        db.rollback()
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=later_path).first()
        # Reconfirming an existing now-invalid association cannot resolve a new pending item.
        preview = preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[child])
        assert not preview["existing"]
        assert preview["conflicts"][0]["reason"] == "modifier_not_in_product_group"
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=child_path).one().local_id == catalog_env["mod_a"]


def test_modifier_guard_accepts_inheritance_and_explicit_coherent_overwrite(catalog_env):
    from app.catalog_addons import CategoriaGrupoModificador
    from app.services.ifood_catalog_linking import apply_batch_catalog_links, preview_batch_catalog_links

    rid, mid = catalog_env["rid_a"], catalog_env["merchant_a"]
    root, ext = str(uuid.uuid4()), str(uuid.uuid4())
    path = f"{root}/{ext}"
    new_cat, new_prod, new_group, new_mod = (str(uuid.uuid4()) for _ in range(4))
    with SessionLocal(restaurante_id=rid) as db:
        product = db.query(Produto).filter_by(restaurante_id=rid, id=catalog_env["prod_a"]).one()
        option = db.get(OpcaoModificador, catalog_env["mod_a"])
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=product.id).delete()
        db.add(CategoriaGrupoModificador(restaurante_id=rid, categoria_id=product.categoria_id,
                                         grupo_id=option.grupo_id))
        db.commit()
        initial = [{"external_path_key": path, "local_id": option.id},
                   {"external_path_key": root, "local_id": product.id}]
        assert apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=initial)["applied"] == 2
        db.commit()

        db.add(Categoria(id=new_cat, restaurante_id=rid, nome="Uma categoria distinta"))
        db.add(GrupoModificador(id=new_group, restaurante_id=rid, nome="Grupo novo", tipo="opcional"))
        db.flush()
        db.add(Produto(id=new_prod, restaurante_id=rid, categoria_id=new_cat, nome="Produto novo", preco=11, ativo=True))
        db.add(OpcaoModificador(id=new_mod, restaurante_id=rid, grupo_id=new_group, nome="Opção nova", preco_adicional=1, ativo=True))
        db.flush()
        db.add(ProdutoGrupoModificador(restaurante_id=rid, produto_id=new_prod, grupo_id=new_group))
        db.commit()
        replacement = [{"external_path_key": path, "local_id": new_mod},
                       {"external_path_key": root, "local_id": new_prod}]
        preview = preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid,
                                             entries=replacement, allow_overwrite=True)
        assert {r["reason"] for r in preview["conflicts"]} == {"already_linked_to_different_local_item"}
        assert apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid,
                                         entries=replacement, allow_overwrite=True)["applied"] == 2
        db.commit()
        assert {r.external_path_key: r.local_id for r in db.query(MarketplaceCatalogLink).filter_by(
            restaurante_id=rid, merchant_id=mid)} == {root: new_prod, path: new_mod}
        archive = db.get(OpcaoModificador, new_mod)
        archive.arquivada = True
        db.commit()
        assert preview_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[replacement[0]])["conflicts"][0]["reason"] == "local_modifier_not_found"
