"""Publicador transacional de eventos para a tabela IntegrationOutbox."""

from __future__ import annotations

import datetime
from decimal import Decimal
from enum import Enum
from typing import Any, Optional
import uuid
from sqlalchemy.orm import Session

from ...domain.orders.events import OrderDomainEvent
from ...models import IntegrationOutbox


def _serialize_event_value(val: Any) -> Any:
    """Converte valores do evento para tipos primitivos JSON seguros."""
    if isinstance(val, Decimal):
        return str(val)
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.isoformat()
    if isinstance(val, Enum):
        return val.value
    if isinstance(val, dict):
        return {k: _serialize_event_value(v) for k, v in val.items()}
    if isinstance(val, (list, tuple, set)):
        return [_serialize_event_value(v) for v in val]
    return val


def domain_event_to_payload(event: Any) -> dict[str, Any]:
    """Serializa um evento de domínio em um dicionário canônico limpo."""
    if hasattr(event, "__dataclass_fields__"):
        import dataclasses
        raw_dict = dataclasses.asdict(event)
        return {k: _serialize_event_value(v) for k, v in raw_dict.items()}
    if hasattr(event, "dict"):
        return {k: _serialize_event_value(v) for k, v in event.dict().items()}
    if isinstance(event, dict):
        return {k: _serialize_event_value(v) for k, v in event.items()}
    raise ValueError(f"Não é possível serializar evento do tipo: {type(event)}")


def resolve_event_name(event: Any) -> str:
    """Determina o nome canônico do evento a partir do tipo de classe."""
    class_name = event.__class__.__name__
    name_map = {
        "OrderCreated": "koma.order.created",
        "OrderAccepted": "koma.order.accepted",
        "OrderPreparing": "koma.order.preparing",
        "OrderReady": "koma.order.ready",
        "OrderDispatched": "koma.order.dispatched",
        "OrderCompleted": "koma.order.completed",
        "OrderRejected": "koma.order.rejected",
        "OrderCancelled": "koma.order.cancelled",
    }
    return name_map.get(class_name, f"koma.{class_name.lower()}")


def _validate_existing_event(
    existing: IntegrationOutbox,
    *,
    event_name: str,
    aggregate_type: str,
    aggregate_id: str,
    payload: dict[str, Any],
) -> IntegrationOutbox:
    if (
        existing.event_name != event_name
        or existing.aggregate_type != aggregate_type
        or str(existing.aggregate_id) != aggregate_id
        or existing.payload != payload
    ):
        raise ValueError("event_id de outbox já utilizado com conteúdo diferente.")
    return existing


def enqueue_outbox_event_in_session(
    db: Session,
    event: Any,
    *,
    aggregate_type: str = "order",
    aggregate_id: Optional[str] = None,
    event_name: Optional[str] = None,
    fresh_event_id: bool = False,
) -> IntegrationOutbox:
    """Grava o evento na tabela IntegrationOutbox na mesma sessão/transação ACID do domínio.

    Garante atomicidade estrita: se a transação der rollback, o evento da outbox é descartado.
    Se a transação comitar, o evento fica garantido para entrega assíncrona com garantia at-least-once.

    Semântica de entrega:
    - O KÔMA garante entrega AT-LEAST-ONCE. Não há garantia de zero-duplicatas na rede.
    - O campo ``event_id`` (UUID estável) DEVE ser usado pelo consumidor / webhook receiver
      como chave de idempotência e deduplicação.
    - ``aggregate_id`` e ``payload.order_id`` apontam para a mesma entidade (o Pedido / Lançamento).
    """
    payload = domain_event_to_payload(event)
    external_origin = db.info.get("order_outbox_external_origin")
    if isinstance(event, OrderDomainEvent) and external_origin is not None:
        payload["external_origin"] = external_origin
    ev_name = event_name or resolve_event_name(event)
    raw_event_id = getattr(event, "event_id", None)
    generated_fresh_uuid = (not raw_event_id) or fresh_event_id
    ev_id = str(raw_event_id) if raw_event_id else str(uuid.uuid4())
    rest_id = getattr(event, "restaurant_id", payload.get("restaurant_id"))

    if not rest_id:
        raise ValueError("Evento de outbox precisa conter restaurant_id explícito.")

    rest_id_int = int(rest_id)
    agg_id = str(aggregate_id or getattr(event, "order_id", payload.get("order_id", "")))

    if not generated_fresh_uuid:
        # SessionLocal usa autoflush=False. Portanto um segundo publish na mesma
        # transação não enxerga via SELECT o primeiro registro ainda pendente e, sem
        # esta checagem, o UNIQUE(restaurante_id, event_id) só explode no commit.
        for pending in db.new:
            if (
                isinstance(pending, IntegrationOutbox)
                and pending.restaurante_id == rest_id_int
                and pending.event_id == ev_id
            ):
                return _validate_existing_event(
                    pending,
                    event_name=ev_name,
                    aggregate_type=aggregate_type,
                    aggregate_id=agg_id,
                    payload=payload,
                )

        existing = (
            db.query(IntegrationOutbox)
            .filter(
                IntegrationOutbox.restaurante_id == rest_id_int,
                IntegrationOutbox.event_id == ev_id,
            )
            .first()
        )
        if existing is not None:
            return _validate_existing_event(
                existing,
                event_name=ev_name,
                aggregate_type=aggregate_type,
                aggregate_id=agg_id,
                payload=payload,
            )

    outbox_record = IntegrationOutbox(
        id=str(uuid.uuid4()),
        restaurante_id=rest_id_int,
        event_id=ev_id,
        event_name=ev_name,
        aggregate_type=aggregate_type,
        aggregate_id=agg_id,
        payload=payload,
        status="pending",
        attempts=0,
        max_attempts=5,
        created_at=datetime.datetime.now(datetime.timezone.utc),
    )

    db.add(outbox_record)
    db.info["outbox_pending_notification"] = True
    if isinstance(event, OrderDomainEvent) and ev_name in {
        "koma.order.created", "koma.order.ready", "koma.order.dispatched",
        "koma.order.cancelled", "koma.order.rejected",
    }:
        from ..customer_whatsapp_dispatch import enqueue_customer_notice
        enqueue_customer_notice(db, event, ev_name)
    return outbox_record
