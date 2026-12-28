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


_TEMPLATES = {"DEFAULT", "PIZZA", "COMBO"}


@dataclass(frozen=True)
class CategoryDraft:
    name: str
    template: str = "DEFAULT"
    status: str = "AVAILABLE"
    external_code: str | None = None


def build_create_category_request(scope: Scope, catalog_id: UUID, draft: CategoryDraft) -> dict:
    """Constrói POST oficial de categoria no Catalog v2 (somente sandbox autorizado)."""
    scope.validate()
    if not isinstance(catalog_id, UUID):
        raise ValueError("Identificador de catálogo inválido.")
    name = (draft.name or "").strip()
    if not 0 < len(name) <= 120:
        raise ValueError("Nome de categoria inválido.")
    if draft.template not in _TEMPLATES:
        raise ValueError("Template de categoria não suportado.")
    if draft.status not in _STATUS:
        raise ValueError("Status de categoria inválido.")
    body: dict = {"name": name, "template": draft.template, "status": draft.status}
    if draft.external_code:
        code = draft.external_code.strip()
        if len(code) > 128:
            raise ValueError("Código externo de categoria muito longo.")
        body["externalCode"] = code
    return {
        "method": "POST",
        "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/catalogs/{catalog_id}/categories",
        "json": body,
    }


@dataclass(frozen=True)
class OptionDraft:
    name: str
    price: Decimal
    status: str = "AVAILABLE"
    external_code: str | None = None
    option_id: UUID | None = None


@dataclass(frozen=True)
class OptionGroupDraft:
    name: str
    min_selections: int
    max_selections: int
    options: tuple[OptionDraft, ...]
    status: str = "AVAILABLE"
    group_id: UUID | None = None


@dataclass(frozen=True)
class ItemUpsertDraft:
    category_id: UUID
    name: str
    price: Decimal
    status: str = "AVAILABLE"
    description: str = ""
    external_code: str | None = None
    image_url: str | None = None
    item_id: UUID | None = None
    product_id: UUID | None = None
    context: str = "DEFAULT"
    context_overrides: tuple[tuple[str, Values], ...] = ()
    option_groups: tuple[OptionGroupDraft, ...] = ()
    shifts: tuple[dict, ...] = ()


def build_upsert_item_request(scope: Scope, draft: ItemUpsertDraft) -> dict:
    """Constrói PUT /catalog/v2.0/merchants/{merchantId}/items com validação estrita."""
    scope.validate()
    if not isinstance(draft.category_id, UUID):
        raise ValueError("Identificador de categoria iFood inválido.")
    name = (draft.name or "").strip()
    if not 0 < len(name) <= 200:
        raise ValueError("Nome do item inválido.")
    price = _price(draft.price)
    if draft.status not in _STATUS:
        raise ValueError("Status do item inválido.")
    if draft.context not in scope.contexts:
        raise PermissionError("Contexto ausente no catálogo autorizado.")

    item_payload: dict = {
        "categoryId": str(draft.category_id),
        "status": draft.status,
        "price": {"value": float(price)},
    }
    if draft.item_id is not None:
        item_payload["id"] = str(draft.item_id)
    if draft.external_code:
        code = draft.external_code.strip()
        if len(code) > 128:
            raise ValueError("Código externo inválido.")
        item_payload["externalCode"] = code

    if draft.context_overrides:
        modifiers = []
        seen_ctx = set()
        for ctx, vals in draft.context_overrides:
            if ctx not in scope.contexts or ctx in seen_ctx:
                raise PermissionError("Contexto de preço/status não autorizado ou duplicado.")
            seen_ctx.add(ctx)
            modifiers.append({
                "catalogContext": ctx,
                "status": vals.status if vals.status in _STATUS else draft.status,
                "price": {"value": float(_price(vals.price))},
            })
        item_payload["contextModifiers"] = modifiers

    if draft.shifts:
        item_payload["shifts"] = list(draft.shifts)

    product_payload: dict = {
        "name": name,
        "description": (draft.description or "").strip()[:1000],
    }
    if draft.product_id is not None:
        product_payload["id"] = str(draft.product_id)
    if draft.external_code:
        product_payload["externalCode"] = draft.external_code.strip()
    if draft.image_url:
        if not draft.image_url.startswith("https://") or len(draft.image_url) > 500:
            raise ValueError("URL de imagem deve ser HTTPS válido.")
        product_payload["imagePath"] = draft.image_url

    option_groups_payload = []
    options_payload = []
    for grp in draft.option_groups:
        gname = (grp.name or "").strip()
        if not 0 < len(gname) <= 200:
            raise ValueError("Nome do grupo de complementos inválido.")
        if not (0 <= grp.min_selections <= grp.max_selections <= 999 and grp.max_selections > 0):
            raise ValueError("Limites de seleção do grupo inválidos.")
        if not grp.options:
            raise ValueError("Grupo de complementos deve ter ao menos uma opção.")
        grp_entry: dict = {
            "name": gname,
            "status": grp.status if grp.status in _STATUS else "AVAILABLE",
            "min": grp.min_selections,
            "max": grp.max_selections,
        }
        if grp.group_id is not None:
            grp_entry["id"] = str(grp.group_id)
        option_groups_payload.append(grp_entry)
        for opt in grp.options:
            oname = (opt.name or "").strip()
            if not 0 < len(oname) <= 200:
                raise ValueError("Nome de opção inválido.")
            oprice = Decimal(str(opt.price))
            if not oprice.is_finite() or not 0 <= oprice < 10**12 or oprice.quantize(Decimal(".01")) != oprice:
                raise ValueError("Preço de opção inválido.")
            opt_entry: dict = {
                "name": oname,
                "status": opt.status if opt.status in _STATUS else "AVAILABLE",
                "price": {"value": float(oprice.quantize(Decimal(".01")))},
            }
            if opt.option_id is not None:
                opt_entry["id"] = str(opt.option_id)
            if opt.external_code:
                opt_entry["externalCode"] = opt.external_code.strip()[:128]
            options_payload.append(opt_entry)

    body: dict = {"item": item_payload, "products": [product_payload]}
    if option_groups_payload:
        body["optionGroups"] = option_groups_payload
        body["options"] = options_payload

    return {
        "method": "PUT",
        "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/items",
        "json": body,
    }


def build_option_patch_request(
    scope: Scope,
    option_id: UUID,
    context: str,
    field: Literal["price", "status"],
    value,
) -> dict:
    """Constrói PATCH oficial para preço ou status de opção/complemento no Catalog v2."""
    scope.validate()
    if not isinstance(option_id, UUID):
        raise ValueError("Identificador de opção inválido.")
    if context not in scope.contexts:
        raise PermissionError("Contexto ausente no catálogo autorizado.")
    if field == "price":
        amount = Decimal(str(value))
        if not amount.is_finite() or not 0 <= amount < 10**12 or amount.quantize(Decimal(".01")) != amount:
            raise ValueError("Preço de complemento inválido.")
        change = {"value": float(amount.quantize(Decimal(".01")))}
    elif field == "status" and isinstance(value, str) and value in _STATUS:
        change = {"status": value}
    else:
        raise ValueError("Altere somente preço ou disponibilidade do complemento.")
    return {
        "method": "PATCH",
        "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/options/{field}",
        "json": {
            "optionId": str(option_id),
            field + "ByCatalog": [{"catalogContext": context, **change}],
        },
    }


@dataclass(frozen=True)
class BatchChange:
    item_id: UUID
    context: str
    field: Literal["price", "status"]
    value: Decimal | str


@dataclass(frozen=True)
class BatchPlan:
    scope: Scope
    items: tuple[Preview, ...]
    noop_item_ids: tuple[UUID, ...]

    @property
    def revision(self) -> str:
        return sha256(repr(self).encode()).hexdigest()


def preview_batch_publish(
    scope: Scope,
    snapshots_by_item: dict[UUID, Snapshot],
    changes: list[BatchChange],
) -> BatchPlan:
    """Prepara prévia em lote (100+ itens) detectando duplicatas, no-ops e valores inválidos."""
    scope.validate()
    if not 1 <= len(changes) <= 500:
        raise ValueError("O lote deve conter entre 1 e 500 alterações.")
    plans: list[Preview] = []
    noops: list[UUID] = []
    seen: set[tuple[UUID, str, str]] = set()
    for ch in changes:
        key = (ch.item_id, ch.context, ch.field)
        if key in seen:
            raise ValueError(f"Item duplicado no lote: {ch.item_id}.")
        seen.add(key)
        snap = snapshots_by_item.get(ch.item_id)
        if snap is None:
            raise KeyError(f"Item não encontrado no catálogo: {ch.item_id}")
        plan = preview(snap, ch.context, ch.field, ch.value)
        if dict(snap.values)[ch.context] == plan.target:
            noops.append(ch.item_id)
        else:
            plans.append(plan)
    return BatchPlan(scope=scope, items=tuple(plans), noop_item_ids=tuple(noops))


def confirmed_batch_requests(
    plan: BatchPlan,
    fresh_snapshots_by_item: dict[UUID, Snapshot],
    *,
    confirmed_revision: str,
    chunk_size: int = 100,
) -> list[dict]:
    """Valida revisão fresca para todo o lote e gera requisições em chunks seguros (até 100 por bloco)."""
    plan.scope.validate()
    if confirmed_revision != plan.revision:
        raise ValueError("A prévia do lote mudou. Confira novamente antes de publicar.")
    if not 1 <= chunk_size <= 100:
        raise ValueError("Tamanho de bloco do lote deve estar entre 1 e 100.")
    if not plan.items:
        return []

    price_entries: list[dict] = []
    status_entries: list[dict] = []
    for item_plan in plan.items:
        fresh = fresh_snapshots_by_item.get(item_plan.before.item_id)
        if fresh is None or fresh != item_plan.before:
            raise ValueError("O catálogo remoto mudou desde a prévia do lote.")
        if item_plan.field == "price":
            price_entries.append({
                "productId": str(fresh.product_id),
                "itemId": str(fresh.item_id),
                "price": {"value": float(item_plan.target.price)},
                "catalogContext": item_plan.context,
            })
        else:
            status_entries.append({
                "itemId": str(fresh.item_id),
                "statusByCatalog": [{"catalogContext": item_plan.context, "status": item_plan.target.status}],
            })

    requests: list[dict] = []
    for i in range(0, len(price_entries), chunk_size):
        chunk = price_entries[i:i + chunk_size]
        requests.append({
            "method": "PATCH",
            "path": f"/catalog/v2.0/merchants/{plan.scope.merchant_id}/products/price",
            "json": chunk,
        })
    for i in range(0, len(status_entries), chunk_size):
        chunk = status_entries[i:i + chunk_size]
        requests.append({
            "method": "PATCH",
            "path": f"/catalog/v2.0/merchants/{plan.scope.merchant_id}/items/status",
            "json": chunk if len(chunk) > 1 else chunk[0],
        })
    return requests
