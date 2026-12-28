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


@pg17
def test_pg17_revocation_before_and_during_recovery_blocks_fetch_and_ingest(pg17_envs):
    from app.services.ifood_channel_settings import disconnect_ifood_channel
    from app.services.ifood_order_recovery import load_or_fetch_order
    from app.services.ifood_pilot import _require_only_binding

    sessions = pg17_envs["runtime_sessions"]
    cfg_a, prod_a = _pilot(pg17_envs["owner_sessions"], sessions)
    cfg_b, _ = _pilot(pg17_envs["owner_sessions"], sessions)
    rid_a, mid_a = cfg_a.restaurant_id, str(cfg_a.merchant_id)
    rid_b, mid_b = cfg_b.restaurant_id, str(cfg_b.merchant_id)

    with sessions(restaurante_id=rid_a) as db:
        assert db.scalar(text(
            "SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user, 'koma_app', 'member') "
            "FROM pg_roles WHERE rolname = current_user"
        ))
        assert db.scalar(text("SELECT row_security_active('ifood_order_recovery')"))

    # Seed recovery rows in two synthetic tenants; disconnecting A must only invalidate A.
    oid_a, oid_b = uuid4(), uuid4()
    now = datetime.now(timezone.utc)
    with sessions(restaurante_id=rid_a) as db:
        db.add(IfoodOrderRecovery(
            restaurante_id=rid_a, merchant_id=mid_a, order_id=str(oid_a),
            expires_at=now + timedelta(minutes=8), ciphertext="sealed-a",
        ))
        db.commit()
    with sessions(restaurante_id=rid_b) as db:
        db.add(IfoodOrderRecovery(
            restaurante_id=rid_b, merchant_id=mid_b, order_id=str(oid_b),
            expires_at=now + timedelta(minutes=8), ciphertext="sealed-b",
        ))
        db.commit()

    # 1) Revocation BEFORE recovery/fetch: disconnect invalidates A's ciphertext and consumer skips fetch.
    ev_before = _make_event(merchant_id=mid_a, order_id=str(oid_a))
    with sessions(restaurante_id=rid_a) as db:
        store_ifood_events(db, restaurant_id=rid_a, events=[ev_before])
        assert disconnect_ifood_channel(db, restaurant_id=rid_a) is True
        db.commit()
        assert db.get(IfoodOrderRecovery, (rid_a, mid_a, str(oid_a))).ciphertext is None
    with sessions(restaurante_id=rid_b) as db:
        assert db.get(IfoodOrderRecovery, (rid_b, mid_b, str(oid_b))).ciphertext == "sealed-b"

    before_calls = []
    with sessions(restaurante_id=rid_a) as db:
        claimed, = claim_due_events(db, restaurant_id=rid_a, merchant_id=mid_a, worker_id="rev-before")
        res = process_claimed_event(
            db, claimed,
            details_fetcher=lambda *a: before_calls.append(a) or pytest.fail("must not fetch after revocation"),
        )
        assert res.status == "needs_review"
        assert before_calls == []
        assert db.scalar(select(Comanda.id)) is None

    # 2) Revocation DURING fetch: binding deactivated while detail fetch is in flight blocks ingest.
    cfg_c, prod_c = _pilot(pg17_envs["owner_sessions"], sessions)
    rid_c, mid_c = cfg_c.restaurant_id, str(cfg_c.merchant_id)
    oid_c = uuid4()
    ev_during = _make_event(merchant_id=mid_c, order_id=str(oid_c))
    with sessions(restaurante_id=rid_c) as db:
        store_ifood_events(db, restaurant_id=rid_c, events=[ev_during])
        db.commit()

    during_calls = 0

    def revoke_mid_fetch(_provider, merchant, order):
        nonlocal during_calls
        during_calls += 1
        with sessions(restaurante_id=rid_c) as other_db:
            assert disconnect_ifood_channel(other_db, restaurant_id=rid_c) is True
            other_db.commit()
        return _make_intake(merchant_id=merchant, external_order_id=order, product_id=prod_c)

    with sessions(restaurante_id=rid_c) as db:
        claimed, = claim_due_events(db, restaurant_id=rid_c, merchant_id=mid_c, worker_id="rev-during")
        with pytest.raises(IfoodPilotBlocked):
            process_claimed_event(
                db, claimed,
                details_fetcher=revoke_mid_fetch,
                binding_guard=lambda s: _require_only_binding(s, cfg_c, lock=True),
                stop_on_error=(IfoodPilotBlocked,),
            )
        assert during_calls == 1
        assert db.scalar(select(Comanda.id)) is None


@pg17
def test_pg17_concurrent_workers_race_on_recovery_single_get_and_single_order(pg17_envs):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.services.ifood_order_recovery import load_or_fetch_order
    from app.services.ifood_pilot import _require_only_binding

    sessions = pg17_envs["runtime_sessions"]
    cfg, product = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, mid = cfg.restaurant_id, str(cfg.merchant_id)
    oid = uuid4()
    external_product = uuid4()
    raw_order = _build_raw_ifood_order(
        order_id=str(oid), merchant_uuid=cfg.merchant_id, prod_ext_uuid=external_product,
        prepaid=48, pending=0, methods=[{"value": 48, "method": "CREDIT", "type": "ONLINE"}],
    )

    class CountingApi:
        calls = 0

        def get_order(self, order_id, *, merchant_id):
            self.calls += 1
            return raw_order

    api = CountingApi()
    barrier = Barrier(2)

    def race_fetch(_):
        barrier.wait(timeout=10)
        try:
            return ("ok", load_or_fetch_order(
                sessions, config=cfg, order_id=oid, api=api,
                guard=lambda db: _require_only_binding(db, cfg, lock=True),
            ))
        except ValueError as exc:
            return ("fenced", str(exc))

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(race_fetch, (0, 1)))

    assert api.calls == 1
    ok_results = [payload for status, payload in results if status == "ok"]
    fenced_results = [reason for status, reason in results if status == "fenced"]
    assert len(ok_results) >= 1
    assert all(isinstance(r, dict) and r["id"] == str(oid) for r in ok_results)
    assert all(reason == "ifood_detail_unavailable_reconcile" for reason in fenced_results)
    # Subsequent retry reads the sealed projection without a second GET.
    restored = load_or_fetch_order(
        sessions, config=cfg, order_id=oid, api=api,
        guard=lambda db: _require_only_binding(db, cfg, lock=True),
    )
    assert api.calls == 1 and restored["id"] == str(oid)

    # Now race two workers claiming/consuming the same PLACED inbox event concurrently.
    ev = _make_event(merchant_id=mid, order_id=str(oid))
    with sessions(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[ev])
        db.commit()

    consume_barrier = Barrier(2)

    def race_consume(worker_name):
        consume_barrier.wait(timeout=10)
        with sessions(restaurante_id=rid) as db:
            return consume_tenant_inbox(
                db, restaurant_id=rid, merchant_id=mid, worker_id=worker_name,
                details_fetcher=lambda _p, m, o: _make_intake(merchant_id=m, external_order_id=o, product_id=product),
                binding_guard=lambda s: _require_only_binding(s, cfg, lock=True),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes_a, outcomes_b = list(pool.map(race_consume, ("w1", "w2")))

    all_outcomes = outcomes_a + outcomes_b
    assert len(all_outcomes) == 1
    assert all_outcomes[0].created is True
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(Comanda)).one().delivery_status == "pendente"
        assert db.scalars(select(IfoodOrderRecovery)).all() == []


@pg17
def test_pg17_replay_racing_with_commit_does_not_reserve_a_second_get(pg17_envs):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from app.services.ifood_order_recovery import load_or_fetch_order
    from app.services.ifood_pilot import _require_only_binding

    sessions = pg17_envs["runtime_sessions"]
    engine = pg17_envs["runtime_engine"]
    cfg, product = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, mid, oid = cfg.restaurant_id, str(cfg.merchant_id), uuid4()
    reads = []

    class Api:
        def get_order(self, order_id, *, merchant_id):
            reads.append(order_id)
            return _build_raw_ifood_order(
                order_id=str(order_id), merchant_uuid=merchant_id, prod_ext_uuid=uuid4(),
                prepaid=48, pending=0, methods=[{"value": 48, "method": "CREDIT", "type": "ONLINE"}],
            )

    def guard(db):
        return _require_only_binding(db, cfg, lock=True)

    def fetch():
        return load_or_fetch_order(sessions, config=cfg, order_id=oid, api=Api(), guard=guard)

    assert fetch()["id"] == str(oid)
    with sessions(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[_make_event(merchant_id=mid, order_id=str(oid))])
        db.commit()

    # The first worker commits both the reference and the recovery deletion
    # just as the replay is about to reserve its detail. No sleeps or polling.
    reserving, completed = Event(), Event()

    def pause_replay(conn, cursor, statement, parameters, context, many):
        if statement.startswith("INSERT INTO ifood_order_recovery"):
            reserving.set()
            assert completed.wait(10)

    event.listen(engine, "before_cursor_execute", pause_replay)
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            replay = pool.submit(fetch)
            try:
                assert reserving.wait(10)
                with sessions(restaurante_id=rid) as db:
                    outcome, = consume_tenant_inbox(
                        db, restaurant_id=rid, merchant_id=mid, worker_id="original",
                        details_fetcher=lambda _, m, o: _make_intake(
                            merchant_id=m, external_order_id=o, product_id=product,
                        ),
                        binding_guard=guard,
                    )
                    assert outcome.created
            finally:
                completed.set()
            result = replay.result(timeout=10)
    finally:
        event.remove(engine, "before_cursor_execute", pause_replay)

    assert len(reads) == 1
    assert result is None
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(Comanda)).one().delivery_status == "pendente"
        assert not db.scalar(select(IfoodOrderRecovery.order_id))


@pg17
def test_pg17_offline_purge_delay_and_qa_watchdog_alert(pg17_envs, tmp_path, monkeypatch):
    from app.services.ifood_order_recovery import expire_recoveries
    from scripts import ifood_recovery_maintenance as maintenance

    sessions = pg17_envs["runtime_sessions"]
    cfg_a, _ = _pilot(pg17_envs["owner_sessions"], sessions)
    cfg_b, _ = _pilot(pg17_envs["owner_sessions"], sessions)
    rid_a, mid_a = cfg_a.restaurant_id, str(cfg_a.merchant_id)
    rid_b, mid_b = cfg_b.restaurant_id, str(cfg_b.merchant_id)
    oid_a, oid_b = uuid4(), uuid4()

    t0 = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
    expires_at = t0 + timedelta(minutes=8)
    with sessions(restaurante_id=rid_a) as db:
        db.add(IfoodOrderRecovery(
            restaurante_id=rid_a, merchant_id=mid_a, order_id=str(oid_a),
            expires_at=expires_at, ciphertext="sealed-tenant-a",
        ))
        db.commit()
    with sessions(restaurante_id=rid_b) as db:
        db.add(IfoodOrderRecovery(
            restaurante_id=rid_b, merchant_id=mid_b, order_id=str(oid_b),
            expires_at=expires_at, ciphertext="sealed-tenant-b",
        ))
        db.commit()

    # Importer stopped: at expires_at + 1s, ciphertext is still present until maintenance runs.
    monkeypatch.delenv("KOMA_IFOOD_PILOT_ENABLED", raising=False)
    with sessions(restaurante_id=rid_a) as db:
        assert db.get(IfoodOrderRecovery, (rid_a, mid_a, str(oid_a))).ciphertext == "sealed-tenant-a"

    # Simulated 3-minute cron interval: maintenance runs 90s after expiry (delay = 90s <= 180s).
    t_purge = expires_at + timedelta(seconds=90)
    monkeypatch.setattr(maintenance, "_now", lambda: t_purge)

    class ClockAtPurge(datetime):
        @classmethod
        def now(cls, tz=None):
            return t_purge if tz else t_purge.replace(tzinfo=None)

    monkeypatch.setattr("app.services.ifood_order_recovery.datetime", ClockAtPurge)

    def run_pg17_purge(_argv):
        with sessions(restaurante_id=rid_a) as db:
            removed = expire_recoveries(db, cfg_a)
            db.commit()
        print(json.dumps({"expired_projections": removed}))
        return 0

    state_file = tmp_path / "b7-purge-state.json"
    run_result = maintenance.run_once(state_file, cfg_a, purge=run_pg17_purge)
    assert run_result == {"status": "execution_completed", "expired_projections": 1}
    assert (t_purge - expires_at).total_seconds() == 90.0

    # Verify RLS isolation: A purged (marker kept with ciphertext=None), B untouched.
    with sessions(restaurante_id=rid_a) as db:
        rec_a = db.get(IfoodOrderRecovery, (rid_a, mid_a, str(oid_a)))
        assert rec_a is not None and rec_a.ciphertext is None
    with sessions(restaurante_id=rid_b) as db:
        rec_b = db.get(IfoodOrderRecovery, (rid_b, mid_b, str(oid_b)))
        assert rec_b is not None and rec_b.ciphertext == "sealed-tenant-b"

    # Watchdog healthy right after run, alerts (execution_missing / exit 1) if next run is missed.
    assert maintenance.check_freshness(state_file, cfg_a, max_age_seconds=180) == {"status": "execution_completed"}
    monkeypatch.setattr(maintenance, "_now", lambda: t_purge + timedelta(seconds=181))
    assert maintenance.check_freshness(state_file, cfg_a, max_age_seconds=180) == {"status": "execution_missing"}
    assert maintenance.main([
        "check", "--restaurant-id", str(rid_a), "--merchant-id", mid_a,
        "--state-file", str(state_file), "--max-age-seconds", "180",
    ]) == 1


@pg17
def test_pg17_concluded_and_ack_survive_restart_and_redelivery(pg17_envs):
    """A separate PG connection sees the envelope before ACK and the receipt after success."""
    from app.models import Pagamento

    sessions = pg17_envs["runtime_sessions"]
    cfg, product = _pilot(pg17_envs["owner_sessions"], sessions)
    rid, merchant = cfg.restaurant_id, str(cfg.merchant_id)
    placed, external_product = _placed(cfg), uuid4()
    mapping = IfoodCatalogMapping(rid, cfg.merchant_id, (IfoodCatalogLink((external_product,), product),))
    ack_attempts, detail_reads = [], []
    # Hold this connection while the worker commits on another one.
    with sessions(restaurante_id=rid) as observer:
        assert observer.scalar(text("SELECT row_security_active('ifood_inbox_events')"))

        def transport(request):
            path = request.url.path
            if path.endswith("oauth/token"):
                return _token()
            if path.endswith(":polling"):
                return httpx.Response(200, json=[current])
            if path.endswith("/acknowledgment"):
                assert request.method == "POST"
                assert json.loads(request.content) == [{"id": current["id"]}]
                observer.expire_all()
                row = observer.get(IfoodInboxEvent, (rid, merchant, current["id"]))
                assert row is not None and row.full_code == current["fullCode"]
                assert row.order_id == placed["orderId"]
                if row.full_code not in ack_attempts:
                    assert row.acknowledged_at is None
                ack_attempts.append(row.full_code)
                if row.full_code == "CONCLUDED" and ack_attempts.count("CONCLUDED") == 1:
                    return httpx.Response(503)
                return httpx.Response(202)
            assert request.method == "GET" and path.endswith(placed["orderId"])
            detail_reads.append(path)
            payload = _build_raw_ifood_order(
                order_id=placed["orderId"], merchant_uuid=cfg.merchant_id, prod_ext_uuid=external_product,
                prepaid=48, pending=0, methods=[{"value": 48, "method": "PIX", "type": "ONLINE"}],
            )
            payload["delivery"]["deliveredBy"] = "IFOOD"
            return httpx.Response(200, json=payload)

        def cycle():
            with httpx.Client(transport=httpx.MockTransport(transport)) as http:
                api = IfoodAPI(http, IfoodApplicationCredentials("fixture", "synthetic"))
                return run_ifood_pilot_cycle(
                    sessions, config=cfg, mapping=mapping, api=api, worker_id=f"qa-{uuid4()}",
                )

        current = placed
        assert cycle()[1][0].created
        for minute, (code, full_code) in enumerate((
            ("CFM", "CONFIRMED"), ("PRS", "PREPARATION_STARTED"), ("RTP", "READY_TO_PICKUP"),
            ("DSP", "DISPATCHED"), ("CON", "CONCLUDED"),
        ), start=1):
            current = {**placed, "id": str(uuid4()), "code": code, "fullCode": full_code,
                       "createdAt": f"2026-12-21T13:0{minute}:00Z"}
            if full_code == "CONCLUDED":
                with pytest.raises(IfoodAPIError, match="acknowledgment: upstream_error"):
                    cycle()
                key = (rid, merchant, current["id"])
                with sessions(restaurante_id=rid) as db:
                    row = db.get(IfoodInboxEvent, key)
                    assert row.acknowledged_at is None and row.processing_status == "pending"
                    assert db.scalars(select(Comanda)).one().delivery_status == "transito"
            polled, results = cycle()
            assert polled.duplicates == int(full_code == "CONCLUDED")
            assert len(results) == 1 and results[0].status == "completed"

        with sessions(restaurante_id=rid) as db:
            row = db.get(IfoodInboxEvent, key)
            assert row.full_code == "CONCLUDED" and row.processing_status == "completed"
            assert row.received_at <= row.acknowledged_at <= row.completed_at
            first_receipt = row.acknowledged_at
        polled, results = cycle()
        assert polled.duplicates == 1 and not results

    with sessions(restaurante_id=rid) as db:
        assert db.get(IfoodInboxEvent, key).acknowledged_at == first_receipt
        receipts = db.scalars(select(IfoodInboxEvent.acknowledged_at)).all()
        assert len(receipts) == 6 and all(receipts)
        assert db.scalars(select(Comanda)).one().delivery_status == "finalizado"
        assert db.scalar(select(Pagamento.id)) is None
    assert len(detail_reads) == 1 and ack_attempts.count("CONCLUDED") == 3
