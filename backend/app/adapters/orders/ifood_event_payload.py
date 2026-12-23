"""Envelopes iFood Events v1.0 para pedidos e presença via webhook."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
import re


# A referência externa canônica aceita identificadores com até 128 caracteres.
_IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
_MAX_PRESENCE_MERCHANTS = 1_000


class IfoodEventPayloadError(ValueError):
    """Payload inválido, com diagnóstico que não revela o conteúdo recebido."""

    def __init__(self, field: str) -> None:
        self.field = field
        super().__init__(f"Campo inválido no evento iFood: {field}.")


@dataclass(frozen=True)
class IfoodOrderEvent:
    event_id: str
    merchant_id: str
    order_id: str
    code: str
    full_code: str
    created_at: datetime
    category: str | None
    sales_channel: str | None


@dataclass(frozen=True)
class IfoodPresenceEvent:
    event_id: str
    # None indica presença global. Uma tupla vazia indica consulta sem lojas.
    merchant_ids: tuple[str, ...] | None = None


def _identifier(value: object, field: str) -> str:
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise IfoodEventPayloadError(field)
    return value


def _optional_identifier(payload: Mapping[str, object], field: str) -> str | None:
    value = payload.get(field)
    if value is None:
        return None
    return _identifier(value, field)


def _created_at(value: object) -> datetime:
    if not isinstance(value, str) or len(value) > 64 or "T" not in value:
        raise IfoodEventPayloadError("createdAt")
    try:
        timestamp = datetime.fromisoformat(value)
        if timestamp.tzinfo is None:
            raise ValueError
        return timestamp.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise IfoodEventPayloadError("createdAt") from None


def _presence_event(
    payload: Mapping[str, object], event_id: str
) -> IfoodPresenceEvent:
    if "orderId" in payload or "merchantId" in payload:
        raise IfoodEventPayloadError("KEEPALIVE")
    if "merchantIds" not in payload:
        return IfoodPresenceEvent(event_id)
    merchants = payload["merchantIds"]
    if not isinstance(merchants, list) or len(merchants) > _MAX_PRESENCE_MERCHANTS:
        raise IfoodEventPayloadError("merchantIds")
    return IfoodPresenceEvent(
        event_id,
        tuple(_identifier(merchant, "merchantIds") for merchant in merchants),
    )


def parse_ifood_event(payload: object) -> IfoodOrderEvent | IfoodPresenceEvent:
    """Lê um evento após autenticação da origem no transporte.

    Preserva códigos novos para classificação no processamento. Metadados
    específicos de uma ação exigem validação e seleção de campos própria.
    """
    if not isinstance(payload, Mapping):
        raise IfoodEventPayloadError("body")
    event_id = _identifier(payload.get("id"), "id")
    code = _identifier(payload.get("code"), "code")
    full_code = _identifier(payload.get("fullCode"), "fullCode")
    if "KEEPALIVE" in (code, full_code):
        if code != full_code:
            raise IfoodEventPayloadError("KEEPALIVE")
        return _presence_event(payload, event_id)
    if "merchantIds" in payload:
        raise IfoodEventPayloadError("merchantIds")
    return IfoodOrderEvent(
        event_id=event_id,
        merchant_id=_identifier(payload.get("merchantId"), "merchantId"),
        order_id=_identifier(payload.get("orderId"), "orderId"),
        code=code,
        full_code=full_code,
        created_at=_created_at(payload.get("createdAt")),
        category=_optional_identifier(payload, "category"),
        sales_channel=_optional_identifier(payload, "salesChannel"),
    )
