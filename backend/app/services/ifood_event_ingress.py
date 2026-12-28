"""Store authenticated iFood envelopes before acknowledging their delivery."""

from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
import json
from uuid import UUID

from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI
from ..adapters.orders.ifood_event_payload import (
    IfoodEventPayloadError,
    IfoodOrderEvent,
    IfoodPresenceEvent,
    parse_ifood_event,
)
from ..adapters.orders.ifood_webhook import verify_ifood_webhook_signature
from .ifood_inbox import record_polling_ack, store_ifood_events


_ACK_BATCH_LIMIT = 2000
# Bound the number of tenant commits before each ACK, even with small event batches.
_ACK_TENANT_BATCH_LIMIT = 20
_MAX_WEBHOOK_BODY_BYTES = 128 * 1024


@dataclass(frozen=True)
class IfoodPollingResult:
    received: int = 0
    inserted: int = 0
    duplicates: int = 0
    rejected: int = 0


class IfoodWebhookRejected(ValueError):
    """The webhook transport may publish this error code without payload details."""


class IfoodEventIngress:
    """Receives one active application binding snapshot from trusted server code."""

    def __init__(
        self, session_factory: Callable[..., Session], active_merchants: Mapping[UUID, int],
    ) -> None:
        self._session_factory = session_factory
        self._active_merchants = {str(merchant_id): tenant for merchant_id, tenant in active_merchants.items()}

    def poll(self, api: IfoodAPI, *, signal_presence: bool = False) -> IfoodPollingResult:
        """Run one bounded polling cycle. Scheduling and backoff belong to the caller."""
        if not self._active_merchants:
            return IfoodPollingResult()

        merchant_ids = [UUID(merchant_id) for merchant_id in self._active_merchants]
        if signal_presence and len(merchant_ids) != 1:
            raise ValueError("Sinalizar presença requer exatamente uma loja autorizada.")
        batch = api.poll_events(merchant_ids, signal_presence=True) if signal_presence else api.poll_events(merchant_ids)
        tenants: dict[int, list[IfoodOrderEvent]] = defaultdict(list)
        rejected = 0
        for payload in batch:
            try:
                event = parse_ifood_event(payload)
            except IfoodEventPayloadError:
                rejected += 1
                continue
            if not isinstance(event, IfoodOrderEvent) or event.merchant_id not in self._active_merchants:
                rejected += 1
                continue
            tenants[self._active_merchants[event.merchant_id]].append(event)

        inserted = duplicates = 0
        tenant_batches = list(tenants.items())
        for start in range(0, len(tenant_batches), _ACK_TENANT_BATCH_LIMIT):
            persisted: list[IfoodOrderEvent] = []
            for tenant, events in tenant_batches[start:start + _ACK_TENANT_BATCH_LIMIT]:
                inserted_for_tenant = self._persist(tenant, events)
                inserted += inserted_for_tenant
                duplicates += len(events) - inserted_for_tenant
                persisted.extend(events)
            for offset in range(0, len(persisted), _ACK_BATCH_LIMIT):
                chunk = persisted[offset:offset + _ACK_BATCH_LIMIT]
                api.acknowledge_events(chunk)
                accepted: dict[int, list[IfoodOrderEvent]] = defaultdict(list)
                for event in chunk:
                    accepted[self._active_merchants[event.merchant_id]].append(event)
                for tenant, events in accepted.items():
                    with self._session_factory(restaurante_id=tenant) as db:
                        record_polling_ack(db, restaurant_id=tenant, events=events)
                        db.commit()

        return IfoodPollingResult(len(batch), inserted, duplicates, rejected)

    def accept_webhook(
        self, body: bytes, signature: str | None, *, client_secret: str | None,
    ) -> dict[str, list[str]] | None:
        """Return after commit, or return the granular presence response if requested."""
        if len(body) > _MAX_WEBHOOK_BODY_BYTES:
            raise IfoodWebhookRejected("payload_too_large")
        if not verify_ifood_webhook_signature(body, signature, client_secret=client_secret):
            raise IfoodWebhookRejected("invalid_signature")
        try:
            event = parse_ifood_event(json.loads(body))
        except (ValueError, RecursionError):
            raise IfoodWebhookRejected("invalid_event") from None

        if isinstance(event, IfoodPresenceEvent):
            if event.merchant_ids is None:
                raise IfoodWebhookRejected("granular_presence_required")
            return {"merchantIds": [
                merchant for merchant in dict.fromkeys(event.merchant_ids) if merchant in self._active_merchants
            ]}

        tenant = self._active_merchants.get(event.merchant_id)
        if tenant is None:
            raise IfoodWebhookRejected("merchant_not_active")
        self._persist(tenant, (event,))
        return None

    def _persist(self, tenant: int, events: Sequence[IfoodOrderEvent]) -> int:
        with self._session_factory(restaurante_id=tenant) as db:
            inserted = store_ifood_events(db, restaurant_id=tenant, events=events)
            db.commit()
        return inserted
