"""Testes do RBAC da KÔMA Central, operadores, confirmação de impacto e retrocompatibilidade."""

from __future__ import annotations

import uuid

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.central_control_models import SuperAdminOperator
from app.database import Base
from app.models import Restaurante, SuperAdminAuditLog
from app.routes import super_admin as super_admin_routes
from app.routes import super_admin_operators
from app.security import create_access_token, get_password_hash
from app.services import super_admin_rbac


FOUNDER_USER = "founder-rbac@example.test"
FOUNDER_PASS = "FounderSecret!2026"


def _build_test_app() -> FastAPI:
    test_app = FastAPI()
    test_app.include_router(super_admin_operators.router, prefix="/api/super-admin")

    @test_app.get("/api/super-admin/probe/devices-read")
    def probe_devices_read(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("devices:read")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/devices-command")
    def probe_devices_command(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("devices:command")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/devices-revoke")
    def probe_devices_revoke(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("devices:revoke")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/releases-manage")
    def probe_releases_manage(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("releases:manage")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.get("/api/super-admin/probe/finance-read")
    def probe_finance_read(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("finance:read")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/finance-write")
    def probe_finance_write(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("finance:write")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.get("/api/super-admin/probe/reports-business")
    def probe_reports_business(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("reports:business")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.get("/api/super-admin/probe/reports-export")
    def probe_reports_export(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("reports:export")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.get("/api/super-admin/probe/reports-reliability")
    def probe_reports_reliability(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("reports:reliability")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/commercial-manage")
    def probe_commercial_manage(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("commercial:manage")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.post("/api/super-admin/probe/incidents-resolve")
    def probe_incidents_resolve(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("incidents:resolve")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    @test_app.get("/api/super-admin/probe/incidents-read")
    def probe_incidents_read(
        admin: dict = Depends(super_admin_rbac.require_super_admin_permission("incidents:read")),
    ):
        return {"ok": True, "sa_role": admin["sa_role"]}

    return test_app


@pytest.fixture()
def rbac_env(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Restaurante.__table__.create(engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(engine, checkfirst=True)
    SuperAdminOperator.__table__.create(engine, checkfirst=True)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    monkeypatch.setenv("SUPERADMIN_USERNAME", FOUNDER_USER)
    monkeypatch.setenv("SUPERADMIN_PASSWORD_HASH", get_password_hash(FOUNDER_PASS))
    monkeypatch.setattr(super_admin_rbac, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(super_admin_operators, "SessionLocal", TestingSessionLocal)

    app = _build_test_app()
    client = TestClient(app)
    try:
        yield client, TestingSessionLocal, app
    finally:
        app.dependency_overrides.clear()
        Base.metadata.drop_all(bind=engine, tables=[
            SuperAdminOperator.__table__,
            SuperAdminAuditLog.__table__,
            Restaurante.__table__,
        ], checkfirst=True)
        engine.dispose()


def _env_founder_headers() -> dict[str, str]:
    token = create_access_token(
        subject=FOUNDER_USER,
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def _create_and_auth_operator(
    client: TestClient,
    session_factory,
    *,
    username: str,
    role: str,
    allowed_scopes: list[str] | None = None,
) -> tuple[dict, dict[str, str]]:
    password = f"Op-{uuid.uuid4().hex[:8]}-Strong!2026"
    resp = client.post(
        "/api/super-admin/operators",
        headers=_env_founder_headers(),
        json={
            "username": username,
            "display_name": f"Op {role}",
            "email": f"{username}@komafood.com.br",
            "password": password,
            "role": role,
            "allowed_scopes": allowed_scopes or [],
            "reason": f"Criação do operador {username} ({role})",
        },
    )
    assert resp.status_code == 201, resp.text
    created = resp.json()

    with session_factory() as db:
        principal = super_admin_rbac.authenticate_super_admin_operator(
            db, username, password
        )
        assert principal is not None
        assert principal["sa_role"] == role
        assert principal["auth_source"] == "database"
        token = super_admin_rbac.create_super_admin_token(principal)
    return created, {"Authorization": f"Bearer {token}"}


def test_legacy_env_founder_token_without_sa_role_resolves_as_founder(rbac_env):
    client, _sf, _app = rbac_env
    me = client.get("/api/super-admin/operators/me", headers=_env_founder_headers())
    assert me.status_code == 200, me.text
    body = me.json()
    assert body["username"] == FOUNDER_USER
    assert body["sa_role"] == "founder"
    assert body["auth_source"] == "env"
    assert "operators:manage" in body["permissions"]
    assert "finance:write" in body["permissions"]


def test_authenticate_operator_preserves_env_founder_and_rejects_wrong_password(rbac_env):
    _client, session_factory, _app = rbac_env
    with session_factory() as db:
        principal = super_admin_rbac.authenticate_super_admin_operator(
            db, FOUNDER_USER, FOUNDER_PASS
        )
        assert principal is not None
        assert principal["sa_role"] == "founder"
        assert principal["auth_source"] == "env"

        bad = super_admin_rbac.authenticate_super_admin_operator(
            db, FOUNDER_USER, "wrong-password"
        )
        assert bad is None
        unknown = super_admin_rbac.authenticate_super_admin_operator(
            db, "nonexistent-op", "wrong-password"
        )
        assert unknown is None


def test_all_six_roles_permission_matrix_and_403_denials(rbac_env):
    client, session_factory, _app = rbac_env

    # Create one DB operator per non-founder role + a DB founder
    _, founder_db_headers = _create_and_auth_operator(
        client, session_factory, username="founder.db", role="founder"
    )
    _, eng_headers = _create_and_auth_operator(
        client, session_factory, username="eng.alice", role="engineering"
    )
    _, sup_headers = _create_and_auth_operator(
        client, session_factory, username="sup.bob", role="support"
    )
    _, fin_headers = _create_and_auth_operator(
        client, session_factory, username="fin.carol", role="finance"
    )
    _, com_headers = _create_and_auth_operator(
        client, session_factory, username="com.dan", role="commercial"
    )
    _, ai_headers = _create_and_auth_operator(
        client, session_factory, username="ai.triage", role="ai_agent"
    )

    # /me works for all 6 roles and exposes accurate role + permissions
    for hdrs, expected_role in [
        (founder_db_headers, "founder"),
        (eng_headers, "engineering"),
        (sup_headers, "support"),
        (fin_headers, "finance"),
        (com_headers, "commercial"),
        (ai_headers, "ai_agent"),
    ]:
        me = client.get("/api/super-admin/operators/me", headers=hdrs)
        assert me.status_code == 200, me.text
        assert me.json()["sa_role"] == expected_role

    # Operators CRUD is strictly restricted to founder
    assert client.get("/api/super-admin/operators", headers=founder_db_headers).status_code == 200
    for non_founder in (eng_headers, sup_headers, fin_headers, com_headers, ai_headers):
        assert client.get("/api/super-admin/operators", headers=non_founder).status_code == 403
        assert (
            client.post(
                "/api/super-admin/operators",
                headers=non_founder,
                json={
                    "username": "sneaky",
                    "display_name": "Sneaky",
                    "password": "SneakyPassword!123",
                    "role": "founder",
                },
            ).status_code
            == 403
        )

    # Engineering: devices/releases/incidents allowed; finance/business denied
    assert client.post("/api/super-admin/probe/releases-manage", headers=eng_headers).status_code == 200
    assert client.post("/api/super-admin/probe/devices-command", headers=eng_headers).status_code == 200
    assert client.get("/api/super-admin/probe/finance-read", headers=eng_headers).status_code == 403
    assert client.post("/api/super-admin/probe/commercial-manage", headers=eng_headers).status_code == 403

    # Support: devices/incidents allowed; releases:manage, finance, reports:business denied
    assert client.post("/api/super-admin/probe/devices-command", headers=sup_headers).status_code == 200
    assert client.post("/api/super-admin/probe/incidents-resolve", headers=sup_headers).status_code == 200
    assert client.post("/api/super-admin/probe/releases-manage", headers=sup_headers).status_code == 403
    assert client.post("/api/super-admin/probe/finance-write", headers=sup_headers).status_code == 403
    assert client.get("/api/super-admin/probe/reports-business", headers=sup_headers).status_code == 403

    # Finance: finance/business reports/export allowed; devices/incidents/commercial:manage denied
    assert client.post("/api/super-admin/probe/finance-write", headers=fin_headers).status_code == 200
    assert client.get("/api/super-admin/probe/reports-business", headers=fin_headers).status_code == 200
    assert client.get("/api/super-admin/probe/reports-export", headers=fin_headers).status_code == 200
    assert client.post("/api/super-admin/probe/devices-command", headers=fin_headers).status_code == 403
    assert client.post("/api/super-admin/probe/incidents-resolve", headers=fin_headers).status_code == 403
    assert client.post("/api/super-admin/probe/commercial-manage", headers=fin_headers).status_code == 403

    # Commercial: commercial:manage & reports:business allowed; finance:write, devices, incidents:resolve denied
    assert client.post("/api/super-admin/probe/commercial-manage", headers=com_headers).status_code == 200
    assert client.get("/api/super-admin/probe/reports-business", headers=com_headers).status_code == 200
    assert client.post("/api/super-admin/probe/finance-write", headers=com_headers).status_code == 403
    assert client.post("/api/super-admin/probe/devices-revoke", headers=com_headers).status_code == 403
    assert client.post("/api/super-admin/probe/incidents-resolve", headers=com_headers).status_code == 403

    # AI Agent: strictly read-only sanitized telemetry; ALL mutations, finance, business, export denied
    assert client.get("/api/super-admin/probe/devices-read", headers=ai_headers).status_code == 200
    assert client.get("/api/super-admin/probe/incidents-read", headers=ai_headers).status_code == 200
    assert client.get("/api/super-admin/probe/reports-reliability", headers=ai_headers).status_code == 200
    assert client.post("/api/super-admin/probe/devices-command", headers=ai_headers).status_code == 403
    assert client.post("/api/super-admin/probe/devices-revoke", headers=ai_headers).status_code == 403
    assert client.post("/api/super-admin/probe/releases-manage", headers=ai_headers).status_code == 403
    assert client.post("/api/super-admin/probe/incidents-resolve", headers=ai_headers).status_code == 403
    assert client.get("/api/super-admin/probe/finance-read", headers=ai_headers).status_code == 403
    assert client.post("/api/super-admin/probe/finance-write", headers=ai_headers).status_code == 403
    assert client.get("/api/super-admin/probe/reports-business", headers=ai_headers).status_code == 403
    assert client.get("/api/super-admin/probe/reports-export", headers=ai_headers).status_code == 403
    assert client.post("/api/super-admin/probe/commercial-manage", headers=ai_headers).status_code == 403


def test_operator_session_revocation_role_change_deactivation_and_audit(rbac_env):
    client, session_factory, _app = rbac_env

    op, op_headers = _create_and_auth_operator(
        client, session_factory, username="eng.revoke", role="engineering"
    )
    assert client.get("/api/super-admin/operators/me", headers=op_headers).status_code == 200

    # Revoke session explicitly -> old token becomes 401 immediately
    rev = client.post(
        f"/api/super-admin/operators/{op['id']}/revoke-session",
        headers=_env_founder_headers(),
        json={"reason": "Rotação preventiva de credenciais"},
    )
    assert rev.status_code == 200, rev.text
    assert rev.json()["revoked"] is True
    assert client.get("/api/super-admin/operators/me", headers=op_headers).status_code == 401

    # Re-issue token after session rotation works
    with session_factory() as db:
        refreshed = db.query(SuperAdminOperator).filter(SuperAdminOperator.id == op["id"]).one()
        new_token = super_admin_rbac.create_super_admin_token(
            {
                "operator_id": refreshed.id,
                "username": refreshed.username,
                "sa_role": refreshed.role,
                "auth_source": "database",
                "session_generation": refreshed.session_generation,
            }
        )
    new_headers = {"Authorization": f"Bearer {new_token}"}
    assert client.get("/api/super-admin/operators/me", headers=new_headers).status_code == 200

    # Change role from engineering -> support rotates session generation and narrows permissions
    upd = client.patch(
        f"/api/super-admin/operators/{op['id']}",
        headers=_env_founder_headers(),
        json={"role": "support", "reason": "Transferência para equipe de suporte"},
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["role"] == "support"
    assert "releases:manage" not in upd.json()["effective_permissions"]
    assert client.get("/api/super-admin/operators/me", headers=new_headers).status_code == 401

    # Deactivate operator -> login fails
    deact = client.patch(
        f"/api/super-admin/operators/{op['id']}",
        headers=_env_founder_headers(),
        json={"active": False, "reason": "Desligamento do operador"},
    )
    assert deact.status_code == 200
    assert deact.json()["active"] is False

    # Verify audit trail recorded without secrets
    with session_factory() as db:
        logs = (
            db.query(SuperAdminAuditLog)
            .filter(SuperAdminAuditLog.restaurante_id == 0)
            .order_by(SuperAdminAuditLog.id.asc())
            .all()
        )
        actions = [entry.action for entry in logs]
        assert "SUPERADMIN_OPERATOR_CREATE" in actions
        assert "SUPERADMIN_OPERATOR_REVOKE_SESSION" in actions
        assert "SUPERADMIN_OPERATOR_UPDATE" in actions
        serialized_audit = str([entry.after_data for entry in logs]).lower()
        assert "password_hash" not in serialized_audit
        assert "session_generation" not in serialized_audit


def test_allowed_scopes_narrowing_never_escalates(rbac_env):
    client, session_factory, _app = rbac_env
    created, hdrs = _create_and_auth_operator(
        client,
        session_factory,
        username="sup.narrow",
        role="support",
        # Trying to include finance:write (not in support) + devices:read
        allowed_scopes=["devices:read", "finance:write"],
    )
    assert created["effective_permissions"] == ["devices:read"]
    assert client.get("/api/super-admin/probe/devices-read", headers=hdrs).status_code == 200
    assert client.get("/api/super-admin/probe/incidents-read", headers=hdrs).status_code == 403
    assert client.post("/api/super-admin/probe/finance-write", headers=hdrs).status_code == 403


def test_legacy_get_current_admin_dependency_override_compatibility(rbac_env):
    client, _sf, app = rbac_env
    app.dependency_overrides[super_admin_routes.get_current_admin] = lambda: {"user": "legacy-override"}
    res = client.get("/api/super-admin/operators/me")
    assert res.status_code == 200, res.text
    assert res.json()["user" if "user" in res.json() else "username"] == "legacy-override"
    assert res.json()["sa_role"] == "founder"


def test_impact_confirmation_preview_and_enforcement(rbac_env):
    client, session_factory, _app = rbac_env
    op, _ = _create_and_auth_operator(
        client, session_factory, username="sup.preview", role="support"
    )

    dry = client.patch(
        f"/api/super-admin/operators/{op['id']}",
        headers=_env_founder_headers(),
        json={"active": False, "dry_run": True, "confirm_impact": False},
    )
    assert dry.status_code == 200, dry.text
    preview = dry.json()
    assert preview["confirmation_required"] is True
    assert preview["confirmed"] is False
    assert preview["action_key"] == "operator_deactivate"
    assert preview["targets"] == ["sup.preview"]

    direct = super_admin_rbac.require_impact_confirmation(
        "revoke_device_link",
        {"device_id": "dev-1", "targets": ["Caixa PC"]},
        confirm=False,
    )
    assert direct["confirmation_required"] is True
    assert direct["confirmed"] is False
    assert direct["reversible"] is False

    confirmed = super_admin_rbac.require_impact_confirmation(
        "revoke_device_link",
        {"device_id": "dev-1", "targets": ["Caixa PC"]},
        confirm=True,
    )
    assert confirmed["confirmed"] is True
    assert confirmed["confirmation_required"] is False
