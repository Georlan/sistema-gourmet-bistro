"""Create/retry contract for the same complement group in an isolated store."""
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.database import SessionLocal, engine, tenant_session_scope
from app.main import app
from app.models import Restaurante, Usuario
from app.routes.auth import create_access_token

URL = "/cardapio/modificadores/grupos"
PAYLOAD = {"nome": "Molhos QA", "opcoes": [{"nome": "Molho de ervas"}]}
client = TestClient(app)


@pytest.fixture
def stores():
    identities = []
    with SessionLocal() as db:
        for tenant in (882601, 882602):
            code = uuid4().hex
            with tenant_session_scope(db, tenant):
                if db.get(Restaurante, tenant) is None:
                    db.add(Restaurante(id=tenant, nome="Complementos QA", slug=f"comp-qa-{tenant}", plano="pro"))
                    db.flush()
                db.add(Usuario(id=code, restaurante_id=tenant, nome="QA", email=f"{code}@koma.test",
                               cargo="admin", status="ativo"))
                db.commit()
            identities.append({"Authorization": f"Bearer {create_access_token(subject=code, role='admin', restaurante_id=tenant)}"})
    return identities


def create(store, key=None, payload=PAYLOAD):
    headers = {**store, **({"X-Idempotency-Key": key} if key is not None else {})}
    return client.post(f"{URL}/criacao-confirmada" if key is not None else URL, json=payload, headers=headers)


def test_confirmed_creation_requires_a_uuid_instead_of_using_legacy_behavior(stores):
    store, _ = stores
    path = f"{URL}/criacao-confirmada"
    payload = {**PAYLOAD, "nome": "Grupo sem chave " + uuid4().hex}
    assert client.post(path, headers=store, json=payload).status_code == 422
    assert create(store, "not-a-uuid", payload).status_code == 422
    assert not any(group["nome"] == payload["nome"] for group in client.get(URL, headers=store).json())


def test_retry_returns_original_response_even_after_group_is_edited(stores):
    store, _ = stores
    key = uuid4().hex
    first = create(store, key)
    assert first.status_code == 201, first.text
    initial = first.json()
    update = client.put(f"{URL}/{initial['id']}", json={
        **initial, "nome": "Molhos atualizados QA",
    }, headers=store)
    assert update.status_code == 200, update.text
    replay = create(store, key)
    assert replay.status_code == 201, replay.text
    assert replay.json() == initial
    current = client.get(URL, headers=store).json()
    assert [group["nome"] for group in current if group["id"] == initial["id"]] == ["Molhos atualizados QA"]


def test_retry_after_archival_returns_receipt_without_restoring_the_group(stores):
    store, _ = stores
    key = uuid4().hex
    initial = create(store, key).json()
    assert client.delete(f"{URL}/{initial['id']}", headers=store).status_code == 204
    replay = create(store, key)
    assert replay.status_code == 201, replay.text
    assert replay.json() == initial
    assert not any(group["id"] == initial["id"] for group in client.get(URL, headers=store).json())


def test_confirmed_creation_receipt_uses_persisted_prices(stores):
    store, _ = stores
    source = create(store).json()
    key = uuid4().hex
    payload = {
        "nome": "Extras QA",
        "grupo_origem_id": source["id"],
        "preco_novo_adicional": 4.234,
        "preco_novo_ovo": 2.345,
    }
    confirmed = create(store, key, payload)
    assert confirmed.status_code == 201, confirmed.text
    receipt = confirmed.json()
    listed = next(group for group in client.get(URL, headers=store).json() if group["id"] == receipt["id"])
    assert receipt["preco_novo_adicional"] == listed["preco_novo_adicional"]
    if engine.dialect.name == "postgresql":
        assert receipt["preco_novo_adicional"] == 4.23
    assert receipt["preco_novo_ovo"] == listed["preco_novo_ovo"]
    assert receipt["opcoes"] == listed["opcoes"]
    assert create(store, key, payload).json() == receipt


def test_new_key_same_data_and_old_client_each_create_a_new_group(stores):
    store, _ = stores
    responses = [create(store, uuid4().hex), create(store, uuid4().hex), create(store), create(store)]
    assert [res.status_code for res in responses] == [201] * 4
    assert len({res.json()["id"] for res in responses}) == 4


def test_receipt_belongs_to_shop_and_wrong_payload_cannot_reuse_it(stores):
    a, b = stores
    key = uuid4().hex
    first = create(a, key)
    conflict = create(a, key, {**PAYLOAD, "nome": "Outro cadastro"})
    other_shop = create(b, key)
    assert first.status_code == other_shop.status_code == 201
    assert conflict.status_code == 409, conflict.text
    assert other_shop.json()["id"] != first.json()["id"]
    assert create(a, key).json() == first.json()
    assert create(b, key).json() == other_shop.json()


def test_failed_validation_leaves_no_success_receipt(stores):
    store, _ = stores
    key = uuid4().hex
    invalid = create(store, key, {**PAYLOAD, "categoria_ids": ["qa-inexistente"]})
    valid = create(store, key)
    assert invalid.status_code == 422, invalid.text
    assert valid.status_code == 201, valid.text
    assert create(store, key).json() == valid.json()


@pytest.mark.skipif(os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE") != "true", reason="Requires an isolated PostgreSQL test database")
def test_concurrent_retries_only_create_one_group_and_option_set(stores, monkeypatch):
    store, _ = stores
    key = uuid4().hex
    payload = {**PAYLOAD, "nome": "Grupo concorrente " + key}
    from app.routes import modificadores

    original_lock = modificadores._lock_catalog
    wait = Barrier(2)

    def lock_when_both_requests_arrive(db, tenant):
        wait.wait(timeout=5)
        return original_lock(db, tenant)

    monkeypatch.setattr(modificadores, "_lock_catalog", lock_when_both_requests_arrive)

    def submit(_):
        return create(store, key, payload)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(submit, range(2)))
    assert [res.status_code for res in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    groups = client.get(URL, headers=store).json()
    assert [group["id"] for group in groups if group["nome"] == payload["nome"]] == [responses[0].json()["id"]]


@pytest.mark.skipif(os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE") != "true", reason="Requires migrated PostgreSQL and runtime role")
def test_migrated_receipts_are_scoped_for_database_role(stores):
    a, b = stores
    key = str(uuid4())
    left, right = create(a, key), create(b, key)
    assert left.status_code == right.status_code == 201
    for resta in (882601, 882602):
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL ROLE koma_app"))
            connection.execute(text("SELECT set_config('app.current_restaurante_id', :tenant, true)"),
                               {"tenant": str(resta)})
            rows = connection.execute(text(
                "SELECT restaurante_id FROM modifier_group_creation_receipts WHERE intention_id = :key"
            ), {"key": key}).scalars().all()
            assert rows == [resta]
    with engine.begin() as connection:
        connection.execute(text("SET LOCAL ROLE koma_app"))
        connection.execute(text("SELECT set_config('app.current_restaurante_id', '', true)"))
        assert connection.execute(text(
            "SELECT restaurante_id FROM modifier_group_creation_receipts WHERE intention_id = :key"
        ), {"key": key}).all() == []
