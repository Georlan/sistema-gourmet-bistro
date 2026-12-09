"""Legacy administrative endpoints must enforce the same roles as Central APIs."""
from __future__ import annotations

import uuid
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.central_control_models import SuperAdminOperator
from app.models import Restaurante, SuperAdminAuditLog
from app.routes import super_admin, super_admin_capabilities, super_admin_billing_v5, super_admin_onboarding
from app.security import create_access_token, get_password_hash
from app.services import super_admin_rbac
from app.smartpos_models import RestauranteCapability
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription

FOUNDER = "legacy-founder@example.test"
TENANT = 97831
ROLES = ("founder", "engineering", "support", "finance", "commercial", "ai_agent")


@pytest.fixture()
def legacy_env(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    tables = [Restaurante.__table__, SuperAdminAuditLog.__table__, SuperAdminOperator.__table__, RestauranteCapability.__table__, SaaSCommercialGrant.__table__, SaaSSubscription.__table__]
    for table in tables:
        table.create(engine)
    sessions = sessionmaker(bind=engine, autoflush=False)
    for module in (super_admin, super_admin_capabilities, super_admin_billing_v5, super_admin_rbac):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    monkeypatch.setenv("SUPERADMIN_USERNAME", FOUNDER)
    monkeypatch.setenv("SUPERADMIN_PASSWORD_HASH", get_password_hash("LegacyFounderPassword!"))
    with sessions() as db:
        db.add(Restaurante(id=TENANT, nome="Isolated RBAC", slug="isolated-legacy-rbac", plano="pro", saas_status="active"))
        db.commit()
    app = FastAPI()
    app.include_router(super_admin.router, prefix="/api")
    app.include_router(super_admin_onboarding.router, prefix="/api")
    with TestClient(app) as client:
        yield client, sessions
    engine.dispose()


def headers_for(sessions, role, *, scopes=None):
    if role == "founder" and scopes is None:
        # Preserve the installed founder JWT format without any new RBAC claim.
        token = create_access_token(subject=FOUNDER, restaurante_id=0, role="superadmin")
    else:
        username = f"legacy-{role}-{uuid.uuid4().hex[:8]}"
        with sessions() as db:
            operator = SuperAdminOperator(username=username, display_name=username, role=role,
                password_hash=get_password_hash("IndividualOperatorPassword!"), active=True,
                allowed_scopes_json=scopes or [], session_generation=uuid.uuid4().hex, created_by=FOUNDER)
            db.add(operator)
            db.commit()
            principal = super_admin_rbac.authenticate_super_admin_operator(db, username, "IndividualOperatorPassword!")
            token = super_admin_rbac.create_super_admin_token(principal)
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("role", ROLES)
def test_legacy_status_changes_enforce_roles_and_preserve_authorized_effects(legacy_env, role):
    client, sessions = legacy_env
    headers = headers_for(sessions, role)
    allowed = role in {"founder", "engineering", "finance"}
    for requested, stored in (("SUSPENDED", "suspended"), ("ACTIVE", "active")):
        response = client.put(f"/api/super-admin/restaurantes/{TENANT}/status", headers=headers,
            json={"status": requested, "reason": "Isolated authorization regression"})
        assert response.status_code == (200 if allowed else 403), response.text
        with sessions() as db:
            assert db.get(Restaurante, TENANT).saas_status == (stored if allowed else "active")
            assert db.query(SuperAdminAuditLog).count() == (1 if allowed and stored == "suspended" else 2 if allowed else 0)


@pytest.mark.parametrize("role", ROLES)
def test_legacy_capability_write_is_finance_or_founder_and_denials_do_not_mutate(legacy_env, role):
    client, sessions = legacy_env
    response = client.patch(f"/api/super-admin/restaurantes/{TENANT}/capabilities/printing",
        headers=headers_for(sessions, role), json={"mode": "revoke", "reason": "Isolated capability regression"})
    allowed = role in {"founder", "finance"}
    assert response.status_code == (200 if allowed else 403), response.text
    with sessions() as db:
        rows = db.query(RestauranteCapability).all()
        assert len(rows) == int(allowed)
        if allowed:
            assert rows[0].enabled is False
        assert db.query(SuperAdminAuditLog).count() == int(allowed)


@pytest.mark.parametrize("role", ROLES)
def test_founder_keeps_credentials_deploy_and_db_powers_without_granting_other_roles(legacy_env, role):
    client, sessions = legacy_env
    headers = headers_for(sessions, role)
    for method, path, founder_status in (
        ("GET", "/credentials", 200),
        ("POST", "/credentials", 501),
        ("POST", "/git/deploy", 501),
        ("POST", "/github/dispatch", 501),
        ("POST", "/db/backup", 501),
        ("DELETE", "/db/restaurantes/97831", 501),
    ):
        response = client.request(method, f"/api/super-admin{path}", headers=headers)
        assert response.status_code == (founder_status if role == "founder" else 403), (path, response.text)


@pytest.mark.parametrize("role", ROLES)
def test_legacy_billing_write_guard_runs_before_subscription_or_provider_operations(legacy_env, role, monkeypatch):
    client, sessions = legacy_env
    calls = []
    def simulate_write(db, tenant_id, payload, *, actor, apply):
        calls.append((tenant_id, actor, apply))
        return {"applied": apply}
    monkeypatch.setattr(super_admin_billing_v5, "preview_or_apply_subscription_config", simulate_write)
    response = client.put(f"/api/super-admin/billing/restaurants/{TENANT}/subscription",
        headers=headers_for(sessions, role), json={"reason": "Isolated billing authorization", "plan": "pro"})
    allowed = role in {"founder", "finance"}
    assert response.status_code == (200 if allowed else 403), response.text
    assert len(calls) == int(allowed)
    if allowed:
        assert calls[0][0] == TENANT and calls[0][2] is True


def test_operator_scope_narrowing_is_applied_on_legacy_write_route(legacy_env):
    client, sessions = legacy_env
    response = client.patch(f"/api/super-admin/restaurantes/{TENANT}/capabilities/printing",
        headers=headers_for(sessions, "finance", scopes=["tenants:read"]),
        json={"mode": "revoke", "reason": "Scope must remain narrowed"})
    assert response.status_code == 403
    with sessions() as db:
        assert db.query(RestauranteCapability).count() == 0


def test_ai_agent_cannot_reach_any_administrative_mutation_including_legacy_aliases(legacy_env):
    client, sessions = legacy_env
    headers = headers_for(sessions, "ai_agent")
    attempted = []
    for template, methods in client.app.openapi()["paths"].items():
        if not template.startswith("/api/super-admin/") or template.endswith("/token"):
            continue
        path = re.sub(r"\{[^}]+\}", str(TENANT), template)
        for method in methods:
            if method.upper() not in {"POST", "PUT", "PATCH", "DELETE"}:
                continue
            response = client.request(method, path, headers=headers, json={})
            # This single endpoint belongs to the impersonated tenant session,
            # and must reject an administrative JWT at its tenant-auth boundary.
            denied = 401 if template.endswith("/support/end-current") else 403
            assert response.status_code == denied, (method, template, response.status_code, response.text)
            attempted.append((method, template))
    assert len(attempted) > 50


def test_ai_agent_cannot_write_lgpd_even_with_valid_payloads(legacy_env, monkeypatch):
    from app.routes import super_admin_lgpd

    client, sessions = legacy_env
    monkeypatch.setattr(super_admin_lgpd, "SessionLocal", sessions)
    monkeypatch.setattr(super_admin_lgpd, "_discover_restaurant_ids", lambda _db: [TENANT])
    monkeypatch.setattr(super_admin_lgpd, "_list_acceptances", lambda _db, _limit: [])
    url = "/api/super-admin/lgpd"
    payload = {
        "tenant_id": TENANT, "request_type": "access", "subject_type": "owner",
        "reason": "Solicitação sintética de autorização",
    }
    founder = headers_for(sessions, "founder")
    created = client.post(f"{url}/requests", json=payload, headers=founder)
    assert created.status_code == 201, created.text
    req_id = created.json()["id"]

    # Existing explicit scope allowlists cannot widen the role.
    agent = headers_for(sessions, "ai_agent", scopes=["lgpd:read", "lgpd:manage", "lgpd:export"])
    overview = client.get(f"{url}/overview", headers=agent)
    assert overview.status_code == 200, overview.text
    assert client.post(f"{url}/requests", json=payload, headers=agent).status_code == 403
    status_url = f"{url}/requests/{req_id}"
    status_payload = {"status": "in_review", "note": "Nota sintética"}
    assert client.patch(status_url, json=status_payload, headers=agent).status_code == 403
    assert client.get(f"{url}/export/{TENANT}", headers=agent).status_code == 403
    with sessions() as db:
        entries = db.query(SuperAdminAuditLog).filter_by(restaurante_id=TENANT).all()
        assert [(entry.id, entry.action) for entry in entries] == [(req_id, "lgpd_subject_request")]
    updated = client.patch(status_url, json=status_payload, headers=headers_for(sessions, "support"))
    assert updated.status_code == 200, updated.text
    assert updated.json()["status"] == "in_review"
