"""RT01 over real HTTP boundaries; the separate PG17 harness measures locking and RLS."""
from copy import deepcopy
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from sqlalchemy import func

from app.database import SessionLocal
from app.models import (
    Comanda, ConfiguracaoRestaurante, Cupom, IntegrationOutbox, Item, Lancamento,
    OnlinePaymentIntent, OpcaoModificador, Pagamento, PrintJob, Produto,
)
from tests.characterization.orders.fixtures import char_client, char_setup

BURGER = "prod-char-simples"
DRINK = "prod-char-refri"
BACON = "mod-char-bacon"
CHEDDAR = "mod-char-cheddar"


def _catalog(client, tenant):
    response = client.get("/api/cardapio-digital/public", params={"restaurante_id": tenant})
    assert response.status_code == 200, response.text
    return response.json()


def _payload(client, tenant, items, *, amount, fee=0, discount=0, offer=None):
    catalog = _catalog(client, tenant)
    products = {p["id"]: p for p in catalog["produtos"] + catalog["produtos_promocionais"]}
    assert catalog["revisao_checkout_versao"] == 1
    lines = []
    for pid, quantity, options in items:
        product = products[pid]
        options_by_id = {
            option["id"]: {
                "grupo_id": group["id"], "opcao_id": option["id"],
                "preco_centavos": round(option["preco_adicional"] * 100),
            }
            for group in product["grupos_modificadores"]
            for option in group["opcoes"]
        }
        lines.append({
            "produto_id": pid, "quantidade": quantity, "catalogo": product["revisao_checkout"],
            "opcoes": [options_by_id[oid] for oid in options],
        })
    payload = {
        "restaurante_id": tenant, "cliente_nome": "Cliente revisão",
        "cliente_telefone": f"859{uuid4().int % 10**8:08d}",
        "tipo_pedido": "delivery" if fee else "retirada",
        "endereco_entrega": "Rua Teste 20, Centro" if fee else "",
        "idempotency_key": str(uuid4()), "total_esperado_centavos": amount,
        "itens": [
            {"produto_id": pid, "quantidade": qty, "modificador_ids": mods}
            for pid, qty, mods in items
        ],
        "revisao_checkout": {
            "versao": 1, "linhas": lines, "frete_centavos": fee,
            "restaurante_id": tenant, "modalidade": "delivery" if fee else "retirada",
            "usar_cashback": False,
            "cupom_centavos": discount, "cashback_centavos": 0, "total_centavos": amount,
        },
    }
    if offer is not None:
        campaign = next(p for p in catalog["promocoes"] if p["id"] == offer)
        payload.update(promocao_id=offer, promocao_preco_esperado=campaign["preco"],
                       promocao_item_indices=list(range(len(items))))
        payload["revisao_checkout"]["promocao"] = campaign["revisao_checkout"]
        payload["revisao_checkout"]["promocao_indices"] = payload["promocao_item_indices"]
    return payload


def _post(client, payload):
    return client.post("/cardapio/pedidos", json=payload)


def _effect_counts(tenant):
    with SessionLocal(restaurante_id=tenant) as db:
        return tuple(db.query(func.count()).select_from(table).filter_by(restaurante_id=tenant).scalar()
                     for table in (Comanda, Lancamento, Item, Pagamento, OnlinePaymentIntent, IntegrationOutbox, PrintJob))


def _assert_conflict(client, payload):
    tenant = payload["restaurante_id"]
    before = _effect_counts(tenant)
    response = _post(client, payload)
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["codigo"] == "checkout_revisao_alterada"
    assert _effect_counts(tenant) == before
    return response.json()["detail"]


def test_rt01_same_total_rejects_and_replays_after_catalog_update(char_client, char_setup):
    rid = char_setup["restaurant_id"]
    payload = _payload(char_client, rid, [(BURGER, 1, []), (DRINK, 1, [])], amount=3300)
    with SessionLocal(restaurante_id=rid) as db:
        products = db.query(Produto).filter(Produto.id.in_([BURGER, DRINK])).all()
        original = {p.id: p.preco for p in products}
        for product in products:
            product.preco = original[product.id] + (2 if product.id == BURGER else -2)
        db.commit()
    try:
        detail = _assert_conflict(char_client, payload)
        assert detail["valores"]["total_centavos"] == 3300
        assert [(line["produto_id"], line["preco_base_centavos"]) for line in detail["itens"]] == [
            (BURGER, 2700), (DRINK, 600),
        ]
        new_attempt = _payload(char_client, rid, [(BURGER, 1, []), (DRINK, 1, [])], amount=3300)
        first = _post(char_client, new_attempt)
        assert first.status_code == 201, first.text
        with SessionLocal(restaurante_id=rid) as db:
            for product in db.query(Produto).filter(Produto.id.in_(original)).all():
                product.preco = original[product.id]
            db.commit()
        replay = _post(char_client, new_attempt)
        assert replay.status_code == 201, replay.text
        assert replay.json()["comanda_id"] == first.json()["comanda_id"]
        divergent = deepcopy(new_attempt)
        divergent["revisao_checkout"]["linhas"][0]["catalogo"] = "f" * 64
        assert _post(char_client, divergent).status_code == 409
    finally:
        with SessionLocal(restaurante_id=rid) as db:
            for product in db.query(Produto).filter(Produto.id.in_(original)).all():
                product.preco = original[product.id]
            db.commit()


@pytest.mark.parametrize("change", ["price", "unavailable", "quantity", "other", "option_price", "option_inactive", "duplicate"])
def test_rt01_scopes_catalog_changes_to_order(char_client, char_setup, change):
    rid = char_setup["restaurant_id"]
    mods = [BACON, BACON] if change == "duplicate" else [BACON]
    payload = _payload(char_client, rid, [(BURGER, 1, mods)], amount=2500 + len(mods) * 500)
    with SessionLocal(restaurante_id=rid) as db:
        target = attr = previous = None
        if change in {"price", "unavailable", "other"}:
            target = db.query(Produto).filter_by(id=DRINK if change == "other" else BURGER).one()
            attr = "ativo" if change == "unavailable" else "preco"
        elif change in {"option_price", "option_inactive"}:
            target = db.query(OpcaoModificador).filter_by(id=BACON).one()
            attr = "preco_adicional" if change == "option_price" else "ativo"
        if target is not None:
            previous = getattr(target, attr)
            setattr(target, attr, False if attr == "ativo" else previous + 2)
            db.commit()
        if change == "quantity":
            payload["itens"][0]["quantidade"] = 2
        try:
            if change in {"other", "duplicate"}:
                result = _post(char_client, payload)
                assert result.status_code == 201, result.text
                assert result.json()["total"] == payload["total_esperado_centavos"] / 100
            else:
                _assert_conflict(char_client, payload)
        finally:
            if target is not None:
                setattr(target, attr, previous)
                db.commit()


def test_rt01_legacy_client_and_no_revision_upgrade_of_an_existing_key(char_client, char_setup):
    rid = char_setup["restaurant_id"]
    payload = _payload(char_client, rid, [(BURGER, 1, [])], amount=2500)
    legacy = {key: value for key, value in payload.items() if key != "revisao_checkout"}
    first = _post(char_client, legacy)
    assert first.status_code == 201, first.text
    assert _post(char_client, legacy).json()["comanda_id"] == first.json()["comanda_id"]
    assert _post(char_client, payload).status_code == 409


def test_rt01_shipping_and_coupon_are_independent_of_total(char_client, char_setup):
    rid = char_setup["restaurant_id"]
    code = f"RT{uuid4().hex[:8].upper()}"
    with SessionLocal(restaurante_id=rid) as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        original = config.taxa_entrega_fixa
        db.add(Cupom(restaurante_id=rid, codigo=code, tipo_desconto="fixo", valor_desconto=2, ativo=True))
        db.commit()
        payload = _payload(char_client, rid, [(BURGER, 1, [])], amount=3000, fee=700, discount=200)
        payload["cupom_codigo"] = code
        payload["revisao_checkout"]["cupom_codigo"] = code
        try:
            config.taxa_entrega_fixa = 8
            coupon = db.query(Cupom).filter_by(restaurante_id=rid, codigo=code).one()
            coupon.valor_desconto = 3
            db.commit()
            amounts = _assert_conflict(char_client, payload)["valores"]
            assert amounts == {"frete_centavos": 800, "cupom_centavos": 300, "cashback_centavos": 0, "total_centavos": 3000}
            assert db.query(Cupom).filter_by(restaurante_id=rid, codigo=code).one().usos_atuais in (None, 0)
            coupon.valido_ate = datetime(2000, 1, 1, tzinfo=timezone.utc)
            db.commit()
            assert _assert_conflict(char_client, payload)["motivo"] == "cupom"
        finally:
            config.taxa_entrega_fixa = original
            db.query(Cupom).filter_by(restaurante_id=rid, codigo=code).delete()
            db.commit()


@pytest.mark.parametrize("expired", [False, True])
def test_rt01_promotion_terms_and_expiry(char_client, char_setup, expired):
    rid = char_setup["restaurant_id"]
    offer = {"id": "rt01", "nome": "Combo", "preco": 30,
             "componentes": [[BURGER], [DRINK]], "ativo": True}
    with SessionLocal(restaurante_id=rid) as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        original = config.promocoes
        config.promocoes = [offer]
        db.commit()
        try:
            payload = _payload(char_client, rid, [(BURGER, 1, []), (DRINK, 1, [])], amount=3000, offer="rt01")
            control = _post(char_client, {**payload, "idempotency_key": str(uuid4())})
            assert control.status_code == 201, control.text
            config.promocoes = [{**offer, **(
                {"fim_em": "2000-01-01T00:00:00Z"} if expired else {"componentes": [[DRINK], [BURGER]]}
            )}]
            db.commit()
            assert _assert_conflict(char_client, payload)["motivo"] == "promocao"
        finally:
            config.promocoes = original
            db.commit()


@pytest.mark.parametrize(
    "change", [{"tipo_pedido": "consumo_local"}, {"usar_cashback": True}, {"cupom_codigo": "OUTRO"}],
)
def test_rt01_binds_review_to_the_submitted_intent(char_client, char_setup, change):
    rid = char_setup["restaurant_id"]
    payload = _payload(char_client, rid, [(BURGER, 1, [])], amount=2500)
    assert _assert_conflict(char_client, payload | change)["motivo"] == "composicao"
