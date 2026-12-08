"""Janelas autoritativas do iFood; não reutiliza ou modifica o agendamento do cardápio próprio."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import or_

from ..domain.orders.errors import OrderValidationError
from ..domain.orders.types import OrderStatus
from ..models import ExternalOrderReference, Lancamento


@dataclass(frozen=True)
class IfoodScheduleWindow:
    preparation_starts_at: datetime
    starts_at: datetime | None = None
    ends_at: datetime | None = None

    @classmethod
    def from_intake(cls, provider, preparation, starts_at, ends_at):
        values = (preparation, starts_at, ends_at)
        if provider != "ifood" or preparation is None:
            raise OrderValidationError("scheduled_orders_not_supported_for_marketplace: agendamento sem horário de preparo autorizado.")
        if any(value is not None and (not isinstance(value, datetime) or value.utcoffset() is None) for value in values):
            raise OrderValidationError("Horário de agendamento do iFood deve incluir o fuso.")
        if ((starts_at is None) != (ends_at is None)
                or (starts_at is not None and ends_at < starts_at)):
            raise OrderValidationError("Janela de agendamento do iFood inválida.")
        return cls(preparation, starts_at, ends_at)

    @classmethod
    def from_metadata(cls, metadata):
        raw = metadata.get("schedule") if isinstance(metadata, dict) else None
        if raw is None:
            return None
        try:
            values = [datetime.fromisoformat(raw[k]) if raw.get(k) else None
                      for k in ("preparation_starts_at", "starts_at", "ends_at")]
        except (AttributeError, TypeError, ValueError):
            raise OrderValidationError("Janela persistida do iFood inválida.") from None
        return cls.from_intake("ifood", *values)

    def require_transition_time(self, target: OrderStatus, *, now=None):
        now = now or datetime.now(timezone.utc)
        if target in {OrderStatus.PREPARING, OrderStatus.READY, OrderStatus.DISPATCHED, OrderStatus.COMPLETED}:
            if now < self.preparation_starts_at:
                raise OrderValidationError("Aguarde o horário de preparo do pedido agendado do iFood.")
        if target in {OrderStatus.DISPATCHED, OrderStatus.COMPLETED} and self.starts_at is not None and now < self.starts_at:
            raise OrderValidationError("Aguarde o início da janela de entrega ou retirada do iFood.")


def ifood_schedule_for_check(db, restaurant_id, check_id, *, launch_id=None):
    launch_ids = db.query(Lancamento.id).filter(
        Lancamento.restaurante_id == restaurant_id, Lancamento.comanda_id == check_id,
    ) if launch_id is None else [launch_id]
    query = (
        db.query(ExternalOrderReference.raw_payload)
        .filter(
            ExternalOrderReference.restaurante_id == restaurant_id,
            ExternalOrderReference.provider == "ifood",
            or_(ExternalOrderReference.internal_order_id == check_id,
                ExternalOrderReference.internal_order_id.in_(launch_ids)),
        )
    )
    return next((schedule for (meta,) in query.all() if (schedule := IfoodScheduleWindow.from_metadata(meta))), None)
