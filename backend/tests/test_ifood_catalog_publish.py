from dataclasses import replace
from uuid import uuid4

import pytest

from app.adapters.orders.ifood_catalog_publish import Scope, confirmed_patch, preview, readback, snapshot


@pytest.fixture()
def store():
    scope = Scope(810012, uuid4(), "rev-qa", "test", True, ("DEFAULT", "WHITELABEL"))
    item = uuid4()
    data = {"id": str(item), "productId": str(uuid4()), "status": "AVAILABLE", "price": {"value": 25},
            "contextModifiers": [{"catalogContext": "WHITELABEL", "price": {"value": 30}}]}
    return scope, item, data, snapshot(scope, item, data)


@pytest.mark.parametrize(("field", "value", "patch", "override"), [
    ("price", "28.75", {"value": 28.75}, {"price": {"value": 28.75}}),
    ("status", "UNAVAILABLE", {"status": "UNAVAILABLE"}, {"status": "UNAVAILABLE"}),
])
def test_only_one_context_and_readback(store, field, value, patch, override):
    scope, item, data, old = store
    plan = preview(old, "DEFAULT", field, value)
    assert confirmed_patch(plan, old, confirmed_revision=plan.revision) == {
        "method": "PATCH", "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/items/{field}",
        "json": {"itemId": str(item), field + "ByCatalog": [{"catalogContext": "DEFAULT", **patch}]},
    }
    assert readback(plan, None) == "unconfirmed"
    assert readback(plan, old) == "diverged"
    data["contextModifiers"].append({"catalogContext": "DEFAULT", **override})
    after = snapshot(scope, item, data)
    assert readback(plan, after) == "matched"
    same = preview(after, "DEFAULT", field, value)
    assert confirmed_patch(same, after, confirmed_revision=same.revision) is None
    data["contextModifiers"][0]["price"]["value"] = 99
    assert readback(plan, snapshot(scope, item, data)) == "diverged"


def test_stale_or_other_store_requires_new_preview(store):
    scope, item, data, old = store
    plan = preview(old, "WHITELABEL", "price", "28.55")
    for change in [{"restaurant_id": 810013}, {"merchant_id": uuid4()}, {"binding_revision": "new"}]:
        fresh = snapshot(replace(scope, **change), item, data)
        with pytest.raises(ValueError):
            confirmed_patch(plan, fresh, confirmed_revision=plan.revision)
        assert readback(plan, fresh) == "diverged"
    with pytest.raises(ValueError):
        confirmed_patch(plan, old, confirmed_revision="")
    with pytest.raises(ValueError):
        confirmed_patch(plan, snapshot(scope, item, {**data, "status": "UNAVAILABLE"}), confirmed_revision=plan.revision)
    with pytest.raises(ValueError):
        snapshot(scope, uuid4(), data)
    with pytest.raises(ValueError):
        snapshot(scope, item, {**data, "contextModifiers": data["contextModifiers"] * 2})


@pytest.mark.parametrize("bad", [0, -1, "0.001", "Infinity", "NaN", True, None])
def test_fail_closed_invalid_price(store, bad):
    with pytest.raises(ValueError):
        preview(store[-1], "DEFAULT", "price", bad)


def test_scope_excludes_real_operations(store):
    scope, item, data, old = store
    for change in [{"restaurant_id": 1}, {"restaurant_id": 6}, {"environment": "production"},
                   {"catalog_authorized": False}, {"contexts": ("UNKNOWN",)}]:
        with pytest.raises(PermissionError):
            snapshot(replace(scope, **change), item, data)
    with pytest.raises(PermissionError):
        preview(old, "INDOOR", "status", "AVAILABLE")
    with pytest.raises(ValueError):
        preview(old, "DEFAULT", "status", "PAUSED")
    with pytest.raises(ValueError):
        snapshot(scope, item, {**data, "price": {"value": 20, "originalValue": 30}})
