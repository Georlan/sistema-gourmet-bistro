"""Pure scoped preview/readback of an existing, unshared DEFAULT option."""
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from uuid import UUID

from .ifood_catalog_publish import Scope, Values, build_option_patch_request


def _price(raw):
    try:
        val = Decimal(str(raw))
        if val.is_finite() and 0 <= val < 10**12 and val.quantize(Decimal(".01")) == val:
            return val.quantize(Decimal(".01"))
    except (InvalidOperation, ValueError, TypeError):
        pass
    raise ValueError("Preço de complemento inválido.")


def _values(raw, fallback=None):
    status = raw.get("status", fallback.status if fallback else None)
    price = raw.get("price")
    if status not in {"AVAILABLE", "UNAVAILABLE"}:
        raise ValueError("Disponibilidade de complemento desconhecida.")
    if "price" not in raw and fallback:
        return Values(fallback.price, status)
    if not isinstance(price, dict) or set(price) != {"value"}:
        raise ValueError("Preço de complemento ausente, promocional ou desconhecido.")
    return Values(_price(price["value"]), status)


@dataclass(frozen=True)
class OptionSnapshot:
    scope: Scope
    item_id: UUID
    group_id: UUID
    option_id: UUID
    name: str
    product_id: str | None
    values: Values


@dataclass(frozen=True)
class OptionPreview:
    before: OptionSnapshot
    field: str
    target: Values

    @property
    def revision(self):
        return sha256(repr(self).encode()).hexdigest()

    def request(self):
        return build_option_patch_request(self.before.scope, self.before.option_id, "DEFAULT",
                                          self.field, getattr(self.target, self.field))


def find_option(scope: Scope, categories: list[dict], option_id: UUID) -> OptionSnapshot | None:
    scope.validate()
    if scope.contexts != ("DEFAULT",):
        raise PermissionError("Altere complementos somente no catálogo padrão de teste.")
    if not isinstance(option_id, UUID) or not option_id.int:
        raise ValueError("Identificador de complemento inválido.")
    matches = []

    def walk(groups, item, category, depth=0):
        if not isinstance(groups, list) or depth > 3:
            raise ValueError("O catálogo não permite confirmar a identidade do complemento.")
        for group in groups:
            if not isinstance(group, dict) or not isinstance(group.get("options"), list):
                raise ValueError("Grupo de complementos sem lista verificável.")
            for opt in group["options"]:
                if not isinstance(opt, dict):
                    raise ValueError("Complemento sem identidade verificável.")
                try:
                    oid = UUID(str(opt["id"]))
                except (TypeError, KeyError, ValueError):
                    raise ValueError("Complemento com identidade inválida.") from None
                if oid == option_id:
                    matches.append((category, item, group, opt, depth))
                if opt.get("hasOptionGroups") and not opt.get("optionGroups"):
                    raise ValueError("Grupo de complementos aninhado não verificável.")
                if opt.get("optionGroups"):
                    walk(opt["optionGroups"], item, category, depth + 1)

    for category in categories:
        if not isinstance(category, dict):
            raise ValueError("Categoria não verificável.")
        for item in category.get("items") or []:
            if not isinstance(item, dict):
                raise ValueError("Item não verificável.")
            groups = item.get("optionGroups") or []
            if item.get("hasOptionGroups") and not groups:
                raise ValueError("Catálogo sem todos os complementos para conferência.")
            walk(groups, item, category)
            # Combos may share an option not visible in the ordinary groups. Fail closed.
            if item.get("combos"):
                raise ValueError("Catálogo com combos não permite confirmar compartilhamento.")
    if not matches:
        return None
    if len(matches) != 1:
        raise ValueError("Complemento compartilhado ou ambíguo; revisão manual necessária.")
    category, item, group, opt, depth = matches[0]
    if depth or category.get("template") != "DEFAULT" or item.get("type", "DEFAULT") != "DEFAULT":
        raise ValueError("Complemento de estrutura especial exige revisão manual.")
    if opt.get("optionGroups") or opt.get("hasOptionGroups") or opt.get("customizationModifiers") or opt.get("shifts"):
        raise ValueError("Complemento especial exige revisão manual.")
    try:
        iid, gid = UUID(str(item["id"])), UUID(str(group["id"]))
    except (KeyError, ValueError, TypeError):
        raise ValueError("Identidade do item ou grupo inválida.") from None
    base = _values(opt)
    modifiers = opt.get("contextModifiers") or []
    if not isinstance(modifiers, list) or len(modifiers) > 1 or any(
        not isinstance(m, dict) or m.get("catalogContext") != "DEFAULT" for m in modifiers
    ):
        raise ValueError("Contexto de complemento desconhecido.")
    effective = _values(modifiers[0], base) if modifiers else base
    pid = str(opt.get("productId")) if opt.get("productId") else None
    name = str(opt.get("name") or "")
    return OptionSnapshot(scope, iid, gid, option_id, name, pid, effective)


def option_preview(before, field, raw):
    before.scope.validate()
    if field == "price":
        target = replace(before.values, price=_price(raw))
    elif field == "status" and raw in ("AVAILABLE", "UNAVAILABLE"):
        target = replace(before.values, status=raw)
    else:
        raise ValueError("Altere preço ou disponibilidade do complemento.")
    return OptionPreview(before, field, target)


def option_readback(plan, observed):
    if observed is None:
        return "unconfirmed"
    if observed == replace(plan.before, values=plan.target):
        return "matched"
    return "diverged"
