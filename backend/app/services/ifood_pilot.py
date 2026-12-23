"""Explicit single-store opt-in; never wired into normal app startup."""

from collections.abc import Callable
from dataclasses import dataclass
import os
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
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
    environment: Literal["test", "production"] = "test"
    detail_recovery_verified: bool = False

    def __post_init__(self) -> None:
        if type(self.restaurant_id) is not int or self.restaurant_id <= 0 or self.restaurant_id in {1, 6}:
            raise IfoodPilotBlocked("pilot_tenant_not_eligible")
        if not isinstance(self.merchant_id, UUID) or not self.merchant_id.int:
            raise IfoodPilotBlocked("invalid_merchant")
        if self.environment not in {"test", "production"}:
            raise IfoodPilotBlocked("invalid_pilot_environment")
        if self.enabled and self.environment == "production" and self.detail_recovery_verified is not True:
            raise IfoodPilotBlocked("official_detail_recovery_required")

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
                environment=os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT", ""),
                detail_recovery_verified=os.getenv("KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED") == "1",
            )
        except (ValueError, TypeError):
            raise IfoodPilotBlocked("invalid_pilot_scope") from None


def _require_only_binding(
    db: Session,
    config: IfoodPilotConfig,
    *,
    verified_environment: Literal["test", "production"] | None = None,
    lock: bool = False,
) -> MarketplaceMerchantBinding:
    statement = select(MarketplaceMerchantBinding).where(
        MarketplaceMerchantBinding.restaurante_id == config.restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True),
    ).execution_options(populate_existing=True)
    if lock:
        statement = statement.with_for_update(read=True)
    bindings = db.scalars(statement).all()
    if len(bindings) != 1 or bindings[0].merchant_id != str(config.merchant_id):
        raise IfoodPilotBlocked("exact_active_binding_required")
    binding = bindings[0]
    if binding.auto_accept is not False:
        raise IfoodPilotBlocked("pilot_requires_manual_acceptance")
    expected = verified_environment or config.environment
    modules = binding.authorized_modules
    if (
        binding.environment != expected or config.environment != expected
        or binding.authorization_status != "authorized"
        or not isinstance(modules, dict)
        or modules.get("events") is not True
        or modules.get("order") is not True
    ):
        raise IfoodPilotBlocked(f"verified_{expected}_binding_required")
    return binding


def run_ifood_pilot_cycle(
    session_factory: Callable[..., Session],
    *,
    config: IfoodPilotConfig,
    mapping: IfoodCatalogMapping | None,
    api: IfoodAPI,
    worker_id: str,
    production_database_catalog: bool = False,
    check_lock: Callable[[], None] | None = None,
) -> tuple[IfoodPollingResult, list[InboxEventProcessResult]]:
    """Use the existing inbox, tenant-specific translator and ACK protocol."""
    from .ifood_order_recovery import expire_recoveries, load_or_fetch_order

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
    if production_database_catalog and mapping is not None:
        raise IfoodPilotBlocked("catalog_sources_are_mutually_exclusive")
    if config.environment == "production" and not production_database_catalog:
        raise IfoodPilotBlocked("production_database_catalog_required")
    verified_environment = config.environment
    if mapping is None:
        verified_environment = "production" if production_database_catalog else "test"

    with session_factory(restaurante_id=config.restaurant_id) as db:
        binding = _require_only_binding(db, config, verified_environment=verified_environment)
        generation = (binding.id, binding.updated_at)
        if check_lock is not None:
            check_lock()
        if expire_recoveries(db, config):
            db.commit()

    def guard(db: Session) -> MarketplaceMerchantBinding:
        current = _require_only_binding(db, config, verified_environment=verified_environment, lock=True)
        if (current.id, current.updated_at) != generation:
            raise IfoodPilotBlocked("pilot_binding_changed")
        if check_lock is not None:
            check_lock()
        return current

    ingress = IfoodEventIngress(session_factory, {config.merchant_id: config.restaurant_id})
    polled = ingress.poll(api, signal_presence=config.presence_enabled is True)

    def fetch(provider: str, merchant: str, order: str):
        if provider != "ifood" or merchant != str(config.merchant_id):
            raise IfoodPilotBlocked("merchant_outside_pilot")
        order_id = UUID(order)
        raw = load_or_fetch_order(session_factory, config=config, order_id=order_id, api=api, guard=guard)
        if raw is None:
            return None  # Exact external reference must be rechecked in the final transaction.
        if raw.get("isTest") is not (verified_environment == "test"):
            raise ValueError(f"ifood_{verified_environment}_order_required")
        current_mapping = mapping
        if current_mapping is None:
            parsed = parse_ifood_order(raw, expected_merchant_id=config.merchant_id, expected_order_id=order_id)
            with session_factory(restaurante_id=config.restaurant_id) as catalog_db:
                guard(catalog_db)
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
        guard(db)  # Keep this binding valid through the claim commit only.
        outcomes = consume_tenant_inbox(
            db, restaurant_id=config.restaurant_id, worker_id=worker_id,
            details_fetcher=fetch, merchant_id=str(config.merchant_id), binding_guard=guard,
            stop_on_error=(IfoodAPIError, IfoodPilotBlocked, SQLAlchemyError),
        )
    return polled, outcomes
