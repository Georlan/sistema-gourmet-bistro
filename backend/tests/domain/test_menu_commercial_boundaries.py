"""Contract tests for the public menu, using synthetic data and integer cents."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from app.domain.orders.errors import (
    MinimumOrderAmountNotMetError, ModifierSelectionLimitError,
    ProductInactiveError, ProductMenuInactiveError, ProductPriceInvalidError,
)
from app.domain.orders.pricing import OrderPricingService
from app.domain.orders.types import FulfillmentType
from app.domain.orders.validation import (
    OrderValidationInputItem, OrderValidationService, ValidationContext,
    ValidationCoupon, ValidationModifier, ValidationProduct,
)
from app.services import scheduled_orders
from app.services.online_order_policy import evaluate_online_order_policy, schedule_is_open


def money(cents: int) -> Decimal:
    return Decimal(cents).scaleb(-2)


def cart(price: int = 2500) -> ValidationContext:
    product = ValidationProduct(
        id="sku", restaurant_id=991, name="Prato", price=money(price),
        is_active=True, cardapio_id="dia",
        allowed_modifier_group_ids=("side",),
        modifier_selection_limits=(("side", 1, 1, "tipos"),),
    )
    return ValidationContext(
        restaurant_id=991,
        fulfillment=FulfillmentType.DELIVERY,
        active_cardapio_id="dia",
        items=(OrderValidationInputItem("sku", 1, ("salad",)),),
        catalog_products={"sku": product},
        catalog_modifiers={"salad": ValidationModifier("salad", "side", 991, "Salada", money(500), True)},
        delivery_address="Rua QA, 100", delivery_phone="85999999999",
        minimum_delivery_subtotal=money(3000),
        coupon=ValidationCoupon("QA", "fixo", money(400), min_order_value=money(3000)),
        available_cashback=money(300), apply_cashback=True,
    )


@pytest.mark.parametrize("base", [2500, 2501])
def test_minimum_counts_extras_before_discounts_and_delivery_fee(base):
    validated = OrderValidationService.validate(cart(base))
    quote = OrderPricingService.calculate_quote(validated.to_pricing_context(delivery_fee=money(200)))
    assert quote.subtotal == money(base + 500)
    assert quote.coupon_discount == money(400)
    assert quote.cashback_discount == money(300)
    assert quote.total == money(base + 500 + 200 - 400 - 300)


def test_one_cent_short_blocks_delivery_and_opted_in_pickup():
    delivery = cart(2499)
    pickup = replace(delivery, fulfillment=FulfillmentType.PICKUP)
    for context in [delivery, replace(pickup, enforce_minimum_for_pickup=True)]:
        with pytest.raises(MinimumOrderAmountNotMetError):
            OrderValidationService.validate(context)
    assert not OrderValidationService.validate(pickup).coupon.is_eligible


@pytest.mark.parametrize(("changes", "error"), [
    ({"is_active": False}, ProductInactiveError),
    ({"cardapio_id": "noite"}, ProductMenuInactiveError),
    ({"price": money(0)}, ProductPriceInvalidError),
])
def test_open_store_does_not_override_catalog(changes, error):
    context = cart()
    product = replace(context.catalog_products["sku"], **changes)
    with pytest.raises(error):
        OrderValidationService.validate(replace(context, catalog_products={"sku": product}))


def test_required_extra_validates_even_when_minimum_already_met():
    with pytest.raises(ModifierSelectionLimitError):
        OrderValidationService.validate(replace(cart(3100), items=(OrderValidationInputItem("sku", 1),)))


def test_overnight_hours_are_informational_and_cash_shift_controls_acceptance():
    store = SimpleNamespace(id=991, status_override="Automático", horarios_funcionamento={"Segunda": "18:00-02:00"})
    early = datetime(2026, 12, 22, 1, 59, tzinfo=ZoneInfo("America/Fortaleza"))
    late = early + timedelta(minutes=2)
    assert schedule_is_open(store.horarios_funcionamento, now=early)
    assert not schedule_is_open(store.horarios_funcionamento, now=late)
    assert not evaluate_online_order_policy(store, now=early, cash_open=False).accepting_orders
    assert evaluate_online_order_policy(store, now=late, cash_open=True).accepting_orders


def test_scheduling_strict_lead_horizon_and_capability(monkeypatch):
    now = datetime(2026, 12, 22, 15, 0, 45, tzinfo=timezone.utc)
    monkeypatch.setattr(scheduled_orders, "_utc_now", lambda: now)
    monkeypatch.setattr(scheduled_orders, "has_capability", lambda *args: True)

    def validate(offset):
        return scheduled_orders.validate_schedule_request(None, restaurante_id=991, scheduled_for=now + offset)

    for offset in [timedelta(minutes=30), timedelta(days=7)]:
        assert validate(offset) == now + offset
    for offset in [timedelta(minutes=29, seconds=15), timedelta(days=7, seconds=1)]:
        with pytest.raises(HTTPException) as error:
            validate(offset)
        assert error.value.status_code == 422
    monkeypatch.setattr(scheduled_orders, "has_capability", lambda *args: False)
    with pytest.raises(HTTPException) as error:
        validate(timedelta(hours=1))
    assert error.value.status_code == 409
