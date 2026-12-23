"""Testes de contrato, linhagem por loja, modificadores e bloqueios explícitos (Frente C)."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
import uuid

import pytest

from app.application.orders.commands import CustomerInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from app.database import SessionLocal
from app.domain.orders.errors import InvalidFulfillmentDetailsError, OrderValidationError
from app.domain.orders.types import FulfillmentType, OrderStatus
from app.models import (
    Categoria,
    ExternalOrderReference,
    GrupoModificador,
    Item,
    ItemModificador,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)


@pytest.fixture()
def contract_env():
    suffix = uuid.uuid4().hex[:6]
    with SessionLocal() as db:
        r1 = Restaurante(nome=f"Loja A {suffix}", plano="premium")
        r2 = Restaurante(nome=f"Loja B {suffix}", plano="premium")
        db.add_all([r1, r2])
        db.flush()

        u1 = Usuario(restaurante_id=r1.id, nome="Op A", email=f"opa-{suffix}@k.local", senha_hash="x", role="admin", cargo="admin", status="ativo")
        u2 = Usuario(restaurante_id=r2.id, nome="Op B", email=f"opb-{suffix}@k.local", senha_hash="x", role="admin", cargo="admin", status="ativo")
        db.add_all([u1, u2])
        db.flush()

        cat1 = Categoria(id=f"c1-{suffix}", restaurante_id=r1.id, nome="Lanches")
        cat2 = Categoria(id=f"c2-{suffix}", restaurante_id=r2.id, nome="Lanches")
        db.add_all([cat1, cat2])
        db.flush()

        p1 = Produto(id=f"p1-{suffix}", restaurante_id=r1.id, categoria_id=cat1.id, nome="X-Burger", preco=25.0, ativo=True)
        p2 = Produto(id=f"p2-{suffix}", restaurante_id=r2.id, categoria_id=cat2.id, nome="X-Burger", preco=25.0, ativo=True)
        db.add_all([p1, p2])
        db.flush()

        grp = GrupoModificador(id=f"g1-{suffix}", restaurante_id=r1.id, nome="Adicionais", tipo="opcional")
        db.add(grp)
        db.flush()

        mod = OpcaoModificador(id=f"m1-{suffix}", restaurante_id=r1.id, grupo_id=grp.id, nome="Bacon", preco_adicional=4.0, ativo=True)
        db.add(mod)
        db.flush()

        db.add(ProdutoGrupoModificador(restaurante_id=r1.id, produto_id=p1.id, grupo_id=grp.id))
        db.commit()
        return {"r1": r1.id, "r2": r2.id, "p1": p1.id, "p2": p2.id, "m1": mod.id}


def test_two_stores_same_provider_same_external_order_id_coexist(contract_env):
    r1, r2 = contract_env["r1"], contract_env["r2"]
    b1 = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-A", restaurant_id=r1)
    b2 = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-B", restaurant_id=r2)
    b1_second_store = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-A-filial", restaurant_id=r1)

    def _intake(merchant_id: str, prod_id: str) -> MarketplaceOrderIntake:
        return MarketplaceOrderIntake(
            provider="ifood",
            merchant_id=merchant_id,
            external_order_id="shared-ord-123",
            customer=CustomerInput(name="Cliente", phone="11999990000"),
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=prod_id, quantity=Decimal("1"), unit_price=Decimal("28.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("28.00"), merchant_payout_expected=Decimal("24.00")),
        )

    with SessionLocal() as db:
        res_a = MarketplaceIngressService.ingest_order(db, _intake("store-A", contract_env["p1"]), binding=b1, commit=True)
        res_a_filial = MarketplaceIngressService.ingest_order(db, _intake("store-A-filial", contract_env["p1"]), binding=b1_second_store, commit=True)
        res_b = MarketplaceIngressService.ingest_order(db, _intake("store-B", contract_env["p2"]), binding=b2, commit=True)

        assert len({res_a.order.check_id, res_a_filial.order.check_id, res_b.order.check_id}) == 3

        # Cancelar na store-A não afeta store-A-filial nem store-B
        upd = MarketplaceIngressService.apply_external_status(
            db,
            provider="ifood",
            merchant_id="store-A",
            external_order_id="shared-ord-123",
            target_status=OrderStatus.CANCELLED,
            binding=b1,
            commit=True,
        )
        assert upd["applied"] is True
        refs = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == r1,
            ExternalOrderReference.provider == "ifood",
            ExternalOrderReference.external_order_id == "shared-ord-123",
        ).all()
        assert {r.merchant_id for r in refs} == {"store-A", "store-A-filial"}


def test_modifiers_channel_fixed_prices_and_payout_separation(contract_env):
    r1 = contract_env["r1"]
    b1 = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-M", restaurant_id=r1)
    intake = MarketplaceOrderIntake(
        provider="ifood",
        merchant_id="store-M",
        external_order_id="ord-mod-1",
        customer=CustomerInput(name="Lucas", phone="11988887777"),
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(
            MarketplaceOrderItem(
                external_item_id="i1",
                product_id=contract_env["p1"],
                quantity=Decimal("1"),
                unit_price=Decimal("27.00"),  # diferente do catálogo (25.00)
                modifier_ids=(contract_env["m1"],),
                modifier_prices=(Decimal("6.50"),),  # diferente do catálogo (4.00)
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="prepaid",
            customer_total=Decimal("33.50"),
            merchant_payout_expected=Decimal("29.10"),
        ),
    )

    with SessionLocal() as db:
        res = MarketplaceIngressService.ingest_order(db, intake, binding=b1, commit=True)
        assert res.order.total == Decimal("33.50")

        item_row = db.query(Item).filter(Item.comanda_id == res.order.check_id).one()
        assert Decimal(str(item_row.preco_unit)) == Decimal("33.50")
        mod_row = db.query(ItemModificador).filter(ItemModificador.item_id == item_row.id).one()
        assert Decimal(str(mod_row.preco_aplicado)) == Decimal("6.50")

        ref = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == r1,
            ExternalOrderReference.external_order_id == "ord-mod-1",
        ).one()
        assert ref.raw_payload["customer_total"] == 33.5
        assert ref.raw_payload["merchant_payout_expected"] == 29.1
        assert ref.raw_payload["external_sync"]["local_status"] == "pendente"
        assert ref.raw_payload["external_sync"]["outbound_command"] is None


def test_explicit_blocks_for_unsupported_marketplace_features(contract_env):
    r1, p1 = contract_env["r1"], contract_env["p1"]
    base_binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-blk", restaurant_id=r1)

    with SessionLocal() as db:
        # 1. auto_accept=True bloqueado explicitamente
        auto_binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="store-blk", restaurant_id=r1, auto_accept=True)
        intake_ok = MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="store-blk",
            external_order_id="ord-blk-1",
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=p1, quantity=Decimal("1"), unit_price=Decimal("25.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("25.00")),
        )
        with pytest.raises(OrderValidationError, match="marketplace_auto_accept_not_supported"):
            MarketplaceIngressService.ingest_order(db, intake_ok, binding=auto_binding, commit=False)

        # 2. Agendamento bloqueado explicitamente
        intake_sched = MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="store-blk",
            external_order_id="ord-blk-2",
            scheduled_for=datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc),
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=p1, quantity=Decimal("1"), unit_price=Decimal("25.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("25.00")),
        )
        with pytest.raises(OrderValidationError, match="scheduled_orders_not_supported_for_marketplace"):
            MarketplaceIngressService.ingest_order(db, intake_sched, binding=base_binding, commit=False)

        # 3. Quantidade fracionária bloqueada explicitamente
        intake_frac = MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="store-blk",
            external_order_id="ord-blk-3",
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=p1, quantity=Decimal("0.5"), unit_price=Decimal("25.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("12.50")),
        )
        with pytest.raises(OrderValidationError, match="Quantidade fracionária"):
            MarketplaceIngressService.ingest_order(db, intake_frac, binding=base_binding, commit=False)

        # 4. Taxa de serviço extra bloqueada explicitamente
        intake_fee = MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="store-blk",
            external_order_id="ord-blk-4",
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=p1, quantity=Decimal("1"), unit_price=Decimal("25.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("27.00"), service_fee=Decimal("2.00")),
        )
        with pytest.raises(OrderValidationError, match="taxa de serviço"):
            MarketplaceIngressService.ingest_order(db, intake_fee, binding=base_binding, commit=False)

        # 5. Pagamento misto/dividido bloqueado explicitamente
        with pytest.raises(OrderValidationError, match="split_or_mixed_payment_not_supported"):
            MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("25.00"), is_split_payment=True, payments_count=2)

        # 6. Preço de modificador negativo bloqueado explicitamente
        intake_neg_mod = MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="store-blk",
            external_order_id="ord-blk-6",
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(
                MarketplaceOrderItem(
                    external_item_id="i1",
                    product_id=p1,
                    quantity=Decimal("1"),
                    unit_price=Decimal("25.00"),
                    modifier_ids=(contract_env["m1"],),
                    modifier_prices=(Decimal("-1.00"),),
                ),
            ),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("24.00")),
        )
        with pytest.raises(InvalidFulfillmentDetailsError, match="modificador externo"):
            MarketplaceIngressService.ingest_order(db, intake_neg_mod, binding=base_binding, commit=False)


def test_ifood_scheduled_accepts_now_but_only_prepares_at_provider_time(contract_env, monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace
    from app.application.orders.commands import AcceptOrderCommand, MarkOrderReadyCommand
    from app.application.orders.service import OrderApplicationService
    from app.models import Comanda, IntegrationOutbox
    from app.services.ifood_schedule import IfoodScheduleWindow
    from app.services.marketplace_outbound_sync import IfoodOutboundSyncService
    from app.services.order_read_projection import project_check_details
    from app.adapters.orders.ifood_api import IfoodAPIError

    rid, product = contract_env["r1"], contract_env["p1"]
    now = datetime.now(timezone.utc)
    prep = now + timedelta(minutes=50)
    target = prep + timedelta(minutes=20)
    binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="qa-window", restaurant_id=rid)
    intake = MarketplaceOrderIntake(
        provider="ifood", merchant_id="qa-window", external_order_id=str(uuid.uuid4()),
        preparation_starts_at=prep, scheduled_for=target, scheduled_window_ends_at=target + timedelta(minutes=15),
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(MarketplaceOrderItem(external_item_id="i1", product_id=product, quantity=Decimal("1"), unit_price=Decimal("25.00")),),
        payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("25.00")),
    )
    with SessionLocal() as db:
        created = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        replay = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        assert replay.deduplicated
        assert replay.order.order_id == created.order.order_id
        check = db.query(Comanda).filter_by(restaurante_id=rid, id=created.order.check_id).one()
        projected = project_check_details(db, [check], rid)[0]
        assert projected.scheduled_for == target
        assert projected.ifood_preparation_starts_at == prep
        assert check.online_payment_status == "approved"
        cmd = {"restaurant_id": rid, "order_id": created.order.order_id}
        accepted = OrderApplicationService.accept_order(db, AcceptOrderCommand(**cmd, start_preparation=False))
        assert accepted.status == "aceito"
        assert check.delivery_status == "aceito"
        with pytest.raises(OrderValidationError, match="Aguarde"):
            OrderApplicationService.accept_order(db, AcceptOrderCommand(**cmd, start_preparation=True))
        with pytest.raises(OrderValidationError, match="Aguarde"):
            OrderApplicationService.mark_order_ready(db, MarkOrderReadyCommand(**cmd))
        assert check.delivery_status == "aceito"
        calls = []
        with pytest.raises(IfoodAPIError, match="ifood_schedule_not_due_or_invalid"):
            IfoodOutboundSyncService.dispatch_snapshot(db, snapshot={
                "event_name": "koma.order.preparing", "restaurante_id": rid,
                "aggregate_id": created.order.order_id,
            }, api=SimpleNamespace(start_preparation=lambda x: calls.append(x)))
        assert calls == []
        original = IfoodScheduleWindow.require_transition_time
        monkeypatch.setattr(
            IfoodScheduleWindow, "require_transition_time",
            lambda self, status: original(self, status, now=prep),
        )
        cooking = OrderApplicationService.accept_order(db, AcceptOrderCommand(**cmd, start_preparation=True))
        assert cooking.status == "producao"
        names = {row.event_name for row in db.query(IntegrationOutbox).filter_by(
            restaurante_id=rid, aggregate_id=str(created.order.order_id),
        )}
        assert {"koma.order.accepted", "koma.order.preparing"} <= names
        with pytest.raises(OrderValidationError, match="janela"):
            original(IfoodScheduleWindow(prep, target, target + timedelta(minutes=15)), OrderStatus.COMPLETED, now=prep)
