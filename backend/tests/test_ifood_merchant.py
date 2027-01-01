import json
from datetime import datetime, timezone
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_merchant import Merchant, Pause, Shift, preview_day


def adapter(handler):
    def send(request):
        if request.url.path.endswith("/token"):
            return httpx.Response(200, json=dict(accessToken="fixture", type="bearer", expiresIn=3600))
        return handler(request)
    return Merchant(IfoodAPI(httpx.Client(transport=httpx.MockTransport(send)),
                             IfoodApplicationCredentials("fixture", "fixture")), uuid4())


def test_week_preserves_other_days_and_checks_readback():
    shifts = [dict(dayOfWeek=d, start="09:00:00", duration=60) for d in ("MONDAY", "WEDNESDAY", "FRIDAY")]
    writes = []

    def handler(req):
        if req.method == "GET":
            return httpx.Response(200, json={"shifts": [dict(id=str(i), **s) for i, s in enumerate(shifts)]})
        payload = json.loads(req.content)
        assert req.method == "PUT" and payload["storeId"] == str(store.mid)
        writes.append(payload)
        if len(writes) == 1:
            shifts[:] = payload["shifts"]
        return httpx.Response(201)

    store = adapter(handler)
    original = store.hours()
    change = Shift(dayOfWeek="WEDNESDAY", start="15:00:00", duration=75)
    preview = preview_day(original, "WEDNESDAY", [change])
    assert preview == [original[0], change, original[2]]
    assert store.update_day(original, "WEDNESDAY", [change]) == preview
    with pytest.raises(ValueError):
        store.update_day(original, "WEDNESDAY", [])
    with pytest.raises(ValueError):
        preview_day(original, "WEDNESDAY", [change, change])
    with pytest.raises(IfoodAPIError, match="readback"):
        store.update_day(preview, "WEDNESDAY", [])
    assert len(writes) == 2


def test_pause_overlap_expiry_and_delete():
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)
    rows = [dict(id="old", start="2026-12-26T10:00:00Z", end="2026-12-26T11:00:00Z", description="Teste")]

    def handler(req):
        if req.method == "POST":
            rows.append(dict(id="new", **json.loads(req.content)))
            return httpx.Response(201)
        if req.method == "DELETE":
            assert req.url.path.endswith("/interruptions/new")
            rows.pop()
            return httpx.Response(204)
        return httpx.Response(200, json=rows)

    store = adapter(handler)
    proposed = Pause(description="Teste", start="2026-12-27T10:00:00Z", end="2026-12-27T11:00:00Z")
    assert len(store.pause(proposed, now)) == 1
    with pytest.raises(ValueError):
        store.pause(proposed, now)
    with pytest.raises(ValueError):
        store.remove("old", now)
    assert store.remove("new", now) == []


def test_list_units_paginated_and_details():
    mid = uuid4()
    seen = []

    def handler(req):
        seen.append((req.method, req.url.path, dict(req.url.params)))
        if req.url.path == "/merchant/v1.0/merchants":
            return httpx.Response(
                200,
                json=[
                    {"id": str(mid), "name": "Loja Sandbox KOMA", "corporateName": "KOMA LTDA"},
                    {"id": str(uuid4()), "name": "Filial 2", "corporateName": "KOMA FILIAL LTDA"},
                ],
            )
        if req.url.path == f"/merchant/v1.0/merchants/{mid}":
            return httpx.Response(
                200,
                json={
                    "id": str(mid),
                    "name": "Loja Sandbox KOMA",
                    "corporateName": "KOMA LTDA",
                    "status": "AVAILABLE",
                    "type": "RESTAURANT",
                    "test": True,
                    "address": {
                        "streetName": "Av. Paulista",
                        "streetNumber": "1000",
                        "district": "Bela Vista",
                        "city": "São Paulo",
                        "state": "SP",
                        "postalCode": "01310-100",
                    },
                    "operations": [{"name": "delivery", "salesChannels": [{"name": "ifood-app"}]}],
                },
            )
        return httpx.Response(404)

    api = IfoodAPI(
        httpx.Client(transport=httpx.MockTransport(lambda req: (
            httpx.Response(200, json=dict(accessToken="fixture", type="bearer", expiresIn=3600))
            if req.url.path.endswith("/token") else handler(req)
        ))),
        IfoodApplicationCredentials("fixture", "fixture"),
    )
    units = Merchant.list_units(api, page=2, size=10)
    assert len(units) == 2
    assert units[0].id == str(mid)
    assert units[0].corporateName == "KOMA LTDA"
    assert seen[0] == ("GET", "/merchant/v1.0/merchants", {"page": "2", "size": "10"})

    with pytest.raises(ValueError):
        Merchant.list_units(api, page=0, size=10)
    with pytest.raises(ValueError):
        Merchant.list_units(api, page=1, size=101)

    store = Merchant(api, mid)
    details = store.details()
    assert details.name == "Loja Sandbox KOMA"
    assert details.address is not None and details.address.city == "São Paulo"
    assert details.operations[0].name == "delivery"


def test_status_operations_modalities_and_validation_reasons():
    def handler(req):
        assert req.url.path.endswith("/status")
        return httpx.Response(
            200,
            json=[
                {
                    "operation": "delivery",
                    "salesChannel": "ifood-app",
                    "state": "OK",
                    "available": True,
                    "validations": [],
                },
                {
                    "operation": "takeout",
                    "salesChannel": "ifood-app",
                    "state": "WARNING",
                    "available": False,
                    "validations": [
                        {
                            "id": "is-connected",
                            "code": "POLLING_OFFLINE",
                            "state": "ERROR",
                            "message": {
                                "title": "Loja desconectada",
                                "subtitle": "Sem sinal de polling nos últimos 30s",
                                "description": "Verifique a conexão do integrador.",
                            },
                        }
                    ],
                },
                {
                    "operation": "indoor",
                    "salesChannel": "ifood-app",
                    "state": "CLOSED",
                    "available": False,
                    "validations": [],
                },
            ],
        )

    store = adapter(handler)
    ops = store.status()
    assert [op.operation for op in ops] == ["delivery", "takeout", "indoor"]
    assert ops[0].available is True
    assert ops[1].validations[0].code == "POLLING_OFFLINE"
    assert ops[1].validations[0].message.subtitle == "Sem sinal de polling nos últimos 30s"


def test_pause_201_normalizes_utc_seconds_and_matches_by_returned_id():
    now = datetime(2026, 12, 27, 12, 0, 0, 500000, tzinfo=timezone.utc)
    rows = []
    sent_payloads = []

    def handler(req):
        if req.method == "POST":
            body = json.loads(req.content)
            sent_payloads.append(body)
            # iFood trunca microssegundos e pode devolver offset -03:00 + id gerado no 201
            created = {
                "id": "int-201-abc",
                "description": body["description"],
                "start": "2026-12-27T11:00:00-03:00",
                "end": "2026-12-27T12:00:00-03:00",
            }
            rows.append(created)
            return httpx.Response(201, json=created)
        return httpx.Response(200, json=rows)

    store = adapter(handler)
    proposed = Pause(
        description="  Manutenção cozinha  ",
        start="2026-12-27T14:00:00.654321+00:00",
        end="2026-12-27T15:00:00.987654+00:00",
    )
    result = store.pause(proposed, now)
    assert len(result) == 1
    assert result[0].id == "int-201-abc"
    # Payload enviado ao iFood é UTC limpo sem microssegundos e com description sem espaços extras
    assert sent_payloads == [{
        "description": "Manutenção cozinha",
        "start": "2026-12-27T14:00:00Z",
        "end": "2026-12-27T15:00:00Z",
    }]


def test_pause_201_without_readback_raises_without_retry():
    now = datetime(2026, 12, 27, 12, 0, 0, tzinfo=timezone.utc)
    posts = 0

    def handler(req):
        nonlocal posts
        if req.method == "POST":
            posts += 1
            return httpx.Response(201, json={
                "id": "ghost-201",
                "description": "Pausa futura",
                "start": "2026-12-27T14:00:00Z",
                "end": "2026-12-27T15:00:00Z",
            })
        return httpx.Response(200, json=[])

    store = adapter(handler)
    proposed = Pause(description="Pausa futura", start="2026-12-27T14:00:00Z", end="2026-12-27T15:00:00Z")
    with pytest.raises(IfoodAPIError, match="readback_mismatch"):
        store.pause(proposed, now)
    assert posts == 1


def test_upstream_400_opening_hours_409_pause_401_403_429_and_transient():
    now = datetime(2026, 12, 27, 12, 0, 0, tzinfo=timezone.utc)

    # 400 conflict on PUT /opening-hours
    def h400(req):
        if req.method == "GET":
            return httpx.Response(200, json={"shifts": []})
        return httpx.Response(400, json={"message": "Overlapping shifts"})

    with pytest.raises(IfoodAPIError) as exc400:
        adapter(h400).update_day([], "MONDAY", [Shift(dayOfWeek="MONDAY", start="09:00", duration=60)])
    assert exc400.value.status == 400
    assert exc400.value.reason == "bad_request"

    # 409 overlap on POST /interruptions
    def h409(req):
        if req.method == "POST":
            return httpx.Response(409, json={"message": "InterruptionOverlap"})
        return httpx.Response(200, json=[])

    with pytest.raises(IfoodAPIError) as exc409:
        adapter(h409).pause(Pause(description="Overlap", start="2026-12-27T14:00:00Z", end="2026-12-27T15:00:00Z"), now)
    assert exc409.value.status == 409
    assert exc409.value.reason == "conflict"

    # 429 with Retry-After
    def h429(_req):
        return httpx.Response(429, headers={"Retry-After": "45"})

    with pytest.raises(IfoodAPIError) as exc429:
        adapter(h429).status()
    assert exc429.value.status == 429
    assert exc429.value.retry_after == "45"

    # 401 and 403
    with pytest.raises(IfoodAPIError) as exc401:
        adapter(lambda _req: httpx.Response(401)).status()
    assert exc401.value.status == 401
    with pytest.raises(IfoodAPIError) as exc403:
        adapter(lambda _req: httpx.Response(403)).status()
    assert exc403.value.status == 403

    # Transient 503
    with pytest.raises(IfoodAPIError) as exc503:
        adapter(lambda _req: httpx.Response(503)).status()
    assert exc503.value.status == 503
    assert exc503.value.reason == "upstream_error"


def test_official_readback_without_offset_and_numeric_message_priority():
    def handler(req):
        if req.url.path.endswith("interruptions"):
            return httpx.Response(200, json=[dict(id="qa", start="2026-12-28T13:56:00", end="2026-12-28T14:06:00")])
        return httpx.Response(200, json=[dict(state="CLOSED", available=False, operation="DELIVERY",
                                             salesChannel="IFOOD", message={"priority": 0},
                                             validations=[{"state": "ERROR", "message": {"priority": 27}}])])

    store = adapter(handler)
    op, = store.status()
    assert not op.available and op.message.priority == "0" and op.validations[0].message.priority == "27"
    pause, = store.pauses(datetime(2026, 12, 27, tzinfo=timezone.utc))
    assert pause.start == datetime(2026, 12, 28, 13, 56, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        Pause(description="QA", start="2026-12-28T13:56:00", end="2026-12-28T14:06:00")


def test_same_id_with_different_interval_is_not_a_confirmation():
    created = dict(id="qa", start="2026-12-28T12:00:00Z", end="2026-12-28T13:00:00Z", description="QA")
    rows = []

    def handler(req):
        if req.method == "POST":
            rows.append({**created, "end": "2026-12-28T14:00:00Z"})
            return httpx.Response(201, json=created)
        return httpx.Response(200, json=rows)

    with pytest.raises(IfoodAPIError, match="readback_mismatch"):
        adapter(handler).pause(Pause(**created), datetime(2026, 12, 27, tzinfo=timezone.utc))


def test_real_food_test_marker_is_read_without_granting_access_to_unknown_values():
    from pydantic import ValidationError

    store = adapter(lambda req: pytest.fail("não chamar HTTP com a unidade já verificada"))
    payload = {"id": str(store.mid), "test": "TEST"}
    assert store.details(payload).test is True
    assert store.details({**payload, "test": False}).test is False
    with pytest.raises(ValidationError):
        store.details({**payload, "test": "UNKNOWN"})


@pytest.mark.parametrize(("failure", "status", "code"), [
    ("preflight", 504, "preflight_failed"),
    ("write_401", 403, None),
    ("write_409", 409, None),
    ("write_429", 429, None),
    ("write_timeout", 504, "write_timeout"),
    ("write_503", 502, "write_uncertain"),
    ("read_400", 502, "readback_failed"),
    ("read_403", 502, "readback_failed"),
    ("read_409", 502, "readback_failed"),
    ("read_429", 502, "readback_rate_limited"),
    ("read_timeout", 504, "readback_timeout"),
    ("read_invalid", 502, "readback_failed"),
    ("read_mismatch", 502, "readback_mismatch"),
    ("final_status", 502, "readback_failed"),
    ("revoked", 502, "readback_failed"),
])
def test_merchant_route_distinguishes_rejection_from_failed_confirmation(monkeypatch, failure, status, code):
    from fastapi import HTTPException, Response
    from app.routes import ifood_channel_settings as route
    from app.services import ifood_merchant as service
    from app.services.ifood_readiness import _TEST_APP
    from app.services.ifood_sandbox import _current
    from app.database import SessionLocal
    from app.models import MarketplaceMerchantBinding, Restaurante

    writes = []
    shifts = [dict(dayOfWeek="MONDAY", start="11:00", duration=60)]

    def handler(req):
        if failure == "preflight" and checking_change:
            raise httpx.ReadTimeout("private")
        if req.method == "PUT":
            writes.append(req.method)
            if failure == "write_timeout":
                raise httpx.ReadTimeout("private")
            if failure.startswith("write_"):
                return httpx.Response(int(failure[-3:]), headers={"Retry-After": "17"})
            return httpx.Response(201)
        if req.url.path.endswith("/opening-hours"):
            if not writes or failure == "read_mismatch":
                return httpx.Response(200, json=[])
            if failure == "read_invalid":
                return httpx.Response(200, json=[{"not": "a shift"}])
            if failure == "read_timeout":
                raise httpx.ReadTimeout("private")
            if failure.startswith("read_"):
                return httpx.Response(int(failure[-3:]), headers={"Retry-After": "17"})
            return httpx.Response(200, json=shifts)
        if writes and failure == "final_status" and req.url.path.endswith("/status"):
            return httpx.Response(409)
        return httpx.Response(200, json=[])

    store = adapter(handler)
    store.api._last_merchant_details = {"id": str(store.mid)}

    rid = 90_000 + uuid4().int % 1_000_000_000
    for key, val in dict(PILOT_ENVIRONMENT="test", PILOT_RESTAURANT_ID=str(rid), PILOT_MERCHANT_ID=str(store.mid),
                         CLIENT_ID=str(_TEST_APP), CLIENT_SECRET="fixture", PILOT_ENABLED="0",
                         PILOT_PRESENCE="0", MERCHANT_WRITES="sandbox").items():
        monkeypatch.setenv("KOMA_IFOOD_" + key, val)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="QA Merchant", plano="premium"))
        db.flush()
        db.add(MarketplaceMerchantBinding(restaurante_id=rid, provider="ifood", merchant_id=str(store.mid),
                                          environment="test", active=True, auto_accept=False,
                                          authorization_status="authorized",
                                          authorized_modules={"events": True, "order": True, "merchant": True}))
        db.commit()
        scope = _current(db, rid, "merchant")

    def scoped(db, rid, module, read, *, with_scope=False):
        result = read(store.api, store.mid, scope) if with_scope else read(store.api, store.mid)
        if writes and failure == "revoked":
            raise service.IfoodPilotBlocked("binding_changed")
        return result

    monkeypatch.setattr(service, "read_scoped", scoped)
    monkeypatch.setattr(service, "_enabled", lambda rid: True)
    monkeypatch.setattr(route, "require_tenant_id", lambda: rid)
    checking_change = False
    revision = route._merchant_request(Response(), None)["revision"]
    checking_change = True
    change = service.WeekChange(revision=revision, action="week_hours", confirm="sandbox", shifts=shifts)
    if failure == "read_mismatch":
        response = Response()
        result = route._merchant_request(response, None, change)
        assert response.status_code == 202
        assert result["hours_reconciliation"]["status"] == "pending"
        assert result["can_edit"] is False
        assert writes == ["PUT"]
        return
    if code:
        result = route._merchant_request(Response(), None, change)
        body = json.loads(result.body)
        assert body["code"] == code
        assert ("nada foi enviado" if failure == "preflight" else "não repita") in body["detail"].lower()
        assert "private" not in str(body)
        if failure == "read_429":
            assert body["retry_after_seconds"] == 17
    else:
        with pytest.raises(HTTPException) as raised:
            route._merchant_request(Response(), None, change)
        result = raised.value
        if failure == "write_429":
            assert result.headers["Retry-After"] == "17"
    assert result.status_code == status
    assert writes == ([] if failure == "preflight" else ["PUT"])
    # The error response alone cannot establish whether replay is safe.
    # Assert the durable state using a fresh tenant-scoped session.
    with SessionLocal(restaurante_id=rid) as db:
        receipt = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(store.mid)).one().merchant_hours_receipt
    if failure == "preflight":
        assert receipt is None
    elif failure in ("write_401", "write_409", "write_429"):
        assert receipt["status"] == "rejected"
    elif failure in ("write_timeout", "write_503"):
        assert receipt["status"] == "uncertain"
        from app.services.ifood_hours_receipt import HoursReceiptRepository
        repo = HoursReceiptRepository(scope)
        assert repo.reconcile(receipt, receipt["target"])["status"] == "uncertain"
        with pytest.raises(ValueError):
            repo.claim(receipt["fingerprint"], receipt["expected"], receipt["target"], previous_id=receipt["id"])
    elif failure in ("final_status", "revoked"):
        assert receipt["status"] == "matched"
    else:
        assert receipt["status"] == "pending"


@pytest.mark.parametrize("response", [{"id": "A"}, {"id": None}, {}])
def test_pause_must_confirm_exact_reference_or_one_unambiguous_match(response):
    proposed = dict(start="2026-12-28T12:00:00Z", end="2026-12-28T13:00:00Z", description="QA")
    rows = []

    def handler(req):
        if req.method == "POST":
            rows.append(dict(id="B", **proposed))
            if not response:
                rows.append(dict(id="C", **proposed))
            return httpx.Response(201, json=response)
        return httpx.Response(200, json=rows)

    with pytest.raises(IfoodAPIError, match="readback_mismatch"):
        adapter(handler).pause(Pause(**proposed), datetime(2026, 12, 27, tzinfo=timezone.utc))


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH"])
def test_catalog_does_not_repeat_mutation_on_401(method):
    writes = []

    def handler(req):
        writes.append(req.method)
        return httpx.Response(401)

    store = adapter(handler)
    with pytest.raises(IfoodAPIError):
        store.api.execute_catalog_write({"method": method, "path": f"/catalog/v2.0/merchants/{store.mid}/items", "json": {}})
    assert writes == [method]


@pytest.mark.parametrize("action", ["create", "delete"])
def test_pause_reconciles_stale_readback_with_one_mutation(monkeypatch, action):
    from app.adapters.orders import ifood_merchant as module

    monkeypatch.setattr(module, "sleep", lambda seconds: None, raising=False)
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)
    proposed = dict(description="QA", start="2026-12-28T12:00:00Z", end="2026-12-28T13:00:00Z")
    target = dict(id="qa", **proposed)
    other = dict(id="other", description="Outro", start="2026-12-29T12:00:00Z", end="2026-12-29T13:00:00Z")
    before, after = ([other], [target, other]) if action == "create" else ([target, other], [other])
    writes, reads = [], 0

    def handler(req):
        nonlocal reads
        if req.method in ("POST", "DELETE"):
            writes.append(req.method)
            return httpx.Response(201, json=target) if action == "create" else httpx.Response(204)
        reads += 1
        # Two successful GETs after the accepted write still expose the old state.
        return httpx.Response(200, json=before if reads < 4 else after)

    store = adapter(handler)
    result = store.pause(Pause(**proposed), now) if action == "create" else store.remove("qa", now)
    assert sorted(r.id for r in result) == sorted(r["id"] for r in after)
    assert writes == ["POST" if action == "create" else "DELETE"]
    assert reads == 4


@pytest.mark.parametrize("action", ["create", "delete"])
@pytest.mark.parametrize("failure", ["stale", "conflict", "rate_limit", "timeout"])
def test_pause_readback_does_not_mask_uncertainty_or_repeat_write(monkeypatch, action, failure):
    from app.adapters.orders import ifood_merchant as module

    monkeypatch.setattr(module, "sleep", lambda seconds: None, raising=False)
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)
    proposed = dict(description="QA", start="2026-12-28T12:00:00Z", end="2026-12-28T13:00:00Z")
    target = dict(id="qa", **proposed)
    changed = dict(id="qa", **{**proposed, "end": "2026-12-28T14:00:00Z"})
    before = [] if action == "create" else [target]
    writes, reads = [], 0

    def handler(req):
        nonlocal reads
        if req.method in ("POST", "DELETE"):
            writes.append(req.method)
            return httpx.Response(201, json=target) if action == "create" else httpx.Response(204)
        reads += 1
        if not writes or failure == "stale":
            return httpx.Response(200, json=before)
        if failure == "conflict":
            return httpx.Response(200, json=[changed])
        if failure == "rate_limit":
            return httpx.Response(429, headers={"Retry-After": "17"})
        raise httpx.ReadTimeout("fixture")

    store = adapter(handler)
    with pytest.raises(IfoodAPIError) as err:
        if action == "create":
            store.pause(Pause(**proposed), now)
        else:
            store.remove("qa", now)
    assert writes == ["POST" if action == "create" else "DELETE"]
    assert reads == (4 if failure == "stale" else 2)
    assert store.write_accepted is True
    if failure in ("stale", "conflict"):
        assert err.value.reason == "readback_mismatch"
    elif failure == "rate_limit":
        assert err.value.status == 429
        assert err.value.retry_after == "17"
    else:
        assert err.value.reason == "timeout"
