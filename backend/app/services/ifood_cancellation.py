"""Operator requests are durable; only an iFood event changes the order status."""
import os
from dataclasses import dataclass
from functools import lru_cache
from uuid import NAMESPACE_URL, UUID, uuid5

import httpx
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from ..models import ExternalOrderReference, IntegrationOutbox, Lancamento, MarketplaceMerchantBinding
from .outbox.publisher import enqueue_outbox_event_in_session

EVENT = "koma.ifood.cancellation_requested"


@lru_cache(maxsize=1)
def application_api() -> IfoodAPI:
    client_id = os.environ.get("KOMA_IFOOD_CLIENT_ID")
    secret = os.environ.get("KOMA_IFOOD_CLIENT_SECRET")
    if not client_id or not secret:
        raise IfoodAPIError("authentication", "credentials_not_configured")
    return IfoodAPI(httpx.Client(), IfoodApplicationCredentials(client_id, secret))


def order_reference(db: Session, rid: int, check_id: str):
    return (db.query(ExternalOrderReference)
            .join(Lancamento, Lancamento.id == ExternalOrderReference.internal_order_id)
            .filter(ExternalOrderReference.restaurante_id == rid, ExternalOrderReference.provider == "ifood",
                    Lancamento.restaurante_id == rid, Lancamento.comanda_id == check_id)
            .one_or_none())


def require_active_binding(db, ref):
    active = db.query(MarketplaceMerchantBinding.id).filter_by(
        restaurante_id=ref.restaurante_id, provider="ifood", merchant_id=ref.merchant_id, active=True,
    ).first()
    if not active:
        raise IfoodAPIError("cancellation", "inactive_binding", status=409)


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
