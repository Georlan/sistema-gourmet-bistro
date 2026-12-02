"""Focused integration; the disposable database must have migrated to head."""
import os
from time import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.database import SessionLocal, engine, tenant_session_scope
from app.main import app
from app.models import Restaurante, Usuario
from app.routes.operator_browser import COOKIE, ORIGIN
from app.security import get_password_hash, revoke_user_sessions
from app.services.operator_browser_registry import purge_expired_operator_browser_grants

pytestmark = pytest.mark.skipif(engine.dialect.name != "postgresql", reason="requires migrated PostgreSQL")


def test_first_party_browser_lifecycle_and_boundaries(monkeypatch):
    if os.environ.get("KOMA_OPERATOR_BROWSER_TEST") != "1":
        pytest.skip("isolated explicit browser QA only")
    edge_key = "synthetic-qa-edge-key-000000000000000000"
    ids = (99001, 99002, 99003)
    for rid in ids:
        with SessionLocal(restaurante_id=rid) as seed, tenant_session_scope(seed, rid):
            seed.add(Restaurante(id=rid, nome=f"Loja QA {rid}", plano="pro"))
            seed.add(Usuario(id=f"cash-{rid}", restaurante_id=rid, nome="Operador QA", email=f"qa-{rid}@example.test",
                             senha_hash=get_password_hash("browser-only-qa"), cargo="caixa", status="ativo"))
            seed.commit()

    primary = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN,
        "X-Koma-Operator-Edge": edge_key, "X-Koma-Operator-Client-IP": "192.0.2.20"})
    isolated = TestClient(app, base_url=ORIGIN, headers=primary.headers)

    def call(action, body=None, client=primary, **kwargs):
        return client.post(f"/api/operator-browser/{action}", json=body if body is not None else {},
                           **kwargs)

    def remember(rid, yes=True, *, client=primary):
        return call("login", {"username": f"qa-{rid}@example.test", "password": "browser-only-qa",
                              "remember_browser": yes}, client=client)

    monkeypatch.delenv("KOMA_BROWSER_SESSION_ROLLOUT", raising=False)
    monkeypatch.setenv("KOMA_BROWSER_SESSION_EDGE_KEY", edge_key)
    monkeypatch.setenv("KOMA_BROWSER_SESSION_PILOT_TENANTS", "6,99001,99002")
    monkeypatch.delenv("KOMA_BROWSER_SESSION_ENABLED", raising=False)
    assert call("resume").status_code == 403
    monkeypatch.setenv("KOMA_BROWSER_SESSION_ENABLED", "true")
    assert call("resume", headers={"X-Koma-Operator-Edge": ""}).status_code == 403
    assert call("resume", headers={"Origin": "https://outside.example.test"}).status_code == 403
    assert call("resume").json() == {"kind": "login"}
    allowed = remember(99001)
    assert allowed.status_code == 200
    assert allowed.json()["browser_remembered"] is True
    cookie_line = allowed.headers["set-cookie"]
    assert all(x in cookie_line for x in ("HttpOnly", "Secure", "SameSite=lax"))
    assert "Domain=" not in cookie_line
    cookie = primary.cookies.get(COOKIE)
    assert call("resume").json()["usuario"]["restaurante_id"] == 99001
    assert call("resume", client=isolated).json()["kind"] == "login"
    assert call("resume", {"restaurante_id": 99002}).status_code == 422
    assert remember(99002).json()["browser_remembered"] is True
    assert primary.cookies.get(COOKIE) == cookie
    assert call("resume").json()["usuario"]["restaurante_id"] == 99002
    with engine.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM koma_internal.operator_browser_grants")).scalar_one() == 1
    with SessionLocal(restaurante_id=99002) as db, tenant_session_scope(db, 99002):
        revoke_user_sessions(db, user_id="cash-99002", restaurante_id=99002)
        db.commit()
    # Revoking the current account must not switch back to a previous tenant.
    assert call("resume").json()["kind"] == "login"
    assert remember(99001).json()["browser_remembered"] is True
    assert call("forget").status_code == 204
    assert not primary.cookies.get(COOKIE)
    assert call("resume").json()["kind"] == "login"
    assert remember(99001).json()["browser_remembered"] is True
    with engine.begin() as conn:
        conn.execute(text("UPDATE koma_internal.operator_browser_grants SET expires_at=:t"), {"t": time() - 1})
        for role in ("anon", "authenticated"):
            assert not conn.execute(text("SELECT has_table_privilege(:r, 'koma_internal.operator_browser_grants', 'SELECT')"), {"r": role}).scalar_one()
    assert call("resume").json()["kind"] == "login"
    with engine.begin() as conn:
        if conn.execute(text("SELECT EXISTS (SELECT FROM pg_roles WHERE rolname='koma_app')")).scalar_one():
            conn.execute(text("SET LOCAL ROLE koma_app"))
            assert conn.execute(text("SELECT count(*) FROM koma_internal.operator_browser_grants")).scalar_one() == 0
    assert remember(99001, False).status_code == 200
    assert call("resume").json()["kind"] == "login"

    # Expired browser cookies are not necessarily presented again. Maintenance
    # purges them without disturbing any active account or relying on a browser.
    second_expired = TestClient(app, base_url=ORIGIN, headers=primary.headers)
    assert remember(99001).json()["browser_remembered"] is True
    assert remember(99001, client=isolated).json()["browser_remembered"] is True
    assert remember(99001, client=second_expired).json()["browser_remembered"] is True
    with engine.begin() as conn:
        conn.execute(text("UPDATE koma_internal.operator_browser_grants SET expires_at=:t"), {"t": time() - 1})
    # Make only primary's grant current again using the canonical login.
    assert remember(99001).json()["browser_remembered"] is True
    runtime = create_engine(engine.url, connect_args={"options": "-c role=koma_app"})
    try:
        with runtime.connect() as conn:
            assert conn.execute(text("SELECT current_user")).scalar_one() == "koma_app"
            assert not conn.execute(text(
                "SELECT has_table_privilege(current_user, 'koma_internal.operator_browser_grants', 'UPDATE')"
            )).scalar_one()
        assert purge_expired_operator_browser_grants(runtime, batch_size=1) == 1
        assert purge_expired_operator_browser_grants(runtime) == 1
        assert purge_expired_operator_browser_grants(runtime) == 0
    finally:
        runtime.dispose()
    assert call("resume").json()["usuario"]["restaurante_id"] == 99001
    assert call("resume", client=isolated).json()["kind"] == "login"
    assert call("resume", client=second_expired).json()["kind"] == "login"
    assert call("forget").status_code == 204

    # The general mode is explicit; it keeps ordinary login and opt-in semantics.
    assert not remember(99003).json().get("browser_remembered")
    assert call("resume").json() == {"kind": "login"}
    monkeypatch.setenv("KOMA_BROWSER_SESSION_ROLLOUT", "all")
    monkeypatch.delenv("KOMA_BROWSER_SESSION_PILOT_TENANTS")
    assert call("resume", headers={"X-Koma-Operator-Edge": ""}).status_code == 403
    assert not remember(99003, False).json().get("browser_remembered")
    assert call("resume").json() == {"kind": "login"}
    assert remember(99003).json()["browser_remembered"] is True
    assert call("resume").json()["usuario"]["restaurante_id"] == 99003
    assert call("resume", client=isolated).json() == {"kind": "login"}
    monkeypatch.delenv("KOMA_BROWSER_SESSION_ROLLOUT")
    assert call("resume").status_code == 403
