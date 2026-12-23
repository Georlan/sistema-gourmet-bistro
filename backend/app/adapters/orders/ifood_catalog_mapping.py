"""Resolve an iFood order against explicit catalog links for one restaurant."""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from .ifood_order_payload import IfoodCustomization, IfoodItem, IfoodOption, IfoodOrder


CatalogPath = tuple[UUID, ...]
MappingErrorCode = Literal["connection_mismatch", "invalid_link", "ambiguous_link", "missing_link"]


class IfoodCatalogMappingError(ValueError):
    def __init__(self, code: MappingErrorCode, path: CatalogPath | None = None) -> None:
        self.code = code
        self.path = path
        path_label = f" ({'/'.join(map(str, path))})" if path else ""
        super().__init__(f"De-para de catálogo iFood: {code}{path_label}.")


@dataclass(frozen=True)
class IfoodCatalogLink:
    """The path identifies the ordered product, option or customization."""

    path: CatalogPath
    local_id: str


@dataclass(frozen=True)
class IfoodCatalogMapping:
    """Links loaded by the caller within the authenticated tenant and merchant."""

    restaurant_id: int
    merchant_id: UUID
    links: tuple[IfoodCatalogLink, ...]


@dataclass(frozen=True)
class ResolvedIfoodCustomization:
    customization: IfoodCustomization
    modifier_id: str


@dataclass(frozen=True)
class ResolvedIfoodOption:
    option: IfoodOption
    modifier_id: str
    customizations: tuple[ResolvedIfoodCustomization, ...]


@dataclass(frozen=True)
class ResolvedIfoodItem:
    item: IfoodItem
    product_id: str
    options: tuple[ResolvedIfoodOption, ...]


@dataclass(frozen=True)
class ResolvedIfoodOrder:
    order: IfoodOrder
    restaurant_id: int
    items: tuple[ResolvedIfoodItem, ...]


def resolve_ifood_catalog(
    order: IfoodOrder, mapping: IfoodCatalogMapping, *, restaurant_id: int,
) -> ResolvedIfoodOrder:
    """Resolve all lines while preserving the original iFood order and amounts.

    iFood permits sharing externalCode values, and the details API may omit
    them. Use only explicit UUID paths from an authorized catalog snapshot.
    """
    if type(restaurant_id) is not int or restaurant_id <= 0:
        raise IfoodCatalogMappingError("connection_mismatch")
    if mapping.restaurant_id != restaurant_id or mapping.merchant_id != order.merchant_id:
        raise IfoodCatalogMappingError("connection_mismatch")

    links: dict[CatalogPath, str] = {}
    for link in mapping.links:
        if (
            not isinstance(link.path, tuple)
            or not 1 <= len(link.path) <= 3
            or any(not isinstance(part, UUID) for part in link.path)
            or not isinstance(link.local_id, str)
            or not link.local_id.strip()
        ):
            raise IfoodCatalogMappingError("invalid_link")
        if link.path in links:
            raise IfoodCatalogMappingError("ambiguous_link", link.path)
        links[link.path] = link.local_id

    def resolve(path: CatalogPath) -> str:
        local_id = links.get(path)
        if local_id is None:
            raise IfoodCatalogMappingError("missing_link", path)
        return local_id

    resolved_items = []
    for item in order.items:
        product_id = resolve((item.id,))
        resolved_options = []
        for option in item.options:
            option_path = (item.id, option.id)
            modifier_id = resolve(option_path)
            resolved_customizations = tuple(
                ResolvedIfoodCustomization(
                    customization=customization,
                    modifier_id=resolve((*option_path, customization.id)),
                )
                for customization in option.customizations
            )
            resolved_options.append(
                ResolvedIfoodOption(
                    option=option, modifier_id=modifier_id, customizations=resolved_customizations,
                )
            )
        resolved_items.append(
            ResolvedIfoodItem(item=item, product_id=product_id, options=tuple(resolved_options))
        )

    return ResolvedIfoodOrder(order=order, restaurant_id=restaurant_id, items=tuple(resolved_items))
