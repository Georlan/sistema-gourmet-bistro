import json
from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
from app.adapters.orders.ifood_api import (
    IfoodAPI,
    IfoodAPIError,
    IfoodApplicationCredentials,
)
from app.adapters.orders.ifood_insights import IfoodTestInsights
from app.routes import ifood_insights
from app.services.ifood_pilot import IfoodPilotBlocked
from fastapi import HTTPException, Response


@pytest.fixture
def sandbox():
    requests = []
    responses = []

    def handle(request):
        if request.url.path == "/authentication/v1.0/oauth/token":
            return httpx.Response(200, json={"accessToken": "fixture", "expiresIn": 120, "type": "bearer"})
        requests.append(request)
        return responses.pop(0)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        api = IfoodAPI(client, IfoodApplicationCredentials("fixture", "fixture"))
        yield IfoodTestInsights(api, uuid4()), requests, responses


def review_payload(**kwargs):
    row = {
        "id": "example", "visibility": "PUBLIC", "status": "NOT_REPLIED", "version": "v2", "score": 4,
        "comment": "conteúdo privado", "replies": [], "order": {"sensitive": "never"}, **kwargs,
    }
    return {"reviews": [row], "page": 1, "size": 10, "total": 1, "pageCount": 1}


@pytest.mark.parametrize("status,visibility,allowed", [
    ("NOT_REPLIED", "PUBLIC", True), ("NOT_REPLIED", "PRIVATE", False),
    ("PUBLISHED", "PUBLIC", False), ("UNKNOWN", "PUBLIC", False),
])
def test_read_reviews_never_sends_response(sandbox, status, visibility, allowed):
    reader, calls, responses = sandbox
    responses.append(httpx.Response(200, json=review_payload(status=status, visibility=visibility)))
    page = reader.reviews()
    row, = page.rows
    assert bool(row.suggested_reply()) is allowed
    assert "conteúdo privado" not in repr(page) + str(row.suggested_reply())
    request, = calls
    assert request.method == "GET"
    assert request.url.path == f"/review/v2.0/merchants/{reader.merchant_id}/reviews"
    assert dict(request.url.params) == {"page": "1", "pageSize": "10", "addCount": "true"}


def test_analytics_relative_to_brazil_no_fake_zero(sandbox):
    reader, calls, responses = sandbox
    key = {"value": {"salesChannel": "IFOOD", "orderStatus": "CONCLUDED"}, "count": 8}
    responses.append(httpx.Response(200, json={
        "currentPage": 2, "size": 20, "totalPages": 2, "totalItems": 22,
        "data": [{"groupByKey": key, "gmv": {"sum": 93.51}}, {"groupByKey": key}],
    }))
    result = reader.yesterday(now=datetime(2026, 12, 27, 1, tzinfo=UTC), page=2)
    assert result.reference_date == date(2026, 12, 25)
    assert result.rows[0].gmv == Decimal("93.51")
    assert result.rows[1].gmv is None
    request, = calls
    assert request.method == "POST" and request.url.path == f"/analytics/v1.0/merchants/{reader.merchant_id}/orders/kpis"
    assert request.headers["x-request-homologation"] == "true"
    query = json.loads(request.content)
    assert query["filter"]["referenceDate"] == {"gte": "2026-12-25 00:00:00", "lte": "2026-12-25 23:59:59"}
    assert query["page"] == 2 and query["agg"]["groupBy"]["fields"] == ["orderStatus", "salesChannel"]


def test_invalid_or_foreign_data_rejected(sandbox, monkeypatch):
    reader, calls, responses = sandbox
    with pytest.raises(ValueError):
        reader.reviews(size=51)
    assert not calls
    for data in [review_payload(merchantId=str(uuid4())), review_payload(score=True), {}, review_payload(replies=None)]:
        responses.append(httpx.Response(200, json=data))
        with pytest.raises(IfoodAPIError):
            reader.reviews()
    monkeypatch.setenv("ENVIRONMENT", "production")
    with pytest.raises(IfoodAPIError, match="test_environment_required"):
        reader.yesterday()
    assert len(calls) == 4


@pytest.mark.parametrize("status", [403, 429, 503])
def test_scoped_snapshot_propagates_safe_error(monkeypatch, sandbox, status):
    reader, _, responses = sandbox
    responses.append(httpx.Response(status, text="sensitive", headers={"Retry-After": "77"}))

    def scoped(db, rid, module, read):
        assert rid == 71234 and module == "review"
        return read(reader.api, reader.merchant_id)

    monkeypatch.setattr(ifood_insights, "read_scoped", scoped)
    monkeypatch.setattr(ifood_insights, "require_tenant_id", lambda: 71234)
    with pytest.raises(HTTPException) as exc:
        ifood_insights.reviews(Response(), None, 1)
    assert exc.value.status_code == (502 if status == 503 else status)
    assert "sensitive" not in exc.value.detail
    if status == 429:
        assert exc.value.headers["Retry-After"] == "77"


def test_scoped_check_prevents_read(monkeypatch):
    def blocked(db, rid, module, read):
        assert rid == 71234 and module == "analytics"
        raise IfoodPilotBlocked("merchant_not_authorized")

    monkeypatch.setattr(ifood_insights, "read_scoped", blocked)
    monkeypatch.setattr(ifood_insights, "require_tenant_id", lambda: 71234)
    with pytest.raises(HTTPException) as exc:
        ifood_insights.analytics(Response(), None, 1)
    assert exc.value.status_code == 403


def test_empty_review_page_from_sandbox(sandbox):
    reader, _, responses = sandbox
    responses.append(httpx.Response(200, json={"page": 1, "size": 10, "reviews": [], "total": 0, "pageCount": 0}))
    assert reader.reviews().rows == ()


def test_routes_do_not_accept_writes_or_unauthenticated_reads():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(ifood_insights.router)
    with TestClient(app) as client:
        for path in ("reviews", "analytics"):
            endpoint = f"/api/integracoes/canais/ifood/{path}"
            assert client.post(endpoint, json={}).status_code == 405
            assert client.get(endpoint).status_code in (401, 403)


def test_snapshot_authorization_module_and_tenant(sandbox, monkeypatch):
    from contextlib import contextmanager
    from types import SimpleNamespace

    from app.services import ifood_sandbox
    from app.services.ifood_readiness import _TEST_APP

    reader, _, responses = sandbox
    rid = 71234
    permissions = {"merchant": True, "review": True, "order": True, "events": True, "analytics": False}
    binding = SimpleNamespace(
        id="fixture", provider="ifood", restaurante_id=rid, active=True, auto_accept=False,
        environment="test", merchant_id=str(reader.merchant_id), authorized_modules=permissions,
        authorization_status="authorized", updated_at=datetime.now(UTC),
    )
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", binding.merchant_id)
    monkeypatch.setattr(ifood_sandbox, "_channel_bindings", lambda db, tenant, **kwargs: [binding])
    monkeypatch.setattr(ifood_sandbox, "pilot_credentials", lambda cfg: IfoodApplicationCredentials(str(_TEST_APP), "fixture"))

    @contextmanager
    def open_for_test(scope):
        assert scope.module == "review"
        yield reader.api

    monkeypatch.setattr(ifood_sandbox._readers["review"], "open", open_for_test)
    monkeypatch.setattr(ifood_insights, "require_tenant_id", lambda: rid)
    db = SimpleNamespace(rollback=lambda: None)
    response = Response()
    responses.append(httpx.Response(200, json=review_payload()))
    data = ifood_insights.reviews(response, db)
    assert response.headers["Cache-Control"] == "private, no-store"
    assert data["rows"][0]["suggested_reply"]
    assert "never" not in str(data)
    with pytest.raises(HTTPException) as denied:
        ifood_insights.analytics(response, db)
    assert denied.value.status_code == 403
    monkeypatch.setattr(ifood_insights, "require_tenant_id", lambda: rid + 1)
    with pytest.raises(HTTPException) as foreign:
        ifood_insights.reviews(response, db)
    assert foreign.value.status_code == 403
