"""Testes de confiabilidade de workers, conectores (PostHog/Resend) e alertas com limiar."""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.integrations.posthog_client import PostHogClient
from app.mcp_health import build_in_memory_system_health
from app.routes import super_admin_integrations
from app.services import signup_notifications, worker_telemetry
from app.services.online_payments import reconciliation_worker
from app.services.outbox.worker import OutboxWorker
from app.services.sanitized_ops_notifier import clear_ops_alert_cooldowns


@pytest.fixture(autouse=True)
def _clean_telemetry():
    worker_telemetry.reset_worker_telemetry()
    clear_ops_alert_cooldowns()
    yield
    worker_telemetry.reset_worker_telemetry()
    clear_ops_alert_cooldowns()


def test_worker_cycle_threshold_alerts_deduplicate_and_recover(monkeypatch):
    dispatched: list[dict] = []

    def _fake_notify(**kwargs):
        dispatched.append(kwargs)
        return {"sent": True, "channels": ["slack"]}

    monkeypatch.setattr(worker_telemetry, "notify_ops_channels", _fake_notify)

    # Falhas abaixo do limiar (< 3) não disparam alerta ruidoso.
    s1 = worker_telemetry.record_worker_cycle("outbox_worker", ok=False, duration_ms=12.0, error_code="OperationalError")
    s2 = worker_telemetry.record_worker_cycle("outbox_worker", ok=False, duration_ms=15.0, error_code="OperationalError")
    assert s1["status"] == "transient_error"
    assert s2["consecutive_failures"] == 2
    assert dispatched == []

    # Na 3a falha consecutiva, entra em degraded e alerta uma vez.
    s3 = worker_telemetry.record_worker_cycle("outbox_worker", ok=False, duration_ms=18.0, error_code="CPF 123.456.789-00 token=secret123456")
    assert s3["status"] == "degraded"
    assert len(dispatched) == 1
    assert dispatched[0]["event_type"] == "WORKER_DEGRADED"
    assert "123.456.789-00" not in str(dispatched[0])
    assert "secret123456" not in str(dispatched[0])

    # Recuperação zera a sequência de falhas.
    ok_snap = worker_telemetry.record_worker_cycle("outbox_worker", ok=True, duration_ms=5.0)
    assert ok_snap["status"] == "normal"
    assert ok_snap["consecutive_failures"] == 0

    health = worker_telemetry.get_worker_and_connector_health()
    assert health["pii_included"] is False
    assert health["workers"]["outbox_worker"]["p95_ms"] >= 5.0


def test_posthog_health_records_explicit_connector_states_and_logs_without_secrets(caplog, monkeypatch):
    dispatched: list[dict] = []
    monkeypatch.setattr(worker_telemetry, "notify_ops_channels", lambda **kw: dispatched.append(kw) or {"sent": True})

    # 1. Sem api_key: estado explicito 'unverified' (ausencia de dado != conectado)
    unverified_client = PostHogClient(project_token="phc_public")
    res_unverified = asyncio.run(unverified_client.check_health())
    assert res_unverified["status"] == "unverified"
    snap = worker_telemetry.get_worker_and_connector_health()
    assert snap["connectors"]["posthog"]["status"] == "unverified"
    assert snap["connectors"]["posthog"]["last_error_code"] == "missing_api_key"
    assert dispatched == []

    # 2. Falha de rede com api_key: loga warning sanitizado e marca 'unavailable'
    failing_client = PostHogClient(api_key="dummy-test-key")
    with caplog.at_level(logging.WARNING, logger="PostHogClient"):
        with patch("httpx.AsyncClient.get", new=AsyncMock(side_effect=httpx.ConnectError("dummy-test-key"))):
            for _ in range(3):
                res_err = asyncio.run(failing_client.check_health())
                assert res_err["status"] == "disconnected"

    assert "dummy-test-key" not in caplog.text
    assert "PostHog health probe unavailable" in caplog.text
    snap = worker_telemetry.get_worker_and_connector_health()
    assert snap["connectors"]["posthog"]["status"] == "unavailable"
    assert snap["connectors"]["posthog"]["consecutive_failures"] == 3
    assert len(dispatched) == 1
    assert dispatched[0]["event_type"] == "CONNECTOR_UNAVAILABLE"

    # 3. Sistema em memória reflete conector degradado
    mem_health = build_in_memory_system_health(
        target_engine=SimpleNamespace(pool=SimpleNamespace(), dialect=SimpleNamespace(name="sqlite")),
        ws_manager=SimpleNamespace(bus=None, active_connections={}),
        outbox_worker=SimpleNamespace(is_running=False, worker_id="w1"),
    )
    assert mem_health["overall_status"] == "degraded"
    assert mem_health["worker_telemetry"]["connectors"]["posthog"]["status"] == "unavailable"


def test_signup_notifications_deliver_records_resend_connector_failures(monkeypatch):
    monkeypatch.setattr(signup_notifications.settings, "RESEND_API_KEY", "resend-test-key")
    monkeypatch.setattr(signup_notifications.settings, "EMAIL_FROM", "noreply@koma.invalid")

    def _fake_send_email(*_args, **_kwargs):
        return httpx.Response(503, json={"error": "unavailable"})

    monkeypatch.setattr(signup_notifications, "send_email", _fake_send_email)

    with pytest.raises(RuntimeError, match="email_provider_rejected"):
        signup_notifications._deliver(
            {"channel": "email", "recipient": "owner@koma.invalid", "subject": "Teste", "message": "Corpo"},
            "delivery-1",
        )

    snap = worker_telemetry.get_worker_and_connector_health()
    assert snap["connectors"]["resend"]["status"] == "unavailable"
    assert snap["connectors"]["resend"]["last_error_code"] == "http_503"


def test_outbox_and_reconciliation_workers_record_cycle_telemetry(monkeypatch):
    async def _run():
        worker = OutboxWorker(poll_interval_seconds=0.01, max_idle_seconds=0.02)

        def _boom():
            worker.is_running = False
            raise RuntimeError("db_pool_exhausted")

        monkeypatch.setattr(worker, "run_once", _boom)
        worker.is_running = True
        worker._stop_event = asyncio.Event()
        await worker.run_loop()

    asyncio.run(_run())
    snap = worker_telemetry.get_worker_and_connector_health()
    assert snap["workers"]["outbox_worker"]["failures"] == 1
    assert snap["workers"]["outbox_worker"]["last_error_code"] == "RuntimeError"

    # Reconciliation worker also records failure via loop
    calls = 0

    def _fail_once():
        nonlocal calls
        calls += 1
        if calls == 1:
            raise TimeoutError("gateway_timeout")
        raise asyncio.CancelledError()

    monkeypatch.setattr(reconciliation_worker, "reconcile_pending_intents", _fail_once)
    asyncio.run(reconciliation_worker.run_worker(poll_interval_seconds=0.01))

    snap2 = worker_telemetry.get_worker_and_connector_health()
    assert snap2["workers"]["online_payment_reconciliation"]["failures"] == 1
    assert snap2["workers"]["online_payment_reconciliation"]["last_error_code"] == "TimeoutError"


def test_integration_registry_sanitizes_exception_details(monkeypatch):
    async def _boom():
        raise RuntimeError("Falha com token Bearer eyJaaaaaaaa.eyJbbbbbbbb.cccccccc e cpf 123.456.789-00")

    monkeypatch.setattr(super_admin_integrations.posthog_client, "check_health", _boom)
    monkeypatch.setattr(super_admin_integrations.linear_client, "check_health", AsyncMock(return_value={"status": "not_configured", "configured": False, "detail": "ok"}))
    monkeypatch.setattr(super_admin_integrations, "_probe_github", AsyncMock(return_value={"id": "github", "status": "connected"}))
    monkeypatch.setattr(super_admin_integrations, "_probe_railway", AsyncMock(return_value={"id": "railway", "status": "not_configured"}))
    monkeypatch.setattr(super_admin_integrations, "_probe_cloudflare", AsyncMock(return_value={"id": "cloudflare", "status": "not_configured"}))
    monkeypatch.setattr(super_admin_integrations, "_probe_resend", AsyncMock(return_value={"id": "resend", "status": "not_configured"}))
    monkeypatch.setattr(super_admin_integrations, "_probe_koma_mcp", AsyncMock(return_value={"id": "koma_mcp", "status": "not_configured"}))

    res = asyncio.run(super_admin_integrations.get_integration_registry(admin={"user": "ops"}))
    ph = next(s for s in res["services"] if s["id"] == "posthog")
    assert ph["status"] == "disconnected"
    assert "eyJaaaaaaaa" not in ph["detail"]
    assert "123.456.789-00" not in ph["detail"]
    assert "[TOKEN_REDACTED]" in ph["detail"]
    assert "[CPF_REDACTED]" in ph["detail"]
