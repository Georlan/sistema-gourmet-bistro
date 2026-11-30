"""Abstração de provedores financeiros para cobrança SaaS da plataforma KÔMA."""
from __future__ import annotations

import os
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Protocol

from ..config import settings


class SaaSBillingProviderError(RuntimeError):
    def __init__(self, message: str, *, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class NormalizedProviderCustomer:
    provider: str
    customer_id: str
    external_reference: str
    raw: dict[str, Any]


@dataclass(frozen=True)
class NormalizedProviderCharge:
    provider: str
    payment_id: str
    customer_id: str | None
    external_reference: str | None
    status: str
    billing_type: str
    gross_amount: Decimal
    net_amount: Decimal | None
    fee_amount: Decimal | None
    hosted_invoice_url: str | None
    pix_qr_code: str | None
    pix_qr_code_base64: str | None
    expires_at: str | None
    confirmed_at: str | None
    paid_at: str | None
    raw: dict[str, Any]


class SaaSBillingProvider(Protocol):
    provider_name: str

    def verify_webhook_token(self, provided_token: str | None) -> bool: ...

    def get_payment(self, payment_id: str) -> dict[str, Any]: ...

    def find_payment_by_external_reference(self, external_reference: str) -> dict[str, Any] | None: ...


def saas_checkout_cutover_enabled() -> bool:
    """Release control independent from credentials and background reconciliation."""
    return os.getenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "false").strip().lower() == "true"


def resolve_active_saas_provider() -> str:
    """Resolve o provedor SaaS com base na configuração local, sem consultar o gateway."""
    from .saas_asaas import default_saas_asaas_service

    provider = (
        os.getenv("KOMA_SAAS_BILLING_PROVIDER")
        or settings.KOMA_SAAS_BILLING_PROVIDER
    ).strip().lower()
    if not saas_checkout_cutover_enabled():
        return "mercado_pago"
    if provider == "manual_pix":
        return "manual_pix"
    if provider == "asaas" and default_saas_asaas_service.is_configured():
        return "asaas"
    return "unavailable"


def resolve_new_saas_subscription_provider() -> str:
    """Falha de configuração após habilitar Asaas jamais troca o provedor de uma nova assinatura."""
    provider = resolve_active_saas_provider()
    if provider == "unavailable":
        raise SaaSBillingProviderError(
            "Cobrança da assinatura temporariamente indisponível. Tente novamente mais tarde.",
            status_code=503,
        )
    return provider
