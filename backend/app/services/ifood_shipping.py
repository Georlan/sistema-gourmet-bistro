"""Food Shipping outside the platform, quote only. No order creation or driver request."""
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from uuid import UUID

from ..adapters.orders.ifood_api import IfoodAPIError
from .ifood_sandbox import read_scoped


@dataclass(frozen=True)
class ShippingPreview:
    gross: Decimal
    discount: Decimal
    surcharge: Decimal
    net: Decimal
    minimum_seconds: int
    maximum_seconds: int
    expires_at: datetime


def _amount(value) -> Decimal:
    if type(value) not in (Decimal, int):
        raise ValueError
    amount = Decimal(value)
    if not amount.is_finite() or not 0 <= amount < 10**12 or amount.quantize(Decimal("0.01")) != amount:
        raise ValueError
    return amount


def _read_quote(api, merchant_id: UUID, latitude, longitude) -> ShippingPreview:
    """https://developer.ifood.com.br/en-US/docs/food/guides/modules/shipping/outside"""
    response = api._get_response(
        f"/shipping/v1.0/merchants/{merchant_id}/deliveryAvailabilities", "shipping",
        params={"latitude": latitude, "longitude": longitude},
    )
    api._require_status(response, "shipping", expected=200)
    try:
        data = response.json(parse_float=Decimal)
        if not UUID(data["id"]).int or data.get("merchantId", str(merchant_id)) != str(merchant_id):
            raise ValueError
        created = datetime.fromisoformat(data["createdAt"])
        expires = datetime.fromisoformat(data["expirationAt"])
        if not created <= datetime.now(timezone.utc) < expires:
            raise ValueError
        quote = data["quote"]
        gross, discount, surcharge, net = (
            _amount(quote[key]) for key in ("grossValue", "discount", "raise", "netValue")
        )
        low, high = data["deliveryTime"]["min"], data["deliveryTime"]["max"]
        if type(low) is not int or type(high) is not int or not 0 <= low <= high:
            raise ValueError
        if gross - discount + surcharge != net:
            raise ValueError
    except (ArithmeticError, AttributeError, ValueError, KeyError, TypeError):
        raise IfoodAPIError("shipping", "invalid_quote") from None
    # No address, provider reference or payment methods leave this preview.
    return ShippingPreview(gross, discount, surcharge, net, low, high, expires)


def preview_shipping(db, restaurant_id: int, *, latitude: float, longitude: float) -> ShippingPreview:
    """Explicit sandbox call for synthetic delivery destinations only."""
    for coordinate, limit in ((latitude, 90), (longitude, 180)):
        if type(coordinate) not in (int, float) or not -limit <= coordinate <= limit:
            raise ValueError("Coordenadas de teste inválidas.")
    return read_scoped(db, restaurant_id, "shipping", lambda api, mid: _read_quote(api, mid, latitude, longitude))
