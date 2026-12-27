"""Food Catalog v2 sandbox. Pure preview, PATCH contract and readback, no transport.

See https://developer.ifood.com.br/en-US/docs/food/guides/modules/catalog/endpoints
and /guides/multisetup. A caller must supply freshly authorized server-side scope
and an item fetched for that merchant. No user-provided credentials or global PATCH.
"""
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from typing import Literal
from uuid import UUID

_CONTEXTS = {"DEFAULT", "WHITELABEL", "INDOOR"}
_STATUS = {"AVAILABLE", "UNAVAILABLE"}


@dataclass(frozen=True)
class Scope:
    restaurant_id: int
    merchant_id: UUID
    binding_revision: str
    environment: str
    catalog_authorized: bool
    contexts: tuple[str, ...]

    def validate(self):
        if (type(self.restaurant_id) is not int or self.restaurant_id <= 0 or self.restaurant_id in {1, 6}
                or not isinstance(self.merchant_id, UUID) or not self.binding_revision
                or self.environment != "test" or self.catalog_authorized is not True
                or not self.contexts or not set(self.contexts) <= _CONTEXTS
                or len(self.contexts) != len(set(self.contexts))):
            raise PermissionError("Confira a autorização da unidade e dos contextos de teste.")


@dataclass(frozen=True)
class Values:
    price: Decimal
    status: str


@dataclass(frozen=True)
class Snapshot:
    scope: Scope
    item_id: UUID
    product_id: UUID
    base: Values
    values: tuple[tuple[str, Values], ...]


@dataclass(frozen=True)
class Preview:
    before: Snapshot
    context: str
    field: Literal["price", "status"]
    target: Values

    @property
    def revision(self) -> str:
        return sha256(repr(self).encode()).hexdigest()


def _price(raw) -> Decimal:
    try:
        amount = Decimal(str(raw))
        if amount.is_finite() and 0 < amount < 10**12 and amount.quantize(Decimal(".01")) == amount:
            return amount.quantize(Decimal(".01"))
    except InvalidOperation:
        pass
    raise ValueError("Informe um preço positivo em reais com até dois decimais.")


def _values(item: dict, fallback: Values | None = None) -> Values:
    status = item.get("status", fallback.status if fallback else None)
    if status not in _STATUS:
        raise ValueError("Disponibilidade desconhecida.")
    if "price" not in item and fallback:
        return Values(fallback.price, status)
    price = item.get("price")
    if not isinstance(price, dict) or set(price) != {"value"}:
        raise ValueError("Preço ausente, promocional ou não suportado.")
    return Values(_price(price["value"]), status)


def snapshot(scope: Scope, item_id: UUID, item: dict) -> Snapshot:
    """Normalize a single item from the merchant's category list, not a product."""
    scope.validate()
    try:
        if not isinstance(item_id, UUID) or UUID(item["id"]) != item_id:
            raise ValueError("O item consultado diverge do vínculo.")
        product_id = UUID(item["productId"])
        if item.get("type", "DEFAULT") != "DEFAULT":
            raise ValueError("Estrutura especial exige revisão.")
        base = _values(item)
        overrides = {}
        for modifier in item.get("contextModifiers", []):
            context = modifier["catalogContext"]
            if context not in scope.contexts or context in overrides:
                raise ValueError("Contexto divergente ou repetido.")
            overrides[context] = _values(modifier, base)
        return Snapshot(scope, item_id, product_id, base, tuple(
            (key, overrides.get(key, base)) for key in sorted(scope.contexts)
        ))
    except (KeyError, TypeError, AttributeError):
        raise ValueError("Resposta de catálogo incompleta.") from None


def preview(before: Snapshot, context: str, field: Literal["price", "status"], value) -> Preview:
    before.scope.validate()
    previous = dict(before.values).get(context)
    if previous is None:
        raise PermissionError("Contexto ausente no catálogo autorizado.")
    if field == "price":
        target = replace(previous, price=_price(value))
    elif field == "status" and isinstance(value, str) and value in _STATUS:
        target = replace(previous, status=value)
    else:
        raise ValueError("Altere somente preço ou disponibilidade.")
    return Preview(before, context, field, target)


def confirmed_patch(plan: Preview, fresh: Snapshot, *, confirmed_revision: str) -> dict | None:
    """Recompute from a fresh read. No retries, network calls or local changes."""
    fresh.scope.validate()
    if (plan.before != fresh or confirmed_revision != plan.revision
            or plan != preview(fresh, plan.context, plan.field, getattr(plan.target, plan.field))):
        raise ValueError("A prévia mudou. Confira o catálogo antes de publicar.")
    if dict(fresh.values)[plan.context] == plan.target:
        return None
    change = ({"value": float(plan.target.price)} if plan.field == "price" else {"status": plan.target.status})
    return {
        "method": "PATCH",
        "path": f"/catalog/v2.0/merchants/{fresh.scope.merchant_id}/items/{plan.field}",
        "json": {
            "itemId": str(fresh.item_id),
            plan.field + "ByCatalog": [{"catalogContext": plan.context, **change}],
        },
    }


def readback(plan: Preview, observed: Snapshot | None) -> Literal["unconfirmed", "diverged", "matched"]:
    """Use after success *or* timeout. A match proves observed state only."""
    if observed is None:
        return "unconfirmed"
    observed.scope.validate()
    expected = replace(plan.before, values=tuple(
        (key, plan.target if key == plan.context else old) for key, old in plan.before.values
    ))
    return "matched" if observed == expected else "diverged"
