"""Operator requests are durable; only an iFood event changes the order status."""
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from uuid import NAMESPACE_URL, UUID, uuid5

import httpx
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from ..database import SessionLocal
from .ifood_order_recovery import invalidate_recoveries
from ..models import ExternalOrderReference, IntegrationOutbox, Lancamento, MarketplaceMerchantBinding
from .ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, _require_only_binding
from .ifood_readiness import pilot_credentials
from .outbox.publisher import enqueue_outbox_event_in_session

EVENT = "koma.ifood.cancellation_requested"


def _active_config() -> tuple[IfoodPilotConfig, IfoodApplicationCredentials]:
    try:
        cfg = IfoodPilotConfig.from_environment()
        if cfg is None:
            raise IfoodPilotBlocked("pilot_not_enabled")
        return cfg, pilot_credentials(cfg)
    except IfoodPilotBlocked as exc:
        raise IfoodAPIError("authentication", str(exc), status=409) from None


def _binding_revision(cfg: IfoodPilotConfig) -> tuple[str, datetime]:
    try:
        with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
            binding = _require_only_binding(db, cfg)
            return binding.id, binding.updated_at
    except IfoodPilotBlocked:
        raise IfoodAPIError("authentication", "inactive_binding", status=409) from None


def _scoped_api(
    cfg: IfoodPilotConfig, credentials: IfoodApplicationCredentials, revision: tuple[str, datetime],
    before_request: Callable[[], None] | None = None,
) -> IfoodAPI:
    def guard() -> None:
        if before_request:
            before_request()
        if _active_config() != (cfg, credentials) or _binding_revision(cfg) != revision:
            raise IfoodAPIError("authentication", "authorization_changed", status=409)

    def deny(status: int) -> None:
        # A late denial must never invalidate a *new* authorization.
        with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
            row = db.query(MarketplaceMerchantBinding).filter_by(
                id=revision[0], updated_at=revision[1], restaurante_id=cfg.restaurant_id,
                provider="ifood", merchant_id=str(cfg.merchant_id), environment=cfg.environment,
                active=True, authorization_status="authorized",
            ).with_for_update().one_or_none()
            if row:
                invalidate_recoveries(db, restaurant_id=cfg.restaurant_id, merchant_id=row.merchant_id)
                row.active = False
                row.authorization_status = "action_required"
                row.authorized_modules = {}
                row.last_sync_error = f"Acesso negado pelo iFood (HTTP {status}). Revalide a autorização."
                row.updated_at = datetime.now(timezone.utc)
                db.commit()

    return IfoodAPI(httpx.Client(), credentials, before_request=guard, on_access_denied=deny)


# Reuse tokens only within the exact authorization generation. A supervised
# launcher owns its own client and lock callback for its bounded lifetime.
_cached_api = lru_cache(maxsize=1)(_scoped_api)


def application_api(*, before_request: Callable[[], None] | None = None) -> IfoodAPI:
    cfg, credentials = _active_config()
    revision = _binding_revision(cfg)
    if before_request is not None:
        return _scoped_api(cfg, credentials, revision, before_request)
    return _cached_api(cfg, credentials, revision)


def order_reference(db: Session, rid: int, check_id: str):
    return (db.query(ExternalOrderReference)
            .join(Lancamento, Lancamento.id == ExternalOrderReference.internal_order_id)
            .filter(ExternalOrderReference.restaurante_id == rid, ExternalOrderReference.provider == "ifood",
                    Lancamento.restaurante_id == rid, Lancamento.comanda_id == check_id)
            .one_or_none())


def require_active_binding(db, ref) -> IfoodPilotConfig:
    cfg, _ = _active_config()
    if ref.restaurante_id != cfg.restaurant_id or ref.merchant_id != str(cfg.merchant_id):
        raise IfoodAPIError("cancellation", "merchant_outside_pilot", status=409)
    try:
        binding = _require_only_binding(db, cfg)
        # Reapproval is not permission to replay orders from another generation.
        created = ref.created_at
        approved = binding.updated_at
        if (created if created.tzinfo else created.replace(tzinfo=timezone.utc)) < (
            approved if approved.tzinfo else approved.replace(tzinfo=timezone.utc)
        ):
            raise IfoodAPIError("outbound", "order_predates_authorization", status=409)
        return cfg
    except IfoodPilotBlocked:
        raise IfoodAPIError("cancellation", "inactive_binding", status=409) from None


def latest_request(db, rid, order_id):
    return (db.query(IntegrationOutbox).filter_by(restaurante_id=rid, aggregate_id=order_id, event_name=EVENT)
            .order_by(IntegrationOutbox.created_at.desc()).first())


@dataclass(frozen=True)
class CancellationRequest:
    event_id: str
    restaurant_id: int
    order_id: str
    check_id: str
    ifood_cancellation_code: str
    operator_id: str


def queue_request(db, ref, check_id, code, operator_id):
    previous = latest_request(db, ref.restaurante_id, ref.internal_order_id)
    if previous and previous.status != "dead_letter":
        return previous
    event_id = uuid5(NAMESPACE_URL, f"koma:ifood:cancel:{ref.id}:{previous.id if previous else 'first'}")
    return enqueue_outbox_event_in_session(
        db, CancellationRequest(str(event_id), ref.restaurante_id, ref.internal_order_id, check_id, code, operator_id),
        event_name=EVENT,
    )


def authorized_reasons(api, order_id):
    result = []
    for entry in api.get_cancellation_reasons(UUID(order_id)):
        code = str(entry.get("cancelCodeId") or entry.get("code") or "").strip()
        description = str(entry.get("description") or "").strip()
        if code and description:
            result.append({"code": code, "description": description})
    return result
