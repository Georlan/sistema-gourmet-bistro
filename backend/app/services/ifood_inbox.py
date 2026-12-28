"""Durable intake for validated iFood events under an authorized tenant."""

from collections.abc import Sequence

from sqlalchemy import func, tuple_, update
from sqlalchemy.dialects.postgresql import insert as insert_postgresql
from sqlalchemy.dialects.sqlite import insert as insert_sqlite
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_event_payload import IfoodOrderEvent
from ..database import TenantScopeError, _effective_tenant_id
from ..models import IfoodInboxEvent


_MAX_ROWS_PER_INSERT = 100


def store_ifood_events(
    db: Session,
    *,
    restaurant_id: int,
    events: Sequence[IfoodOrderEvent],
) -> int:
    """Stage events in the caller's transaction and count new envelopes.

    The caller supplies the tenant and merchant from its authenticated association,
    and the remaining fields from a parsed order event. Acknowledge delivery after
    the caller commits, including duplicates already stored in this tenant.
    """
    tenant_id = _effective_tenant_id(db)
    if tenant_id is None or restaurant_id != tenant_id:
        raise TenantScopeError("Gravação de evento iFood fora do tenant da sessão.")

    dialect = db.get_bind().dialect.name
    insert = {"postgresql": insert_postgresql, "sqlite": insert_sqlite}[dialect]
    table = IfoodInboxEvent.__table__
    # Keep statement size bounded and retain the complete batch in one transaction.
    inserted = 0
    for offset in range(0, len(events), _MAX_ROWS_PER_INSERT):
        rows = [
            {
                "restaurante_id": tenant_id,
                "merchant_id": event.merchant_id,
                "event_id": event.event_id,
                "order_id": event.order_id,
                "code": event.code,
                "full_code": event.full_code,
                "occurred_at": event.created_at,
            }
            for event in events[offset:offset + _MAX_ROWS_PER_INSERT]
        ]
        statement = (
            insert(table).values(rows)
            .on_conflict_do_nothing(index_elements=[table.c.restaurante_id, table.c.merchant_id, table.c.event_id])
            .returning(table.c.event_id)
        )
        inserted += len(db.scalars(statement).all())
    return inserted


def record_polling_ack(db: Session, *, restaurant_id: int, events: Sequence[IfoodOrderEvent]) -> None:
    """Stamp only the first accepted ACK for each envelope, separately from processing."""
    if restaurant_id != _effective_tenant_id(db) or restaurant_id is None:
        raise TenantScopeError("Confirmação de evento iFood fora do tenant da sessão.")

    table = IfoodInboxEvent.__table__
    for offset in range(0, len(events), _MAX_ROWS_PER_INSERT):
        keys = [(event.merchant_id, event.event_id) for event in events[offset:offset + _MAX_ROWS_PER_INSERT]]
        db.execute(
            update(table)
            .where(
                table.c.restaurante_id == restaurant_id,
                table.c.acknowledged_at.is_(None),
                tuple_(table.c.merchant_id, table.c.event_id).in_(keys),
            )
            .values(acknowledged_at=func.now())
        )
