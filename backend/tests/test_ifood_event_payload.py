from datetime import datetime, timezone

import pytest

from app.adapters.orders.ifood_event_payload import (
    IfoodEventPayloadError,
    IfoodOrderEvent,
    IfoodPresenceEvent,
    parse_ifood_event,
)


@pytest.fixture
def placed_event():
    return {
        "id": "00000000-0000-0000-0000-000000000001",
        "code": "PLC",
        "fullCode": "PLACED",
        "merchantId": "00000000-0000-0000-0000-000000000002",
        "orderId": "00000000-0000-0000-0000-000000000003",
        "createdAt": "2026-10-05T13:22:02.20162269Z",
    }


@pytest.fixture
def keepalive():
    return {
        "id": "00000000-0000-0000-0000-000000000004",
        "code": "KEEPALIVE",
        "fullCode": "KEEPALIVE",
    }


def test_parse_order_webhook_envelope(placed_event):
    assert parse_ifood_event(placed_event) == IfoodOrderEvent(
        event_id=placed_event["id"],
        merchant_id=placed_event["merchantId"],
        order_id=placed_event["orderId"],
        code="PLC",
        full_code="PLACED",
        created_at=datetime(2026, 10, 5, 13, 22, 2, 201622, tzinfo=timezone.utc),
        category=None,
        sales_channel=None,
    )


def test_preserve_unknown_code_and_optional_order_fields(placed_event):
    result = parse_ifood_event({
        **placed_event,
        "createdAt": "2026-10-05T10:22:02-03:00",
        "code": "NEW",
        "fullCode": "NEW_PROVIDER_EVENT",
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "metadata": {"freeText": "synthetic text beyond the envelope contract"},
    })
    assert (result.code, result.full_code) == ("NEW", "NEW_PROVIDER_EVENT")
    assert (result.category, result.sales_channel) == ("FOOD", "IFOOD")
    assert result.created_at == datetime(2026, 10, 5, 13, 22, 2, tzinfo=timezone.utc)
    assert "synthetic text" not in repr(result)


@pytest.mark.parametrize("field", ["id", "code", "fullCode", "merchantId", "orderId", "createdAt"])
def test_reject_order_without_required_field(placed_event, field):
    del placed_event[field]
    with pytest.raises(IfoodEventPayloadError) as exc:
        parse_ifood_event(placed_event)
    assert exc.value.field == field


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("orderId", "extra spaces"),
        ("merchantId", "a\nb"),
        ("id", "x" * 129),
        ("code", 17),
        ("fullCode", ""),
        ("createdAt", "2026-10-05T13:22:02"),
        ("createdAt", "2026-02-29T13:22:02Z"),
        ("category", ["FOOD"]),
        ("merchantIds", ["merchant-1"]),
    ],
)
def test_invalid_fields_report_field_without_payload(placed_event, field, value):
    with pytest.raises(IfoodEventPayloadError) as exc:
        parse_ifood_event({**placed_event, field: value})
    assert exc.value.field == field
    assert str(exc.value) == f"Campo inválido no evento iFood: {field}."


def test_event_requires_object(placed_event):
    with pytest.raises(IfoodEventPayloadError) as exc:
        parse_ifood_event([placed_event])
    assert exc.value.field == "body"


def test_parse_keepalive_global_and_per_merchant(keepalive):
    assert parse_ifood_event(keepalive) == IfoodPresenceEvent(keepalive["id"])
    merchants = [
        "00000000-0000-0000-0000-000000000005",
        "00000000-0000-0000-0000-000000000006",
    ]
    assert parse_ifood_event({**keepalive, "merchantIds": merchants}) == IfoodPresenceEvent(
        keepalive["id"], tuple(merchants)
    )
    assert parse_ifood_event({**keepalive, "merchantIds": []}) == IfoodPresenceEvent(
        keepalive["id"], ()
    )


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"fullCode": "PLACED"}, "KEEPALIVE"),
        ({"merchantId": "merchant-1"}, "KEEPALIVE"),
        ({"orderId": "order-1"}, "KEEPALIVE"),
        ({"merchantIds": "merchant-1"}, "merchantIds"),
        ({"merchantIds": [None]}, "merchantIds"),
        ({"merchantIds": ["merchant-1"] * 1_001}, "merchantIds"),
    ],
)
def test_reject_invalid_keepalive(keepalive, changes, field):
    with pytest.raises(IfoodEventPayloadError) as exc:
        parse_ifood_event({**keepalive, **changes})
    assert exc.value.field == field
