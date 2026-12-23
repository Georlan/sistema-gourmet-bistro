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
    coords = addr.coordinates
    if coords and not (coords.latitude or coords.longitude):
        coords = None
    snapshot = DeliveryAddressInput(
        street=addr.street,
        number=addr.number,
        neighborhood=addr.neighborhood or "",
        city=addr.city or "",
        state=addr.state or "",
        postal_code=addr.postal_code or "",
        complement=addr.complement,
        reference=addr.reference,
        latitude=float(coords.latitude) if coords else None,
        longitude=float(coords.longitude) if coords else None,
    )
    return formatted, addr.neighborhood, snapshot


def _prepaid_platform_fee(order: IfoodOrder) -> Decimal:
    total = order.total.additional_fees
    if not total and not order.additional_fees:
        return Decimal("0.00")
    if len(order.additional_fees) != 1:
        raise OrderValidationError("ifood_fee_breakdown_not_supported")
    fee = order.additional_fees[0]
    if fee.type != "SMALL_ORDER_FEE_35_PROMOTIONS" or len(fee.liabilities) != 1:
        raise OrderValidationError("ifood_fee_type_or_liability_not_supported")
    liability = fee.liabilities[0]
    if liability.name != "IFOOD" or liability.percentage != 100:
        raise OrderValidationError("ifood_fee_liability_not_supported")
    if total <= 0 or fee.value != total or total != to_money_decimal(total):
        raise OrderValidationError("ifood_fee_amount_mismatch")
    payments = order.payments
    if (payments.pending or not payments.methods
            or any(method.type != "ONLINE" for method in payments.methods)
            or len({method.method for method in payments.methods}) != 1):
        raise OrderValidationError("ifood_fee_collection_requires_review")
    if payments.prepaid != order.total.order_amount or sum(method.value for method in payments.methods) != payments.prepaid:
        raise OrderValidationError("ifood_fee_payment_amount_mismatch")
    if order.total.subtotal + order.total.delivery_fee + total - order.total.benefits != payments.prepaid:
        raise OrderValidationError("ifood_fee_customer_total_mismatch")
    return total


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
        scheduled = order.order_timing == "SCHEDULED"
        platform_fee = _prepaid_platform_fee(order)
        if (order.payments.prepaid > Decimal("0.00") and order.payments.pending > Decimal("0.00")) or (len(order.payments.methods) > 1 and not platform_fee):
            raise OrderValidationError(
                "split_or_mixed_payment_not_supported: pagamento misto/dividido de marketplace ainda não tem representação no Caixa."
            )

        # Never infer settlement from pending=0 when the method breakdown disagrees.
        # A fully subsidized order can have no methods and a non-positive source total.
        payments = order.payments
        if (
            payments.prepaid + payments.pending != max(Decimal("0"), order.total.order_amount)
            or sum(m.value for m in payments.methods if m.type == "ONLINE") != payments.prepaid
            or sum(m.value for m in payments.methods if m.type == "OFFLINE") != payments.pending
        ):
            raise OrderValidationError("ifood_payment_amount_mismatch")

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
            prepaid_platform_fee=platform_fee,
            platform_prepaid_parts=tuple(m.value for m in order.payments.methods) if platform_fee else (),
            platform_fee_liability=order.additional_fees[0].liabilities[0].name if platform_fee else None,
            platform_fee_type=order.additional_fees[0].type if platform_fee else None,
            merchant_discount=to_money_decimal(merchant_discount),
            marketplace_discount=to_money_decimal(marketplace_discount),
            merchant_payout_expected=payout_expected,
            change_for=change_for,
            methods=tuple(
                {
                    "type": m.type,
                    "method": m.method,
                    "brand": m.card.brand.strip() if m.card and m.card.brand else "",
                    "value": float(m.value),
                }
                for m in order.payments.methods
            ),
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
            scheduled_for=order.schedule.starts_at if scheduled and order.schedule else None,
            preparation_starts_at=order.scheduled_preparation_starts_at if scheduled else None,
            scheduled_window_ends_at=order.schedule.ends_at if scheduled and order.schedule else None,
            await_manual_acceptance=True,
            onboarding_test=False,
        )
