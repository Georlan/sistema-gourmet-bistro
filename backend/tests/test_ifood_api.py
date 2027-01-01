from concurrent.futures import ThreadPoolExecutor
import json
from urllib.parse import parse_qs
from uuid import UUID

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_event_payload import parse_ifood_event


MERCHANT_ID = UUID("00000000-0000-4000-8000-000000000001")
ORDER_ID = UUID("00000000-0000-4000-8000-000000000002")
AUTH_PATH = "/authentication/v1.0/oauth/token"
CREDENTIALS = IfoodApplicationCredentials("test-client", "test-secret")


def token_response(value="synthetic-token", ttl=21600):
    return httpx.Response(200, json={"accessToken": value, "expiresIn": ttl, "type": "bearer"})


def test_centralized_token_and_reads_follow_documented_wire_contract():
    calls = []
    clock = [100.0]

    def handle(request):
        calls.append((request.method, request.url.path))
        assert request.url.host == "merchant-api.ifood.com.br"
        assert request.url.scheme == "https"
        if request.url.path == AUTH_PATH:
            assert request.headers["Content-Type"] == "application/x-www-form-urlencoded"
            assert parse_qs(request.content.decode()) == {
                "grantType": ["client_credentials"],
                "clientId": ["test-client"],
                "clientSecret": ["test-secret"],
            }
            return token_response(ttl=60)
        assert request.headers["Authorization"] == "Bearer synthetic-token"
        payload = {"id": request.url.path.rsplit("/", 1)[-1]}
        if request.url.path.startswith("/order/"):
            payload["merchant"] = {"id": str(MERCHANT_ID)}
        return httpx.Response(200, json=payload)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, CREDENTIALS, clock=lambda: clock[0])
        assert api.get_merchant(MERCHANT_ID) == MERCHANT_ID
        clock[0] = 159
        assert api.get_order(ORDER_ID, merchant_id=MERCHANT_ID) == {
            "id": str(ORDER_ID), "merchant": {"id": str(MERCHANT_ID)},
        }
        clock[0] = 160
        api.get_merchant(MERCHANT_ID)

    assert calls == [
        ("POST", AUTH_PATH),
        ("GET", f"/merchant/v1.0/merchants/{MERCHANT_ID}"),
        ("GET", f"/order/v1.0/orders/{ORDER_ID}"),
        ("POST", AUTH_PATH),
        ("GET", f"/merchant/v1.0/merchants/{MERCHANT_ID}"),
    ]


def test_concurrent_reads_share_application_token():
    auth_calls = []

    def handle(request):
        if request.url.path == AUTH_PATH:
            auth_calls.append(request)
            return token_response()
        return httpx.Response(200, json={"id": str(MERCHANT_ID)})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, CREDENTIALS)
        with ThreadPoolExecutor(max_workers=8) as pool:
            assert list(pool.map(api.get_merchant, [MERCHANT_ID] * 16)) == [MERCHANT_ID] * 16

    assert len(auth_calls) == 1


def test_unauthorized_read_attempts_token_renewal_once():
    auth_calls = []
    reads = []

    def handle(request):
        if request.url.path == AUTH_PATH:
            auth_calls.append(request)
            return token_response(f"token-{len(auth_calls)}")
        reads.append(request.headers["Authorization"])
        return httpx.Response(401)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(IfoodAPIError, match="merchant: unauthorized") as error:
            IfoodAPI(client, CREDENTIALS).get_merchant(MERCHANT_ID)

    assert error.value.status == 401
    assert len(auth_calls) == 2
    assert reads == ["Bearer token-1", "Bearer token-2"]


@pytest.mark.parametrize(("status", "reason"), [(302, "upstream_error"), (403, "forbidden"), (429, "rate_limited")])
def test_denied_limited_and_redirected_reads_are_not_retried(status, reason):
    calls = []

    def handle(request):
        calls.append(request)
        if request.url.path == AUTH_PATH:
            return token_response()
        return httpx.Response(status, headers={"Retry-After": "30", "Location": "https://example.com/"})

    with httpx.Client(transport=httpx.MockTransport(handle), follow_redirects=True) as client:
        with pytest.raises(IfoodAPIError) as error:
            IfoodAPI(client, CREDENTIALS).get_merchant(MERCHANT_ID)

    assert error.value.reason == reason
    assert error.value.status == status
    assert error.value.retry_after == "30"
    assert len(calls) == 2


def test_error_does_not_include_credentials_or_provider_body():
    def handle(request):
        return httpx.Response(401, text="test-secret synthetic-token")

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(IfoodAPIError, match="authentication: unauthorized") as error:
            IfoodAPI(client, CREDENTIALS).get_merchant(MERCHANT_ID)

    assert "test-secret" not in str(error.value)
    assert "synthetic-token" not in str(error.value)
    assert "test-secret" not in repr(CREDENTIALS)


def test_merchant_response_must_match_requested_identity():
    def handle(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        return httpx.Response(200, json={"id": str(ORDER_ID)})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(IfoodAPIError, match="merchant_mismatch"):
            IfoodAPI(client, CREDENTIALS).get_merchant(MERCHANT_ID)


def test_transport_error_does_not_preserve_http_request_in_exception_chain():
    def handle(request):
        raise httpx.ReadTimeout("timeout with test-secret", request=request)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(IfoodAPIError, match="authentication: timeout") as error:
            IfoodAPI(client, CREDENTIALS).get_merchant(MERCHANT_ID)

    assert error.value.__context__ is None


@pytest.mark.parametrize("ack_status", [200, 202])
def test_polling_and_acknowledgment_use_events_module_contract(ack_status):
    event = {
        "id": "test-event", "code": "PLC", "fullCode": "PLACED",
        "merchantId": str(MERCHANT_ID), "orderId": str(ORDER_ID),
        "createdAt": "2026-12-04T00:00:00Z",
    }
    responses = iter([httpx.Response(200, json=[event]), httpx.Response(204)])
    ack_calls = []

    def handle(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        assert request.headers["Authorization"] == "Bearer synthetic-token"
        if request.method == "GET":
            assert request.url.path == "/events/v1.0/events:polling"
            assert request.url.params["excludeHeartbeat"] == "true"
            assert request.headers["x-polling-merchants"] == str(MERCHANT_ID)
            return next(responses)
        assert request.url.path == "/events/v1.0/events/acknowledgment"
        ack_calls.append(json.loads(request.content))
        return httpx.Response(ack_status)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, CREDENTIALS)
        assert api.poll_events([MERCHANT_ID]) == [event]
        api.acknowledge_events([parse_ifood_event(event)])
        assert api.poll_events([MERCHANT_ID]) == []

    assert ack_calls == [[{"id": "test-event"}]]


def test_order_response_cannot_cross_merchant_boundary():
    def handle(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        return httpx.Response(200, json={"id": str(ORDER_ID), "merchant": {"id": str(ORDER_ID)}})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, CREDENTIALS)
        with pytest.raises(IfoodAPIError, match="order: merchant_mismatch"):
            api.get_order(ORDER_ID, merchant_id=MERCHANT_ID)


def test_polling_presence_requires_explicit_optin_and_a_single_merchant():
    def handle(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        assert request.headers["x-polling-merchants"] == str(MERCHANT_ID)
        assert "excludeHeartbeat" not in request.url.params
        return httpx.Response(204)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, CREDENTIALS)
        assert api.poll_events([MERCHANT_ID], signal_presence=True) == []
        with pytest.raises(ValueError, match="exatamente uma loja"):
            api.poll_events([MERCHANT_ID, ORDER_ID], signal_presence=True)


def test_catalog_rejection_emits_bounded_support_evidence_without_payload(caplog):
    import hashlib
    from logging import WARNING

    calls = []
    request_id = "e33daebf-9024-42bd-84d6-af1fbdc61b30"
    response_body = {
        "code": "VALIDATION_ERROR",
        "message": "customer@example.invalid secret-token-123",
        "errors": [
            {"field": "products[0].imagePath", "code": "INVALID_FIELD", "message": "a-private-image-url"},
            {"field": "item.price.value", "code": "MISSING_REQUIRED_FIELD"},
            {"field": "private-customer-id", "code": "secret-token-123"},
        ],
        "secret": "do-not-log",
    }
    raw = json.dumps(response_body).encode()

    def handler(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        calls.append(request.method)
        return httpx.Response(400, content=raw, headers={
            "Content-Type": "application/json",
            "X-Request-ID": request_id,
            "X-Trace-ID": "private-untrusted-trace-value",
        })

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with caplog.at_level(WARNING):
            with pytest.raises(IfoodAPIError) as error:
                IfoodAPI(client, CREDENTIALS).execute_catalog_write({
                    "method": "PUT", "path": f"/catalog/v2.0/merchants/{MERCHANT_ID}/items",
                    "json": {"secret": "private-submitted-payload"},
                })
    assert error.value.status == 400 and error.value.reason == "bad_request"
    assert calls == ["PUT"]
    assert "ifood_catalog_rejection" in caplog.text
    for safe in (request_id, hashlib.sha256(raw).hexdigest(), "VALIDATION_ERROR",
                 "products.imagePath", "item.price.value", "MISSING_REQUIRED_FIELD"):
        assert safe in caplog.text
    for unsafe in ("customer@example.invalid", "secret-token-123", "a-private-image-url",
                   "private-customer-id", "do-not-log", "private-untrusted-trace-value",
                   "private-submitted-payload", str(MERCHANT_ID), "synthetic-token"):
        assert unsafe not in caplog.text


def test_catalog_rejection_large_or_invalid_body_has_no_untrusted_values(caplog):
    from logging import WARNING

    for body in (b"some-private-html", b"private-oversized" * 2000):
        def handler(request):
            if request.url.path == AUTH_PATH:
                return token_response()
            return httpx.Response(422, content=body, headers={"X-Request-ID": "untrusted-secret-id"})
        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            with caplog.at_level(WARNING):
                with pytest.raises(IfoodAPIError) as error:
                    IfoodAPI(client, CREDENTIALS).execute_catalog_write({
                        "method": "PATCH", "path": f"/catalog/v2.0/merchants/{MERCHANT_ID}/items/price",
                        "json": {},
                    })
        assert error.value.status == 422
    assert caplog.text.count("ifood_catalog_rejection") == 2
    assert "some-private-html" not in caplog.text
    assert "private-oversized" not in caplog.text
    assert "untrusted-secret-id" not in caplog.text


def test_catalog_rejection_handles_nested_error_envelopes_without_logging_messages(caplog):
    from logging import WARNING

    def handler(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        return httpx.Response(400, json={"error": {"code": "VALIDATION_ERROR",
            "details": [{"path": "item.categoryId", "code": "INVALID_VALUE",
                         "message": "private nested content"}]}})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with caplog.at_level(WARNING):
            with pytest.raises(IfoodAPIError):
                IfoodAPI(client, CREDENTIALS).execute_catalog_write({
                    "method": "PUT", "path": f"/catalog/v2.0/merchants/{MERCHANT_ID}/items",
                    "json": {},
                })
    assert "item.categoryId" in caplog.text
    assert "INVALID_VALUE" in caplog.text
    assert "private nested content" not in caplog.text


@pytest.mark.parametrize("alias", ["code", "error_code", "errorCode"])
def test_catalog_rejection_accepts_only_allowlisted_code_aliases(alias, caplog):
    """Documented error_code and camelCase variants, with no raw provider data."""
    from logging import WARNING

    calls = []

    def handler(request):
        if request.url.path == AUTH_PATH:
            return token_response()
        calls.append(request.method)
        return httpx.Response(400, json={
            "error": {"details": [
                {alias: "VALIDATION_ERROR", "path": "products[12].imagePath"},
                {"violations": [
                    {alias: "INVALID_FIELD", "field": "item.categoryId"},
                    {alias: "secret-untrusted-code", "field": "customer@example.invalid"},
                    {alias: ["private-malformed-array"]},
                    {alias: {"secret": "private-malformed-object"}},
                    {"arbitrary": {alias: "CONFLICT"}},
                    {alias: "VALIDATION_ERROR", "message": "private-nested-message"},
                ]},
                "private-invalid-envelope",
            ]},
            "unknown": {alias: "NOT_FOUND"},
        })

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with caplog.at_level(WARNING):
            with pytest.raises(IfoodAPIError) as error:
                IfoodAPI(client, CREDENTIALS).execute_catalog_write({
                    "method": "PUT", "path": f"/catalog/v2.0/merchants/{MERCHANT_ID}/items",
                    "json": {"secret": "private-submitted-json"},
                })
    assert error.value.status == 400 and calls == ["PUT"]
    assert "'codes': ['INVALID_FIELD', 'VALIDATION_ERROR']" in caplog.text
    assert "'fields': ['item.categoryId', 'products.imagePath']" in caplog.text
    for forbidden in (
        "secret-untrusted-code", "customer@example.invalid", "private-malformed-array",
        "private-malformed-object", "private-invalid-envelope", "private-nested-message",
        "private-submitted-json", "CONFLICT", "NOT_FOUND", "synthetic-token",
        CREDENTIALS.client_secret, str(MERCHANT_ID),
    ):
        assert forbidden not in caplog.text


def test_catalog_rejection_merges_mixed_code_aliases_deterministically():
    from app.adapters.orders.ifood_api import _catalog_rejection_evidence

    result = _catalog_rejection_evidence(httpx.Response(422, json={
        "code": "VALIDATION_ERROR", "error_code": "INVALID_FIELD",
        "errorCode": "MISSING_REQUIRED_FIELD",
        "error": {"error_code": "VALIDATION_ERROR", "errorCode": "untrusted-value"},
    }))
    assert result["codes"] == ["INVALID_FIELD", "MISSING_REQUIRED_FIELD", "VALIDATION_ERROR"]
    assert "untrusted-value" not in str(result)
