"""B7 supervised poller. No provider network, including in the PostgreSQL tests."""

from datetime import datetime, timedelta, timezone
import json
import os
import sys
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import create_engine, event, select, text

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogLink, IfoodCatalogMapping
from app.application.orders.marketplace_ingress import MarketplaceIngressService
from app.database import SessionLocal
from app.models import Comanda, IfoodInboxEvent, IfoodOrderRecovery, MarketplaceMerchantBinding
from app.services.ifood_inbox import store_ifood_events
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, run_ifood_pilot_cycle
from app.services.ifood_pilot_lock import exclusive_ifood_poller
from app.services.marketplace_inbox_consumer import claim_due_events, consume_tenant_inbox, process_claimed_event
from scripts import run_ifood_pilot as runner

from test_ifood_payment_ingest_to_caixa import _build_raw_ifood_order
from test_marketplace_inbox_consumer import (
    _make_event, _make_intake, _new_rid, _seed_tenant, pg17_envs,
)


pg17 = pytest.mark.skipif(
    not os.getenv("KOMA_IFOOD_PG_TEST_URL") or not os.getenv("KOMA_IFOOD_PG_RUNTIME_TEST_URL"),
    reason="PostgreSQL 17 descartável com role de aplicação",
)


def _pilot(seed, sessions):
    cfg = IfoodPilotConfig(_new_rid(), uuid4(), enabled=True)
    env = _seed_tenant(seed, rid=cfg.restaurant_id, merchant_id=str(cfg.merchant_id))
    with sessions(restaurante_id=cfg.restaurant_id) as db:
        binding = db.get(MarketplaceMerchantBinding, env["binding_id"])
        binding.authorization_status = "authorized"
        binding.authorized_modules = {"events": True, "order": True}
        db.commit()
    return cfg, env["prod_id"]


def _placed(cfg):
    return {
        "id": str(uuid4()), "orderId": str(uuid4()), "merchantId": str(cfg.merchant_id),
        "code": "PLC", "fullCode": "PLACED", "createdAt": "2026-12-21T13:00:00Z",
    }


def _token():
    return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})


def test_supervised_runner_does_not_fall_back_to_local_lock_on_sqlite():
    with pytest.raises(IfoodPilotBlocked, match="pilot_postgres_required"):
        with exclusive_ifood_poller(create_engine("sqlite://"), uuid4()):
            pytest.fail("Sem PostgreSQL o runner deve parar.")


@pytest.mark.parametrize("status", [401, 403, 429])
def test_detail_denial_or_rate_limit_after_ack_stops_the_batch(status):
    cfg, _ = _pilot(SessionLocal, SessionLocal)
    batch = [_placed(cfg), _placed(cfg)]
    calls = []

    def transport(request):
        path = request.url.path
        if path.endswith("oauth/token"):
            return _token()
        if path.endswith(":polling"):
            return httpx.Response(200, json=batch)
        if path.endswith("/acknowledgment"):
            assert len(json.loads(request.content)) == 2
            calls.append("ack")
            return httpx.Response(202)
        calls.append(path)
        return httpx.Response(status, headers={"Retry-After": "123"})

    start = datetime.now(timezone.utc)
    with httpx.Client(transport=httpx.MockTransport(transport)) as client:
        api = IfoodAPI(client, IfoodApplicationCredentials("fixture", "synthetic"))
        with pytest.raises(IfoodAPIError) as stopped:
            run_ifood_pilot_cycle(SessionLocal, config=cfg, mapping=None, api=api, worker_id="test")
    assert stopped.value.status == status
    assert calls[0] == "ack"
    assert len(calls[1:]) == (2 if status == 401 else 1)
    assert len(set(calls[1:])) == 1  # Never attempted the second order.
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        assert not db.scalar(select(Comanda.id))
        failed = db.scalars(select(IfoodInboxEvent).where(IfoodInboxEvent.last_error.is_not(None))).one()
        if status == 429:
            assert failed.processing_status == "pending"
            assert failed.next_attempt_at.replace(tzinfo=timezone.utc) >= start + timedelta(seconds=123)
        else:
            assert failed.processing_status == "needs_review"


@pytest.mark.parametrize("scenario", ["new", "elapsed", "wrong_operation"])
def test_404_retry_window_is_limited_to_order_detail(scenario):
    cfg, _ = _pilot(SessionLocal, SessionLocal)
    calls = []
    now = datetime.now(timezone.utc)
    operation = "polling" if scenario == "wrong_operation" else "order"

    def fetch(*args):
        calls.append(args)
        raise IfoodAPIError(operation, "not_found", status=404)

    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        store_ifood_events(db, restaurant_id=cfg.restaurant_id, events=[_make_event(merchant_id=str(cfg.merchant_id))])
        db.commit()

        def cycle(seconds):
            return consume_tenant_inbox(
                db, restaurant_id=cfg.restaurant_id, worker_id="worker", details_fetcher=fetch,
                max_attempts=20, now=now + timedelta(seconds=seconds),
            )[0].status

        if scenario == "wrong_operation":
            assert cycle(0) == "needs_review"
        elif scenario == "elapsed":
            assert cycle(0) == "retry_scheduled"
            assert cycle(601) == "needs_review" and len(calls) == 1
        else:
            assert [cycle(t) for t in (0, 10, 30, 70, 150)] == ["retry_scheduled"] * 4 + ["dead_letter"]
            assert len(calls) == 5


@pg17
def test_pg17_lease_reclaim_fences_old_worker_with_same_name(pg17_envs):
    sessions = pg17_envs["runtime_sessions"]
    cfg, prod = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, mid = cfg.restaurant_id, str(cfg.merchant_id)
    now = datetime.now(timezone.utc)
    stale_merchant = _make_event(merchant_id=str(uuid4()))
    with sessions(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[stale_merchant, _make_event(merchant_id=mid)])
        db.commit()

        def claim(seconds):
            return claim_due_events(db, restaurant_id=rid, merchant_id=mid, worker_id="same",
                                    now=now + timedelta(seconds=seconds))

        old, = claim(0)
        assert claim(59) == []
        new, = claim(61)
        assert old.event_id == new.event_id

        def fetch(_, merchant, order):
            return _make_intake(merchant_id=merchant, external_order_id=order, product_id=prod)

        assert process_claimed_event(db, old, details_fetcher=fetch).status == "lease_lost"
        assert not db.scalar(select(Comanda.id))
        assert process_claimed_event(db, new, details_fetcher=fetch).created
        assert db.get(IfoodInboxEvent, (rid, stale_merchant.merchant_id, stale_merchant.event_id)).attempts == 0


@pg17
def test_pg17_runner_lock_loss_before_ack_restart_and_new_event_id(pg17_envs, monkeypatch, tmp_path, capsys):
    engine = pg17_envs["runtime_engine"]
    sessions = pg17_envs["runtime_sessions"]
    cfg, product = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, mid = cfg.restaurant_id, str(cfg.merchant_id)
    placed = _placed(cfg)
    product_id = uuid4()
    mapping = tmp_path / "synthetic.json"
    mapping.write_text(json.dumps({"restaurant_id": rid, "merchant_id": mid,
                                   "links": [{"path": [str(product_id)], "local_id": product}]}))
    monkeypatch.setattr(sys, "argv", ["runner", "--catalog", str(mapping), "--lock-file", str(tmp_path / "a.lock")])
    monkeypatch.setattr(runner, "engine", engine)
    monkeypatch.setattr(runner, "SessionLocal", sessions)
    monkeypatch.setattr(IfoodPilotConfig, "from_environment", lambda: cfg)
    calls, owners = [], []

    @event.listens_for(engine, "before_cursor_execute")
    def capture(conn, cursor, statement, parameters, context, many):
        if "pg_try_advisory_xact_lock" in statement:
            owners.append(conn)

    def transport(req):
        path = req.url.path
        calls.append(path)
        if path.endswith("oauth/token"):
            return _token()
        if path.endswith(":polling"):
            if sum(p.endswith(":polling") for p in calls) == 1:
                # Drop the lock socket during the first GET. Inbox commit uses a different connection.
                owners[-1].connection.driver_connection.close()
            return httpx.Response(200, json=[placed])
        if path.endswith("/acknowledgment"):
            with sessions(restaurante_id=rid) as db:
                assert db.get(IfoodInboxEvent, (rid, mid, placed["id"])) is not None
            return httpx.Response(202)
        assert path.endswith(placed["orderId"])
        return httpx.Response(200, json=_build_raw_ifood_order(
            order_id=placed["orderId"], merchant_uuid=cfg.merchant_id, prod_ext_uuid=product_id,
            prepaid=48, pending=0, methods=[{"value": 48, "method": "CREDIT", "type": "ONLINE"}],
        ))

    def api(*, before_request):
        return IfoodAPI(httpx.Client(transport=httpx.MockTransport(transport)),
                        IfoodApplicationCredentials("fixture", "synthetic"), before_request=before_request)

    monkeypatch.setattr(runner, "application_api", api)
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT row_security_active('ifood_inbox_events')"))
    with exclusive_ifood_poller(engine, cfg.merchant_id) as guard:
        assert runner.main() == 1 and "pilot_already_running" in capsys.readouterr().out
        assert not calls
        guard()
    assert engine.pool.checkedout() == 0
    assert runner.main() == 1 and "pilot_lock_lost" in capsys.readouterr().out
    assert len(calls) == 2 and calls[-1].endswith(":polling")
    assert engine.pool.checkedout() == 0
    assert runner.queue_snapshot(cfg)["pending"]["count"] == 1
    waits = []

    def wait(seconds):
        waits.append(seconds)
        placed["id"] = str(uuid4())
        with pytest.raises(IfoodPilotBlocked, match="pilot_already_running"):
            with exclusive_ifood_poller(engine, cfg.merchant_id):
                pytest.fail("A exclusividade deve continuar entre ciclos")

    monkeypatch.setattr(runner, "monotonic", lambda: 5.0)
    monkeypatch.setattr(runner, "sleep", wait)
    monkeypatch.setattr(sys, "argv", [*sys.argv, "--cycles", "2"])
    assert runner.main() == 0
    assert waits == [30]
    first, second = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.startswith('{"poll"')]
    assert first["poll"]["duplicates"] == first["created"] == 1 and first["queue"] == {}
    assert second["deduplicated_orders"] == 1
    assert sum(p.endswith("oauth/token") for p in calls) == 2  # one per process, not per cycle
    assert sum(p.endswith(placed["orderId"]) for p in calls) == 1
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(Comanda)).one().delivery_status == "pendente"
        assert db.scalars(select(IfoodOrderRecovery)).all() == []
    assert engine.pool.checkedout() == 0


def test_commercial_runner_cannot_bypass_preflight_with_a_file(monkeypatch, tmp_path, capsys):
    cfg = IfoodPilotConfig(_new_rid(), uuid4(), enabled=True, environment="production", detail_recovery_verified=True)
    monkeypatch.setattr(IfoodPilotConfig, "from_environment", lambda: cfg)
    monkeypatch.setattr(sys, "argv", ["runner", "--catalog", "never-read.json", "--lock-file", str(tmp_path / "b")])
    monkeypatch.setattr(runner, "application_api", lambda **_: pytest.fail("No transport allowed"))
    assert runner.main() == 1
    assert "production_database_catalog_required" in capsys.readouterr().out


@pg17
def test_pg17_crash_after_detail_reuses_ciphertext_without_another_get(pg17_envs, monkeypatch):
    sessions = pg17_envs["runtime_sessions"]
    cfg, product = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, mid = cfg.restaurant_id, str(cfg.merchant_id)
    placed, external_product = _placed(cfg), uuid4()
    mapping = IfoodCatalogMapping(rid, cfg.merchant_id, (IfoodCatalogLink((external_product,), product),))
    detail_reads = []

    class Crash(BaseException):
        pass

    def transport(req):
        path = req.url.path
        if path.endswith("oauth/token"):
            return _token()
        if path.endswith(":polling"):
            return httpx.Response(204) if detail_reads else httpx.Response(200, json=[placed])
        if path.endswith("/acknowledgment"):
            return httpx.Response(202)
        assert path.endswith(placed["orderId"])
        detail_reads.append(path)
        return httpx.Response(200, json=_build_raw_ifood_order(
            order_id=placed["orderId"], merchant_uuid=cfg.merchant_id, prod_ext_uuid=external_product,
            prepaid=0, pending=48, methods=[{"value": 48, "method": "CASH", "type": "OFFLINE"}],
        ))

    def run():
        with (
            exclusive_ifood_poller(pg17_envs["runtime_engine"], cfg.merchant_id) as guard,
            httpx.Client(transport=httpx.MockTransport(transport)) as client,
        ):
            api = IfoodAPI(client, IfoodApplicationCredentials("fixture", "synthetic"), before_request=guard)
            return run_ifood_pilot_cycle(
                sessions, config=cfg, mapping=mapping, api=api, worker_id="restart", check_lock=guard,
            )

    def crash(*args, **kwargs):
        raise Crash()

    with monkeypatch.context() as patch:
        patch.setattr(MarketplaceIngressService, "ingest_order", crash)
        with pytest.raises(Crash):
            run()
    with sessions(restaurante_id=rid) as db:
        assert db.scalar(select(Comanda.id)) is None
        sealed = db.scalars(select(IfoodOrderRecovery)).one()
        assert sealed.ciphertext and "Cliente QA" not in sealed.ciphertext
        row = db.get(IfoodInboxEvent, (rid, mid, placed["id"]))
        assert row.processing_status == "processing"
        row.locked_at -= timedelta(seconds=61)
        db.commit()

    polled, outcomes = run()
    assert polled.received == 0 and len(outcomes) == 1 and outcomes[0].created
    assert len(detail_reads) == 1
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(Comanda)).one().delivery_status == "pendente"
        assert db.scalars(select(IfoodOrderRecovery)).all() == []
        assert db.get(IfoodInboxEvent, (rid, mid, placed["id"])).processing_status == "completed"
