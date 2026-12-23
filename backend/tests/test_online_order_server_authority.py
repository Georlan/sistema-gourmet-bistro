import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app.database import Base, SessionLocal, current_restaurante_id, engine
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Produto,
    PublicRateLimit,
    Restaurante,
    Usuario,
)
from app.services.online_order_policy import (
    evaluate_online_order_policy,
    next_schedule_opening_label,
    schedule_is_open,
)


RESTAURANTE_ID = 910200
PRODUTO_ID = "produto-authority-online"
CATEGORIA_ID = "categoria-authority-online"
USUARIO_ID = "usuario-authority-online"
client = TestClient(app)


@pytest.fixture(autouse=True)
def setup_restaurant_authority():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        restaurante = db.query(Restaurante).filter(Restaurante.id == RESTAURANTE_ID).first()
        if restaurante is None:
            restaurante = Restaurante(
                id=RESTAURANTE_ID,
                nome="Koma Authority",
                slug="koma-authority",
                plano="premium",
                status_override="Automático",
            )
            db.add(restaurante)
        restaurante.status_override = "Automático"
        restaurante.horarios_funcionamento = None
        restaurante.formas_pagamento_aceitas = [
            "Dinheiro",
            "Cartão de crédito",
            "Cartão de débito",
        ]
        db.commit()

        config = db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == RESTAURANTE_ID,
        ).first()
        if config is None:
            config = ConfiguracaoRestaurante(
                restaurante_id=RESTAURANTE_ID,
                delivery_ativo=True,
                tipo_taxa_entrega="fixa",
                taxa_entrega_fixa=7.0,
            )
            db.add(config)
        config.delivery_ativo = True
        config.tipo_taxa_entrega = "fixa"
        config.taxa_entrega_fixa = 7.0
        db.query(PublicRateLimit).filter(
            PublicRateLimit.restaurante_id == RESTAURANTE_ID,
        ).delete(synchronize_session=False)
        db.commit()

        categoria = db.query(Categoria).filter(
            Categoria.restaurante_id == RESTAURANTE_ID,
            Categoria.id == CATEGORIA_ID,
        ).first()
        if categoria is None:
            db.add(Categoria(
                id=CATEGORIA_ID,
                restaurante_id=RESTAURANTE_ID,
                nome="Authority",
            ))
            db.commit()

        produto = db.query(Produto).filter(
            Produto.restaurante_id == RESTAURANTE_ID,
            Produto.id == PRODUTO_ID,
        ).first()
        if produto is None:
            produto = Produto(
                id=PRODUTO_ID,
                restaurante_id=RESTAURANTE_ID,
                nome="Produto Authority",
                categoria_id=CATEGORIA_ID,
                preco=25.0,
                ativo=True,
            )
            db.add(produto)
        produto.preco = 25.0
        produto.ativo = True
        db.commit()

        usuario = db.query(Usuario).filter(
            Usuario.restaurante_id == RESTAURANTE_ID,
            Usuario.id == USUARIO_ID,
        ).first()
        if usuario is None:
            usuario = Usuario(
                id=USUARIO_ID,
                restaurante_id=RESTAURANTE_ID,
                nome="Operador Authority",
                email="authority@koma.test",
                cargo="admin",
                role="admin",
                status="ativo",
            )
            db.add(usuario)
        usuario.status = "ativo"
        usuario.role = "admin"
        usuario.cargo = "admin"
        db.commit()
        db.query(CaixaTurno).filter_by(restaurante_id=RESTAURANTE_ID).delete()
        db.add(CaixaTurno(restaurante_id=RESTAURANTE_ID, aberto_por_id=USUARIO_ID,
                         saldo_inicial=0, status="aberto"))
        db.commit()
        yield
    finally:
        db.rollback()
        db.query(CaixaTurno).filter_by(restaurante_id=RESTAURANTE_ID).delete()
        db.commit()
        current_restaurante_id.reset(tenant)
        db.close()


def _payload(
    key: str,
    *,
    phone: str = "81944440000",
    fee: float = 0.0,
    payment_detail: str = "dinheiro",
):
    return {
        "restaurante_id": RESTAURANTE_ID,
        "itens": [{
            "produto_id": PRODUTO_ID,
            "quantidade": 1,
            "observacao": "",
        }],
        "cliente_nome": "Cliente Authority",
        "cliente_telefone": phone,
        "endereco_entrega": "Rua do Servidor, 7",
        "taxa_entrega": fee,
        "forma_pagamento": "na_entrega",
        "forma_pagamento_detalhe": payment_detail,
        "tipo_pedido": "delivery",
        "idempotency_key": key,
    }


def test_parser_de_horarios_entende_faixa_e_virada_da_meia_noite():
    tz = ZoneInfo("America/Fortaleza")
    schedule = {"segunda_a_sexta": "18:00 - 02:00"}

    segunda_noite = datetime.datetime(2026, 8, 24, 23, 30, tzinfo=tz)
    terca_madrugada = datetime.datetime(2026, 8, 25, 1, 30, tzinfo=tz)
    sabado_meio_dia = datetime.datetime(2026, 8, 29, 12, 0, tzinfo=tz)

    assert schedule_is_open(schedule, now=segunda_noite) is True
    assert schedule_is_open(schedule, now=terca_madrugada) is True
    assert schedule_is_open(schedule, now=sabado_meio_dia) is False


def test_proxima_abertura_e_comunicada_a_partir_da_mesma_agenda():
    now = datetime.datetime(2026, 9, 18, 16, 30, tzinfo=ZoneInfo("America/Fortaleza"))
    schedule = [{"days": "Segunda a Domingo", "hours": "18:00 - 23:00"}]

    assert schedule_is_open(schedule, now=now) is False
    assert next_schedule_opening_label(schedule, now=now) == "hoje às 18:00"


def test_agenda_informativa_nao_substitui_caixa_aberto():
    restaurant = SimpleNamespace(
        status_override="Automático",
        horarios_funcionamento=None,
    )
    config = SimpleNamespace(delivery_ativo=True)
    assert evaluate_online_order_policy(restaurant, config, modalidade="delivery").accepting_orders is False

    restaurant.status_override = "Forçado Aberto"
    restaurant.horarios_funcionamento = [
        {"days": "Segunda a Domingo", "hours": "Fechado"},
    ]
    policy = evaluate_online_order_policy(restaurant, config, modalidade="delivery")
    assert policy.accepting_orders is False
    assert policy.source == "cash_closed"


def test_cliente_nao_controla_taxa_de_delivery():
    payload = _payload("authority-fee-0001", fee=9999.0)
    response = client.post(
        "/cardapio/pedidos",
        json=payload,
        headers={"X-Idempotency-Key": payload["idempotency_key"]},
    )

    assert response.status_code == 201, response.text
    assert response.json()["total"] == 25.0 + 7.0

    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        comanda = db.query(Comanda).filter(
            Comanda.restaurante_id == RESTAURANTE_ID,
            Comanda.id == response.json()["comanda_id"],
        ).one()
        assert float(comanda.delivery_taxa) == 7.0
    finally:
        current_restaurante_id.reset(tenant)
        db.close()


def test_delivery_desativado_e_bloqueado_no_backend():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        config = db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == RESTAURANTE_ID,
        ).one()
        config.delivery_ativo = False
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()

    response = client.post(
        "/cardapio/pedidos",
        json=_payload("authority-delivery-off-0001"),
    )

    assert response.status_code == 409
    assert response.json()["detail"] == "O delivery está desativado para este restaurante."


def test_configuracao_publica_informa_delivery_desativado():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        config = db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == RESTAURANTE_ID,
        ).one()
        config.delivery_ativo = False
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()

    response = client.get(
        f"/api/cardapio-digital/public?restaurante_id={RESTAURANTE_ID}",
    )

    assert response.status_code == 200, response.text
    assert response.json()["restaurante"]["delivery_ativo"] is False


@pytest.mark.parametrize("payment_detail", ["cartao_credito", "cartao_debito"])
def test_cartao_fisico_e_aceito_com_pagamento_no_atendimento(payment_detail):
    key = f"authority-{payment_detail}-0001"
    payload = _payload(key, payment_detail=payment_detail)
    response = client.post(
        "/cardapio/pedidos",
        json=payload,
        headers={"X-Idempotency-Key": key},
    )

    assert response.status_code == 201, response.text
    assert response.json()["pagamento"] == {
        "status": "pendente_no_atendimento",
        "cobranca_online": False,
    }


def test_cartao_fisico_nao_configurado_e_rejeitado():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        restaurante = db.query(Restaurante).filter(
            Restaurante.id == RESTAURANTE_ID,
        ).one()
        restaurante.formas_pagamento_aceitas = ["Dinheiro"]
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()

    payload = _payload("authority-card-disabled-0001", payment_detail="cartao_credito")
    response = client.post("/cardapio/pedidos", json=payload)

    assert response.status_code == 422
    assert response.json()["detail"] == (
        "A forma de pagamento escolhida não está habilitada pelo restaurante."
    )


def test_horario_informativo_fechado_com_caixa_aberto_aceita_no_backend():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        restaurante = db.query(Restaurante).filter(Restaurante.id == RESTAURANTE_ID).one()
        restaurante.horarios_funcionamento = [
            {"days": "Segunda a Domingo", "hours": "Fechado"},
        ]
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()

    response = client.post(
        "/cardapio/pedidos",
        json=_payload("authority-hours-off-0001"),
    )

    assert response.status_code == 201, response.text


def test_replay_idempotente_nao_quebra_se_loja_fechar_depois():
    payload = _payload("authority-replay-closed-0001")
    first = client.post(
        "/cardapio/pedidos",
        json=payload,
        headers={"X-Idempotency-Key": payload["idempotency_key"]},
    )
    assert first.status_code == 201, first.text

    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        restaurante = db.query(Restaurante).filter(Restaurante.id == RESTAURANTE_ID).one()
        restaurante.status_override = "Forçado Fechado"
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()

    replay = client.post(
        "/cardapio/pedidos",
        json=payload,
        headers={"X-Idempotency-Key": payload["idempotency_key"]},
    )

    assert replay.status_code == 201, replay.text
    assert replay.json()["comanda_id"] == first.json()["comanda_id"]
    assert replay.json()["total"] == first.json()["total"]


def test_criacao_publica_tem_rate_limit_por_telefone(monkeypatch):
    monkeypatch.setattr(
        "app.services.public_orders.rate_limit.MAX_PUBLIC_ORDERS_PER_PHONE", 2
    )
    monkeypatch.setattr(
        "app.services.public_orders.rate_limit.MAX_PUBLIC_ORDERS_PER_IP", 999
    )

    statuses = []
    for index in range(3):
        response = client.post(
            "/cardapio/pedidos",
            json=_payload(
                f"authority-rate-{index:04d}",
                phone="81933330000",
            ),
        )
        statuses.append(response.status_code)

    assert statuses == [201, 201, 429]


@pytest.mark.parametrize('detail,online', [('cartao_credito', False), ('cartao_debito', False), ('pix', False), ('pix', True)])
def test_cash_only_rejects_other_methods_without_creating_order(detail, online):
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        restaurant = db.query(Restaurante).filter_by(id=RESTAURANTE_ID).one()
        restaurant.formas_pagamento_aceitas = ['Dinheiro']
        db.commit()
        before = db.query(Comanda).filter_by(restaurante_id=RESTAURANTE_ID).count()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()
    payload = _payload(f'cash-only-{detail}-{online}', payment_detail=detail)
    if online:
        payload['forma_pagamento'] = 'online'
        payload['cliente_email'] = 'consumer@example.test'
    response = client.post('/cardapio/pedidos', json=payload)
    assert response.status_code == 422, response.text
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        assert db.query(Comanda).filter_by(restaurante_id=RESTAURANTE_ID).count() == before
    finally:
        current_restaurante_id.reset(tenant)
        db.close()


@pytest.mark.parametrize('configured', [['Cartão de débito'], []])
def test_explicit_configuration_rejects_disabled_cash(configured):
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        db.query(Restaurante).filter_by(id=RESTAURANTE_ID).one().formas_pagamento_aceitas = configured
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()
    response = client.post('/cardapio/pedidos', json=_payload('cash-disabled'))
    assert response.status_code == 422, response.text
    assert 'não está habilitada' in response.json()['detail']


def test_cash_only_order_works_without_online_account():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        db.query(Restaurante).filter_by(id=RESTAURANTE_ID).one().formas_pagamento_aceitas = ['Dinheiro']
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()
    response = client.post('/cardapio/pedidos', json=_payload('cash-only-success'))
    assert response.status_code == 201, response.text
    assert response.json()['pagamento']['cobranca_online'] is False


def test_cash_closed_keeps_catalog_and_blocks_new_order():
    db = SessionLocal()
    tenant = current_restaurante_id.set(RESTAURANTE_ID)
    try:
        db.query(CaixaTurno).filter_by(restaurante_id=RESTAURANTE_ID).update({'status': 'fechado'})
        db.commit()
    finally:
        current_restaurante_id.reset(tenant)
        db.close()
    catalog = client.get(f'/api/cardapio-digital/public?restaurante_id={RESTAURANTE_ID}')
    assert catalog.status_code == 200
    assert catalog.json()['restaurante']['aceitando_pedidos'] is False
    assert catalog.json()['restaurante']['origem_disponibilidade'] == 'cash_closed'
    assert any(product['id'] == PRODUTO_ID for product in catalog.json()['produtos'])
    response = client.post('/cardapio/pedidos', json=_payload('closed-catalog'))
    assert response.status_code == 409


@pytest.mark.parametrize("configured,method,expected", [
    ('["CARTAO_DEBITO"]', "cartao_debito", 201),
    ('["Cartão de crédito"]', "cartao_credito", 201),
    ('["Cartão"]', "cartao_credito", 422),
    ('["Crédito"]', "dinheiro", 422),
    ('["Dinheiro"]', "pix", 422),
    ("invalid-json", "dinheiro", 422),
    (None, "pix", 422),
    (None, "dinheiro", 201),
])
def test_menu_payment_legacy_list_and_channel_gate(configured, method, expected, monkeypatch):
    from app.services.online_payments import OnlinePaymentService

    # Ausência de permissão precisa ser rejeitada antes de consultar o recebedor.
    monkeypatch.setattr(OnlinePaymentService, "active_account", lambda *_: pytest.fail("Pix não habilitado"))
    with SessionLocal() as db:
        db.get(Restaurante, RESTAURANTE_ID).formas_pagamento_aceitas = configured
        db.commit()
    payload = _payload(f"permissions-{method}-{expected}-{len(str(configured))}", payment_detail=method)
    if method == "pix":
        payload.update(forma_pagamento="online", cliente_email="consumer@example.test")
    response = client.post("/cardapio/pedidos", json=payload)
    assert response.status_code == expected, response.text
    if expected == 422:
        assert "não está habilitada" in response.json()["detail"]
    else:
        assert response.json()["pagamento"]["cobranca_online"] is False
