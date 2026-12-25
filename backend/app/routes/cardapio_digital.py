from ..services.online_payments.service import OnlinePaymentService
from contextlib import contextmanager
import hashlib
import json
import logging
from typing import Optional, Literal
from urllib.parse import quote
import uuid
from decimal import Decimal
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field, ConfigDict, StrictInt
import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, Response, UploadFile, status
from starlette.concurrency import run_in_threadpool
from sqlalchemy import or_, text
from sqlalchemy.orm import Session, load_only, raiseload, lazyload

from ..promotions import (
    MAX_PROMOTION_TOTAL_ITEMS,
    MAX_SLOT_QUANTITY,
    active_item_discounts_by_product,
    active_promotions,
    money,
    normalize_gift_name,
    normalize_promotion_quantities,
    normalize_promotion_type,
    promotion_status,
)
from ..application.orders.checkout_review import modifier_group_terms, product_review, promotion_review
from ..application.orders.pricing_loader import resolve_effective_product_offer
from ..catalog_addons import effective_modifier_payloads_by_product
from ..services.catalog_family_metadata import family_metadata_for_products
from ..marmitaria_catalog import enabled as marmitaria_enabled, size_category
from ..catalog_menu_membership import matches_any_menu
from ..restaurant_profile_models import RestauranteOperationProfile
from ..services.customer_whatsapp_dispatch import customer_notices_enabled, customer_notice_transport_config
from ..config import settings
from ..database import (
    bind_session_to_tenant,
    current_restaurante_id,
    get_db,
    require_tenant_id,
    tenant_session_scope,
)
from ..models import (
    Cardapio,
    Categoria,
    ConfiguracaoRestaurante,
    Cupom,
    Produto,
    Restaurante,
    Usuario,
)
from ..security import require_permission, get_current_garcom_optional
from ..schemas import (
    CardapioPublicRestaurantResponse,
    CardapioPublicResponse,
    DeliveryFeeQuoteRequest,
    DeliveryFeeQuoteResponse,
    RestauranteConfigResponse,
    RestauranteConfigUpdate,
)
from ..websocket_manager import manager
from ..services.plan_entitlements import ENTITLEMENT_COUPONS, ENTITLEMENT_LOYALTY, resolve_plan_entitlements
from ..services.restaurant_profile import apply_restaurant_profile_update
from ..services.store_appearance import StoreAppearanceUpdate, assert_appearance_original
from ..services.restaurant_public_label import restaurant_display_name
from ..services.image_optimization import ImageOptimizerBusy, InvalidImage, optimize_image
from ..services.storage_paths import storage_object_path as _storage_object_path
from ..services.operational_modes import online_order_types
from ..services.scheduled_orders import SCHEDULED_ORDERS_CAPABILITY
from ..services.online_order_policy import (
    accepts_scheduled_orders,
    evaluate_online_order_policy,
    next_schedule_opening,
    next_schedule_opening_label,
)
from ..services.delivery_fee_policy import public_delivery_areas, resolve_distance_delivery_fee
from ..catalog_ordering import (
    ordered_categories as _ordered_categories,
    ordered_products as _ordered_products,
    resolve_restaurant_niche,
)
from .products import notify_catalog_update

logger = logging.getLogger("koma.cardapio_digital")
router = APIRouter(prefix="/api/cardapio-digital", tags=["Cardapio Digital Assets"])

MAX_ASSET_SIZE = 5 * 1024 * 1024
ALLOWED_ASSET_TYPES = {
    "image/png": ("png", b"\x89PNG\r\n\x1a\n"),
    "image/jpeg": ("jpg", b"\xff\xd8\xff"),
    "image/webp": ("webp", b"RIFF"),
}


def notify_cardapio_config_update(
    background_tasks: BackgroundTasks,
    restaurante_id: int,
) -> None:
    """Invalida configurações do cardápio em todos os canais do tenant."""
    background_tasks.add_task(
        manager.broadcast,
        {"event": "config_updated"},
        restaurante_id,
    )


class CartRecommendationsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    modo: Literal["automatico", "manual"]
    produto_ids: list[str] = Field(default_factory=list, max_length=4)


class MenuHighlightUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    produto_id: str | None = Field(default=None, min_length=1, max_length=100)


@router.get('/destaque')
def obter_destaque_cardapio(db: Session = Depends(get_db), current_user: Usuario = Depends(require_permission('catalogo:administrar'))):
    del current_user
    config = db.query(ConfiguracaoRestaurante.destaque_cardapio_produto_id).filter(
        ConfiguracaoRestaurante.restaurante_id == require_tenant_id(),
    ).first()
    return {'produto_id': config[0] if config else None}


@router.put('/destaque')
def atualizar_destaque_cardapio(payload: MenuHighlightUpdate, background_tasks: BackgroundTasks,
                                db: Session = Depends(get_db), current_user: Usuario = Depends(require_permission('catalogo:administrar'))):
    del current_user
    tenant = require_tenant_id()
    product_id = payload.produto_id.strip() if payload.produto_id else None
    if payload.produto_id is not None and (not product_id or not db.query(Produto.id).filter(
        Produto.restaurante_id == tenant, Produto.id == product_id, Produto.ativo.is_(True),
        Produto.somente_promocao.is_(False),
    ).first()):
        raise HTTPException(422, 'Escolha um produto disponível do seu restaurante.')
    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == tenant).with_for_update().first()
    if config is None:
        config = ConfiguracaoRestaurante(restaurante_id=tenant)
        db.add(config)
    config.destaque_cardapio_produto_id = product_id
    db.commit()
    notify_cardapio_config_update(background_tasks, tenant)
    return {'produto_id': product_id}


@router.get("/recomendacoes-sacola")
def obter_recomendacoes_sacola(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    del current_user
    tenant = require_tenant_id()
    config = db.query(ConfiguracaoRestaurante.recomendacoes_sacola_ids).filter(
        ConfiguracaoRestaurante.restaurante_id == tenant,
    ).first()
    ids = config[0] if config is not None else None
    return {"modo": "manual" if ids else "automatico", "produto_ids": ids or []}


@router.put("/recomendacoes-sacola")
def atualizar_recomendacoes_sacola(
    payload: CartRecommendationsUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Store an ordered tenant-owned SKU list; public consumers filter availability.

    No item price or commercial family is copied into the configuration.
    """
    del current_user
    tenant = require_tenant_id()
    ids = [value.strip() for value in payload.produto_ids]
    if len(set(ids)) != len(ids) or any(not value for value in ids):
        raise HTTPException(422, "Selecione produtos sem repetir opções.")
    if payload.modo == "manual" and not ids:
        raise HTTPException(422, "Escolha pelo menos um produto para a recomendação manual.")
    if payload.modo == "automatico" and ids:
        raise HTTPException(422, "No modo automático não envie produtos selecionados.")

    if ids:
        valid = {
            str(row[0]) for row in db.query(Produto.id).filter(
                Produto.restaurante_id == tenant,
                Produto.id.in_(ids),
                Produto.ativo.is_(True),
                Produto.somente_promocao.is_(False),
            ).all()
        }
        if valid != set(ids):
            raise HTTPException(422, "Produto inexistente, pausado, exclusivo de promoção ou de outro restaurante.")

    config = db.query(ConfiguracaoRestaurante).filter(
        ConfiguracaoRestaurante.restaurante_id == tenant,
    ).with_for_update().first()
    if config is None:
        config = ConfiguracaoRestaurante(restaurante_id=tenant)
        db.add(config)
    config.recomendacoes_sacola_ids = ids if payload.modo == "manual" else None
    db.commit()
    notify_cardapio_config_update(background_tasks, tenant)
    return {"modo": payload.modo, "produto_ids": ids}


def _validate_asset_content(content_type: str, content: bytes) -> str:
    normalized_type = (content_type or "").split(";", 1)[0].strip().lower()
    asset_type = ALLOWED_ASSET_TYPES.get(normalized_type)
    if asset_type is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Formato de arquivo inválido. Use PNG, JPEG ou WebP.",
        )

    extension, signature = asset_type
    has_valid_signature = content.startswith(signature)
    if normalized_type == "image/webp":
        has_valid_signature = (
            len(content) >= 12
            and content.startswith(b"RIFF")
            and content[8:12] == b"WEBP"
        )
    if not has_valid_signature:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O conteúdo do arquivo não corresponde ao formato informado.",
        )
    return extension


async def _prepare_public_image(content: bytes, kind: str):
    try:
        return await run_in_threadpool(optimize_image, content, kind)
    except InvalidImage as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ImageOptimizerBusy as exc:
        raise HTTPException(status_code=429, detail=str(exc), headers={"Retry-After": "2"}) from exc


def _supabase_storage_headers(content_type: Optional[str] = None) -> dict:
    service_key = settings.SUPABASE_SERVICE_ROLE_KEY
    if not service_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Armazenamento de imagens não configurado.",
        )
    headers = {
        "Authorization": f"Bearer {service_key}",
        "apikey": service_key,
    }
    if content_type:
        headers["Content-Type"] = content_type
        headers["x-upsert"] = "false"
        headers["Cache-Control"] = "max-age=31536000, immutable"
    return headers


def _supabase_storage_url() -> str:
    storage_url = settings.SUPABASE_URL.rstrip("/")
    if not storage_url:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Armazenamento de imagens não configurado.",
        )
    return storage_url


async def _delete_storage_object_best_effort(
    object_path: str,
    restaurante_id: int,
    asset_label: str,
) -> None:
    """Remove objeto antigo sem transformar uma troca já concluída em erro para o operador."""
    delete_url = f"{_supabase_storage_url()}/storage/v1/object/cardapio-assets"
    try:
        async with httpx.AsyncClient(timeout=20.0, trust_env=False) as client:
            response = await client.request(
                "DELETE",
                delete_url,
                headers=_supabase_storage_headers(),
                json={"prefixes": [object_path]},
            )
        if response.status_code not in {
            status.HTTP_200_OK,
            status.HTTP_204_NO_CONTENT,
            status.HTTP_404_NOT_FOUND,
        }:
            logger.warning(
                "Storage rejeitou limpeza de %s do restaurante %s com HTTP %s.",
                asset_label,
                restaurante_id,
                response.status_code,
            )
    except (httpx.HTTPError, HTTPException) as exc:
        logger.warning(
            "Falha ao limpar %s antigo do restaurante %s: %s.",
            asset_label,
            restaurante_id,
            type(exc).__name__,
        )


from ..services.public_orders import resolve_restaurant_id


@contextmanager
def public_tenant_scope(
    restaurante_id: Optional[str],
    slug: Optional[str],
    db: Session,
    current_user: Optional[Usuario] = None,
    *,
    fast_numeric_id: bool = False,
):
    """Mantém ORM e RLS vinculados ao mesmo tenant e restaura a sessão ao sair."""
    raw_id = str(restaurante_id).strip() if restaurante_id is not None else ""
    raw_slug = str(slug).strip() if slug is not None else ""
    if (
        fast_numeric_id
        and not raw_slug
        and raw_id.isdigit()
        and 1 <= int(raw_id) <= 2_147_483_647
    ):
        rest_id = int(raw_id)
    else:
        rest_id = resolve_restaurant_id(
            restaurante_id,
            slug,
            db,
            current_user,
            bind_session=False,
        )
    with tenant_session_scope(db, rest_id):
        yield rest_id


def _public_benefit_capabilities(db: Session, restaurante_id: int, stored_plan: str | None = None) -> tuple[dict[str, bool], bool]:
    """Publica capacidades efetivas sem expor plano, saldos ou cupons privados."""
    capabilities = resolve_plan_entitlements(
        db, restaurante_id, stored_plan=stored_plan,
        entitlements=(ENTITLEMENT_COUPONS, ENTITLEMENT_LOYALTY),
        explicit_only=(SCHEDULED_ORDERS_CAPABILITY,),
    )
    coupons = False
    if capabilities[ENTITLEMENT_COUPONS]:
        now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
        # A private coupon can be entered by its recipient, but its code and
        # recipient are never part of this public snapshot.
        usable_coupon = db.query(Cupom.id).filter(
            Cupom.restaurante_id == restaurante_id,
            Cupom.ativo.is_(True),
            or_(Cupom.valido_ate.is_(None), Cupom.valido_ate >= now_utc),
            or_(Cupom.limite_usos.is_(None), Cupom.usos_atuais < Cupom.limite_usos),
        ).exists()
        coupons = bool(db.query(usable_coupon).scalar())
    loyalty = capabilities[ENTITLEMENT_LOYALTY]
    # Pausar ou trocar a modalidade de acúmulo preserva saldos já conquistados.
    return {"coupons": coupons, "loyalty": loyalty, "cashback": loyalty}, capabilities[SCHEDULED_ORDERS_CAPABILITY]


def _public_configuration(db: Session, restaurante_id: int) -> ConfiguracaoRestaurante | None:
    # No joined restaurant, integration secrets or internal printing/settings data.
    # raiseload makes any accidental dependency on omitted fields explicit.
    public_columns = (
        ConfiguracaoRestaurante.restaurante_id,
        ConfiguracaoRestaurante.nicho,
        ConfiguracaoRestaurante.delivery_ativo,
        ConfiguracaoRestaurante.tipos_pedido_ativos,
        ConfiguracaoRestaurante.tipos_pedido_online_ativos,
        ConfiguracaoRestaurante.pedido_minimo,
        ConfiguracaoRestaurante.pedido_minimo_retirada,
        ConfiguracaoRestaurante.frete_gratis_valor,
        ConfiguracaoRestaurante.tipo_taxa_entrega,
        ConfiguracaoRestaurante.taxa_entrega_fixa,
        ConfiguracaoRestaurante.tabela_taxas_bairros,
        ConfiguracaoRestaurante.tabela_taxas_km,
        ConfiguracaoRestaurante.promocoes,
        ConfiguracaoRestaurante.recomendacoes_sacola_ids,
        ConfiguracaoRestaurante.destaque_cardapio_produto_id,
        ConfiguracaoRestaurante.cardapio_ativo_id,
        ConfiguracaoRestaurante.cardapios_adicionais_ids,
    )
    # Public capability depends only on the explicit customer-notice consent.
    # Never load private operator phone/session into public menu projections.
    # Only booleans are loaded. Private destinations and instance metadata
    # remain inaccessible to this public projection (raiseload).
    public_columns += (
        ConfiguracaoRestaurante.whatsapp_customer_notices_enabled,
        ConfiguracaoRestaurante.whatsapp_platform_managed,
        ConfiguracaoRestaurante.whatsapp_platform_customer_allowed,
    )
    return db.query(ConfiguracaoRestaurante).options(
        load_only(*public_columns, raiseload=True),
        raiseload(ConfiguracaoRestaurante.restaurante),
        raiseload(ConfiguracaoRestaurante.cardapio_ativo),
    ).filter(ConfiguracaoRestaurante.restaurante_id == restaurante_id).first()


def _public_restaurant_payload(
    restaurante: Restaurante,
    configuracao: Optional[ConfiguracaoRestaurante] = None,
    pagamento_online_ativo: bool = False,
    beneficios: Optional[dict[str, bool]] = None,
    documento_pix_obrigatorio: bool = False,
    pix_proprio: bool = False,
    cardapio_ativo_id: Optional[str] = None,
    cardapio_ativo_nome: Optional[str] = None,
    qa_token: Optional[str] = None,
    *,
    display_name: Optional[str] = None,
    scheduled_orders_enabled: bool | None = None,
) -> dict:
    policy = evaluate_online_order_policy(restaurante, configuracao, qa_token=qa_token)
    next_opening = (
        next_schedule_opening(restaurante.horarios_funcionamento)
        if not policy.accepting_orders and policy.source == "schedule"
        else None
    )
    next_opening_label = (
        next_schedule_opening_label(restaurante.horarios_funcionamento)
        if next_opening is not None
        else None
    )
    return {
        "id": restaurante.id,
        "nome": display_name if display_name is not None else restaurante.nome,
        "slug": restaurante.slug,
        "logo_url": restaurante.logo_url or restaurante.cardapio_logo_path,
        "banner_url": restaurante.banner_url or restaurante.cardapio_banner_path,
        "subtitulo": restaurante.subtitulo,
        "sobre_nos": restaurante.sobre_nos,
        "endereco": restaurante.endereco,
        "google_maps_url": restaurante.google_maps_url,
        "status_override": restaurante.status_override,
        "aceitando_pedidos": policy.accepting_orders,
        "aceitando_agendamentos": accepts_scheduled_orders(
            restaurante, policy=policy, scheduled_orders_enabled=scheduled_orders_enabled,
        ),
        "motivo_indisponibilidade": policy.reason,
        "origem_disponibilidade": policy.source,
        "proxima_abertura": next_opening.isoformat() if next_opening is not None else None,
        "proxima_abertura_texto": next_opening_label,
        "socials": restaurante.socials,
        "horarios_funcionamento": restaurante.horarios_funcionamento,
        "formas_pagamento_aceitas": restaurante.formas_pagamento_aceitas,
        "pagamento_online_ativo": pagamento_online_ativo,
        "documento_pix_obrigatorio": documento_pix_obrigatorio,
        "pix_proprio": pix_proprio,
        "beneficios": beneficios or {"coupons": False, "loyalty": False, "cashback": False},
        "conta_cliente_obrigatoria": bool(settings.CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS),
        "avisos_whatsapp_disponiveis": customer_notices_enabled(restaurante.id, configuracao),
        "tipos_pedido_ativos": online_order_types(configuracao),
        "delivery_ativo": configuracao.delivery_ativo is not False if configuracao else True,
        "cor_primaria": restaurante.cor_primaria,
        "cor_fundo": restaurante.cor_fundo,
        "tema_cardapio": restaurante.tema_cardapio,
        "pedido_minimo": float(configuracao.pedido_minimo or 0.0) if configuracao and configuracao.pedido_minimo is not None else 0.0,
        "pedido_minimo_retirada": bool(getattr(configuracao, "pedido_minimo_retirada", False)) if configuracao else False,
        "frete_gratis_valor": float(configuracao.frete_gratis_valor or 0.0) if configuracao and configuracao.frete_gratis_valor is not None else 0.0,
        "tipo_taxa_entrega": configuracao.tipo_taxa_entrega if configuracao and configuracao.tipo_taxa_entrega else "fixa",
        "taxa_entrega_fixa": float(configuracao.taxa_entrega_fixa) if configuracao and configuracao.taxa_entrega_fixa is not None else None,
        "tabela_taxas_bairros": public_delivery_areas(
            restaurante.id, configuracao.tabela_taxas_bairros if configuracao else []
        ),
        "tabela_taxas_km": configuracao.tabela_taxas_km if configuracao and configuracao.tabela_taxas_km else [],
        "taxa_entrega_padrao": float(configuracao.taxa_entrega_fixa) if configuracao and configuracao.taxa_entrega_fixa is not None else None,
        "cardapio_ativo_id": cardapio_ativo_id or (getattr(configuracao, "cardapio_ativo_id", None) if configuracao else None),
        "cardapio_ativo_nome": cardapio_ativo_nome,
        "recomendacoes_sacola_ids": configuracao.recomendacoes_sacola_ids if configuracao else None,
        "destaque_cardapio_produto_id": configuracao.destaque_cardapio_produto_id if configuracao else None,
    }


def _public_category_payload(category: Categoria) -> dict:
    return {
        "id": category.id,
        "nome": category.nome,
        "ordem_exibicao": category.ordem_exibicao,
    }


def _public_product_payload(
    product: Produto, modifier_groups: Optional[list[dict]] = None,
    *, marmitaria: bool = False, family_metadata: dict | None = None,
    active_item_discount: dict | None = None,
) -> dict:
    resolved_offer = resolve_effective_product_offer(product, active_item_discount)
    promo_price = resolved_offer.promo_price
    group_terms = [
        modifier_group_terms(
            group["id"], group["tipo"], group["min_selecoes"], group["max_selecoes"],
            group.get("modo_selecao"), group.get("regra_preco_meio_a_meio"),
        )
        for group in modifier_groups or ()
    ]
    return {
        "id": product.id,
        "nome": product.nome,
        "descricao": product.descricao or "",
        "preco": float(product.preco) if product.preco is not None else 0.0,
        "destaque": bool(getattr(product, "destaque", False)),
        "selo": getattr(product, "selo", None),
        "preco_promocional": float(promo_price) if promo_price is not None else None,
        "em_oferta": resolved_offer.em_oferta,
        "oferta_selo": resolved_offer.oferta_selo,
        "oferta_fim_em": resolved_offer.oferta_fim_em,
        "oferta_id": resolved_offer.oferta_id,
        "oferta_nome": resolved_offer.oferta_nome,
        "imagem_url": product.imagem or "",
        "imagens_galeria": product.imagens_galeria or [],
        "categoria_id": product.categoria_id,
        "cardapio_id": product.cardapio_id,
        "grupos_modificadores": modifier_groups or [],
        "revisao_checkout": product_review(
            product.restaurante_id, product.id, resolved_offer.effective_price, group_terms,
        ),
        "marmitaria": marmitaria,
        "ordem_exibicao": product.ordem_exibicao,
        "familia_id": product.familia_id,
        "variacao_rotulo": product.variacao_rotulo,
        **(family_metadata or {}),
    }


@router.get("/config", response_model=CardapioPublicRestaurantResponse)
@router.get("/", response_model=CardapioPublicRestaurantResponse)
def obter_config_cardapio_digital(
    request: Request,
    restaurante_id: Optional[str] = None,
    slug: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Optional[Usuario] = Depends(get_current_garcom_optional)
):
    """Retorna as configurações whitelabel do restaurante resolvido."""
    qa_token = (
        request.headers.get("X-Koma-QA-Token")
        or request.query_params.get("qa_token")
        or ""
    ).strip() or None
    with public_tenant_scope(
        restaurante_id, slug, db, current_user, fast_numeric_id=True
    ) as rest_id:
        restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
        if not restaurante:
            raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
        configuracao = _public_configuration(db, rest_id)
        pagamento_online_ativo, documento_pix_obrigatorio, pix_proprio = OnlinePaymentService.public_payment_capabilities(db, rest_id, include_direct=True)
        cardapio_ativo_id = getattr(configuracao, "cardapio_ativo_id", None) if configuracao else None
        cardapio_ativo_nome = None
        if cardapio_ativo_id:
            cardapio_ativo_nome = db.query(Cardapio.nome).filter(
                Cardapio.restaurante_id == rest_id,
                Cardapio.id == cardapio_ativo_id,
            ).scalar()
        beneficios, scheduled_orders_enabled = _public_benefit_capabilities(db, rest_id, restaurante.plano)
        return _public_restaurant_payload(
            restaurante, configuracao, pagamento_online_ativo,
            beneficios,
            scheduled_orders_enabled=scheduled_orders_enabled,
            documento_pix_obrigatorio=documento_pix_obrigatorio,
            pix_proprio=pix_proprio,
            cardapio_ativo_id=cardapio_ativo_id,
            cardapio_ativo_nome=cardapio_ativo_nome,
            qa_token=qa_token,
        )


@router.get("/categorias")
def obter_categorias_cardapio_digital(
    restaurante_id: Optional[str] = None,
    slug: Optional[str] = None,
    db: Session = Depends(get_db)
):
    """Retorna as categorias ativas do tenant para o cardápio digital."""
    with public_tenant_scope(restaurante_id, slug, db) as rest_id:
        configuracao = _public_configuration(db, rest_id)
        cat_query = db.query(Produto.categoria_id).filter(
            Produto.restaurante_id == rest_id,
            Produto.ativo.is_(True),
            Produto.somente_promocao.is_(False),
        )
        if configuracao and configuracao.cardapio_ativo_id:
            cat_query = cat_query.filter(matches_any_menu([configuracao.cardapio_ativo_id, *(configuracao.cardapios_adicionais_ids or [])]))
        active_category_ids = {row[0] for row in cat_query.distinct().all()}
        categorias = db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
        categorias_com_produtos = [category for category in categorias if category.id in active_category_ids]
        niche = resolve_restaurant_niche(db, rest_id)
        return [_public_category_payload(category) for category in _ordered_categories(categorias_com_produtos, niche=niche)]


@router.get("/produtos")
def obter_produtos_cardapio_digital(
    restaurante_id: Optional[str] = None,
    slug: Optional[str] = None,
    db: Session = Depends(get_db)
):
    """Retorna produtos ativos vendidos avulsos, não componentes exclusivos."""
    with public_tenant_scope(restaurante_id, slug, db) as rest_id:
        configuracao = _public_configuration(db, rest_id)
        prod_query = db.query(Produto).filter(
            Produto.restaurante_id == rest_id,
            Produto.ativo.is_(True),
            Produto.somente_promocao.is_(False),
        )
        if configuracao and configuracao.cardapio_ativo_id:
            prod_query = prod_query.filter(matches_any_menu([configuracao.cardapio_ativo_id, *(configuracao.cardapios_adicionais_ids or [])]))
        produtos = prod_query.all()
        produtos = _ordered_products(produtos)
        modifier_payloads = effective_modifier_payloads_by_product(db, rest_id, produtos)
        family_metadata = family_metadata_for_products(db, rest_id, produtos)
        is_marmitaria_tenant = marmitaria_enabled(db, rest_id)
        categorias = db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
        categories_by_id = {cat.id: cat for cat in categorias}

        def is_product_marmita(p: Produto) -> bool:
            if not is_marmitaria_tenant:
                return False
            if configuracao and configuracao.cardapio_ativo_id:
                cat = categories_by_id.get(p.categoria_id)
                return bool(p.marmitaria_tamanho or (cat and size_category(cat)))
            return True

        active_discounts = active_item_discounts_by_product(configuracao, produtos)

        return [
            {
                **_public_product_payload(
                    product,
                    modifier_payloads.get(str(product.id), []),
                    marmitaria=is_product_marmita(product),
                    family_metadata=family_metadata.get(str(product.id)),
                    active_item_discount=active_discounts.get(str(product.id)),
                ),
                "ativo": True,
            }
            for product in produtos
        ]


@router.get("/public", response_model=CardapioPublicResponse)
def obter_cardapio_publico(
    request: Request,
    response: Response,
    restaurante_id: Optional[str] = None,
    slug: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Optional[Usuario] = Depends(get_current_garcom_optional),
):
    """Snapshot público único: restaurante, categorias, produtos e complementos efetivos."""
    with public_tenant_scope(
        restaurante_id, slug, db, current_user, fast_numeric_id=True
    ) as rest_id:
        restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
        if not restaurante:
            raise HTTPException(status_code=404, detail="Restaurante não encontrado.")

        configuracao = _public_configuration(db, rest_id)
        pagamento_online_ativo, documento_pix_obrigatorio, pix_proprio = OnlinePaymentService.public_payment_capabilities(db, rest_id, include_direct=True)
        cardapio_ativo_id = getattr(configuracao, "cardapio_ativo_id", None) if configuracao else None
        cardapio_ativo_nome = None
        if cardapio_ativo_id:
            cardapio_ativo_nome = db.query(Cardapio.nome).filter(
                Cardapio.restaurante_id == rest_id,
                Cardapio.id == cardapio_ativo_id,
            ).scalar()
        categorias = db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
        categories_by_id = {cat.id: cat for cat in categorias}

        prod_query = db.query(Produto).filter(
            Produto.restaurante_id == rest_id,
            Produto.ativo.is_(True),
        )
        if configuracao and configuracao.cardapio_ativo_id:
            prod_query = prod_query.filter(matches_any_menu([configuracao.cardapio_ativo_id, *(configuracao.cardapios_adicionais_ids or [])]))

        produtos = prod_query.all()
        produtos = _ordered_products(produtos)
        modifier_payloads = effective_modifier_payloads_by_product(db, rest_id, produtos)
        family_metadata = family_metadata_for_products(db, rest_id, produtos)
        profile_key = db.query(RestauranteOperationProfile.profile_key).filter(
            RestauranteOperationProfile.restaurante_id == rest_id,
        ).scalar()
        is_marmitaria_tenant = profile_key == "marmitaria"

        def is_product_marmita(p: Produto) -> bool:
            if not is_marmitaria_tenant:
                return False
            if configuracao and configuracao.cardapio_ativo_id:
                cat = categories_by_id.get(p.categoria_id)
                return bool(p.marmitaria_tamanho or (cat and size_category(cat)))
            return True

        # Os produtos exclusivos só são disponibilizados às etapas de ofertas ativas.
        products_regular = [product for product in produtos if not product.somente_promocao]
        active_offers = active_promotions(configuracao, produtos)
        active_discounts = active_item_discounts_by_product(configuracao, produtos)
        referenced_special_ids = {
            str(pid) for offer in active_offers for slot in offer['componentes'] for pid in slot
        }
        exclusive_parts = [product for product in produtos if product.somente_promocao and str(product.id) in referenced_special_ids]

        # Categorias sem produtos avulsos não aparecem no cardápio online.
        active_category_ids = {product.categoria_id for product in products_regular}
        categorias_com_produtos = [category for category in categorias if category.id in active_category_ids]
        niche = resolve_restaurant_niche(
            db,
            rest_id,
            loaded_profile_key=profile_key,
            fallback_niche=getattr(configuracao, "nicho", None) if configuracao else None,
        )
        categorias_ordenadas = _ordered_categories(categorias_com_produtos, niche=niche)

        qa_token = (
            request.headers.get("X-Koma-QA-Token")
            or request.query_params.get("qa_token")
            or ""
        ).strip() or None
        from ..services.restaurant_provisioning import validate_operational_qa_token
        qa_mode_active = bool(qa_token and validate_operational_qa_token(db, rest_id, qa_token))

        beneficios, scheduled_orders_enabled = _public_benefit_capabilities(db, rest_id, restaurante.plano)
        payload = {
            "restaurante": _public_restaurant_payload(
                restaurante,
                configuracao,
                pagamento_online_ativo,
                beneficios,
                scheduled_orders_enabled=scheduled_orders_enabled,
                documento_pix_obrigatorio=documento_pix_obrigatorio,
                pix_proprio=pix_proprio,
                cardapio_ativo_id=cardapio_ativo_id,
                cardapio_ativo_nome=cardapio_ativo_nome,
                qa_token=qa_token,
                display_name=restaurant_display_name(restaurante),
            ),
            "categorias": [
                _public_category_payload(category)
                for category in categorias_ordenadas
            ],
            "produtos": [
                _public_product_payload(
                    product,
                    modifier_payloads.get(str(product.id), []),
                    marmitaria=is_product_marmita(product),
                    family_metadata=family_metadata.get(str(product.id)),
                    active_item_discount=active_discounts.get(str(product.id)),
                )
                for product in products_regular
            ],
            "produtos_promocionais": [
                _public_product_payload(
                    product,
                    modifier_payloads.get(str(product.id), []),
                    marmitaria=is_product_marmita(product),
                    family_metadata=family_metadata.get(str(product.id)),
                    active_item_discount=active_discounts.get(str(product.id)),
                ) for product in exclusive_parts
            ],
            "promocoes": [
                {**offer, "revisao_checkout": promotion_review(rest_id, offer)} for offer in active_offers
            ],
            "revisao_checkout_versao": 1,
            "promocao_composicao_explicita": True,
            "modo_homologacao_qa": qa_mode_active,
        }
        if qa_mode_active:
            payload["restaurante"].update({
                "conta_cliente_obrigatoria": False,
                "pagamento_online_ativo": False,
                "pix_proprio": False,
                "avisos_whatsapp_disponiveis": False,
            })
        elif qa_token and qa_token.partition(".")[0] == str(rest_id):
            payload["restaurante"].update({
                "aceitando_pedidos": False,
                "origem_disponibilidade": "qa_expired",
                "motivo_indisponibilidade": "Este link de teste expirou. Abra um novo link no Caixa.",
            })
        canonical_bytes = json.dumps(
            payload,
            sort_keys=True,
            separators=(",", ":"),
            default=str,
            ensure_ascii=False,
        ).encode("utf-8")
        etag = f'W/"{hashlib.sha256(canonical_bytes).hexdigest()[:16]}"'
        if qa_token or qa_mode_active:
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["Vary"] = "X-Koma-QA-Token"
            return payload

        cache_control = "public, max-age=15, stale-while-revalidate=60"
        if_none_match = (request.headers.get("if-none-match") or "").strip()
        if if_none_match and (
            if_none_match == etag
            or if_none_match == etag[2:]
            or etag in {tag.strip() for tag in if_none_match.split(",")}
        ):
            return Response(
                status_code=status.HTTP_304_NOT_MODIFIED,
                headers={"ETag": etag, "Cache-Control": cache_control},
            )
        response.headers["ETag"] = etag
        response.headers["Cache-Control"] = cache_control
        response.headers["Vary"] = "X-Koma-QA-Token"
        return payload


@router.post("/delivery/quote", response_model=DeliveryFeeQuoteResponse)
def quote_delivery_by_location(
    payload: DeliveryFeeQuoteRequest,
    restaurante_id: Optional[str] = None,
    slug: Optional[str] = None,
    db: Session = Depends(get_db),
):
    """Cota entrega por distância usando apenas coordenadas e matemática local."""
    with public_tenant_scope(restaurante_id, slug, db) as rest_id:
        restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
        configuracao = db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == rest_id
        ).first()
        if not restaurante or not configuracao:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Configurações de entrega não encontradas.",
            )
        if configuracao.tipo_taxa_entrega != "distancia":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A cobrança por distância não está ativa para este restaurante.",
            )

        try:
            fee, distance_km = resolve_distance_delivery_fee(
                configuracao.tabela_taxas_km or [],
                origin_latitude=restaurante.latitude,
                origin_longitude=restaurante.longitude,
                destination_latitude=payload.latitude,
                destination_longitude=payload.longitude,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

        free_shipping = bool(
            configuracao.frete_gratis_valor
            and float(configuracao.frete_gratis_valor) > 0
            and payload.subtotal >= float(configuracao.frete_gratis_valor)
        )
        if free_shipping:
            fee = fee * 0

        return {
            "available": True,
            "fee": float(fee),
            "distance_km": distance_km,
            "used_fallback": distance_km is None,
            "free_shipping": free_shipping,
            "message": (
                "Taxa mínima aplicada porque não foi possível calcular a distância."
                if distance_km is None
                else None
            ),
        }


@router.post("/assets/product/{produto_id}")
async def upload_product_asset(
    produto_id: str,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Publica uma única foto do produto no storage do tenant autenticado."""
    del current_user
    rest_id = require_tenant_id()
    produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")

    content_type = file.content_type or ""
    try:
        content = await file.read(MAX_ASSET_SIZE + 1)
    finally:
        await file.close()
    if len(content) > MAX_ASSET_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O arquivo excede o limite máximo de 5 MB.",
        )
    extension = _validate_asset_content(content_type, content)

    # Release the read transaction before CPU work and the external Storage request.
    db.rollback()
    optimized = await _prepare_public_image(content, "products")
    content, content_type, extension = optimized.content, optimized.content_type, optimized.extension

    object_path = f"{rest_id}/products/{uuid.uuid4().hex}.{extension}"
    storage_url = _supabase_storage_url()
    upload_url = (
        f"{storage_url}/storage/v1/object/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    try:
        async with httpx.AsyncClient(timeout=20.0, trust_env=False) as client:
            response = await client.post(
                upload_url,
                headers=_supabase_storage_headers(content_type),
                content=content,
            )
    except httpx.HTTPError as exc:
        logger.warning(
            "Falha de rede ao enviar foto do produto %s do restaurante %s: %s.",
            produto_id,
            rest_id,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        ) from exc

    if response.status_code not in {status.HTTP_200_OK, status.HTTP_201_CREATED}:
        logger.warning(
            "Storage rejeitou foto do produto %s do restaurante %s com HTTP %s.",
            produto_id,
            rest_id,
            response.status_code,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        )

    public_url = (
        f"{storage_url}/storage/v1/object/public/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id, Produto.id == produto_id,
    ).populate_existing().with_for_update().first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    produto.imagem = public_url
    produto.imagens_galeria = []
    db.commit()
    db.refresh(produto)

    # The database lifecycle trigger retains replaced references for seven days.
    notify_catalog_update(background_tasks, "Foto do produto atualizada", rest_id)
    return {
        "id": produto.id,
        "imagem": produto.imagem,
        "imagens_galeria": [],
    }


@router.post("/assets/promotion")
async def upload_promotion_asset(
    file: UploadFile = File(...),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Publica uma foto de promoção no storage do tenant autenticado."""
    del current_user
    rest_id = require_tenant_id()
    content_type = file.content_type or ""
    try:
        content = await file.read(MAX_ASSET_SIZE + 1)
    finally:
        await file.close()
    if len(content) > MAX_ASSET_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O arquivo excede o limite máximo de 5 MB.",
        )
    extension = _validate_asset_content(content_type, content)
    optimized = await _prepare_public_image(content, "products")
    content, content_type, extension = optimized.content, optimized.content_type, optimized.extension

    object_path = f"{rest_id}/promotion/{uuid.uuid4().hex}.{extension}"
    storage_url = _supabase_storage_url()
    upload_url = (
        f"{storage_url}/storage/v1/object/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    try:
        async with httpx.AsyncClient(timeout=20.0, trust_env=False) as client:
            response = await client.post(
                upload_url,
                headers=_supabase_storage_headers(content_type),
                content=content,
            )
    except httpx.HTTPError as exc:
        logger.warning(
            "Falha de rede ao enviar foto de promoção do restaurante %s: %s.",
            rest_id,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        ) from exc

    if response.status_code not in {status.HTTP_200_OK, status.HTTP_201_CREATED}:
        logger.warning(
            "Storage rejeitou foto de promoção do restaurante %s com HTTP %s.",
            rest_id,
            response.status_code,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        )

    public_url = (
        f"{storage_url}/storage/v1/object/public/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    return {"url": public_url}


@router.delete("/assets/product/{produto_id}")
async def delete_product_asset(
    produto_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Remove a foto do produto sem afetar itens de outros tenants."""
    del current_user
    rest_id = require_tenant_id()
    produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")

    produto.imagem = ""
    produto.imagens_galeria = []
    db.commit()
    db.refresh(produto)

    # Removal clears the public reference immediately. The durable lifecycle queue
    # retires all removed primary/gallery URLs; shared objects remain protected.
    notify_catalog_update(background_tasks, "Foto do produto removida", rest_id)
    return {
        "id": produto.id,
        "imagem": "",
        "imagens_galeria": [],
    }


async def _store_cardapio_image(file: UploadFile, rest_id: int, asset_type: str) -> tuple[str, str]:
    content_type = file.content_type or ""
    try:
        content = await file.read(MAX_ASSET_SIZE + 1)
    finally:
        await file.close()
    if len(content) > MAX_ASSET_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O arquivo excede o limite máximo de 5 MB.",
        )
    _validate_asset_content(content_type, content)

    optimized = await _prepare_public_image(content, asset_type)
    content, content_type, extension = optimized.content, optimized.content_type, optimized.extension

    object_path = f"{rest_id}/{asset_type}/{uuid.uuid4().hex}.{extension}"
    storage_url = _supabase_storage_url()
    upload_url = (
        f"{storage_url}/storage/v1/object/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    try:
        async with httpx.AsyncClient(timeout=20.0, trust_env=False) as client:
            response = await client.post(
                upload_url,
                headers=_supabase_storage_headers(content_type),
                content=content,
            )
    except httpx.HTTPError as exc:
        logger.warning(
            "Falha de rede ao enviar %s do restaurante %s: %s.",
            asset_type,
            rest_id,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        ) from exc

    if response.status_code not in {status.HTTP_200_OK, status.HTTP_201_CREATED}:
        logger.warning(
            "Storage rejeitou upload de %s do restaurante %s com HTTP %s.",
            asset_type,
            rest_id,
            response.status_code,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível armazenar a imagem.",
        )

    public_url = (
        f"{storage_url}/storage/v1/object/public/cardapio-assets/"
        f"{quote(object_path, safe='/')}"
    )
    return object_path, public_url


def _appearance_asset_refs(restaurant: Restaurante, kind: str) -> tuple[str | None, str | None]:
    return getattr(restaurant, f"{kind}_url"), getattr(restaurant, f"cardapio_{kind}_path")


def _set_appearance_asset(restaurant: Restaurante, kind: str, path: str | None, url: str | None) -> None:
    setattr(restaurant, f"{kind}_url", url)
    setattr(restaurant, f"cardapio_{kind}_path", path)


def _appearance_asset_conflict() -> HTTPException:
    return HTTPException(409, "A imagem mudou em outro acesso. Recarregue antes de continuar.")


@router.post(
    "/assets/{asset_type}",
    response_model=RestauranteConfigResponse,
)
async def upload_cardapio_asset(
    asset_type: str,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Alias legado para aplicar uma imagem, sem sobrescrever troca concorrente."""
    del current_user
    if asset_type not in {"logo", "banner"}:
        raise HTTPException(status_code=404, detail="Tipo de imagem não encontrado.")

    rest_id = require_tenant_id()
    restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().first()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    previous = _appearance_asset_refs(restaurant, asset_type)
    db.rollback()
    object_path, public_url = await _store_cardapio_image(file, rest_id, asset_type)
    committing = False
    try:
        restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().with_for_update().first()
        if restaurant is None:
            raise HTTPException(404, "Restaurante não encontrado.")
        if previous != _appearance_asset_refs(restaurant, asset_type):
            raise _appearance_asset_conflict()
        _set_appearance_asset(restaurant, asset_type, object_path, public_url)
        db.flush()
        result = RestauranteConfigResponse.model_validate(restaurant)
        committing = True
        db.commit()
    except Exception:
        db.rollback()
        if not committing:
            await _delete_storage_object_best_effort(object_path, rest_id, asset_type)
        raise
    old_url, old_path = previous
    previous_object_path = _storage_object_path(old_url or old_path, rest_id, asset_type)
    if previous_object_path and previous_object_path != object_path:
        await _delete_storage_object_best_effort(previous_object_path, rest_id, asset_type)
    notify_cardapio_config_update(background_tasks, rest_id)
    return result


@router.delete(
    "/assets/{asset_type}",
    response_model=RestauranteConfigResponse,
)
async def delete_cardapio_asset(
    asset_type: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Alias legado de remoção explícita; não apaga nova referência concorrente."""
    del current_user
    if asset_type not in {"logo", "banner"}:
        raise HTTPException(status_code=404, detail="Tipo de imagem não encontrado.")

    rest_id = require_tenant_id()
    restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().first()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    previous = _appearance_asset_refs(restaurant, asset_type)
    old_url, old_path = previous
    object_path = _storage_object_path(old_url or old_path, rest_id, asset_type)
    db.rollback()
    if object_path:
        delete_url = f"{_supabase_storage_url()}/storage/v1/object/cardapio-assets"
        try:
            async with httpx.AsyncClient(timeout=20.0, trust_env=False) as client:
                response = await client.request(
                    "DELETE",
                    delete_url,
                    headers=_supabase_storage_headers(),
                    json={"prefixes": [object_path]},
                )
        except httpx.HTTPError as exc:
            logger.warning(
                "Falha de rede ao remover %s do restaurante %s: %s.",
                asset_type, rest_id, type(exc).__name__,
            )
            raise HTTPException(502, "Não foi possível remover a imagem.") from exc
        if response.status_code not in {200, 204, 404}:
            logger.warning(
                "Storage rejeitou remoção de %s do restaurante %s com HTTP %s.",
                asset_type, rest_id, response.status_code,
            )
            raise HTTPException(502, "Não foi possível remover a imagem.")

    restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().with_for_update().first()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    if previous != _appearance_asset_refs(restaurant, asset_type):
        raise _appearance_asset_conflict()
    _set_appearance_asset(restaurant, asset_type, None, None)
    db.flush()
    result = RestauranteConfigResponse.model_validate(restaurant)
    db.commit()
    notify_cardapio_config_update(background_tasks, rest_id)
    return result


@router.post("/publish", response_model=RestauranteConfigResponse)
async def publish_store_appearance(
    background_tasks: BackgroundTasks,
    config: str = Form(...),
    logo: UploadFile | None = File(None),
    banner: UploadFile | None = File(None),
    remove_logo: bool = Form(False),
    remove_banner: bool = Form(False),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Stage new objects, then publish their references and profile in one transaction."""
    del current_user
    from pydantic import ValidationError
    try:
        update = StoreAppearanceUpdate.model_validate_json(config)
    except ValidationError as exc:
        raise HTTPException(422, "Configuração de publicação inválida.") from exc
    allowed = {"original", "nome", "subtitulo", "sobre_nos", "endereco", "google_maps_url", "socials", "cor_primaria", "cor_fundo", "tema_cardapio"}
    if update.original is None or update.model_fields_set - allowed:
        raise HTTPException(422, "Confira os dados originais de Loja e aparência antes de publicar.")
    if (logo is not None and remove_logo) or (banner is not None and remove_banner):
        raise HTTPException(422, "Escolha trocar ou remover cada imagem.")
    rest_id = require_tenant_id()
    restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().first()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    assert_appearance_original(restaurant, update.original)
    # Check the profile before Storage I/O, then release the read transaction.
    apply_restaurant_profile_update(restaurant, update)
    db.rollback()
    staged: dict[str, tuple[str, str]] = {}
    committing = False
    try:
        for kind, file in (("logo", logo), ("banner", banner)):
            if file is not None:
                staged[kind] = await _store_cardapio_image(file, rest_id, kind)
        restaurant = db.query(Restaurante).filter_by(id=rest_id).populate_existing().with_for_update().first()
        if restaurant is None:
            raise HTTPException(404, "Restaurante não encontrado.")
        assert_appearance_original(restaurant, update.original)
        apply_restaurant_profile_update(restaurant, update)
        for kind, remove in (("logo", remove_logo), ("banner", remove_banner)):
            if kind not in staged and not remove:
                continue
            path, url = staged[kind] if kind in staged else (None, None)
            _set_appearance_asset(restaurant, kind, path, url)
        db.flush()
        result = RestauranteConfigResponse.model_validate(restaurant)
        committing = True
        db.commit()
    except Exception:
        db.rollback()
        # A failed COMMIT may have reached the server. Never delete a possibly active object.
        if not committing:
            for kind, (path, _url) in staged.items():
                await _delete_storage_object_best_effort(path, rest_id, kind)
        raise
    notify_cardapio_config_update(background_tasks, rest_id)
    # A versão anterior ainda pode ser lida do cache público. Só limpe objetos
    # nunca publicados neste fluxo; a retirada física precisa respeitar a janela
    # de cache e referências históricas.
    return result


@router.put("/config", response_model=RestauranteConfigResponse)
@router.post("/config", response_model=RestauranteConfigResponse)
@router.put("/", response_model=RestauranteConfigResponse)
@router.post("/", response_model=RestauranteConfigResponse)
def atualizar_config_cardapio_digital(
    config_in: StoreAppearanceUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Atualiza e persiste as configurações whitelabel do tenant autenticado."""
    rest_id = (
        getattr(current_user, "restaurante_id", None)
        or getattr(current_user, "tenant_id", None)
        or current_restaurante_id.get()
    )
    if not rest_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Restaurante não identificado na sessão do usuário.",
        )

    restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).populate_existing().with_for_update().first()
    if not restaurante:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado para atualização.",
        )

    assert_appearance_original(restaurante, config_in.original)
    apply_restaurant_profile_update(restaurante, config_in)
    db.commit()
    db.refresh(restaurante)
    notify_cardapio_config_update(background_tasks, int(rest_id))
    return restaurante


PromotionType = Literal["combo", "compre_ganhe", "desconto_item"]


class PromotionConfigInput(BaseModel):
    nome: str = Field(min_length=4, max_length=90)
    descricao: str = Field(default="", max_length=240)
    imagem_url: str | None = Field(default=None, max_length=500)
    tipo: PromotionType = "combo"
    brinde_nome: str | None = Field(default=None, max_length=90)
    preco: Decimal = Field(ge=0, le=100000, max_digits=8, decimal_places=2)
    # Cada slot contém um ou mais IDs aceitáveis: G + (bebida A ou B), 1..4 slots conforme tipo.
    componentes: list[list[str]] = Field(min_length=1, max_length=4)
    # Quantidade exigida por slot (opcional; ausente assume [1, ..., 1]).
    quantidades: list[StrictInt] | None = None
    ativo: bool = False
    inicio_em: datetime | None = None
    fim_em: datetime | None = None
    fuso_horario: str = Field(default="America/Fortaleza", max_length=64)

    model_config = ConfigDict(extra="forbid")


def _promotion_authorized_config(
    db: Session, *, for_update: bool = True,
) -> tuple[int, ConfiguracaoRestaurante]:
    rest_id = require_tenant_id()
    # ConfiguracaoRestaurante.restaurante usa lazy='joined' por padrão.
    # FOR UPDATE sem OF em LEFT OUTER JOIN falha no PostgreSQL (NotSupportedError).
    # A leitura nunca precisa bloquear; somente a escrita bloqueia a linha do tenant.
    query = db.query(ConfiguracaoRestaurante).options(
        lazyload(ConfiguracaoRestaurante.restaurante),
    ).filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
    if for_update:
        query = query.with_for_update(of=ConfiguracaoRestaurante)
    config = query.first()
    if config is None:
        raise HTTPException(status_code=409, detail="Configure o restaurante antes de cadastrar promoções.")
    return rest_id, config


def _validate_promotion_input(db: Session, rest_id: int, offer: PromotionConfigInput) -> dict:
    try:
        ZoneInfo(offer.fuso_horario)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(status_code=422, detail="Fuso horário inválido.")
    for value in (offer.inicio_em, offer.fim_em):
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise HTTPException(status_code=422, detail="Informe data e horário com fuso horário.")
    if offer.inicio_em and offer.fim_em and offer.fim_em <= offer.inicio_em:
        raise HTTPException(status_code=422, detail="O encerramento deve ser posterior ao início.")

    tipo = offer.tipo
    brinde_nome = normalize_gift_name(offer.brinde_nome)
    slot_count = len(offer.componentes)
    if tipo == "combo":
        if not (2 <= slot_count <= 4):
            raise HTTPException(status_code=422, detail="Combo precisa de 2 a 4 etapas.")
        if brinde_nome is not None:
            raise HTTPException(
                status_code=422,
                detail="Brinde textual só é permitido em promoções Compre e Ganhe.",
            )
    elif tipo == "compre_ganhe":
        if slot_count == 1:
            if brinde_nome is None:
                raise HTTPException(
                    status_code=422,
                    detail="Informe o nome do brinde ou adicione o produto brinde do cardápio.",
                )
        elif slot_count == 2:
            if brinde_nome is not None:
                raise HTTPException(
                    status_code=422,
                    detail="Escolha um produto do cardápio como brinde ou informe o nome do brinde, não ambos.",
                )
        else:
            raise HTTPException(
                status_code=422,
                detail="Compre e Ganhe aceita 1 etapa (com brinde textual) ou 2 etapas (item principal + produto brinde).",
            )
    elif tipo == "desconto_item":
        if slot_count != 1:
            raise HTTPException(status_code=422, detail="Desconto em item aceita exatamente 1 etapa.")
        if brinde_nome is not None:
            raise HTTPException(
                status_code=422,
                detail="Brinde textual só é permitido em promoções Compre e Ganhe.",
            )

    if offer.quantidades is None:
        normalized_quantidades = [1] * slot_count
    else:
        if len(offer.quantidades) != slot_count:
            raise HTTPException(
                status_code=422,
                detail="Informe uma quantidade para cada etapa da promoção.",
            )
        if any(type(q) is not int or q < 1 or q > MAX_SLOT_QUANTITY for q in offer.quantidades):
            raise HTTPException(
                status_code=422,
                detail=f"Cada etapa deve ter quantidade entre 1 e {MAX_SLOT_QUANTITY}.",
            )
        if sum(offer.quantidades) > MAX_PROMOTION_TOTAL_ITEMS:
            raise HTTPException(
                status_code=422,
                detail=f"O total de itens da promoção não pode exceder {MAX_PROMOTION_TOTAL_ITEMS}.",
            )
        normalized_quantidades = list(offer.quantidades)

    cleaned = []
    seen: set[str] = set()
    for ids in offer.componentes:
        normalized = list(dict.fromkeys(str(pid).strip() for pid in ids))
        if not normalized or any(not pid for pid in normalized) or len(normalized) > 12:
            raise HTTPException(status_code=422, detail="Cada etapa precisa de 1 a 12 produtos válidos.")
        if seen.intersection(normalized):
            raise HTTPException(status_code=422, detail="Um produto não pode ocupar duas etapas.")
        seen.update(normalized)
        cleaned.append(normalized)

    products = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id.in_(list(seen)),
    ).all()
    if len(products) != len(seen):
        raise HTTPException(status_code=422, detail="Todos os produtos devem existir neste restaurante.")
    if offer.ativo and any(not product.ativo for product in products):
        raise HTTPException(status_code=409, detail="Ative os produtos componentes antes de publicar esta oferta.")
    return {
        "nome": " ".join(offer.nome.split()),
        "descricao": offer.descricao.strip(),
        "imagem_url": (offer.imagem_url or "").strip() or None,
        "tipo": tipo,
        "brinde_nome": brinde_nome,
        "preco": float(money(offer.preco)),
        "componentes": cleaned,
        "quantidades": normalized_quantidades,
        "ativo": offer.ativo,
        "inicio_em": offer.inicio_em.astimezone(timezone.utc).isoformat() if offer.inicio_em else None,
        "fim_em": offer.fim_em.astimezone(timezone.utc).isoformat() if offer.fim_em else None,
        "fuso_horario": offer.fuso_horario,
    }


@router.get("/promocoes")
def listar_promocoes_admin(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rest_id, config = _promotion_authorized_config(db, for_update=False)
    products = db.query(Produto).filter(Produto.restaurante_id == rest_id).all()
    return {
        "perfil_marmitaria": marmitaria_enabled(db, rest_id),
        "promocoes": [
            {
                **entry,
                "tipo": normalize_promotion_type(entry),
                "brinde_nome": normalize_gift_name(entry.get("brinde_nome")),
                "quantidades": (
                    normalize_promotion_quantities(entry)
                    if normalize_promotion_quantities(entry) is not None
                    else entry.get("quantidades")
                ),
                "status": promotion_status(entry),
            }
            for entry in (config.promocoes or [])
        ],
        "produtos": [
            {"id": p.id, "nome": p.nome, "preco": float(p.preco), "ativo": bool(p.ativo),
             "tamanho": p.marmitaria_tamanho, "categoria_id": p.categoria_id,
             "somente_promocao": bool(p.somente_promocao),
             "destaque": bool(getattr(p, "destaque", False)),
             "selo": getattr(p, "selo", None),
             "preco_promocional": (
                 float(p.preco_promocional)
                 if getattr(p, "preco_promocional", None) is not None
                 else None
             )}
            for p in products
        ],
        "categorias": [
            {"id": category.id, "nome": category.nome}
            for category in db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
        ],
    }


@router.post("/promocoes", status_code=201)
def criar_promocao(
    data: PromotionConfigInput,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rest_id, config = _promotion_authorized_config(db)
    saved = _validate_promotion_input(db, rest_id, data)
    saved["id"] = f"promo-{uuid.uuid4().hex[:12]}"
    config.promocoes = [*(config.promocoes or []), saved]
    db.commit()
    notify_cardapio_config_update(background_tasks, rest_id)
    return saved


@router.put("/promocoes/{promotion_id}")
def atualizar_promocao(
    promotion_id: str,
    data: PromotionConfigInput,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rest_id, config = _promotion_authorized_config(db)
    current = config.promocoes or []
    if not any(entry.get("id") == promotion_id for entry in current):
        raise HTTPException(status_code=404, detail="Promoção não encontrada.")
    saved = _validate_promotion_input(db, rest_id, data)
    saved["id"] = promotion_id
    config.promocoes = [saved if entry.get("id") == promotion_id else entry for entry in current]
    db.commit()
    notify_cardapio_config_update(background_tasks, rest_id)
    return saved


@router.get("/cep/{cep}")
def consultar_cep_publico(cep: str, request: Request):
    """Consulta CEP com rate limit por IP, cache positivo/negativo e fallback ViaCEP -> BrasilAPI."""
    from ..services.client_ip import resolve_client_ip
    from ..services.public_geo_cache import check_public_geo_rate_limit, lookup_postal_code_cached

    client_ip = resolve_client_ip(request)
    allowed, retry_after = check_public_geo_rate_limit("cep", client_ip, limit=30, window_seconds=60.0)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Muitas consultas de CEP. Aguarde alguns segundos e tente novamente.",
            headers={"Retry-After": str(retry_after)},
        )

    result = lookup_postal_code_cached(cep)
    if not result:
        raise HTTPException(status_code=404, detail="CEP não encontrado ou indisponível no momento.")
    return result


@router.get("/localizacao")
def sugerir_localizacao_publica(lat: float, lon: float, request: Request):
    """Geocodificação reversa aproximada (~110 m) com rate limit por IP e cache positivo/negativo."""
    from ..services.client_ip import resolve_client_ip
    from ..services.public_geo_cache import check_public_geo_rate_limit, reverse_geocode_cached

    client_ip = resolve_client_ip(request)
    allowed, retry_after = check_public_geo_rate_limit("geo", client_ip, limit=20, window_seconds=60.0)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Muitas consultas de localização. Aguarde alguns segundos e escolha o bairro manualmente.",
            headers={"Retry-After": str(retry_after)},
        )

    result = reverse_geocode_cached(lat, lon)
    if not result:
        raise HTTPException(status_code=404, detail="Não foi possível identificar a região para estas coordenadas.")
    return result

