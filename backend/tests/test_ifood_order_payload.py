from datetime import datetime, timezone
from decimal import Decimal
from uuid import UUID

import pytest

from app.adapters.orders.ifood_order_payload import (
    IfoodOrderPayloadError,
    parse_ifood_order,
)
from app.domain.orders.types import FulfillmentType

ORDER_ID = "29cecc41-571a-4fc9-b71f-156708a75b46"
MERCHANT_ID = "b9aa30c5-5921-41c1-8fb5-1b38dc8b34b8"


@pytest.fixture
def payload():
    return {
        "id": ORDER_ID,
        "displayId": "0195",
        "merchant": {"id": MERCHANT_ID, "name": "Restaurante Sintético"},
        "orderType": "TAKEOUT",
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-04T17:00:00.000Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "customer": {"name": "IDENTIDADE SINTÉTICA", "phone": {"number": "NÚMERO SINTÉTICO"}},
        "items": [{
            "index": 1,
            "id": "6603e9d0-03c7-4a00-8aa9-24823abee1b1",
            "uniqueId": "fba3e004-8bc2-4cf0-8270-64ec7842879a",
            "name": "Combo da casa",
            "quantity": 1,
            "unit": "UN",
            "unitPrice": 0,
            "price": 0,
            "optionsPrice": 20.10,
            "customizationPrice": 1.05,
            "totalPrice": 20.10,
            "observations": "Sem cebola",
            "options": [{
                "index": 1,
                "id": "4648a212-771d-463b-9ba9-28b8d155a1cc",
                "name": "Hambúrguer",
                "groupName": "Principal",
                "externalCode": "SKU-BURGER",
                "quantity": 1,
                "unitPrice": 19.05,
                "addition": 0,
                "price": 19.05,
                "customization": [{
                    "id": "8fd410a1-0818-4f9c-baf0-ce5a26c4b85a",
                    "name": "Queijo",
                    "groupName": "Complementos",
                    "quantity": 1,
                    "unitPrice": 1.05,
                    "price": 1.05,
                }],
            }],
        }],
        "total": {
            "subTotal": 20.10,
            "deliveryFee": 0,
            "benefits": 8.20,
            "additionalFees": 1.99,
            "orderAmount": 13.89,
        },
        "benefits": [{
            "value": 8.20,
            "target": "ITEM",
            "targetId": "1",
            "sponsorshipValues": [{"name": "IFOOD", "value": 3.20}, {"name": "MERCHANT", "value": 5}],
        }],
        "additionalFees": [{
            "type": "SMALL_ORDER_FEE",
            "value": 1.99,
            "liabilities": [{"name": "IFOOD", "percentage": 100}],
        }],
        "payments": {
            "prepaid": 7.50,
            "pending": 6.39,
            "methods": [
                {
                    "type": "ONLINE", "currency": "BRL", "method": "PIX", "value": 7.50,
                    "prepaid": True, "transaction": {"authorizationCode": "CÓDIGO SINTÉTICO"},
                },
                {
                    "type": "OFFLINE", "currency": "BRL", "method": "CASH ", "value": 6.39,
                    "cash": {"changeFor": 10},
                },
            ],
        },
        "takeout": {"mode": "DEFAULT", "takeoutDateTime": "2026-12-04T17:20:00Z"},
    }


def _parse(payload):
    return parse_ifood_order(payload, expected_merchant_id=MERCHANT_ID, expected_order_id=ORDER_ID)


def test_preserves_provider_financial_facts_and_combo_structure(payload):
    order = _parse(payload)
    assert order.id == UUID(ORDER_ID)
    assert order.merchant_id == UUID(MERCHANT_ID)
    assert order.display_id == "0195"
    assert order.fulfillment is FulfillmentType.PICKUP
    assert order.total.order_amount == Decimal("13.89")
    assert order.total.benefits == Decimal("8.20")
    assert order.benefits[0].sponsorships[0].value == Decimal("3.20")
    assert order.additional_fees[0].liabilities[0].percentage == Decimal(100)
    assert order.payments.prepaid == Decimal("7.50")
    assert order.payments.pending == Decimal("6.39")
    assert order.payments.methods[0].method == "PIX"
    assert order.payments.methods[1].method == "CASH"
    assert order.payments.methods[1].cash.change_for == Decimal("10")
    item = order.items[0]
    assert item.external_code is None
    assert item.unit_price == Decimal(0)
    assert item.total_price == Decimal("20.10")
    assert item.observations == "Sem cebola"
    assert item.options[0].external_code == "SKU-BURGER"
    assert item.options[0].customizations[0].unit_price == Decimal("1.05")
    normalized = order.model_dump_json()
    assert "IDENTIDADE SINTÉTICA" not in normalized
    assert "NÚMERO SINTÉTICO" not in normalized
    assert "CÓDIGO SINTÉTICO" not in normalized


def test_preserves_values_without_reconstructing_amount_to_collect(payload):
    payload["total"]["benefits"] = 50
    payload["total"]["orderAmount"] = -27.91
    payload["payments"] = {"prepaid": 0, "pending": 0, "methods": []}
    order = _parse(payload)
    assert order.total.order_amount == Decimal("-27.91")
    assert order.payments.pending == Decimal(0)


@pytest.mark.parametrize("key", ["scheduled", "schedule", "scheduling"])
def test_scheduled_order_accepts_the_documented_wire_variants(payload, key):
    payload["orderTiming"] = "SCHEDULED"
    payload["preparationStartDateTime"] = "2026-12-04T18:20:00Z"
    payload[key] = {
        "deliveryDateTimeStart": "2026-12-04T19:00:00Z",
        "deliveryDateTimeEnd": "2026-12-04T19:15:00Z",
        "preparationStartDateTime": "2026-12-04T18:30:00Z",
    }
    order = _parse(payload)
    assert order.schedule.starts_at == datetime(2026, 12, 4, 19, tzinfo=timezone.utc)
    assert order.scheduled_preparation_starts_at == datetime(
        2026, 12, 4, 18, 30, tzinfo=timezone.utc
    )


@pytest.mark.parametrize("responsible", ["IFOOD", "MERCHANT"])
def test_destination_needed_only_for_restaurant_delivery(payload, responsible):
    del payload["takeout"]
    payload["orderType"] = "DELIVERY"
    payload["delivery"] = {
        "mode": "DEFAULT",
        "deliveredBy": responsible,
        "pickupCode": "0193",
        "observations": "PORTARIA SINTÉTICA",
        "deliveryAddress": {
            "streetName": "RUA SINTÉTICA",
            "streetNumber": "10A",
            "postalCode": "0",
        },
    }
    order = _parse(payload)
    assert order.fulfillment is FulfillmentType.DELIVERY
    assert order.delivery.delivered_by == responsible
    assert "RUA SINTÉTICA" not in repr(order)
    assert "0193" not in repr(order)
    if responsible == "IFOOD":
        assert order.delivery.address is None
        assert order.delivery.observations is None
    else:
        assert order.delivery.address.street == "RUA SINTÉTICA"
        assert order.delivery.address.number == "10A"
        assert order.delivery.observations == "PORTARIA SINTÉTICA"


def test_dine_in_is_not_takeout(payload):
    del payload["takeout"]
    payload["orderType"] = "DINE_IN"
    payload["dineIn"] = {"deliveryDateTime": "2026-12-04T17:20:00Z"}
    order = _parse(payload)
    assert order.fulfillment is FulfillmentType.DINE_IN
    assert order.dine_in.estimated_at == datetime(2026, 12, 4, 17, 20, tzinfo=timezone.utc)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), True, -1, "não é valor"])
def test_rejects_invalid_amounts_without_echoing_the_wire_value(payload, value):
    payload["total"]["subTotal"] = value
    with pytest.raises(IfoodOrderPayloadError, match=r"total\.subTotal") as exc_info:
        _parse(payload)
    assert "não é valor" not in str(exc_info.value)


@pytest.mark.parametrize("value", [0, -1, False])
def test_invalid_quantities_fail(payload, value):
    payload["items"][0]["quantity"] = value
    with pytest.raises(IfoodOrderPayloadError, match=r"items\.0\.quantity"):
        _parse(payload)


def test_quantity_remains_decimal(payload):
    payload["items"][0]["quantity"] = Decimal("0.5")
    payload["items"][0]["unit"] = "Kg"
    assert _parse(payload).items[0].quantity == Decimal("0.5")


def test_duplicate_order_line_is_rejected(payload):
    payload["items"].append({**payload["items"][0], "index": 2})
    with pytest.raises(IfoodOrderPayloadError):
        _parse(payload)


def test_same_product_in_distinct_order_lines_is_preserved(payload):
    payload["items"].append({
        **payload["items"][0],
        "index": 2,
        "uniqueId": "8cf10a15-985a-41aa-9290-79bda6e4feaa",
    })
    order = _parse(payload)
    assert order.items[0].id == order.items[1].id
    assert order.items[0].unique_id != order.items[1].unique_id


@pytest.mark.parametrize("key", ["merchant", "id"])
def test_order_bound_to_expected_merchant_and_order(payload, key):
    uuid = "9d191377-a05f-4be8-a9cb-02b416635938"
    payload[key] = {"id": uuid} if key == "merchant" else uuid
    with pytest.raises(IfoodOrderPayloadError, match="vínculo autenticado"):
        _parse(payload)


def test_schedule_without_preparation_time_is_rejected(payload):
    payload["orderTiming"] = "SCHEDULED"
    with pytest.raises(IfoodOrderPayloadError):
        _parse(payload)


def test_conflicting_payment_status_is_rejected(payload):
    payload["payments"]["methods"][0]["prepaid"] = False
    with pytest.raises(IfoodOrderPayloadError, match=r"payments\.methods\.0"):
        _parse(payload)


def test_non_marketplace_order_is_rejected(payload):
    payload["salesChannel"] = "POS"
    with pytest.raises(IfoodOrderPayloadError, match="salesChannel"):
        _parse(payload)
