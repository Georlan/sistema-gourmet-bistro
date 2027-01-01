"""Isolated C1 executor candidate.

NOT connected to HTTP routes or the iFood adapter. Callbacks are trusted
server-side ports (only synthetic transports exercise them today). The caller
must release its preview DB transaction before invoking this executor. No
provider call, retry, or feature flag is configured here.
"""
from dataclasses import dataclass, field, replace
from typing import Callable
from uuid import UUID

from ..adapters.orders.ifood_catalog_c1 import build_image_upload, build_simple_item, validate_upload_path
from ..adapters.orders.ifood_catalog_publish import Scope, CategoryDraft, build_create_category_request
from .ifood_catalog_receipt import (
    CatalogReceiptConflict, LinkIntent, ReceiptScope, claim_receipt, digest,
    finalize_simple_receipt, record_response, reserve_step,
)


@dataclass(frozen=True)
class C1Plan:
    """Fresh validated server-side plan; category may need a reserved create."""
    catalog_id: UUID
    category_id: UUID | None
    item_id: UUID
    product_id: UUID
    local_product_id: str
    name: str
    description: str
    price: str
    photo_data: str = field(repr=False)
    category_name: str
    local_price: str


@dataclass(frozen=True)
class TransportResponse:
    status: int
    body: dict


def _wire_scope(scope):
    return Scope(scope.restaurant_id, UUID(scope.merchant_id), scope.binding_revision,
                 "test", True, ("DEFAULT",))


def _material(scope, plan):
    wire = _wire_scope(scope)
    up = build_image_upload(wire, plan.photo_data)
    spec = build_simple_item(wire, plan.category_id or plan.item_id, plan.item_id, plan.product_id,
        plan.name, plan.description, plan.price, plan.local_product_id,
        f"{scope.merchant_id}/validation.png")
    if not plan.category_name.strip():
        raise CatalogReceiptConflict("Categoria existente não comprovada.")
    return [scope.restaurant_id, scope.merchant_id, scope.binding_id, scope.binding_revision,
        str(plan.catalog_id), plan.category_name, plan.local_price, spec, digest(up),
        None if plan.category_id else build_create_category_request(wire, plan.catalog_id, CategoryDraft(name=plan.category_name))]


def c1_revision(scope, generation, plan):
    """Candidate-only confirmation protocol; not an existing endpoint token."""
    return digest([generation, _material(scope, plan)])


def execute_existing_category_c1(scope: ReceiptScope, generation: int, confirmation: str, *,
                                 load_plan: Callable[[], C1Plan], dispatch: Callable,
                                 readback: Callable, confirm_explicit: bool, operator_id=None):
    """Claims and dispatches once per step; ambiguous outcomes never replay.

    load_plan must revalidate fresh remote TEST/default/category state and
    local data through the current canonical preview logic. readback must read
    authorized fresh category and flat graph. Neither accepts client data.
    For a missing category, reserve POST and require returned UUID + fresh readback
    before any image/PUT. The category created is never inferred by name alone.
    """
    if confirm_explicit is not True:
        raise CatalogReceiptConflict("Confirmação explícita obrigatória.")
    original = load_plan()
    original_material = digest(_material(scope, original))
    if confirmation != c1_revision(scope, generation, original):
        raise CatalogReceiptConflict("Plano alterado desde a confirmação.")
    steps = ("upload_main", "put_item") if original.category_id else ("create_category", "upload_main", "put_item")
    handle = claim_receipt(scope, generation, confirmation, "create_simple_item",
        steps,
        (LinkIntent(str(original.item_id), original.local_product_id, "product"),),
        catalog_id=str(original.catalog_id))

    category_id = original.category_id

    def check_plan():
        latest=load_plan()
        if latest.category_id != category_id:
            raise CatalogReceiptConflict("Categoria divergiu desde a confirmação.")
        # Only the UUID assigned by the provider to our reserved category POST
        # may differ from the original missing-category intent.
        if original.category_id is None and category_id is not None:
            latest=replace(latest,category_id=None)
        if digest(_material(scope, latest)) != original_material:
            raise CatalogReceiptConflict("Plano alterado antes do envio.")

    def send(step, spec):
        check_plan()
        reserve_step(handle, step, digest(spec))
        try:
            response = dispatch(spec)
            if (not isinstance(response, TransportResponse) or type(response.status) is not int
                    or not 100 <= response.status <= 599 or not isinstance(response.body, dict)):
                raise ValueError("Resposta de transporte inválida.")
            response_digest = digest(response.body)
        except Exception:
            # A process crash (BaseException) leaves durable 'sending'.
            # Neither path can be reclaimed or silently retried.
            record_response(handle, step, None)
            raise CatalogReceiptConflict("Resultado de envio incerto; não repita.") from None
        record_response(handle, step, response.status, response_digest)
        if not 200 <= response.status < 300:
            raise CatalogReceiptConflict("Envio não aceito; não repita.")
        return response.body

    wire = _wire_scope(scope)
    if category_id is None:
        category_result=send("create_category",build_create_category_request(wire, original.catalog_id, CategoryDraft(name=original.category_name)))
        try:
            category_id=UUID(str(category_result["id"]))
        except (ValueError,TypeError,KeyError):
            raise CatalogReceiptConflict("Categoria criada sem ID confirmado; não repita.") from None
        check_plan()
    image = validate_upload_path(wire, send("upload_main", build_image_upload(wire, original.photo_data)))
    spec = build_simple_item(wire, category_id, original.item_id, original.product_id,
        original.name, original.description, original.price, original.local_product_id, image)
    send("put_item", spec)
    # No resend on readback error: durable receipt remains reconcilable.
    observed_catalog, category, flat = readback()
    if category.get("name") != original.category_name:
        raise CatalogReceiptConflict("Categoria alterada após a confirmação.")
    return finalize_simple_receipt(scope, handle.generation, confirmation,
        observed_catalog_id=observed_catalog, observed_category=category,
        observed_flat=flat, operator_id=operator_id)
