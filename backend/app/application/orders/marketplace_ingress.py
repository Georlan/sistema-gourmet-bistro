"""Contrato comum de entrada multicanal para pedidos de marketplaces no KÔMA PDV.

Mantém o núcleo de pedidos independente de marca (iFood, 99Food, Keeta, Komi, etc.).
A tradução do payload específico de cada parceiro ocorre na borda (adapters),
enquanto este serviço garante:
- vínculo autorizado (provider, merchant_id) -> restaurant_id;
- idempotência estrita por (restaurante_id, provider, external_order_id);
- de-para explícito de itens (fail-closed quando sem mapeamento);
- preservação do snapshot monetário do marketplace e separação de pagamento/repasse;
- fronteira transacional única (commit=False por padrão para composição com inbox);
- distinção explícita entre retirada, entrega própria e entrega operada pelo parceiro.
"""

from __future__ import annotations

from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any, Optional, Tuple
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...domain.orders.channel_capabilities import resolve_channel_capabilities
from ...domain.orders.errors import OrderValidationError
from ...domain.orders.pricing import to_money_decimal
from ...domain.orders.state_machine import OrderStateMachine
from ...domain.orders.types import (
    FulfillmentType,
    OrderChannel,
    OrderStatus,
    normalize_to_fulfillment,
    normalize_to_order_status,
)
from ...models import ExternalOrderReference
from ...adapters.orders.provider_adapter import (
    record_external_reference,
    resolve_external_reference,
)
from .commands import (
    CreateOrderCommand,
    CustomerInput,
    DeliveryAddressInput,
    DeliveryInput,
    ExternalOrderReference as ExternalOrderRefVO,
    ExternalPricingSnapshot,
    OrderItemInput,
)
from .dto import OrderDTO
from .lifecycle import OrderLifecycleCoordinator
from .service import OrderApplicationService

_PROVIDER_TO_CHANNEL: dict[str, OrderChannel] = {
    "ifood": OrderChannel.IFOOD,
    "99food": OrderChannel.NINE_NINE_FOOD,
    "keeta": OrderChannel.KEETA,
    "whatsapp": OrderChannel.WHATSAPP,
}


class UnauthorizedMarketplaceMerchantError(OrderValidationError):
    """Merchant não vinculado, inativo ou pertencente a outro tenant."""


class UnmappedMarketplaceItemError(OrderValidationError):
    """Item externo sem de-para válido para o catálogo local do tenant."""


@dataclass(frozen=True)
class MarketplaceMerchantBinding:
    """Vínculo autorizado entre um merchant externo e um restaurante KÔMA."""

    provider: str
    merchant_id: str
    restaurant_id: int
    active: bool = True
    auto_accept: bool = False


@dataclass(frozen=True)
class MarketplaceOrderItem:
    """Item normalizado de um pedido externo com de-para explícito."""

    external_item_id: str
    product_id: Optional[str | int]
    quantity: Decimal
    unit_price: Decimal
    modifier_ids: Tuple[str | int, ...] = ()
    modifier_prices: Optional[Tuple[Decimal, ...]] = None
    notes: Optional[str] = None


@dataclass(frozen=True)
class MarketplaceOrderPayment:
    """Snapshot financeiro e de pagamento vindo do marketplace."""

    status: str  # "prepaid" | "collect_on_delivery"
    customer_total: Decimal
    method: str = "online"
    delivery_fee: Decimal = Decimal("0.00")
    service_fee: Decimal = Decimal("0.00")
    merchant_discount: Decimal = Decimal("0.00")
    marketplace_discount: Decimal = Decimal("0.00")
    merchant_payout_expected: Optional[Decimal] = None
    change_for: Optional[str] = None
    is_split_payment: bool = False
    payments_count: int = 1
    prepaid_platform_fee: Decimal = Decimal("0.00")
    platform_fee_type: Optional[str] = None
    platform_fee_liability: Optional[str] = None
    platform_prepaid_parts: Tuple[Decimal, ...] = ()
    methods: Tuple[dict[str, Any], ...] = ()

    def __post_init__(self) -> None:
        if self.status not in {"prepaid", "collect_on_delivery"}:
            raise OrderValidationError(f"Situação de pagamento inválida: {self.status!r}")
        if self.is_split_payment or self.payments_count > 1:
            raise OrderValidationError(
                "split_or_mixed_payment_not_supported: pagamento misto/dividido de marketplace ainda não tem representação no Caixa."
            )


@dataclass(frozen=True)
class MarketplaceOrderLogistics:
    """Modalidade e responsabilidade logística do pedido externo."""

    fulfillment: FulfillmentType
    delivered_by: str = "merchant"  # "marketplace" | "merchant" | "pickup"
    address: Optional[str] = None
    neighborhood: Optional[str] = None
    address_snapshot: Optional[DeliveryAddressInput] = None
    estimated_minutes: Optional[int] = None
    notes: Optional[str] = None

    def __post_init__(self) -> None:
        if self.fulfillment not in {FulfillmentType.DELIVERY, FulfillmentType.PICKUP}:
            raise OrderValidationError(
                "Pedidos externos suportam apenas modalidades DELIVERY ou PICKUP."
            )
        if self.fulfillment == FulfillmentType.PICKUP and self.delivered_by != "pickup":
            object.__setattr__(self, "delivered_by", "pickup")
        elif self.fulfillment == FulfillmentType.DELIVERY and self.delivered_by not in {"marketplace", "merchant"}:
            raise OrderValidationError(f"Responsável logístico inválido: {self.delivered_by!r}")


@dataclass(frozen=True)
class MarketplaceOrderIntake:
    """Envelope canônico de entrada de pedido externo para o PDV."""

    provider: str
    merchant_id: str
    external_order_id: str
    logistics: MarketplaceOrderLogistics
    items: Tuple[MarketplaceOrderItem, ...]
    payment: MarketplaceOrderPayment
    customer: Optional[CustomerInput] = None
    external_display_id: Optional[str] = None
    event_id: Optional[str] = None
    scheduled_for: datetime | None = None
    preparation_starts_at: datetime | None = None
    scheduled_window_ends_at: datetime | None = None
    await_manual_acceptance: bool = True
    onboarding_test: bool = False


@dataclass(frozen=True)
class MarketplaceIngressResult:
    """Resultado idempotente da ingestão de pedido externo."""

    order: OrderDTO
    created: bool
    deduplicated: bool
    provider: str
    external_order_id: str
    delivered_by: str


def _normalize_slug(value: str) -> str:
    return str(value or "").strip().lower()


def _require_reference_merchant(ref: ExternalOrderReference, merchant_id: str) -> None:
    expected = str(merchant_id).strip()
    if ref.merchant_id is not None:
        if str(ref.merchant_id).strip() != expected:
            raise UnauthorizedMarketplaceMerchantError("A referência externa não tem vínculo verificado com este merchant.")
        return
    metadata = ref.raw_payload if isinstance(ref.raw_payload, dict) else {}
    if str(metadata.get("merchant_id") or "").strip() != expected:
        raise UnauthorizedMarketplaceMerchantError("A referência externa não tem vínculo verificado com este merchant.")


def _resolve_order_channel(provider: str) -> OrderChannel:
    return _PROVIDER_TO_CHANNEL.get(_normalize_slug(provider), OrderChannel.API)


def _compact_external_metadata(
    intake: MarketplaceOrderIntake,
    *,
    payment_classification: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Extrai apenas metadados operacionais compactos (sem payload bruto ilimitado)."""
    provider_clean = _normalize_slug(intake.provider)
    caps = resolve_channel_capabilities(provider_clean, delivered_by=intake.logistics.delivered_by)
    return {
        "merchant_id": str(intake.merchant_id).strip(),
        "external_display_id": intake.external_display_id,
        "event_id": intake.event_id,
        "delivered_by": intake.logistics.delivered_by,
        "capabilities": caps.to_metadata(),
        **({"payment_classification": payment_classification} if payment_classification is not None else {}),
        **({"schedule": {
            "preparation_starts_at": intake.preparation_starts_at.isoformat(),
            "starts_at": intake.scheduled_for.isoformat() if intake.scheduled_for else None,
            "ends_at": intake.scheduled_window_ends_at.isoformat() if intake.scheduled_window_ends_at else None,
        }} if intake.preparation_starts_at else {}),
        "payment_status": intake.payment.status,
        "customer_total": float(to_money_decimal(intake.payment.customer_total)),
        "delivery_fee": float(to_money_decimal(intake.payment.delivery_fee)),
        "merchant_discount": float(to_money_decimal(intake.payment.merchant_discount)),
        "marketplace_discount": float(to_money_decimal(intake.payment.marketplace_discount)),
        "merchant_payout_expected": (
            float(to_money_decimal(intake.payment.merchant_payout_expected))
            if intake.payment.merchant_payout_expected is not None
            else None
        ),
        **({"platform_fee": {
            "type": intake.payment.platform_fee_type,
            "beneficiary": intake.provider,
            "liabilities": [{"name": intake.payment.platform_fee_liability, "percentage": 100}],
            "prepaid_parts": [float(value) for value in intake.payment.platform_prepaid_parts],
            "value": float(intake.payment.prepaid_platform_fee),
        }} if intake.payment.prepaid_platform_fee else {}),
        "external_sync": {
            "local_status": "pendente",
            "outbound_command": None,
            "external_status": "placed",
            "external_confirmed_at": None,
        },
    }


class MarketplaceIngressService:
    """Orquestrador único de entrada de pedidos de marketplaces no núcleo KÔMA."""

    @classmethod
    def validate_binding(
        cls,
        intake: MarketplaceOrderIntake,
        binding: Optional[MarketplaceMerchantBinding],
    ) -> MarketplaceMerchantBinding:
        if binding is None or not binding.active:
            raise UnauthorizedMarketplaceMerchantError(
                f"Vínculo inativo ou ausente para {intake.provider}:{intake.merchant_id}."
            )
        if _normalize_slug(binding.provider) != _normalize_slug(intake.provider):
            raise UnauthorizedMarketplaceMerchantError(
                "Provedor do vínculo não corresponde ao pedido recebido."
            )
        if str(binding.merchant_id).strip() != str(intake.merchant_id).strip():
            raise UnauthorizedMarketplaceMerchantError(
                "Merchant do pedido não autorizado para este restaurante."
            )
        if binding.restaurant_id <= 0:
            raise UnauthorizedMarketplaceMerchantError("restaurant_id inválido no vínculo.")
        return binding

    @classmethod
    def ingest_order(
        cls,
        db: Session,
        intake: MarketplaceOrderIntake,
        *,
        binding: Optional[MarketplaceMerchantBinding],
        commit: bool = False,
        broadcast: bool = False,
    ) -> MarketplaceIngressResult:
        """Ingere um pedido externo no núcleo operacional com idempotência estrita.

        Com ``commit=False``, o chamador delimita a transação. Se uma gravação
        falhar, ele deve encerrar essa transação antes de tentar novamente.
        """
        verified_binding = cls.validate_binding(intake, binding)
        if verified_binding.auto_accept:
            raise OrderValidationError(
                "marketplace_auto_accept_not_supported: mantenha aceite manual até a unificação de estoque, impressão e notificação."
            )
        provider_clean = _normalize_slug(intake.provider)
        if any((intake.scheduled_for, intake.preparation_starts_at, intake.scheduled_window_ends_at)):
            from ...services.ifood_schedule import IfoodScheduleWindow

            IfoodScheduleWindow.from_intake(
                provider_clean, intake.preparation_starts_at, intake.scheduled_for, intake.scheduled_window_ends_at,
            )
        external_order_id_clean = str(intake.external_order_id).strip()
        if not provider_clean or not external_order_id_clean:
            raise OrderValidationError("Identidade externa (provider e external_order_id) é obrigatória.")

        # 1. Idempotência prévia por (restaurante_id, provider, merchant_id, external_order_id)
        existing_ref = resolve_external_reference(
            db=db,
            restaurant_id=verified_binding.restaurant_id,
            provider=provider_clean,
            external_order_id=external_order_id_clean,
            merchant_id=verified_binding.merchant_id,
        )
        if existing_ref is not None:
            _require_reference_merchant(existing_ref, verified_binding.merchant_id)
            existing_order = OrderApplicationService.get_order(
                db=db,
                restaurant_id=verified_binding.restaurant_id,
                order_id=existing_ref.internal_order_id,
            )
            if existing_order is not None:
                meta = existing_ref.raw_payload if isinstance(existing_ref.raw_payload, dict) else {}
                return MarketplaceIngressResult(
                    order=existing_order,
                    created=False,
                    deduplicated=True,
                    provider=provider_clean,
                    external_order_id=external_order_id_clean,
                    delivered_by=str(meta.get("delivered_by") or intake.logistics.delivered_by),
                )

        # 2. De-para explícito obrigatório antes de tocar estoque ou comanda
        if not intake.items:
            raise OrderValidationError("Pedido externo sem itens.")

        cmd_items: list[OrderItemInput] = []
        for item in intake.items:
            if item.product_id is None or str(item.product_id).strip() == "":
                raise UnmappedMarketplaceItemError(
                    f"Item externo '{item.external_item_id}' sem de-para para produto local."
                )
            for mod_id in item.modifier_ids:
                if mod_id is None or str(mod_id).strip() == "":
                    raise UnmappedMarketplaceItemError(
                        f"Adicional do item externo '{item.external_item_id}' sem de-para para modificador local."
                    )
            if item.modifier_ids and item.modifier_prices is not None and len(item.modifier_prices) != len(item.modifier_ids):
                raise UnmappedMarketplaceItemError(
                    f"Adicionais do item externo '{item.external_item_id}' com preços incompatíveis."
                )
            cmd_items.append(
                OrderItemInput(
                    product_id=item.product_id,
                    quantity=item.quantity,
                    modifier_ids=item.modifier_ids,
                    notes=item.notes,
                    external_unit_price=to_money_decimal(item.unit_price),
                    external_modifier_prices=item.modifier_prices,
                )
            )

        # 3. Monta CreateOrderCommand preservando snapshot comercial e logística
        delivery_input: Optional[DeliveryInput] = None
        if intake.logistics.fulfillment == FulfillmentType.DELIVERY:
            fallback_address = (
                intake.logistics.address
                or ("Entrega operada pelo parceiro" if intake.logistics.delivered_by == "marketplace" else None)
            )
            delivery_input = DeliveryInput(
                address=fallback_address,
                neighborhood=intake.logistics.neighborhood,
                fee=to_money_decimal(intake.payment.delivery_fee),
                estimated_minutes=intake.logistics.estimated_minutes,
                notes=intake.logistics.notes,
                address_snapshot=intake.logistics.address_snapshot,
            )

        external_pricing = ExternalPricingSnapshot(
            delivery_fee=to_money_decimal(intake.payment.delivery_fee),
            service_fee=to_money_decimal(intake.payment.service_fee),
            prepaid_platform_fee=intake.payment.prepaid_platform_fee,
            merchant_discount=to_money_decimal(intake.payment.merchant_discount),
            marketplace_discount=to_money_decimal(intake.payment.marketplace_discount),
            customer_total=to_money_decimal(intake.payment.customer_total),
            merchant_payout_expected=(
                to_money_decimal(intake.payment.merchant_payout_expected)
                if intake.payment.merchant_payout_expected is not None
                else None
            ),
            prepaid=(intake.payment.status == "prepaid"),
            delivered_by=intake.logistics.delivered_by,
        )

        cmd = CreateOrderCommand(
            restaurant_id=verified_binding.restaurant_id,
            channel=_resolve_order_channel(provider_clean),
            fulfillment=intake.logistics.fulfillment,
            items=tuple(cmd_items),
            customer=intake.customer,
            delivery=delivery_input,
            payment_method=intake.payment.method,
            change_for=intake.payment.change_for,
            idempotency_key=f"ext:{provider_clean}:{verified_binding.merchant_id}:{external_order_id_clean}",
            external_reference=ExternalOrderRefVO(
                provider=provider_clean,
                external_order_id=external_order_id_clean,
            ),
            external_pricing=external_pricing,
            await_manual_acceptance=True,
            onboarding_test=intake.onboarding_test,
        )

        # 4. Executa criação + referência externa na mesma transação
        payment_classification: Optional[dict[str, Any]] = None
        if provider_clean == "ifood" or intake.payment.methods:
            from ...services.ifood_channel_settings import classify_ifood_payment_for_display

            raw_methods = list(intake.payment.methods) if intake.payment.methods else [
                {
                    "type": "ONLINE" if intake.payment.status == "prepaid" else "OFFLINE",
                    "method": intake.payment.method,
                    "brand": "",
                    "value": float(to_money_decimal(intake.payment.customer_total)),
                }
            ]
            payment_classification = classify_ifood_payment_for_display(
                db,
                restaurant_id=verified_binding.restaurant_id,
                methods=raw_methods,
            )

        try:
            with db.begin_nested() if commit else nullcontext():
                order_dto = OrderApplicationService.create_order(db=db, cmd=cmd, commit=False)
                record_external_reference(
                    db=db,
                    restaurant_id=verified_binding.restaurant_id,
                    provider=provider_clean,
                    merchant_id=verified_binding.merchant_id,
                    external_order_id=external_order_id_clean,
                    internal_order_id=str(order_dto.order_id),
                    raw_payload=_compact_external_metadata(
                        intake,
                        payment_classification=payment_classification,
                    ),
                )
                if broadcast and not intake.onboarding_test:
                    from ...websocket_manager import manager
                    manager.queue_committed_broadcast(db, {"event": "tables_updated"}, verified_binding.restaurant_id)
        except IntegrityError:
            if not commit:
                raise
            db.rollback()
            existing_ref = resolve_external_reference(
                db=db,
                restaurant_id=verified_binding.restaurant_id,
                provider=provider_clean,
                external_order_id=external_order_id_clean,
                merchant_id=verified_binding.merchant_id,
            )
            if existing_ref is not None:
                _require_reference_merchant(existing_ref, verified_binding.merchant_id)
                existing_order = OrderApplicationService.get_order(
                    db=db,
                    restaurant_id=verified_binding.restaurant_id,
                    order_id=existing_ref.internal_order_id,
                )
                if existing_order is not None:
                    return MarketplaceIngressResult(
                        order=existing_order,
                        created=False,
                        deduplicated=True,
                        provider=provider_clean,
                        external_order_id=external_order_id_clean,
                        delivered_by=intake.logistics.delivered_by,
                    )
            raise

        if commit:
            db.commit()

        return MarketplaceIngressResult(
            order=order_dto,
            created=True,
            deduplicated=False,
            provider=provider_clean,
            external_order_id=external_order_id_clean,
            delivered_by=intake.logistics.delivered_by,
        )

    @classmethod
    def apply_external_status(
        cls,
        db: Session,
        *,
        provider: str,
        merchant_id: str,
        external_order_id: str,
        target_status: OrderStatus,
        binding: Optional[MarketplaceMerchantBinding],
        reason: Optional[str] = None,
        commit: bool = False,
    ) -> dict[str, Any]:
        """Aplica evento externo de status com proteção contra eventos atrasados ou terminais."""
        if binding is None or not binding.active:
            raise UnauthorizedMarketplaceMerchantError("Vínculo inativo ou ausente.")
        if _normalize_slug(binding.provider) != _normalize_slug(provider) or str(binding.merchant_id).strip() != str(merchant_id).strip():
            raise UnauthorizedMarketplaceMerchantError("Merchant não autorizado para este restaurante.")

        ref = resolve_external_reference(
            db=db,
            restaurant_id=binding.restaurant_id,
            provider=_normalize_slug(provider),
            external_order_id=str(external_order_id).strip(),
            merchant_id=merchant_id,
        )
        if ref is None:
            return {"applied": False, "reason": "reference_not_found"}
        _require_reference_merchant(ref, merchant_id)

        _, comanda = OrderApplicationService._resolve_lancamento_and_comanda(
            db, binding.restaurant_id, ref.internal_order_id
        )
        if comanda is None:
            return {"applied": False, "reason": "order_not_found"}

        current = normalize_to_order_status(comanda.delivery_status)
        if current in {OrderStatus.COMPLETED, OrderStatus.REJECTED, OrderStatus.CANCELLED}:
            return {"applied": False, "reason": "already_terminal", "current_status": current.value}

        if target_status == current:
            return {"applied": False, "reason": "idempotent_noop", "current_status": current.value}

        # Eventos atrasados que tentam regredir o fluxo local não podem desfazer avanço operacional
        allowed = OrderStateMachine.get_allowed_targets(current, normalize_to_fulfillment(comanda.tipo))
        if target_status not in allowed and target_status != OrderStatus.CANCELLED:
            return {"applied": False, "reason": "stale_or_invalid_transition", "current_status": current.value}

        origin_key = "order_outbox_external_origin"
        previous_origin = db.info.get(origin_key)
        db.info[origin_key] = _normalize_slug(provider)
        try:
            result = OrderLifecycleCoordinator.transition_check_status(
                db,
                restaurant_id=binding.restaurant_id,
                comanda_id=comanda.id,
                locked_comanda=comanda,
                target_status=target_status,
                reason=reason or f"Atualização externa ({provider})",
                commit=False,
            )
        finally:
            if previous_origin is None:
                db.info.pop(origin_key, None)
            else:
                db.info[origin_key] = previous_origin
        if commit:
            db.commit()
        return {"applied": result.changed, "current_status": result.target_status.value}
