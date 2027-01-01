"""Serviço de aplicação canônico de Pedidos do Kôma (OrderApplicationService).

Orquestra a recepção de comandos de qualquer canal, execução das validações puras,
cálculo monetário, persistência transacional atômica e emissão de eventos de domínio.
Garante a separação conceitual canônica entre Comanda (Conta) e Order/Lancamento (Pedido).
"""

from __future__ import annotations

import datetime
from dataclasses import replace
from decimal import Decimal
import logging
from typing import Any, Optional, Sequence
import uuid
from sqlalchemy import func, literal, or_, select, union_all
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

from ...domain.orders.events import (
    OrderAccepted,
    OrderCancelled,
    OrderCompleted,
    OrderCreated,
    OrderDispatched,
    OrderDomainEvent,
    OrderPreparing,
    OrderReady,
    OrderRejected,
)
from ...services.outbox import enqueue_outbox_event_in_session
from ...domain.orders.errors import CheckoutTotalChangedError, IdempotencyConflictError, OrderValidationError
from ...domain.orders.pricing import OrderPricingService, OrderQuote, to_money_decimal
from ...domain.orders.state_machine import OrderStateMachine
from ...domain.orders.types import (
    FulfillmentType,
    OrderChannel,
    OrderStatus,
    format_order_family_id,
    normalize_to_fulfillment,
    normalize_to_order_status,
    sequence_to_letters,
    to_legacy_delivery_status,
    to_legacy_fulfillment,
    to_legacy_order_status,
    uses_table_order_family,
)
from ...domain.orders.validation import OrderValidationService
from ...models import (
    Cliente,
    Comanda,
    ConfiguracaoRestaurante,
    Cupom,
    HistoricoFidelidade,
    Item,
    ItemModificador,
    Lancamento,
    Pagamento,
    Produto,
    Restaurante,
    Usuario,
)
from ...delivery_address_snapshot import persist_delivery_address_snapshot
from ...services.atendimentos import ensure_launch_identity
from ...services.clientes import (
    cadastrar_ou_atualizar_cliente,
    normalizar_telefone_cliente,
)
from ...services.inventory import consumir_estoque_dos_itens, estornar_estoque_dos_itens
from ...services.order_numbers import gerar_novo_numero_pedido_atomico
from ...services.plan_entitlements import (
    ENTITLEMENT_COUPONS,
    ENTITLEMENT_LOYALTY,
    has_plan_entitlement,
)
from ...services.delivery_fee_policy import (
    normalize_distance_fee_config,
    resolve_neighborhood_area,
    resolve_distance_delivery_fee,
    validate_delivery_fee,
)
from .checkout_review import (
    CheckoutReviewChanged, assert_review_amounts, check_review_lines, promotion_review,
)
from .commands import (
    AcceptOrderCommand,
    CancelOrderCommand,
    CompleteOrderCommand,
    CreateOrderCommand,
    DeliveryAddressInput,
    DispatchOrderCommand,
    MarkOrderReadyCommand,
    RejectOrderCommand,
)
from .dto import CustomerDTO, DeliveryDTO, OrderDTO, OrderItemDTO, OrderModifierDTO
from .validation_loader import ValidationDataLoader

ELIGIBLE_ONLINE_ORDER_ROLES = ["admin", "gerente", "caixa", "garcom", "atendente"]


def _validated_configured_delivery_fee(value: object) -> Decimal:
    try:
        return validate_delivery_fee(value)
    except ValueError as exc:
        raise OrderValidationError(str(exc)) from exc


def _apply_external_pricing_to_validated(
    validated_input: Any,
    cmd_items: Sequence[Any],
) -> Any:
    """Sobrescreve preços de itens/modificadores com o snapshot fechado do marketplace."""
    updated_items = []
    for v_item, cmd_item in zip(validated_input.items, cmd_items):
        if cmd_item.quantity != cmd_item.quantity.to_integral_value():
            raise OrderValidationError("Quantidade fracionária ainda não é suportada em pedidos externos.")
        if cmd_item.external_unit_price is None:
            raise OrderValidationError("O preço unitário do canal externo é obrigatório.")
        modifier_prices = cmd_item.external_modifier_prices or ()
        if len(modifier_prices) != len(v_item.modifiers):
            raise OrderValidationError("Cada modificador exige um preço explícito do canal externo.")
        new_modifiers = tuple(
            replace(mod, price=to_money_decimal(ext_price), group_type="opcional")
            for mod, ext_price in zip(v_item.modifiers, modifier_prices)
        )
        updated_items.append(
            replace(v_item, base_price=to_money_decimal(cmd_item.external_unit_price), modifiers=new_modifiers)
        )
    return replace(validated_input, items=tuple(updated_items))

_CHANNEL_TO_ORIGEM = {
    OrderChannel.WEB_CARDAPIO: "cardapio",
    OrderChannel.WAITER: "garcom",
    OrderChannel.POS: "caixa",
    OrderChannel.KIOSK: "cardapio",
    OrderChannel.QR_MESA: "cardapio",
    OrderChannel.IFOOD: "cardapio",
    OrderChannel.NINE_NINE_FOOD: "cardapio",
    OrderChannel.KEETA: "cardapio",
    OrderChannel.WHATSAPP: "cardapio",
    OrderChannel.API: "cardapio",
}


def _parse_troco_para_float(val: Any) -> float | None:
    """Converte valores como 'R$ 50,00', '50.00' ou 50 para float suportado pelo banco."""
    if val is None:
        return None
    if isinstance(val, (int, float, Decimal)):
        return float(val)
    raw = str(val).replace("R$", "").replace(" ", "").strip()
    # Numeric API values arrive as strings such as "50.0". Only remove
    # thousands separators when a Brazilian decimal comma is present.
    if "," in raw:
        raw = raw.replace(".", "").replace(",", ".")
    try:
        return float(raw)
    except ValueError:
        return None


def _emit_chat_status_event(db: Session, restaurant_id: int, comanda_id: str, status: str | None) -> None:
    if not status:
        return
    from ...services.order_chat_service import post_system_order_event
    post_system_order_event(db, restaurant_id, comanda_id, status)


class OrderApplicationService:
    """Orquestrador canônico da aplicação para pedidos."""

    @classmethod
    def _event_identity_kwargs(
        cls,
        db: Session,
        lancamento: Lancamento | None,
        comanda: Comanda,
        *,
        display_number: str | None = None,
    ) -> dict:
        """Monta os campos canônicos de identidade para eventos de domínio.

        Retorna um dict com: order_id, check_id, display_number, check_number.
        """
        order_id = lancamento.id if lancamento else comanda.id
        check_id = comanda.id
        check_number = comanda.numero_pedido if comanda.numero_pedido else None
        if display_number is None and lancamento and db is not None:
            try:
                _, display_number = cls._resolve_order_identity(db, lancamento, comanda)
            except Exception:
                pass
        if display_number is None and check_number:
            display_number = (
                format_order_family_id(check_number, 1)
                if cls._uses_table_order_family(comanda)
                else str(check_number)
            )
        return {
            "order_id": order_id,
            "check_id": check_id,
            "display_number": display_number,
            "check_number": check_number,
        }

    @classmethod
    def resolve_server_delivery_fee(
        cls,
        db: Session,
        restaurante_id: int,
        fulfillment: FulfillmentType,
        items_subtotal: Decimal,
        neighborhood: Optional[str] = None,
        delivery_address: DeliveryAddressInput | None = None,
    ) -> Decimal:
        """Calcula de forma autoritativa no servidor a taxa de entrega.

        Regras canônicas:
        1. Se não é delivery (ex: pickup/salão/balcão) -> taxa 0.00.
        2. Carregar configuração do restaurante: se ausente ou tipo inválido -> OrderValidationError.
        3. Modo bairro valida cobertura pelo bairro cadastrado.
        4. Modo distância calcula localmente por Haversine quando há coordenadas confiáveis;
           sem coordenadas usa a taxa mínima configurada como fallback.
        5. Validar cobertura ANTES de calcular frete grátis.
        6. O valor enviado pelo cliente nunca é autoridade para a taxa final.
        """
        if fulfillment != FulfillmentType.DELIVERY:
            return Decimal("0.00")

        db_info = getattr(db, "info", None)
        cached_order_configs = db_info.get("_koma_order_config_by_rid") if isinstance(db_info, dict) else None
        cached_configs = db_info.get("_koma_config_by_rid") if isinstance(db_info, dict) else None
        if isinstance(cached_order_configs, dict) and restaurante_id in cached_order_configs:
            config = cached_order_configs[restaurante_id]
        elif isinstance(cached_configs, dict) and restaurante_id in cached_configs:
            config = cached_configs[restaurante_id]
        else:
            config = (
                db.query(ConfiguracaoRestaurante)
                .filter(ConfiguracaoRestaurante.restaurante_id == restaurante_id)
                .first()
            )
        if config is None:
            raise OrderValidationError(
                "Configurações do restaurante não foram encontradas para calcular a entrega."
            )

        tipo_taxa = getattr(config, "tipo_taxa_entrega", None)
        if tipo_taxa not in ("fixa", "bairro", "distancia"):
            raise OrderValidationError(f"Tipo de taxa de entrega '{tipo_taxa}' inválido ou não suportado.")

        matched_bairro_taxa: Decimal | None = None
        distance_fee: Decimal | None = None

        area_id = delivery_address.area_id if delivery_address else None
        if area_id and tipo_taxa != "bairro":
            raise OrderValidationError("A taxa mudou. Confira a entrega novamente.")
        if tipo_taxa == "bairro":
            try:
                area = resolve_neighborhood_area(
                    restaurante_id, config.tabela_taxas_bairros or [], neighborhood or "",
                    city=delivery_address.city if delivery_address else "",
                    state=delivery_address.state if delivery_address else "",
                    area_id=area_id,
                )
            except ValueError as exc:
                raise OrderValidationError(str(exc)) from exc
            if area is not None:
                matched_bairro_taxa = _validated_configured_delivery_fee(area["taxa"])

            if matched_bairro_taxa is None:
                fallback_fee = getattr(config, "taxa_entrega_fixa", None)
                matched_bairro_taxa = (
                    _validated_configured_delivery_fee(fallback_fee)
                    if fallback_fee is not None
                    else Decimal("0.00")
                )

        if tipo_taxa == "distancia":
            try:
                normalize_distance_fee_config(config.tabela_taxas_km or [])
                restaurante = getattr(config, "restaurante", None)
                if restaurante is None:
                    restaurante = (
                        db.query(Restaurante)
                        .filter(Restaurante.id == restaurante_id)
                        .first()
                    )
                origin_latitude = getattr(restaurante, "latitude", None) if restaurante else None
                origin_longitude = getattr(restaurante, "longitude", None) if restaurante else None
                destination_latitude = (
                    delivery_address.latitude if delivery_address is not None else None
                )
                destination_longitude = (
                    delivery_address.longitude if delivery_address is not None else None
                )
                distance_fee, _distance_km = resolve_distance_delivery_fee(
                    config.tabela_taxas_km or [],
                    origin_latitude=origin_latitude,
                    origin_longitude=origin_longitude,
                    destination_latitude=destination_latitude,
                    destination_longitude=destination_longitude,
                )
            except ValueError as exc:
                raise OrderValidationError(str(exc)) from exc

        # 4. Validar cobertura ANTES de aplicar frete grátis por valor de subtotal
        if config.frete_gratis_valor and float(config.frete_gratis_valor) > 0:
            if items_subtotal >= to_money_decimal(config.frete_gratis_valor):
                return Decimal("0.00")

        # 5. Modo taxa fixa
        if tipo_taxa == "fixa":
            if config.taxa_entrega_fixa is None:
                raise OrderValidationError("Taxa de entrega fixa não configurada no estabelecimento.")
            return _validated_configured_delivery_fee(config.taxa_entrega_fixa)

        if tipo_taxa == "bairro":
            return matched_bairro_taxa if matched_bairro_taxa is not None else Decimal("0.00")

        if tipo_taxa == "distancia":
            return distance_fee if distance_fee is not None else Decimal("0.00")

        raise OrderValidationError("A política de entrega configurada é inválida.")

    @classmethod
    def _validate_service_idempotent_replay(
        cls,
        comanda: Comanda,
        cmd: CreateOrderCommand,
    ) -> None:
        """Valida que o replay idempotente corresponde à mesma intenção do pedido."""
        if comanda.idempotency_fingerprint is not None:
            if (
                cmd.idempotency_fingerprint is None
                or comanda.idempotency_fingerprint_version != cmd.idempotency_fingerprint_version
                or comanda.idempotency_fingerprint != cmd.idempotency_fingerprint
            ):
                raise IdempotencyConflictError("A chave idempotente já foi usada com outro conteúdo de pedido.")
            return

        expected_tipo = (
            "Delivery"
            if cmd.fulfillment == FulfillmentType.DELIVERY
            else ("Retirada" if cmd.fulfillment == FulfillmentType.PICKUP else "Consumo no Local")
        )
        if comanda.tipo and comanda.tipo != expected_tipo:
            raise IdempotencyConflictError("A chave idempotente já foi usada com outro conteúdo de pedido.")

        cmd_items_sig = sorted(
            f"{item.product_id}:{item.notes or ''}"
            for item in cmd.items
            for _ in range(int(item.quantity))
        )
        stored_items_sig = sorted(
            f"{item.produto_id}:{item.observacao or ''}"
            for item in comanda.itens
            if item.status != "cancelado"
        )
        if stored_items_sig and cmd_items_sig != stored_items_sig:
            raise IdempotencyConflictError("A chave idempotente já foi usada com outro conteúdo de pedido.")

    @classmethod
    def create_order(
        cls,
        db: Session,
        cmd: CreateOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Cria e persiste um pedido canônico (Order / Lançamento) dentro da Comanda."""
        db_info = getattr(db, "info", None)
        # 1. Idempotência / Replay por Chave Idempotente
        if cmd.idempotency_key:
            checked_comanda_idem = (
                db_info.get("_koma_checked_comanda_idem")
                if isinstance(db_info, dict)
                else None
            )
            if checked_comanda_idem == (cmd.restaurant_id, cmd.idempotency_key):
                existing_lancamento = (
                    db.query(Lancamento)
                    .filter(
                        Lancamento.restaurante_id == cmd.restaurant_id,
                        Lancamento.idempotency_key == cmd.idempotency_key,
                    )
                    .first()
                )
                if existing_lancamento is not None:
                    comanda = (
                        db.query(Comanda)
                        .filter(
                            Comanda.restaurante_id == cmd.restaurant_id,
                            Comanda.id == existing_lancamento.comanda_id,
                        )
                        .first()
                    )
                    if comanda:
                        cls._validate_service_idempotent_replay(comanda, cmd)
                        return cls._to_order_dto(db=db, comanda=comanda, lancamento=existing_lancamento)
            else:
                idem_hit = db.execute(
                    union_all(
                        select(
                            literal("l").label("kind"),
                            Lancamento.id.label("id"),
                            Lancamento.comanda_id.label("comanda_id"),
                        ).where(
                            Lancamento.restaurante_id == cmd.restaurant_id,
                            Lancamento.idempotency_key == cmd.idempotency_key,
                        ),
                        select(
                            literal("c").label("kind"),
                            Comanda.id.label("id"),
                            Comanda.id.label("comanda_id"),
                        ).where(
                            Comanda.restaurante_id == cmd.restaurant_id,
                            Comanda.idempotency_key == cmd.idempotency_key,
                        ),
                    ).limit(1)
                ).first()
                if idem_hit is not None:
                    if idem_hit.kind == "l":
                        existing_lancamento = (
                            db.query(Lancamento)
                            .filter(
                                Lancamento.restaurante_id == cmd.restaurant_id,
                                Lancamento.id == idem_hit.id,
                            )
                            .first()
                        )
                        comanda = (
                            db.query(Comanda)
                            .filter(
                                Comanda.restaurante_id == cmd.restaurant_id,
                                Comanda.id == idem_hit.comanda_id,
                            )
                            .first()
                        )
                        if existing_lancamento is not None and comanda is not None:
                            cls._validate_service_idempotent_replay(comanda, cmd)
                            return cls._to_order_dto(db=db, comanda=comanda, lancamento=existing_lancamento)
                    else:
                        existing_comanda = (
                            db.query(Comanda)
                            .filter(
                                Comanda.restaurante_id == cmd.restaurant_id,
                                Comanda.id == idem_hit.id,
                            )
                            .first()
                        )
                        if existing_comanda is not None:
                            cls._validate_service_idempotent_replay(existing_comanda, cmd)
                            lanc = (
                                db.query(Lancamento)
                                .filter(Lancamento.comanda_id == existing_comanda.id)
                                .order_by(Lancamento.timestamp.asc())
                                .first()
                            )
                            return cls._to_order_dto(db=db, comanda=existing_comanda, lancamento=lanc)

        from ...services.direct_pix_billing import new_sales_allowed
        if not new_sales_allowed(db, cmd.restaurant_id):
            raise OrderValidationError('Novas vendas indisponíveis: verifique a assinatura KÔMA em Meu Plano. Faturas e histórico continuam acessíveis.')

        from ...services.restaurant_provisioning import (
            _is_base_provisional_preparation,
            is_provisional_preparation,
            is_superadmin_operational_qa_active,
        )
        if not bool(cmd.onboarding_test) and is_provisional_preparation(db, cmd.restaurant_id):
            raise OrderValidationError("Restaurante em fase de preparação. Operação comercial não liberada.")

        qa_window_active = (
            is_superadmin_operational_qa_active(db, cmd.restaurant_id)
            if _is_base_provisional_preparation(db, cmd.restaurant_id)
            else False
        )
        is_qa_order = bool(cmd.onboarding_test) or qa_window_active

        wants_cashback = bool(cmd.usar_cashback) or cmd.cashback_discount > Decimal("0.00")
        needed_entitlements = []
        if cmd.coupon_code:
            needed_entitlements.append(ENTITLEMENT_COUPONS)
        if wants_cashback:
            needed_entitlements.append(ENTITLEMENT_LOYALTY)
        if needed_entitlements:
            from ...services.plan_entitlements import resolve_plan_entitlements
            snap = (
                db_info.get("_koma_restaurant_snapshot_by_rid", {}).get(cmd.restaurant_id)
                if isinstance(db_info, dict)
                else None
            )
            stored_plan = snap.get("plano") if isinstance(snap, dict) else None
            resolved_entitlements = resolve_plan_entitlements(
                db,
                cmd.restaurant_id,
                stored_plan=stored_plan,
                entitlements=needed_entitlements,
            )
            if cmd.coupon_code and not resolved_entitlements.get(ENTITLEMENT_COUPONS, False):
                raise OrderValidationError("Cupom não disponível no plano atual.")
            if wants_cashback and not resolved_entitlements.get(ENTITLEMENT_LOYALTY, False):
                raise OrderValidationError("Cashback não disponível no plano atual.")

        # 2. Validação Pura e Contexto
        delivery_address_snapshot = cmd.delivery.address_snapshot if cmd.delivery else None
        delivery_addr = (
            delivery_address_snapshot.to_legacy_address()
            if delivery_address_snapshot is not None
            else (cmd.delivery.address if cmd.delivery else None)
        )
        delivery_neighborhood = (
            delivery_address_snapshot.neighborhood
            if delivery_address_snapshot is not None
            else (cmd.delivery.neighborhood if cmd.delivery else None)
        )
        clean_phone = (
            normalizar_telefone_cliente(cmd.customer.phone)
            if cmd.customer and cmd.customer.phone
            else None
        )

        if cmd.check_id:
            existing_comanda_for_validation = (
                db.query(Comanda)
                .filter(
                    Comanda.restaurante_id == cmd.restaurant_id,
                    Comanda.id == str(cmd.check_id),
                )
                .first()
            )
            if existing_comanda_for_validation is not None:
                if not delivery_addr and existing_comanda_for_validation.delivery_endereco:
                    delivery_addr = existing_comanda_for_validation.delivery_endereco
                if not delivery_neighborhood and existing_comanda_for_validation.delivery_bairro:
                    delivery_neighborhood = existing_comanda_for_validation.delivery_bairro
                if not clean_phone and existing_comanda_for_validation.delivery_telefone:
                    clean_phone = normalizar_telefone_cliente(existing_comanda_for_validation.delivery_telefone)

        itens_solicitados = [
            {
                "produto_id": item.product_id,
                "quantidade": item.quantity,
                "modificador_ids": item.modifier_ids,
                "observacao": item.notes,
            }
            for item in cmd.items
        ]

        val_context = ValidationDataLoader.build_validation_context(
            db=db,
            restaurante_id=cmd.restaurant_id,
            fulfillment=cmd.fulfillment,
            itens_solicitados=itens_solicitados,
            delivery_address=delivery_addr,
            delivery_phone=clean_phone,
            cupom_codigo=None if is_qa_order else cmd.coupon_code,
            cliente_telefone=None if is_qa_order else clean_phone,
            cliente_id=None if is_qa_order else (str(cmd.customer.customer_id) if cmd.customer and cmd.customer.customer_id else None),
            usar_cashback=False if is_qa_order else (cmd.usar_cashback or cmd.cashback_discount > Decimal("0.00")),
            include_checkout_revision=cmd.checkout_review is not None,
        )

        # O mínimo depende do preço efetivo da oferta, que pode ser maior ou
        # menor que a soma avulsa. Validar componentes agora e o mínimo depois.
        if cmd.external_pricing is not None:
            from ...domain.orders.channel_capabilities import resolve_channel_capabilities

            caps = resolve_channel_capabilities(
                cmd.external_reference.provider if cmd.external_reference else cmd.channel,
                delivered_by=cmd.external_pricing.delivered_by,
            )
            if not caps.requires_customer_phone_for_delivery:
                val_context = replace(val_context, require_delivery_phone=False)
            if (
                cmd.channel == OrderChannel.IFOOD
                and cmd.external_reference is not None
                and cmd.external_reference.provider.strip().lower() == "ifood"
            ):
                # A verified iFood order is not a sale from the KÔMA storefront.
                # Switching the local menu must not strand an already-sold
                # external item. Active product/modifier, tenant, de-para and
                # selection/group validations remain unchanged.
                val_context = replace(val_context, active_cardapio_id=None, additional_cardapio_ids=())

        validated_input = OrderValidationService.validate(
            replace(val_context, minimum_delivery_subtotal=Decimal("0.00"))
            if (cmd.promotion_id or cmd.external_pricing is not None) else val_context
        )
        review = cmd.checkout_review
        affected = []
        if review is not None:
            if len(review.linhas) != len(validated_input.items) or bool(review.promocao) != bool(cmd.promotion_id):
                raise CheckoutReviewChanged("composicao")
            affected = check_review_lines(review, validated_input, val_context)
            if not is_qa_order and cmd.coupon_code and (
                validated_input.coupon is None or not validated_input.coupon.is_eligible
            ):
                raise CheckoutReviewChanged("cupom")

        if cmd.external_pricing is not None:
            validated_input = _apply_external_pricing_to_validated(validated_input, cmd.items)
        # O servidor impede venda avulsa mesmo via payload manual ou outro canal.
        exclusive_ids = {
            str(pid)
            for pid, vp in val_context.catalog_products.items()
            if vp.is_promotion_exclusive
        }
        if exclusive_ids and not cmd.promotion_id:
            if review is not None:
                raise CheckoutReviewChanged("promocao")
            raise OrderValidationError("Este item está disponível somente dentro de uma promoção.")
        if cmd.promotion_item_indices is not None and not cmd.promotion_id:
            raise OrderValidationError("Composição de promoção sem promoção selecionada.")
        if cmd.promotion_id:
            # A composição canônica já validou estoque lógico, tenant e modificadores.
            from ...models import ConfiguracaoRestaurante
            from ...promotions import apply_promotion_to_validated, validate_exclusive_promotion_parts
            cached_order_configs = db_info.get("_koma_order_config_by_rid") if isinstance(db_info, dict) else None
            cached_configs = db_info.get("_koma_config_by_rid") if isinstance(db_info, dict) else None
            if isinstance(cached_order_configs, dict) and cmd.restaurant_id in cached_order_configs:
                promotion_config = cached_order_configs[cmd.restaurant_id]
            elif isinstance(cached_configs, dict) and cmd.restaurant_id in cached_configs:
                promotion_config = cached_configs[cmd.restaurant_id]
            else:
                promotion_config = db.query(ConfiguracaoRestaurante).filter(
                    ConfiguracaoRestaurante.restaurante_id == cmd.restaurant_id,
                ).first()
            promotion = next((entry for entry in (promotion_config.promocoes or [])
                              if entry.get("id") == cmd.promotion_id), None) if promotion_config else None
            if promotion is None:
                if review is not None:
                    raise CheckoutReviewChanged("promocao")
                raise OrderValidationError("Promoção inexistente neste restaurante.")
            if cmd.coupon_code or cmd.usar_cashback or cmd.cashback_discount > Decimal("0.00"):
                raise OrderValidationError("Não é possível combinar promoção com cupom ou cashback.")
            try:
                if review is not None and review.promocao != promotion_review(cmd.restaurant_id, promotion):
                    raise CheckoutReviewChanged("promocao")
                validate_exclusive_promotion_parts(
                    exclusive_ids, promotion, validated_input, item_indices=cmd.promotion_item_indices,
                )
                validated_input = apply_promotion_to_validated(
                    validated_input, promotion, exclusive_ids=exclusive_ids,
                    expected_price=cmd.expected_promotion_price,
                    item_indices=cmd.promotion_item_indices,
                )
            except (OrderValidationError, KeyError, TypeError, ValueError) as err:
                if review is not None:
                    raise CheckoutReviewChanged("promocao") from err
                raise

        # 3. Cotação Financeira Pura
        from ...domain.orders.pricing import ModifierPricingInput as _ModifierPricingInput, resolve_modifiers_pricing
        subtotal_base = sum(
            (
                it.base_price
                + resolve_modifiers_pricing(
                    tuple(
                        _ModifierPricingInput(
                            id=m.id,
                            name=m.nome if hasattr(m, "nome") else m.name,
                            price=m.price,
                            group_id=getattr(m, "group_id", None),
                            group_type=getattr(m, "group_type", "opcional"),
                            meio_a_meio_pricing_rule=getattr(m, "meio_a_meio_pricing_rule", "maior_preco"),
                        )
                        for m in it.modifiers
                    )
                )[0]
            )
            * it.quantity
            for it in validated_input.items
        )
        if cmd.promotion_id:
            minimum = to_money_decimal(val_context.minimum_delivery_subtotal)
            applies = cmd.fulfillment == FulfillmentType.DELIVERY or (
                cmd.fulfillment == FulfillmentType.PICKUP and val_context.enforce_minimum_for_pickup
            )
            if applies and subtotal_base < minimum:
                raise OrderValidationError("O valor promocional ficou abaixo do pedido mínimo.")
        if cmd.external_pricing is not None:
            authoritative_delivery_fee = to_money_decimal(cmd.external_pricing.delivery_fee)
        else:
            authoritative_delivery_fee = cls.resolve_server_delivery_fee(
                db=db,
                restaurante_id=cmd.restaurant_id,
                fulfillment=cmd.fulfillment,
                items_subtotal=subtotal_base,
                neighborhood=delivery_neighborhood,
                # O cálculo por distância depende das coordenadas do snapshot.
                # ``delivery_addr`` é apenas a representação textual legada e não
                # pode substituir o value object estruturado nesta fronteira.
                delivery_address=delivery_address_snapshot,
            )

        pricing_context = validated_input.to_pricing_context(
            delivery_fee=authoritative_delivery_fee,
            service_tax_rate=Decimal("0.00"),
        )
        quote = OrderPricingService.calculate_quote(pricing_context)
        if review is not None:
            # Persist the same materialized quote that passed review. No price
            # reload is permitted after this point (including during a catalog edit).
            assert_review_amounts(review, quote, affected)

        # 4. Operador / Garçom para FKs
        garcom_id = cmd.operator_user_id
        if not garcom_id:
            garcom = (
                db.query(Usuario)
                .filter(
                    Usuario.restaurante_id == cmd.restaurant_id,
                    Usuario.status == "ativo",
                    or_(
                        Usuario.role.in_(ELIGIBLE_ONLINE_ORDER_ROLES),
                        Usuario.cargo.in_(ELIGIBLE_ONLINE_ORDER_ROLES),
                    ),
                )
                .first()
            )
            if garcom:
                garcom_id = garcom.id

        # 5. Cadastro / Atualização do Cliente (Preserva regra de segurança e isola pedidos QA)
        cliente = None
        if not is_qa_order and cmd.customer and cmd.customer.customer_id:
            cliente = (
                db.query(Cliente)
                .filter(
                    Cliente.restaurante_id == cmd.restaurant_id,
                    Cliente.id == cmd.customer.customer_id,
                )
                .first()
            )
            if cliente is not None:
                cliente = cadastrar_ou_atualizar_cliente(
                    db,
                    restaurante_id=cmd.restaurant_id,
                    telefone=cliente.telefone,
                    nome=cliente.nome,
                    endereco=delivery_addr,
                )
        elif not is_qa_order and cmd.channel != OrderChannel.WEB_CARDAPIO and cmd.customer and cmd.customer.name and len(cmd.customer.name.strip()) >= 2 and clean_phone:
            cliente = cadastrar_ou_atualizar_cliente(
                db,
                restaurante_id=cmd.restaurant_id,
                telefone=clean_phone,
                nome=cmd.customer.name,
                endereco=delivery_addr,
                apenas_telefone_informado=True,
            )

        # 6. Resolução da Comanda
        if cmd.fulfillment == FulfillmentType.DELIVERY and cmd.table_id is not None:
            raise OrderValidationError("Pedidos de delivery não podem ser vinculados a uma mesa.")

        comanda = None
        if cmd.check_id:
            comanda = (
                db.query(Comanda)
                .filter(
                    Comanda.restaurante_id == cmd.restaurant_id,
                    Comanda.id == str(cmd.check_id),
                )
                .with_for_update()
                .populate_existing()
                .first()
            )
            if comanda and comanda.fechada:
                raise OrderValidationError("Não é permitido adicionar pedidos a uma comanda fechada.")
            if comanda and cmd.table_id and (
                str(comanda.mesa_id or '') != str(cmd.table_id)
                or normalize_to_fulfillment(comanda.tipo) != cmd.fulfillment
            ):
                raise OrderValidationError("O pedido mudou de mesa ou modalidade. Atualize e tente novamente.")

        # Status inicial de comanda e lançamento.
        #
        # delivery_status é uma coluna legada que hoje armazena o ciclo
        # operacional dos pedidos digitais; não deve ser interpretada como
        # classificação de modalidade. Por isso DINE_IN originado em canal
        # digital também recebe pendente -> produção -> pronto -> concluído,
        # enquanto consumo local criado no POS/garçom continua no fluxo de salão.
        digital_intake_channels = {
            OrderChannel.WEB_CARDAPIO,
            OrderChannel.QR_MESA,
            OrderChannel.KIOSK,
            OrderChannel.IFOOD,
            OrderChannel.NINE_NINE_FOOD,
            OrderChannel.KEETA,
            OrderChannel.WHATSAPP,
            OrderChannel.API,
        }
        if cmd.channel == OrderChannel.POS:
            if cmd.fulfillment == FulfillmentType.PICKUP:
                tipo_comanda = "Retirada"
                auto_delivery_status = "producao"
                initial_lancamento_status = "producao"
            elif cmd.fulfillment == FulfillmentType.DELIVERY:
                tipo_comanda = "Entrega"
                auto_delivery_status = "producao"
                initial_lancamento_status = "producao"
            else:
                tipo_comanda = "Consumo no Local"
                # Consumo local sem mesa precisa de uma fila operacional própria
                # no Caixa. Quando já nasce vinculado a mesa, continua sendo
                # salão tradicional e não recebe ciclo digital legado.
                auto_delivery_status = "producao" if not cmd.table_id else None
                initial_lancamento_status = "producao"
        elif cmd.fulfillment == FulfillmentType.PICKUP:
            tipo_comanda = "Retirada"
            auto_delivery_status = "pendente"
            initial_lancamento_status = "pendente"
        elif cmd.fulfillment == FulfillmentType.DELIVERY:
            tipo_comanda = "Delivery"
            auto_delivery_status = "pendente"
            initial_lancamento_status = "pendente"
        else:
            tipo_comanda = "Consumo no Local"
            is_digital_dine_in = cmd.channel in digital_intake_channels
            auto_delivery_status = "pendente" if is_digital_dine_in else None
            initial_lancamento_status = "pendente" if is_digital_dine_in else "producao"

        if cmd.await_manual_acceptance:
            auto_delivery_status = "pendente"
            initial_lancamento_status = "pendente"

        if comanda is not None and bool(getattr(comanda, "onboarding_test", False)):
            is_qa_order = True

        cupom_db_id = None
        coupon_discount_applied = Decimal("0.00")
        if not is_qa_order and quote.coupon_discount > Decimal("0.00") and cmd.coupon_code:
            clean_code = cmd.coupon_code.strip()
            # Incremento atômico condicional no banco de dados (protege contra corridas em SQLite e PostgreSQL)
            update_count = (
                db.query(Cupom)
                .filter(
                    Cupom.restaurante_id == cmd.restaurant_id,
                    Cupom.codigo.ilike(clean_code),
                    Cupom.ativo == True,
                    or_(
                        Cupom.limite_usos.is_(None),
                        func.coalesce(Cupom.usos_atuais, 0) < Cupom.limite_usos,
                    ),
                )
                .update(
                    {Cupom.usos_atuais: func.coalesce(Cupom.usos_atuais, 0) + 1},
                    synchronize_session=False,
                )
            )
            if update_count > 0:
                cached_cupom_id = val_context.coupon.cupom_id if val_context.coupon else None
                if cached_cupom_id:
                    cupom_db_id = cached_cupom_id
                    coupon_discount_applied = quote.coupon_discount
                else:
                    cupom_model = (
                        db.query(Cupom)
                        .filter(
                            Cupom.restaurante_id == cmd.restaurant_id,
                            Cupom.codigo.ilike(clean_code),
                        )
                        .first()
                    )
                    if cupom_model:
                        cupom_db_id = cupom_model.id
                        coupon_discount_applied = quote.coupon_discount
            else:
                # Limite de usos atingido concorrentemente sob o banco: cupom esgotado
                cupom_db_id = None
                coupon_discount_applied = Decimal("0.00")

        # Atualiza a cotação de forma atômica e consistente com a decisão do banco
        if coupon_discount_applied != quote.coupon_discount:
            new_discount_total = coupon_discount_applied + quote.cashback_discount
            new_total = max(
                Decimal("0.00"),
                quote.subtotal + quote.delivery_fee + quote.service_fee - new_discount_total,
            )
            quote = OrderQuote(
                items=quote.items,
                subtotal=quote.subtotal,
                modifiers_total=quote.modifiers_total,
                coupon_discount=coupon_discount_applied,
                cashback_discount=quote.cashback_discount,
                discount_total=new_discount_total,
                delivery_fee=quote.delivery_fee,
                service_fee=quote.service_fee,
                total=new_total,
            )

        external_discount_applied = Decimal("0.00")
        if cmd.external_pricing is not None:
            if cmd.external_pricing.service_fee:
                raise OrderValidationError("A taxa de serviço do canal externo ainda não tem representação no Caixa.")
            external_discount_applied = (
                to_money_decimal(cmd.external_pricing.merchant_discount)
                + to_money_decimal(cmd.external_pricing.marketplace_discount)
            )
            if external_discount_applied > Decimal("0.00"):
                new_discount_total = external_discount_applied + quote.coupon_discount + quote.cashback_discount
                new_total = max(
                    Decimal("0.00"),
                    quote.subtotal + quote.delivery_fee + quote.service_fee - new_discount_total,
                )
                quote = OrderQuote(
                    items=quote.items,
                    subtotal=quote.subtotal,
                    modifiers_total=quote.modifiers_total,
                    coupon_discount=quote.coupon_discount,
                    cashback_discount=quote.cashback_discount,
                    discount_total=new_discount_total,
                    delivery_fee=quote.delivery_fee,
                    service_fee=quote.service_fee,
                    total=new_total,
                )
            if cmd.external_pricing.customer_total is None or quote.total + cmd.external_pricing.prepaid_platform_fee != cmd.external_pricing.customer_total:
                raise OrderValidationError("O total calculado diverge do total informado pelo canal externo.")

        if review is not None:
            # Coupon consumption can recompose the quote after the first check.
            assert_review_amounts(review, quote)

        if cmd.expected_total_cents is not None:
            current_total_cents = int(quote.total * 100)
            if current_total_cents != cmd.expected_total_cents:
                raise CheckoutTotalChangedError(cmd.expected_total_cents, current_total_cents)

        parsed_troco = _parse_troco_para_float(cmd.change_for)

        is_new_comanda = comanda is None
        try:
            if comanda is None:
                comanda_id = str(cmd.check_id) if cmd.check_id else f"c-{uuid.uuid4().hex[:8]}"
                numero_pedido = gerar_novo_numero_pedido_atomico(db, restaurante_id=cmd.restaurant_id)

                is_online_pix = (
                    cmd.defer_operational_publish
                    or (
                        cmd.channel == OrderChannel.WEB_CARDAPIO
                        and str(cmd.payment_method or "").strip().lower() == "pix"
                    )
                )
                if cmd.external_pricing is not None and cmd.external_pricing.prepaid:
                    initial_online_payment_status = "approved"
                else:
                    initial_online_payment_status = "pending" if is_online_pix else None

                comanda = Comanda(
                    id=comanda_id,
                    restaurante_id=cmd.restaurant_id,
                    cliente_id=cliente.id if cliente is not None else None,
                    mesa_id=str(cmd.table_id) if cmd.table_id else None,
                    garcom_id=garcom_id,
                    tipo=tipo_comanda,
                    identificador=cmd.customer.name if cmd.customer else None,
                    numero_pedido=numero_pedido,
                    fechada=False,
                    onboarding_test=bool(is_qa_order),
                    whatsapp_status_opt_in=bool(
                        cmd.channel == OrderChannel.WEB_CARDAPIO and cmd.whatsapp_status_opt_in
                    ),
                    criado_em=datetime.datetime.now(datetime.timezone.utc),
                    delivery_status=auto_delivery_status,
                    delivery_telefone=clean_phone,
                    delivery_endereco=delivery_addr,
                    delivery_bairro=delivery_neighborhood,
                    delivery_taxa=float(quote.delivery_fee),
                    cupom_id=cupom_db_id,
                    valor_desconto_cupom=float(coupon_discount_applied + external_discount_applied),
                    valor_desconto_cashback=float(quote.cashback_discount),
                    delivery_forma_pagamento=cmd.payment_method,
                    delivery_troco_para=parsed_troco,
                    online_payment_status=initial_online_payment_status,
                    idempotency_key=cmd.idempotency_key,
                    idempotency_fingerprint=cmd.idempotency_fingerprint,
                    idempotency_fingerprint_version=cmd.idempotency_fingerprint_version,
                )
                if cmd.channel == OrderChannel.WEB_CARDAPIO and cmd.fulfillment == FulfillmentType.DELIVERY:
                    from ...services.plan_entitlements import ENTITLEMENT_COURIER_APP, has_plan_entitlement
                    if has_plan_entitlement(db, int(comanda.restaurante_id), ENTITLEMENT_COURIER_APP):
                        from ...services.delivery_receipts import issue_delivery_receipt
                        issue_delivery_receipt(comanda)
                db.add(comanda)
                db.flush()
            else:
                # Comanda existente (ex: mesa ou segundo pedido)
                if cmd.idempotency_fingerprint and not comanda.idempotency_fingerprint:
                    comanda.idempotency_fingerprint = cmd.idempotency_fingerprint
                    comanda.idempotency_fingerprint_version = cmd.idempotency_fingerprint_version
                if coupon_discount_applied > Decimal("0.00") and cupom_db_id:
                    comanda.cupom_id = cupom_db_id
                    comanda.valor_desconto_cupom = float(coupon_discount_applied)
                if quote.cashback_discount > Decimal("0.00"):
                    comanda.valor_desconto_cashback = float(quote.cashback_discount)
                if comanda.delivery_status in ("producao", "pronto"):
                    initial_lancamento_status = "producao"

            if cmd.fulfillment == FulfillmentType.DELIVERY and delivery_address_snapshot is not None:
                persist_delivery_address_snapshot(
                    db,
                    restaurante_id=cmd.restaurant_id,
                    comanda_id=comanda.id,
                    address=delivery_address_snapshot,
                )

            # 7. Efeitos Transacionais de Cashback no Saldo do Cliente
            if not is_qa_order and quote.cashback_discount > Decimal("0.00") and cliente is not None:
                cliente.saldo_cashback = max(
                    0.0,
                    round(float(cliente.saldo_cashback or 0.0) - float(quote.cashback_discount), 2),
                )
                hist = HistoricoFidelidade(
                    restaurante_id=cmd.restaurant_id,
                    cliente_id=cliente.id,
                    _cliente_telefone=cliente.telefone,
                    tipo_movimentacao="RESGATE",
                    valor_delta=-float(quote.cashback_discount),
                    comanda_id=comanda.id,
                )
                db.add(hist)

            # 8. Criação do Pedido / Lançamento Canônico (Order != Comanda) com status persistido
            origem_legada = _CHANNEL_TO_ORIGEM.get(cmd.channel, "cardapio")
            lancamento_id = f"l-{uuid.uuid4().hex[:8]}"
            novo_lancamento = Lancamento(
                id=lancamento_id,
                restaurante_id=cmd.restaurant_id,
                comanda_id=comanda.id,
                garcom_id=garcom_id,
                origem=origem_legada,
                status=initial_lancamento_status,
                idempotency_key=cmd.idempotency_key,
                timestamp=datetime.datetime.now(datetime.timezone.utc),
            )
            db.add(novo_lancamento)
            db.flush()

            # Identidade operacional canônica persistida (LancamentoIdentidade para salão, família para delivery/balcão)
            sequence, display_number = cls._resolve_order_identity(
                db, novo_lancamento, comanda, is_new_launch=True,
            )

            # 9. Persistência dos Itens e Modificadores
            itens_criados: list[Item] = []
            modifier_rows: list[dict[str, Any]] = []
            item_modifiers_by_item_id: dict[str, tuple[OrderModifierDTO, ...]] = {}
            empty_modifier_item_ids: set[str] = set()
            product_names_by_id: dict[str, str] = {}
            for v_item, item_quote in zip(validated_input.items, quote.items):
                val_prod = val_context.catalog_products.get(str(v_item.product_id))
                if val_prod is not None:
                    product_names_by_id[v_item.product_id] = val_prod.name
                mods_tuple = tuple(
                    OrderModifierDTO(
                        modifier_id=mod_quote.id,
                        name=mod_quote.name,
                        price=to_money_decimal(mod_quote.unit_price),
                    )
                    for mod_quote in item_quote.modifiers
                )
                unit_price = float(item_quote.unit_price)
                qty_int = int(v_item.quantity)
                for _ in range(qty_int):
                    item_id = f"i-{uuid.uuid4().hex[:8]}"
                    item_db = Item(
                        id=item_id,
                        restaurante_id=cmd.restaurant_id,
                        comanda_id=comanda.id,
                        lancamento_id=lancamento_id,
                        produto_id=v_item.product_id,
                        preco_unit=unit_price,
                        observacao=v_item.notes or "",
                        cliente_nome=cmd.customer.name if cmd.customer else None,
                        status="preparando",
                        pago=False,
                    )
                    db.add(item_db)
                    itens_criados.append(item_db)
                    item_modifiers_by_item_id[item_id] = mods_tuple
                    if not item_quote.modifiers:
                        empty_modifier_item_ids.add(item_id)

                    for mod_quote in item_quote.modifiers:
                        modifier_rows.append(
                            {
                                "restaurante_id": cmd.restaurant_id,
                                "item_id": item_id,
                                "opcao_modificador_id": mod_quote.id,
                                "preco_aplicado": float(mod_quote.unit_price),
                            }
                        )

            db.flush()
            if modifier_rows:
                from sqlalchemy import insert
                db.execute(insert(ItemModificador), modifier_rows)

            if isinstance(db_info, dict):
                if empty_modifier_item_ids:
                    db_info.setdefault("_koma_empty_modifier_item_ids", set()).update(empty_modifier_item_ids)
                mod_opt_map = db_info.setdefault("_koma_item_modifier_option_ids", {})
                for iid, mods_t in item_modifiers_by_item_id.items():
                    mod_opt_map[iid] = tuple(m.modifier_id for m in mods_t)

            # 10. Consumo de Estoque (pedidos em produção baixam imediatamente, pendentes aguardam aceite)
            if not is_qa_order:
                consumir_estoque_dos_itens(db, itens_criados, usuario_id=garcom_id, liberar_pendente=False)

            # 11. Transactional Outbox (mesma sessão ACID). Pagamentos online
            # só liberam este evento após confirmação autoritativa do provedor.
            if not cmd.defer_operational_publish and not is_qa_order:
                eid = cls._event_identity_kwargs(db, novo_lancamento, comanda, display_number=display_number)
                event = OrderCreated(
                    restaurant_id=cmd.restaurant_id,
                    order_id=eid["order_id"],
                    check_id=eid["check_id"],
                    display_number=display_number or eid["display_number"],
                    check_number=eid["check_number"],
                    channel=cmd.channel,
                    fulfillment=cmd.fulfillment,
                    total=quote.total,
                    items_count=len(cmd.items),
                    table_id=cmd.table_id,
                    customer_name=cmd.customer.name if cmd.customer else None,
                    customer_phone=cmd.customer.phone if cmd.customer else None,
                    idempotency_key=cmd.idempotency_key,
                )
                enqueue_outbox_event_in_session(
                    db,
                    event,
                    aggregate_type="order",
                    aggregate_id=str(novo_lancamento.id),
                    fresh_event_id=True,
                )
                from ...services.staff_push import enqueue_staff_order_alert
                enqueue_staff_order_alert(db, event)
                from ...services.central_whatsapp import enqueue_operator_alert
                enqueue_operator_alert(db, event)

            order_dto = cls._to_order_dto(
                db=db,
                comanda=comanda,
                lancamento=novo_lancamento,
                sequence=sequence,
                display_number=display_number,
                quote=quote,
                items_override=itens_criados,
                product_names_by_id=product_names_by_id,
                item_modifiers_by_item_id=item_modifiers_by_item_id,
            )

            if commit:
                db.commit()
            elif isinstance(db_info, dict):
                db_info.setdefault("_koma_created_order_ctx", {})[str(novo_lancamento.id)] = (
                    novo_lancamento, comanda, itens_criados,
                )
                db_info.setdefault("_koma_fresh_launch_ids", set()).add(str(novo_lancamento.id))
                if is_new_comanda:
                    db_info.setdefault("_koma_fresh_comanda_ids", set()).add(str(comanda.id))

        except IntegrityError:
            if not commit and cmd.external_pricing is not None:
                # The marketplace ingress owns this transaction or savepoint.
                raise
            db.rollback()
            if cmd.idempotency_key:
                # Corrida concorrente detectada: buscar vencedor
                winner = (
                    db.query(Lancamento)
                    .filter(
                        Lancamento.restaurante_id == cmd.restaurant_id,
                        Lancamento.idempotency_key == cmd.idempotency_key,
                    )
                    .first()
                )
                if winner:
                    comanda = (
                        db.query(Comanda)
                        .filter(
                            Comanda.restaurante_id == cmd.restaurant_id,
                            Comanda.id == winner.comanda_id,
                        )
                        .first()
                    )
                    if comanda:
                        cls._validate_service_idempotent_replay(comanda, cmd)
                        return cls._to_order_dto(db=db, comanda=comanda, lancamento=winner)

                winner_comanda = (
                    db.query(Comanda)
                    .filter(
                        Comanda.restaurante_id == cmd.restaurant_id,
                        Comanda.idempotency_key == cmd.idempotency_key,
                    )
                    .first()
                )
                if winner_comanda:
                    cls._validate_service_idempotent_replay(winner_comanda, cmd)
                    lanc = (
                        db.query(Lancamento)
                        .filter(Lancamento.comanda_id == winner_comanda.id)
                        .order_by(Lancamento.timestamp.asc())
                        .first()
                    )
                    return cls._to_order_dto(db=db, comanda=winner_comanda, lancamento=lanc)
            raise

        return order_dto

    @staticmethod
    def _ifood_schedule(db: Session, restaurant_id: int, comanda: Comanda, lancamento: Lancamento | None):
        # A identidade canônica informa se vale buscar; a referência, com escopo
        # de tenant, é a fonte de verdade para o horário do marketplace.
        if lancamento and not str(lancamento.idempotency_key or "").startswith("ext:ifood:"):
            return None
        from ...services.ifood_schedule import ifood_schedule_for_check

        return ifood_schedule_for_check(
            db, restaurant_id, comanda.id, launch_id=lancamento.id if lancamento else None,
        )

    @classmethod
    def accept_order(
        cls,
        db: Session,
        cmd: AcceptOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Aceita pedido pendente com escopo no lançamento e transiciona para produção."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        fulfillment = normalize_to_fulfillment(comanda.tipo)

        schedule = cls._ifood_schedule(db, cmd.restaurant_id, comanda, lancamento)
        if schedule:
            schedule.require_transition_time(OrderStatus.PREPARING if cmd.start_preparation else OrderStatus.ACCEPTED)
        if schedule and cmd.start_preparation and current_status != OrderStatus.ACCEPTED:
            raise OrderValidationError("Confirme o pedido agendado do iFood antes de iniciar o preparo.")

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.PREPARING if cmd.start_preparation else OrderStatus.ACCEPTED,
            fulfillment=fulfillment,
        )

        if lancamento:
            lancamento.status = "producao" if cmd.start_preparation else "aceito"

        comanda.delivery_status = "producao" if cmd.start_preparation else "aceito"

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        is_qa_order = bool(getattr(comanda, "onboarding_test", False))
        if not is_qa_order:
            if not schedule or cmd.start_preparation:
                consumir_estoque_dos_itens(db, target_items, liberar_pendente=True)
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = (
                OrderPreparing(
                    restaurant_id=cmd.restaurant_id,
                    order_id=eid["order_id"],
                    check_id=eid["check_id"],
                    display_number=eid["display_number"],
                    check_number=eid["check_number"],
                    operator_user_id=cmd.operator_user_id,
                )
                if current_status == OrderStatus.ACCEPTED
                else OrderAccepted(
                    restaurant_id=cmd.restaurant_id,
                    order_id=eid["order_id"],
                    check_id=eid["check_id"],
                    display_number=eid["display_number"],
                    check_number=eid["check_number"],
                    operator_user_id=cmd.operator_user_id,
                    estimated_prep_minutes=cmd.estimated_prep_minutes,
                )
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def mark_order_ready(
        cls,
        db: Session,
        cmd: MarkOrderReadyCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Sinaliza que os itens do pedido/lançamento estão prontos."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        fulfillment = normalize_to_fulfillment(comanda.tipo)

        schedule = cls._ifood_schedule(db, cmd.restaurant_id, comanda, lancamento)
        if schedule:
            schedule.require_transition_time(OrderStatus.READY)
        if schedule and current_status != OrderStatus.PREPARING:
            raise OrderValidationError("Inicie o preparo do pedido agendado no Caixa antes de marcar como pronto.")

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.READY,
            fulfillment=fulfillment,
        )

        if lancamento:
            lancamento.status = "pronto"

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        for it in target_items:
            if it.status == "preparando":
                it.status = "pronto"

        active_items = [it for it in comanda.itens if it.status != "cancelado"]
        if active_items and all(it.status == "pronto" for it in active_items):
            comanda.delivery_status = "pronto"

        if not bool(getattr(comanda, "onboarding_test", False)):
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = OrderReady(
                restaurant_id=cmd.restaurant_id,
                order_id=eid["order_id"],
                check_id=eid["check_id"],
                display_number=eid["display_number"],
                check_number=eid["check_number"],
                fulfillment=fulfillment,
                customer_name=comanda.identificador,
                customer_phone=comanda.delivery_telefone,
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def _ensure_no_approved_payment_before_cancel_or_reject(
        cls,
        db: Session,
        comanda: Comanda,
        target_items: list[Item],
    ) -> None:
        from sqlalchemy import or_
        from ...financial_models import PagamentoAlocacao
        from ...services.cash_reconciliation import remaining_refund_allocations
        from ...services.financeiro import money

        # Pagamento.status is the cash ledger contract: pendente is an
        # unconfirmed request, aprovado is received, cancelado is rejected.
        # Refunds are immutable events; neither valor_pago nor item.pago is
        # erased by a refund. Use the existing allocation ledger to prove it.
        allocated_ids = db.query(PagamentoAlocacao.pagamento_id).filter(
            PagamentoAlocacao.restaurante_id == int(comanda.restaurante_id),
            PagamentoAlocacao.comanda_id == comanda.id,
        )
        payments = db.query(Pagamento).filter(
            Pagamento.restaurante_id == int(comanda.restaurante_id),
            or_(Pagamento.comanda_id == comanda.id, Pagamento.id.in_(allocated_ids)),
            or_(Pagamento.status.is_(None), Pagamento.status.notin_(("pendente", "cancelado"))),
        ).all()
        refunded = Decimal("0.00")
        unsettled = False
        for payment in payments:
            # Unknown legacy states cannot be mistaken for a proven refund.
            if payment.status != "aprovado":
                unsettled = True
                continue
            rows = [row for row in remaining_refund_allocations(
                db, int(comanda.restaurante_id), payment,
            ) if str(row["comanda_id"]) == str(comanda.id)]
            # A table receipt reference is not an allocation. If its money
            # belongs exclusively to another account, this command is unpaid.
            if any(row.get("bloqueado") or money(row["disponivel"]) > 0 for row in rows):
                unsettled = True
            refunded += sum((money(row["estornado"]) for row in rows), Decimal("0.00"))
        has_paid_item = any(bool(item.pago) for item in target_items)
        paid_amount = money(comanda.valor_pago)
        has_approved_online = str(comanda.online_payment_status or "").strip().lower() == "approved"
        if has_approved_online and not payments and not has_paid_item and paid_amount <= 0:
            # Pedido pré-pago diretamente no marketplace não possui Pagamento local no Caixa;
            # o estorno ao consumidor é responsabilidade do parceiro externo.
            from ...models import ExternalOrderReference, Lancamento
            launch_ids = db.query(Lancamento.id).filter(
                Lancamento.restaurante_id == int(comanda.restaurante_id),
                Lancamento.comanda_id == comanda.id,
            )
            ext_ref = (
                db.query(ExternalOrderReference)
                .filter(
                    ExternalOrderReference.restaurante_id == int(comanda.restaurante_id),
                    (ExternalOrderReference.internal_order_id == comanda.id)
                    | (ExternalOrderReference.internal_order_id.in_(launch_ids)),
                )
                .first()
            )
            if ext_ref is not None and isinstance(ext_ref.raw_payload, dict) and ext_ref.raw_payload.get("payment_status") == "prepaid":
                has_approved_online = False
        historical_payment_unresolved = (
            (has_paid_item or paid_amount > 0 or has_approved_online)
            and (refunded <= 0 or refunded < paid_amount)
        )
        if unsettled or historical_payment_unresolved:
            raise OrderValidationError(
                "Há pagamento registrado ou aprovado neste pedido. Estorne o pagamento no Caixa antes de cancelar ou recusar."
            )

    @classmethod
    def cancel_order(
        cls,
        db: Session,
        cmd: CancelOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Cancela um pedido/lançamento e estorna estoque exclusivamente dos seus itens."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        fulfillment = normalize_to_fulfillment(comanda.tipo)

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.CANCELLED,
            fulfillment=fulfillment,
        )

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        cls._ensure_no_approved_payment_before_cancel_or_reject(db, comanda, target_items)

        if lancamento:
            lancamento.status = "cancelado"

        itens_cancelados = []
        for it in target_items:
            if it.status != "cancelado":
                it.status = "cancelado"
                itens_cancelados.append(it)

        is_qa_order = bool(getattr(comanda, "onboarding_test", False))
        if cmd.refund_stock and itens_cancelados and not is_qa_order:
            estornar_estoque_dos_itens(
                db,
                itens_cancelados,
                usuario_id=str(cmd.operator_user_id) if cmd.operator_user_id else None,
            )

        active_items = [it for it in comanda.itens if it.status != "cancelado"]
        if not active_items:
            comanda.delivery_status = "recusado"
            comanda.fechada = True
            comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)

        if not is_qa_order:
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = OrderCancelled(
                restaurant_id=cmd.restaurant_id,
                order_id=eid["order_id"],
                check_id=eid["check_id"],
                display_number=eid["display_number"],
                check_number=eid["check_number"],
                reason=cmd.reason or "Cancelado pela operação",
                operator_user_id=cmd.operator_user_id,
                refunded_stock=cmd.refund_stock,
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def reject_order(
        cls,
        db: Session,
        cmd: RejectOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Rejeita pedido pendente marcando status canônico como 'recusado'."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        fulfillment = normalize_to_fulfillment(comanda.tipo)

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.REJECTED,
            fulfillment=fulfillment,
        )

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        cls._ensure_no_approved_payment_before_cancel_or_reject(db, comanda, target_items)

        if lancamento:
            lancamento.status = "recusado"

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        for it in target_items:
            if it.status != "cancelado":
                it.status = "cancelado"

        active_items = [it for it in comanda.itens if it.status != "cancelado"]
        if not active_items:
            comanda.delivery_status = "recusado"
            comanda.fechada = True
            comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)

        if not bool(getattr(comanda, "onboarding_test", False)):
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = OrderRejected(
                restaurant_id=cmd.restaurant_id,
                order_id=eid["order_id"],
                check_id=eid["check_id"],
                display_number=eid["display_number"],
                check_number=eid["check_number"],
                reason=cmd.reason or "Recusado pelo restaurante",
                operator_user_id=cmd.operator_user_id,
                customer_phone=comanda.delivery_telefone,
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def dispatch_order(
        cls,
        db: Session,
        cmd: DispatchOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Despacha um pedido de delivery para entrega com motoboy (transição para transito)."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        fulfillment = normalize_to_fulfillment(comanda.tipo)

        schedule = cls._ifood_schedule(db, cmd.restaurant_id, comanda, lancamento)
        if schedule:
            schedule.require_transition_time(OrderStatus.DISPATCHED)

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.DISPATCHED,
            fulfillment=fulfillment,
        )

        if cmd.courier_id is not None and not db.info.get("order_outbox_external_origin"):
            from ...services.courier_order_projection import load_external_order_sources

            ext_info = load_external_order_sources(db, cmd.restaurant_id, [comanda.id]).get(comanda.id)
            if ext_info and ext_info.get("delivered_by") == "marketplace":
                raise OrderValidationError(
                    "Entrega operada pelo parceiro externo não aceita vínculo de entregador local."
                )

        if lancamento and lancamento.status in ("pendente", "producao"):
            lancamento.status = "pronto"

        comanda.delivery_status = "transito"
        if cmd.courier_id is not None:
            try:
                comanda.motoboy_id = int(cmd.courier_id)
            except (ValueError, TypeError):
                pass

        if not bool(getattr(comanda, "onboarding_test", False)):
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = OrderDispatched(
                restaurant_id=cmd.restaurant_id,
                order_id=eid["order_id"],
                check_id=eid["check_id"],
                display_number=eid["display_number"],
                check_number=eid["check_number"],
                courier_id=int(cmd.courier_id) if cmd.courier_id is not None else None,
                customer_name=comanda.identificador,
                customer_phone=comanda.delivery_telefone,
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def complete_order(
        cls,
        db: Session,
        cmd: CompleteOrderCommand,
        *,
        commit: bool = True,
    ) -> OrderDTO:
        """Finaliza um pedido entregue ou concluído."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, cmd.restaurant_id, cmd.order_id)
        if not comanda:
            raise ValueError(f"Pedido/Comanda {cmd.order_id} não encontrado.")

        fulfillment = normalize_to_fulfillment(comanda.tipo)
        current_status = normalize_to_order_status(
            lancamento.status if lancamento and lancamento.status else comanda.delivery_status
        )
        aggregate_status = normalize_to_order_status(comanda.delivery_status)
        if (
            fulfillment == FulfillmentType.DELIVERY
            and aggregate_status == OrderStatus.DISPATCHED
            and current_status not in {
                OrderStatus.COMPLETED,
                OrderStatus.REJECTED,
                OrderStatus.CANCELLED,
            }
        ):
            # ``Lancamento.status`` não aceita ``transito``; o despacho é
            # persistido na Comanda. Isso também preserva comandas legadas cujo
            # lote individual permaneceu em um estado anterior.
            current_status = aggregate_status

        schedule = cls._ifood_schedule(db, cmd.restaurant_id, comanda, lancamento)
        if schedule:
            schedule.require_transition_time(OrderStatus.COMPLETED)

        OrderStateMachine.validate_transition(
            current_status=current_status,
            target_status=OrderStatus.COMPLETED,
            fulfillment=fulfillment,
        )

        if lancamento:
            lancamento.status = "finalizado"

        target_items = [it for it in comanda.itens if it.lancamento_id == lancamento.id] if lancamento else comanda.itens
        for it in target_items:
            if it.status == "preparando":
                it.status = "pronto"

        active_launches = [
            l for l in (comanda.lancamentos or [])
            if (l.status or "pendente") not in {"cancelado", "recusado"}
        ]
        if active_launches and all(l.status == "finalizado" for l in active_launches):
            comanda.delivery_status = "finalizado"

        if not bool(getattr(comanda, "onboarding_test", False)):
            eid = cls._event_identity_kwargs(db, lancamento, comanda)
            event = OrderCompleted(
                restaurant_id=cmd.restaurant_id,
                order_id=eid["order_id"],
                check_id=eid["check_id"],
                display_number=eid["display_number"],
                check_number=eid["check_number"],
                operator_user_id=cmd.operator_user_id,
            )
            enqueue_outbox_event_in_session(
                db,
                event,
                aggregate_type="order",
                aggregate_id=str(eid["order_id"]),
            )

        if commit:
            _emit_chat_status_event(db, cmd.restaurant_id, comanda.id, comanda.delivery_status)
            db.commit()
            db.refresh(comanda)
            if lancamento:
                db.refresh(lancamento)

        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def get_order(
        cls,
        db: Session,
        restaurant_id: int,
        order_id: str | int,
    ) -> Optional[OrderDTO]:
        """Recupera um pedido de forma canônica."""
        lancamento, comanda = cls._resolve_lancamento_and_comanda(db, restaurant_id, order_id)
        if not comanda:
            return None
        return cls._to_order_dto(db=db, comanda=comanda, lancamento=lancamento)

    @classmethod
    def _resolve_lancamento_and_comanda(
        cls,
        db: Session,
        restaurant_id: int,
        order_id: str | int,
    ) -> tuple[Lancamento | None, Comanda | None]:
        """Resolve se o order_id é um Lancamento.id (canônico) ou Comanda.id (legado)."""
        order_id_str = str(order_id)
        lancamento = (
            db.query(Lancamento)
            .filter(
                Lancamento.restaurante_id == restaurant_id,
                Lancamento.id == order_id_str,
            )
            .first()
        )
        if lancamento:
            comanda = (
                db.query(Comanda)
                .filter(
                    Comanda.restaurante_id == restaurant_id,
                    Comanda.id == lancamento.comanda_id,
                )
                .with_for_update()
                .first()
            )
            return lancamento, comanda

        # Fallback legado: order_id passado é a comanda
        comanda = (
            db.query(Comanda)
            .filter(
                Comanda.restaurante_id == restaurant_id,
                Comanda.id == order_id_str,
            )
            .with_for_update()
            .first()
        )
        if comanda:
            first_launch = (
                db.query(Lancamento)
                .filter(Lancamento.comanda_id == comanda.id)
                .order_by(Lancamento.timestamp.asc())
                .first()
            )
            return first_launch, comanda

        return None, None

    @staticmethod
    def _uses_table_order_family(comanda: Comanda) -> bool:
        """Sufixos A/B/C existem apenas para subpedidos de uma conta de mesa."""
        return uses_table_order_family(comanda.tipo, comanda.mesa_id)

    @classmethod
    def _resolve_order_identity(
        cls,
        db: Session,
        lancamento: Lancamento,
        comanda: Comanda,
        *,
        is_new_launch: bool = False,
    ) -> tuple[int, str]:
        """Resolve a identidade humana do pedido.

        Uma conta de mesa pode receber vários lançamentos, então usa 24-A/24-B.
        Pedidos sem mesa (cardápio, retirada, delivery, balcão) são pedidos
        independentes e usam somente o número da comanda, por exemplo 80.
        """
        if cls._uses_table_order_family(comanda):
            identity = ensure_launch_identity(
                db,
                lancamento,
                comanda=comanda,
                is_new_launch=is_new_launch,
            )
            return identity.sequencia, identity.label

        return 1, str(comanda.numero_pedido) if comanda.numero_pedido else "1"

    @classmethod
    def _to_order_dto(
        cls,
        db: Session | None,
        comanda: Comanda,
        lancamento: Lancamento | None = None,
        sequence: int | None = None,
        display_number: str | None = None,
        quote: OrderQuote | None = None,
        items_override: list[Item] | None = None,
        product_names_by_id: dict[str, str] | None = None,
        item_modifiers_by_item_id: dict[str, tuple[OrderModifierDTO, ...]] | None = None,
    ) -> OrderDTO:
        """Mapeia Lancamento + Comanda para o OrderDTO canônico."""
        if (sequence is None or display_number is None) and lancamento and db is not None:
            sequence, display_number = cls._resolve_order_identity(db, lancamento, comanda)
        elif sequence is None:
            sequence = 1
            display_number = (
                format_order_family_id(comanda.numero_pedido, 1)
                if comanda.numero_pedido and cls._uses_table_order_family(comanda)
                else (str(comanda.numero_pedido) if comanda.numero_pedido else None)
            )

        if display_number is None and comanda.numero_pedido:
            display_number = (
                format_order_family_id(comanda.numero_pedido, sequence)
                if cls._uses_table_order_family(comanda)
                else str(comanda.numero_pedido)
            )

        if items_override is not None:
            target_items = items_override
        else:
            target_items = (
                [it for it in comanda.itens if it.lancamento_id == lancamento.id]
                if lancamento and comanda.itens
                else comanda.itens
            )

        itens_dto: list[OrderItemDTO] = []
        subtotal_calc = Decimal("0.00")

        for it in target_items:
            if item_modifiers_by_item_id is not None and it.id in item_modifiers_by_item_id:
                mods_dto = list(item_modifiers_by_item_id[it.id])
            else:
                mods_dto = []
                for m in getattr(it, "modificadores", []):
                    mod_op = getattr(m, "opcao", None)
                    mod_name = mod_op.nome if mod_op else f"Mod {m.opcao_modificador_id}"
                    mods_dto.append(
                        OrderModifierDTO(
                            modifier_id=m.opcao_modificador_id,
                            name=mod_name,
                            price=to_money_decimal(m.preco_aplicado or 0.0),
                        )
                    )

            it_price = to_money_decimal(it.preco_unit or 0.0)
            if it.status != "cancelado":
                subtotal_calc += it_price

            if product_names_by_id is not None and it.produto_id in product_names_by_id:
                prod_name = product_names_by_id[it.produto_id]
            else:
                prod = getattr(it, "produto", None)
                prod_name = prod.nome if prod else f"Produto {it.produto_id}"

            itens_dto.append(
                OrderItemDTO(
                    item_id=it.id,
                    product_id=it.produto_id,
                    product_name=prod_name,
                    quantity=Decimal("1.00"),
                    unit_price=it_price,
                    total_price=it_price,
                    modifiers=tuple(mods_dto),
                    notes=it.observacao,
                    status=it.status or "ativo",
                )
            )

        delivery_fee = to_money_decimal(comanda.delivery_taxa or 0.0)
        desc_cupom = to_money_decimal(comanda.valor_desconto_cupom or 0.0)
        desc_cashback = to_money_decimal(comanda.valor_desconto_cashback or 0.0)
        discount_total = desc_cupom + desc_cashback

        total_calc = to_money_decimal(
            max(Decimal("0.00"), subtotal_calc + delivery_fee - discount_total)
        )

        customer_dto = None
        if comanda.cliente_id or comanda.identificador or comanda.delivery_telefone:
            customer_dto = CustomerDTO(
                id=comanda.cliente_id,
                name=comanda.identificador,
                phone=comanda.delivery_telefone,
                address=comanda.delivery_endereco,
            )

        fulfillment = normalize_to_fulfillment(comanda.tipo)

        delivery_dto = None
        if fulfillment == FulfillmentType.DELIVERY:
            delivery_dto = DeliveryDTO(
                address=comanda.delivery_endereco,
                fee=delivery_fee,
                status=comanda.delivery_status or "waiting",
            )

        order_id_val = lancamento.id if lancamento else comanda.id
        status_val = (
            comanda.delivery_status
            if fulfillment == FulfillmentType.DELIVERY and comanda.delivery_status in {"transito", "saiu_entrega"}
            else (lancamento.status if lancamento and lancamento.status else (comanda.delivery_status or "pendente"))
        )

        channel_val = (
            lancamento.origem
            if lancamento and getattr(lancamento, "origem", None)
            else ("cardapio" if comanda.tipo in {"Delivery", "Retirada"} else "mesa")
        )

        return OrderDTO(
            order_id=order_id_val,
            restaurant_id=comanda.restaurante_id,
            display_number=display_number,
            sequence=sequence,
            comanda_id=comanda.id,
            channel=channel_val,
            fulfillment=to_legacy_fulfillment(fulfillment),
            status=status_val,
            total=quote.total if quote else total_calc,
            subtotal=quote.subtotal if quote else subtotal_calc,
            discount=quote.discount_total if quote else discount_total,
            delivery_fee=quote.delivery_fee if quote else delivery_fee,
            service_fee=quote.service_fee if quote else Decimal("0.00"),
            items=tuple(itens_dto),
            customer=customer_dto,
            delivery=delivery_dto,
            table_id=comanda.mesa_id,
            check_id=comanda.id,
            created_at=str(comanda.criado_em) if comanda.criado_em else None,
        )
