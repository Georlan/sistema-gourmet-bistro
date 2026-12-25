"""Public web channel and physical salon remain independent on a migrated runtime role."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.database import SessionLocal, engine
from app.main import app
from app.models import Categoria, Comanda, ConfiguracaoRestaurante, Mesa, Produto, Restaurante, Usuario
from app.security import create_access_token


ALL = ["delivery", "retirada", "consumo_local"]
WEB_WITHOUT_LOCAL = ["delivery", "retirada"]


def _create_store(client, global_modes):
    key = uuid4().hex
    rid = 1_000_000 + int(key[:6], 16)
    admin_id, waiter_id = f"qa-admin-{key}", f"qa-waiter-{key}"
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="Loja sintética", slug=f"qa-channels-{key}", plano="premium"))
        db.flush()
        db.add_all([
            Usuario(id=admin_id, restaurante_id=rid, nome="Operador QA", email=f"a-{key}@example.test",
                    cargo="admin", status="ativo"),
            Usuario(id=waiter_id, restaurante_id=rid, nome="Garçom QA", email=f"g-{key}@example.test",
                    cargo="garcom", status="ativo"),
            ConfiguracaoRestaurante(restaurante_id=rid, tipos_pedido_ativos=list(global_modes),
                                      delivery_ativo=True, taxa_entrega_fixa=5, tipo_taxa_entrega="fixa"),
            Categoria(restaurante_id=rid, id="qa-channel-cat", nome="Bebidas QA"),
            Mesa(restaurante_id=rid, id=1, nome="Mesa QA", capacidade=2),
        ])
        db.flush()
        db.add(Produto(restaurante_id=rid, id="qa-channel-product", categoria_id="qa-channel-cat",
                       nome="Bebida QA", preco=8.0, ativo=True))
        db.commit()
    admin = {"Authorization": "Bearer " + create_access_token(admin_id, rid, role="admin")}
    waiter = {"Authorization": "Bearer " + create_access_token(waiter_id, rid, role="garcom")}
    shift = client.post("/caixa/turno/abrir", headers=admin, json={"saldo_inicial": 100})
    assert shift.status_code == 201, shift.text
    return rid, admin, waiter, waiter_id


@pytest.fixture
def client(monkeypatch):
    from app.config import settings

    # QA verifies modes only, never enables trial or billing implicitly.
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    if engine.dialect.name == "postgresql":
        # Fail closed if CI accidentally runs as postgres or on an unmigrated schema.
        with engine.connect() as connection:
            assert connection.scalar(text("""
                SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user, 'koma_app', 'member')
                FROM pg_roles WHERE rolname = current_user
            """))
            assert connection.scalar(text("""
                SELECT bool_and(relrowsecurity AND relforcerowsecurity)
                FROM pg_class WHERE oid IN (
                    'public.configuracoes_restaurante'::regclass,
                    'public.comandas'::regclass,
                    'public.mesas'::regclass
                )
            """))
            assert connection.scalar(text("""
                SELECT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema='public' AND table_name='configuracoes_restaurante'
                      AND column_name='tipos_pedido_online_ativos'
                )
            """))
    return TestClient(app)


def _public_modes(client, rid):
    response = client.get(f"/api/cardapio-digital/public?restaurante_id={rid}")
    assert response.status_code == 200, response.text
    return set(response.json()["restaurante"]["tipos_pedido_ativos"])


def _order_count(rid):
    with SessionLocal(restaurante_id=rid) as db:
        return db.query(Comanda).filter_by(restaurante_id=rid).count()


@pytest.mark.parametrize("transition", ["disable_web", "enable_salon", "enable_onboarding"])
def test_public_web_local_disabled_does_not_block_physical_salon(client, transition):
    global_modes = ALL if transition == "disable_web" else WEB_WITHOUT_LOCAL
    rid, admin, waiter, waiter_id = _create_store(client, global_modes)
    other_rid, other_admin, _, _ = _create_store(client, ALL)
    assert set(_public_modes(client, rid)) == set(global_modes)
    assert _public_modes(client, other_rid) == set(ALL)

    if transition == "disable_web":
        result = client.put("/api/online-orders/order-types", headers=admin,
            json={"tipos_pedido_ativos": WEB_WITHOUT_LOCAL, "expected_types": ALL})
    elif transition == "enable_salon":
        result = client.put("/caixa/configuracoes/atendimento-presencial", headers=admin,
            json={"enabled": True, "expected_order_types": WEB_WITHOUT_LOCAL})
    else:
        result = client.put("/api/onboarding/operations", headers=admin, json={"order_types": ALL})
    assert result.status_code == 200, result.text

    operator = client.get("/api/online-orders/control", headers=admin)
    assert operator.status_code == 200, operator.text
    channel = operator.json()["effective_channels"]["consumo_local"]
    assert channel["configured"] is False
    assert channel["effective"] == "disabled"
    assert channel["available_for_configuration"] is True
    assert _public_modes(client, rid) == set(WEB_WITHOUT_LOCAL)

    before = _order_count(rid)
    payload = {
        "restaurante_id": rid, "cliente_nome": "Cliente sintético", "cliente_telefone": "11999990003",
        "tipo_pedido": "consumo_local", "itens": [{"produto_id": "qa-channel-product", "quantidade": 1}],
    }
    denied = client.post("/cardapio/pedidos", json=payload)
    assert denied.status_code == 409, denied.text
    assert denied.json()["detail"] == "Esta modalidade de pedido está desativada para o restaurante."
    assert _order_count(rid) == before

    pickup = client.post("/cardapio/pedidos", json={**payload, "tipo_pedido": "retirada"})
    assert pickup.status_code == 201, pickup.text
    onsite = client.post("/comandas/", headers=waiter, json={
        "tipo": "Consumo no Local", "mesa_id": 1, "garcom_id": waiter_id, "identificador": "QA salão",
    })
    assert onsite.status_code == 201, onsite.text
    cid = onsite.json()["id"]
    launched = client.post(f"/comandas/{cid}/lancamentos", headers=waiter, json={
        "garcom_id": waiter_id, "itens": [{"produto_id": "qa-channel-product"}],
        "idempotency_key": f"qa-channel-{uuid4().hex}",
    })
    assert launched.status_code == 201, launched.text

    assert _public_modes(client, other_rid) == set(ALL)
    other_control = client.get("/api/online-orders/control", headers=other_admin)
    assert other_control.status_code == 200, other_control.text
    assert other_control.json()["effective_channels"]["consumo_local"]["effective"] == "active"
    with SessionLocal(restaurante_id=rid) as db:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        assert set(cfg.tipos_pedido_ativos) == set(ALL)
        assert set(cfg.tipos_pedido_online_ativos) == set(WEB_WITHOUT_LOCAL)
        assert db.query(Comanda).filter_by(restaurante_id=rid, id=cid, tipo="Consumo no Local").count() == 1
        assert db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=other_rid).count() == 0
        if engine.dialect.name == "postgresql":
            # Raw SQL bypasses ORM filters deliberately; RLS itself must deny reads.
            assert db.scalar(text("SELECT count(*) FROM configuracoes_restaurante WHERE restaurante_id=:rid"),
                             {"rid": other_rid}) == 0


def test_two_channel_operators_cannot_commit_the_same_stale_snapshot(client):
    rid, admin, _, _ = _create_store(client, ALL)
    second_id = f"qa-channel-operator-{uuid4().hex}"
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Usuario(id=second_id, restaurante_id=rid, nome="Segundo operador QA",
                       email=f"{second_id}@example.test", cargo="caixa", status="ativo"))
        db.commit()
    second = {"Authorization": "Bearer " + create_access_token(second_id, rid, role="caixa")}
    candidates = [(admin, WEB_WITHOUT_LOCAL), (second, ["delivery", "consumo_local"])]
    barrier = Barrier(2)

    def submit(candidate):
        headers, modes = candidate
        if engine.dialect.name == "postgresql":
            barrier.wait(timeout=10)
        response = client.put("/api/online-orders/order-types", headers=headers,
                              json={"tipos_pedido_ativos": modes, "expected_types": ALL})
        return modes, response

    if engine.dialect.name == "postgresql":
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(submit, candidates))
    else:
        # SQLite verifies stale rejection; PostgreSQL CI additionally exercises simultaneous writers.
        results = list(map(submit, candidates))

    assert sorted(response.status_code for _, response in results) == [200, 409], [
        (response.status_code, response.text) for _, response in results
    ]
    winning_modes = next(modes for modes, response in results if response.status_code == 200)
    assert _public_modes(client, rid) == set(winning_modes)
    with SessionLocal(restaurante_id=rid) as db:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        assert set(cfg.tipos_pedido_ativos) == set(ALL)
        assert cfg.tipos_pedido_online_ativos == winning_modes
