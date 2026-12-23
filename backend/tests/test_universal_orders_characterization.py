"""Testes de caracterização do motor universal de pedidos e regressão PR A."""

from __future__ import annotations

from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.application.orders.commands import (
    AcceptOrderCommand,
    CompleteOrderCommand,
    CreateOrderCommand,
    CustomerInput,
    DeliveryInput,
    DispatchOrderCommand,
    MarkOrderReadyCommand,
    OrderItemInput,
)
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
    UnauthorizedMarketplaceMerchantError,
    _require_reference_merchant,
)
from app.application.orders.service import OrderApplicationService
from app.database import SessionLocal
from app.domain.orders.errors import OrderValidationError
from app.domain.orders.types import FulfillmentType, OrderChannel, OrderStatus
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    ExternalOrderReference,
    Mesa,
    Motoboy,
    Pagamento,
    Produto,
    Restaurante,
    Usuario,
)
from app.security import create_access_token


@pytest.fixture()
def orders_env():
    suffix = uuid.uuid4().hex[:6]
    rid = 20_000 + int(suffix, 16)
    with SessionLocal() as db:
        rest = Restaurante(id=rid, nome=f"Motor Universal {suffix}", plano="premium")
        db.add(rest)
        db.flush()

        user = Usuario(
            restaurante_id=rid,
            nome="Operador Universal",
            email=f"op-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()

        turno = CaixaTurno(
            restaurante_id=rid,
            aberto_por_id=user.id,
            status="aberto",
            saldo_inicial=100.0,
        )
        db.add(turno)

        config = ConfiguracaoRestaurante(
            restaurante_id=rid,
            tipo_taxa_entrega="fixa",
            taxa_entrega_fixa=0.0,
        )
        db.add(config)

        mesa = Mesa(
            id=7,
            restaurante_id=rid,
            nome="Mesa 7",
        )
        db.add(mesa)

        cat = Categoria(id=f"cat-{suffix}", restaurante_id=rid, nome="Pratos")
        db.add(cat)
        db.flush()

        prod = Produto(
            id=f"prod-{suffix}",
            restaurante_id=rid,
            categoria_id=cat.id,
            nome="Prato Executivo",
            preco=35.0,
            ativo=True,
        )
        db.add(prod)

        motoboy = Motoboy(
            restaurante_id=rid,
            nome="Motoboy Local",
            telefone="85999990000",
            ativo=True,
        )
        db.add(motoboy)
        db.commit()

        token = create_access_token(str(user.id), rid, role="admin")
        return {
            "restaurant_id": rid,
            "user_id": user.id,
            "turno_id": turno.id,
            "token": token,
            "mesa_id": mesa.id,
            "product_id": prod.id,
            "motoboy_id": motoboy.id,
        }


def test_characterize_own_channels_pos_mesa_pickup_and_manual_pix_delivery(orders_env):
    rid = orders_env["restaurant_id"]
    uid = orders_env["user_id"]
    pid = orders_env["product_id"]

    with SessionLocal() as db:
        # 1. Mesa (Garçom / DINE_IN) -> salão tradicional sem delivery_status
        mesa_order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.WAITER,
                fulfillment=FulfillmentType.DINE_IN,
                table_id=orders_env["mesa_id"],
                items=(OrderItemInput(product_id=pid, quantity=Decimal("1")),),
                operator_user_id=uid,
            ),
            commit=True,
        )
        assert mesa_order.channel == "garcom"
        assert mesa_order.fulfillment == "mesa"
        assert mesa_order.total == Decimal("35.00")

        # 2. Retirada (PDV / PICKUP) -> nasce em produção
        pickup_order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.POS,
                fulfillment=FulfillmentType.PICKUP,
                customer=CustomerInput(name="Cliente Balcão"),
                items=(OrderItemInput(product_id=pid, quantity=Decimal("1")),),
                operator_user_id=uid,
            ),
            commit=True,
        )
        assert pickup_order.status == "producao"
        ready_pickup = OrderApplicationService.mark_order_ready(
            db, MarkOrderReadyCommand(restaurant_id=rid, order_id=pickup_order.check_id, operator_user_id=uid),
        )
        assert ready_pickup.status == "pronto"
        done_pickup = OrderApplicationService.complete_order(
            db, CompleteOrderCommand(restaurant_id=rid, order_id=pickup_order.check_id, operator_user_id=uid),
        )
        assert done_pickup.status == "finalizado"

        # 3. Cardápio próprio Delivery com Pix manual (#1786):
        # nasce pendente e online_payment_status='pending'; aceita sem pagar; paga; fecha logisticamente
        pix_delivery = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.DELIVERY,
                customer=CustomerInput(name="Cliente Pix", phone="85988887777"),
                delivery=DeliveryInput(address="Rua das Flores, 100", fee=Decimal("0.00")),
                payment_method="pix",
                items=(OrderItemInput(product_id=pid, quantity=Decimal("1")),),
                await_manual_acceptance=True,
            ),
            commit=True,
        )
        comanda = db.query(Comanda).filter(Comanda.id == pix_delivery.check_id).one()
        assert comanda.delivery_status == "pendente"
        assert comanda.online_payment_status == "pending"
        assert float(comanda.valor_pago or 0) == 0.0

        accepted = OrderApplicationService.accept_order(
            db, AcceptOrderCommand(restaurant_id=rid, order_id=comanda.id, operator_user_id=uid),
        )
        assert accepted.status == "producao"

        # Pagamento manual registrado no Caixa não encerra a operação logística
        db.add(
            Pagamento(
                id=f"pag-{uuid.uuid4().hex[:8]}",
                restaurante_id=rid,
                comanda_id=comanda.id,
                turno_id=orders_env["turno_id"],
                valor=35.0,
                metodo="pix",
                status="aprovado",
            )
        )
        comanda.valor_pago = 35.0
        comanda.online_payment_status = "approved"
        db.commit()

        OrderApplicationService.mark_order_ready(
            db, MarkOrderReadyCommand(restaurant_id=rid, order_id=comanda.id, operator_user_id=uid),
        )
        dispatched = OrderApplicationService.dispatch_order(
            db,
            DispatchOrderCommand(
                restaurant_id=rid,
                order_id=comanda.id,
                courier_id=orders_env["motoboy_id"],
                operator_user_id=uid,
            ),
        )
        assert dispatched.status == "transito"
        completed = OrderApplicationService.complete_order(
            db, CompleteOrderCommand(restaurant_id=rid, order_id=comanda.id, operator_user_id=uid),
        )
        assert completed.status == "finalizado"


def test_blocks_local_dispatch_when_delivered_by_marketplace(orders_env):
    rid = orders_env["restaurant_id"]
    uid = orders_env["user_id"]
    binding = MarketplaceMerchantBinding(
        provider="ifood",
        merchant_id="m-partner-log",
        restaurant_id=rid,
        active=True,
    )
    intake = MarketplaceOrderIntake(
        provider="ifood",
        merchant_id="m-partner-log",
        external_order_id="ext-partner-001",
        logistics=MarketplaceOrderLogistics(
            fulfillment=FulfillmentType.DELIVERY,
            delivered_by="marketplace",
            address="Entrega parceiro",
        ),
        items=(
            MarketplaceOrderItem(
                external_item_id="i1",
                product_id=orders_env["product_id"],
                quantity=Decimal("1"),
                unit_price=Decimal("35.00"),
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="prepaid",
            customer_total=Decimal("35.00"),
            delivery_fee=Decimal("0.00"),
        ),
        customer=CustomerInput(name="Cliente Parceiro", phone="85999991111"),
    )

    with SessionLocal() as db:
        res = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        check_id = res.order.check_id

        OrderApplicationService.accept_order(
            db, AcceptOrderCommand(restaurant_id=rid, order_id=check_id, operator_user_id=uid),
        )
        OrderApplicationService.mark_order_ready(
            db, MarkOrderReadyCommand(restaurant_id=rid, order_id=check_id, operator_user_id=uid),
        )

        # Despacho local no serviço de aplicação deve falhar fechado
        with pytest.raises(OrderValidationError, match="parceiro"):
            OrderApplicationService.dispatch_order(
                db,
                DispatchOrderCommand(
                    restaurant_id=rid,
                    order_id=check_id,
                    courier_id=orders_env["motoboy_id"],
                    operator_user_id=uid,
                ),
            )

    # Rotas HTTP também devem bloquear atribuição de motoboy próprio
    client = TestClient(app)
    headers = {"Authorization": f"Bearer {orders_env['token']}"}

    r_courier = client.put(
        f"/comandas/{check_id}/delivery/entregador",
        json={"motoboy_id": orders_env["motoboy_id"]},
        headers=headers,
    )
    assert r_courier.status_code == 409

    # Atualização externa autorizada pelo provedor continua podendo marcar DISPATCHED
    with SessionLocal() as db:
        ext_res = MarketplaceIngressService.apply_external_status(
            db,
            provider="ifood",
            merchant_id="m-partner-log",
            external_order_id="ext-partner-001",
            target_status=OrderStatus.DISPATCHED,
            binding=binding,
            commit=True,
        )
        assert ext_res["applied"] is True
        assert ext_res["current_status"] == OrderStatus.DISPATCHED.value


def test_require_reference_merchant_uses_dedicated_column():
    ref = ExternalOrderReference(
        id="ref-1",
        restaurante_id=1,
        provider="ifood",
        merchant_id="m-column-123",
        external_order_id="ord-1",
        internal_order_id="c-1",
        raw_payload={"delivered_by": "merchant"},
    )
    # Não deve falhar quando merchant_id está na coluna dedicada e ausente em raw_payload
    _require_reference_merchant(ref, "m-column-123")

    with pytest.raises(UnauthorizedMarketplaceMerchantError):
        _require_reference_merchant(ref, "m-other-999")
