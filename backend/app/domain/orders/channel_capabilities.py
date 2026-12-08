"""Capacidades explícitas por canal e modalidade logística no motor universal de pedidos."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Optional

from .errors import OrderValidationError
from .types import OrderChannel


class UnsupportedChannelActionError(OrderValidationError):
    """Ação operacional ou externa indisponível para o canal/modalidade do pedido."""


@dataclass(frozen=True)
class ChannelCapabilities:
    """Declara o que o operador local e o adaptador externo podem executar."""

    channel: str
    supports_local_dispatch: bool = True
    supports_outbound_confirm: bool = False
    supports_outbound_ready: bool = False
    supports_outbound_dispatch: bool = False
    supports_outbound_cancel: bool = False
    requires_external_confirmation: bool = False
    preserves_external_pricing: bool = False
    requires_customer_phone_for_delivery: bool = True

    def to_metadata(self) -> dict[str, bool]:
        return {
            "supports_local_dispatch": self.supports_local_dispatch,
            "supports_outbound_confirm": self.supports_outbound_confirm,
            "supports_outbound_ready": self.supports_outbound_ready,
            "supports_outbound_dispatch": self.supports_outbound_dispatch,
            "supports_outbound_cancel": self.supports_outbound_cancel,
            "requires_external_confirmation": self.requires_external_confirmation,
            "preserves_external_pricing": self.preserves_external_pricing,
            "requires_customer_phone_for_delivery": self.requires_customer_phone_for_delivery,
        }


_OWN_CHANNELS = frozenset({
    OrderChannel.POS.value,
    OrderChannel.WAITER.value,
    OrderChannel.WEB_CARDAPIO.value,
    OrderChannel.QR_MESA.value,
    OrderChannel.KIOSK.value,
})

_CHANNEL_CAPABILITIES_TABLE: dict[str, ChannelCapabilities] = {
    OrderChannel.POS.value: ChannelCapabilities(channel=OrderChannel.POS.value),
    OrderChannel.WAITER.value: ChannelCapabilities(channel=OrderChannel.WAITER.value),
    OrderChannel.WEB_CARDAPIO.value: ChannelCapabilities(channel=OrderChannel.WEB_CARDAPIO.value),
    OrderChannel.QR_MESA.value: ChannelCapabilities(channel=OrderChannel.QR_MESA.value),
    OrderChannel.KIOSK.value: ChannelCapabilities(channel=OrderChannel.KIOSK.value),
    OrderChannel.IFOOD.value: ChannelCapabilities(
        channel=OrderChannel.IFOOD.value,
        supports_local_dispatch=True,
        supports_outbound_confirm=True,
        supports_outbound_ready=True,
        supports_outbound_dispatch=True,
        supports_outbound_cancel=True,
        requires_external_confirmation=True,
        preserves_external_pricing=True,
        requires_customer_phone_for_delivery=True,
    ),
    OrderChannel.WHATSAPP.value: ChannelCapabilities(
        channel=OrderChannel.WHATSAPP.value,
        supports_local_dispatch=True,
        supports_outbound_confirm=True,
        supports_outbound_ready=True,
        supports_outbound_dispatch=True,
        supports_outbound_cancel=False,
        requires_external_confirmation=False,
        preserves_external_pricing=True,
        requires_customer_phone_for_delivery=True,
    ),
}


def resolve_channel_capabilities(
    channel_or_provider: str | OrderChannel,
    *,
    delivered_by: Optional[str] = None,
) -> ChannelCapabilities:
    """Resolve capacidades declarativas sem espalhar condicionais por fornecedor."""
    key = str(
        channel_or_provider.value
        if isinstance(channel_or_provider, OrderChannel)
        else channel_or_provider
    ).strip().lower()

    base = _CHANNEL_CAPABILITIES_TABLE.get(key)
    if base is None:
        if key in _OWN_CHANNELS:
            base = ChannelCapabilities(channel=key)
        else:
            # Qualquer parceiro externo desconhecido entra pelo contrato universal
            # com snapshot preservado e sem assumir despacho/cancelamento outbound.
            base = ChannelCapabilities(
                channel=key or "external",
                supports_local_dispatch=True,
                supports_outbound_confirm=True,
                supports_outbound_ready=True,
                supports_outbound_dispatch=True,
                supports_outbound_cancel=True,
                requires_external_confirmation=True,
                preserves_external_pricing=True,
                requires_customer_phone_for_delivery=True,
            )

    if delivered_by == "marketplace":
        return replace(
            base,
            supports_local_dispatch=False,
            supports_outbound_dispatch=False,
            requires_customer_phone_for_delivery=False,
        )
    if delivered_by == "pickup":
        return replace(
            base,
            supports_local_dispatch=False,
            supports_outbound_dispatch=False,
            requires_customer_phone_for_delivery=False,
        )
    return base
