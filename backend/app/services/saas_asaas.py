"""Adaptador HTTP oficial para a API v3 do Asaas (cobrança SaaS da empresa KÔMA)."""
from __future__ import annotations

import datetime as dt
import hmac
import logging
import os
import re
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from ..config import settings
from .saas_billing_provider import (
    NormalizedProviderCharge,
    NormalizedProviderCustomer,
    SaaSBillingProviderError,
)

logger = logging.getLogger("koma.saas_asaas")

SAAS_ASAAS_WEBHOOK_PREFIX = "/api/integrations/saas-billing/asaas"
SAAS_ASAAS_WEBHOOK_SUBPATH = "/webhook"
SAAS_ASAAS_WEBHOOK_PATH = "/api/integrations/saas-billing/asaas/webhook"

ASAAS_SANDBOX_BASE_URL = "https://api-sandbox.asaas.com/v3"
ASAAS_PRODUCTION_BASE_URL = "https://api.asaas.com/v3"

_MONEY_QUANTUM = Decimal("0.01")


class SaasAsaasError(SaaSBillingProviderError):
    pass


def _money_or_none(value: object) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        parsed = Decimal(str(value)).quantize(_MONEY_QUANTUM)
    except (InvalidOperation, TypeError, ValueError):
        return None
    return parsed if parsed.is_finite() else None


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _clean_digits(value: str | None) -> str:
    return re.sub(r"\D", "", str(value or ""))


class SaasAsaasService:
    provider_name = "asaas"

    def __init__(
        self,
        *,
        api_key: str | None = None,
        webhook_token: str | None = None,
        asaas_env: str | None = None,
        enabled: bool | None = None,
        transport: httpx.BaseTransport | None = None,
    ):
        self._explicit_api_key = api_key
        self._explicit_webhook_token = webhook_token
        self._explicit_asaas_env = asaas_env
        self._explicit_enabled = enabled
        self._transport = transport

    @property
    def app_environment(self) -> str:
        return (os.getenv("ENVIRONMENT") or getattr(settings, "ENVIRONMENT", "production") or "production").strip().lower()

    @property
    def asaas_env(self) -> str:
        raw = self._explicit_asaas_env if self._explicit_asaas_env is not None else (
            os.getenv("KOMA_SAAS_ASAAS_ENV") or getattr(settings, "KOMA_SAAS_ASAAS_ENV", "sandbox")
        )
        normalized = str(raw or "sandbox").strip().lower()
        return "production" if normalized in {"prod", "production"} else "sandbox"

    @property
    def api_key(self) -> str:
        if self._explicit_api_key is not None:
            return self._explicit_api_key.strip()
        return (os.getenv("KOMA_SAAS_ASAAS_API_KEY") or getattr(settings, "KOMA_SAAS_ASAAS_API_KEY", "") or "").strip()

    @property
    def webhook_token(self) -> str:
        if self._explicit_webhook_token is not None:
            return self._explicit_webhook_token.strip()
        return (
            os.getenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN")
            or getattr(settings, "KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "")
            or ""
        ).strip()

    @property
    def enabled(self) -> bool:
        if self._explicit_enabled is not None:
            return bool(self._explicit_enabled)
        return _env_bool("KOMA_SAAS_ASAAS_ENABLED", bool(getattr(settings, "KOMA_SAAS_ASAAS_ENABLED", False)))

    @property
    def base_url(self) -> str:
        return ASAAS_PRODUCTION_BASE_URL if self.asaas_env == "production" else ASAAS_SANDBOX_BASE_URL

    def is_configured(self) -> bool:
        try:
            self._ensure_ready()
        except SaasAsaasError:
            return False
        return True

    def status_summary(self) -> dict[str, Any]:
        return {
            "provider": self.provider_name,
            "enabled": self.enabled,
            "asaasEnv": self.asaas_env,
            "apiKeyConfigured": bool(self.api_key),
            "webhookTokenConfigured": bool(self.webhook_token),
            "webhookPath": SAAS_ASAAS_WEBHOOK_PATH,
        }

    def _ensure_ready(self) -> None:
        if not self.enabled:
            raise SaasAsaasError("Integração Asaas SaaS desabilitada neste ambiente.", status_code=503)
        if not self.api_key:
            raise SaasAsaasError("Credencial da API Asaas não configurada.", status_code=503)
        if not self.webhook_token:
            raise SaasAsaasError("Token de validação de webhook Asaas não configurado.", status_code=503)
        if self.api_key == self.webhook_token:
            raise SaasAsaasError(
                "O token de webhook Asaas não pode ser igual à API key.",
                status_code=500,
            )
        if self.app_environment == "production":
            if self.asaas_env != "production":
                raise SaasAsaasError(
                    "Asaas Sandbox é estritamente proibido em ambiente de produção.",
                    status_code=500,
                )
            if "$aact_hmlg_" in self.api_key:
                raise SaasAsaasError(
                    "Chave de homologação/sandbox Asaas proibida em produção.",
                    status_code=500,
                )
        elif self.asaas_env == "sandbox" and "$aact_prod_" in self.api_key:
            raise SaasAsaasError(
                "Chave de produção Asaas não pode ser usada com KOMA_SAAS_ASAAS_ENV=sandbox.",
                status_code=500,
            )

    def _client(self) -> httpx.Client:
        kwargs: dict[str, Any] = {
            "base_url": self.base_url,
            "headers": {
                "access_token": self.api_key,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "KOMA-SaaS-Billing/5.0",
            },
            "timeout": 15.0,
        }
        if self._transport is not None:
            kwargs["transport"] = self._transport
        return httpx.Client(**kwargs)

    @staticmethod
    def _extract_error_detail(response: httpx.Response) -> str:
        try:
            body = response.json()
        except ValueError:
            return response.text[:300] or f"HTTP {response.status_code}"
        if isinstance(body, dict):
            errors = body.get("errors")
            if isinstance(errors, list) and errors:
                first = errors[0]
                if isinstance(first, dict):
                    return str(first.get("description") or first.get("code") or response.status_code)
            if body.get("message"):
                return str(body["message"])
        return f"HTTP {response.status_code}"

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        require_ready: bool = True,
    ) -> dict[str, Any]:
        if require_ready:
            self._ensure_ready()
        try:
            with self._client() as client:
                response = client.request(method, path, params=params, json=json_body)
        except httpx.TimeoutException as exc:
            raise SaasAsaasError(
                "Tempo esgotado ao comunicar com o Asaas.",
                status_code=504,
            ) from exc
        except httpx.HTTPError as exc:
            raise SaasAsaasError(
                "Erro de comunicação com o gateway Asaas.",
                status_code=502,
            ) from exc

        if response.status_code >= 400:
            detail = self._extract_error_detail(response)
            raise SaasAsaasError(
                f"Asaas rejeitou a operação ({response.status_code}): {detail}",
                status_code=response.status_code,
            )
        try:
            data = response.json()
        except ValueError as exc:
            raise SaasAsaasError("Resposta inválida do Asaas.", status_code=502) from exc
        if not isinstance(data, dict):
            raise SaasAsaasError("Formato de resposta inesperado do Asaas.", status_code=502)
        return data

    def verify_webhook_token(self, provided_token: str | None) -> bool:
        expected = self.webhook_token
        clean = (provided_token or "").strip()
        if not expected or not clean:
            return False
        return hmac.compare_digest(clean, expected)

    def find_customer_by_external_reference(self, external_reference: str) -> dict[str, Any] | None:
        data = self._request("GET", "/customers", params={"externalReference": external_reference, "limit": 5})
        items = data.get("data") or []
        for item in items:
            if isinstance(item, dict) and str(item.get("externalReference") or "") == external_reference:
                return item
        return None

    def get_customer(self, customer_id: str) -> dict[str, Any]:
        clean_id = (customer_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador do cliente Asaas inválido.", status_code=400)
        return self._request("GET", f"/customers/{clean_id}")

    def ensure_customer(
        self,
        *,
        tenant_id: int,
        name: str,
        cpf_cnpj: str,
        email: str,
        mobile_phone: str | None = None,
    ) -> NormalizedProviderCustomer:
        external_reference = f"KOMA-TENANT-{int(tenant_id)}"
        existing = self.find_customer_by_external_reference(external_reference)
        if existing and existing.get("id"):
            return NormalizedProviderCustomer(
                provider=self.provider_name,
                customer_id=str(existing["id"]),
                external_reference=external_reference,
                raw=existing,
            )

        clean_doc = _clean_digits(cpf_cnpj)
        if len(clean_doc) not in {11, 14}:
            raise SaasAsaasError(
                "CPF ou CNPJ válido é obrigatório para cadastrar cliente no Asaas.",
                status_code=422,
            )
        clean_email = (email or "").strip().lower()
        if not clean_email or "@" not in clean_email:
            raise SaasAsaasError("E-mail válido do administrador é obrigatório no Asaas.", status_code=422)

        raw_disable_notifications = os.getenv("KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS")
        disable_notifications = (
            raw_disable_notifications.strip().lower() != "false"
            if raw_disable_notifications is not None
            else bool(getattr(settings, "KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS", True))
        )

        payload: dict[str, Any] = {
            "name": (name or f"Restaurante {tenant_id}").strip()[:120],
            "cpfCnpj": clean_doc,
            "email": clean_email,
            "externalReference": external_reference,
            # Desabilitar notificações nativas pagas do Asaas por padrão em sandbox e produção (R$ 0,99/SMS+E-mail).
            "notificationDisabled": True if self.asaas_env == "sandbox" else disable_notifications,
        }
        clean_phone = _clean_digits(mobile_phone)
        if len(clean_phone) in {10, 11}:
            payload["mobilePhone"] = clean_phone

        created = self._request("POST", "/customers", json_body=payload)
        customer_id = str(created.get("id") or "").strip()
        if not customer_id:
            raise SaasAsaasError("Asaas não retornou o identificador do cliente.", status_code=502)
        return NormalizedProviderCustomer(
            provider=self.provider_name,
            customer_id=customer_id,
            external_reference=external_reference,
            raw=created,
        )

    def find_payment_by_external_reference(self, external_reference: str) -> dict[str, Any] | None:
        data = self._request("GET", "/payments", params={"externalReference": external_reference, "limit": 10})
        items = data.get("data") or []
        candidates = [
            item
            for item in items
            if isinstance(item, dict) and str(item.get("externalReference") or "") == external_reference
        ]
        if not candidates:
            return None
        for priority_status in ("RECEIVED", "CONFIRMED", "PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS"):
            for item in candidates:
                if str(item.get("status") or "").upper() == priority_status:
                    return item
        return candidates[0]

    def create_payment(
        self,
        *,
        customer_id: str,
        value: Decimal,
        due_date: dt.date,
        description: str,
        external_reference: str,
        billing_type: str = "PIX",
    ) -> dict[str, Any]:
        clean_type = (billing_type or "PIX").strip().upper()
        if clean_type not in {"PIX", "BOLETO", "CREDIT_CARD", "UNDEFINED"}:
            raise SaasAsaasError(f"Tipo de cobrança Asaas não suportado: {clean_type}", status_code=422)
        amount = Decimal(str(value)).quantize(_MONEY_QUANTUM)
        if amount <= 0:
            raise SaasAsaasError("O valor da cobrança Asaas deve ser positivo.", status_code=422)

        payload = {
            "customer": customer_id,
            "billingType": clean_type,
            "value": float(amount),
            "dueDate": due_date.isoformat(),
            "description": description[:255],
            "externalReference": external_reference[:128],
            "postalService": False,
        }
        payment = self._request("POST", "/payments", json_body=payload)
        if not payment.get("id"):
            raise SaasAsaasError("Asaas não retornou o ID da cobrança.", status_code=502)
        if str(payment.get("externalReference") or "") != external_reference:
            raise SaasAsaasError("Referência externa retornada pelo Asaas diverge da enviada.", status_code=502)
        return payment

    def get_payment(self, payment_id: str) -> dict[str, Any]:
        clean_id = (payment_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da cobrança Asaas inválido.", status_code=400)
        return self._request("GET", f"/payments/{clean_id}")

    def get_pix_qr_code(self, payment_id: str) -> dict[str, Any]:
        clean_id = (payment_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da cobrança Asaas inválido.", status_code=400)
        return self._request("GET", f"/payments/{clean_id}/pixQrCode")

    def cancel_payment(self, payment_id: str) -> dict[str, Any]:
        clean_id = (payment_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da cobrança Asaas inválido.", status_code=400)
        return self._request("DELETE", f"/payments/{clean_id}")

    def update_payment(
        self,
        payment_id: str,
        *,
        due_date: dt.date | None = None,
        value: Decimal | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        clean_id = (payment_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da cobrança Asaas inválido.", status_code=400)
        payload: dict[str, Any] = {}
        if due_date is not None:
            payload["dueDate"] = due_date.isoformat()
        if value is not None:
            amount = Decimal(str(value)).quantize(_MONEY_QUANTUM)
            if amount <= 0:
                raise SaasAsaasError("O valor da cobrança Asaas deve ser positivo.", status_code=422)
            payload["value"] = float(amount)
        if description is not None:
            clean_desc = description.strip()
            if clean_desc:
                payload["description"] = clean_desc[:255]
        if not payload:
            raise SaasAsaasError("Nenhuma alteração informada para a cobrança Asaas.", status_code=400)
        return self._request("PUT", f"/payments/{clean_id}", json_body=payload)

    def refund_payment(
        self,
        payment_id: str,
        *,
        value: Decimal | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        clean_id = (payment_id or "").strip()
        payload: dict[str, Any] = {}
        if value is not None:
            payload["value"] = float(Decimal(str(value)).quantize(_MONEY_QUANTUM))
        if description:
            payload["description"] = description[:255]
        return self._request("POST", f"/payments/{clean_id}/refund", json_body=payload)

    def confirm_sandbox_payment(self, payment_id: str) -> dict[str, Any]:
        if self.asaas_env != "sandbox":
            raise SaasAsaasError(
                "Simulação de confirmação só é permitida no ambiente Sandbox Asaas.",
                status_code=403,
            )
        clean_id = (payment_id or "").strip()
        return self._request("POST", f"/sandbox/payment/{clean_id}/confirm", json_body={})

    def create_subscription(
        self,
        *,
        customer_id: str,
        value: Decimal,
        next_due_date: dt.date,
        cycle: str,
        description: str,
        external_reference: str,
        billing_type: str = "UNDEFINED",
        pix_automatic_authorization_mode: str | None = None,
    ) -> dict[str, Any]:
        """Cria assinatura Asaas (/v3/subscriptions) para fluxo recorrente autorizado."""
        clean_cycle = "YEARLY" if str(cycle).strip().lower() in {"annual", "anual", "yearly"} else "MONTHLY"
        payload: dict[str, Any] = {
            "customer": customer_id,
            "billingType": (billing_type or "UNDEFINED").strip().upper(),
            "value": float(Decimal(str(value)).quantize(_MONEY_QUANTUM)),
            "nextDueDate": next_due_date.isoformat(),
            "cycle": clean_cycle,
            "description": description[:255],
            "externalReference": external_reference[:128],
        }
        if pix_automatic_authorization_mode:
            payload["pixAutomaticAuthorizationMode"] = pix_automatic_authorization_mode
        return self._request("POST", "/subscriptions", json_body=payload)

    def cancel_subscription(self, subscription_id: str) -> dict[str, Any]:
        clean_id = (subscription_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da assinatura Asaas inválido.", status_code=400)
        return self._request("DELETE", f"/subscriptions/{clean_id}")

    def get_subscription(self, subscription_id: str) -> dict[str, Any]:
        clean_id = (subscription_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da assinatura Asaas inválido.", status_code=400)
        return self._request("GET", f"/subscriptions/{clean_id}")

    def find_subscriptions(
        self,
        *,
        customer_id: str | None = None,
        external_reference: str | None = None,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"limit": max(1, min(int(limit), 50))}
        if customer_id:
            params["customer"] = customer_id.strip()
        if external_reference:
            params["externalReference"] = external_reference.strip()
        data = self._request("GET", "/subscriptions", params=params)
        items = data.get("data") or []
        return [item for item in items if isinstance(item, dict) and item.get("id")]

    def list_subscription_payments(self, subscription_id: str, *, limit: int = 10) -> list[dict[str, Any]]:
        clean_id = (subscription_id or "").strip()
        if not clean_id:
            raise SaasAsaasError("Identificador da assinatura Asaas inválido.", status_code=400)
        data = self._request("GET", f"/subscriptions/{clean_id}/payments", params={"limit": max(1, min(int(limit), 50))})
        items = data.get("data") or []
        return [item for item in items if isinstance(item, dict) and item.get("id")]

    def list_payments(
        self,
        *,
        due_date_ge: dt.date | None = None,
        due_date_le: dt.date | None = None,
        date_created_ge: dt.date | None = None,
        date_created_le: dt.date | None = None,
        status: str | None = None,
        limit: int = 100,
        max_pages: int = 10,
    ) -> list[dict[str, Any]]:
        """Lista cobranças no Asaas (/v3/payments) com paginação limitada para conciliação."""
        page_size = max(1, min(int(limit), 100))
        pages = max(1, min(int(max_pages), 20))
        collected: list[dict[str, Any]] = []
        offset = 0
        for _ in range(pages):
            params: dict[str, Any] = {"limit": page_size, "offset": offset}
            if due_date_ge is not None:
                params["dueDate[ge]"] = due_date_ge.isoformat()
            if due_date_le is not None:
                params["dueDate[le]"] = due_date_le.isoformat()
            if date_created_ge is not None:
                params["dateCreated[ge]"] = date_created_ge.isoformat()
            if date_created_le is not None:
                params["dateCreated[le]"] = date_created_le.isoformat()
            if status:
                params["status"] = status.strip().upper()
            data = self._request("GET", "/payments", params=params)
            items = [item for item in (data.get("data") or []) if isinstance(item, dict) and item.get("id")]
            collected.extend(items)
            has_more = bool(data.get("hasMore"))
            if not has_more or len(items) < page_size:
                break
            offset += page_size
        return collected

    def normalize_payment(
        self,
        payment: dict[str, Any],
        *,
        pix_qr: dict[str, Any] | None = None,
    ) -> NormalizedProviderCharge:
        gross = _money_or_none(payment.get("value")) or Decimal("0.00")
        net = _money_or_none(payment.get("netValue"))
        fee = (
            max(Decimal("0.00"), (gross - net).quantize(_MONEY_QUANTUM))
            if net is not None
            else None
        )
        qr_payload = None
        qr_base64 = None
        expires_at = None
        if isinstance(pix_qr, dict):
            qr_payload = pix_qr.get("payload")
            qr_base64 = pix_qr.get("encodedImage")
            expires_at = pix_qr.get("expirationDate")

        return NormalizedProviderCharge(
            provider=self.provider_name,
            payment_id=str(payment.get("id") or ""),
            customer_id=str(payment.get("customer") or "") or None,
            external_reference=str(payment.get("externalReference") or "") or None,
            status=str(payment.get("status") or "PENDING").upper(),
            billing_type=str(payment.get("billingType") or "PIX").upper(),
            gross_amount=gross,
            net_amount=net,
            fee_amount=fee,
            hosted_invoice_url=str(payment.get("invoiceUrl") or "") or None,
            pix_qr_code=str(qr_payload) if qr_payload else None,
            pix_qr_code_base64=str(qr_base64) if qr_base64 else None,
            expires_at=str(expires_at) if expires_at else None,
            confirmed_at=str(payment.get("confirmedDate") or "") or None,
            paid_at=str(payment.get("paymentDate") or payment.get("clientPaymentDate") or "") or None,
            raw=payment,
        )


default_saas_asaas_service = SaasAsaasService()
