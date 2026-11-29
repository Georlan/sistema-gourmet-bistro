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


def resolve_active_saas_provider() -> str:
    """Resolve o provedor SaaS padrão ativo sem afetar pagamentos dos restaurantes."""
    provider = (
        os.getenv("KOMA_SAAS_BILLING_PROVIDER")
        or getattr(settings, "KOMA_SAAS_BILLING_PROVIDER", "asaas")
        or "asaas"
    ).strip().lower()
    raw_enabled = os.getenv("KOMA_SAAS_ASAAS_ENABLED")
    if raw_enabled is None:
        asaas_enabled = bool(getattr(settings, "KOMA_SAAS_ASAAS_ENABLED", False))
    else:
        asaas_enabled = raw_enabled.strip().lower() in {"1", "true", "yes", "on"}

    if provider == "asaas" and asaas_enabled:
        return "asaas"
    # Mercado Pago is a historical provider, never a fallback for new SaaS charges.
    return "manual_pix"


def resolve_new_saas_subscription_provider() -> str:
    """Resolve o provedor permitido para NOVAS assinaturas SaaS (nunca Mercado Pago)."""
    return "asaas" if resolve_active_saas_provider() == "asaas" else "manual_pix"
