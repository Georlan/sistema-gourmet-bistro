"""Explicit single-store opt-in; never wired into normal app startup."""

from collections.abc import Callable
from dataclasses import dataclass
import os
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI
from ..adapters.orders.ifood_catalog_mapping import IfoodCatalogMapping, IfoodCatalogMappingError
from ..adapters.orders.ifood_order_payload import parse_ifood_order
from ..adapters.orders.ifood_order_translator import IfoodOrderTranslator
from ..models import MarketplaceMerchantBinding
from .ifood_catalog_linking import (
    IfoodCatalogLinkPending, load_catalog_mapping_for_merchant, resolve_order_or_queue_pending,
)
from .ifood_event_ingress import IfoodEventIngress, IfoodPollingResult
from .marketplace_inbox_consumer import InboxEventProcessResult, consume_tenant_inbox


class IfoodPilotBlocked(RuntimeError):
    """A closed gate, before provider access or ingestion."""


@dataclass(frozen=True)
class IfoodPilotConfig:
    restaurant_id: int
    merchant_id: UUID
    enabled: bool = False
    presence_enabled: bool = False

    def __post_init__(self) -> None:
        if type(self.restaurant_id) is not int or self.restaurant_id <= 0 or self.restaurant_id in {1, 6}:
            raise IfoodPilotBlocked("pilot_tenant_not_eligible")
        if not isinstance(self.merchant_id, UUID):
            raise IfoodPilotBlocked("invalid_merchant")


    @classmethod
    def from_environment(cls) -> "IfoodPilotConfig | None":
        if os.environ.get("KOMA_IFOOD_PILOT_ENABLED") != "1":
            return None
        try:
            return cls(
                restaurant_id=int(os.environ.get("KOMA_IFOOD_PILOT_RESTAURANT_ID", "")),
                merchant_id=UUID(os.environ.get("KOMA_IFOOD_PILOT_MERCHANT_ID", "")),
                enabled=True,
                presence_enabled=os.environ.get("KOMA_IFOOD_PILOT_PRESENCE") == "1",
            )
        except (ValueError, TypeError):
            raise IfoodPilotBlocked("invalid_pilot_scope") from None


def _require_only_binding(db: Session, config: IfoodPilotConfig, *, require_verified_test: bool = False) -> None:
    bindings = db.scalars(select(MarketplaceMerchantBinding).where(
        MarketplaceMerchantBinding.restaurante_id == config.restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True),
    )).all()
    if len(bindings) != 1 or bindings[0].merchant_id != str(config.merchant_id):
        raise IfoodPilotBlocked("exact_active_binding_required")
    if bindings[0].auto_accept:
        raise IfoodPilotBlocked("pilot_requires_manual_acceptance")
    if require_verified_test:
        binding = bindings[0]
        modules = binding.authorized_modules or {}
        if (binding.environment != "test" or binding.authorization_status != "authorized"
                or modules.get("events") is not True or modules.get("order") is not True):
            raise IfoodPilotBlocked("verified_test_binding_required")


def run_ifood_pilot_cycle(
    session_factory: Callable[..., Session],
    *,
    config: IfoodPilotConfig,
    mapping: IfoodCatalogMapping | None,
    api: IfoodAPI,
    worker_id: str,
) -> tuple[IfoodPollingResult, list[InboxEventProcessResult]]:
    """Use the existing inbox, tenant-specific translator and ACK protocol."""
    if config.enabled is not True:
        raise IfoodPilotBlocked("pilot_not_enabled")
    if not worker_id.strip():
        raise IfoodPilotBlocked("worker_id_required")
    if mapping is not None and (
        mapping.restaurant_id != config.restaurant_id
        or mapping.merchant_id != config.merchant_id
        or not mapping.links
    ):
        raise IfoodPilotBlocked("verified_catalog_mapping_required")

    with session_factory(restaurante_id=config.restaurant_id) as db:
        _require_only_binding(db, config, require_verified_test=mapping is None)

    ingress = IfoodEventIngress(session_factory, {config.merchant_id: config.restaurant_id})
    polled = ingress.poll(api, signal_presence=config.presence_enabled is True)

    def fetch(provider: str, merchant: str, order: str):
        if provider != "ifood" or merchant != str(config.merchant_id):
            raise IfoodPilotBlocked("merchant_outside_pilot")
        order_id = UUID(order)
        raw = api.get_order(order_id, merchant_id=config.merchant_id)
        current_mapping = mapping
        if current_mapping is None:
            parsed = parse_ifood_order(raw, expected_merchant_id=config.merchant_id, expected_order_id=order_id)
            if not parsed.is_test:
                raise ValueError("ifood_test_order_required")
            with session_factory(restaurante_id=config.restaurant_id) as catalog_db:
                _require_only_binding(catalog_db, config, require_verified_test=True)
                current_mapping = load_catalog_mapping_for_merchant(
                    catalog_db, restaurant_id=config.restaurant_id, merchant_id=str(config.merchant_id),
                )
                try:
                    resolve_order_or_queue_pending(
                        catalog_db, order=parsed, restaurant_id=config.restaurant_id, mapping=current_mapping,
                    )
                except IfoodCatalogMappingError as exc:
                    if exc.code in {"missing_link", "ambiguous_link"} and exc.path:
                        catalog_db.commit()
                        raise IfoodCatalogLinkPending("/".join(map(str, exc.path))) from None
                    raise
        return IfoodOrderTranslator.translate(
            raw, mapping=current_mapping, restaurant_id=config.restaurant_id,
            expected_merchant_id=config.merchant_id, expected_order_id=order_id,
        )

    with session_factory(restaurante_id=config.restaurant_id) as db:
        _require_only_binding(db, config, require_verified_test=mapping is None)
        db.rollback()  # Release eligibility query transaction before claiming the inbox.
        outcomes = consume_tenant_inbox(
            db, restaurant_id=config.restaurant_id, worker_id=worker_id,
            details_fetcher=fetch,
        )
    return polled, outcomes
