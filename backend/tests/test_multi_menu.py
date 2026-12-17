"""Testes de ponta a ponta para múltiplos cardápios operacionais independentes."""
import uuid
import pytest
from decimal import Decimal
from fastapi.testclient import TestClient
from unittest.mock import patch, AsyncMock

from app.main import app
from app.database import engine, Base, SessionLocal, current_restaurante_id
from app.routes.auth import create_access_token
from app.models import (
    ActivityLog,
    Cardapio,
    Categoria,
    ConfiguracaoRestaurante,
    Produto,
    Restaurante,
    Usuario,
    CaixaTurno,
)
from tools.prepare_id6_multi_menu import prepare_id6_multi_menu, MultiMenuPrepError

client = TestClient(app)


def _ensure_tenant(db, rest_id: int, nome: str, slug: str):
    rest = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
    if not rest:
        rest = Restaurante(id=rest_id, nome=nome, plano="bistro", slug=slug, saas_status="active")
        db.add(rest)
        db.flush()
    else:
        rest.saas_status = "active"

    user = db.query(Usuario).filter(Usuario.email == f"admin_{rest_id}@koma.test").first()
    if not user:
        user = Usuario(
            id=str(uuid.uuid4()),
            restaurante_id=rest_id,
            email=f"admin_{rest_id}@koma.test",
            nome=f"Admin {rest_id}",
            role="admin",
            status="ativo",
            senha_hash="test-hash",
        )
        db.add(user)
        db.flush()
    else:
        user.status = "ativo"

    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id).first()
    if not config:
        config = ConfiguracaoRestaurante(
            restaurante_id=rest_id,
            delivery_ativo=True,
            tipos_pedido_ativos=["consumo_local", "retirada", "delivery"],
            pedido_minimo=0.0,
            tipo_taxa_entrega="fixa",
            taxa_entrega_fixa=5.0,
        )
        db.add(config)
        db.flush()

    shift = db.query(CaixaTurno).filter_by(restaurante_id=rest_id, status="aberto").first()
    if not shift:
        db.add(CaixaTurno(restaurante_id=rest_id, aberto_por_id=user.id, saldo_inicial=0, status="aberto"))
        db.flush()

    db.commit()
    token = create_access_token(subject=user.id, restaurante_id=rest_id, role="admin")
    return rest, user, config, token


def test_multi_menu_tenant_isolation():
    """Valida isolamento multi-tenant: tenant A não acessa nem modifica cardápios de tenant B."""
    db = SessionLocal()
    token_var = current_restaurante_id.set(888)
    try:
        _, _, _, token_888 = _ensure_tenant(db, 888, "Tenant 888", "tenant-888")
        current_restaurante_id.set(889)
        _, _, _, token_889 = _ensure_tenant(db, 889, "Tenant 889", "tenant-889")

        # 1. Tenant 888 cria um cardápio
        headers_888 = {"Authorization": f"Bearer {token_888}"}
        res = client.post(
            "/produtos/menus",
            json={"nome": "Cardápio 888", "identificador": "menu-888", "ordem_exibicao": 1},
            headers=headers_888,
        )
        assert res.status_code == 201, res.text
        menu_888_id = res.json()["id"]

        # 2. Tenant 889 lista cardápios e NÃO deve ver o do 888
        headers_889 = {"Authorization": f"Bearer {token_889}"}
        res = client.get("/produtos/menus", headers=headers_889)
        assert res.status_code == 200
        data = res.json()
        assert not any(m["id"] == menu_888_id for m in data["cardapios"])

        # 3. Tenant 889 tenta publicar o cardápio do 888 -> 404
        res = client.post(f"/produtos/menus/{menu_888_id}/publicar", headers=headers_889)
        assert res.status_code == 404

        # 4. Tenant 889 tenta criar produto apontando para cardápio do 888 -> 400
        cat889 = Categoria(id="cat-889", restaurante_id=889, nome="Cat 889")
        db.add(cat889)
        db.commit()
        res = client.post(
            "/produtos/",
            json={
                "id": f"p889-{uuid.uuid4().hex[:6]}",
                "nome": "Produto Invasor",
                "categoria_id": "cat-889",
                "preco": 10.0,
                "cardapio_id": menu_888_id,
            },
            headers=headers_889,
        )
        assert res.status_code == 400
        assert "O cardápio informado não existe" in res.json()["detail"]
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_menu_publishing_and_switching():
    """Valida publicação manual e troca atômica entre cardápios."""
    db = SessionLocal()
    token_var = current_restaurante_id.set(887)
    try:
        rest, _, _, token = _ensure_tenant(db, 887, "Tenant 887", "tenant-887")
        headers = {"Authorization": f"Bearer {token}"}

        # Cria Manhã e Meio-Dia
        res1 = client.post(
            "/produtos/menus",
            json={"nome": "Manhã", "identificador": "manha", "ordem_exibicao": 1},
            headers=headers,
        )
        assert res1.status_code == 201
        menu_manha_id = res1.json()["id"]

        res2 = client.post(
            "/produtos/menus",
            json={"nome": "Meio-Dia", "identificador": "meio-dia", "ordem_exibicao": 2},
            headers=headers,
        )
        assert res2.status_code == 201
        menu_meio_dia_id = res2.json()["id"]

        db.add(Categoria(id="refeicoes-887", restaurante_id=887, nome="Refeições"))
        db.flush()
        db.add_all([
            Produto(id=f"item-{i}-887", restaurante_id=887, nome=f"Refeição {i}", categoria_id="refeicoes-887",
                    cardapio_id=mid, preco=15, ativo=True)
            for i, mid in enumerate([menu_manha_id, menu_meio_dia_id])
        ])
        db.commit()

        # Publica Manhã
        with patch("app.routes.products.notify_catalog_update"):
            res_pub1 = client.post(f"/produtos/menus/{menu_manha_id}/publicar", headers=headers)
            assert res_pub1.status_code == 200
            assert res_pub1.json()["cardapio_ativo_id"] == menu_manha_id
            assert res_pub1.json()["cardapio_ativo_nome"] == "Manhã"

        # Verifica na API pública
        res_pub = client.get(f"/api/cardapio-digital/public?slug={rest.slug}")
        assert res_pub.status_code == 200
        assert res_pub.json()["restaurante"]["cardapio_ativo_id"] == menu_manha_id
        assert res_pub.json()["restaurante"]["cardapio_ativo_nome"] == "Manhã"

        # Publica Meio-Dia
        with patch("app.routes.products.notify_catalog_update"):
            res_pub2 = client.post(f"/produtos/menus/{menu_meio_dia_id}/publicar", headers=headers)
            assert res_pub2.status_code == 200
            assert res_pub2.json()["cardapio_ativo_id"] == menu_meio_dia_id
            assert res_pub2.json()["cardapio_ativo_nome"] == "Meio-Dia"

        # Verifica na API pública que Meio-Dia é agora o ativo
        res_pub = client.get(f"/api/cardapio-digital/public?slug={rest.slug}")
        assert res_pub.status_code == 200
        assert res_pub.json()["restaurante"]["cardapio_ativo_id"] == menu_meio_dia_id
        assert res_pub.json()["restaurante"]["cardapio_ativo_nome"] == "Meio-Dia"

        # Re-publicar Meio-Dia é idempotente
        res_idem = client.post(f"/produtos/menus/{menu_meio_dia_id}/publicar", headers=headers)
        assert res_idem.status_code == 200
        assert res_idem.json()["status"] == "publicado"
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_product_exclusive_membership_and_transfer():
    """Valida exclusividade do produto em um cardápio e transferência com preservação de ID."""
    db = SessionLocal()
    token_var = current_restaurante_id.set(886)
    try:
        rest, _, _, token = _ensure_tenant(db, 886, "Tenant 886", "tenant-886")
        headers = {"Authorization": f"Bearer {token}"}

        # Cria categoria
        cat886 = Categoria(id="cat-886", restaurante_id=886, nome="Geral 886")
        db.add(cat886)
        db.commit()

        # Cria 2 cardápios
        res_m1 = client.post("/produtos/menus", json={"nome": "Menu 1", "identificador": "m1"}, headers=headers)
        assert res_m1.status_code == 201
        m1_id = res_m1.json()["id"]
        res_m2 = client.post("/produtos/menus", json={"nome": "Menu 2", "identificador": "m2"}, headers=headers)
        assert res_m2.status_code == 201
        m2_id = res_m2.json()["id"]

        # Cria produto no Menu 1
        prod_id = f"p886-{uuid.uuid4().hex[:6]}"
        res_p = client.post(
            "/produtos/",
            json={
                "id": prod_id,
                "nome": "Item Exclusivo",
                "categoria_id": "cat-886",
                "preco": 25.50,
                "cardapio_id": m1_id,
            },
            headers=headers,
        )
        assert res_p.status_code == 201
        assert res_p.json()["cardapio_id"] == m1_id

        # Transfere produto para Menu 2
        res_patch = client.patch(
            f"/produtos/{prod_id}/cardapio",
            json={"cardapio_id": m2_id},
            headers=headers,
        )
        assert res_patch.status_code == 200
        assert res_patch.json()["cardapio_id"] == m2_id
        assert res_patch.json()["id"] == prod_id
        assert float(res_patch.json()["preco"]) == 25.50

        # Transfere para None (desatribuído)
        res_unassign = client.patch(
            f"/produtos/{prod_id}/cardapio",
            json={"cardapio_id": None},
            headers=headers,
        )
        assert res_unassign.status_code == 200
        assert res_unassign.json()["cardapio_id"] is None
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_digital_menu_and_order_validation():
    """Valida filtro do cardápio digital pelo cardápio ativo e bloqueio de produtos inativos no checkout."""
    db = SessionLocal()
    token_var = current_restaurante_id.set(885)
    try:
        rest, _, config, token = _ensure_tenant(db, 885, "Tenant 885", "tenant-885")
        headers = {"Authorization": f"Bearer {token}"}

        # Cria categorias
        cat1 = Categoria(id="cat-manha-885", restaurante_id=885, nome="Matinal")
        cat2 = Categoria(id="cat-almoco-885", restaurante_id=885, nome="Almoço")
        db.add_all([cat1, cat2])
        db.commit()

        # Cria Cardápios
        res_m1 = client.post("/produtos/menus", json={"nome": "Manhã", "identificador": "manha"}, headers=headers)
        assert res_m1.status_code == 201
        m1_id = res_m1.json()["id"]
        res_m2 = client.post("/produtos/menus", json={"nome": "Meio-Dia", "identificador": "meio-dia"}, headers=headers)
        assert res_m2.status_code == 201
        m2_id = res_m2.json()["id"]

        # Cria Produto 1 em Manhã e Produto 2 em Meio-Dia
        p1 = Produto(
            id="prod-cuscuz-885",
            restaurante_id=885,
            categoria_id="cat-manha-885",
            cardapio_id=m1_id,
            nome="Cuscuz com Ovo",
            preco=10.0,
            ativo=True,
        )
        p2 = Produto(
            id="prod-quentinha-885",
            restaurante_id=885,
            categoria_id="cat-almoco-885",
            cardapio_id=m2_id,
            nome="Quentinha G",
            preco=22.0,
            ativo=True,
        )
        p3 = Produto(
            id="prod-sem-cardapio-885",
            restaurante_id=885,
            categoria_id="cat-manha-885",
            cardapio_id=None,
            nome="Item Sem Cardápio",
            preco=15.0,
            ativo=True,
        )
        p4 = Produto(
            id="prod-cafe-pendente-885",
            restaurante_id=885,
            categoria_id="cat-manha-885",
            cardapio_id=m1_id,
            nome="Café Pendente",
            preco=0.0,
            ativo=True,
        )
        db.add_all([p1, p2, p3, p4])
        db.commit()

        # Publica Manhã
        client.post(f"/produtos/menus/{m1_id}/publicar", headers=headers)

        # 1. Cardápio Digital deve retornar Cuscuz e categoria Matinal, mas NÃO Quentinha nem categoria Almoço
        res_digital = client.get(f"/api/cardapio-digital/public?slug={rest.slug}")
        assert res_digital.status_code == 200
        prods = res_digital.json()["produtos"]
        prod_ids = [p["id"] for p in prods]
        assert "prod-cuscuz-885" in prod_ids
        assert "prod-quentinha-885" not in prod_ids
        assert "prod-sem-cardapio-885" not in prod_ids

        cats = res_digital.json()["categorias"]
        cat_ids = [c["id"] for c in cats]
        assert "cat-manha-885" in cat_ids
        assert "cat-almoco-885" not in cat_ids

        # 2. Checkout: Tentar pedir Quentinha (cardápio Meio-Dia, inativo no momento) deve ser REJEITADO (400)
        order_payload_invalid = {
            "restaurante_id": 885,
            "itens": [{"produto_id": "prod-quentinha-885", "quantidade": 1}],
            "cliente_nome": "Cliente Teste",
            "cliente_telefone": "11988887777",
            "endereco_entrega": "Rua Teste, 100",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order_bad = client.post("/cardapio/pedidos", json=order_payload_invalid)
        assert res_order_bad.status_code == 400
        assert "pertence a um cardápio inativo no momento" in res_order_bad.json()["detail"]

        # 2b. Checkout: Tentar pedir Item Sem Cardápio (cardapio_id=None) quando multi-cardápio está ativo deve ser REJEITADO (400)
        order_payload_sem_cardapio = {
            "restaurante_id": 885,
            "itens": [{"produto_id": "prod-sem-cardapio-885", "quantidade": 1}],
            "cliente_nome": "Cliente Teste",
            "cliente_telefone": "11988887777",
            "endereco_entrega": "Rua Teste, 100",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order_sem_cardapio = client.post("/cardapio/pedidos", json=order_payload_sem_cardapio)
        assert res_order_sem_cardapio.status_code == 400
        assert "pertence a um cardápio inativo no momento" in res_order_sem_cardapio.json()["detail"]

        # 2c. Checkout: Tentar pedir Bebida/Item com preco=0.00 deve ser REJEITADO (400)
        order_payload_cafe_zero = {
            "restaurante_id": 885,
            "itens": [{"produto_id": "prod-cafe-pendente-885", "quantidade": 1}],
            "cliente_nome": "Cliente Teste",
            "cliente_telefone": "11988887777",
            "endereco_entrega": "Rua Teste, 100",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order_cafe_zero = client.post("/cardapio/pedidos", json=order_payload_cafe_zero)
        assert res_order_cafe_zero.status_code == 400
        assert "possui preço pendente ou inválido" in res_order_cafe_zero.json()["detail"]

        # 3. Checkout: Pedir Cuscuz (cardápio Manhã, ativo, com preço válido) deve ter SUCESSO (201)
        order_payload_valid = {
            "restaurante_id": 885,
            "itens": [{"produto_id": "prod-cuscuz-885", "quantidade": 1}],
            "cliente_nome": "Cliente Teste",
            "cliente_telefone": "11988887777",
            "endereco_entrega": "Rua Teste, 100",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order_ok = client.post("/cardapio/pedidos", json=order_payload_valid)
        assert res_order_ok.status_code == 201
        assert res_order_ok.json()["status"] == "success"

        # 4. Agora troca o cardápio ativo para Meio-Dia
        client.post(f"/produtos/menus/{m2_id}/publicar", headers=headers)

        # 5. Agora o Cuscuz deve ser REJEITADO e a Quentinha deve ser ACEITA
        res_order_cuscuz = client.post("/cardapio/pedidos", json=order_payload_valid)
        assert res_order_cuscuz.status_code == 400
        assert "pertence a um cardápio inativo no momento" in res_order_cuscuz.json()["detail"]

        res_order_quentinha = client.post("/cardapio/pedidos", json=order_payload_invalid)
        assert res_order_quentinha.status_code == 201

    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_legacy_single_menu_tenant_non_regression():
    """Valida não-regressão: restaurantes com cardápio único continuam funcionando sem cardapio_ativo_id."""
    db = SessionLocal()
    token_var = current_restaurante_id.set(884)
    try:
        rest, _, config, token = _ensure_tenant(db, 884, "Tenant Legado 884", "tenant-884")
        # Garante que cardapio_ativo_id é None
        config.cardapio_ativo_id = None
        db.commit()

        # Cria produto sem cardapio_id
        cat = Categoria(id="cat-legada-884", restaurante_id=884, nome="Tradicional")
        db.add(cat)
        db.commit()

        p = Produto(
            id="prod-legado-884",
            restaurante_id=884,
            categoria_id="cat-legada-884",
            cardapio_id=None,
            nome="Pizza Tradicional",
            preco=45.0,
            ativo=True,
        )
        db.add(p)
        db.commit()

        # Digital menu retorna produto normalmente
        res_pub = client.get(f"/api/cardapio-digital/public?slug={rest.slug}")
        assert res_pub.status_code == 200
        assert res_pub.json()["restaurante"]["cardapio_ativo_id"] is None
        assert any(prod["id"] == "prod-legado-884" for prod in res_pub.json()["produtos"])

        # Pedido é aceito normalmente
        order_payload = {
            "restaurante_id": 884,
            "itens": [{"produto_id": "prod-legado-884", "quantidade": 1}],
            "cliente_nome": "Cliente Legado",
            "cliente_telefone": "11977776666",
            "endereco_entrega": "Rua Antiga, 50",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order = client.post("/cardapio/pedidos", json=order_payload)
        assert res_order.status_code == 201
        assert res_order.json()["status"] == "success"
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_prepare_id6_tool_safety_and_idempotence():
    """Valida ferramenta de preparação: restrição ao tenant 6, pausa padrão e idempotência."""
    # Garante que tenant 6 existe no banco local de teste
    db = SessionLocal()
    token_var = current_restaurante_id.set(6)
    try:
        _ensure_tenant(db, 6, "Quentinhas Caseiras", "quentinhas-caseiras")
    finally:
        current_restaurante_id.reset(token_var)
        db.close()

    # Falha se tenant != 6
    with pytest.raises(MultiMenuPrepError):
        prepare_id6_multi_menu(tenant_id=999)

    # Executa dry-run
    res_dry = prepare_id6_multi_menu(tenant_id=6, apply=False)
    assert res_dry["apply"] is False
    assert res_dry["tenant_id"] == 6

    # Executa com apply
    res_apply1 = prepare_id6_multi_menu(tenant_id=6, apply=True)
    assert res_apply1["apply"] is True

    # Executa segunda vez: 100% idempotente
    res_apply2 = prepare_id6_multi_menu(tenant_id=6, apply=True)
    assert res_apply2["cardapio_manha"]["created"] is False
    assert res_apply2["cardapio_meio_dia"]["created"] is False
    assert len(res_apply2["products_created_morning"]) == 0


def test_complete_operational_flow_with_cashier_and_switch():
    """Valida o fluxo operacional completo de 9 etapas:
    1. Publicar Manhã
    2. Visualizar somente produtos da Manhã no cardápio digital
    3. Criar pedido de teste usando o checkout canônico
    4. Confirmar que o pedido chega ao Caixa
    5. Publicar Meio-Dia
    6. Confirmar que o PDV e o cardápio digital exibem somente Meio-Dia
    7. Confirmar que o pedido anterior da Manhã continua íntegro no Caixa
    8. Bloquear checkout com produto do cardápio anterior
    9. Confirmar que outros restaurantes não sofrem alterações
    """
    db = SessionLocal()
    token_var = current_restaurante_id.set(883)
    try:
        rest883, _, config883, token883 = _ensure_tenant(db, 883, "Restaurante 883", "restaurante-883")
        headers883 = {"Authorization": f"Bearer {token883}"}

        # Tenant de controle 882
        current_restaurante_id.set(882)
        rest882, _, config882, token882 = _ensure_tenant(db, 882, "Restaurante Controle 882", "restaurante-882")
        headers882 = {"Authorization": f"Bearer {token882}"}
        cat882 = Categoria(id="cat-882", restaurante_id=882, nome="Controle")
        prod882 = Produto(id="prod-882", restaurante_id=882, categoria_id="cat-882", nome="Item Controle", preco=50.0, ativo=True)
        db.add_all([cat882, prod882])
        db.commit()

        # Volta para 883
        current_restaurante_id.set(883)

        # Categorias de 883
        cat_manha = Categoria(id="cat-manha-883", restaurante_id=883, nome="Matinal 883")
        cat_almoco = Categoria(id="cat-almoco-883", restaurante_id=883, nome="Almoço 883")
        db.add_all([cat_manha, cat_almoco])
        db.commit()

        # Cria Manhã e Meio-Dia
        res_m1 = client.post("/produtos/menus", json={"nome": "Manhã", "identificador": "manha", "ordem_exibicao": 1}, headers=headers883)
        assert res_m1.status_code == 201
        m1_id = res_m1.json()["id"]

        res_m2 = client.post("/produtos/menus", json={"nome": "Meio-Dia", "identificador": "meio-dia", "ordem_exibicao": 2}, headers=headers883)
        assert res_m2.status_code == 201
        m2_id = res_m2.json()["id"]

        p_manha = Produto(
            id="prod-tapioca-883",
            restaurante_id=883,
            categoria_id="cat-manha-883",
            cardapio_id=m1_id,
            nome="Tapioca Amanteigada",
            preco=8.0,
            ativo=True,
        )
        p_almoco = Produto(
            id="prod-feijoada-883",
            restaurante_id=883,
            categoria_id="cat-almoco-883",
            cardapio_id=m2_id,
            nome="Feijoada Completa",
            preco=28.0,
            ativo=True,
        )
        db.add_all([p_manha, p_almoco])
        db.commit()

        # Ativação conjunta é explícita e não pode incluir outro tenant.
        both = client.put("/produtos/menus/ativos", json=[m1_id, m2_id], headers=headers883)
        assert both.status_code == 200, both.text
        assert both.json()["cardapios_ativos_ids"] == [m1_id, m2_id]
        catalog = client.get("/produtos/catalogo", headers=headers883).json()
        assert catalog["cardapios_ativos_ids"] == [m1_id, m2_id]
        public = client.get(f"/api/cardapio-digital/public?slug={rest883.slug}")
        assert {"prod-tapioca-883", "prod-feijoada-883"} <= {p["id"] for p in public.json()["produtos"]}
        mixed = client.post("/cardapio/pedidos", json={
            "restaurante_id": 883,
            "itens": [{"produto_id": "prod-tapioca-883", "quantidade": 1}, {"produto_id": "prod-feijoada-883", "quantidade": 1}],
            "cliente_nome": "Teste", "cliente_telefone": "11988881234",
            "endereco_entrega": "Rua de teste", "forma_pagamento": "na_entrega", "tipo_pedido": "delivery",
        })
        assert mixed.status_code == 201, mixed.text
        assert client.put("/produtos/menus/ativos", json=[], headers=headers883).status_code == 400
        assert client.put("/produtos/menus/ativos", json=[m1_id, m1_id], headers=headers883).status_code == 400
        assert client.put("/produtos/menus/ativos", json=[m1_id, "outro-tenant"], headers=headers883).status_code == 404
        assert client.get("/produtos/catalogo", headers=headers883).json()["cardapios_ativos_ids"] == [m1_id, m2_id]

        # 1. Publicar Manhã
        res_pub1 = client.post(f"/produtos/menus/{m1_id}/publicar", headers=headers883)
        assert res_pub1.status_code == 200
        assert res_pub1.json()["cardapio_ativo_id"] == m1_id

        # 2. Visualizar somente produtos da Manhã no cardápio digital
        res_dig1 = client.get(f"/api/cardapio-digital/public?slug={rest883.slug}")
        assert res_dig1.status_code == 200
        prods_dig1 = [p["id"] for p in res_dig1.json()["produtos"]]
        assert "prod-tapioca-883" in prods_dig1
        assert "prod-feijoada-883" not in prods_dig1

        # 3. Criar pedido de teste usando o checkout canônico
        order_manha = {
            "restaurante_id": 883,
            "itens": [{"produto_id": "prod-tapioca-883", "quantidade": 2}],
            "cliente_nome": "Cliente Matinal",
            "cliente_telefone": "11988881234",
            "endereco_entrega": "Av. Brasil, 500",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order1 = client.post("/cardapio/pedidos", json=order_manha)
        assert res_order1.status_code == 201
        order1_id = res_order1.json()["comanda_id"]

        # 4. Confirmar que o pedido chega ao Caixa
        res_caixa1 = client.get("/comandas/detalhes/todos?fechada=false", headers=headers883)
        assert res_caixa1.status_code == 200
        caixa_order_ids1 = [c["id"] for c in res_caixa1.json()]
        assert order1_id in caixa_order_ids1

        # 5. Publicar Meio-Dia
        res_pub2 = client.post(f"/produtos/menus/{m2_id}/publicar", headers=headers883)
        assert res_pub2.status_code == 200
        assert res_pub2.json()["cardapio_ativo_id"] == m2_id

        # 6. Confirmar que o PDV e o cardápio digital exibem somente Meio-Dia
        res_dig2 = client.get(f"/api/cardapio-digital/public?slug={rest883.slug}")
        assert res_dig2.status_code == 200
        prods_dig2 = [p["id"] for p in res_dig2.json()["produtos"]]
        assert "prod-feijoada-883" in prods_dig2
        assert "prod-tapioca-883" not in prods_dig2

        res_cat = client.get("/produtos/catalogo", headers=headers883)
        assert res_cat.status_code == 200
        assert res_cat.json()["cardapio_ativo_id"] == m2_id

        # 7. Confirmar que o pedido anterior da Manhã continua no Caixa
        res_caixa2 = client.get("/comandas/detalhes/todos?fechada=false", headers=headers883)
        assert res_caixa2.status_code == 200
        caixa_order_ids2 = [c["id"] for c in res_caixa2.json()]
        assert order1_id in caixa_order_ids2

        # 8. Bloquear checkout com produto do cardápio anterior (Tapioca / Manhã)
        res_order_blocked = client.post("/cardapio/pedidos", json=order_manha)
        assert res_order_blocked.status_code == 400
        assert "pertence a um cardápio inativo no momento" in res_order_blocked.json()["detail"]

        # Meio-Dia também precisa aceitar pedidos e preservar ambos ao voltar à Manhã.
        order_almoco = {
            **order_manha,
            "itens": [{"produto_id": "prod-feijoada-883", "quantidade": 1}],
        }
        res_order2 = client.post("/cardapio/pedidos", json=order_almoco)
        assert res_order2.status_code == 201, res_order2.text
        order2_id = res_order2.json()["comanda_id"]
        assert client.post(f"/produtos/menus/{m1_id}/publicar", headers=headers883).status_code == 200
        res_dig3 = client.get(f"/api/cardapio-digital/public?slug={rest883.slug}")
        assert res_dig3.status_code == 200
        ids3 = {p["id"] for p in res_dig3.json()["produtos"]}
        assert "prod-tapioca-883" in ids3 and "prod-feijoada-883" not in ids3
        assert client.post("/cardapio/pedidos", json=order_almoco).status_code == 400
        res_caixa3 = client.get("/comandas/detalhes/todos?fechada=false", headers=headers883)
        assert res_caixa3.status_code == 200
        assert {order1_id, order2_id} <= {c["id"] for c in res_caixa3.json()}

        # 9. Confirmar que outros restaurantes (tenant 882) não sofreram alterações
        res_dig882 = client.get(f"/api/cardapio-digital/public?slug={rest882.slug}")
        assert res_dig882.status_code == 200
        prods_dig882 = [p["id"] for p in res_dig882.json()["produtos"]]
        assert "prod-882" in prods_dig882

        order_882 = {
            "restaurante_id": 882,
            "itens": [{"produto_id": "prod-882", "quantidade": 1}],
            "cliente_nome": "Cliente 882",
            "cliente_telefone": "11977770000",
            "endereco_entrega": "Rua 882, 10",
            "forma_pagamento": "na_entrega",
            "tipo_pedido": "delivery",
        }
        res_order_882 = client.post("/cardapio/pedidos", json=order_882)
        assert res_order_882.status_code == 201
        assert res_order_882.json()["status"] == "success"
    finally:
        current_restaurante_id.reset(token_var)
        db.close()



def test_publish_requires_sellable_selection_and_preserves_previous_menus():
    with SessionLocal() as db:
        rid = 792
        ctx = current_restaurante_id.set(rid)
        try:
            _, _, config, token = _ensure_tenant(db, rid, "Bancada noturna", "bancada-noturna-792")
            headers = {"Authorization": f"Bearer {token}"}
            menus = {}
            for name in ("almoco", "noite", "extra"):
                r = client.post("/produtos/menus", headers=headers, json={"nome": name, "identificador": name})
                assert r.status_code == 201, r.text
                menus[name] = r.json()["id"]
            db.add(Categoria(id="refeicoes", restaurante_id=rid, nome="Refeições"))
            db.flush()
            db.add_all([
                Produto(id=name, nome=name, restaurante_id=rid, categoria_id="refeicoes",
                        cardapio_id=menus.get(menu), preco=preco, ativo=ativo, somente_promocao=exclusivo)
                for name, menu, preco, ativo, exclusivo in (
                    ("almoco", "almoco", 18, True, False), ("extra", "extra", 8, True, False),
                    ("sopa", "noite", 0, False, False), ("sem-preco", "noite", 0, True, False),
                    ("parte", "noite", 12, True, True), ("pao", "noite", 4, True, True),
                    ("sem-menu", None, 16, True, False),
                )
            ])
            offer = {"id": "combo-qa", "nome": "Combo QA", "componentes": [["parte"], ["pao"]], "preco": 13, "ativo": True}
            config.promocoes = [{**offer, "fim_em": "2020-12-31T22:00:00+00:00"}]
            db.commit()
            endpoint = "/produtos/menus/ativos"
            public = "/api/cardapio-digital/public?slug=bancada-noturna-792"
            publish = f"/produtos/menus/{menus['noite']}/publicar"
            previous = [menus["almoco"], menus["extra"]]
            assert client.put(endpoint, headers=headers, json=previous).status_code == 200
            with patch("app.routes.products.notify_catalog_update") as notify:
                assert client.post(publish, headers=headers).status_code == 409
                assert client.put(endpoint, headers=headers, json=[menus["noite"]]).status_code == 409
                notify.assert_not_called()
            assert client.get("/produtos/catalogo", headers=headers).json()["cardapios_ativos_ids"] == previous
            assert {p["id"] for p in client.get(public).json()["produtos"]} == {"almoco", "extra"}
            assert client.put(endpoint, headers=headers, json=[menus["almoco"], menus["noite"]]).status_code == 200
            assert client.put(endpoint, headers=headers, json=[menus["noite"]]).status_code == 409

            # A oferta vigente pode ser vendida sem produtos avulsos.
            db.refresh(config)
            config.promocoes = [offer]
            db.commit()
            assert client.post(publish, headers=headers).status_code == 200
            assert [p["id"] for p in client.get(public).json()["promocoes"]] == ["combo-qa"]

            db.refresh(config)
            config.promocoes = []
            db.commit()
            assert client.put("/produtos/sopa", headers=headers, json={"preco": 12, "ativo": True}).status_code == 200
            with patch("app.routes.products.notify_catalog_update") as notify:
                assert client.post(publish, headers=headers).status_code == 200
                notify.assert_called_once()
            assert client.get("/produtos/catalogo", headers=headers).json()["cardapios_ativos_ids"] == [menus["noite"]]
            assert "sopa" in {p["id"] for p in client.get(public).json()["produtos"]}
        finally:
            current_restaurante_id.reset(ctx)


def test_shared_product_has_one_identity_and_checkout_follows_active_memberships():
    db = SessionLocal()
    tenant = 870
    token_var = current_restaurante_id.set(tenant)
    try:
        rest, _, _, token = _ensure_tenant(db, tenant, "Bancada Pudim", "bancada-pudim")
        headers = {"Authorization": f"Bearer {token}"}
        db.add(Categoria(id="doces", restaurante_id=tenant, nome="Sobremesas"))
        db.commit()

        def menu(name, ident, auth=headers):
            response = client.post(
                "/produtos/menus", json={"nome": name, "identificador": ident}, headers=auth,
            )
            assert response.status_code == 201, response.text
            return response.json()["id"]

        lunch, dinner, morning = menu("Meio-Dia", "almoco"), menu("Noite", "noite"), menu("Manhã", "manha")
        current_restaurante_id.set(871)
        _, _, _, other = _ensure_tenant(db, 871, "Outra bancada", "outra-bancada")
        foreign_menu = menu("Fora", "fora", {"Authorization": f"Bearer {other}"})
        current_restaurante_id.set(tenant)
        product = {"id": "pudim", "nome": "Pudim", "categoria_id": "doces", "cardapio_id": lunch, "preco": 12.50}
        create = client.post("/produtos/", headers=headers, json=product)
        assert create.status_code == 201, create.text
        bad = client.put(f"/produtos/pudim/cardapios/{foreign_menu}", headers=headers)
        assert bad.status_code == 400, bad.text
        bad_edit = client.put("/produtos/pudim", headers=headers, json={
            "preco": 1, "cardapios_extras_ids": [dinner, foreign_menu],
        })
        assert bad_edit.status_code == 400, bad_edit.text

        for _ in range(2):
            added = client.put(f"/produtos/pudim/cardapios/{dinner}", headers=headers)
            assert added.status_code == 200, added.text
            assert added.json()["cardapio_id"] == lunch
            assert added.json()["cardapios_extras_ids"] == [dinner]
            assert added.json()["preco"] == 12.50
        created = client.post("/produtos/", headers=headers, json={
            **product, "id": "bolo", "nome": "Bolo", "cardapios_extras_ids": [dinner, dinner, lunch], "ativo": False,
        })
        assert created.status_code == 201, created.text
        assert created.json()["cardapios_extras_ids"] == [dinner]

        # Noite has no sellable product with Noite as its primary ID.
        pub = client.post(f"/produtos/menus/{dinner}/publicar", headers=headers)
        assert pub.status_code == 200, pub.text
        assert pub.json()["cardapio_ativo_id"] == dinner
        public = f"/api/cardapio-digital/public?slug={rest.slug}"
        assert [x["id"] for x in client.get(public).json()["produtos"]] == ["pudim"]
        assert [x["id"] for x in client.get(public).json()["categorias"]] == ["doces"]
        with patch("app.routes.products.notify_catalog_update") as notify:
            blocked = client.put("/produtos/pudim", headers=headers, json={
                "cardapios_extras_ids": [], "preco": 99.0,
            })
            assert blocked.status_code == 409, blocked.text
            assert "último produto" in blocked.json()["detail"]
            notify.assert_not_called()
        still_live = client.get(public).json()
        assert still_live["restaurante"]["cardapio_ativo_id"] == dinner
        assert [x["id"] for x in still_live["produtos"]] == ["pudim"]
        assert still_live["produtos"][0]["preco"] == 12.50
        order = {
            "restaurante_id": tenant, "itens": [{"produto_id": "pudim", "quantidade": 1}],
            "cliente_nome": "Cliente Teste", "cliente_telefone": "11988887777",
            "endereco_entrega": "Rua Teste, 100", "forma_pagamento": "na_entrega", "tipo_pedido": "delivery",
        }
        accepted = client.post("/cardapio/pedidos", json=order)
        assert accepted.status_code in (200, 201), accepted.text

        combined = client.put("/produtos/menus/ativos", headers=headers, json=[dinner, lunch])
        assert combined.status_code == 200, combined.text
        assert [x["id"] for x in client.get(public).json()["produtos"]] == ["pudim"]
        catalog = client.get("/produtos/catalogo", headers=headers).json()["produtos"]
        assert [x["cardapios_extras_ids"] for x in catalog if x["id"] == "pudim"] == [[dinner]]

        # Add an independent Noite item so the menu can remain published when Pudim is removed.
        standin = client.post("/produtos/", headers=headers, json={
            **product, "id": "sopa", "nome": "Sopa", "cardapio_id": dinner,
        })
        assert standin.status_code == 201, standin.text
        assert client.post(f"/produtos/menus/{dinner}/publicar", headers=headers).status_code == 200
        unlinked = client.put("/produtos/pudim", headers=headers, json={"cardapios_extras_ids": []})
        assert unlinked.status_code == 200, unlinked.text
        assert unlinked.json()["cardapio_id"] == lunch
        assert [x["id"] for x in client.get(public).json()["produtos"]] == ["sopa"]
        rejected = client.post("/cardapio/pedidos", json={**order, "cliente_telefone": "11988887778"})
        assert rejected.status_code == 400, rejected.text
        assert "cardápio inativo" in rejected.json()["detail"]
        assert client.post(f"/produtos/menus/{morning}/publicar", headers=headers).status_code == 409
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_draft_import_preview_then_paused_apply_without_touching_live_catalog():
    db = SessionLocal()
    tenant = 872
    token_var = current_restaurante_id.set(tenant)
    try:
        restaurant, _, _, token = _ensure_tenant(db, tenant, "Bancada Rascunho", "bancada-rascunho")
        headers = {"Authorization": f"Bearer {token}"}
        def create_menu(name):
            response = client.post("/produtos/menus", headers=headers, json={"nome": name, "identificador": name.lower()})
            assert response.status_code == 201, response.text
            return response.json()["id"]
        lunch, night = create_menu("Dia"), create_menu("Noite")
        db.add(Categoria(id="doces", nome="Doces", destino_impressao="BAR", restaurante_id=tenant))
        db.flush()
        db.add(Produto(id="pudim", nome="Pudim", categoria_id="doces", cardapio_id=lunch, preco=12, ativo=True, restaurante_id=tenant))
        db.commit()
        path = "/produtos/importar/rascunho"
        base = {"cardapio_id": night, "products": [
            {"id": "pudim-novo", "nome": "PUDIM", "categoria_id": "doces", "categoria_nome": "Doces", "preco": 21},
            {"id": "sopa", "nome": "Sopa", "categoria_id": "caldos", "categoria_nome": "Caldos", "destino_impressao": "COZINHA"},
            {"id": "bolo", "nome": "Bolo", "categoria_id": "cat-doces", "categoria_nome": "Doces", "preco": "14.50"},
        ]}
        with patch("app.routes.products.notify_catalog_update") as notify:
            preview = client.post(path, json=base, headers=headers)
            assert preview.status_code == 200, preview.text
            plan = preview.json()
            assert plan["status"] == "previa"
            assert [x["acao"] for x in plan["itens"]] == ["revisar_existente", "criar_pausado", "criar_pausado"]
            assert plan["itens"][0]["existentes_ids"] == ["pudim"]
            assert plan["itens"][1]["preco_pendente"]
            assert plan["itens"][2]["categoria_id"] == "doces"
            assert not db.query(Produto).filter_by(restaurante_id=tenant, id="sopa").first()
            assert not db.query(Categoria).filter_by(restaurante_id=tenant, id="caldos").first()
            notify.assert_not_called()
            confirmed = dict(base, confirmacao=plan["confirmacao"])
            bad = client.post(path, headers=headers, json={**confirmed, "products": base["products"][:2]})
            assert bad.status_code == 409, bad.text
            assert client.post(path, headers=headers, json={**base, "cardapio_id": "outro-tenant"}).status_code == 404
            saved = client.post(path, headers=headers, json=confirmed)
            assert saved.status_code == 200, saved.text
            assert saved.json()["produtos_criados_ids"] == ["sopa", "bolo"]
            assert client.post(path, headers=headers, json=confirmed).status_code == 409
            notify.assert_called_once()
        assert db.query(ActivityLog).filter_by(restaurante_id=tenant, action="CATALOG_DRAFT_IMPORT").count() == 1
        catalog = client.get("/produtos/catalogo", headers=headers).json()
        assert catalog["cardapio_ativo_id"] == lunch
        by_id = {row["id"]: row for row in catalog["produtos"]}
        assert by_id["pudim"]["preco"] == 12
        assert by_id["pudim"]["cardapio_id"] == lunch and by_id["pudim"]["ativo"]
        assert by_id["sopa"]["preco"] == 0 and not by_id["sopa"]["ativo"]
        assert by_id["bolo"]["preco"] == 14.50 and not by_id["bolo"]["ativo"]
        assert by_id["sopa"]["cardapio_id"] == by_id["bolo"]["cardapio_id"] == night
        public = client.get(f"/api/cardapio-digital/public?slug={restaurant.slug}").json()
        assert [row["id"] for row in public["produtos"]] == ["pudim"]
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_checked_publication_rejects_stale_ordered_selection_and_keeps_product_prices():
    tenant = 897
    token_var = current_restaurante_id.set(tenant)
    db = SessionLocal()
    try:
        restaurant, _, _, token = _ensure_tenant(db, tenant, "Bancada publicação comparada", "bancada-publicacao-comparada")
        headers = {"Authorization": f"Bearer {token}"}
        morning, lunch, evening = [
            client.post("/produtos/menus", json={
                "nome": name, "identificador": slug, "ordem_exibicao": index,
            }, headers=headers).json()["id"]
            for index, (name, slug) in enumerate([("Manhã", "manha"), ("Meio-Dia", "almoco"), ("Noite", "noite")], 1)
        ]
        category = "comidas-publicacao-comparada"
        db.add(Categoria(id=category, restaurante_id=tenant, nome="Comidas"))
        db.commit()

        morning_id, lunch_id, shared_id = [
            f"publication-cas-{name}" for name in ("morning", "lunch", "shared")
        ]
        for product_id, name, price, primary, extras in [
            (morning_id, "Cuscuz", 9.50, morning, []),
            (lunch_id, "Cuscuz", 14.25, lunch, []),
            (shared_id, "Suco", 6.00, morning, [lunch, evening]),
        ]:
            response = client.post("/produtos/", headers=headers, json={
                "id": product_id, "nome": name, "preco": price, "ativo": True,
                "categoria_id": category, "cardapio_id": primary, "cardapios_extras_ids": extras,
            })
            assert response.status_code == 201, response.text

        route = "/produtos/menus/ativos"
        catalog = "/produtos/catalogo"
        assert client.post(f"/produtos/menus/{morning}/publicar", headers=headers).status_code == 200
        first_panel = client.get(catalog, headers=headers).json()["cardapios_ativos_ids"]
        second_panel = client.get(catalog, headers=headers).json()["cardapios_ativos_ids"]
        assert first_panel == second_panel == [morning]

        response = client.put(route, headers=headers, json={"ids": [morning, lunch], "expected_active_ids": first_panel})
        assert response.status_code == 200, response.text
        assert response.json()["cardapios_ativos_ids"] == [morning, lunch]

        from sqlalchemy import event

        config_writes: list[str] = []

        def record_config_write(_connection, _cursor, statement, *_args):
            sql = statement.strip().lower()
            if sql.startswith(("insert", "update", "delete")) and ConfiguracaoRestaurante.__tablename__ in sql:
                config_writes.append(sql)

        event.listen(engine, "before_cursor_execute", record_config_write)
        try:
            with patch("app.routes.products.notify_catalog_update") as notify:
                stale = client.put(route, headers=headers, json={"ids": [evening], "expected_active_ids": second_panel})
                assert stale.status_code == 409, stale.text
                assert stale.json()["detail"]["code"] == "active_menu_set_changed"
                reversed_expectation = client.put(route, headers=headers, json={
                    "ids": [morning, lunch], "expected_active_ids": [lunch, morning],
                })
                assert reversed_expectation.status_code == 409, reversed_expectation.text
                unchanged = client.put(route, headers=headers, json={
                    "ids": [lunch, morning], "expected_active_ids": [morning, lunch],
                })
                assert unchanged.status_code == 200, unchanged.text
                assert unchanged.json()["cardapios_ativos_ids"] == [morning, lunch]
                notify.assert_not_called()
        finally:
            event.remove(engine, "before_cursor_execute", record_config_write)
        assert not config_writes

        live = client.get(catalog, headers=headers).json()
        assert live["cardapios_ativos_ids"] == [morning, lunch]
        assert live["cardapio_ativo_id"] == morning
        prices = {morning_id: 9.50, lunch_id: 14.25, shared_id: 6.00}
        assert {item["id"]: item["preco"] for item in live["produtos"] if item["id"] in prices} == prices
        public = client.get(f"/api/cardapio-digital/public?slug={restaurant.slug}")
        assert public.status_code == 200, public.text
        items = [item for item in public.json()["produtos"] if item["id"] in prices]
        assert len(items) == 3
        assert {item["id"]: item["preco"] for item in items} == prices
        assert len([item for item in items if item["nome"] == "Cuscuz"]) == 2

        order = client.post("/cardapio/pedidos", json={
            "restaurante_id": tenant,
            "itens": [{"produto_id": product_id, "quantidade": 1} for product_id in prices],
            "cliente_nome": "Bancada", "cliente_telefone": "11988887771",
            "endereco_entrega": "Rua de teste, 100", "forma_pagamento": "na_entrega", "tipo_pedido": "delivery",
        })
        assert order.status_code == 201, order.text
        pickup = client.get("/comandas/detalhes/todos?fechada=false", headers=headers)
        assert pickup.status_code == 200, pickup.text
        placed = next(comanda for comanda in pickup.json() if comanda["id"] == order.json()["comanda_id"])
        assert len(placed["itens"]) == 3
        assert {item["produto_id"]: item["preco_unit"] for item in placed["itens"]} == prices

        # Old clients may still send the bare ordered list.
        legacy = client.put(route, headers=headers, json=[lunch])
        assert legacy.status_code == 200, legacy.text
        assert legacy.json()["cardapios_ativos_ids"] == [lunch]
        assert client.put(route, headers=headers, json={"ids": [lunch]}).status_code == 422

        if engine.dialect.name == "postgresql":
            from concurrent.futures import ThreadPoolExecutor
            from threading import Barrier

            # As duas requisições leem o mesmo principal e disputam o lock no servidor.
            start = Barrier(2, timeout=5)

            def race_update(target):
                start.wait()
                return client.put(route, headers=headers, json={"ids": target, "expected_active_ids": [lunch]})

            with ThreadPoolExecutor(max_workers=2) as workers:
                concurrent = list(workers.map(race_update, [[lunch, morning], [evening]]))
            assert sorted(response.status_code for response in concurrent) == [200, 409]
            winner = next(response.json()["cardapios_ativos_ids"] for response in concurrent if response.status_code == 200)
            assert client.get(catalog, headers=headers).json()["cardapios_ativos_ids"] == winner

    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_portion_sizes_share_choices_without_leaking_paused_drafts_into_sale():
    """Independent SKUs, zero-cost choices, no photo requirement and no accidental release."""
    from app.models import GrupoModificador, OpcaoModificador, ProdutoGrupoModificador

    tenant = 905
    tenant_scope = current_restaurante_id.set(tenant)
    db = SessionLocal()
    try:
        restaurant, _, _, token = _ensure_tenant(db, tenant, "Bancada tamanhos", "bancada-tamanhos")
        headers = {"Authorization": f"Bearer {token}"}
        menu_ids = []
        for name, slug in [("Manhã", "manha"), ("Noite", "noite")]:
            response = client.post("/produtos/menus", headers=headers, json={"nome": name, "identificador": slug})
            assert response.status_code == 201, response.text
            menu_ids.append(response.json()["id"])
        morning, night = menu_ids
        category = "qa905-cuscuz"
        db.add(Categoria(id=category, restaurante_id=tenant, nome="Cuscuz"))
        db.commit()

        small, large, draft, tomorrow = ("qa905-" + suffix for suffix in ("p", "g", "paused", "night"))
        price_by_id = {small: 8.50, large: 14.25}
        live_items = [
            (small, "Cuscuz P", 8.50, morning, True),
            (large, "Cuscuz G", 14.25, morning, True),
            (draft, "Cuscuz de teste pausado", 19, morning, False),
            (tomorrow, "Cuscuz preparado para amanhã", 20, night, True),
        ]
        for product_id, name, price, assigned_menu, active in live_items:
            created = client.post("/produtos/", headers=headers, json={
                "id": product_id, "nome": name, "preco": price, "ativo": active,
                "categoria_id": category, "cardapio_id": assigned_menu,
            })
            assert created.status_code == 201, created.text

        fillings, toppings = "qa905-fillings", "qa905-toppings"
        db.add_all([
            GrupoModificador(id=fillings, restaurante_id=tenant, nome="Recheios incluídos",
                            tipo="obrigatorio", min_selecoes=1, max_selecoes=3,
                            validar_limites_no_pedido=True),
            GrupoModificador(id=toppings, restaurante_id=tenant, nome="Finalização",
                            tipo="opcional", min_selecoes=0, max_selecoes=3),
        ])
        db.flush()
        for group_id, option_names in [
            (fillings, ["Calabresa", "Ovo", "Frango", "Queijo"]),
            (toppings, ["Vinagrete", "Molho branco", "Cheiro-verde"]),
        ]:
            for index, name in enumerate(option_names):
                db.add(OpcaoModificador(
                    id=f"{group_id}-{index}", restaurante_id=tenant, grupo_id=group_id,
                    nome=name, preco_adicional=0, ativo=True,
                ))
            for sku in (small, large):
                db.add(ProdutoGrupoModificador(
                    restaurante_id=tenant, produto_id=sku, grupo_id=group_id,
                    min_selecoes=None, max_selecoes=None, modo_selecao="tipos",
                ))
        db.commit()

        assert client.post(f"/produtos/menus/{morning}/publicar", headers=headers).status_code == 200
        public = client.get(f"/api/cardapio-digital/public?slug={restaurant.slug}")
        assert public.status_code == 200, public.text
        public_items = {row["id"]: row for row in public.json()["produtos"]}
        assert {sku: row["preco"] for sku, row in public_items.items()} == price_by_id
        for row in public_items.values():
            assert not row["imagem_url"]
            groups = {group["id"]: group for group in row["grupos_modificadores"]}
            assert groups.keys() == {fillings, toppings}
            assert (groups[fillings]["min_selecoes"], groups[fillings]["max_selecoes"]) == (1, 3)
            assert groups[toppings]["min_selecoes"] == 0
            assert all(option["preco_adicional"] == 0 for group in groups.values() for option in group["opcoes"])

        def order(items):
            return client.post("/cardapio/pedidos", json={
                "restaurante_id": tenant, "itens": items, "cliente_nome": "Bancada",
                "cliente_telefone": "11988887776", "endereco_entrega": "Rua de teste, 100",
                "forma_pagamento": "na_entrega", "tipo_pedido": "delivery",
            })

        def item(sku, choices=()):
            return {"produto_id": sku, "quantidade": 1, "modificador_ids": list(choices)}

        paused = order([item(draft)])
        assert paused.status_code == 404, paused.text
        unlisted = order([item(tomorrow)])
        assert unlisted.status_code == 400, unlisted.text
        assert "cardápio inativo" in unlisted.json()["detail"]
        for quantity in (0, 4):
            invalid_choices = order([item(small, [f"{fillings}-{index}" for index in range(quantity)])])
            assert invalid_choices.status_code == 400, invalid_choices.text
            assert "entre 1 e 3 opções" in invalid_choices.json()["detail"]

        valid = order([
            item(small, [f"{fillings}-{index}" for index in range(3)] + [f"{toppings}-0"]),
            item(large, [f"{fillings}-0"]),
        ])
        assert valid.status_code == 201, valid.text
        orders = client.get("/comandas/detalhes/todos?fechada=false", headers=headers)
        assert orders.status_code == 200, orders.text
        placed = next(comanda for comanda in orders.json() if comanda["id"] == valid.json()["comanda_id"])
        assert {row["produto_id"]: row["preco_unit"] for row in placed["itens"]} == price_by_id
        catalog = client.get("/produtos/catalogo", headers=headers).json()
        assert catalog["cardapios_ativos_ids"] == [morning]
        by_id = {row["id"]: row for row in catalog["produtos"]}
        assert not by_id[draft]["ativo"]
        assert by_id[tomorrow]["cardapio_id"] == night
    finally:
        current_restaurante_id.reset(tenant_scope)
        db.close()
