"""Read only the allowed default Food catalog. Re-read before local draft creation."""
from hashlib import sha256
import json
from uuid import UUID

from ..adapters.orders.ifood_api import IfoodAPIError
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
            for item in category["items"]:
                key = str(UUID(item["id"]))
                modifiers = item.get("contextModifiers") or []
                nondefault = any(m.get("catalogContext") != "DEFAULT"
                                 or set(m) - {"catalogContext", "itemContextId"} for m in modifiers)
                rows.append({
                    "external_path_key": key, "item_id": key, "product_id": item.get("productId"),
                    "name": item["name"], "category_name": category["name"],
                    "status": item["status"], "available": category["status"] == "AVAILABLE",
                    "price": (item.get("price") or {}).get("value"),
                    "description": item.get("description") or "", "external_code": item.get("externalCode"),
                    "type": category["template"] if item.get("type", "DEFAULT") == "DEFAULT" else item["type"],
                    "options": bool(item.get("optionGroups") or item.get("hasOptionGroups")
                                    or item.get("customizationModifiers") or item.get("shifts")),
                    "contexts": nondefault or (item.get("price") or {}).get("originalValue") is not None,
                })
        return cid, rows
    except StalePreview:
        raise
    except (KeyError, AttributeError, TypeError, ValueError):
        raise IfoodAPIError("catalog", "invalid_response") from None


def import_food(db, rid, merchant_id, *, selection=None, operator_id=None):
    cid, rows = read_scoped(db, rid, "catalog", read_catalog, expected=merchant_id)
    scope = dict(restaurant_id=rid, merchant_id=merchant_id)
    binding = _require_authorized_catalog_binding(db, **scope)
    version = [binding.environment, binding.id, binding.updated_at.isoformat()]
    preview = preview_authorized_catalog_import(db, **scope, items=rows)
    material = json.dumps([rid, merchant_id, version, cid, rows, preview], sort_keys=True, ensure_ascii=False)
    revision = sha256(material.encode()).hexdigest()
    if selection is None:
        return dict(preview, catalog_id=cid, preview_id=revision)
    keys = set(selection.external_path_keys)
    allowed = {r["external_path_key"] for r in preview["new"]}
    if (selection.catalog_id != cid or revision != selection.preview_id or not keys
            or len(keys) != len(selection.external_path_keys) or not keys <= allowed):
        raise StalePreview("O catálogo ou a seleção mudou. Confira a prévia novamente.")
    return apply_authorized_catalog_import(
        db, **scope, items=[r for r in rows if r["external_path_key"] in keys], operator_id=operator_id,
    )
