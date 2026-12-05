from dataclasses import replace
from decimal import Decimal
from uuid import UUID

import pytest

from app.adapters.orders.ifood_catalog_mapping import (
    IfoodCatalogLink,
    IfoodCatalogMapping,
    IfoodCatalogMappingError,
    resolve_ifood_catalog,
)
from app.adapters.orders.ifood_order_payload import parse_ifood_order
from tests.test_ifood_order_payload import MERCHANT_ID, ORDER_ID, payload


@pytest.fixture
def order(payload):
    return parse_ifood_order(payload, expected_merchant_id=MERCHANT_ID, expected_order_id=ORDER_ID)


@pytest.fixture
def mapping(order):
    item = order.items[0]
    option = item.options[0]
    customization = option.customizations[0]
    return IfoodCatalogMapping(
        restaurant_id=18,
        merchant_id=order.merchant_id,
        links=(
            IfoodCatalogLink((item.id,), "prd-combo"),
            IfoodCatalogLink((item.id, option.id), "mod-burger"),
            IfoodCatalogLink((item.id, option.id, customization.id), "mod-cheese"),
        ),
    )


def test_resolve_keeps_provider_facts_and_structure(order, mapping):
    resolved = resolve_ifood_catalog(order, mapping, restaurant_id=18)

    assert resolved.order is order
    assert resolved.order.total.order_amount == Decimal("13.89")
    assert resolved.restaurant_id == 18
    item = resolved.items[0]
    assert item.item is order.items[0]
    assert item.item.external_code is None
    assert item.item.total_price == Decimal("20.10")
    assert item.product_id == "prd-combo"
    option = item.options[0]
    assert option.modifier_id == "mod-burger"
    assert option.option.external_code == "SKU-BURGER"
    assert option.option.price == Decimal("19.05")
    customization = option.customizations[0]
    assert customization.modifier_id == "mod-cheese"
    assert customization.customization.price == Decimal("1.05")


@pytest.mark.parametrize("link_index", [0, 1, 2])
def test_missing_link_requires_manual_mapping(order, mapping, link_index):
    links = list(mapping.links)
    missing = links.pop(link_index)
    with pytest.raises(IfoodCatalogMappingError) as error:
        resolve_ifood_catalog(order, replace(mapping, links=tuple(links)), restaurant_id=18)
    assert error.value.code == "missing_link"
    assert error.value.path == missing.path


def test_identical_or_conflicting_links_are_ambiguous(order, mapping):
    for duplicate in (mapping.links[0], replace(mapping.links[0], local_id="prd-outro")):
        ambiguous = replace(mapping, links=(*mapping.links, duplicate))
        with pytest.raises(IfoodCatalogMappingError) as error:
            resolve_ifood_catalog(order, ambiguous, restaurant_id=18)
        assert error.value.code == "ambiguous_link"
        assert error.value.path == duplicate.path


def test_reused_option_resolves_under_each_parent_product(order, mapping):
    first_line = order.items[0]
    other_line = first_line.model_copy(update={
        "id": UUID("e9b76bf8-e841-4ed5-a08a-ef71a2519a21"),
        "unique_id": UUID("8fa14015-d353-4d13-a892-c278cff50f31"),
        "index": 2,
    })
    distinct_order = order.model_copy(update={"items": (first_line, other_line)})
    new_links = (
        IfoodCatalogLink((other_line.id,), "prd-outro"),
        IfoodCatalogLink((other_line.id, *mapping.links[1].path[1:]), "mod-outra-receita"),
        IfoodCatalogLink((other_line.id, *mapping.links[2].path[1:]), "mod-queijo-extra"),
    )
    resolved = resolve_ifood_catalog(
        distinct_order, replace(mapping, links=(*mapping.links, *new_links)), restaurant_id=18,
    )

    first_option, second_option = (item.options[0] for item in resolved.items)
    assert first_option.option.id == second_option.option.id
    assert first_option.option.external_code == second_option.option.external_code
    assert first_option.modifier_id == "mod-burger"
    assert second_option.modifier_id == "mod-outra-receita"
    assert second_option.customizations[0].modifier_id == "mod-queijo-extra"


def test_option_under_other_item_cannot_substitute_for_missing_link(order, mapping):
    first_item_id = order.items[0].id
    option_link = mapping.links[1]
    other_item_id = UUID("b1b3271f-2ff3-4130-b67e-5e5082d957ab")
    other_item_option = replace(option_link, path=(other_item_id, option_link.path[-1]))
    wrong_parent = replace(mapping, links=(mapping.links[0], other_item_option, mapping.links[2]))
    with pytest.raises(IfoodCatalogMappingError) as error:
        resolve_ifood_catalog(order, wrong_parent, restaurant_id=18)
    assert error.value.code == "missing_link"
    assert error.value.path == (first_item_id, option_link.path[-1])


def test_scope_must_match_authenticated_connection(order, mapping):
    other_merchant = UUID("cc761df4-ca92-43d1-8362-41c851201875")
    for wrong_mapping in (replace(mapping, restaurant_id=19), replace(mapping, merchant_id=other_merchant)):
        with pytest.raises(IfoodCatalogMappingError) as error:
            resolve_ifood_catalog(order, wrong_mapping, restaurant_id=18)
        assert error.value.code == "connection_mismatch"
        assert error.value.path is None


def test_invalid_local_link_fails_instead_of_returning_a_blank_identifier(order, mapping):
    blank_link = replace(mapping.links[0], local_id="   ")
    invalid_mapping = replace(mapping, links=(blank_link, *mapping.links[1:]))
    with pytest.raises(IfoodCatalogMappingError) as error:
        resolve_ifood_catalog(order, invalid_mapping, restaurant_id=18)
    assert error.value.code == "invalid_link"
