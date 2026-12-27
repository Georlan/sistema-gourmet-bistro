"""Testes ponta a ponta e de recuperação para entrada multicanal no PDV (B7).

Cobre:
- Contrato comum independente de marca (dois provedores simulados: iFood e Komi);
- Preservação do snapshot monetário do marketplace e separação de pagamento/repasse;
- Fluxo operacional completo no PDV (pendentes -> aceite -> estoque/impressão -> KDS -> ativos -> retirada/entrega);
- Distinção entre retirada, entrega própria (exige motoboy) e entrega operada pelo parceiro (sem motoboy);
- Recuperação, idempotência/reenvio, falha antes do commit, evento atrasado, isolamento entre tenants e item sem de-para;
- Continuidade do canal próprio (Cardápio Online) durante indisponibilidade de parceiro.
"""

from __future__ import annotations

from dataclasses import replace
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.exc import IntegrityError

from app.application.orders import marketplace_ingress, service as order_service
from app.application.orders.commands import CustomerInput, DeliveryAddressInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
    UnauthorizedMarketplaceMerchantError,
    UnmappedMarketplaceItemError,
)
from app.application.orders.service import OrderApplicationService
from app.database import SessionLocal
from app.domain.orders.errors import OrderValidationError
from app.domain.orders.types import FulfillmentType, OrderStatus
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    ExternalOrderReference,
    GrupoModificador,
    Insumo,
    IntegrationOutbox,
    Motoboy,
    OpcaoModificador,
    PrintJob,
    Produto,
    ProdutoGrupoModificador,
    ProdutoInsumo,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.courier_order_projection import courier_payment
from app.services.marketplace_outbound_sync import MarketplaceOutboundSyncService
from app.services.order_financials import open_balance, payable_total


@pytest.fixture()
def pdv_env():
    suffix = uuid.uuid4().hex[:6]
    first_id = 10_000 + 2 * int(suffix, 16)
    with SessionLocal() as db:
        rest = Restaurante(id=first_id, nome=f"PDV Multicanal {suffix}", plano="premium")
        other_rest = Restaurante(id=first_id + 1, nome=f"Outro Tenant {suffix}", plano="premium")
        db.add_all([rest, other_rest])
        db.flush()

        user = Usuario(
            restaurante_id=rest.id,
            nome="Operador Caixa",
            email=f"caixa-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()

        turno = CaixaTurno(
            restaurante_id=rest.id,
            aberto_por_id=user.id,
            status="aberto",
            saldo_inicial=100.0,
        )
        db.add(turno)

        # Categoria e produtos locais
        cat = Categoria(id=f"cat-{suffix}", restaurante_id=rest.id, nome="Lanches")
        db.add(cat)
        db.flush()

        prod_burger = Produto(
            id=f"prod-{suffix}",
            restaurante_id=rest.id,
            categoria_id=cat.id,
            nome="Burger Artesanal",
            preco=30.00,  # preço local diferente do marketplace para provar snapshot
            ativo=True,
        )
        other_cat = Categoria(id=f"ocat-{suffix}", restaurante_id=other_rest.id, nome="Outros")
        db.add(other_cat)
        db.flush()
        other_prod = Produto(
            id=f"oprod-{suffix}",
            restaurante_id=other_rest.id,
            categoria_id=other_cat.id,
            nome="Produto Outro Tenant",
            preco=20.00,
            ativo=True,
        )
        db.add_all([prod_burger, other_prod])
        db.flush()

        # Insumo + ProdutoInsumo para provar baixa de estoque apenas no aceite
        ing = Insumo(
            id=f"ins-{suffix}",
            restaurante_id=rest.id,
            nome=f"Pão Brioche {suffix}",
            unidade_medida="un",
            estoque_atual=10.0,
            estoque_minimo=2.0,
        )
        db.add(ing)
        db.flush()
        db.add(ProdutoInsumo(
            restaurante_id=rest.id,
            produto_id=prod_burger.id,
            insumo_id=ing.id,
            quantidade=1.0,
        ))

        # Motoboy próprio para entrega merchant
        motoboy = Motoboy(
            restaurante_id=rest.id,
            nome="Carlos Motoboy",
            telefone="11999990000",
            ativo=True,
        )
        db.add(motoboy)

        # ConfiguracaoRestaurante sem taxa de entrega local configurada (marketplace define frete)
        db.add(ConfiguracaoRestaurante(
            restaurante_id=rest.id,
        ))
        db.commit()

        token = create_access_token(subject=user.id, restaurante_id=rest.id, role="admin")
        return {
            "rid": rest.id,
            "other_rid": other_rest.id,
            "uid": user.id,
            "prod_id": prod_burger.id,
            "other_prod_id": other_prod.id,
            "ing_id": ing.id,
            "motoboy_id": motoboy.id,
            "headers": {"Authorization": f"Bearer {token}"},
            "client": TestClient(app),
        }


def _ifood_pickup_intake(prod_id: int, ext_id: str) -> MarketplaceOrderIntake:
    return MarketplaceOrderIntake(
        provider="ifood",
        merchant_id="ifood-merchant-01",
        external_order_id=ext_id,
        external_display_id="IF-401",
        customer=CustomerInput(name="Ana Retirada", phone="11988881111"),
        logistics=MarketplaceOrderLogistics(
            fulfillment=FulfillmentType.PICKUP,
            delivered_by="pickup",
        ),
        items=(
            MarketplaceOrderItem(
                external_item_id="ext-burger-1",
                product_id=prod_id,
                quantity=Decimal("2"),
                unit_price=Decimal("35.00"),  # diferente do catálogo local (30.00)
                notes="Sem cebola",
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="prepaid",
            method="online",
            customer_total=Decimal("65.00"),
            delivery_fee=Decimal("0.00"),
            marketplace_discount=Decimal("5.00"),
            merchant_payout_expected=Decimal("70.00"),
        ),
    )


def _komi_marketplace_delivery_intake(prod_id: int, ext_id: str) -> MarketplaceOrderIntake:
    return MarketplaceOrderIntake(
        provider="komi",
        merchant_id="komi-store-99",
        external_order_id=ext_id,
        external_display_id="KM-902",
        customer=CustomerInput(name="Bruno Entrega Parceiro", phone="11977772222"),
        logistics=MarketplaceOrderLogistics(
            fulfillment=FulfillmentType.DELIVERY,
            delivered_by="marketplace",
            address="Av. Paulista, 1000",
            neighborhood="Bela Vista",
            address_snapshot=DeliveryAddressInput(
                street="Av. Paulista",
                number="1000",
                neighborhood="Bela Vista",
                city="São Paulo",
                state="SP",
                postal_code="01310100",
            ),
        ),
        items=(
            MarketplaceOrderItem(
                external_item_id="komi-item-1",
                product_id=prod_id,
                quantity=Decimal("1"),
                unit_price=Decimal("34.90"),
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="prepaid",
            method="pix",
            customer_total=Decimal("42.90"),
            delivery_fee=Decimal("8.00"),
            merchant_payout_expected=Decimal("34.90"),
        ),
    )


def _merchant_delivery_intake(prod_id: int, ext_id: str) -> MarketplaceOrderIntake:
    return MarketplaceOrderIntake(
        provider="keeta",
        merchant_id="keeta-store-07",
        external_order_id=ext_id,
        customer=CustomerInput(name="Carla Entrega Própria", phone="11966663333"),
        logistics=MarketplaceOrderLogistics(
            fulfillment=FulfillmentType.DELIVERY,
            delivered_by="merchant",
            address="Rua Augusta, 500",
            neighborhood="Consolação",
        ),
        items=(
            MarketplaceOrderItem(
                external_item_id="keeta-item-1",
                product_id=prod_id,
                quantity=Decimal("1"),
                unit_price=Decimal("32.00"),
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="collect_on_delivery",
            method="dinheiro",
            customer_total=Decimal("39.00"),
            delivery_fee=Decimal("7.00"),
            change_for="50.00",
        ),
    )


def test_multichannel_e2e_pickup_and_marketplace_delivery_flow(pdv_env):
    rid = pdv_env["rid"]
    prod_id = pdv_env["prod_id"]
    client = pdv_env["client"]
    headers = pdv_env["headers"]

    ifood_binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="ifood-merchant-01", restaurant_id=rid)
    komi_binding = MarketplaceMerchantBinding(provider="komi", merchant_id="komi-store-99", restaurant_id=rid)

    with SessionLocal() as db:
        res_pickup = MarketplaceIngressService.ingest_order(
            db, _ifood_pickup_intake(prod_id, "ord-pickup-1"), binding=ifood_binding, commit=True
        )
        res_delivery = MarketplaceIngressService.ingest_order(
            db, _komi_marketplace_delivery_intake(prod_id, "ord-deliv-1"), binding=komi_binding, commit=True
        )
        assert res_pickup.created is True
        assert res_delivery.created is True

        # Estoque NÃO deve ser baixado enquanto pedidos estão pendentes
        ing = db.get(Insumo, pdv_env["ing_id"])
        assert ing.estoque_atual == 10.0

        # Snapshot monetário e pagamento pré-pago preservados
        comanda_pickup = db.get(Comanda, res_pickup.order.check_id)
        assert payable_total(comanda_pickup) == Decimal("65.00")
        assert comanda_pickup.online_payment_status == "approved"
        assert courier_payment(comanda_pickup)["status"] == "paid"
        assert courier_payment(comanda_pickup)["amount_due"] == 0.0

        comanda_deliv = db.get(Comanda, res_delivery.order.check_id)
        assert payable_total(comanda_deliv) == Decimal("42.90")
        assert float(comanda_deliv.delivery_taxa) == 8.0

    # 1. Ambos aparecem em /comandas/delivery/pendentes com source.channel e delivered_by
    pendentes = client.get("/comandas/delivery/pendentes", headers=headers)
    assert pendentes.status_code == 200, pendentes.text
    by_id = {o["id"]: o for o in pendentes.json()}
    assert by_id[res_pickup.order.check_id]["source"] == {"channel": "ifood"}
    assert by_id[res_pickup.order.check_id]["delivered_by"] == "pickup"
    assert by_id[res_delivery.order.check_id]["source"] == {"channel": "komi"}
    assert by_id[res_delivery.order.check_id]["delivered_by"] == "marketplace"

    # 2. Aceite no PDV baixa estoque, gera PrintJob e preserva source na resposta
    acc_p = client.put(f"/comandas/{res_pickup.order.check_id}/delivery/status?status_novo=aceito", headers=headers)
    assert acc_p.status_code == 200, acc_p.text
    assert acc_p.json()["source"] == {"channel": "ifood"}
    assert acc_p.json()["delivered_by"] == "pickup"

    acc_d = client.put(f"/comandas/{res_delivery.order.check_id}/delivery/status?status_novo=aceito", headers=headers)
    assert acc_d.status_code == 200, acc_d.text
    assert acc_d.json()["source"] == {"channel": "komi"}
    assert acc_d.json()["delivered_by"] == "marketplace"

    with SessionLocal() as db:
        ing = db.get(Insumo, pdv_env["ing_id"])
        # 2 unidades (retirada) + 1 unidade (delivery) = 3 baixadas após aceite
        assert ing.estoque_atual == 7.0

    # 3. KDS marca itens como prontos -> ambos avançam para pronto
    for cid in (res_pickup.order.check_id, res_delivery.order.check_id):
        ready = client.put(f"/comandas/{cid}/delivery/status?status_novo=pronto", headers=headers)
        assert ready.status_code == 200, ready.text
        assert ready.json()["delivery_status"] == "pronto"

    # 4. Retirada finaliza direto sem motoboy
    fin_p = client.put(f"/comandas/{res_pickup.order.check_id}/delivery/status?status_novo=finalizado", headers=headers)
    assert fin_p.status_code == 200, fin_p.text
    assert fin_p.json()["delivery_status"] == "finalizado"

    # 5. Entrega operada pelo parceiro (komi) avança para transito SEM motoboy_id e finaliza
    disp_d = client.put(f"/comandas/{res_delivery.order.check_id}/delivery/status?status_novo=transito", headers=headers)
    assert disp_d.status_code == 200, disp_d.text
    assert disp_d.json()["delivery_status"] == "transito"
    fin_d = client.put(f"/comandas/{res_delivery.order.check_id}/delivery/status?status_novo=finalizado", headers=headers)
    assert fin_d.status_code == 200, fin_d.text
    assert fin_d.json()["delivery_status"] == "finalizado"


@pytest.mark.parametrize("scenario", ["total_divergente", "taxa_de_servico", "quantidade_fracionaria"])
def test_pdv_rejects_external_amounts_it_cannot_preserve(pdv_env, scenario):
    rid = pdv_env["rid"]
    intake = _ifood_pickup_intake(pdv_env["prod_id"], "external-pricing-guard")
    binding = MarketplaceMerchantBinding(provider=intake.provider, merchant_id=intake.merchant_id, restaurant_id=rid)
    if scenario == "total_divergente":
        intake = replace(intake, payment=replace(intake.payment, customer_total=Decimal("66.00")))
        message = "total calculado diverge"
    elif scenario == "taxa_de_servico":
        intake = replace(intake, payment=replace(intake.payment, service_fee=Decimal("1.00")))
        message = "taxa de serviço"
    else:
        intake = replace(intake, items=(replace(intake.items[0], quantity=Decimal("1.5")),))
        message = "Quantidade fracionária"

    with SessionLocal() as db:
        with pytest.raises(OrderValidationError, match=message):
            MarketplaceIngressService.ingest_order(db, intake, binding=binding)
        assert db.query(Comanda).filter_by(restaurante_id=rid).count() == 0
        assert db.query(ExternalOrderReference).filter_by(restaurante_id=rid).count() == 0
        assert db.get(Insumo, pdv_env["ing_id"]).estoque_atual == 10.0


def test_external_modifier_prices_replace_the_local_pricing_rule(pdv_env):
    rid = pdv_env["rid"]
    prod_id = pdv_env["prod_id"]
    group_id = f"external-halves-{rid}"
    option_ids = (f"{group_id}-1", f"{group_id}-2")
    with SessionLocal() as db:
        db.add(GrupoModificador(id=group_id, restaurante_id=rid, nome="Sabores", tipo="meio_a_meio", max_selecoes=2))
        db.flush()
        db.add(ProdutoGrupoModificador(restaurante_id=rid, produto_id=prod_id, grupo_id=group_id))
        db.add_all([
            OpcaoModificador(id=option, restaurante_id=rid, grupo_id=group_id, nome=option, preco_adicional=9)
            for option in option_ids
        ])
        db.commit()

    intake = _ifood_pickup_intake(prod_id, "external-halves")
    binding = MarketplaceMerchantBinding(provider=intake.provider, merchant_id=intake.merchant_id, restaurant_id=rid)
    item = replace(intake.items[0], modifier_ids=option_ids)
    intake = replace(intake, items=(item,), payment=replace(intake.payment, customer_total=Decimal("71.00")))
    with SessionLocal() as db:
        with pytest.raises(OrderValidationError, match="modificador exige um preço explícito"):
            MarketplaceIngressService.ingest_order(db, intake, binding=binding)

        priced_item = replace(item, modifier_prices=(Decimal("1.00"), Decimal("2.00")))
        order = MarketplaceIngressService.ingest_order(db, replace(intake, items=(priced_item,)), binding=binding, commit=True)
        assert payable_total(db.get(Comanda, order.order.check_id)) == Decimal("71.00")


def test_merchant_delivery_still_requires_own_courier_and_collects_cash(pdv_env):
    rid = pdv_env["rid"]
    client = pdv_env["client"]
    headers = pdv_env["headers"]
    keeta_binding = MarketplaceMerchantBinding(provider="keeta", merchant_id="keeta-store-07", restaurant_id=rid)

    with SessionLocal() as db:
        res = MarketplaceIngressService.ingest_order(
            db, _merchant_delivery_intake(pdv_env["prod_id"], "keeta-own-1"), binding=keeta_binding, commit=True
        )
        comanda = db.get(Comanda, res.order.check_id)
        assert open_balance(comanda) == Decimal("39.00")
        assert courier_payment(comanda)["status"] == "collect"

    cid = res.order.check_id
    assert client.put(f"/comandas/{cid}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
    assert client.put(f"/comandas/{cid}/delivery/status?status_novo=pronto", headers=headers).status_code == 200

    # Entrega própria SEM motoboy continua bloqueada com 409
    blocked = client.put(f"/comandas/{cid}/delivery/status?status_novo=transito", headers=headers)
    assert blocked.status_code == 409

    # Despacho com motoboy próprio funciona normalmente
    dispatched = client.post(
        f"/comandas/{cid}/delivery/despachar",
        json={"motoboy_id": pdv_env["motoboy_id"]},
        headers=headers,
    )
    assert dispatched.status_code == 200, dispatched.text


def test_idempotency_rollback_isolation_and_unmapped_item(pdv_env):
    rid = pdv_env["rid"]
    other_rid = pdv_env["other_rid"]
    prod_id = pdv_env["prod_id"]
    ifood_binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="ifood-merchant-01", restaurant_id=rid)

    # 1. Falha antes do commit (rollback) não deixa pedido, referência nem baixa de estoque
    with SessionLocal() as db:
        res_uncommitted = MarketplaceIngressService.ingest_order(
            db, _ifood_pickup_intake(prod_id, "ord-rollback-1"), binding=ifood_binding, commit=False
        )
        assert res_uncommitted.created is True
        db.rollback()

    with SessionLocal() as db:
        assert db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.external_order_id == "ord-rollback-1",
        ).count() == 0

    # 2. Reenvio / replay após commit retorna mesmo pedido sem duplicar
    with SessionLocal() as db:
        first = MarketplaceIngressService.ingest_order(
            db, _ifood_pickup_intake(prod_id, "ord-replay-1"), binding=ifood_binding, commit=True
        )
        second = MarketplaceIngressService.ingest_order(
            db, _ifood_pickup_intake(prod_id, "ord-replay-1"), binding=ifood_binding, commit=True
        )
        assert first.created is True
        assert second.created is False
        assert second.deduplicated is True
        assert first.order.check_id == second.order.check_id
        assert db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.external_order_id == "ord-replay-1",
        ).count() == 1

    # 3. Merchant de outro tenant / vínculo inativo falha fechado
    wrong_binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="other-merchant", restaurant_id=other_rid)
    with SessionLocal() as db:
        with pytest.raises(UnauthorizedMarketplaceMerchantError):
            MarketplaceIngressService.ingest_order(
                db, _ifood_pickup_intake(prod_id, "ord-cross-1"), binding=wrong_binding, commit=False
            )
        # Produto de outro tenant também falha fechado
        with pytest.raises(OrderValidationError):
            MarketplaceIngressService.ingest_order(
                db, _ifood_pickup_intake(pdv_env["other_prod_id"], "ord-cross-prod"), binding=ifood_binding, commit=False
            )

    # 4. Item sem de-para falha fechado antes de criar pedido ou baixar estoque
    unmapped = MarketplaceOrderIntake(
        provider="komi",
        merchant_id="komi-store-99",
        external_order_id="ord-unmapped-1",
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(MarketplaceOrderItem(external_item_id="missing", product_id=None, quantity=Decimal("1"), unit_price=Decimal("10.00")),),
        payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("10.00")),
    )
    komi_binding = MarketplaceMerchantBinding(provider="komi", merchant_id="komi-store-99", restaurant_id=rid)
    with SessionLocal() as db:
        with pytest.raises(UnmappedMarketplaceItemError):
            MarketplaceIngressService.ingest_order(db, unmapped, binding=komi_binding, commit=False)

    # 5. Evento atrasado não reabre pedido terminal
    with SessionLocal() as db:
        OrderApplicationService.accept_order(db, cmd=__import__("app.application.orders.commands", fromlist=["AcceptOrderCommand"]).AcceptOrderCommand(restaurant_id=rid, order_id=first.order.check_id), commit=True)
        OrderApplicationService.mark_order_ready(db, cmd=__import__("app.application.orders.commands", fromlist=["MarkOrderReadyCommand"]).MarkOrderReadyCommand(restaurant_id=rid, order_id=first.order.check_id), commit=True)
        OrderApplicationService.complete_order(db, cmd=__import__("app.application.orders.commands", fromlist=["CompleteOrderCommand"]).CompleteOrderCommand(restaurant_id=rid, order_id=first.order.check_id), commit=True)

        late = MarketplaceIngressService.apply_external_status(
            db,
            provider="ifood",
            merchant_id="ifood-merchant-01",
            external_order_id="ord-replay-1",
            target_status=OrderStatus.CANCELLED,
            binding=ifood_binding,
            commit=True,
        )
        assert late["applied"] is False
        assert late["reason"] == "already_terminal"


@pytest.mark.parametrize("stage", ["outbox", "reference"])
def test_external_write_failure_leaves_transaction_to_caller(pdv_env, monkeypatch, stage):
    rid = pdv_env["rid"]
    intake = _ifood_pickup_intake(pdv_env["prod_id"], "caller-owned-order")
    binding = MarketplaceMerchantBinding(provider=intake.provider, merchant_id=intake.merchant_id, restaurant_id=rid)
    with SessionLocal() as db:
        db.add(ExternalOrderReference(
            restaurante_id=rid, provider="ifood", external_order_id="existing-reference", internal_order_id="known-order",
        ))
        db.commit()

    def duplicate_write(db, *args, **kwargs):
        db.add(ExternalOrderReference(
            restaurante_id=rid, provider="ifood", external_order_id="existing-reference", internal_order_id="new-order",
        ))
        db.flush()

    if stage == "outbox":
        monkeypatch.setattr(order_service, "enqueue_outbox_event_in_session", duplicate_write)
    else:
        monkeypatch.setattr(marketplace_ingress, "record_external_reference", duplicate_write)

    with SessionLocal() as db:
        transaction = db.begin()
        with pytest.raises(IntegrityError):
            MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=False)
        assert db.get_transaction() is transaction
        transaction.rollback()

    with SessionLocal() as db:
        assert db.query(Comanda).filter_by(restaurante_id=rid).count() == 0
        assert db.query(IntegrationOutbox).filter_by(restaurante_id=rid).count() == 0
        assert db.query(ExternalOrderReference).filter_by(restaurante_id=rid).count() == 1


def test_concurrent_redelivery_and_own_channel_continuity(pdv_env, monkeypatch):
    from app.application.orders.commands import CreateOrderCommand, OrderItemInput
    from app.application.orders import marketplace_ingress as mi
    from app.domain.orders.types import OrderChannel
    from sqlalchemy.exc import IntegrityError

    rid = pdv_env["rid"]
    prod_id = pdv_env["prod_id"]
    komi_binding = MarketplaceMerchantBinding(provider="komi", merchant_id="komi-store-99", restaurant_id=rid)

    # Primeiro entrega vence normalmente
    with SessionLocal() as db:
        winner = MarketplaceIngressService.ingest_order(
            db, _komi_marketplace_delivery_intake(prod_id, "ord-conc-1"), binding=komi_binding, commit=True
        )
        assert winner.created is True

    # Simula corrida simultânea em que a checagem prévia ainda não viu o vencedor
    # e a constraint única dispara IntegrityError durante a gravação concorrente
    real_resolve = mi.resolve_external_reference
    calls = {"n": 0}

    def _racy_resolve(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return real_resolve(*args, **kwargs)

    def _raise_race(*args, **kwargs):
        raise IntegrityError("duplicate", {}, Exception("unique constraint"))

    monkeypatch.setattr(mi, "resolve_external_reference", _racy_resolve)
    monkeypatch.setattr(mi, "record_external_reference", _raise_race)

    with SessionLocal() as db:
        loser = MarketplaceIngressService.ingest_order(
            db, _komi_marketplace_delivery_intake(prod_id, "ord-conc-1"), binding=komi_binding, commit=True
        )
        assert loser.created is False
        assert loser.deduplicated is True
        assert loser.order.check_id == winner.order.check_id

    monkeypatch.undo()
    with SessionLocal() as db:
        assert db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.provider == "komi",
            ExternalOrderReference.external_order_id == "ord-conc-1",
        ).count() == 1

        # Canal próprio (Cardápio Online) continua operando normalmente mesmo com falha no parceiro
        with pytest.raises(UnauthorizedMarketplaceMerchantError):
            MarketplaceIngressService.ingest_order(
                db, _ifood_pickup_intake(prod_id, "ord-fail-partner"), binding=None, commit=False
            )

        own_order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id=prod_id, quantity=Decimal("1")),),
                customer=CustomerInput(name="Cliente Próprio", phone="11955554444"),
                payment_method="dinheiro",
            ),
            commit=True,
        )
        assert own_order.check_id is not None
        assert own_order.total == Decimal("30.00")


def test_same_id_from_different_channels_stays_separate_at_the_cashier(pdv_env):
    rid, prod_id = pdv_env["rid"], pdv_env["prod_id"]
    shared_id = "receipt-42"
    deliveries = (
        _ifood_pickup_intake(prod_id, shared_id),
        replace(_komi_marketplace_delivery_intake(prod_id, shared_id), provider="delivery-novo"),
        _merchant_delivery_intake(prod_id, shared_id),
    )
    expected = {}
    with SessionLocal() as db:
        for intake in deliveries:
            binding = MarketplaceMerchantBinding(intake.provider, intake.merchant_id, rid)
            result = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
            assert result.created
            expected[result.order.check_id] = (intake.provider, intake.logistics.delivered_by)
    assert len(expected) == 3
    response = pdv_env["client"].get("/comandas/delivery/pendentes", headers=pdv_env["headers"])
    assert response.status_code == 200
    assert {row["id"]: (row["source"]["channel"], row["delivered_by"]) for row in response.json()} == expected



def test_cashier_reports_all_unresolved_marketplace_commands_until_reconciled(pdv_env):
    rid, prod_id = pdv_env["rid"], pdv_env["prod_id"]
    client, headers = pdv_env["client"], pdv_env["headers"]
    intake = _ifood_pickup_intake(prod_id, "synthetic-cashier-sync")
    with SessionLocal() as db:
        result = MarketplaceIngressService.ingest_order(
            db, intake, binding=MarketplaceMerchantBinding(intake.provider, intake.merchant_id, rid), commit=True,
        )
    check_id = result.order.check_id

    def record(command, status, error=None):
        with SessionLocal() as db:
            ref = db.query(ExternalOrderReference).filter_by(
                restaurante_id=rid, external_order_id=intake.external_order_id,
            ).one()
            MarketplaceOutboundSyncService._record_sync_state(
                db, ref, outbound_command=command, outbound_status=status, last_error=error,
            )
            db.commit()

    def snapshot(path):
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        row = next(row for row in response.json() if row["id"] == check_id)
        assert row["source"] == {"channel": "ifood"}
        return row["outbound_status"], row["pending_external_confirm"], row["has_sync_divergence"]

    record("confirm", "needs_reconciliation", "synthetic_timeout")
    assert snapshot("/comandas/delivery/pendentes") == ("needs_reconciliation", True, True)
    assert client.put(f"/comandas/{check_id}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
    record("start_preparation", "pending_external_confirm")
    assert snapshot("/comandas/delivery/ativos") == ("needs_reconciliation", True, True)
    record("confirm", "confirmed")
    assert snapshot("/comandas/delivery/ativos") == ("pending_external_confirm", True, False)
    record("start_preparation", "confirmed")
    assert snapshot("/comandas/delivery/ativos") == ("confirmed", False, False)


def test_store_collision_is_not_replayed_or_updated_as_the_original_order(pdv_env):
    rid = pdv_env["rid"]
    first = _ifood_pickup_intake(pdv_env["prod_id"], "short-order-id")
    second = replace(first, merchant_id="second-authorized-store")
    first_binding = MarketplaceMerchantBinding(first.provider, first.merchant_id, rid)
    second_binding = MarketplaceMerchantBinding(second.provider, second.merchant_id, rid)
    with SessionLocal() as db:
        result = MarketplaceIngressService.ingest_order(db, first, binding=first_binding, commit=True)
        second_result = MarketplaceIngressService.ingest_order(db, second, binding=second_binding, commit=True)
        assert second_result.created is True
        assert second_result.order.check_id != result.order.check_id

        # Cancelar na segunda loja não afeta o pedido da primeira loja
        MarketplaceIngressService.apply_external_status(
            db,
            provider=second.provider,
            merchant_id=second.merchant_id,
            external_order_id=second.external_order_id,
            target_status=OrderStatus.CANCELLED,
            binding=second_binding,
            commit=True,
        )
        assert db.get(Comanda, result.order.check_id).delivery_status == "pendente"
        assert db.get(Comanda, second_result.order.check_id).delivery_status == "recusado"

        # Referência legada sem merchant_id continua bloqueando colisão com outro merchant
        legacy_ref = ExternalOrderReference(
            restaurante_id=rid,
            provider="99food",
            merchant_id=None,
            external_order_id="legacy-shared-id",
            internal_order_id=result.order.check_id,
            raw_payload={"merchant_id": "legacy-store-1"},
        )
        db.add(legacy_ref)
        db.commit()
        legacy_other_binding = MarketplaceMerchantBinding("99food", "legacy-store-2", rid)
        legacy_other_intake = replace(first, provider="99food", merchant_id="legacy-store-2", external_order_id="legacy-shared-id")
        with pytest.raises(UnauthorizedMarketplaceMerchantError, match="referência externa"):
            MarketplaceIngressService.ingest_order(db, legacy_other_intake, binding=legacy_other_binding, commit=False)


def test_conflicting_logistics_does_not_release_partner_dispatch(pdv_env):
    rid = pdv_env["rid"]
    intake = _komi_marketplace_delivery_intake(pdv_env["prod_id"], "mixed-fulfillment")
    binding = MarketplaceMerchantBinding(intake.provider, intake.merchant_id, rid)
    with SessionLocal() as db:
        result = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        db.add(ExternalOrderReference(
            restaurante_id=rid, provider="another-channel", external_order_id="related-order",
            internal_order_id=result.order.order_id, raw_payload={"delivered_by": "merchant"},
        ))
        db.commit()
    client = pdv_env["client"]
    headers = pdv_env["headers"]
    endpoint = f"/comandas/{result.order.check_id}/delivery/status"
    assert client.put(endpoint, params={"status_novo": "aceito"}, headers=headers).status_code == 200
    ready = client.put(endpoint, params={"status_novo": "pronto"}, headers=headers)
    assert ready.status_code == 200
    assert ready.json()["delivered_by"] is None
    assert client.put(endpoint, params={"status_novo": "transito"}, headers=headers).status_code == 409


@pytest.mark.parametrize("commit", [False, True])
def test_new_external_order_broadcast_waits_for_commit_and_skips_replay(pdv_env, monkeypatch, commit):
    from app.websocket_manager import manager

    rid = pdv_env["rid"]
    intake = _merchant_delivery_intake(pdv_env["prod_id"], "realtime-marketplace")
    binding = MarketplaceMerchantBinding(intake.provider, intake.merchant_id, rid)
    notifications = []
    monkeypatch.setattr(manager, "bus", None)
    monkeypatch.setattr(manager, "broadcast_sync", lambda message, tenant, **_: notifications.append((message, tenant)))

    with SessionLocal() as db:
        assert MarketplaceIngressService.ingest_order(db, intake, binding=binding, broadcast=True).created
        assert notifications == []
        db.rollback()
        assert notifications == []

        assert MarketplaceIngressService.ingest_order(db, intake, binding=binding, broadcast=True, commit=commit).created
        if not commit:
            assert notifications == []
            db.commit()
        assert MarketplaceIngressService.ingest_order(db, intake, binding=binding, broadcast=True).deduplicated
        db.commit()

    assert notifications == [({"event": "tables_updated"}, rid)]


@pytest.mark.parametrize("provider,label", [
    ("komi", "KOMI"), ("99food", "99FOOD"), ("quero-delivery", "QUERO DELIVERY"),
    ("delivery-novo", "PARCEIRO"),
])
@pytest.mark.parametrize("local_paid", [0.0, 10.0])
def test_prepaid_marketplace_dispatch_ticket_matches_courier_and_partner(pdv_env, provider, label, local_paid):
    from app.application.printing.comanda_renderer import _clean_esc_text

    rid = pdv_env["rid"]
    intake = replace(_komi_marketplace_delivery_intake(pdv_env["prod_id"], "pix-online"), provider=provider)
    binding = MarketplaceMerchantBinding(provider, intake.merchant_id, rid)
    with SessionLocal() as db:
        result = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        check_id = result.order.check_id
        if local_paid:
            db.get(Comanda, check_id).valor_pago = local_paid
            db.commit()
    accepted = pdv_env["client"].put(
        f"/comandas/{check_id}/delivery/status?status_novo=aceito", headers=pdv_env["headers"],
    )
    assert accepted.status_code == 200
    assert accepted.json()["source"]["channel"] == provider
    with SessionLocal() as db:
        due = courier_payment(db.get(Comanda, check_id))["amount_due"]
        jobs = db.query(PrintJob).filter_by(restaurante_id=rid, document_type="producao").all()
        printed = " ".join(_clean_esc_text(job.payload_text) for job in jobs).upper()
    if local_paid:
        assert due == 32.90
        assert "SALDO A CONFERIR: R$ 32,90" in printed
        assert "NÃO COBRAR" not in printed
    else:
        assert due == 0
        assert "NÃO COBRAR" in printed
        assert "SALDO A CONFERIR" not in printed
    assert f"ORIGEM: {label}" in printed
    assert "IFOOD" not in printed
