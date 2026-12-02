from types import SimpleNamespace
import datetime as dt

import jwt
from fastapi.testclient import TestClient

from app.config import settings
from app.database import SessionLocal
from app.main import app
from app.security import superadmin_session_generation
from app.services.super_admin_reports import (
    _is_overview_actionable_incident,
    build_overview_action_queue,
)
from app.websocket_manager import manager


def test_overview_actionable_incident_ignores_impressao_sem_heartbeat():
    now_utc = dt.datetime.now(dt.timezone.utc)
    recent = now_utc - dt.timedelta(minutes=15)
    active = {1, 6}

    inc_impressao = SimpleNamespace(
        tenant_id=6,
        source="impressao",
        title="Print Agent 'desktop-9znlaW8vpmyo' sem heartbeat",
        detected_at=recent,
        evidence={},
    )
    inc_print = SimpleNamespace(
        tenant_id=1,
        source="print",
        title="Print Agent 'android-bt-3dbwo' sem heartbeat",
        detected_at=recent,
        evidence={},
    )
    inc_other = SimpleNamespace(
        tenant_id=6,
        source="impressao",
        title="Fila de impressão travada",
        detected_at=recent,
        evidence={},
    )

    assert _is_overview_actionable_incident(inc_impressao, active_tenant_ids=active, now_utc=now_utc) is False
    assert _is_overview_actionable_incident(inc_print, active_tenant_ids=active, now_utc=now_utc) is False
    assert _is_overview_actionable_incident(inc_other, active_tenant_ids=active, now_utc=now_utc) is True


def test_overview_action_queue_excludes_pending_company_costs():
    with SessionLocal() as db:
        result = build_overview_action_queue(db, include_test=False)
    categories = {item.get("category") for item in result.get("items", [])}
    assert "pending_company_costs" not in categories


def test_super_admin_websocket_auth_and_ping(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "admin")
    client = TestClient(app)

    try:
        with client.websocket_connect("/ws/super-admin"):
            raise AssertionError("Expected websocket rejection without token")
    except Exception:
        pass

    token = jwt.encode(
        {
            "sub": "admin",
            "role": "superadmin",
            "sa_role": "founder",
            "restaurante_id": 0,
            "sa_gen": superadmin_session_generation(),
            "exp": dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    with client.websocket_connect(
        "/ws/super-admin",
        subprotocols=["koma-auth", token],
        headers={"Origin": "http://localhost:3000"},
    ) as ws:
        ready = ws.receive_json()
        assert ready == {"type": "central_ready"}
        ws.send_text("ping")
        pong = ws.receive_json()
        assert pong == {"type": "pong"}
    assert len(manager.super_admin_connections) == 0
