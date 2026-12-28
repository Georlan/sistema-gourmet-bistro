from contextlib import contextmanager
import hmac
import json
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.database import SessionLocal
from app.models import IfoodInboxEvent, Restaurante
from app.services.ifood_event_ingress import IfoodEventIngress, IfoodPollingResult, IfoodWebhookRejected


SECRET = "synthetic-webhook-secret"


@pytest.fixture
def binding():
    restaurant_id = 1_000_000_000 + uuid4().int % 1_000_000_000
    with SessionLocal(restaurante_id=restaurant_id) as db:
        db.add(Restaurante(id=restaurant_id, nome="Bancada Events", plano="pocket"))
        db.commit()
    return uuid4(), restaurant_id


def placed(merchant, *, event_id="evt_test"):
    return {
        "id": event_id, "code": "PLC", "fullCode": "PLACED",
        "merchantId": str(merchant), "orderId": str(uuid4()),
        "createdAt": "2026-12-04T15:00:00Z",
    }


def stored_ids(tenant):
    with SessionLocal(restaurante_id=tenant) as db:
        return list(db.scalars(select(IfoodInboxEvent.event_id)))


def signed(payload):
    body = json.dumps(payload).encode()
    return body, hmac.digest(SECRET.encode(), body, "sha256").hex()


def test_polling_ack_failure_replays_the_persisted_event_without_duplicate(binding):
    merchant, tenant = binding
    event = placed(merchant)
    ack_calls = []

    def handle(request):
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={
                "accessToken": "synthetic", "type": "bearer", "expiresIn": 21600,
            })
        if request.method == "GET":
            assert request.headers["x-polling-merchants"] == str(merchant)
            return httpx.Response(200, json=[event, {}, placed(uuid4(), event_id="evt_other")])
        assert stored_ids(tenant) == [event["id"]]
        ack_calls.append(json.loads(request.content))
        return httpx.Response(503 if len(ack_calls) == 1 else 202)

    with httpx.Client(transport=httpx.MockTransport(handle)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("client", SECRET))
        ingress = IfoodEventIngress(SessionLocal, {merchant: tenant})
        with pytest.raises(IfoodAPIError, match="acknowledgment: upstream_error"):
            ingress.poll(api)
        assert ingress.poll(api) == IfoodPollingResult(received=3, duplicates=1, rejected=2)

    assert ack_calls == [[{"id": "evt_test"}], [{"id": "evt_test"}]]


def test_lost_transaction_does_not_send_ack_and_replay_recovers(binding):
    merchant, tenant = binding
    event = placed(merchant)
    ack_calls = []

    class Transport:
        def poll_events(self, merchant_ids):
            return [event]

        def acknowledge_events(self, events):
            ack_calls.extend(events)

    @contextmanager
    def failing_session(**kwargs):
        with SessionLocal(**kwargs) as db:
            def commit():
                raise RuntimeError("simulated interruption before commit")

            db.commit = commit
            yield db

    with pytest.raises(RuntimeError, match="simulated interruption"):
        IfoodEventIngress(failing_session, {merchant: tenant}).poll(Transport())
    assert ack_calls == []
    assert stored_ids(tenant) == []
    assert IfoodEventIngress(SessionLocal, {merchant: tenant}).poll(Transport()).inserted == 1
    assert len(ack_calls) == 1
    assert stored_ids(tenant) == [event["id"]]


def test_ack_groups_committed_tenants_and_replays_after_partial_failure(binding):
    merchant, tenant = binding
    other_merchant, other_tenant = uuid4(), tenant + 1
    with SessionLocal(restaurante_id=other_tenant) as db:
        db.add(Restaurante(id=other_tenant, nome="Segunda loja Events", plano="pocket"))
        db.commit()

    first = placed(merchant, event_id="first")
    second = placed(other_merchant, event_id="second")
    calls = []

    class Transport:
        def poll_events(self, merchant_ids):
            return [first, second]

        def acknowledge_events(self, events):
            calls.append([event.event_id for event in events])
            durable_ids = set(stored_ids(tenant) + stored_ids(other_tenant))
            assert set(calls[-1]) <= durable_ids

    def fail_second_tenant(*, restaurante_id):
        if restaurante_id == other_tenant:
            raise RuntimeError("second tenant unavailable")
        return SessionLocal(restaurante_id=restaurante_id)

    bindings = {merchant: tenant, other_merchant: other_tenant}
    with pytest.raises(RuntimeError, match="second tenant unavailable"):
        IfoodEventIngress(fail_second_tenant, bindings).poll(Transport())
    assert calls == []
    assert stored_ids(tenant) == ["first"]
    assert stored_ids(other_tenant) == []

    result = IfoodEventIngress(SessionLocal, bindings).poll(Transport())
    assert result == IfoodPollingResult(received=2, inserted=1, duplicates=1)
    assert calls == [["first", "second"]]


def test_webhook_ingresses_only_authenticated_bound_merchants(binding):
    merchant, tenant = binding
    ingress = IfoodEventIngress(SessionLocal, {merchant: tenant})
    body, signature = signed(placed(merchant))
    with pytest.raises(IfoodWebhookRejected, match="invalid_signature"):
        ingress.accept_webhook(body, None, client_secret=SECRET)
    with pytest.raises(IfoodWebhookRejected, match="merchant_not_active"):
        ingress.accept_webhook(*signed(placed(uuid4())), client_secret=SECRET)
    assert stored_ids(tenant) == []
    assert ingress.accept_webhook(body, signature, client_secret=SECRET) is None
    assert ingress.accept_webhook(body, signature, client_secret=SECRET) is None
    assert stored_ids(tenant) == ["evt_test"]


def test_heartbeat_only_lists_active_merchants(binding):
    merchant, tenant = binding
    ingress = IfoodEventIngress(SessionLocal, {merchant: tenant})
    keepalive = {"id": "ping_test", "code": "KEEPALIVE", "fullCode": "KEEPALIVE"}
    with pytest.raises(IfoodWebhookRejected, match="granular_presence_required"):
        ingress.accept_webhook(*signed(keepalive), client_secret=SECRET)
    result = ingress.accept_webhook(
        *signed({**keepalive, "merchantIds": [str(uuid4()), str(merchant), str(merchant)]}),
        client_secret=SECRET,
    )
    assert result == {"merchantIds": [str(merchant)]}
    assert stored_ids(tenant) == []


def test_disconnected_binding_does_not_call_polling_transport():
    assert IfoodEventIngress(SessionLocal, {}).poll(None) == IfoodPollingResult()


def test_poll_only_marks_chunks_acknowledged_by_provider(binding, monkeypatch):
    merchant, tenant = binding
    events = [placed(merchant, event_id=f"evt_{i}") for i in range(3)]
    monkeypatch.setattr("app.services.ifood_event_ingress._ACK_BATCH_LIMIT", 2)

    class Transport:
        def poll_events(self, merchant_ids):
            return events

        def acknowledge_events(self, chunk):
            if chunk[0].event_id == "evt_2":
                raise RuntimeError("second chunk unavailable")

    with pytest.raises(RuntimeError, match="second chunk unavailable"):
        IfoodEventIngress(SessionLocal, {merchant: tenant}).poll(Transport())
    with SessionLocal(restaurante_id=tenant) as db:
        rows = db.scalars(select(IfoodInboxEvent)).all()
        assert len(rows) == 3
        assert {row.event_id for row in rows if row.acknowledged_at} == {"evt_0", "evt_1"}
