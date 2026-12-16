"""Testes focais de orçamento SQL (< 20 consultas) para OrderApplicationService.create_order."""

from __future__ import annotations

from decimal import Decimal
import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.application.orders.commands import (
    CreateOrderCommand,
    CustomerInput,
    DeliveryInput,
    OrderItemInput,
)
from app.application.orders.service import OrderApplicationService
from app.database import SessionLocal, engine
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.models import (
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    GrupoModificador,
    Mesa,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)
from app.operational_models import NumeradorOperacional
from app.saas_billing_models import SaaSSubscription


SQL_BUDGET_RESTAURANT_ID = 98_401


@pytest.fixture()
def sql_budget_setup():
    db: Session = SessionLocal()
    try:
        rest = db.query(Restaurante).filter(Restaurante.id == SQL_BUDGET_RESTAURANT_ID).first()
        if rest is None:
            rest = Restaurante(
                id=SQL_BUDGET_RESTAURANT_ID,
                nome="Restaurante SQL Budget",
                slug=f"rest-sql-budget-{SQL_BUDGET_RESTAURANT_ID}",
                plano="premium",
            )
            db.add(rest)
            db.flush()

        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == SQL_BUDGET_RESTAURANT_ID)
            .first()
        )
        if sub is None:
            db.add(SaaSSubscription(restaurante_id=SQL_BUDGET_RESTAURANT_ID, status="active"))

        cfg = (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == SQL_BUDGET_RESTAURANT_ID)
            .first()
        )
        if cfg is None:
            db.add(
                ConfiguracaoRestaurante(
                    restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                    taxa_entrega_fixa=6.0,
                    tipo_taxa_entrega="fixa",
                    delivery_ativo=True,
                )
            )

        user = (
            db.query(Usuario)
            .filter(Usuario.id == "u-sql-budget-1")
            .first()
        )
        if user is None:
            db.add(
                Usuario(
                    id="u-sql-budget-1",
                    restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                    nome="Operador Budget",
                    email="budget@koma.test",
                    senha_hash="x",
                    role="admin",
                    cargo="admin",
                    status="ativo",
                )
            )

        cat = db.query(Categoria).filter(Categoria.id == "cat-sql-budget").first()
        if cat is None:
            db.add(Categoria(id="cat-sql-budget", restaurante_id=SQL_BUDGET_RESTAURANT_ID, nome="Principais"))
            db.flush()

        for idx in range(1, 6):
            pid = f"prod-sql-budget-{idx}"
            if db.query(Produto).filter(Produto.id == pid).first() is None:
                db.add(
                    Produto(
                        id=pid,
                        restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                        categoria_id="cat-sql-budget",
                        nome=f"Prato {idx}",
                        preco=20.0 + idx,
                    )
                )

        if db.query(GrupoModificador).filter(GrupoModificador.id == "gm-sql-budget").first() is None:
            db.add(
                GrupoModificador(
                    id="gm-sql-budget",
                    restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                    nome="Extras",
                    tipo="opcional",
                )
            )
            db.flush()

        if db.query(OpcaoModificador).filter(OpcaoModificador.id == "op-sql-budget-1").first() is None:
            db.add(
                OpcaoModificador(
                    id="op-sql-budget-1",
                    restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                    grupo_id="gm-sql-budget",
                    nome="Queijo Extra",
                    preco_adicional=5.0,
                )
            )

        if (
            db.query(ProdutoGrupoModificador)
            .filter(
                ProdutoGrupoModificador.restaurante_id == SQL_BUDGET_RESTAURANT_ID,
                ProdutoGrupoModificador.produto_id == "prod-sql-budget-1",
                ProdutoGrupoModificador.grupo_id == "gm-sql-budget",
            )
            .first()
            is None
        ):
            db.add(
                ProdutoGrupoModificador(
                    restaurante_id=SQL_BUDGET_RESTAURANT_ID,
                    produto_id="prod-sql-budget-1",
                    grupo_id="gm-sql-budget",
                )
            )

        if (
            db.query(Mesa)
            .filter(Mesa.restaurante_id == SQL_BUDGET_RESTAURANT_ID, Mesa.id == 10)
            .first()
            is None
        ):
            db.add(Mesa(id=10, restaurante_id=SQL_BUDGET_RESTAURANT_ID, nome="Mesa 10"))

        db.commit()

        # Garante NumeradorOperacional aquecido (estado normal de operação após o 1º pedido do mês).
        if (
            db.query(NumeradorOperacional)
            .filter(NumeradorOperacional.restaurante_id == SQL_BUDGET_RESTAURANT_ID)
            .first()
            is None
        ):
            OrderApplicationService.create_order(
                db,
                CreateOrderCommand(
                    restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                    channel=OrderChannel.WEB_CARDAPIO,
                    fulfillment=FulfillmentType.PICKUP,
                    items=(OrderItemInput(product_id="prod-sql-budget-1", quantity=Decimal("1.00")),),
                    customer=CustomerInput(name="Warmup", phone="11999990000"),
                    operator_user_id="u-sql-budget-1",
                    idempotency_key="warmup-sql-budget",
                ),
            )
    finally:
        db.close()


def _count_queries(fn):
    queries: list[str] = []

    def _listener(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", _listener)
    try:
        result = fn()
    finally:
        event.remove(engine, "before_cursor_execute", _listener)
    return result, queries


class TestCreateOrderSqlBudget:
    def test_web_delivery_under_20_queries(self, sql_budget_setup):
        db = SessionLocal()
        try:
            cmd = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.DELIVERY,
                items=(
                    OrderItemInput(
                        product_id="prod-sql-budget-1",
                        quantity=Decimal("2.00"),
                        modifier_ids=("op-sql-budget-1",),
                    ),
                    OrderItemInput(product_id="prod-sql-budget-2", quantity=Decimal("1.00")),
                ),
                customer=CustomerInput(name="Maria Budget", phone="11999991111"),
                delivery=DeliveryInput(address="Rua das Flores, 50"),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-web-delivery-1",
            )
            dto, queries = _count_queries(lambda: OrderApplicationService.create_order(db, cmd))
            assert dto.order_id.startswith("l-")
            assert len(queries) < 20, f"Esperado < 20 queries, executou {len(queries)}: {queries}"
        finally:
            db.close()

    def test_pos_delivery_under_20_queries(self, sql_budget_setup):
        db = SessionLocal()
        try:
            cmd = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.POS,
                fulfillment=FulfillmentType.DELIVERY,
                items=(
                    OrderItemInput(
                        product_id="prod-sql-budget-1",
                        quantity=Decimal("2.00"),
                        modifier_ids=("op-sql-budget-1",),
                    ),
                    OrderItemInput(product_id="prod-sql-budget-2", quantity=Decimal("1.00")),
                ),
                customer=CustomerInput(name="Carlos Budget", phone="11999992222"),
                delivery=DeliveryInput(address="Av. Central, 100"),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-pos-delivery-1",
            )
            dto, queries = _count_queries(lambda: OrderApplicationService.create_order(db, cmd))
            assert dto.order_id.startswith("l-")
            assert len(queries) < 20, f"Esperado < 20 queries, executou {len(queries)}: {queries}"
        finally:
            db.close()

    def test_waiter_table_order_sql_budget(self, sql_budget_setup):
        db = SessionLocal()
        try:
            cmd1 = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.WAITER,
                fulfillment=FulfillmentType.DINE_IN,
                table_id=10,
                items=(
                    OrderItemInput(
                        product_id="prod-sql-budget-1",
                        quantity=Decimal("1.00"),
                        modifier_ids=("op-sql-budget-1",),
                    ),
                    OrderItemInput(product_id="prod-sql-budget-3", quantity=Decimal("2.00")),
                ),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-waiter-table-1",
            )
            dto1, queries1 = _count_queries(lambda: OrderApplicationService.create_order(db, cmd1))
            assert dto1.display_number.endswith("-A")
            assert len(queries1) < 35, f"1º pedido na mesa executou {len(queries1)} queries"

            db.expunge_all()
            cmd2 = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.WAITER,
                fulfillment=FulfillmentType.DINE_IN,
                table_id=10,
                check_id=dto1.comanda_id,
                items=(
                    OrderItemInput(product_id="prod-sql-budget-2", quantity=Decimal("1.00")),
                ),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-waiter-table-2",
            )
            dto2, queries2 = _count_queries(lambda: OrderApplicationService.create_order(db, cmd2))
            assert dto2.display_number.endswith("-B")
            assert len(queries2) < 25, f"2º pedido na mesa executou {len(queries2)} queries"
        finally:
            db.close()

    def test_multi_item_order_has_no_n_plus_1(self, sql_budget_setup):
        db = SessionLocal()
        try:
            cmd = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.DELIVERY,
                items=tuple(
                    OrderItemInput(
                        product_id=f"prod-sql-budget-{idx}",
                        quantity=Decimal("2.00"),
                        modifier_ids=("op-sql-budget-1",) if idx == 1 else (),
                    )
                    for idx in range(1, 6)
                ),
                customer=CustomerInput(name="Multi Item", phone="11999993333"),
                delivery=DeliveryInput(address="Rua Multi, 500"),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-multi-item-1",
            )
            dto, queries = _count_queries(lambda: OrderApplicationService.create_order(db, cmd))
            assert len(dto.items) == 10
            assert len(queries) < 20, f"Esperado < 20 queries mesmo com 10 itens, executou {len(queries)}: {queries}"
        finally:
            db.close()

    def test_idempotent_replay_is_cheap(self, sql_budget_setup):
        db = SessionLocal()
        try:
            cmd = CreateOrderCommand(
                restaurant_id=SQL_BUDGET_RESTAURANT_ID,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id="prod-sql-budget-1", quantity=Decimal("1.00")),),
                customer=CustomerInput(name="Replay", phone="11999994444"),
                operator_user_id="u-sql-budget-1",
                idempotency_key="budget-replay-1",
            )
            first = OrderApplicationService.create_order(db, cmd)
            db.expunge_all()
            replay, queries = _count_queries(lambda: OrderApplicationService.create_order(db, cmd))
            assert replay.order_id == first.order_id
            assert len(queries) <= 6, f"Replay idempotente executou {len(queries)} queries"
        finally:
            db.close()
