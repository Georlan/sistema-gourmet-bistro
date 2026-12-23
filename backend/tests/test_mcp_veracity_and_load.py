"""Veracity envelope, pool timeout window fix, singleflight coalescing, and 5/10/20-agent load tests."""

from __future__ import annotations

import threading
import time
from datetime import UTC, datetime
from types import SimpleNamespace

import anyio
import pytest
from app.database import Base
from app.database_diagnostics import PoolTelemetry
from app.mcp_db_guard import clear_mcp_cache, run_protected_db_read
from app.mcp_health import build_in_memory_system_health
from app.mcp_ops_queries import get_checkout_outcomes, get_print_flow_summary
from app.mcp_veracity import (
    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
    CLAIMED_PIX_NOT_SETTLED,
    DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
    LIMITATION_DESCRIPTIONS,
    LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
    MERGED_PR_NOT_DEPLOYED,
    PRINT_JOB_NOT_PHYSICAL_PAPER,
    SAAS_BILLING_NOT_CONSUMER_PAYMENT,
    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
    VERIFICATION_STATES,
    ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
    attach_veracity_envelope,
)
from app.models import Comanda
from sqlalchemy import create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import QueuePool
from test_engineering_mcp import seed_mcp_ops_fixture


def test_veracity_envelope_supports_all_eight_states_and_nine_limitations():
    all_limitations = (
        PRINT_JOB_NOT_PHYSICAL_PAPER,
        SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
        ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
        CLAIMED_PIX_NOT_SETTLED,
        MERGED_PR_NOT_DEPLOYED,
        DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
        CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
        LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
        SAAS_BILLING_NOT_CONSUMER_PAYMENT,
    )
    assert len(all_limitations) == 9
    assert set(LIMITATION_DESCRIPTIONS) == set(all_limitations)

    required_keys = {
        "tool",
        "observed_state",
        "verification_status",
        "observed_at",
        "environment",
        "published_sha",
        "catalog_version",
        "information_source",
        "authorized_scope",
        "queried_window",
        "verifiable_evidence",
        "coverage",
        "limitations",
        "cache",
        "divergences",
        "next_verification",
    }

    for state in sorted(VERIFICATION_STATES):
        base: dict[str, object] = {"status": "normal"}
        if state == "permission_denied":
            base = {"status": "permission_denied", "error": {"code": "FORBIDDEN"}}
        elif state == "source_unavailable":
            base = {"status": "unknown", "error": {"code": "TIMEOUT"}}
        elif state == "not_verified":
            base = {"state": "not_verified"}
        elif state == "no_data_in_coverage":
            base = {"state": "no_data"}
        elif state == "source_divergence":
            base = {"status": "degraded", "divergences": [{"field": "invoice"}]}

        wrapped = attach_veracity_envelope(
            base,
            tool_name="ops_test",
            information_source=["postgresql_readonly_rls"],
            verification_status=state,
            limitations=all_limitations,
            window_minutes=60,
            tenant_id=101,
        )
        veracity = wrapped["veracity"]
        assert required_keys <= set(veracity)
        assert veracity["verification_status"] == state
        assert len(veracity["limitations"]) == 9


def test_pool_telemetry_distinguishes_historical_timeouts_from_active_degradation(monkeypatch):
    class _FakePool(QueuePool):
        def __init__(self, size_val: int, checked_out_val: int):
            self._size_val = size_val
            self._checked_out_val = checked_out_val

        def size(self):
            return self._size_val

        def checkedout(self):
            return self._checked_out_val

        def overflow(self):
            return 0

    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("ENABLE_OUTBOX_WORKER", "true")

    pool = _FakePool(5, 0)
    telemetry = PoolTelemetry(pool)
    telemetry.record_wait(212.77, slow=False, timed_out=True)
    # Simulate a historical timeout 20 minutes ago (beyond 15-minute active window)
    telemetry._timeout_timestamps[0] = time.monotonic() - 1200.0
    pool._koma_pool_telemetry = telemetry

    engine = SimpleNamespace(pool=pool, dialect=SimpleNamespace(name="postgresql"))
    ws = SimpleNamespace(
        bus=SimpleNamespace(ready=SimpleNamespace(is_set=lambda: True), generation=1, instance_id="inst-1"),
        active_connections={},
    )
    worker = SimpleNamespace(is_running=True, worker_id="w-1")

    health = build_in_memory_system_health(
        target_engine=engine,
        ws_manager=ws,
        outbox_worker=worker,
        commit="d6d0faa5",
    )
    assert health["overall_status"] == "normal"
    assert health["flows"]["db_pool"]["status"] == "normal"
    assert health["flows"]["db_pool"]["historical_timeouts_only"] is True
    assert health["flows"]["db_pool"]["metrics"]["wait_timeouts_total"] == 1
    assert health["flows"]["db_pool"]["metrics"]["wait_timeouts_recent_15m"] == 0

    # A fresh timeout within 15m triggers degraded immediately
    telemetry.record_wait(350.0, slow=False, timed_out=True)
    degraded = build_in_memory_system_health(
        target_engine=engine,
        ws_manager=ws,
        outbox_worker=worker,
        commit="d6d0faa5",
    )
    assert degraded["overall_status"] == "degraded"
    assert degraded["flows"]["db_pool"]["status"] == "degraded"
    assert degraded["flows"]["db_pool"]["metrics"]["wait_timeouts_recent_15m"] == 1


@pytest.mark.parametrize("agent_count", [5, 10, 20])
def test_concurrent_mcp_agents_with_restaurant_traffic_coalesce_and_stay_fast(tmp_path, agent_count):
    clear_mcp_cache()
    db_file = tmp_path / f"load_{agent_count}.db"
    local_engine = create_engine(
        f"sqlite:///{db_file}",
        connect_args={"check_same_thread": False, "timeout": 30.0},
    )
    Base.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)

    now = datetime(2026, 12, 7, 13, 30, 0, tzinfo=UTC)
    with LocalSession() as seed_db:
        seed_mcp_ops_fixture(seed_db, now)

    restaurant_errors: list[str] = []
    restaurant_writes = 0
    write_lock = threading.Lock()
    stop_traffic = threading.Event()

    def _restaurant_worker():
        nonlocal restaurant_writes
        seq = 100
        while not stop_traffic.is_set():
            seq += 1
            try:
                with LocalSession() as wdb:
                    wdb.add(
                        Comanda(
                            id=f"load-{agent_count}-{seq}",
                            restaurante_id=101,
                            garcom_id="u-101",
                            numero_pedido=seq,
                            tipo="Delivery",
                            delivery_status="aceito",
                            online_payment_status="approved",
                            criado_em=now.replace(tzinfo=None),
                            onboarding_test=False,
                        )
                    )
                    wdb.commit()
                with write_lock:
                    restaurant_writes += 1
            except SQLAlchemyError as exc:  # pragma: no cover - regression failure capture
                restaurant_errors.append(str(exc))
            time.sleep(0.01)

    traffic_thread = threading.Thread(target=_restaurant_worker, daemon=True)
    traffic_thread.start()

    latencies_ms: list[float] = []
    mcp_results: list[dict[str, object]] = []
    db_executions = 0

    def _query_print(db):
        nonlocal db_executions
        db_executions += 1
        return get_print_flow_summary(db, now=now)

    def _query_checkout(db):
        return get_checkout_outcomes(db, window_minutes=60, now=now)

    async def _run_wave():
        async def _agent_call(idx: int):
            started = time.perf_counter()
            if idx % 2 == 0:
                res = await run_protected_db_read(
                    f"load-print-{agent_count}",
                    _query_print,
                    session_factory=LocalSession,
                )
            else:
                res = await run_protected_db_read(
                    f"load-checkout-{agent_count}",
                    _query_checkout,
                    session_factory=LocalSession,
                )
            latencies_ms.append(round((time.perf_counter() - started) * 1000, 2))
            mcp_results.append(res)

        async with anyio.create_task_group() as tg:
            for i in range(agent_count):
                tg.start_soon(_agent_call, i)

    try:
        anyio.run(_run_wave)
    finally:
        stop_traffic.set()
        traffic_thread.join(timeout=2.0)
        local_engine.dispose()

    assert not restaurant_errors
    assert restaurant_writes >= 1
    assert len(mcp_results) == agent_count
    assert all("error" not in item for item in mcp_results)
    # Singleflight guarantees at most 1 DB execution for the print read key across all agents
    assert db_executions == 1
    assert max(latencies_ms) < 2000.0
