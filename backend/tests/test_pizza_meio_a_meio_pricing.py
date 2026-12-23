"""Tests for Wave 4 Pizza Mode (meio_a_meio pricing, per-size limits, ticket rendering)."""
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.application.orders.commands import CreateOrderCommand, CustomerInput, OrderItemInput
from app.application.orders.service import OrderApplicationService
from app.catalog_addons import CategoriaGrupoModificador, effective_modifier_payloads_by_product
from app.database import tenant_session_scope, SessionLocal, current_restaurante_id
from app.domain.orders.composition import SelectedModifier, composition_presentation
from app.domain.orders.pricing import (
    ItemPricingInput,
    ModifierPricingInput,
    OrderPricingService,
    PricingContext,
)
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.domain.orders.validation import (
    OrderValidationInputItem,
    OrderValidationService,
    ValidationContext,
    ValidationModifier,
    ValidationProduct,
)
from app.application.orders.validation_loader import ValidationDataLoader
from app.domain.orders.errors import ModifierSelectionLimitError
from app.main import app
from app.models import (
    Categoria,
    ConfiguracaoRestaurante,
    GrupoModificador,
    Item,
    ItemModificador,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)
from app.routes.auth import create_access_token

client = TestClient(app)
TENANT_PIZZA = 995


@pytest.fixture(autouse=True)
def setup_pizza_tenant():
    db = SessionLocal()
    try:
        token = current_restaurante_id.set(TENANT_PIZZA)
        try:
            if not db.query(Restaurante).filter_by(id=TENANT_PIZZA).first():
                db.add(Restaurante(id=TENANT_PIZZA, nome="Pizzaria QA Test", slug="pizza-qa-995", plano="pro"))
                db.flush()
            if not db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=TENANT_PIZZA).first():
                db.add(ConfiguracaoRestaurante(restaurante_id=TENANT_PIZZA))
                db.flush()
            if not db.query(Usuario).filter_by(id="admin-pizza-995").first():
                db.add(
                    Usuario(
                        id="admin-pizza-995",
                        restaurante_id=TENANT_PIZZA,
                        nome="Admin Pizza",
                        email="admin995@koma.test",
                        cargo="admin",
                        status="ativo",
                    )
                )
                db.flush()
            db.query(ItemModificador).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(Item).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(ProdutoGrupoModificador).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(CategoriaGrupoModificador).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(Produto).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(OpcaoModificador).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(GrupoModificador).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.query(Categoria).filter_by(restaurante_id=TENANT_PIZZA).delete()
            db.commit()
        finally:
            current_restaurante_id.reset(token)
        yield
    finally:
        db.close()


def _admin_headers():
    token = create_access_token(
        subject="admin-pizza-995",
        restaurante_id=TENANT_PIZZA,
        role="admin",
    )
    return {"Authorization": f"Bearer {token}", "X-Restaurant-Id": str(TENANT_PIZZA)}


def test_domain_meio_a_meio_pricing_rules_and_odd_cents():
    sabores = [
        ModifierPricingInput(id="s1", name="Calabresa", price=Decimal("42.00"), group_id="g1", group_type="meio_a_meio", meio_a_meio_pricing_rule="maior_preco"),
        ModifierPricingInput(id="s2", name="Camarao", price=Decimal("68.00"), group_id="g1", group_type="meio_a_meio", meio_a_meio_pricing_rule="maior_preco"),
        ModifierPricingInput(id="b1", name="Borda Catupiry", price=Decimal("12.00"), group_id="g2", group_type="opcional"),
    ]
    quote_max = OrderPricingService.calculate_quote(
        PricingContext(
            fulfillment=FulfillmentType.PICKUP,
            items=(ItemPricingInput(product_id="p1", name="Pizza G", base_price=Decimal("10.00"), quantity=1, modifiers=tuple(sabores)),),
        )
    )
    # 10 base + max(42, 68) + 12 borda = 90.00
    assert quote_max.subtotal == Decimal("90.00")
    assert quote_max.modifiers_total == Decimal("80.00")
    assert sum((m.unit_price for m in quote_max.items[0].modifiers), Decimal("0.00")) == Decimal("80.00")

    sabores_media = tuple(
        ModifierPricingInput(
            id=f"s{i}",
            name=f"Sabor {i}",
            price=price,
            group_id="g1",
            group_type="meio_a_meio",
            meio_a_meio_pricing_rule="media",
        )
        for i, price in enumerate((Decimal("10.00"), Decimal("10.00"), Decimal("11.00")), start=1)
    )
    quote_media = OrderPricingService.calculate_quote(
        PricingContext(
            fulfillment=FulfillmentType.PICKUP,
            items=(ItemPricingInput(product_id="p1", name="Pizza G", base_price=Decimal("20.00"), quantity=1, modifiers=sabores_media),),
        )
    )
    # (10 + 10 + 11) / 3 = 10.33 -> 20 + 10.33 = 30.33
    assert quote_media.modifiers_total == Decimal("10.33")
    assert quote_media.subtotal == Decimal("30.33")
    assert sum((m.unit_price for m in quote_media.items[0].modifiers), Decimal("0.00")) == Decimal("10.33")

    sabores_soma = tuple(
        ModifierPricingInput(
            id=f"s{i}",
            name=f"Sabor {i}",
            price=price,
            group_id="g1",
            group_type="meio_a_meio",
            meio_a_meio_pricing_rule="soma",
        )
        for i, price in enumerate((Decimal("20.00"), Decimal("25.00")), start=1)
    )
    quote_soma = OrderPricingService.calculate_quote(
        PricingContext(
            fulfillment=FulfillmentType.PICKUP,
            items=(ItemPricingInput(product_id="p1", name="Pizza G", base_price=Decimal("10.00"), quantity=1, modifiers=sabores_soma),),
        )
    )
    assert quote_soma.modifiers_total == Decimal("45.00")
    assert quote_soma.subtotal == Decimal("55.00")


def test_validation_service_uses_meio_a_meio_pricing_rule_for_minimum_subtotal():
    ctx = ValidationContext(
        restaurant_id=TENANT_PIZZA,
        fulfillment=FulfillmentType.DELIVERY,
        delivery_address="Rua Pizza, 100",
        delivery_phone="85999990000",
        minimum_delivery_subtotal=Decimal("50.00"),
        items=(OrderValidationInputItem(product_id="p1", quantity=1, modifier_ids=("s1", "s2")),),
        catalog_products={
            "p1": ValidationProduct(
                id="p1",
                restaurant_id=TENANT_PIZZA,
                name="Pizza G",
                price=Decimal("10.00"),
                is_active=True,
                allowed_modifier_group_ids=("g1",),
                modifier_selection_limits=(("g1", 1, 2, "tipos"),),
            )
        },
        catalog_modifiers={
            "s1": ValidationModifier(id="s1", group_id="g1", restaurant_id=TENANT_PIZZA, name="Calabresa", price=Decimal("30.00"), is_active=True, group_type="meio_a_meio", meio_a_meio_pricing_rule="maior_preco"),
            "s2": ValidationModifier(id="s2", group_id="g1", restaurant_id=TENANT_PIZZA, name="Camarao", price=Decimal("50.00"), is_active=True, group_type="meio_a_meio", meio_a_meio_pricing_rule="maior_preco"),
        },
    )
    validated = OrderValidationService.validate(ctx)
    quote = OrderPricingService.calculate_quote(validated.to_pricing_context())
    assert quote.subtotal == Decimal("60.00")


def test_api_preserves_meio_a_meio_rule_and_per_product_limits_and_persists_order():
    headers = _admin_headers()
    db = SessionLocal()
    try:
        t = current_restaurante_id.set(TENANT_PIZZA)
        try:
            db.add(Categoria(id="cat-pizza", restaurante_id=TENANT_PIZZA, nome="Pizzas", destino_impressao="COZINHA"))
            db.add(Produto(id="pizza-m", restaurante_id=TENANT_PIZZA, nome="Pizza Média", categoria_id="cat-pizza", preco=10.0, ativo=True))
            db.add(Produto(id="pizza-g", restaurante_id=TENANT_PIZZA, nome="Pizza Grande", categoria_id="cat-pizza", preco=15.0, ativo=True))
            db.commit()
        finally:
            current_restaurante_id.reset(t)
    finally:
        db.close()

    res = client.post(
        "/cardapio/modificadores/grupos",
        headers=headers,
        json={
            "nome": "Sabores",
            "tipo": "meio_a_meio",
            "regra_preco_meio_a_meio": "media",
            "min_selecoes": 1,
            "max_selecoes": 2,
            "opcoes": [
                {"nome": "Mussarela", "preco_adicional": 40.0, "ativo": True},
                {"nome": "Camarão", "preco_adicional": 60.0, "ativo": True},
                {"nome": "Quatro Queijos", "preco_adicional": 50.0, "ativo": True},
            ],
            "produto_ids": ["pizza-m", "pizza-g"],
        },
    )
    assert res.status_code == 201, res.text
    created_group = res.json()
    assert created_group["tipo"] == "meio_a_meio"
    assert created_group["regra_preco_meio_a_meio"] == "media"
    option_ids = {op["nome"]: op["id"] for op in created_group["opcoes"]}

    # Configure per-size limit on Pizza Grande (up to 3 flavors) and confirm tipo="meio_a_meio" is NOT clobbered
    db = SessionLocal()
    try:
        t = current_restaurante_id.set(TENANT_PIZZA)
        try:
            link_g = (
                db.query(ProdutoGrupoModificador)
                .filter_by(restaurante_id=TENANT_PIZZA, produto_id="pizza-g", grupo_id=created_group["id"])
                .one()
            )
            link_g.min_selecoes = 1
            link_g.max_selecoes = 3
            link_g.modo_selecao = "tipos"
            db.commit()

            payloads = effective_modifier_payloads_by_product(
                db, TENANT_PIZZA, db.query(Produto).filter_by(restaurante_id=TENANT_PIZZA).all()
            )
            grp_g = payloads["pizza-g"][0]
            assert grp_g["tipo"] == "meio_a_meio"
            assert grp_g["max_selecoes"] == 3
            assert grp_g["regra_preco_meio_a_meio"] == "media"

            # Persist real 3-flavor order: base 15 + avg(40, 60, 50) = 15 + 50 = 65.00
            cmd = CreateOrderCommand(
                restaurant_id=TENANT_PIZZA,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.PICKUP,
                items=(
                    OrderItemInput(
                        product_id="pizza-g",
                        quantity=1,
                        modifier_ids=(option_ids["Mussarela"], option_ids["Camarão"], option_ids["Quatro Queijos"]),
                    ),
                ),
                customer=CustomerInput(name="Cliente QA", phone="85999990001"),
                operator_user_id="admin-pizza-995",
                idempotency_key=f"pizza-test-{uuid.uuid4().hex}",
            )
            order = OrderApplicationService.create_order(db, cmd)
            assert order.total == Decimal("65.00")

            persisted_item = db.query(Item).filter_by(restaurante_id=TENANT_PIZZA, id=order.items[0].item_id).one()
            assert float(persisted_item.preco_unit) == 65.0
            persisted_mods = db.query(ItemModificador).filter_by(restaurante_id=TENANT_PIZZA, item_id=persisted_item.id).all()
            assert round(sum(float(m.preco_aplicado) for m in persisted_mods), 2) == 50.0
        finally:
            current_restaurante_id.reset(t)
    finally:
        db.close()


def test_kitchen_ticket_composition_presentation_renders_pizza_fractions():
    modifiers = [
        SelectedModifier("s1", "Calabresa", 42.0, grupo_id="g1", grupo_nome="Sabores", grupo_tipo="meio_a_meio"),
        SelectedModifier("s2", "Camarão", 68.0, grupo_id="g1", grupo_nome="Sabores", grupo_tipo="meio_a_meio"),
        SelectedModifier("b1", "Catupiry", 12.0, grupo_id="g2", grupo_nome="Borda", grupo_tipo="opcional"),
    ]
    lines, notes = composition_presentation(
        "Sem cebola - Opções: Calabresa, Camarão, Catupiry",
        modifiers,
        grouped=False,
    )
    assert lines == ("SABORES: 1/2 Calabresa, 1/2 Camarão", "BORDA: Catupiry")
    assert notes == "Sem cebola"


def test_group_opt_in_enforces_required_and_maximum_selections_on_checkout():
    with SessionLocal() as db:
        db.add(Categoria(id="cat-limites", restaurante_id=TENANT_PIZZA, nome="Pizzas"))
        db.flush()
        db.add(Produto(
            id="pizza-limites", restaurante_id=TENANT_PIZZA, nome="Pizza Grande",
            categoria_id="cat-limites", preco=45, ativo=True,
        ))
        db.commit()

    payload = {
        "nome": "Sabores",
        "tipo": "meio_a_meio",
        "min_selecoes": 1,
        "max_selecoes": 2,
        "validar_limites_no_pedido": True,
        "categoria_ids": ["cat-limites"],
        "opcoes": [
            {"nome": "Mussarela", "preco_adicional": 0},
            {"nome": "Calabresa", "preco_adicional": 2},
            {"nome": "Camarão", "preco_adicional": 17},
        ],
    }
    created = client.post("/cardapio/modificadores/grupos", json=payload, headers=_admin_headers())
    assert created.status_code == 201, created.text
    group = created.json()
    assert group["validar_limites_no_pedido"] is True
    assert group["min_selecoes"] == 1 and group["max_selecoes"] == 2
    ids = [option["id"] for option in group["opcoes"]]

    with SessionLocal() as db, tenant_session_scope(db, TENANT_PIZZA):
        product = db.query(Produto).filter_by(id="pizza-limites").one()
        public_groups = effective_modifier_payloads_by_product(db, TENANT_PIZZA, [product])
        assert public_groups[product.id][0]["modo_selecao"] == "tipos"

        def validate(modifier_ids):
            return OrderValidationService.validate(ValidationDataLoader.build_validation_context(
                db,
                restaurante_id=TENANT_PIZZA,
                fulfillment=FulfillmentType.PICKUP,
                itens_solicitados=[{"produto_id": "pizza-limites", "modificador_ids": modifier_ids}],
            ))

        for invalid in ([], ids, [ids[1], ids[1]]):
            with pytest.raises(ModifierSelectionLimitError):
                validate(invalid)
        quote = OrderPricingService.calculate_quote(validate(ids[1:]).to_pricing_context())
        assert quote.subtotal == Decimal("62.00")


@pytest.mark.parametrize("channel", [OrderChannel.POS, OrderChannel.WEB_CARDAPIO])
def test_cuscuz_direct_links_prices_and_limits(channel):
    with SessionLocal() as db, tenant_session_scope(db, TENANT_PIZZA):
        db.add(Categoria(id="cat-cuscuz", restaurante_id=TENANT_PIZZA, nome="Pratos"))
        db.flush()
        for size, price in [("P", 10), ("G", 15)]:
            db.add(Produto(id=size, restaurante_id=TENANT_PIZZA, nome=f"Cuscuz {size}",
                           categoria_id="cat-cuscuz", preco=price, ativo=True))
        db.commit()

    def create(name, minimum, maximum, options, products):
        url = "/cardapio/modificadores/grupos"
        res = client.post(url, headers=_admin_headers(), json={
            "nome": name, "tipo": "obrigatorio" if minimum else "opcional",
            "min_selecoes": minimum, "max_selecoes": maximum, "validar_limites_no_pedido": True,
            "opcoes": [{"nome": n, "preco_adicional": price} for n, price in options],
        })
        assert res.status_code == 201, res.text
        group = res.json()
        linked = client.patch(f"{url}/{group['id']}/produtos", headers=_admin_headers(),
                              json={"produto_ids": products, "produto_ids_anteriores": []})
        assert linked.status_code == 200, linked.text
        return {o["nome"]: o["id"] for o in group["opcoes"]}

    fillings = list(create("Recheios", 1, 3, [(n, 0) for n in ["Ovo", "Frango", "Carne", "Queijo"]], ["P", "G"]).values())
    sauces = create("Finalização", 0, 1, [("Vinagrete", 0), ("Molho", 2)], ["P", "G"])
    with SessionLocal() as db, tenant_session_scope(db, TENANT_PIZZA):
        def order(size, ids):
            return OrderApplicationService.create_order(db, CreateOrderCommand(
                restaurant_id=TENANT_PIZZA, channel=channel, fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id=size, quantity=1, modifier_ids=tuple(ids)),),
                customer=CustomerInput(name="QA", phone="85999990001"), operator_user_id="admin-pizza-995",
                idempotency_key=f"cuscuz-{uuid.uuid4().hex}",
            ))
        for invalid in ([], fillings, fillings[:1] + list(sauces.values())):
            with pytest.raises(ModifierSelectionLimitError):
                order("G", invalid)
            db.rollback()
        assert order("P", fillings[:1]).total == Decimal("10.00")
        assert order("G", fillings[:3] + [sauces["Vinagrete"]]).total == Decimal("15.00")
        assert order("G", fillings[:3] + [sauces["Molho"]]).total == Decimal("17.00")
