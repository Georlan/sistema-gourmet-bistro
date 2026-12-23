"""Data Loader de validação para a camada de aplicação de Pedidos (Kôma).

Responsável por ler entidades de catálogo, relacionamentos de modificadores,
cupons e regras de estabelecimento para montar o ValidationContext puro.
Mantém as queries e o I/O isolados fora da camada de domínio.
"""

from __future__ import annotations

import datetime
from decimal import Decimal
from typing import Sequence
from sqlalchemy.orm import Session, joinedload, load_only, raiseload

from ...catalog_addons import effective_modifier_rules_and_groups_for_validation
from ...domain.orders.pricing import to_money_decimal
from ...domain.orders.types import FulfillmentType, normalize_to_fulfillment
from ...domain.orders.validation import (
    OrderValidationInputItem,
    OrderValidationService,
    ValidatedOrderInput,
    ValidationContext,
    ValidationCoupon,
    ValidationModifier,
    ValidationProduct,
)
from ...models import (
    ProdutoCardapioExtra,
    Cliente,
    Comanda,
    ConfiguracaoRestaurante,
    Cupom,
    GrupoModificador,
    OpcaoModificador,
    Produto,
)
from ...services.coupon_eligibility import customer_matches_targeted_coupon
from .checkout_review import modifier_group_terms, product_review
from ...promotions import active_item_discounts_by_product
from .pricing_loader import effective_product_price


class ValidationDataLoader:
    """Carrega dados relacionais do banco para alimentar o OrderValidationService puro."""

    @staticmethod
    def build_validation_context(
        db: Session,
        *,
        restaurante_id: int,
        fulfillment: FulfillmentType | str,
        itens_solicitados: Sequence[dict],
        delivery_address: str | None = None,
        delivery_phone: str | None = None,
        cupom_codigo: str | None = None,
        cliente_telefone: str | None = None,
        cliente_id: str | None = None,
        usar_cashback: bool = False,
        include_checkout_revision: bool = False,
    ) -> ValidationContext:
        """Carrega e mapeia entidades do banco para o ValidationContext puro."""
        canonical_fulfillment = normalize_to_fulfillment(fulfillment)

        # 1. Carregar Configuração de Pedido Mínimo e Cardápio Ativo
        min_delivery_subtotal = Decimal("0.00")
        enforce_minimum_pickup = False
        active_cardapio_id: str | None = None
        db_info = getattr(db, "info", None)
        cached_order_configs = db_info.get("_koma_order_config_by_rid") if isinstance(db_info, dict) else None
        cached_configs = db_info.get("_koma_config_by_rid") if isinstance(db_info, dict) else None
        if isinstance(cached_order_configs, dict) and restaurante_id in cached_order_configs:
            config = cached_order_configs[restaurante_id]
        elif isinstance(cached_configs, dict) and restaurante_id in cached_configs:
            config = cached_configs[restaurante_id]
        else:
            from types import SimpleNamespace
            config_row = (
                db.query(ConfiguracaoRestaurante)
                .options(
                    load_only(
                        ConfiguracaoRestaurante.pedido_minimo,
                        ConfiguracaoRestaurante.pedido_minimo_retirada,
                        ConfiguracaoRestaurante.cardapio_ativo_id,
                        ConfiguracaoRestaurante.cardapios_adicionais_ids,
                        ConfiguracaoRestaurante.tipo_taxa_entrega,
                        ConfiguracaoRestaurante.taxa_entrega_fixa,
                        ConfiguracaoRestaurante.tabela_taxas_bairros,
                        ConfiguracaoRestaurante.tabela_taxas_km,
                        ConfiguracaoRestaurante.frete_gratis_valor,
                        ConfiguracaoRestaurante.promocoes,
                        raiseload=True,
                    ),
                    raiseload(ConfiguracaoRestaurante.restaurante),
                )
                .filter(ConfiguracaoRestaurante.restaurante_id == restaurante_id)
                .first()
            )
            config = (
                SimpleNamespace(
                    pedido_minimo=config_row.pedido_minimo,
                    pedido_minimo_retirada=bool(getattr(config_row, "pedido_minimo_retirada", False)),
                    cardapio_ativo_id=config_row.cardapio_ativo_id,
                    cardapios_adicionais_ids=tuple(config_row.cardapios_adicionais_ids or ()),
                    tipo_taxa_entrega=getattr(config_row, "tipo_taxa_entrega", None),
                    taxa_entrega_fixa=getattr(config_row, "taxa_entrega_fixa", None),
                    tabela_taxas_bairros=list(config_row.tabela_taxas_bairros or []),
                    tabela_taxas_km=list(config_row.tabela_taxas_km or []),
                    frete_gratis_valor=getattr(config_row, "frete_gratis_valor", None),
                    promocoes=list(config_row.promocoes or []),
                )
                if config_row is not None
                else None
            )
            if isinstance(db_info, dict):
                db_info.setdefault("_koma_order_config_by_rid", {})[restaurante_id] = config
        if config:
            if config.pedido_minimo:
                min_delivery_subtotal = to_money_decimal(config.pedido_minimo)
            enforce_minimum_pickup = bool(getattr(config, "pedido_minimo_retirada", False))
            raw_cardapio_id = getattr(config, "cardapio_ativo_id", None)
            active_cardapio_id = str(raw_cardapio_id).strip() if raw_cardapio_id and str(raw_cardapio_id).strip() else None

        # 2. Carregar Produtos e os grupos efetivos (produto + categoria + ancestrais)
        prod_ids = {str(it.get("produto_id")) for it in itens_solicitados if it.get("produto_id")}
        catalog_products: dict[str, ValidationProduct] = {}
        groups_by_id: dict[str, GrupoModificador] = {}

        if prod_ids:
            # Buscar produtos sem filtro inicial de tenant preserva a detecção explícita
            # de ProductTenantMismatchError no serviço de domínio.
            prods = (
                db.query(Produto)
                .options(joinedload(Produto.categoria))
                .filter(Produto.id.in_(prod_ids))
                .all()
            )
            if isinstance(db_info, dict):
                loaded_prods = db_info.setdefault("_koma_loaded_products_by_id", {})
                for prod_obj in prods:
                    loaded_prods[str(prod_obj.id)] = prod_obj
            extra_by_product: dict[str, list[str]] = {}
            if active_cardapio_id:
                menu_ids = (active_cardapio_id, *(config.cardapios_adicionais_ids or ()))
                needs_extra = {
                    p.id for p in prods if p.restaurante_id == restaurante_id and p.cardapio_id not in menu_ids
                }
            else:
                needs_extra = set()
            if needs_extra:
                for product_id, menu_id in db.query(
                    ProdutoCardapioExtra.produto_id, ProdutoCardapioExtra.cardapio_id,
                ).filter(
                    ProdutoCardapioExtra.restaurante_id == restaurante_id,
                    ProdutoCardapioExtra.produto_id.in_(needs_extra),
                    ProdutoCardapioExtra.cardapio_id.in_(menu_ids),
                ).all():
                    extra_by_product.setdefault(product_id, []).append(menu_id)
            grupos_by_prod, limits_by_product, groups_by_id = effective_modifier_rules_and_groups_for_validation(
                db, restaurante_id, prods,
            )

            active_discounts = active_item_discounts_by_product(config, prods)
            for p in prods:
                group_ids = grupos_by_prod.get(str(p.id), ())
                limits = dict(limits_by_product.get(str(p.id), {}))
                for group_id in group_ids:
                    group = groups_by_id.get(group_id)
                    if group and group.validar_limites_no_pedido:
                        limits.setdefault(group_id, (group.min_selecoes, group.max_selecoes, "tipos"))
                price = effective_product_price(p, active_discounts.get(str(p.id)))
                revision = None
                if include_checkout_revision:
                    groups = []
                    for group_id in group_ids:
                        group = groups_by_id.get(group_id)
                        if group is not None:
                            minimum, maximum, mode = limits.get(
                                group_id, (group.min_selecoes, group.max_selecoes or 1, None),
                            )
                            groups.append(modifier_group_terms(
                                group_id, group.tipo, minimum, maximum, mode, group.regra_preco_meio_a_meio,
                            ))
                    revision = product_review(restaurante_id, p.id, price, groups)
                catalog_products[str(p.id)] = ValidationProduct(
                    id=p.id,
                    restaurant_id=p.restaurante_id,
                    name=p.nome,
                    price=price,
                    checkout_revision=revision,
                    is_active=bool(p.ativo),
                    cardapio_id=p.cardapio_id,
                    cardapios_extras_ids=tuple(extra_by_product.get(p.id, ())),
                    is_promotion_exclusive=bool(getattr(p, "somente_promocao", False)),
                    allowed_modifier_group_ids=group_ids,
                    modifier_selection_limits=tuple((group, *rule) for group, rule in limits.items()),
                )

        # 3. Carregar Modificadores
        all_mod_ids = set()
        for it in itens_solicitados:
            for mid in it.get("modificador_ids") or []:
                all_mod_ids.add(str(mid))

        catalog_modifiers: dict[str, ValidationModifier] = {}
        if all_mod_ids:
            mods = db.query(OpcaoModificador).filter(OpcaoModificador.id.in_(all_mod_ids)).all()
            for m in mods:
                grp = groups_by_id.get(str(m.grupo_id))
                catalog_modifiers[str(m.id)] = ValidationModifier(
                    id=m.id,
                    group_id=str(m.grupo_id),
                    restaurant_id=m.restaurante_id,
                    name=m.nome,
                    price=to_money_decimal(m.preco_adicional or 0.0),
                    is_active=bool(m.ativo) and not bool(m.arquivada),
                    group_type=(grp.tipo if grp and grp.tipo == "meio_a_meio" else "opcional"),
                    meio_a_meio_pricing_rule=(getattr(grp, "regra_preco_meio_a_meio", None) or "maior_preco") if grp else "maior_preco",
                )

        # 4. Mapear Itens de Entrada
        validation_items: list[OrderValidationInputItem] = []
        for it in itens_solicitados:
            validation_items.append(
                OrderValidationInputItem(
                    product_id=it.get("produto_id"),
                    quantity=it.get("quantidade") or 1,
                    modifier_ids=tuple(it.get("modificador_ids") or ()),
                    notes=it.get("observacao"),
                )
            )

        # 5. Carregar Cupom
        coupon_input: ValidationCoupon | None = None
        if cupom_codigo:
            clean_code = str(cupom_codigo).strip().upper()
            cupom = (
                db.query(Cupom)
                .filter(
                    Cupom.restaurante_id == restaurante_id,
                    Cupom.codigo == clean_code,
                )
                .with_for_update()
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
                if cupom.apenas_primeira_compra and (cliente_telefone or delivery_phone):
                    tel_target = cliente_telefone or delivery_phone
                    clean_phone = "".join(filter(str.isdigit, str(tel_target)))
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

                customer_is_eligible = customer_matches_targeted_coupon(
                    db,
                    restaurante_id=restaurante_id,
                    targeted_cliente_id=cupom.cliente_id,
                    cliente_id=cliente_id,
                    cliente_telefone=cliente_telefone or delivery_phone,
                )

                coupon_input = ValidationCoupon(
                    code=cupom.codigo,
                    discount_type=cupom.tipo_desconto,
                    discount_value=to_money_decimal(cupom.valor_desconto),
                    min_order_value=to_money_decimal(cupom.valor_minimo_pedido or 0.0),
                    # Um cupom direcionado incompatível é tratado como não elegível
                    # no pipeline canônico, portanto nunca chega ao pricing.
                    is_active=bool(cupom.ativo) and customer_is_eligible,
                    is_expired=is_expired,
                    is_usage_limit_reached=limit_reached,
                    is_first_purchase_only=bool(cupom.apenas_primeira_compra),
                    customer_has_previous_orders=has_prev_orders,
                    cupom_id=cupom.id,
                )

        # 6. Carregar Cashback
        available_cashback = Decimal("0.00")
        if usar_cashback and cliente_id:
            cliente = (
                db.query(Cliente)
                .filter(
                    Cliente.restaurante_id == restaurante_id,
                    Cliente.id == cliente_id,
                )
                .with_for_update()
                .first()
            )
            if cliente and cliente.saldo_cashback:
                available_cashback = to_money_decimal(cliente.saldo_cashback)

        return ValidationContext(
            restaurant_id=restaurante_id,
            fulfillment=canonical_fulfillment,
            items=tuple(validation_items),
            catalog_products=catalog_products,
            catalog_modifiers=catalog_modifiers,
            delivery_address=delivery_address,
            delivery_phone=delivery_phone or cliente_telefone,
            minimum_delivery_subtotal=min_delivery_subtotal,
            enforce_minimum_for_pickup=enforce_minimum_pickup,
            coupon=coupon_input,
            available_cashback=available_cashback,
            apply_cashback=usar_cashback and available_cashback > Decimal("0.00"),
            active_cardapio_id=active_cardapio_id,
            additional_cardapio_ids=tuple(config.cardapios_adicionais_ids or ()) if config else (),
        )

    @classmethod
    def validate_order(
        cls,
        db: Session,
        *,
        restaurante_id: int,
        fulfillment: FulfillmentType | str,
        itens_solicitados: Sequence[dict],
        delivery_address: str | None = None,
        delivery_phone: str | None = None,
        cupom_codigo: str | None = None,
        cliente_telefone: str | None = None,
        cliente_id: str | None = None,
        usar_cashback: bool = False,
    ) -> ValidatedOrderInput:
        """Helper completo que carrega dados de catálogo e invoca o OrderValidationService puro."""
        context = cls.build_validation_context(
            db=db,
            restaurante_id=restaurante_id,
            fulfillment=fulfillment,
            itens_solicitados=itens_solicitados,
            delivery_address=delivery_address,
            delivery_phone=delivery_phone,
            cupom_codigo=cupom_codigo,
            cliente_telefone=cliente_telefone,
            cliente_id=cliente_id,
            usar_cashback=usar_cashback,
        )
        return OrderValidationService.validate(context)
