from __future__ import annotations

import datetime
import logging
import re
from decimal import Decimal

import httpx

from ...config import settings
from .base import ProviderPayment, ProviderRefund
from .provider_evidence import mercado_pago_evidence


logger = logging.getLogger("koma.online_payments.mercado_pago")


class MercadoPagoError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        retryable: bool = False,
        error_stage: str | None = None,
        provider_code: str | None = None,
        provider_parameter: str | None = None,
        provider_request_id: str | None = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.retryable = retryable
        self.error_stage = error_stage
        self.provider_code = provider_code
        self.provider_parameter = provider_parameter
        self.provider_request_id = provider_request_id


_SAFE_REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._:-]{1,80}\Z")


_PAYMENT_ID_PATTERN = re.compile(r"[0-9]{1,30}\Z")
_REFUND_ID_PATTERN = re.compile(r"[0-9]{1,30}\Z")
_EMAIL_PATTERN = re.compile(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}")
_TOKEN_VALUE_PATTERN = re.compile(
    r"(?i)\b(access_token|refresh_token|client_secret)\s*[:=]\s*[^\s,;]+"
)
_MP_TOKEN_PATTERN = re.compile(r"(?i)\b(?:APP_USR|TEST|PROD)-[A-Za-z0-9_-]{8,}\b")
_SAFE_CAUSE_CODE_PATTERN = re.compile(r"[A-Za-z0-9_.-]{1,32}\Z")


def _parse_datetime(value: object) -> datetime.datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _validated_payment_id(external_payment_id: str) -> int:
    if not _PAYMENT_ID_PATTERN.fullmatch(external_payment_id):
        raise MercadoPagoError("Identificador de pagamento inválido.")
    payment_id = int(external_payment_id, 10)
    if payment_id <= 0:
        raise MercadoPagoError("Identificador de pagamento inválido.")
    return payment_id


def _sanitize_provider_text(value: object) -> str | None:
    if value is None:
        return None
    text = " ".join(str(value).split()).strip()
    if not text:
        return None
    text = _EMAIL_PATTERN.sub("[redacted-email]", text)
    text = _MP_TOKEN_PATTERN.sub("[redacted-token]", text)
    text = _TOKEN_VALUE_PATTERN.sub(r"\1=[redacted]", text)
    return text[:180]


def _safe_request_id(response: httpx.Response) -> str | None:
    candidate = (response.headers.get("x-request-id") or "").strip()
    if candidate and _SAFE_REQUEST_ID_PATTERN.fullmatch(candidate):
        return candidate
    return None


def _provider_error_details(response: httpx.Response, action: str) -> tuple[str, str | None, str | None]:
    provider_message = None
    cause_codes: list[str] = []
    try:
        payload = response.json()
    except Exception:
        payload = None

    if isinstance(payload, dict):
        # Mercado Pago costuma responder com `error=bad_request` e uma
        # `message` muito mais útil. Preferimos a mensagem sem jamais registrar
        # request body, payer, tokens ou o campo `cause.data`.
        provider_message = _sanitize_provider_text(
            payload.get("message") or payload.get("error") or payload.get("code")
        )
        causes = payload.get("cause")
        if isinstance(causes, list):
            for cause in causes[:3]:
                if not isinstance(cause, dict):
                    continue
                raw_code = cause.get("code")
                if raw_code is None:
                    continue
                code = str(raw_code).strip()
                if _SAFE_CAUSE_CODE_PATTERN.fullmatch(code) and code not in cause_codes:
                    cause_codes.append(code)

    suffix = f" ({response.status_code})"
    if provider_message:
        suffix += f": {provider_message}"
    if cause_codes:
        suffix += f" [cause={','.join(cause_codes)}]"
    return f"Mercado Pago recusou {action}{suffix}.", (cause_codes[0] if cause_codes else None), _safe_request_id(response)


def _provider_error_message(response: httpx.Response, action: str) -> str:
    return _provider_error_details(response, action)[0]


def _provider_transport_error(
    action: str,
    exc: httpx.RequestError,
    *,
    error_stage: str | None = None,
) -> MercadoPagoError:
    logger.warning(
        "Mercado Pago indisponível durante %s (%s).",
        action,
        type(exc).__name__,
    )
    return MercadoPagoError(
        f"Mercado Pago ficou indisponível durante {action}.",
        retryable=True,
        error_stage=error_stage,
    )


class MercadoPagoProvider:
    API_URL = "https://api.mercadopago.com"

    def __init__(self, access_token: str):
        if not access_token:
            raise MercadoPagoError("Conta Mercado Pago sem token de acesso.")
        self._client = httpx.Client(
            base_url=self.API_URL,
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=settings.ONLINE_PAYMENT_REQUEST_TIMEOUT_SECONDS,
        )

    def close(self) -> None:
        client = getattr(self, "_client", None)
        if client is not None:
            client.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    @staticmethod
    def _map(payload: dict) -> ProviderPayment:
        transaction = payload.get("point_of_interaction") or {}
        transaction_data = transaction.get("transaction_data") or {}
        return ProviderPayment(
            external_id=str(payload.get("id") or ""),
            status=str(payload.get("status") or "pending"),
            amount=Decimal(str(payload.get("transaction_amount") or "0")),
            external_reference=str(payload.get("external_reference") or ""),
            qr_code=transaction_data.get("qr_code"),
            qr_code_base64=transaction_data.get("qr_code_base64"),
            ticket_url=transaction_data.get("ticket_url"),
            expires_at=_parse_datetime(payload.get("date_of_expiration")),
            evidence=mercado_pago_evidence(payload),
        )

    @staticmethod
    def _map_refund(payload: dict) -> ProviderRefund:
        return ProviderRefund(
            external_id=str(payload.get("id") or ""),
            payment_id=str(payload.get("payment_id") or ""),
            status=str(payload.get("status") or "pending"),
            amount=Decimal(str(payload.get("amount") or "0")),
        )

    def create_pix(
        self,
        *,
        amount: Decimal,
        marketplace_fee: Decimal,
        payer_email: str,
        external_reference: str,
        idempotency_key: str,
        notification_url: str,
        expires_at: datetime.datetime,
    ) -> ProviderPayment:
        if expires_at.tzinfo is None:
            formatted_expiration = expires_at.replace(
                tzinfo=datetime.timezone.utc
            ).isoformat(timespec="milliseconds")
        else:
            formatted_expiration = expires_at.isoformat(timespec="milliseconds")

        body = {
            "transaction_amount": float(amount),
            "description": "Pedido KOMA",
            "payment_method_id": "pix",
            "payer": {"email": payer_email},
            "external_reference": external_reference,
            "notification_url": notification_url,
            "date_of_expiration": formatted_expiration,
        }
        if marketplace_fee > 0:
            body["application_fee"] = float(marketplace_fee)
        try:
            response = self._client.post(
                "/v1/payments",
                headers={"X-Idempotency-Key": idempotency_key},
                json=body,
            )
        except httpx.RequestError as exc:
            raise _provider_transport_error(
                "a criação do Pix",
                exc,
                error_stage="create_uncertain",
            ) from exc
        if response.status_code >= 400:
            message, provider_code, request_id = _provider_error_details(
                response,
                "a criação do Pix",
            )
            logger.warning("%s", message)
            retryable = response.status_code >= 500 or response.status_code in {408, 409, 429}
            refusal = response.status_code in {400, 401, 403, 422}
            raise MercadoPagoError(
                message,
                status_code=response.status_code,
                retryable=retryable,
                error_stage="create_refused" if refusal else "create_uncertain",
                provider_code=provider_code,
                provider_request_id=request_id,
            )
        return self._map(response.json())

    def get_payment(self, external_payment_id: str) -> ProviderPayment:
        payment_id = _validated_payment_id(external_payment_id)
        try:
            response = self._client.get(f"/v1/payments/{payment_id:d}")
        except httpx.RequestError as exc:
            raise _provider_transport_error(
                "a consulta do pagamento",
                exc,
                error_stage="reconcile_failed",
            ) from exc
        if response.status_code >= 400:
            raise MercadoPagoError(
                f"Mercado Pago não confirmou o pagamento ({response.status_code}).",
                status_code=response.status_code,
                retryable=response.status_code >= 500 or response.status_code in {408, 409, 429},
                error_stage="reconcile_failed",
                provider_request_id=_safe_request_id(response),
            )
        return self._map(response.json())

    def cancel_payment(self, external_payment_id: str) -> ProviderPayment:
        payment_id = _validated_payment_id(external_payment_id)
        try:
            response = self._client.put(
                f"/v1/payments/{payment_id:d}",
                json={"status": "cancelled"},
            )
        except httpx.RequestError as exc:
            raise _provider_transport_error("o cancelamento do pagamento", exc) from exc
        if response.status_code >= 400:
            raise MercadoPagoError(
                _provider_error_message(response, "o cancelamento do pagamento"),
                status_code=response.status_code,
                retryable=response.status_code >= 500 or response.status_code in {408, 409, 429},
            )
        return self._map(response.json())

    def refund_payment(
        self,
        external_payment_id: str,
        *,
        amount: Decimal | None,
        idempotency_key: str,
    ) -> ProviderRefund:
        payment_id = _validated_payment_id(external_payment_id)
        key = (idempotency_key or "").strip()
        if not key or len(key) > 64:
            raise MercadoPagoError("Chave de idempotência do reembolso inválida.")
        if amount is not None and Decimal(str(amount)) <= 0:
            raise MercadoPagoError("Valor de reembolso inválido.")

        request_kwargs: dict[str, object] = {
            "headers": {"X-Idempotency-Key": key},
        }
        # Para reembolso total a API do Mercado Pago pede que `amount` seja
        # omitido; enviamos a requisição sem corpo. Parcial leva somente amount.
        if amount is not None:
            request_kwargs["json"] = {"amount": float(Decimal(str(amount)))}
        try:
            response = self._client.post(
                f"/v1/payments/{payment_id:d}/refunds",
                **request_kwargs,
            )
        except httpx.RequestError as exc:
            raise _provider_transport_error("o reembolso", exc) from exc
        if response.status_code >= 400:
            raise MercadoPagoError(
                _provider_error_message(response, "o reembolso"),
                status_code=response.status_code,
                retryable=response.status_code >= 500 or response.status_code in {408, 409, 429},
            )

        refund = self._map_refund(response.json())
        if not _REFUND_ID_PATTERN.fullmatch(refund.external_id):
            raise MercadoPagoError("Mercado Pago retornou um identificador de reembolso inválido.")
        if refund.payment_id and refund.payment_id != str(payment_id):
            raise MercadoPagoError("Mercado Pago retornou um reembolso de outro pagamento.")
        return refund
