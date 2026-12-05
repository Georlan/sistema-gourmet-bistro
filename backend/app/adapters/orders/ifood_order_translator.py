"""Tradutor concreto do contrato iFood (Order + Catálogo) para MarketplaceOrderIntake."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Optional
from uuid import UUID

from ...application.orders.commands import CustomerInput, DeliveryAddressInput
from ...application.orders.marketplace_ingress import (
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from ...domain.orders.errors import OrderValidationError
from ...domain.orders.pricing import to_money_decimal
from ...domain.orders.types import FulfillmentType
from .ifood_catalog_mapping import IfoodCatalogMapping, resolve_ifood_catalog
from .ifood_order_payload import IfoodOrder, parse_ifood_order


def _extract_customer(raw_payload: dict[str, Any]) -> Optional[CustomerInput]:
    raw_customer = raw_payload.get("customer")
    if not isinstance(raw_customer, dict):
        return None
    name = str(raw_customer.get("name") or "").strip() or None
    phone_obj = raw_customer.get("phone")
    phone = None
    if isinstance(phone_obj, dict):
        phone = str(phone_obj.get("number") or "").strip() or None
    elif isinstance(phone_obj, str):
        phone = phone_obj.strip() or None
    if not name and not phone:
        return None
    return CustomerInput(name=name, phone=phone)


def _extract_address_snapshot(order: IfoodOrder) -> tuple[Optional[str], Optional[str], Optional[DeliveryAddressInput]]:
    if order.delivery is None or order.delivery.address is None:
        return None, None, None
    addr = order.delivery.address
    formatted = f"{addr.street}, {addr.number}"
    snapshot = DeliveryAddressInput(
        street=addr.street,
        number=addr.number,
        neighborhood=addr.neighborhood or "",
        city=addr.city or "",
        state=addr.state or "",
        postal_code=addr.postal_code or "",
        complement=addr.complement,
        reference=addr.reference,
        latitude=float(addr.coordinates.latitude) if addr.coordinates else None,
        longitude=float(addr.coordinates.longitude) if addr.coordinates else None,
    )
    return formatted, addr.neighborhood, snapshot


class IfoodOrderTranslator:
    """Converte payload oficial do iFood Order API v1.0 em MarketplaceOrderIntake."""

    @classmethod
    def translate(
        cls,
        raw_payload: dict[str, Any],
        *,
        mapping: IfoodCatalogMapping,
        restaurant_id: int,
        expected_merchant_id: Optional[UUID] = None,
        expected_order_id: Optional[UUID] = None,
        event_id: Optional[str] = None,
    ) -> MarketplaceOrderIntake:
        order = parse_ifood_order(
            raw_payload,
            expected_merchant_id=expected_merchant_id,
            expected_order_id=expected_order_id,
        )
        if order.order_type == "DINE_IN":
            raise OrderValidationError(
                "dine_in_not_supported_for_marketplace: pedidos DINE_IN do iFood ainda não são suportados no PDV."
            )
        if order.order_timing == "SCHEDULED":
            raise OrderValidationError(
                "scheduled_orders_not_supported_for_marketplace: pedidos agendados de marketplace ainda não são suportados no PDV."
            )
        if order.total.additional_fees > Decimal("0.00"):
            raise OrderValidationError(
                "external_service_fee_not_supported: taxa adicional iFood ainda não tem representação no Caixa."
            )
        if (order.payments.prepaid > Decimal("0.00") and order.payments.pending > Decimal("0.00")) or len(order.payments.methods) > 1:
            raise OrderValidationError(
                "split_or_mixed_payment_not_supported: pagamento misto/dividido de marketplace ainda não tem representação no Caixa."
            )

        resolved = resolve_ifood_catalog(order, mapping, restaurant_id=restaurant_id)

        # Logística
        if order.order_type == "TAKEOUT":
            logistics = MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.PICKUP,
                delivered_by="pickup",
                notes=order.takeout.observations if order.takeout else None,
            )
        else:
            delivered_by = "marketplace" if order.delivery and order.delivery.delivered_by == "IFOOD" else "merchant"
            addr_text, neighborhood, addr_snapshot = _extract_address_snapshot(order)
            logistics = MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.DELIVERY,
                delivered_by=delivered_by,
                address=addr_text,
                neighborhood=neighborhood,
                address_snapshot=addr_snapshot,
                notes=order.delivery.observations if order.delivery else None,
            )

        # Itens + modificadores achatados
        intake_items: list[MarketplaceOrderItem] = []
        for res_item in resolved.items:
            if res_item.item.quantity != res_item.item.quantity.to_integral_value():
                raise OrderValidationError(
                    "fractional_quantity_not_supported: quantidade fracionária ainda não é suportada em pedidos externos."
                )
            mod_ids: list[str] = []
            mod_prices: list[Decimal] = []
            for res_opt in res_item.options:
                if res_opt.option.quantity != res_opt.option.quantity.to_integral_value() or res_opt.option.quantity < 1:
                    raise OrderValidationError(
                        "fractional_quantity_not_supported: quantidade de opção iFood deve ser inteira positiva."
                    )
                for _ in range(int(res_opt.option.quantity)):
                    mod_ids.append(res_opt.modifier_id)
                    mod_prices.append(to_money_decimal(res_opt.option.unit_price))
                for res_cust in res_opt.customizations:
                    if res_cust.customization.quantity != res_cust.customization.quantity.to_integral_value() or res_cust.customization.quantity < 1:
                        raise OrderValidationError(
                            "fractional_quantity_not_supported: quantidade de customização iFood deve ser inteira positiva."
                        )
                    for _ in range(int(res_cust.customization.quantity)):
                        mod_ids.append(res_cust.modifier_id)
                        mod_prices.append(to_money_decimal(res_cust.customization.unit_price))

            intake_items.append(
                MarketplaceOrderItem(
                    external_item_id=str(res_item.item.id),
                    product_id=res_item.product_id,
                    quantity=res_item.item.quantity,
                    unit_price=to_money_decimal(res_item.item.unit_price),
                    modifier_ids=tuple(mod_ids),
                    modifier_prices=tuple(mod_prices),
                    notes=res_item.item.observations,
                )
            )

        # Benefícios / patrocínios separados
        merchant_discount = Decimal("0.00")
        marketplace_discount = Decimal("0.00")
        for benefit in order.benefits:
            if benefit.sponsorships:
                for sp in benefit.sponsorships:
                    if sp.name.upper() == "MERCHANT":
                        merchant_discount += sp.value
                    else:
                        marketplace_discount += sp.value
            else:
                marketplace_discount += benefit.value

        total_benefits = to_money_decimal(order.total.benefits)
        if merchant_discount + marketplace_discount == Decimal("0.00") and total_benefits > Decimal("0.00"):
            marketplace_discount = total_benefits

        is_prepaid = order.payments.pending == Decimal("0.00")
        payment_method = order.payments.methods[0].method.lower() if order.payments.methods else "online"
        change_for = (
            str(order.payments.methods[0].cash.change_for)
            if order.payments.methods and order.payments.methods[0].cash and order.payments.methods[0].cash.change_for is not None
            else None
        )
        customer_total = to_money_decimal(order.total.order_amount)
        payout_expected = max(
            Decimal("0.00"),
            to_money_decimal(order.total.subtotal + order.total.delivery_fee - merchant_discount),
        )

        payment = MarketplaceOrderPayment(
            status="prepaid" if is_prepaid else "collect_on_delivery",
            method=payment_method,
            customer_total=customer_total,
            delivery_fee=to_money_decimal(order.total.delivery_fee),
            service_fee=Decimal("0.00"),
            merchant_discount=to_money_decimal(merchant_discount),
            marketplace_discount=to_money_decimal(marketplace_discount),
            merchant_payout_expected=payout_expected,
            change_for=change_for,
        )

        return MarketplaceOrderIntake(
            provider="ifood",
            merchant_id=str(order.merchant.id),
            external_order_id=str(order.id),
            external_display_id=order.display_id,
            event_id=event_id,
            customer=_extract_customer(raw_payload),
            logistics=logistics,
            items=tuple(intake_items),
            payment=payment,
            await_manual_acceptance=True,
            onboarding_test=False,
        )
