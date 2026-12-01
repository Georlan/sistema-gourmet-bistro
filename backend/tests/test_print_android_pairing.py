import concurrent.futures
import os
import threading
import uuid

import pytest
from fastapi import HTTPException, Response
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.database import Base, current_restaurante_id, tenant_session_scope
from app.main import app
from app.models import PrintAgentToken, Restaurante, Usuario
from app.routes import print_agents as routes
from app.services import print_android_pairing
from test_print_agents import TestingSessionLocal, jwt_headers, setup_database  # noqa: F401

PATH = "/api/print-agents/android-pairing"

@pytest.mark.usefixtures("setup_database")
def test_abandon_no_agent_valid_tenant_expiration_and_retry(monkeypatch):
    current_restaurante_id.set(None)
    client = TestClient(app)
    assert client.post(PATH, headers=jwt_headers("garcom-2", 2, "garcom")).status_code == 403
    response = client.post(PATH, headers=jwt_headers("2", 2, "admin"))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    grant = response.json()
    assert "agent_token" not in grant
    data = {"code": grant["code"], "restaurante_id": 2, "device_proof": "a" * 43}
    assert client.post(f"{PATH}/inspect", json=data).json()["restaurant_name"] == "Print Test Bistro 2"
    with TestingSessionLocal() as db, tenant_session_scope(db, 2):
        assert db.query(PrintAgentToken).filter_by(restaurante_id=2).count() == 0
    for supplied in [{**data, "restaurante_id": 1}, {**data, "code": grant["code"] + "A"}, {**data, "device_proof": "!" * 43}]:
        assert client.post(f"{PATH}/redeem", json=supplied).status_code == 410
    assert client.post("/api/print-agents/register", headers={"Authorization": f"Bearer {grant['code']}"},
                       json={"agent_id": "must-not-work"}).status_code == 401
    first = client.post(f"{PATH}/redeem", json=data)
    assert first.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    assert first.json()["agent_id"] == grant["agent_id"] and first.json()["is_primary"]
    assert client.post(f"{PATH}/redeem", json=data).json() == first.json()
    assert client.post(f"{PATH}/redeem", json={**data, "device_proof": "b" * 43}).status_code == 410
    with TestingSessionLocal() as db, tenant_session_scope(db, 2):
        one = db.query(PrintAgentToken).filter_by(restaurante_id=2).one()
        assert one.token_hash == routes.hash_token(first.json()["agent_token"])
        one.ativo = False
        db.commit()
    assert client.post(f"{PATH}/redeem", json=data).status_code == 410
    monkeypatch.setattr(print_android_pairing, "TTL_SECONDS", -1)
    expired = client.post(PATH, headers=jwt_headers("2", 2, "admin")).json()
    assert client.post(f"{PATH}/redeem", json={**data, "code": expired["code"]}).status_code == 410


@pytest.mark.usefixtures("setup_database")
def test_owner_disabled_after_issuing_code_cannot_create_agent():
    current_restaurante_id.set(None)
    client = TestClient(app)
    code = client.post(PATH, headers=jwt_headers("2", 2, "admin")).json()["code"]
    with TestingSessionLocal() as db, tenant_session_scope(db, 2):
        db.get(Usuario, "2").status = "inativo"
        db.commit()
    response = client.post(f"{PATH}/redeem", json={"code": code, "restaurante_id": 2, "device_proof": "a" * 43})
    assert response.status_code == 410


def test_pg_concurrent_pairing_creates_one_agent_and_preserves_existing_primary():
    raw = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw)
    assert url.host in {"localhost", "127.0.0.1"} and url.database == "koma_print_test"
    schema = "print_pair_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url)
    @event.listens_for(engine, "connect")
    def set_path(conn, record):
        with conn.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        conn.commit()
    sessions = sessionmaker(bind=engine)
    rid = 99010
    ready = threading.Barrier(2)
    try:
        with admin.begin() as conn:
            conn.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, Usuario.__table__, PrintAgentToken.__table__])
        with sessions() as db:
            db.add(Restaurante(id=rid, nome="QA print", plano="pocket"))
            db.flush()
            db.add(Usuario(id="fixture-owner", restaurante_id=rid, nome="QA owner", cargo="admin", status="ativo"))
            db.add(PrintAgentToken(restaurante_id=rid, agent_id="old-primary",
                                   token_hash=routes.hash_token("synthetic-old"), is_primary=True))
            db.commit()
        code, new_id = print_android_pairing.issue_grant(rid, "fixture-owner")
        def redeem(proof):
            ctx = current_restaurante_id.set(None)
            try:
                with sessions() as db:
                    ready.wait(timeout=5)
                    try:
                        result = routes.redeem_android_pairing(
                            routes.RedeemAndroidPairingRequest(restaurante_id=rid, code=code, device_proof=proof),
                            Response(), db,
                        )
                        return (200, result)
                    except HTTPException as exc:
                        return (exc.status_code, None)
            finally:
                current_restaurante_id.reset(ctx)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(redeem, ["a" * 43, "b" * 43]))
        assert sorted(result[0] for result in results) == [200, 410]
        with sessions() as db, tenant_session_scope(db, rid):
            agents = {a.agent_id: a.is_primary for a in db.query(PrintAgentToken).filter_by(restaurante_id=rid)}
        assert agents == {"old-primary": True, new_id: False}
    finally:
        engine.dispose()
        with admin.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin.dispose()
