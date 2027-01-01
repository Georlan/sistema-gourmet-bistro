"""Read only the allowed default Food catalog. Re-read before local draft creation."""
from hashlib import sha256
import json
from uuid import UUID

from ..adapters.orders.ifood_api import IfoodAPIError
from .ifood_catalog_groups import normalize_catalog_item, save_groups
from .ifood_catalog_linking import (
    _require_authorized_catalog_binding, apply_authorized_catalog_import, preview_authorized_catalog_import,
)
from .ifood_sandbox import read_scoped


class StalePreview(ValueError):
    pass


def read_catalog(api, mid):
    root = f"/catalog/v2.0/merchants/{mid}/catalogs"
    catalogs = api._json(api._get_response(root, "catalog"), "catalog")
    try:
        matches = [c for c in catalogs if c["context"] == ["DEFAULT"] and c["status"] == "AVAILABLE"]
        if len(matches) != 1:
            raise StalePreview("Confira o catálogo padrão disponível na unidade.")
        cid = str(UUID(matches[0]["catalogId"]))
        response = api._get_response(f"{root}/{cid}/categories", "categories", params={"includeItems": "true"})
        categories = api._json(response, "categories")
        rows = []
        for category in categories:
            cat_shifts = category.get("shifts")
            for item in category["items"]:
                key = str(UUID(item["id"]))
                template = category["template"] if item.get("type", "DEFAULT") == "DEFAULT" else item["type"]
                normalized = normalize_catalog_item(item, template, category_shifts=cat_shifts)
                rows.append({
                    "external_path_key": key, "item_id": key, "product_id": item.get("productId"),
                    "name": item["name"], "category_name": category["name"],
                    "status": normalized["status"] if normalized else item["status"],
                    "available": category["status"] == "AVAILABLE",
                    "price": normalized["price"] if normalized else None,
                    "description": item.get("description") or "", "external_code": item.get("externalCode"),
                    "image_url": normalized["image_url"] if normalized else None,
                    "type": "DEFAULT" if normalized else template,
                    "structure_type": normalized["structure_type"] if normalized else template,
                    # Do not create a flattened local draft for a structure
                    # whose pricing or nested selections cannot be represented.
                    "options": not normalized or normalized["requires_manual_review"],
                    "groups": normalized["groups"] if normalized else [],
                    "shifts": normalized["shifts"] if normalized else [],
                    "channel_contexts": normalized["channel_contexts"] if normalized else [],
                    "review_notes": normalized["review_notes"] if normalized else [],
                    "nested_groups_review": normalized["nested_groups_review"] if normalized else [],
                    "pizza_fractions": normalized["pizza_fractions"] if normalized else None,
                    "contexts": False if normalized else True,
                })
        return cid, rows
    except StalePreview:
        raise
    except (KeyError, AttributeError, TypeError, ValueError):
        raise IfoodAPIError("catalog", "invalid_response") from None


def _attach_rich_metadata(target: dict, source: dict) -> None:
    for field in (
        "groups", "image_url", "shifts", "channel_contexts", "structure_type",
        "review_notes", "nested_groups_review", "pizza_fractions",
    ):
        if field in source:
            target[field] = source[field]


def import_food(db, rid, merchant_id, *, selection=None, operator_id=None):
    cid, rows = read_scoped(db, rid, "catalog", read_catalog, expected=merchant_id)
    scope = dict(restaurant_id=rid, merchant_id=merchant_id)
    binding = _require_authorized_catalog_binding(db, **scope)
    version = [binding.environment, binding.id, binding.updated_at.isoformat()]
    preview = preview_authorized_catalog_import(db, **scope, items=rows)
    by_path = {r["external_path_key"]: r for r in rows}
    for bucket in ("new", "updates", "existing", "unlinked", "unavailable"):
        for item in preview[bucket]:
            src = by_path.get(item["external_path_key"])
            if src:
                _attach_rich_metadata(item, src)
    material = json.dumps([rid, merchant_id, version, cid, rows, preview], sort_keys=True, ensure_ascii=False)
    revision = sha256(material.encode()).hexdigest()
    if selection is None:
        return dict(preview, catalog_id=cid, preview_id=revision)
    keys = set(selection.external_path_keys)
    allowed = {r["external_path_key"] for r in preview["new"]}
    if (selection.catalog_id != cid or revision != selection.preview_id or not keys
            or len(keys) != len(selection.external_path_keys) or not keys <= allowed):
        raise StalePreview("O catálogo ou a seleção mudou. Confira a prévia novamente.")
    chosen = [by_path[key] for key in sorted(keys)]
    result = apply_authorized_catalog_import(db, **scope, items=chosen, operator_id=operator_id)
    if result["created"] != len(chosen):
        raise StalePreview("Confira os vínculos novamente.")
    save_groups(db, rid, merchant_id, chosen, operator_id)
    return result
