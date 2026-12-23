"""Data Loader de precificação para a camada de aplicação de Pedidos (Kôma).

Responsável por ler os dados necessários do banco de dados (produtos, modificadores,
cupons e cashback) e montar o PricingContext puro para o OrderPricingService.
Mantém a separação entre I/O e computação de domínio.
"""

from __future__ import annotations

from dataclasses import dataclass
import datetime
from decimal import Decimal, InvalidOperation
from typing import Sequence
from sqlalchemy.orm import Session

from ...domain.orders.pricing import (
    CouponPricingInput,
    ItemPricingInput,
    ModifierPricingInput,
    OrderPricingService,
    PricingContext,
    to_money_decimal,
)
from ...domain.orders.quote import OrderQuote
from ...domain.orders.types import FulfillmentType, normalize_to_fulfillment
from ...models import Cliente, Comanda, ConfiguracaoRestaurante, Cupom, GrupoModificador, OpcaoModificador, Produto
from ...promotions import active_item_discounts_by_product


@dataclass(frozen=True)
class ResolvedProductOffer:
    regular_price: Decimal
    effective_price: Decimal
    promo_price: Decimal | None
    em_oferta: bool
    oferta_id: str | None
    oferta_nome: str | None
    oferta_selo: str | None
    oferta_fim_em: str | None
    source: str
    manual_promo_conflict: bool


def _parse_valid_manual_promo(regular_raw: object, promo_raw: object) -> Decimal | None:
    if promo_raw is None:
        return None
    try:
        promo_dec = Decimal(str(promo_raw))
        regular_dec = Decimal(str(regular_raw if regular_raw is not None else 0.0))
    except (InvalidOperation, TypeError, ValueError):
        return None
    if promo_dec.is_finite() and regular_dec.is_finite() and Decimal("0") <= promo_dec < regular_dec:
        return to_money_decimal(promo_dec)
    return None


def resolve_effective_product_offer(
    produto: object | None,
    active_item_discount: dict | None = None,
) -> ResolvedProductOffer:
    """Resolve preço efetivo e metadados de oferta para um produto.

    Precedência (promo-first enquanto ativa):
    1. Se houver ``desconto_item`` ativa vinculada ao produto com preço
       não-negativo e estritamente menor que ``preco``, ela prevalece sobre
       qualquer ``preco_promocional`` manual do produto. Se o produto também
       tiver ``preco_promocional`` manual válido, ``manual_promo_conflict=True``.
    2. Caso contrário (sem promoção ativa, pausada, agendada ou encerrada),
       usa o ``preco_promocional`` manual válido do produto, se houver.
    3. Caso contrário, retorna o ``preco`` regular do produto.
    """
    if produto is None:
        return ResolvedProductOffer(
            regular_price=Decimal("0.00"),
            effective_price=Decimal("0.00"),
            promo_price=None,
            em_oferta=False,
            oferta_id=None,
            oferta_nome=None,
            oferta_selo=None,
            oferta_fim_em=None,
            source="regular",
            manual_promo_conflict=False,
        )
    regular_raw = getattr(produto, "preco", None)
    regular = to_money_decimal(regular_raw if regular_raw is not None else 0.0)
    manual_promo = _parse_valid_manual_promo(regular_raw, getattr(produto, "preco_promocional", None))

    if active_item_discount:
        campaign_price = _parse_valid_manual_promo(regular_raw, active_item_discount.get("preco"))
        if campaign_price is not None:
            return ResolvedProductOffer(
                regular_price=regular,
                effective_price=campaign_price,
                promo_price=campaign_price,
                em_oferta=True,
                oferta_id=str(active_item_discount.get("id") or "") or None,
                oferta_nome=str(active_item_discount.get("nome") or "") or None,
                oferta_selo="Oferta",
                oferta_fim_em=active_item_discount.get("fim_em"),
                source="desconto_item",
                manual_promo_conflict=manual_promo is not None,
            )

    if manual_promo is not None:
        return ResolvedProductOffer(
            regular_price=regular,
            effective_price=manual_promo,
            promo_price=manual_promo,
            em_oferta=False,
            oferta_id=None,
            oferta_nome=None,
            oferta_selo=None,
            oferta_fim_em=None,
            source="manual",
            manual_promo_conflict=False,
        )

    return ResolvedProductOffer(
        regular_price=regular,
        effective_price=regular,
        promo_price=None,
        em_oferta=False,
        oferta_id=None,
        oferta_nome=None,
        oferta_selo=None,
        oferta_fim_em=None,
        source="regular",
        manual_promo_conflict=False,
    )


def effective_product_price(
    produto: object | None,
    active_item_discount: dict | None = None,
) -> Decimal:
    """Retorna o preço efetivo autoritativo de um produto."""
    return resolve_effective_product_offer(produto, active_item_discount).effective_price


class PricingDataLoader:
    """Carrega dados relacionais para alimentar o motor puro de precificação."""

    @staticmethod
    def build_pricing_context(
        db: Session,
        *,
        restaurante_id: int,
        fulfillment: FulfillmentType | str,
        itens_solicitados: Sequence[dict],  # [{"produto_id": ..., "quantidade": ..., "modificador_ids": [...], "observacao": ...}]
        delivery_fee: float | Decimal = 0.0,
        cupom_codigo: str | None = None,
        cliente_telefone: str | None = None,
        cliente_id: str | None = None,
        usar_cashback: bool = False,
        service_tax_rate: float | Decimal = 0.0,
    ) -> PricingContext:
        """Carrega e mapeia entidades do banco para o PricingContext puro."""
        canonical_fulfillment = normalize_to_fulfillment(fulfillment)

        # 1. Carregar produtos
        prod_ids = {str(it.get("produto_id")) for it in itens_solicitados if it.get("produto_id")}
        products_map: dict[str, Produto] = {}
        active_discounts: dict[str, dict] = {}
        if prod_ids:
            prods = (
                db.query(Produto)
                .filter(
                    Produto.restaurante_id == restaurante_id,
                    Produto.id.in_(prod_ids),
                )
                .all()
            )
            products_map = {str(p.id): p for p in prods}
            config = (
                db.query(ConfiguracaoRestaurante)
                .filter(ConfiguracaoRestaurante.restaurante_id == restaurante_id)
                .first()
            )
            active_discounts = active_item_discounts_by_product(config, prods)

        # 2. Carregar modificadores
        all_mod_ids = set()
        for it in itens_solicitados:
            for mid in it.get("modificador_ids") or []:
                all_mod_ids.add(str(mid))

        modifiers_map: dict[str, OpcaoModificador] = {}
        groups_by_id: dict[str, GrupoModificador] = {}
        if all_mod_ids:
            mods = (
                db.query(OpcaoModificador)
                .filter(
                    OpcaoModificador.restaurante_id == restaurante_id,
                    OpcaoModificador.id.in_(all_mod_ids),
                    OpcaoModificador.ativo == True, OpcaoModificador.arquivada.is_(False),
                )
                .all()
            )
            modifiers_map = {str(m.id): m for m in mods}
            group_ids = {str(m.grupo_id) for m in mods if m.grupo_id}
            if group_ids:
                groups = (
                    db.query(GrupoModificador)
                    .filter(
                        GrupoModificador.restaurante_id == restaurante_id,
                        GrupoModificador.id.in_(group_ids),
                    )
                    .all()
                )
                groups_by_id = {str(g.id): g for g in groups}

        # 3. Montar itens de precificação
        pricing_items: list[ItemPricingInput] = []
        for it in itens_solicitados:
            pid = str(it.get("produto_id"))
            prod = products_map.get(pid)
            prod_name = prod.nome if prod else f"Produto {pid}"
            base_price = effective_product_price(prod, active_discounts.get(pid))
            quantity = it.get("quantidade") or 1

            mod_inputs: list[ModifierPricingInput] = []
            for mid in it.get("modificador_ids") or []:
                mod_entity = modifiers_map.get(str(mid))
                if mod_entity is not None:
                    grp = groups_by_id.get(str(mod_entity.grupo_id))
                    mod_inputs.append(
                        ModifierPricingInput(
                            id=mod_entity.id,
                            name=mod_entity.nome,
                            price=to_money_decimal(mod_entity.preco_adicional or 0.0),
                            group_id=str(mod_entity.grupo_id) if mod_entity.grupo_id else None,
                            group_type=(grp.tipo if grp and grp.tipo == "meio_a_meio" else "opcional"),
                            meio_a_meio_pricing_rule=(getattr(grp, "regra_preco_meio_a_meio", None) or "maior_preco") if grp else "maior_preco",
                        )
                    )

            pricing_items.append(
                ItemPricingInput(
                    product_id=pid,
                    name=prod_name,
                    base_price=base_price,
                    quantity=quantity,
                    modifiers=tuple(mod_inputs),
                    notes=it.get("observacao"),
                )
            )

        # 4. Carregar cupom
        coupon_input: CouponPricingInput | None = None
        if cupom_codigo:
            clean_code = str(cupom_codigo).strip().upper()
            cupom = (
                db.query(Cupom)
                .filter(
                    Cupom.restaurante_id == restaurante_id,
                    Cupom.codigo == clean_code,
                )
                .first()
            )
            if cupom is not None:
                now_utc = datetime.datetime.now(datetime.timezone.utc)
                is_expired = False
                if cupom.valido_ate:
                    v_ate = cupom.valido_ate
                    if v_ate.tzinfo is None:
                        v_ate = v_ate.replace(tzinfo=datetime.timezone.utc)
                    is_expired = now_utc > v_ate

                limit_reached = (
                    cupom.limite_usos is not None
                    and (cupom.usos_atuais or 0) >= cupom.limite_usos
                )

                has_prev_orders = False
                if cupom.apenas_primeira_compra and cliente_telefone:
                    clean_phone = "".join(filter(str.isdigit, cliente_telefone))
                    prev_count = (
                        db.query(Comanda.id)
                        .filter(
                            Comanda.restaurante_id == restaurante_id,
                            Comanda.delivery_telefone == clean_phone,
                            Comanda.delivery_status != "recusado",
                        )
                        .count()
                    )
                    has_prev_orders = prev_count > 0

                coupon_input = CouponPricingInput(
                    code=cupom.codigo,
                    discount_type=cupom.tipo_desconto,
                    discount_value=to_money_decimal(cupom.valor_desconto),
                    min_order_value=to_money_decimal(cupom.valor_minimo_pedido or 0.0),
                    is_active=bool(cupom.ativo),
                    is_expired=is_expired,
                    is_usage_limit_reached=limit_reached,
                    is_first_purchase_only=bool(cupom.apenas_primeira_compra),
                    customer_has_previous_orders=has_prev_orders,
                )

        # 5. Carregar cashback disponível
        available_cashback = Decimal("0.00")
        if usar_cashback and cliente_id:
            cliente = (
                db.query(Cliente)
                .filter(
                    Cliente.restaurante_id == restaurante_id,
                    Cliente.id == cliente_id,
                )
                .first()
            )
            if cliente and cliente.saldo_cashback:
                available_cashback = to_money_decimal(cliente.saldo_cashback)

        return PricingContext(
            fulfillment=canonical_fulfillment,
            items=tuple(pricing_items),
            delivery_fee=to_money_decimal(delivery_fee),
            coupon=coupon_input,
            available_cashback=available_cashback,
            apply_cashback=usar_cashback and available_cashback > Decimal("0.00"),
            service_tax_rate=to_money_decimal(service_tax_rate),
        )

    @classmethod
    def calculate_order_quote(
        cls,
        db: Session,
        *,
        restaurante_id: int,
        fulfillment: FulfillmentType | str,
        itens_solicitados: Sequence[dict],
        delivery_fee: float | Decimal = 0.0,
        cupom_codigo: str | None = None,
        cliente_telefone: str | None = None,
        cliente_id: str | None = None,
        usar_cashback: bool = False,
        service_tax_rate: float | Decimal = 0.0,
    ) -> OrderQuote:
        """Helper completo que carrega dados e invoca o OrderPricingService puro."""
        context = cls.build_pricing_context(
            db=db,
            restaurante_id=restaurante_id,
            fulfillment=fulfillment,
            itens_solicitados=itens_solicitados,
            delivery_fee=delivery_fee,
            cupom_codigo=cupom_codigo,
            cliente_telefone=cliente_telefone,
            cliente_id=cliente_id,
            usar_cashback=usar_cashback,
            service_tax_rate=service_tax_rate,
        )
        return OrderPricingService.calculate_quote(context)
