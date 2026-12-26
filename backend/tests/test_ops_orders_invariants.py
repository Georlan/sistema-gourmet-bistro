import datetime
import pytest
from fastapi.testclient import TestClient

from app.database import Base, SessionLocal, current_restaurante_id, engine
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    Lancamento,
    Mesa,
    Produto,
    Restaurante,
    Usuario,
)
from app.operational_models import (
    AtendimentoComanda,
    AtendimentoMesa,
    LancamentoIdentidade,
    MovimentoAtendimento,
    NumeradorOperacional,
)
from app.security import create_access_token
from app.services.atendimentos import (
    AtendimentoError,
    associate_order_to_table,
    reopen_command_guarded,
)

TENANT = 1977
USER_ADMIN = "usr-ops-admin-1977"
USER_WAITER = "usr-ops-waiter-1977"
CATEGORY = "cat-ops-1977"
PRODUCT = "prod-ops-1977"


def _auth_headers(user_id: str, role: str) -> dict[str, str]:
    token = create_access_token(user_id, TENANT, role=role)
    return {
        "Authorization": f"Bearer {token}",
        "X-Restaurante-ID": str(TENANT),
    }


@pytest.fixture(autouse=True)
def setup_ops_orders_tenant():
    Base.metadata.create_all(bind=engine)
    token = current_restaurante_id.set(TENANT)
    db = SessionLocal()
    try:
        for model in (
            MovimentoAtendimento,
            LancamentoIdentidade,
            AtendimentoComanda,
            AtendimentoMesa,
            NumeradorOperacional,
            Item,
            Lancamento,
            Comanda,
            CaixaTurno,
            Produto,
            Categoria,
            Mesa,
            ConfiguracaoRestaurante,
            Usuario,
        ):
            db.query(model).filter(model.restaurante_id == TENANT).delete(synchronize_session=False)
        db.query(Restaurante).filter(Restaurante.id == TENANT).delete(synchronize_session=False)
        db.commit()

        db.add(Restaurante(id=TENANT, nome="Restaurante Ops Invariants", plano="bistro"))
        db.flush()
        db.add(
            ConfiguracaoRestaurante(
                restaurante_id=TENANT,
                mapa_mesas_ativo=True,
                tipos_pedido_ativos=["consumo_local", "retirada", "delivery"],
            )
        )
        db.add_all(
            [
                Usuario(
                    id=USER_ADMIN,
                    restaurante_id=TENANT,
                    nome="Admin Ops",
                    email="admin-1977@test.local",
                    role="admin",
                    cargo="admin",
                    status="ativo",
                ),
                Usuario(
                    id=USER_WAITER,
                    restaurante_id=TENANT,
                    nome="Garcom Ops",
                    email="waiter-1977@test.local",
                    role="garcom",
                    cargo="garcom",
                    status="ativo",
                ),
            ]
        )
        db.add_all(
            [Mesa(id=m, restaurante_id=TENANT, capacidade=4, nome=f"Mesa {m}") for m in (1, 2, 3)]
        )
        db.add(
            Categoria(
                id=CATEGORY,
                restaurante_id=TENANT,
                nome="Cozinha",
                destino_impressao="COZINHA",
            )
        )
        db.add(
            Produto(
                id=PRODUCT,
                restaurante_id=TENANT,
                categoria_id=CATEGORY,
                nome="Prato Ops",
                preco=25.0,
                ativo=True,
            )
        )
        db.add(
            CaixaTurno(
                restaurante_id=TENANT,
                aberto_por_id=USER_ADMIN,
                saldo_inicial=0.0,
                status="aberto",
            )
        )
        db.commit()
        yield
    finally:
        db.close()
        current_restaurante_id.reset(token)


# ---------------------------------------------------------------------------
# Defeito 1 (P0): status "cancelado" em rotas KDS/servir/item/fechar/ativos
# ---------------------------------------------------------------------------

def test_kds_serve_and_item_status_reject_cancelled_launch():
    db = SessionLocal()
    try:
        comanda = Comanda(
            id="cmd-cancelado-1",
            restaurante_id=TENANT,
            mesa_id=1,
            garcom_id=USER_WAITER,
            tipo="Consumo no Local",
            numero_pedido=101,
            fechada=False,
            delivery_status="producao",
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        lanc = Lancamento(
            id="lanc-cancelado-1",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            garcom_id=USER_WAITER,
            status="cancelado",
            origem="caixa",
        )
        item = Item(
            id="item-cancelado-1",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            lancamento_id=lanc.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="preparando",
        )
        item_ready = Item(
            id="item-cancelado-2",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            lancamento_id=lanc.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="pronto",
        )
        db.add_all([comanda, lanc, item, item_ready])
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    admin_headers = _auth_headers(USER_ADMIN, "admin")
    waiter_headers = _auth_headers(USER_WAITER, "garcom")

    res_kds = client.put(
        "/comandas/kds/itens/prontos",
        json={"item_ids": ["item-cancelado-1"]},
        headers=admin_headers,
    )
    assert res_kds.status_code == 409, res_kds.text

    res_serve = client.put(
        "/comandas/lancamentos/lanc-cancelado-1/servir",
        json={"comanda_id": "cmd-cancelado-1", "mesa_id": 1, "item_ids": ["item-cancelado-2"]},
        headers=waiter_headers,
    )
    assert res_serve.status_code == 409, res_serve.text

    res_item = client.put(
        "/comandas/itens/item-cancelado-1/status?status=pronto",
        headers=admin_headers,
    )
    assert res_item.status_code == 409, res_item.text


def test_fechar_comanda_preserves_cancelled_status_and_cancelled_launches():
    db = SessionLocal()
    try:
        comanda = Comanda(
            id="cmd-fechar-cancel-1",
            restaurante_id=TENANT,
            garcom_id=USER_ADMIN,
            tipo="Retirada",
            numero_pedido=102,
            fechada=False,
            valor_pago=25.0,
            delivery_status="pronto",
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        lanc_active = Lancamento(
            id="lanc-active-102",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            garcom_id=USER_ADMIN,
            status="pronto",
            origem="caixa",
        )
        lanc_cancelled = Lancamento(
            id="lanc-cancelled-102",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            garcom_id=USER_ADMIN,
            status="cancelado",
            origem="caixa",
        )
        item_active = Item(
            id="item-active-102",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            lancamento_id=lanc_active.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="pronto",
        )
        db.add_all([comanda, lanc_active, lanc_cancelled, item_active])
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    res = client.put(
        "/comandas/cmd-fechar-cancel-1/fechar",
        headers=_auth_headers(USER_ADMIN, "admin"),
    )
    assert res.status_code == 200, res.text

    db = SessionLocal()
    try:
        l_active = db.query(Lancamento).filter_by(id="lanc-active-102").one()
        l_cancelled = db.query(Lancamento).filter_by(id="lanc-cancelled-102").one()
        assert l_active.status == "finalizado"
        assert l_cancelled.status == "cancelado"
    finally:
        db.close()


def test_delivery_ativos_excludes_rejected_checks():
    db = SessionLocal()
    try:
        db.add_all(
            [
                Comanda(
                    id="cmd-deliv-reject",
                    restaurante_id=TENANT,
                    garcom_id=USER_ADMIN,
                    tipo="Delivery",
                    numero_pedido=104,
                    fechada=False,
                    delivery_status="recusado",
                    criado_em=datetime.datetime.now(datetime.timezone.utc),
                ),
                Comanda(
                    id="cmd-deliv-active",
                    restaurante_id=TENANT,
                    garcom_id=USER_ADMIN,
                    tipo="Delivery",
                    numero_pedido=105,
                    fechada=False,
                    delivery_status="producao",
                    criado_em=datetime.datetime.now(datetime.timezone.utc),
                ),
            ]
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    res = client.get("/comandas/delivery/ativos", headers=_auth_headers(USER_ADMIN, "admin"))
    assert res.status_code == 200, res.text
    ids = {row["id"] for row in res.json()}
    assert "cmd-deliv-active" in ids
    assert "cmd-deliv-reject" not in ids


# ---------------------------------------------------------------------------
# Defeito 2 (P0): Retry idempotente em WaiterAdapter após comanda fechada
# ---------------------------------------------------------------------------

def test_waiter_launch_idempotent_retry_after_closed_check_replays_cleanly():
    db = SessionLocal()
    try:
        closed_comanda = Comanda(
            id="cmd-closed-idem-1",
            restaurante_id=TENANT,
            mesa_id=2,
            garcom_id=USER_WAITER,
            tipo="Consumo no Local",
            numero_pedido=201,
            fechada=True,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        db.add(closed_comanda)
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = _auth_headers(USER_WAITER, "garcom")
    payload = {
        "garcom_id": USER_WAITER,
        "idempotency_key": "idem-closed-retry-001",
        "itens": [{"produto_id": PRODUCT, "observacao": "sem cebola"}],
    }

    first = client.post(
        "/comandas/cmd-closed-idem-1/lancamentos",
        json=payload,
        headers=headers,
    )
    assert first.status_code in (200, 201), first.text
    first_data = first.json()
    assert first_data["comanda_id"] != "cmd-closed-idem-1"

    # Resposta perdida: cliente reenvia exatamente o mesmo POST com a mesma chave
    retry = client.post(
        "/comandas/cmd-closed-idem-1/lancamentos",
        json=payload,
        headers=headers,
    )
    assert retry.status_code in (200, 201), retry.text
    assert retry.json()["id"] == first_data["id"]
    assert retry.json()["comanda_id"] == first_data["comanda_id"]


def test_waiter_modifiers_launch_idempotent_retry_after_closed_check_replays_cleanly():
    db = SessionLocal()
    try:
        closed_comanda = Comanda(
            id="cmd-closed-idem-mod-1",
            restaurante_id=TENANT,
            mesa_id=3,
            garcom_id=USER_WAITER,
            tipo="Consumo no Local",
            numero_pedido=202,
            fechada=True,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        db.add(closed_comanda)
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = _auth_headers(USER_WAITER, "garcom")
    payload = {
        "garcom_id": USER_WAITER,
        "idempotency_key": "idem-closed-mod-retry-001",
        "itens": [{"produto_id": PRODUCT, "observacao": "bem passado", "modificador_ids": []}],
    }

    first = client.post(
        "/cardapio/modificadores/lancamentos/cmd-closed-idem-mod-1",
        json=payload,
        headers=headers,
    )
    assert first.status_code in (200, 201), first.text
    first_data = first.json()

    retry = client.post(
        "/cardapio/modificadores/lancamentos/cmd-closed-idem-mod-1",
        json=payload,
        headers=headers,
    )
    assert retry.status_code in (200, 201), retry.text
    assert retry.json()["id"] == first_data["id"]
    assert retry.json()["comanda_id"] == first_data["comanda_id"]


# ---------------------------------------------------------------------------
# Defeito 3 (P1): Dark kitchen / salão desativado
# ---------------------------------------------------------------------------

def test_dark_kitchen_blocks_table_creation_and_association_but_allows_pending_close():
    db = SessionLocal()
    try:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=TENANT).one()
        cfg.tipos_pedido_ativos = ["delivery", "retirada"]
        cfg.mapa_mesas_ativo = False

        # Pendência de salão aberta ANTES de desativar atendimento presencial
        pending_table_check = Comanda(
            id="cmd-pending-salon-1",
            restaurante_id=TENANT,
            mesa_id=1,
            garcom_id=USER_WAITER,
            tipo="Consumo no Local",
            numero_pedido=301,
            fechada=False,
            valor_pago=25.0,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        pending_launch = Lancamento(
            id="lanc-pending-salon-1",
            restaurante_id=TENANT,
            comanda_id=pending_table_check.id,
            garcom_id=USER_WAITER,
            status="pronto",
            origem="garcom",
        )
        pending_item = Item(
            id="item-pending-salon-1",
            restaurante_id=TENANT,
            comanda_id=pending_table_check.id,
            lancamento_id=pending_launch.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="pronto",
        )
        pickup_check = Comanda(
            id="cmd-pickup-dk-1",
            restaurante_id=TENANT,
            garcom_id=USER_ADMIN,
            tipo="Retirada",
            numero_pedido=302,
            fechada=False,
            delivery_status="producao",
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        db.add_all([pending_table_check, pending_launch, pending_item, pickup_check])
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    admin_headers = _auth_headers(USER_ADMIN, "admin")
    waiter_headers = _auth_headers(USER_WAITER, "garcom")

    # 1. Dark kitchen não pode criar mesas individuais ou em lote
    res_create_table = client.post(
        "/mesas/",
        json={"id": 10, "nome": "Mesa 10", "capacidade": 4},
        headers=admin_headers,
    )
    assert res_create_table.status_code == 409, res_create_table.text

    res_batch_table = client.post(
        "/mesas/lote",
        json={"first_number": 11, "last_number": 12, "capacity": 4},
        headers=admin_headers,
    )
    assert res_batch_table.status_code == 409, res_batch_table.text

    # 2. Dark kitchen não pode converter Retirada para Consumo no Local associando mesa
    res_assoc = client.post(
        "/comandas/cmd-pickup-dk-1/associar-mesa/2",
        headers=admin_headers,
    )
    assert res_assoc.status_code == 409, res_assoc.text

    # 3. Pendência existente de mesa CONTINUA podendo ser servida e fechada
    res_serve = client.put(
        "/comandas/lancamentos/lanc-pending-salon-1/servir",
        json={"comanda_id": "cmd-pending-salon-1", "mesa_id": 1, "item_ids": ["item-pending-salon-1"]},
        headers=waiter_headers,
    )
    assert res_serve.status_code == 200, res_serve.text

    res_close = client.put(
        "/comandas/cmd-pending-salon-1/fechar",
        headers=admin_headers,
    )
    assert res_close.status_code == 200, res_close.text


def test_abrir_comanda_respects_disabled_delivery_mode():
    db = SessionLocal()
    try:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=TENANT).one()
        cfg.tipos_pedido_ativos = ["retirada"]
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    res = client.post(
        "/comandas/",
        json={"garcom_id": USER_ADMIN, "tipo": "Delivery", "identificador": "Cliente X"},
        headers=_auth_headers(USER_ADMIN, "admin"),
    )
    assert res.status_code == 409, res.text


# ---------------------------------------------------------------------------
# Defeito 4 (P1): Reabertura bloqueia canceladas/recusadas e mesa ocupada legada
# ---------------------------------------------------------------------------

def test_reopen_blocks_cancelled_rejected_and_legacy_occupied_table():
    db = SessionLocal()
    try:
        cancelled_check = Comanda(
            id="cmd-reopen-cancel",
            restaurante_id=TENANT,
            mesa_id=1,
            garcom_id=USER_ADMIN,
            tipo="Consumo no Local",
            numero_pedido=401,
            fechada=True,
            delivery_status="recusado",
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        all_items_cancelled = Comanda(
            id="cmd-reopen-all-items-cancel",
            restaurante_id=TENANT,
            mesa_id=2,
            garcom_id=USER_ADMIN,
            tipo="Consumo no Local",
            numero_pedido=402,
            fechada=True,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        cancelled_launch = Lancamento(
            id="lanc-reopen-cancel-402",
            restaurante_id=TENANT,
            comanda_id=all_items_cancelled.id,
            garcom_id=USER_ADMIN,
            status="cancelado",
            origem="garcom",
        )
        cancelled_item = Item(
            id="item-reopen-cancel-402",
            restaurante_id=TENANT,
            comanda_id=all_items_cancelled.id,
            lancamento_id=cancelled_launch.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="cancelado",
        )
        # Mesa 3 tem comanda legada aberta SEM AtendimentoMesa materializado
        legacy_open = Comanda(
            id="cmd-legacy-open-m3",
            restaurante_id=TENANT,
            mesa_id=3,
            garcom_id=USER_ADMIN,
            tipo="Consumo no Local",
            numero_pedido=403,
            fechada=False,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        closed_same_table = Comanda(
            id="cmd-closed-m3",
            restaurante_id=TENANT,
            mesa_id=3,
            garcom_id=USER_ADMIN,
            tipo="Consumo no Local",
            numero_pedido=404,
            fechada=True,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        db.add_all(
            [
                cancelled_check,
                all_items_cancelled,
                cancelled_launch,
                cancelled_item,
                legacy_open,
                closed_same_table,
            ]
        )
        db.commit()

        with pytest.raises(AtendimentoError) as exc1:
            reopen_command_guarded(db, TENANT, "cmd-reopen-cancel", actor_id=USER_ADMIN)
        assert exc1.value.status_code == 409

        with pytest.raises(AtendimentoError) as exc2:
            reopen_command_guarded(db, TENANT, "cmd-reopen-all-items-cancel", actor_id=USER_ADMIN)
        assert exc2.value.status_code == 409

        with pytest.raises(AtendimentoError) as exc3:
            reopen_command_guarded(db, TENANT, "cmd-closed-m3", actor_id=USER_ADMIN)
        assert exc3.value.status_code == 409
    finally:
        db.close()


def test_reopen_allows_check_with_null_status_items():
    db = SessionLocal()
    try:
        comanda = Comanda(
            id="cmd-reopen-null-status",
            restaurante_id=TENANT,
            mesa_id=1,
            garcom_id=USER_ADMIN,
            tipo="Consumo no Local",
            numero_pedido=405,
            fechada=True,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
        )
        lanc = Lancamento(
            id="lanc-reopen-null-405",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            garcom_id=USER_ADMIN,
            status="finalizado",
            origem="garcom",
        )
        null_item = Item(
            id="item-reopen-null-405",
            restaurante_id=TENANT,
            comanda_id=comanda.id,
            lancamento_id=lanc.id,
            produto_id=PRODUCT,
            preco_unit=25.0,
            status="preparando",
        )
        db.add_all([comanda, lanc, null_item])
        db.flush()
        # Persiste NULL explícito em itens.status (válido segundo ck_itens_status)
        db.query(Item).filter(
            Item.restaurante_id == TENANT,
            Item.id == null_item.id,
        ).update({Item.status: None}, synchronize_session=False)
        db.commit()

        assert db.query(Item.status).filter_by(id=null_item.id).scalar() is None

        reopened = reopen_command_guarded(db, TENANT, comanda.id, actor_id=USER_ADMIN)
        db.commit()
        assert reopened.fechada is False
    finally:
        db.close()
