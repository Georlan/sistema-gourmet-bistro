"""Tests for KÔMA MCP V2 self-observability, multi-agent coordination, and Central 360° integration."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta

import httpx
from app import database, mcp_db_guard, mcp_observability
from app import main as koma_main
from app.database import Base
from app.mcp_auth import READ_SCOPE
from app.mcp_catalog import CORE_TOOL_SPECS
from app.mcp_coordination import (
    claim_agent_work,
    get_agent_coordination_board,
    release_agent_work,
)
from app.mcp_db_guard import clear_mcp_cache
from app.mcp_edge import install_engineering_mcp
from app.mcp_observability import (
    get_mcp_self_health,
    record_mcp_tool_call,
    record_oauth_introspection,
    reset_mcp_observability,
)
from app.models import Restaurante
from app.routes import super_admin
from app.security import create_access_token, get_password_hash
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp.shared.inbound import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ORIGIN = "https://contract.invalid"
ISSUER = "https://issuer.invalid"
RESOURCE = ORIGIN + "/mcp"
VERSION = "2026-07-28"


def _rpc(client: TestClient, method: str, token: str = "tok-founder", **params):
    headers = {
        "Authorization": f"Bearer {token}",
        "Mcp-Protocol-Version": VERSION,
        "Mcp-Method": method,
        "Accept": "application/json, text/event-stream",
    }
    if "name" in params:
        headers["Mcp-Name"] = params["name"]
    params["_meta"] = {
        PROTOCOL_VERSION_META_KEY: VERSION,
        CLIENT_CAPABILITIES_META_KEY: {},
    }
    return client.post(
        "/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
    )


def test_mcp_self_observability_503_cooldown_and_zero_alerts_on_401(monkeypatch):
    reset_mcp_observability()
    dispatched: list[dict] = []

    def _fake_notify(**kwargs):
        dispatched.append(kwargs)
        return {"sent": True}

    monkeypatch.setattr(mcp_observability, "notify_ops_channels", _fake_notify)

    # 401/403 must never alert
    for i in range(10):
        record_oauth_introspection(status=401, reason="inactive", duration_ms=4.0, request_id=f"r401-{i}")
        record_oauth_introspection(status=403, reason="insufficient_scope", duration_ms=3.0, request_id=f"r403-{i}")
    assert dispatched == []

    # Transient 503 x2 resets after 200 -> no alert
    record_oauth_introspection(status=503, reason="issuer_timeout", duration_ms=50.0, request_id="r503-1")
    record_oauth_introspection(status=503, reason="issuer_timeout", duration_ms=52.0, request_id="r503-2")
    record_oauth_introspection(status=200, reason="active", duration_ms=11.0, request_id="r200-1")
    assert dispatched == []

    # Sustained 503 streak (>=3) emits exactly 1 alert within cooldown
    for i in range(5):
        record_oauth_introspection(status=503, reason="issuer_http_error", duration_ms=40.0 + i, request_id=f"s503-{i}")
    assert len(dispatched) == 1
    assert dispatched[0]["event_type"] == "MCP_OAUTH_ISSUER_DEGRADED"

    # DB guard BUSY/TIMEOUT streak (>=3) emits exactly 1 alert within cooldown
    for _ in range(4):
        record_mcp_tool_call(
            tool_name="ops_get_overview",
            duration_ms=500.0,
            verification_status="source_unavailable",
            cache_used=False,
            db_queries=0,
            error_code="BUSY",
        )
    assert len(dispatched) == 2
    assert dispatched[1]["event_type"] == "MCP_DB_GUARD_SATURATED"

    summary = get_mcp_self_health()
    assert summary["status"] == "degraded"
    assert summary["registered_tools_count"] == len(CORE_TOOL_SPECS) == 21
    assert summary["introspection"]["consecutive_503_streak"] == 5
    assert summary["tools"]["total_calls"] == 4
    reset_mcp_observability()


def test_mcp_self_health_and_coordination_board_via_rpc(tmp_path, monkeypatch):
    reset_mcp_observability()
    clear_mcp_cache()

    db_file = tmp_path / "mcp_coord_rpc.db"
    local_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(database, "SessionLocal", LocalSession)
    monkeypatch.setattr(mcp_db_guard, "SessionLocal", LocalSession)

    ref_now = datetime.now(UTC)
    db = LocalSession()
    try:
        db.add(Restaurante(id=401, nome="Restaurante Coord", slug="rest-coord", plano="pro", saas_status="active"))
        db.commit()
        claimed = claim_agent_work(
            db,
            actor="agent:komandinha-ops:fp:11223344",
            declared_actor="komandinha",
            scope="onboarding:catalog",
            area="cardapio",
            summary="Ajustando adicionais do tenant 401",
            tenant_id=401,
            ttl_minutes=60,
            now=ref_now,
        )
        assert claimed["claimed"] is True
    finally:
        db.close()

    for name, value in {
        "ENABLED": "true",
        "RESOURCE": RESOURCE,
        "ISSUER": ISSUER,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "129700145",
        "INTROSPECTION_SECRET": "test-only",
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + name, value)

    async def _post(self, url, *, headers, data):
        return httpx.Response(
            200,
            json={
                "active": True,
                "iss": ISSUER,
                "aud": RESOURCE,
                "scope": READ_SCOPE,
                "sub": "129700145",
                "client_id": "chatgpt",
                "exp": int(time.time()) + 120,
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _post)
    app = FastAPI()
    install_engineering_mcp(app)

    try:
        with TestClient(app, base_url=ORIGIN) as client:
            self_res = _rpc(client, "tools/call", name="ops_get_mcp_self_health", arguments={}).json()["result"]["structuredContent"]
            assert self_res["registered_tools_count"] == 21
            assert self_res["veracity"]["verification_status"] == "partially_verified"
            assert self_res["veracity"]["coverage"]["db_queries_executed"] == 0

            board_res = _rpc(
                client,
                "tools/call",
                name="ops_get_agent_coordination_board",
                arguments={"tenant_id": 401, "include_recent_released": True},
            ).json()["result"]["structuredContent"]
            assert board_res["active_claims_count"] == 1
            assert board_res["active_claims"][0]["claim_id"] == claimed["claim_id"]
            assert board_res["veracity"]["verification_status"] == "confirmed"
    finally:
        clear_mcp_cache()
        local_engine.dispose()
        reset_mcp_observability()


def test_http_agent_coordination_claims_conflict_release_and_tenant6_block(tmp_path, monkeypatch):
    db_file = tmp_path / "mcp_coord_http.db"
    local_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(database, "SessionLocal", LocalSession)

    db = LocalSession()
    try:
        db.add(Restaurante(id=6, nome="Loja Protegida", slug="loja-id6", plano="pro", saas_status="active"))
        db.add(Restaurante(id=402, nome="Loja Livre", slug="loja-402", plano="pro", saas_status="active"))
        db.commit()
    finally:
        db.close()

    tokens_json = json.dumps(
        [
            {"id": "agent-alpha", "token": "tok-alpha-prov", "scopes": ["agent:read", "agent:provision"]},
            {"id": "agent-beta", "token": "tok-beta-prov", "scopes": ["agent:read", "agent:provision"]},
            {"id": "agent-reader", "token": "tok-reader-only", "scopes": ["agent:read"]},
        ]
    )
    monkeypatch.setenv("KOMA_AGENT_TOKENS_JSON", tokens_json)

    try:
        with TestClient(koma_main.app) as client:
            # Read-only agent cannot claim (403)
            r_ro = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-reader-only"},
                json={"scope": "menu", "area": "cardapio", "summary": "Teste RO", "tenant_id": 402},
            )
            assert r_ro.status_code == 403

            # Tenant ID 6 claim must be blocked (403)
            r_id6 = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-alpha-prov"},
                json={"scope": "menu", "area": "cardapio", "summary": "Proibido ID 6", "tenant_id": 6},
            )
            assert r_id6.status_code == 403

            # Invalid TTL > 240 rejected (422)
            r_ttl = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-alpha-prov"},
                json={"scope": "menu", "area": "cardapio", "summary": "TTL alto", "tenant_id": 402, "ttl_minutes": 300},
            )
            assert r_ttl.status_code == 422

            # Agent Alpha claims tenant 402 menu
            r_ok = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-alpha-prov", "X-Provisioning-Actor": "Alpha"},
                json={"scope": "menu", "area": "cardapio", "summary": "Atualizando cardápio loja 402", "tenant_id": 402},
            )
            assert r_ok.status_code == 200
            claim_id = r_ok.json()["claim_id"]

            # Agent Beta overlaps -> 409 Conflict
            r_conflict = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-beta-prov"},
                json={"scope": "menu", "area": "cardapio", "summary": "Tentativa concorrente", "tenant_id": 402},
            )
            assert r_conflict.status_code == 409

            # Alpha releases -> Beta can claim cleanly
            r_rel = client.post(
                "/api/provisioning/agent-coordination/release",
                headers={"Authorization": "Bearer tok-alpha-prov"},
                json={"claim_id": claim_id, "outcome": "completed", "notes": "Cardápio publicado"},
            )
            assert r_rel.status_code == 200
            assert r_rel.json()["released"] is True

            r_beta_ok = client.post(
                "/api/provisioning/agent-coordination/claims",
                headers={"Authorization": "Bearer tok-beta-prov"},
                json={"scope": "menu", "area": "cardapio", "summary": "Revisão Beta", "tenant_id": 402},
            )
            assert r_beta_ok.status_code == 200
    finally:
        local_engine.dispose()


def test_coordination_expiry_hides_stale_claims(tmp_path):
    db_file = tmp_path / "mcp_coord_expiry.db"
    local_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)
    t0 = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
    db = LocalSession()
    try:
        db.add(Restaurante(id=405, nome="Restaurante Expiry", slug="rest-expiry", plano="pro", saas_status="active"))
        db.commit()
        res = claim_agent_work(
            db,
            actor="agent:alpha",
            scope="billing",
            area="saas",
            summary="Validação rápida",
            tenant_id=405,
            ttl_minutes=15,
            now=t0,
        )
        board_active = get_agent_coordination_board(db, tenant_id=405, now=t0 + timedelta(minutes=5))
        assert board_active["active_claims_count"] == 1

        board_expired = get_agent_coordination_board(db, tenant_id=405, now=t0 + timedelta(minutes=20))
        assert board_expired["active_claims_count"] == 0
        assert board_expired["expired_claims_count"] == 1

        rel = release_agent_work(db, actor="agent:alpha", claim_id=res["claim_id"], tenant_id=405, now=t0 + timedelta(minutes=21))
        assert rel["released"] is True
    finally:
        db.close()
        local_engine.dispose()


def test_central_360_integration_registry_and_mcp_health_rbac(tmp_path, monkeypatch):
    db_file = tmp_path / "mcp_central360.db"
    local_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)
    monkeypatch.setattr(database, "SessionLocal", LocalSession)

    super_admin.superadmin_login_rate_limiter.history.clear()
    monkeypatch.setenv("SUPERADMIN_USERNAME", "central-founder@example.test")
    monkeypatch.setenv("SUPERADMIN_PASSWORD_HASH", get_password_hash("central-test-pass"))
    monkeypatch.setenv("KOMA_MCP_ENABLED", "true")
    monkeypatch.setenv("KOMA_MCP_ISSUER", ISSUER)

    from app.routes import super_admin_integrations

    async def _fake_get(self, url, **kw):
        return httpx.Response(200, json={"issuer": ISSUER})

    monkeypatch.setattr(super_admin_integrations.httpx.AsyncClient, "get", _fake_get)

    founder_token = create_access_token(
        subject="central-founder@example.test",
        restaurante_id=0,
        role="superadmin",
    )
    finance_token = create_access_token(
        subject="central-founder@example.test",
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_role": "finance"},
    )

    try:
        with TestClient(koma_main.app) as client:
            reg = client.get(
                "/api/super-admin/integrations/registry",
                headers={"Authorization": f"Bearer {founder_token}"},
            )
            assert reg.status_code == 200
            services = {item["id"]: item for item in reg.json()["services"]}
            assert "koma_mcp" in services
            assert services["koma_mcp"]["status"] == "connected"
            raw_lower = reg.text.lower()
            assert "bearer" not in raw_lower
            assert "password" not in raw_lower
            assert "secret_key" not in raw_lower

            mcp_ok = client.get(
                "/api/super-admin/integrations/mcp-health",
                headers={"Authorization": f"Bearer {founder_token}"},
            )
            assert mcp_ok.status_code == 200
            body = mcp_ok.json()
            assert body["registered_tools_count"] == 21
            assert body["pii_included"] is False

            mcp_denied = client.get(
                "/api/super-admin/integrations/mcp-health",
                headers={"Authorization": f"Bearer {finance_token}"},
            )
            assert mcp_denied.status_code in (401, 403)
    finally:
        local_engine.dispose()
