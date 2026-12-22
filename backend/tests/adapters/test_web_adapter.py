"""Testes unitários e de integração do CardapioWebAdapter (Fase 4)."""

import pytest
from unittest.mock import patch, MagicMock
from decimal import Decimal
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.application.orders.commands import CreateOrderCommand
from app.application.orders.service import OrderApplicationService
from app.config import settings
from app.database import SessionLocal
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.models import (
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    Lancamento,
    Produto,
    Restaurante,
    Usuario,
)
from tests.characterization.orders.fixtures import (
    char_client,
    char_setup,
    CHAR_RESTAURANT_ID,
)


@pytest.fixture()
def pix_enabled(char_setup):
    with SessionLocal() as db:
        restaurant = db.get(Restaurante, CHAR_RESTAURANT_ID)
        previous = restaurant.formas_pagamento_aceitas
        restaurant.formas_pagamento_aceitas = ["Pix", "Dinheiro"]
        db.commit()
        try:
            yield
        finally:
            restaurant.formas_pagamento_aceitas = previous
            db.commit()


@patch("app.routes.cardapio._enforce_public_order_rate_limits", lambda *args, **kwargs: None)
@patch("app.adapters.orders.web_adapter._enforce_public_order_rate_limits", lambda *args, **kwargs: None)
class TestCardapioWebAdapter:
    """Valida o comportamento e a delegação do WebAdapter."""

    def test_web_adapter_delegates_to_order_application_service(self, char_client, char_setup):
        """[PROVA ESTRUTURAL] A rota POST /cardapio/pedidos delega a criação ao OrderApplicationService."""
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Adapter Spy Test",
            "cliente_telefone": "11999990001",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }

        with patch.object(
            OrderApplicationService,
            "create_order",
            wraps=OrderApplicationService.create_order,
        ) as spy_create_order:
            res = char_client.post("/cardapio/pedidos", json=payload)
            assert res.status_code == 201
            assert spy_create_order.called
            cmd: CreateOrderCommand = spy_create_order.call_args[0][1]
            assert isinstance(cmd, CreateOrderCommand)
            assert cmd.restaurant_id == CHAR_RESTAURANT_ID
            assert cmd.channel == OrderChannel.WEB_CARDAPIO
            assert cmd.fulfillment == FulfillmentType.PICKUP
            assert cmd.customer.name == "Adapter Spy Test"
            assert cmd.customer.phone == "11999990001"
            assert len(cmd.items) == 1
            assert cmd.items[0].product_id == "prod-char-simples"

    @pytest.mark.parametrize("provider, expected", [("direct_pix", 418), ("pagbank", 422), ("mercado_pago", 422)])
    def test_pix_order_without_email_depends_on_receiver(self, char_client, pix_enabled, provider, expected):
        from fastapi import HTTPException
        from app.services.online_payments.service import OnlinePaymentService
        payload = {"restaurante_id": CHAR_RESTAURANT_ID, "cliente_nome": "Cliente Teste",
                   "cliente_telefone": "11999990001", "tipo_pedido": "retirada",
                   "itens": [{"produto_id": "prod-char-simples", "quantidade": 1, "modificador_ids": []}],
                   "forma_pagamento": "online", "forma_pagamento_detalhe": "pix", "idempotency_key": "sem-email-12345"}
        with patch.object(OnlinePaymentService, "active_account", return_value=MagicMock(provider=provider)), \
             patch.object(OnlinePaymentService, "open_shift", return_value=MagicMock(id="shift")), \
             patch.object(OrderApplicationService, "create_order", side_effect=HTTPException(418, "reached order creation")):
            response = char_client.post("/cardapio/pedidos", json=payload)
        assert response.status_code == expected, response.text

    def test_web_adapter_maps_pagbank_email_rejection_to_422(self, char_client, pix_enabled):
        from app.services.online_payments.pagbank.provider import PagBankError

        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Adapter Email Test",
            "cliente_telefone": "11999990001",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
            "forma_pagamento": "online",
            "forma_pagamento_detalhe": "pix",
            "cliente_email": "buyer@example.test",
            "cliente_documento": "12345678909",
            "idempotency_key": "idem-12345",
        }

        from app.services.online_payments.service import OnlinePaymentService
        with patch.object(OnlinePaymentService, "active_account", return_value=MagicMock(provider="pagbank")), \
             patch.object(OnlinePaymentService, "open_shift", return_value=MagicMock(id="shift-1")):
            with patch.object(
                OrderApplicationService,
                "create_order",
                side_effect=PagBankError("E-mail rejeitado", reason="customer_email_rejected", status_code=400),
            ):
                res = char_client.post("/cardapio/pedidos", json=payload)
                assert res.status_code == 422
                assert "outro e-mail válido" in res.json()["detail"]

            with patch.object(
                OrderApplicationService,
                "create_order",
                side_effect=PagBankError("Informe um e-mail válido para gerar a cobrança Pix.", status_code=400),
            ):
                res = char_client.post("/cardapio/pedidos", json=payload)
                assert res.status_code == 422
                assert "Informe um e-mail válido" in res.json()["detail"]

    def test_web_adapter_requires_customer_session_when_gate_enabled(
        self,
        char_client,
        char_setup,
        monkeypatch,
    ):
        monkeypatch.setattr(settings, "CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS", True)
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Cliente sem sessão",
            "cliente_telefone": "11999990009",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }

        res = char_client.post("/cardapio/pedidos", json=payload)

        assert res.status_code == 401
        assert "confirme o e-mail" in res.json()["detail"].lower()

    def test_web_adapter_requires_verified_email_when_gate_enabled(
        self,
        char_client,
        char_setup,
        monkeypatch,
    ):
        monkeypatch.setattr(settings, "CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS", True)
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Cliente não verificado",
            "cliente_telefone": "11999990010",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }
        unverified_customer = MagicMock(
            email_verificado_em=None,
            telefone="11999990010",
            nome="Cliente não verificado",
        )

        with patch(
            "app.adapters.orders.web_adapter.authenticated_customer",
            return_value=(MagicMock(), unverified_customer),
        ):
            res = char_client.post(
                "/cardapio/pedidos",
                json=payload,
                headers={"X-Koma-Customer-Token": "synthetic-customer-token"},
            )

        assert res.status_code == 403
        assert "confirme seu e-mail" in res.json()["detail"].lower()

    def test_web_adapter_maps_public_dine_in_without_address(self, char_client, char_setup):
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Cliente Consumo Local",
            "cliente_telefone": "11999990006",
            "tipo_pedido": "consumo_local",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }

        with patch.object(
            OrderApplicationService,
            "create_order",
            wraps=OrderApplicationService.create_order,
        ) as spy_create_order:
            res = char_client.post("/cardapio/pedidos", json=payload)
            assert res.status_code == 201, res.text
            cmd: CreateOrderCommand = spy_create_order.call_args[0][1]
            assert cmd.channel == OrderChannel.WEB_CARDAPIO
            assert cmd.fulfillment == FulfillmentType.DINE_IN
            assert cmd.delivery is None
            assert cmd.table_id is None

        db = SessionLocal()
        try:
            comanda = db.query(Comanda).filter(
                Comanda.id == res.json()["comanda_id"]
            ).one()
            assert comanda.tipo == "Consumo no Local"
            assert comanda.mesa_id is None
            assert comanda.delivery_status == "pendente"
            assert float(comanda.delivery_taxa or 0) == 0.0
            assert not comanda.delivery_endereco
        finally:
            db.close()

    def test_web_adapter_response_contract_matches_legacy(self, char_client, char_setup):
        """[CONTRATO] A resposta HTTP possui exatamente as chaves e tipos esperados pelo frontend."""
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Contract Tester",
            "cliente_telefone": "11999990002",
            "tipo_pedido": "delivery",
            "endereco_entrega": "Av. Teste Contrato, 42",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 2,
                    "modificador_ids": [],
                }
            ],
        }
        res = char_client.post("/cardapio/pedidos", json=payload)
        assert res.status_code == 201
        data = res.json()

        assert data["status"] == "success"
        assert data["message"] == "Pedido enviado e integrado ao caixa com sucesso!"
        assert isinstance(data["id"], str) and data["id"].startswith("c-")
        assert data["comanda_id"] == data["id"]
        assert isinstance(data["numero_pedido"], int)
        assert isinstance(data["total"], (int, float))
        assert data["total"] == 57.0  # (25 * 2) + 7.0 delivery fee
        assert data["pagamento"] == {
            "status": "pendente_no_atendimento",
            "cobranca_online": False,
        }

    def test_web_adapter_authoritative_delivery_fee_ignores_client_tampering(self, char_client, char_setup):
        """[SEGURANÇA] O WebAdapter não confia no valor de taxa_entrega adulterado enviado pelo cliente."""
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Hacker Frete",
            "cliente_telefone": "11999990003",
            "tipo_pedido": "delivery",
            "endereco_entrega": "Rua Invasao, 1",
            "taxa_entrega": 0.01,  # Tentativa de adulteração para R$ 0,01
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }
        res = char_client.post("/cardapio/pedidos", json=payload)
        assert res.status_code == 201
        comanda_id = res.json()["comanda_id"]

        db = SessionLocal()
        try:
            comanda = db.query(Comanda).filter(Comanda.id == comanda_id).first()
            assert comanda is not None
            assert comanda.delivery_taxa == 7.0  # Política oficial aplicada
        finally:
            db.close()

    def test_web_adapter_rejects_closed_restaurant_policy(self, char_client, char_setup):
        """[POLÍTICA] Quando accepting_orders=False, retorna 409 com motivo da política."""
        db = SessionLocal()
        try:
            rest = db.query(Restaurante).filter(Restaurante.id == CHAR_RESTAURANT_ID).first()
            rest.status_override = "fechado"
            db.commit()
        finally:
            db.close()

        try:
            payload = {
                "restaurante_id": CHAR_RESTAURANT_ID,
                "cliente_nome": "Cliente Pausado",
                "cliente_telefone": "11999990004",
                "tipo_pedido": "retirada",
                "itens": [
                    {
                        "produto_id": "prod-char-simples",
                        "quantidade": 1,
                        "modificador_ids": [],
                    }
                ],
            }
            res = char_client.post("/cardapio/pedidos", json=payload)
            assert res.status_code == 409
            assert "fechado" in res.json()["detail"].lower()
        finally:
            db = SessionLocal()
            rest = db.query(Restaurante).filter(Restaurante.id == CHAR_RESTAURANT_ID).first()
            rest.status_override = "automatico"
            db.commit()
            db.close()

    def test_web_adapter_rejects_inactive_product(self, char_client, char_setup):
        """[CATÁLOGO] Produto inativo resulta em 404 padronizado."""
        db = SessionLocal()
        try:
            prod = db.query(Produto).filter(Produto.id == "prod-char-simples").first()
            prod.ativo = False
            db.commit()
        finally:
            db.close()

        try:
            payload = {
                "restaurante_id": CHAR_RESTAURANT_ID,
                "cliente_nome": "Cliente Prod Inativo",
                "cliente_telefone": "11999990005",
                "tipo_pedido": "retirada",
                "itens": [
                    {
                        "produto_id": "prod-char-simples",
                        "quantidade": 1,
                        "modificador_ids": [],
                    }
                ],
            }
            res = char_client.post("/cardapio/pedidos", json=payload)
            assert res.status_code == 404
            assert "prod-char-simples" in res.json()["detail"]
        finally:
            db = SessionLocal()
            prod = db.query(Produto).filter(Produto.id == "prod-char-simples").first()
            prod.ativo = True
            db.commit()
            db.close()

    def test_web_adapter_idempotency_replay(self, char_client, char_setup):
        """[IDEMPOTÊNCIA] Replay com mesma idempotency_key retorna comanda existente sem duplicar."""
        key = "idemp-webadapter-12345"
        payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Idempotent User",
            "cliente_telefone": "11999990006",
            "tipo_pedido": "retirada",
            "idempotency_key": key,
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": [],
                }
            ],
        }
        res1 = char_client.post("/cardapio/pedidos", json=payload)
        assert res1.status_code == 201
        data1 = res1.json()

        res2 = char_client.post("/cardapio/pedidos", json=payload)
        assert res2.status_code == 200 or res2.status_code == 201
        data2 = res2.json()

        assert data1["comanda_id"] == data2["comanda_id"]
        assert data1["numero_pedido"] == data2["numero_pedido"]

        db = SessionLocal()
        try:
            comandas_count = db.query(Comanda).filter(
                Comanda.restaurante_id == CHAR_RESTAURANT_ID,
                Comanda.idempotency_key == key,
            ).count()
            assert comandas_count == 1
        finally:
            db.close()

    def test_web_adapter_modifier_group_integrity_and_mismatch_protection(self, char_client, char_setup):
        """[MODIFICADORES] Garante paridade: modificador permitido é aceito; grupo não vinculado é rejeitado."""
        db = SessionLocal()
        try:
            from app.models import GrupoModificador, OpcaoModificador
            grp_pizza = db.query(GrupoModificador).filter(GrupoModificador.id == "grp-char-pizza-only").first()
            if not grp_pizza:
                grp_pizza = GrupoModificador(
                    id="grp-char-pizza-only",
                    restaurante_id=CHAR_RESTAURANT_ID,
                    nome="Bordas de Pizza",
                    min_selecoes=0,
                    max_selecoes=1,
                    tipo="opcional",
                )
                db.add(grp_pizza)
                db.flush()

            opt_borda = db.query(OpcaoModificador).filter(OpcaoModificador.id == "mod-char-borda-catupiry").first()
            if not opt_borda:
                opt_borda = OpcaoModificador(
                    id="mod-char-borda-catupiry",
                    restaurante_id=CHAR_RESTAURANT_ID,
                    grupo_id="grp-char-pizza-only",
                    nome="Borda Catupiry",
                    preco_adicional=8.0,
                    ativo=True,
                )
                db.add(opt_borda)
            db.commit()
        finally:
            db.close()

        # 1. Modificador vinculado ao grupo do produto (Burguer + Bacon) -> 201 OK
        valid_payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Cliente Mod Valido",
            "cliente_telefone": "11999990007",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": ["mod-char-bacon"],
                }
            ],
        }
        res_valid = char_client.post("/cardapio/pedidos", json=valid_payload)
        assert res_valid.status_code == 201
        assert res_valid.json()["total"] == 30.0

        # 2. Modificador de outro grupo não vinculado ao produto (Burguer + Borda de Pizza) -> 404 Erro de Domínio
        mismatch_payload = {
            "restaurante_id": CHAR_RESTAURANT_ID,
            "cliente_nome": "Cliente Mod Invalido",
            "cliente_telefone": "11999990008",
            "tipo_pedido": "retirada",
            "itens": [
                {
                    "produto_id": "prod-char-simples",
                    "quantidade": 1,
                    "modificador_ids": ["mod-char-borda-catupiry"],
                }
            ],
        }
        res_mismatch = char_client.post("/cardapio/pedidos", json=mismatch_payload)
        assert res_mismatch.status_code == 404
        assert "complemento escolhido não está mais disponível" in res_mismatch.json()["detail"]

        # 3. The customer's page may still show bacon while the operator pauses
        # it: the write-time server validation wins and creates no order.
        db = SessionLocal()
        try:
            active_count = db.query(Comanda).filter(
                Comanda.restaurante_id == CHAR_RESTAURANT_ID,
            ).count()
            bacon = db.query(OpcaoModificador).filter(
                OpcaoModificador.restaurante_id == CHAR_RESTAURANT_ID,
                OpcaoModificador.id == "mod-char-bacon",
            ).one()
            previous_active = bacon.ativo
            bacon.ativo = False
            db.commit()
        finally:
            db.close()

        try:
            stale_payload = {
                **valid_payload,
                "cliente_nome": "Cliente Cardapio Desatualizado",
                "cliente_telefone": "11999990011",
            }
            res_paused = char_client.post("/cardapio/pedidos", json=stale_payload)
            assert res_paused.status_code == 404
            assert "complemento escolhido não está mais disponível" in res_paused.json()["detail"]
            assert "mod-char-bacon" not in res_paused.text

            db = SessionLocal()
            try:
                assert db.query(Comanda).filter(
                    Comanda.restaurante_id == CHAR_RESTAURANT_ID,
                ).count() == active_count
            finally:
                db.close()
        finally:
            # The characterization fixture is shared across test modules.
            # Never leak a paused catalogue option into unrelated pricing tests.
            db = SessionLocal()
            try:
                bacon = db.query(OpcaoModificador).filter(
                    OpcaoModificador.restaurante_id == CHAR_RESTAURANT_ID,
                    OpcaoModificador.id == "mod-char-bacon",
                ).one()
                bacon.ativo = previous_active
                db.commit()
            finally:
                db.close()



@pytest.mark.parametrize('error_kind', ['minimum', 'modifiers', 'generic'])
def test_public_validation_rejection_is_correlated_without_customer_data(char_client, char_setup, caplog, error_kind):
    import json
    import logging
    from app.domain.orders.errors import MinimumOrderAmountNotMetError, ModifierSelectionLimitError, OrderValidationError
    error = {
        'minimum': MinimumOrderAmountNotMetError(Decimal('7'), Decimal('10')),
        'modifiers': ModifierSelectionLimitError('private-product-note', 1, 2),
        'generic': OrderValidationError('private-address-and-phone'),
    }[error_kind]
    payload = {
        'restaurante_id': CHAR_RESTAURANT_ID,
        'cliente_nome': 'private-customer-name',
        'cliente_telefone': '11999990007',
        'tipo_pedido': 'retirada',
        'forma_pagamento': 'na_entrega',
        'forma_pagamento_detalhe': 'dinheiro',
        'itens': [{'produto_id': 'prod-char-simples', 'quantidade': 1, 'modificador_ids': []}],
    }
    with caplog.at_level(logging.INFO, logger='koma.adapters.web'), patch(
        'app.adapters.orders.web_adapter._enforce_public_order_rate_limits'
    ), patch.object(OrderApplicationService, 'create_order', side_effect=error):
        response = char_client.post('/cardapio/pedidos', json=payload, headers={'X-Request-ID': 'validation-test-123'})
    assert response.status_code == 400
    assert response.json()['detail'] == str(error)
    entries = [json.loads(record.message) for record in caplog.records
               if record.name == 'koma.adapters.web' and 'public_order_validation_rejected' in record.message]
    assert len(entries) == 1
    assert entries[0] == {
        'event': 'public_order_validation_rejected', 'restaurante_id': CHAR_RESTAURANT_ID,
        'request_id': response.headers['X-Request-ID'], 'status_code': 400,
        'validation_type': type(error).__name__, 'fulfillment': 'retirada',
    }
    diagnostic = json.dumps(entries)
    for private in ['private-customer-name', '11999990007', 'private-product-note', 'private-address-and-phone']:
        assert private not in diagnostic


def test_web_order_unbound_drink_rejects_restaurant_modifier_without_creating_order(char_client, char_setup):
    """Mesmo tenant não basta: o complemento precisa pertencer ao produto."""
    from app.database import tenant_session_scope
    from app.models import Categoria

    db = SessionLocal()
    try:
        with tenant_session_scope(db, CHAR_RESTAURANT_ID):
            db.add(Categoria(id='cat-char-no-modifiers', restaurante_id=CHAR_RESTAURANT_ID, nome='Bebidas sem montagem'))
            db.flush()
            db.add(Produto(id='drink-char-no-modifiers', restaurante_id=CHAR_RESTAURANT_ID,
                           categoria_id='cat-char-no-modifiers', nome='Refrigerante sem montagem', preco=6, ativo=True))
            db.commit()
    finally:
        db.close()
    payload = {
        'restaurante_id': CHAR_RESTAURANT_ID, 'cliente_nome': 'Teste isolado vínculo',
        'cliente_telefone': '11999990007', 'tipo_pedido': 'retirada',
        'itens': [{'produto_id': 'drink-char-no-modifiers', 'quantidade': 1, 'modificador_ids': []}],
    }
    with patch('app.adapters.orders.web_adapter._enforce_public_order_rate_limits'):
        assert char_client.post('/cardapio/pedidos', json=payload).status_code == 201
        db = SessionLocal()
        try:
            with tenant_session_scope(db, CHAR_RESTAURANT_ID):
                before = db.query(Comanda).filter_by(restaurante_id=CHAR_RESTAURANT_ID).count()
        finally:
            db.close()
        payload['itens'][0]['modificador_ids'] = ['mod-char-bacon']
        response = char_client.post('/cardapio/pedidos', json=payload)
        assert response.status_code == 404, response.text
        db = SessionLocal()
        try:
            with tenant_session_scope(db, CHAR_RESTAURANT_ID):
                assert db.query(Comanda).filter_by(restaurante_id=CHAR_RESTAURANT_ID).count() == before
        finally:
            db.close()
