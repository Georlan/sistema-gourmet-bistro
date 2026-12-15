"""Synthetic Asaas SaaS inbox evidence, Central triage and read-only MCP."""
import json
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app import database, mcp_db_guard
from app.central_control_models import SuperAdminIncidentState
from app.contract_models import ContractEvidenceBase
from app.database import Base
from app.mcp_auth import READ_SCOPE
from app.mcp_edge import install_engineering_mcp
from app.mcp_operational_intelligence import get_restaurant_360
from app.models import Restaurante, SuperAdminAuditLog
from app.routes import super_admin_incidents
from app.services.super_admin_rbac import ROLE_PERMISSIONS, get_current_admin_principal
from app.super_admin_finance_models import FINANCE_SCHEMA, SaaSBillingWebhookEvent
from mcp.shared.inbound import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY

TENANT_A = 9201
TENANT_B = 9202
PRIVATE_TEXT = "owner-fixture@example.invalid synthetic-sensitive-payload"


@pytest.fixture()
def incident_db(tmp_path, monkeypatch):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'asaas_incidents_test.db'}",
        execution_options={"schema_translate_map": {FINANCE_SCHEMA: None}} if FINANCE_SCHEMA else {},
    )
    Base.metadata.create_all(engine)
    ContractEvidenceBase.metadata.create_all(engine)
    SaaSBillingWebhookEvent.__table__.create(engine)
    session = sessionmaker(bind=engine)
    monkeypatch.setattr(super_admin_incidents, "SessionLocal", session)
    ids = {name: str(uuid4()) for name in ("failed", "disputed", "processed", "other_provider", "unscoped")}
    with session() as db:
        db.add_all([
            Restaurante(id=TENANT_A, nome="Conta QA A", plano="pro", slug="qa-asaas-a"),
            Restaurante(id=TENANT_B, nome="Conta QA B", plano="pro", slug="qa-asaas-b"),
        ])
        for name, tenant, provider, status in (
            ("failed", TENANT_A, "asaas", "failed"),
            ("disputed", TENANT_B, "asaas", "disputed"),
            ("processed", TENANT_A, "asaas", "processed"),
            ("other_provider", TENANT_A, "mercado_pago", "failed"),
            ("unscoped", None, "asaas", "failed"),
        ):
            db.add(SaaSBillingWebhookEvent(
                id=ids[name], restaurante_id=tenant, provider=provider, provider_event_id=f"synthetic-{name}",
                event_type="PAYMENT_RECEIVED", provider_payment_id="pay_external_not_public",
                provider_customer_id="customer_external_not_public", external_reference="private-reference",
                processing_status=status, processing_reason=PRIVATE_TEXT,
                payload_summary={"message": PRIVATE_TEXT}, received_at=datetime.now(timezone.utc),
            ))
        db.commit()
    try:
        yield session, ids
    finally:
        engine.dispose()


def _client(role=None):
    app = FastAPI()
    app.include_router(super_admin_incidents.router, prefix="/api/super-admin")
    if role:
        app.dependency_overrides[get_current_admin_principal] = lambda: {
            "user": f"qa-{role}", "sa_role": role, "permissions": ROLE_PERMISSIONS[role]
        }
    return TestClient(app)


def test_existing_central_projects_only_sanitized_asaas_inbox_in_tenant(incident_db):
    session, ids = incident_db
    endpoint = f"/api/super-admin/incidents?source=asaas_saas&tenant_id={TENANT_A}"
    assert _client().get(endpoint).status_code in {401, 403}
    assert _client("commercial").get(endpoint).status_code == 403
    client = _client("founder")
    response = client.get(endpoint)
    assert response.status_code == 200
    assert len(response.json()) == 1
    incident = response.json()[0]
    assert incident["evidence"] == {"inbox_id": ids["failed"], "processing_status": "failed"}
    assert incident["state"] == "open"
    assert incident["severity"] == "high"
    assert "pay_external_not_public" not in response.text
    assert "customer_external_not_public" not in response.text
    assert PRIVATE_TEXT not in response.text

    # The SaaS inbox, rather than the read model, owns replay uniqueness.
    with session() as db:
        db.add(SaaSBillingWebhookEvent(
            restaurante_id=TENANT_A, provider="asaas", provider_event_id="synthetic-failed",
            event_type="PAYMENT_RECEIVED", processing_status="failed",
        ))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    assert [item["id"] for item in client.get(endpoint).json()] == [incident["id"]]
    other = client.get(f"/api/super-admin/incidents?source=asaas_saas&tenant_id={TENANT_B}").json()
    assert [item["evidence"]["inbox_id"] for item in other] == [ids["disputed"]]


def test_central_ack_resolve_and_existing_mcp_360_use_same_asaas_projection(incident_db):
    session, ids = incident_db
    with session() as db:
        alerts = get_restaurant_360(db, TENANT_A)["alerts"]
    event_id = f"saas_asaas_webhook_{ids['failed']}"
    assert {item["id"] for item in alerts if item["source"] == "asaas_saas"} == {event_id}
    assert PRIVATE_TEXT not in str(alerts)

    client = _client("founder")
    base = f"/api/super-admin/incidents/{TENANT_A}/{event_id}"
    # Existing operational lifecycle only; this must not alter billing state or send to Asaas.
    assert _client("ai_agent").post(f"{base}/ack", json={}).status_code == 403
    assert _client("ai_agent").post(f"{base}/resolve", json={"evidence": "Verificação sintética."}).status_code == 403
    assert client.post(f"{base}/ack", json={}).json()["state"] == "acknowledged"
    assert client.post(f"{base}/resolve", json={"evidence": "x"}).status_code == 422
    response = client.post(f"{base}/resolve", json={"evidence": "Falha sintética conferida no ambiente isolado."})
    assert response.status_code == 200
    assert response.json()["state"] == "resolved"
    with session() as db:
        assert db.get(SaaSBillingWebhookEvent, ids["failed"]).processing_status == "failed"
        actions = {row.action for row in db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT_A)}
        assert {"SUPERADMIN_INCIDENT_ACKNOWLEDGED", "SUPERADMIN_INCIDENT_RESOLVED"} <= actions
        r360 = get_restaurant_360(db, TENANT_A)
        assert event_id not in {item["id"] for item in r360["alerts"]}



def test_resolved_asaas_incidents_cannot_displace_an_open_incident_at_the_limit(incident_db):
    session, ids = incident_db
    now = datetime.now(timezone.utc)
    open_key = f"saas_asaas_webhook_{ids['failed']}"
    with session() as db:
        db.get(SaaSBillingWebhookEvent, ids["failed"]).received_at = now - timedelta(days=3)
        # Persisted operational resolution keeps the financial event untouched.
        for number in range(50):
            inbox_id = str(uuid4())
            key = f"saas_asaas_webhook_{inbox_id}"
            db.add(SaaSBillingWebhookEvent(
                id=inbox_id, restaurante_id=TENANT_A, provider="asaas",
                provider_event_id=f"synthetic-closed-{number}", event_type="PAYMENT_RECEIVED",
                processing_status="failed", received_at=now + timedelta(seconds=number),
            ))
            db.add(SuperAdminIncidentState(
                restaurante_id=TENANT_A, incident_key=key, group_key=key, state="resolved",
            ))
        db.commit()

    response = _client("founder").get(
        f"/api/super-admin/incidents?source=asaas_saas&tenant_id={TENANT_A}"
    )
    assert response.status_code == 200
    assert len(response.json()) == 50
    assert {item["id"] for item in response.json() if item["state"] == "open"} == {open_key}
    with session() as db:
        alerts = get_restaurant_360(db, TENANT_A)["alerts"]
    assert {item["id"] for item in alerts if item["source"] == "asaas_saas"} == {open_key}


def test_existing_mcp_transport_returns_asaas_incident_only_to_authorized_tenant(incident_db, monkeypatch):
    session, ids = incident_db
    mcp_db_guard.clear_mcp_cache()
    monkeypatch.setattr(database, "SessionLocal", session)
    monkeypatch.setattr(mcp_db_guard, "SessionLocal", session)
    resource = "https://contract.invalid/mcp"
    issuer = "https://issuer.invalid"
    for key, value in {
        "ENABLED": "true",
        "RESOURCE": resource,
        "ISSUER": issuer,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "qa-support",
        "INTROSPECTION_SECRET": "mcp-fixture-only",
        "OPERATORS_JSON": json.dumps({
            "qa-support": {"role": "support", "allowed_tenants": [TENANT_A], "scopes": [READ_SCOPE]},
        }),
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + key, value)

    async def introspect(self, url, *, headers, data):
        return httpx.Response(200, json={
            "active": True, "iss": issuer, "aud": resource, "scope": READ_SCOPE,
            "sub": "qa-support", "client_id": "chatgpt", "exp": int(time.time()) + 120,
        })

    monkeypatch.setattr(httpx.AsyncClient, "post", introspect)
    app = FastAPI()
    install_engineering_mcp(app)

    def lookup(client, tenant):
        payload = client.post("/mcp", headers={
            "Authorization": "Bearer asaas-synthetic-support",
            "Accept": "application/json, text/event-stream",
            "Mcp-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "ops_get_restaurant_360",
        }, json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "ops_get_restaurant_360",
            "arguments": {"tenant_id": tenant},
            "_meta": {PROTOCOL_VERSION_META_KEY: "2026-07-28", CLIENT_CAPABILITIES_META_KEY: {}},
        }}).json()
        return payload["result"]["structuredContent"]

    try:
        with TestClient(app, base_url="https://contract.invalid") as client:
            allowed = lookup(client, TENANT_A)
            assert [i["id"] for i in allowed["alerts"] if i["source"] == "asaas_saas"] == [
                f"saas_asaas_webhook_{ids['failed']}"
            ]
            assert PRIVATE_TEXT not in str(allowed)
            denied = lookup(client, TENANT_B)
            assert denied["veracity"]["verification_status"] == "permission_denied"
            assert "alerts" not in denied
    finally:
        mcp_db_guard.clear_mcp_cache()
