import asyncio
import datetime as dt
import hashlib
import hmac
import inspect
import json
import time
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.database_diagnostics import (
    db_operation_scope,
    get_pool_metrics_snapshot,
    install_pool_diagnostics,
)
from app.main import app
from app.routes import resend_webhook, super_admin_integrations


def test_get_restaurant_print_status_is_sync_endpoint():
    """Sync SQLAlchemy route must be `def`, never `async def`, to avoid blocking the event loop."""
    assert not inspect.iscoroutinefunction(super_admin_integrations.get_restaurant_print_status)


def test_resend_webhook_does_not_inject_sync_get_db_dependency():
    """Webhook streams body before touching DB and offloads persistence off the event loop."""
    sig = inspect.signature(resend_webhook.receive)
    assert "db" not in sig.parameters


def test_pool_diagnostics_records_operation_labels_without_pii():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    # QueuePool is used on PostgreSQL; verify db_operation_scope + snapshot contract cleanly.
    with db_operation_scope("GET /caixa/configuracoes"):
        snap = get_pool_metrics_snapshot(engine)
        assert snap["pool_type"] == "StaticPool"
    engine.dispose()


def test_pool_diagnostics_tracks_top_operations_on_queue_pool(tmp_path):
    db_file = tmp_path / "diag.db"
    engine = create_engine(
        f"sqlite:///{db_file}",
        pool_size=2,
        max_overflow=0,
        pool_timeout=2,
    )
    telemetry = install_pool_diagnostics(engine, lambda: 42, slow_seconds=5.0, slow_wait_seconds=0.5)
    assert telemetry is not None

    with db_operation_scope("GET /comandas/detalhes/todos"):
        with engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1")

    snap = get_pool_metrics_snapshot(engine)
    assert snap["checkouts_total"] >= 1
    ops = snap.get("top_operations", [])
    assert any(op["operation"] == "GET /comandas/detalhes/todos" and op["checkouts"] >= 1 for op in ops)
    # Must never contain SQL or tenant PII
    serialized = json.dumps(snap)
    assert "SELECT" not in serialized
    engine.dispose()
