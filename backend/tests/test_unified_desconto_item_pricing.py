"""Testes focais de unificação de preço para promoções ``desconto_item``."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace

from app.application.orders.pricing_loader import (
    effective_product_price,
    resolve_effective_product_offer,
)
from app.domain.orders.pricing import (
    ItemPricingInput,
    ModifierPricingInput,
    OrderPricingService,
    PricingContext,
)
from app.domain.orders.types import FulfillmentType
from app.promotions import active_item_discounts_by_product


NOW = datetime(2026, 12, 23, 18, 0, tzinfo=timezone.utc)


def _promo(
    *,
    promo_id: str = "promo-1",
    nome: str = "X-Burger em Oferta",
    tipo: str = "desconto_item",
    preco: float = 10.0,
    componentes: list[list[str]] | None = None,
    ativo: bool = True,
    inicio_em: str | None = None,
    fim_em: str | None = None,
) -> dict:
    return {
        "id": promo_id,
        "nome": nome,
        "tipo": tipo,
        "preco": preco,
        "componentes": componentes if componentes is not None else [["p-1"]],
        "quantidades": [1],
        "ativo": ativo,
        "inicio_em": inicio_em,
        "fim_em": fim_em,
    }


def _product(
    pid: str = "p-1",
    preco: float = 18.0,
    preco_promocional: float | None = None,
    ativo: bool = True,
):
    return SimpleNamespace(
        id=pid,
        restaurante_id=1,
        nome="X-Burger",
        preco=preco,
        preco_promocional=preco_promocional,
        ativo=ativo,
    )


def test_active_desconto_item_resolves_and_overrides_manual_promo():
    config = SimpleNamespace(
        promocoes=[
            _promo(
                preco=10.0,
                inicio_em=(NOW - timedelta(hours=1)).isoformat(),
                fim_em=(NOW + timedelta(days=5)).isoformat(),
            )
        ]
    )
    prod = _product(preco=18.0, preco_promocional=15.0)
    discounts = active_item_discounts_by_product(config, [prod], now=NOW)
    assert "p-1" in discounts

    resolved = resolve_effective_product_offer(prod, discounts["p-1"])
    assert resolved.regular_price == Decimal("18.00")
    assert resolved.effective_price == Decimal("10.00")
    assert resolved.promo_price == Decimal("10.00")
    assert resolved.em_oferta is True
    assert resolved.oferta_id == "promo-1"
    assert resolved.oferta_selo == "Oferta"
    assert resolved.source == "desconto_item"
    assert resolved.manual_promo_conflict is True
    assert effective_product_price(prod, discounts["p-1"]) == Decimal("10.00")


def test_future_expired_and_paused_desconto_item_revert_to_product_price():
    config = SimpleNamespace(
        promocoes=[
            _promo(
                promo_id="future",
                preco=9.0,
                inicio_em=(NOW + timedelta(hours=2)).isoformat(),
                fim_em=(NOW + timedelta(days=2)).isoformat(),
            ),
            _promo(
                promo_id="expired",
                preco=8.0,
                inicio_em=(NOW - timedelta(days=3)).isoformat(),
                fim_em=(NOW - timedelta(minutes=1)).isoformat(),
            ),
            _promo(
                promo_id="paused",
                preco=7.0,
                ativo=False,
                inicio_em=(NOW - timedelta(hours=1)).isoformat(),
                fim_em=(NOW + timedelta(days=2)).isoformat(),
            ),
        ]
    )
    prod_plain = _product(preco=18.0, preco_promocional=None)
    prod_manual = _product(preco=18.0, preco_promocional=14.0)

    discounts = active_item_discounts_by_product(config, [prod_plain], now=NOW)
    assert discounts == {}

    resolved_plain = resolve_effective_product_offer(prod_plain, None)
    assert resolved_plain.effective_price == Decimal("18.00")
    assert resolved_plain.em_oferta is False
    assert resolved_plain.source == "regular"

    resolved_manual = resolve_effective_product_offer(prod_manual, None)
    assert resolved_manual.effective_price == Decimal("14.00")
    assert resolved_manual.em_oferta is False
    assert resolved_manual.source == "manual"
    assert resolved_manual.manual_promo_conflict is False


def test_non_desconto_item_and_multi_product_slots_are_ignored():
    config = SimpleNamespace(
        promocoes=[
            {
                "id": "combo-1",
                "nome": "Combo",
                "tipo": "combo",
                "preco": 25.0,
                "componentes": [["p-1"], ["p-2"]],
                "quantidades": [1, 1],
                "ativo": True,
            },
            {
                "id": "multi-choice",
                "nome": "Multi",
                "tipo": "desconto_item",
                "preco": 10.0,
                "componentes": [["p-1", "p-2"]],
                "quantidades": [1],
                "ativo": True,
            },
        ]
    )
    prod = _product(preco=18.0)
    assert active_item_discounts_by_product(config, [prod], now=NOW) == {}


def test_extras_sum_on_top_of_active_desconto_item_price():
    config = SimpleNamespace(
        promocoes=[
            _promo(
                preco=10.0,
                inicio_em=(NOW - timedelta(hours=1)).isoformat(),
                fim_em=(NOW + timedelta(days=5)).isoformat(),
            )
        ]
    )
    prod = _product(preco=18.0)
    discounts = active_item_discounts_by_product(config, [prod], now=NOW)
    unit_base = effective_product_price(prod, discounts["p-1"])

    context = PricingContext(
        fulfillment=FulfillmentType.DELIVERY,
        items=(
            ItemPricingInput(
                product_id="p-1",
                name="X-Burger",
                base_price=unit_base,
                quantity=Decimal("1"),
                modifiers=(
                    ModifierPricingInput(id="m-1", name="Bacon", price=Decimal("4.50")),
                ),
            ),
        ),
        delivery_fee=Decimal("0.00"),
    )
    quote = OrderPricingService.calculate_quote(context)
    assert quote.subtotal == Decimal("14.50")
    assert quote.total == Decimal("14.50")
