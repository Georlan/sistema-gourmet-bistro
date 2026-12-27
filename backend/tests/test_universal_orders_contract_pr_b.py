"""Testes de contrato canônico e segundo adaptador sintético (PR B)."""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from app.adapters.orders.provider_adapter import MarketplaceIntakeAdapter
from app.application.orders.commands import (
    AcceptOrderCommand,
    CreateOrderCommand,
    CustomerInput,
    OrderItemInput,
)
from app.application.orders.marketplace_ingress import (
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
from app.domain.orders.channel_capabilities import resolve_channel_capabilities
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ExternalOrderReference,
    GrupoModificador,
    MarketplacePaymentMapping,
    OpcaoModificador,
    Pagamento,
    PrintJob,
    Produto,
    ProdutoGrupoModificador,
    Restaurante,
    Usuario,
)
from app.services.marketplace_outbound_sync import (
    IfoodOutboundSyncService,
    MarketplaceOutboundSyncService,
)


class SyntheticPartnerAdapter(MarketplaceIntakeAdapter):
    """Segundo adaptador sintético para provar extensibilidade sem acoplar o núcleo."""

    @property
    def provider_name(self) -> str:
        return "synthetic_partner"

    def translate_to_intake(
        self,
        restaurant_id: int,
        merchant_id: str,
        raw_payload: dict,
    ) -> MarketplaceOrderIntake:
        items = tuple(
            MarketplaceOrderItem(
                external_item_id=str(item["ext_id"]),
                product_id=item.get("local_product_id"),
                quantity=Decimal(str(item["qty"])),
                unit_price=Decimal(str(item["unit_price"])),
                modifier_ids=tuple(item.get("local_modifier_ids") or ()),
                modifier_prices=(
                    tuple(Decimal(str(p)) for p in item["modifier_prices"])
                    if item.get("modifier_prices") is not None
                    else None
                ),
            )
            for item in raw_payload["items"]
        )
        return MarketplaceOrderIntake(
            provider=self.provider_name,
            merchant_id=merchant_id,
            external_order_id=str(raw_payload["order_ref"]),
            external_display_id=raw_payload.get("short_code"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType(raw_payload["fulfillment"]),
                delivered_by=raw_payload["delivered_by"],
                address=raw_payload.get("address"),
            ),
            items=items,
            payment=MarketplaceOrderPayment(
                status=raw_payload["payment_status"],
                methods=tuple(raw_payload.get("methods", ())),
                customer_total=Decimal(str(raw_payload["customer_total"])),
                delivery_fee=Decimal(str(raw_payload.get("delivery_fee", "0.00"))),
                merchant_discount=Decimal(str(raw_payload.get("merchant_discount", "0.00"))),
                merchant_payout_expected=Decimal(str(raw_payload.get("payout_expected", raw_payload["customer_total"]))),
            ),
            customer=CustomerInput(name=raw_payload.get("customer_name") or "Cliente Parceiro"),
        )


@pytest.fixture()
def contract_env():
    suffix = uuid.uuid4().hex[:6]
    rid = 30_000 + int(suffix, 16)
    with SessionLocal() as db:
        rest = Restaurante(id=rid, nome=f"Contrato Universal {suffix}", plano="premium")
        db.add(rest)
        db.flush()

        user = Usuario(
            restaurante_id=rid,
            nome="Operador Contrato",
            email=f"contrato-{suffix}@koma.local",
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

        cat = Categoria(id=f"cat-{suffix}", restaurante_id=rid, nome="Lanches")
        db.add(cat)
        db.flush()

        prod = Produto(
            id=f"prod-{suffix}",
            restaurante_id=rid,
            categoria_id=cat.id,
            nome="Combo Teste",
            preco=40.0,
            ativo=True,
        )
        db.add(prod)
        db.flush()

        grupo = GrupoModificador(
            id=f"grp-{suffix}",
            restaurante_id=rid,
            nome="Adicionais",
            tipo="opcional",
        )
        db.add(grupo)
        db.flush()

        mod = OpcaoModificador(
            id=f"mod-{suffix}",
            restaurante_id=rid,
            grupo_id=grupo.id,
            nome="Queijo Extra",
            preco_adicional=5.0,
            ativo=True,
        )
        db.add(mod)
        db.add(ProdutoGrupoModificador(produto_id=prod.id, grupo_id=grupo.id, restaurante_id=rid))
        db.commit()

        return {
            "restaurant_id": rid,
            "user_id": user.id,
            "product_id": prod.id,
            "modifier_id": mod.id,
        }


def test_channel_capabilities_matrix():
    ifood_partner = resolve_channel_capabilities("ifood", delivered_by="marketplace")
    assert ifood_partner.supports_local_dispatch is False
    assert ifood_partner.supports_outbound_dispatch is False
    assert ifood_partner.requires_customer_phone_for_delivery is False
    assert ifood_partner.supports_outbound_cancel is True

    wa = resolve_channel_capabilities("whatsapp", delivered_by="merchant")
    assert wa.supports_local_dispatch is True
    assert wa.supports_outbound_cancel is False

    pos = resolve_channel_capabilities(OrderChannel.POS)
    assert pos.supports_local_dispatch is True
    assert pos.preserves_external_pricing is False


def test_synthetic_adapter_prepaid_partner_delivery_without_phone_and_with_modifiers(contract_env):
    rid = contract_env["restaurant_id"]
    uid = contract_env["user_id"]
    adapter = SyntheticPartnerAdapter()
    binding = MarketplaceMerchantBinding(
        provider="synthetic_partner",
        merchant_id="synth-store-1",
        restaurant_id=rid,
        active=True,
    )

    payload = {
        "order_ref": "SYNTH-9001",
        "short_code": "S901",
        "fulfillment": "delivery",
        "delivered_by": "marketplace",
        "customer_name": "Cliente Sem Telefone",
        "payment_status": "prepaid",
        "customer_total": "45.00",
        "delivery_fee": "0.00",
        "items": [
            {
                "ext_id": "item-1",
                "local_product_id": contract_env["product_id"],
                "qty": "1",
                "unit_price": "38.00",
                "local_modifier_ids": [contract_env["modifier_id"]],
                "modifier_prices": ["7.00"],
            }
        ],
    }

    with SessionLocal() as db:
        res = adapter.handle_external_intake(db, binding=binding, raw_payload=payload, commit=True)
        assert res.created is True
        assert res.provider == "synthetic_partner"
        assert res.delivered_by == "marketplace"
        assert res.order.total == Decimal("45.00")

        ref = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.external_order_id == "SYNTH-9001",
        ).one()
        assert ref.raw_payload["capabilities"]["supports_local_dispatch"] is False

        # Aceite funciona pelo motor único sem depender de iFood
        accepted = OrderApplicationService.accept_order(
            db, AcceptOrderCommand(restaurant_id=rid, order_id=res.order.check_id, operator_user_id=uid),
        )
        assert accepted.status == "producao"


def test_synthetic_adapter_rejects_unmapped_modifier_without_side_effects(contract_env):
    rid = contract_env["restaurant_id"]
    adapter = SyntheticPartnerAdapter()
    binding = MarketplaceMerchantBinding(
        provider="synthetic_partner",
        merchant_id="synth-store-1",
        restaurant_id=rid,
        active=True,
    )

    bad_payload = {
        "order_ref": "SYNTH-UNMAPPED-MOD",
        "fulfillment": "pickup",
        "delivered_by": "pickup",
        "payment_status": "prepaid",
        "customer_total": "45.00",
        "items": [
            {
                "ext_id": "item-1",
                "local_product_id": contract_env["product_id"],
                "qty": "1",
                "unit_price": "40.00",
                "local_modifier_ids": [""],
                "modifier_prices": ["5.00"],
            }
        ],
    }

    with SessionLocal() as db:
        with pytest.raises(UnmappedMarketplaceItemError, match="Adicional"):
            adapter.handle_external_intake(db, binding=binding, raw_payload=bad_payload, commit=True)

        assert db.query(Comanda).filter(Comanda.restaurante_id == rid).count() == 0
        assert db.query(Pagamento).filter(Pagamento.restaurante_id == rid).count() == 0
        assert db.query(PrintJob).filter(PrintJob.restaurante_id == rid).count() == 0


def test_outbound_sync_generic_and_ifood_alias_preserve_contract(contract_env):
    rid = contract_env["restaurant_id"]
    adapter = SyntheticPartnerAdapter()
    binding = MarketplaceMerchantBinding(
        provider="synthetic_partner",
        merchant_id="synth-store-1",
        restaurant_id=rid,
        active=True,
    )
    payload = {
        "order_ref": "SYNTH-OUTBOUND-1",
        "fulfillment": "delivery",
        "delivered_by": "marketplace",
        "payment_status": "prepaid",
        "customer_total": "40.00",
        "items": [
            {
                "ext_id": "item-1",
                "local_product_id": contract_env["product_id"],
                "qty": "1",
                "unit_price": "40.00",
            }
        ],
    }
    with SessionLocal() as db:
        res = adapter.handle_external_intake(db, binding=binding, raw_payload=payload, commit=True)
        snapshot = {
            "restaurante_id": rid,
            "event_name": "koma.order.dispatched",
            "aggregate_id": res.order.check_id,
            "payload": {"check_id": res.order.check_id},
        }
        # Provedor genérico reconhece delivered_by=marketplace e pula dispatch outbound
        out = MarketplaceOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=None)
        assert out == {"handled": True, "skipped": True, "reason": "not_merchant_delivery"}

        # Alias iFood continua filtrando apenas provider='ifood'
        out_ifood = IfoodOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=None)
        assert out_ifood == {"handled": False, "reason": "not_ifood_order"}

        class SyntheticOutboundAPI:
            def __init__(self):
                self.calls = []

            def confirm_order(self, order_id):
                self.calls.append(("confirm", order_id))

            def ready_to_pickup(self, order_id):
                self.calls.append(("ready_to_pickup", order_id))

        api = SyntheticOutboundAPI()
        for event in ("koma.order.accepted", "koma.order.ready"):
            result = MarketplaceOutboundSyncService.dispatch_snapshot(
                db, snapshot={**snapshot, "event_name": event}, api=api,
            )
            assert result["handled"] is True
            assert result["external_order_id"] == "SYNTH-OUTBOUND-1"
        assert api.calls == [
            ("confirm", "SYNTH-OUTBOUND-1"),
            ("ready_to_pickup", "SYNTH-OUTBOUND-1"),
        ]



def test_own_pos_order_independent_from_marketplace(contract_env):
    rid = contract_env["restaurant_id"]
    uid = contract_env["user_id"]
    with SessionLocal() as db:
        order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.POS,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id=contract_env["product_id"], quantity=Decimal("1")),),
                operator_user_id=uid,
            ),
            commit=True,
        )
        assert order.total == Decimal("40.00")
        assert db.query(ExternalOrderReference).filter(ExternalOrderReference.restaurante_id == rid).count() == 0


@pytest.mark.parametrize("linked", [False, True])
def test_partner_payment_rules_never_inherit_ifood(contract_env, linked):
    rid = contract_env["restaurant_id"]
    adapter = SyntheticPartnerAdapter()
    binding = MarketplaceMerchantBinding(adapter.provider_name, "store", rid)
    payload = {
        "order_ref": "opaque:0001",
        "fulfillment": "delivery",
        "delivered_by": "marketplace",
        "payment_status": "prepaid",
        "customer_total": "40.00",
        "items": [{"ext_id": "ext", "local_product_id": contract_env["product_id"],
                   "qty": "1", "unit_price": "40.00"}],
        "methods": [{"type": "ONLINE", "method": "PIX", "value": "40.00"}],
    }
    with SessionLocal() as db:
        if linked:
            db.add(MarketplacePaymentMapping(
                restaurante_id=rid, provider=adapter.provider_name, bucket="prepaid",
                external_method="PIX", internal_method="synthetic_online",
            ))
            db.commit()
        result = adapter.handle_external_intake(db, binding=binding, raw_payload=payload)
        replay = adapter.handle_external_intake(db, binding=binding, raw_payload=payload)
        assert result.created and replay.deduplicated
        ref = db.query(ExternalOrderReference).filter_by(restaurante_id=rid).one()
        payment = ref.raw_payload["payment_classification"]
        assert payment["parts"][0]["internal_method"] == ("synthetic_online" if linked else None)
        assert payment["needs_review"] is not linked
        assert payment["payout_received"] is False
        assert not payment["parts"][0]["is_manual_pix"]
        assert db.query(MarketplacePaymentMapping).filter_by(restaurante_id=rid).count() == int(linked)


@pytest.mark.parametrize("provider,merchant,active", [
    ("ifood", "store", True),
    ("synthetic_partner", "  ", True),
    ("synthetic_partner", "store", False),
])
def test_adapter_checks_binding_before_translating(contract_env, provider, merchant, active):
    binding = MarketplaceMerchantBinding(provider, merchant, contract_env["restaurant_id"], active)
    with SessionLocal() as db, pytest.raises(UnauthorizedMarketplaceMerchantError):
        SyntheticPartnerAdapter().handle_external_intake(db, binding=binding, raw_payload={})


def test_partner_payment_rules_exclude_other_tenants_and_channels(contract_env):
    from app.services.marketplace_payments import classify_marketplace_payment_for_display

    rid = contract_env["restaurant_id"]
    with SessionLocal() as db:
        other = Restaurante(id=rid + 50000000, nome=f"Outra loja {rid}", plano="premium")
        db.add(other)
        db.flush()
        for owner, channel in [(other.id, "synthetic_partner"), (rid, "ifood")]:
            db.add(MarketplacePaymentMapping(
                restaurante_id=owner, provider=channel, bucket="prepaid",
                external_method="PIX", internal_method="foreign_rule",
            ))
        db.flush()
        result = classify_marketplace_payment_for_display(
            db, restaurant_id=rid, provider="synthetic_partner",
            methods=[{"type": "ONLINE", "method": "PIX", "value": "40.00"}],
        )
        assert result["needs_review"] is True
        assert result["parts"][0]["internal_method"] is None
