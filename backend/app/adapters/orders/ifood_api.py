"""HTTP boundary for a centralized iFood application."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from hashlib import sha256
import json
import logging
import re
from threading import Lock
from time import monotonic
from typing import Any
from uuid import UUID

import httpx

from .ifood_event_payload import IfoodOrderEvent


_BASE_URL = "https://merchant-api.ifood.com.br"
_TIMEOUT = httpx.Timeout(5, connect=2)
_LOG = logging.getLogger(__name__)
_CATALOG_ERROR_LIMIT = 16_384
# Only fixed, non-user-controlled schema vocabulary is safe for service logs.
_CATALOG_FIELDS = frozenset({
    "item", "id", "type", "categoryId", "status", "price", "value",
    "originalValue", "externalCode", "products", "productId", "name",
    "description", "imagePath", "optionGroups", "options", "optionGroupId",
    "optionId", "min", "max", "catalogContext", "contextModifiers",
    "availability", "shifts", "sequence", "additionalPrice", "template",
})
_GENERIC_VALIDATION_CODES = frozenset({
    "VALIDATION_ERROR", "INVALID_REQUEST", "BAD_REQUEST", "INVALID_FIELD",
    "MISSING_REQUIRED_FIELD", "INVALID_ARGUMENT", "UNPROCESSABLE_ENTITY",
    "INVALID_VALUE", "REQUIRED_FIELD", "NOT_FOUND", "CONFLICT",
})


def _safe_catalog_field(value: object) -> str | None:
    if not isinstance(value, str) or len(value) > 160:
        return None
    # Array indexes are not useful for identifying a schema-level issue.
    path = re.sub(r"\[\d{1,5}\]", "", value)
    fields = path.split(".")
    if 1 <= len(fields) <= 8 and all(field in _CATALOG_FIELDS for field in fields):
        return ".".join(fields)
    return None


def _catalog_rejection_evidence(response: httpx.Response) -> dict[str, Any]:
    """Correlation metadata only; never persist response text, submitted JSON or auth."""
    body = response.content
    prefix = body[:_CATALOG_ERROR_LIMIT]
    diagnostic: dict[str, Any] = {
        "status": response.status_code,
        "body_bytes": len(body),
        "body_prefix_sha256": sha256(prefix).hexdigest(),
        "body_truncated": len(body) > len(prefix),
    }
    for header in ("X-Request-ID", "X-Correlation-ID", "X-Trace-ID"):
        value = response.headers.get(header, "")
        if len(value) == 36:
            try:
                diagnostic["request_id"] = str(UUID(value))
                break
            except ValueError:
                pass
    if len(body) > len(prefix):
        return diagnostic
    try:
        parsed = json.loads(prefix)
    except (ValueError, RecursionError):
        return diagnostic
    # Providers differ in error shape. Inspect only bounded conventional
    # envelopes, allowlisted codes and schema field paths; no arbitrary keys.
    envelopes = [(parsed, 0)] if isinstance(parsed, dict) else []
    codes: set[str] = set()
    fields: set[str] = set()
    # Bounded depth and node count even for hostile or malformed upstream JSON.
    visited = 0
    while envelopes and visited < 32:
        row, depth = envelopes.pop(0)
        visited += 1
        if not isinstance(row, dict):
            continue
        if depth < 3:
            for key in ("error", "errors", "details", "violations"):
                nested = row.get(key)
                if isinstance(nested, dict):
                    envelopes.append((nested, depth + 1))
                elif isinstance(nested, list):
                    envelopes.extend((item, depth + 1) for item in nested[:16])
        # Food Catalog homologation mentions error_code; providers also use
        # code/errorCode. Only the fixed vocabulary is ever emitted, regardless
        # of spelling or nested envelope. Never log the untrusted raw value.
        for key in ("code", "error_code", "errorCode"):
            code = row.get(key)
            if isinstance(code, str) and code in _GENERIC_VALIDATION_CODES:
                codes.add(code)
        for key in ("field", "path", "property"):
            field_path = _safe_catalog_field(row.get(key))
            if field_path:
                fields.add(field_path)
    diagnostic["codes"] = sorted(codes)
    diagnostic["fields"] = sorted(fields)
    return diagnostic



class IfoodAPIError(RuntimeError):
    """Diagnostic information safe to expose to server-side support."""

    def __init__(
        self, operation: str, reason: str, *, status: int | None = None,
        retry_after: str | None = None,
    ) -> None:
        self.operation = operation
        self.reason = reason
        self.status = status
        self.retry_after = retry_after
        super().__init__(f"iFood {operation}: {reason}")


@dataclass(frozen=True)
class IfoodApplicationCredentials:
    client_id: str = field(repr=False)
    client_secret: str = field(repr=False)

    def __post_init__(self) -> None:
        if not self.client_id.strip() or not self.client_secret.strip():
            raise ValueError("Credenciais da aplicação iFood incompletas.")


@dataclass(frozen=True)
class _Token:
    value: str = field(repr=False)
    expires_at: float


class IfoodAPI:
    """Share an instance per iFood application within a worker process.

    Call this boundary before opening a database transaction or after committing it.
    The caller owns the HTTP client and its lifetime.
    """

    def __init__(
        self, client: httpx.Client, credentials: IfoodApplicationCredentials,
        *, clock: Callable[[], float] = monotonic,
        before_request: Callable[[], None] | None = None,
        on_access_denied: Callable[[int], None] | None = None,
    ) -> None:
        self._before_request = before_request
        self._on_access_denied = on_access_denied
        self._client = client
        self._credentials = credentials
        self._clock = clock
        self._token: _Token | None = None
        self._token_lock = Lock()
        self._last_merchant_details: dict[str, Any] | None = None

    def close(self) -> None:
        self._client.close()

    def validate_credentials(self) -> None:
        """Validate the OAuth response without returning or logging a token."""
        self._access_token()

    def list_merchants(self, *, page: int = 1, size: int = 100) -> list[dict[str, Any]]:
        """List authorized merchants with pagination (GET /merchant/v1.0/merchants)."""
        if not isinstance(page, int) or isinstance(page, bool) or page < 1:
            raise ValueError("Página de listagem iFood inválida.")
        if not isinstance(size, int) or isinstance(size, bool) or not 1 <= size <= 100:
            raise ValueError("Tamanho de página iFood inválido (1 a 100).")
        response = self._get_response(
            "/merchant/v1.0/merchants",
            "merchants",
            params={"page": page, "size": size},
        )
        payload = self._json(response, "merchants")
        if not isinstance(payload, list) or not all(isinstance(row, dict) for row in payload):
            raise IfoodAPIError("merchants", "invalid_response")
        return payload

    def get_merchant_details(self, merchant_id: UUID) -> dict[str, Any]:
        """Read full merchant details and verify that this application can access the intended merchant."""
        if not isinstance(merchant_id, UUID):
            raise ValueError("Identificador de loja iFood inválido.")
        payload = self._get(f"/merchant/v1.0/merchants/{merchant_id}", "merchant")
        actual_id = self._response_id(payload.get("id"), "merchant")
        if actual_id != merchant_id:
            raise IfoodAPIError("merchant", "merchant_mismatch")
        self._last_merchant_details = payload
        return payload

    def get_merchant(self, merchant_id: UUID) -> UUID:
        """Verify that this application can access the intended merchant."""
        self.get_merchant_details(merchant_id)
        return merchant_id

    def get_order(self, order_id: UUID, *, merchant_id: UUID) -> dict[str, Any]:
        """Read details only for the merchant and order expected by the caller."""
        if not isinstance(order_id, UUID) or not isinstance(merchant_id, UUID):
            raise ValueError("Identificador de pedido ou loja iFood inválido.")
        payload = self._get(f"/order/v1.0/orders/{order_id}", "order")
        if self._response_id(payload.get("id"), "order") != order_id:
            raise IfoodAPIError("order", "order_mismatch")
        merchant = payload.get("merchant")
        if not isinstance(merchant, dict):
            raise IfoodAPIError("order", "invalid_response")
        if self._response_id(merchant.get("id"), "order") != merchant_id:
            raise IfoodAPIError("order", "merchant_mismatch")
        return payload

    def poll_events(self, merchant_ids: Sequence[UUID], *, signal_presence: bool = False) -> list[object]:
        """Read the raw event batch so the consumer can validate each entry."""
        if not 1 <= len(merchant_ids) <= 100 or not all(isinstance(mid, UUID) for mid in merchant_ids):
            raise ValueError("O polling iFood requer entre 1 e 100 lojas autorizadas.")
        if signal_presence and len(merchant_ids) != 1:
            raise ValueError("Sinalizar presença requer exatamente uma loja autorizada.")
        response = self._get_response(
            "/events/v1.0/events:polling", "polling",
            headers={"x-polling-merchants": ",".join(map(str, dict.fromkeys(merchant_ids)))},
            params=None if signal_presence else {"excludeHeartbeat": "true"},
        )
        if response.status_code == 204:
            return []
        payload = self._json(response, "polling")
        if not isinstance(payload, list):
            raise IfoodAPIError("polling", "invalid_response")
        return payload

    def acknowledge_events(self, persisted_events: Sequence[IfoodOrderEvent]) -> None:
        """Send receipt only after the caller commits the corresponding inbox rows."""
        if not persisted_events:
            return
        ids = dict.fromkeys(event.event_id for event in persisted_events)
        if len(ids) > 2000:
            raise ValueError("O acknowledgment iFood aceita até 2.000 eventos por lote.")
        self._post(
            "/events/v1.0/events/acknowledgment",
            "acknowledgment",
            json=[{"id": event_id} for event_id in ids],
            expected_status=(200, 202),
        )

    def confirm_order(self, order_id: UUID) -> None:
        """Confirma pedido no iFood (POST /order/v1.0/orders/{id}/confirm -> 202)."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        self._post(f"/order/v1.0/orders/{order_id}/confirm", "confirm", expected_status=202)

    def start_preparation(self, order_id: UUID) -> None:
        """Sinaliza início de preparo no iFood (POST /order/v1.0/orders/{id}/startPreparation -> 202)."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        self._post(f"/order/v1.0/orders/{order_id}/startPreparation", "start_preparation", expected_status=202)

    def ready_to_pickup(self, order_id: UUID) -> None:
        """Sinaliza pedido pronto para retirada/coleta (POST /order/v1.0/orders/{id}/readyToPickup -> 202)."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        self._post(f"/order/v1.0/orders/{order_id}/readyToPickup", "ready_to_pickup", expected_status=202)

    def dispatch_order(self, order_id: UUID) -> None:
        """Sinaliza saída para entrega própria (POST /order/v1.0/orders/{id}/dispatch -> 202)."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        self._post(
            f"/order/v1.0/orders/{order_id}/dispatch",
            "dispatch",
            json={"deliveredBy": "MERCHANT"},
            expected_status=202,
        )

    def get_cancellation_reasons(self, order_id: UUID) -> list[dict[str, Any]]:
        """Consulta códigos de cancelamento autorizados pelo iFood para o pedido."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        payload = self._json(
            self._get_response(f"/order/v1.0/orders/{order_id}/cancellationReasons", "cancellation_reasons"),
            "cancellation_reasons",
        )
        if isinstance(payload, dict):
            payload = payload.get("reasons")
        if not isinstance(payload, list):
            raise IfoodAPIError("cancellation_reasons", "invalid_response")
        return [entry for entry in payload if isinstance(entry, dict)]

    def request_cancellation(self, order_id: UUID, *, cancellation_code: str, reason: str | None = None) -> None:
        """Solicita cancelamento no iFood (POST /order/v1.0/orders/{id}/requestCancellation -> 202)."""
        if not isinstance(order_id, UUID):
            raise ValueError("Identificador de pedido iFood inválido.")
        if not cancellation_code.strip():
            raise ValueError("O código de cancelamento iFood é obrigatório.")
        self._post(
            f"/order/v1.0/orders/{order_id}/requestCancellation",
            "request_cancellation",
            json={"cancellationCode": cancellation_code.strip(), "reason": (reason or cancellation_code).strip()},
            expected_status=202,
        )

    @staticmethod
    def _response_id(value: object, operation: str) -> UUID:
        if isinstance(value, str):
            try:
                return UUID(value)
            except ValueError:
                pass
        raise IfoodAPIError(operation, "invalid_response")

    def _get(self, path: str, operation: str) -> dict[str, Any]:
        return self._json_object(self._get_response(path, operation), operation)

    def _get_response(
        self, path: str, operation: str, *, headers: dict[str, str] | None = None, **kwargs: Any,
    ) -> httpx.Response:
        return self._authorized_request("GET", path, operation, headers=headers, **kwargs)

    def _post(
        self, path: str, operation: str, *, json: Any = None, expected_status: int | tuple[int, ...] = 202,
    ) -> httpx.Response:
        kwargs = {"json": json} if json is not None else {}
        response = self._authorized_request("POST", path, operation, **kwargs)
        self._require_status(response, operation, expected=expected_status)
        return response

    def _put(
        self, path: str, operation: str, *, json: Any = None, expected_status: int | tuple[int, ...] = (200, 201, 202),
    ) -> httpx.Response:
        kwargs = {"json": json} if json is not None else {}
        response = self._authorized_request("PUT", path, operation, **kwargs)
        self._require_status(response, operation, expected=expected_status)
        return response

    def _patch(
        self, path: str, operation: str, *, json: Any = None, expected_status: int | tuple[int, ...] = (200, 202, 204),
    ) -> httpx.Response:
        kwargs = {"json": json} if json is not None else {}
        response = self._authorized_request("PATCH", path, operation, **kwargs)
        self._require_status(response, operation, expected=expected_status)
        return response

    def execute_catalog_write(self, spec: dict[str, Any], operation: str = "catalog_write") -> Any:
        """Executa uma mutação de catálogo já validada pela camada pura (POST/PUT/PATCH)."""
        method = str(spec.get("method", "")).upper()
        path = str(spec.get("path", ""))
        if method not in {"POST", "PUT", "PATCH"} or not path.startswith("/catalog/v2.0/merchants/"):
            raise ValueError("Requisição de catálogo inválida.")
        expected = (200, 202, 204) if method == "PATCH" else (200, 201, 202)
        response = self.execute_catalog_write_response(spec, operation)
        self._require_status(response, operation, expected=expected)
        if response.status_code == 204 or not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            return None

    def execute_catalog_write_response(self, spec: dict[str, Any], operation: str = "catalog_write") -> httpx.Response:
        """Trusted receipt port: preserve actual status, no automatic write retry."""
        method = str(spec.get("method", "")).upper()
        path = str(spec.get("path", ""))
        if method not in {"POST", "PUT", "PATCH"} or not path.startswith("/catalog/v2.0/merchants/"):
            raise ValueError("Requisição de catálogo inválida.")
        response = self._authorized_request(method, path, operation, json=spec.get("json"), retry_unauthorized=False)
        if response.status_code in (400, 422):
            # Preserve support correlation even when a later layer converts
            # a rejected write/readback into a generic "unconfirmed" outcome.
            _LOG.warning("ifood_catalog_rejection %s", _catalog_rejection_evidence(response))
        return response

    def _authorized_request(
        self, method: str, path: str, operation: str, *, headers: dict[str, str] | None = None,
        retry_unauthorized: bool = True, **kwargs: Any,
    ) -> httpx.Response:
        for attempt in range(2):
            token = self._access_token()
            response = self._request(
                method, path, operation, headers={**(headers or {}), **self._bearer(token)}, **kwargs,
            )
            if response.status_code not in (401, 403):
                return response
            with self._token_lock:
                if self._token is token:
                    self._token = None
            if response.status_code == 403 or attempt or not retry_unauthorized:
                if self._on_access_denied:
                    self._on_access_denied(response.status_code)
                return response
        raise AssertionError("unreachable")

    @staticmethod
    def _bearer(token: _Token) -> dict[str, str]:
        return {"Authorization": f"Bearer {token.value}"}

    def _access_token(self) -> _Token:
        with self._token_lock:
            now = self._clock()
            if self._token is not None and now < self._token.expires_at:
                return self._token
            response = self._request(
                "POST", "/authentication/v1.0/oauth/token", "authentication",
                data={
                    "grantType": "client_credentials",
                    "clientId": self._credentials.client_id,
                    "clientSecret": self._credentials.client_secret,
                },
            )
            if response.status_code in (401, 403) and self._on_access_denied:
                self._on_access_denied(response.status_code)
            payload = self._json_object(response, "authentication")
            value = payload.get("accessToken")
            ttl = payload.get("expiresIn")
            token_type = payload.get("type")
            if (
                not isinstance(value, str) or not 0 < len(value) <= 8000
                or not all(33 <= ord(char) <= 126 for char in value)
                or type(ttl) is not int or not 0 < ttl <= 2**31 - 1
                or not isinstance(token_type, str) or token_type.casefold() != "bearer"
            ):
                raise IfoodAPIError("authentication", "invalid_response")
            self._token = _Token(value, now + ttl)
            return self._token

    def _request(
        self, method: str, path: str, operation: str, **kwargs: Any,
    ) -> httpx.Response:
        if self._before_request:
            self._before_request()
        try:
            return self._client.request(
                method, _BASE_URL + path, timeout=_TIMEOUT, follow_redirects=False, **kwargs,
            )
        except httpx.TimeoutException:
            reason = "timeout"
        except httpx.RequestError:
            reason = "transport_error"
        raise IfoodAPIError(operation, reason)

    @staticmethod
    def _require_status(response: httpx.Response, operation: str, *, expected: int | tuple[int, ...]) -> None:
        status = response.status_code
        if status not in (expected if isinstance(expected, tuple) else (expected,)):
            reason = {
                400: "bad_request",
                401: "unauthorized",
                403: "forbidden",
                404: "not_found",
                409: "conflict",
                429: "rate_limited",
            }.get(status, "upstream_error")
            retry_after = response.headers.get("Retry-After", "")
            raise IfoodAPIError(
                operation, reason, status=status,
                retry_after=retry_after if retry_after.isascii() and retry_after.isdecimal()
                and len(retry_after) <= 9 else None,
            )
    @classmethod
    def _json(cls, response: httpx.Response, operation: str) -> Any:
        cls._require_status(response, operation, expected=200)
        try:
            return response.json()
        except ValueError:
            raise IfoodAPIError(operation, "invalid_response") from None

    @classmethod
    def _json_object(cls, response: httpx.Response, operation: str) -> dict[str, Any]:
        payload = cls._json(response, operation)
        if not isinstance(payload, dict):
            raise IfoodAPIError(operation, "invalid_response")
        return payload
