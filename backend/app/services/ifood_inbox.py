"""Durable intake for validated iFood events under an authorized tenant."""

from datetime import datetime

from sqlalchemy.dialects.postgresql import insert as insert_postgresql
from sqlalchemy.dialects.sqlite import insert as insert_sqlite
from sqlalchemy.orm import Session

from ..database import TenantScopeError, _effective_tenant_id
from ..models import IfoodInboxEvent


def store_ifood_event(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    event_id: str,
    order_id: str,
    code: str,
    full_code: str,
    occurred_at: datetime,
) -> bool:
    """Stage an event in the caller's transaction and report if it was new.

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
    statement = (
        insert(table)
        .values(
            restaurante_id=tenant_id,
            merchant_id=merchant_id,
            event_id=event_id,
            order_id=order_id,
            code=code,
            full_code=full_code,
            occurred_at=occurred_at,
        )
        .on_conflict_do_nothing(index_elements=[table.c.restaurante_id, table.c.merchant_id, table.c.event_id])
        .returning(table.c.event_id)
    )
    return db.execute(statement).scalar_one_or_none() is not None
