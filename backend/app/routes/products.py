from decimal import Decimal, ROUND_HALF_UP
import json
from fastapi import APIRouter, Depends, HTTPException, status, BackgroundTasks
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy.exc import IntegrityError
from typing import List, Optional, Union, Literal
from ..application.orders.pricing_loader import (
    effective_product_price,
    resolve_effective_product_offer,
)
from ..promotions import active_item_discounts_by_product, active_promotions
from ..catalog_menu_membership import matches_any_menu
from ..catalog_addons import (
    effective_modifier_payloads_by_product,
    lock_catalog,
    snapshot_required_modifier_feasibility,
    validate_feasible_required_modifier_groups,
)
from ..services.catalog_family_metadata import family_metadata_for_products
from ..services.catalog_draft_import import DraftRequest, prepare_draft, save_draft
from ..catalog_ordering import (
    LEGACY_CATEGORY_DISPLAY_ORDER as CATEGORY_DISPLAY_ORDER,
    ordered_categories,
    ordered_products,
    resolve_restaurant_niche,
)
from ..marmitaria_catalog import enabled as marmitaria_enabled, size_category, size_key
import uuid
from ..database import get_db, require_tenant_id
from ..models import ActivityLog, Produto, ProdutoCardapioExtra, Categoria, ObservacaoPredefinida, Usuario, Cardapio, ConfiguracaoRestaurante, GrupoModificador, ProdutoGrupoModificador
from ..security import get_current_user, require_permission
from ..schemas import (
    ProdutoResponse,
    ProdutoCreate,
    ProdutoUpdate,
    CategoriaResponse,
    CardapioResponse,
    CardapioCreate,
    CardapioUpdate,
    CardapiosListResponse,
)
from ..services.storage_paths import (
    normalize_gallery_references,
    validate_tenant_storage_reference,
)
from ..websocket_manager import manager
from .cardapio_popular import invalidate_popular_products_cache
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
import re
import unicodedata

router = APIRouter(
    prefix="/produtos",
    tags=["Produtos e Categorias"]
)


def _validate_product_media_fields(
    rest_id: int,
    imagem: str | None = None,
    imagens_galeria: list[str] | None = None,
) -> tuple[str | None, list[str] | None]:
    try:
        clean_image = (
            validate_tenant_storage_reference(imagem, rest_id, "products")
            if imagem is not None
            else None
        )
        clean_gallery = (
            normalize_gallery_references(imagens_galeria, rest_id, clean_image)
            if imagens_galeria is not None
            else None
        )
        return clean_image, clean_gallery
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


def notify_catalog_update(
    background_tasks: BackgroundTasks,
    message: str,
    restaurante_id: int,
) -> None:
    """Publica um único evento canônico para caixa, garçom e cardápio digital."""
    invalidate_popular_products_cache(restaurante_id)
    background_tasks.add_task(
        manager.broadcast,
        {"event": "catalog_updated", "message": message},
        restaurante_id,
    )

def ensure_marmitas_available(db, tenant, products):
    configured = [p for p in products if p.marmitaria_tamanho]
    if not configured:
        return
    effective = effective_modifier_payloads_by_product(db, tenant, configured)
    for product in configured:
        groups = effective.get(product.id, [])
        if not groups:
            raise HTTPException(409, "Configure as escolhas da marmita antes de disponibilizar para venda.")
        for group in groups:
            available = sum(option['ativo'] for option in group['opcoes'])
            minimum = group['min_selecoes']
            required = minimum if group.get('modo_selecao') == 'tipos' else min(minimum, 1)
            if available < required:
                raise HTTPException(409, "Faltam opções disponíveis para a composição da marmita.")


# ─── SCHEMAS (inline para evitar circular imports) ────────────────────────────
class CategoriaUpdate(BaseModel):
    nome: Optional[str] = None
    destino_impressao: Optional[str] = None  # "COZINHA" | "BAR" | "NENHUM"
    ordem_exibicao: Optional[int] = None

class CategoriaCreate(BaseModel):
    id: str
    nome: str
    destino_impressao: str = "COZINHA"
    ordem_exibicao: Optional[int] = None

class CategoriaOrdemItem(BaseModel):
    id: str
    ordem_exibicao: int

class CategoriasReordenarRequest(BaseModel):
    categoria_ids: Optional[List[str]] = None
    ordens: Optional[List[CategoriaOrdemItem]] = None

class ProdutoOrdemItem(BaseModel):
    id: str
    ordem_exibicao: int

class ProdutosReordenarRequest(BaseModel):
    produto_ids: Optional[List[str]] = None
    ordens: Optional[List[ProdutoOrdemItem]] = None

class ObservacaoCreate(BaseModel):
    categoria_id: str
    texto: str

class ObservacaoResponse(BaseModel):
    id: int
    categoria_id: str
    texto: str
    model_config = ConfigDict(from_attributes=True)

class CatalogoResponse(BaseModel):
    categorias: List[CategoriaResponse]
    # Mantém o contrato de produto existente e permite anexar grupos efetivos
    # sem duplicar ProdutoResponse entre os canais operacionais.
    produtos: List[dict]
    cardapio_ativo_id: Optional[str] = None
    cardapio_ativo_nome: Optional[str] = None
    cardapios_ativos_ids: List[str] = Field(default_factory=list)
    cardapios: List[CardapioResponse] = Field(default_factory=list)


class CheckedMenuSelectionRequest(BaseModel):
    """A seleção conferida falha, em vez de gravar, em versões legadas da API."""
    model_config = ConfigDict(extra="forbid")

    ids: list[str]
    expected_active_ids: list[str] = Field(max_length=50)


class MoverProdutoCardapioRequest(BaseModel):
    cardapio_id: Optional[str] = None


class DisponibilidadeLoteRequest(BaseModel):
    produto_ids: List[str] = Field(min_length=1, max_length=500)
    ativo: bool


class DisponibilidadeLoteResponse(BaseModel):
    atualizados: int
    ativo: bool


class EdicaoLoteRequest(BaseModel):
    produto_ids: List[str] = Field(min_length=1, max_length=500)
    reajuste_percentual: Optional[float] = Field(default=None, ge=-90, le=500, allow_inf_nan=False)
    reajuste_valor: Optional[float] = Field(default=None, ge=-10000, le=10000, allow_inf_nan=False)
    preco_fixo: Optional[float] = Field(default=None, ge=0, le=100000, allow_inf_nan=False)
    categoria_id: Optional[str] = None
    destaque: Optional[bool] = None
    somente_promocao: Optional[bool] = None
    adicionar_grupos_modificadores_ids: Optional[List[str]] = Field(default=None, max_length=50)
    remover_grupos_modificadores_ids: Optional[List[str]] = Field(default=None, max_length=50)


class EdicaoLoteResponse(BaseModel):
    atualizados: int
    reajuste_percentual: Optional[float] = None
    reajuste_valor: Optional[float] = None
    preco_fixo: Optional[float] = None
    categoria_id: Optional[str] = None
    destaque: Optional[bool] = None
    somente_promocao: Optional[bool] = None
    grupos_adicionados: int = 0
    grupos_removidos: int = 0


def _serialize_product_with_modifiers(
    product: Produto, modifier_payloads: dict[str, list[dict]],
    family_metadata: dict[str, dict] | None = None,
    active_item_discount: dict | None = None,
) -> dict:
    payload = ProdutoResponse.model_validate(product).model_dump()
    payload["grupos_modificadores"] = modifier_payloads.get(str(product.id), [])
    if family_metadata:
        payload.update(family_metadata.get(str(product.id), {}))
    resolved = resolve_effective_product_offer(product, active_item_discount)
    payload["em_oferta"] = resolved.em_oferta
    payload["oferta_preco"] = float(resolved.promo_price) if resolved.em_oferta and resolved.promo_price is not None else None
    payload["oferta_id"] = resolved.oferta_id
    payload["oferta_nome"] = resolved.oferta_nome
    payload["oferta_fim_em"] = resolved.oferta_fim_em
    payload["manual_promo_conflict"] = resolved.manual_promo_conflict
    return payload


# ─── CATEGORIES ENDPOINTS ─────────────────────────────────────────────────────
@router.get("/categorias", response_model=List[CategoriaResponse])
def get_categorias(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """Retorna todas as categorias de produtos cadastradas no cardápio do restaurante ativo."""
    rest_id = require_tenant_id()
    categorias = db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
    niche = resolve_restaurant_niche(db, rest_id)
    return ordered_categories(categorias, niche=niche)

@router.post("/categorias", response_model=CategoriaResponse, status_code=status.HTTP_201_CREATED)
def create_categoria(
    data: CategoriaCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Cria uma nova categoria (setup wizard interno)."""
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    if db.query(Categoria).filter_by(restaurante_id=rest_id, id=data.id).first():
        raise HTTPException(status_code=400, detail="ID de categoria já existe.")
    
    ordem = data.ordem_exibicao
    if ordem is None:
        existing_orders = [
            c.ordem_exibicao
            for c in db.query(Categoria).filter_by(restaurante_id=rest_id).all()
            if c.ordem_exibicao is not None
        ]
        if existing_orders:
            ordem = ((max(existing_orders) // 10) + 1) * 10

    cat = Categoria(
        id=data.id,
        restaurante_id=rest_id,
        nome=data.nome,
        destino_impressao=data.destino_impressao,
        ordem_exibicao=ordem,
    )
    db.add(cat)
    db.commit()
    db.refresh(cat)
    notify_catalog_update(background_tasks, "Categoria criada", require_tenant_id())
    return cat

@router.put("/categorias/reordenar", response_model=List[CategoriaResponse])
def reordenar_categorias(
    data: CategoriasReordenarRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Reordena categorias do restaurante autenticado de forma determinística."""
    rest_id = require_tenant_id()
    categorias = db.query(Categoria).filter_by(restaurante_id=rest_id).all()
    cat_by_id = {cat.id: cat for cat in categorias}

    if data.categoria_ids is not None:
        for idx, cat_id in enumerate(data.categoria_ids):
            if cat_id in cat_by_id:
                cat_by_id[cat_id].ordem_exibicao = (idx + 1) * 10
    elif data.ordens is not None:
        for item in data.ordens:
            if item.id in cat_by_id:
                cat_by_id[item.id].ordem_exibicao = item.ordem_exibicao

    db.commit()
    for cat in categorias:
        db.refresh(cat)
    notify_catalog_update(background_tasks, "Categorias reordenadas", rest_id)
    niche = resolve_restaurant_niche(db, rest_id)
    return ordered_categories(categorias, niche=niche)

@router.put("/categorias/{categoria_id}", response_model=CategoriaResponse)
def update_categoria(
    categoria_id: str,
    data: CategoriaUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Atualiza nome, ordem e/ou destino de impressão de uma categoria."""
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    cat = db.query(Categoria).filter_by(restaurante_id=rest_id, id=categoria_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Categoria não encontrada.")
    if data.nome is not None:
        cat.nome = data.nome
    if data.ordem_exibicao is not None:
        cat.ordem_exibicao = data.ordem_exibicao
    if data.destino_impressao is not None:
        if data.destino_impressao not in ("COZINHA", "BAR", "NENHUM"):
            raise HTTPException(status_code=400, detail="destino_impressao deve ser COZINHA, BAR ou NENHUM.")
        cat.destino_impressao = data.destino_impressao
    db.commit()
    db.refresh(cat)
    notify_catalog_update(background_tasks, "Categoria atualizada", require_tenant_id())
    return cat

@router.delete("/categorias/{categoria_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_categoria(
    categoria_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Remove uma categoria (só se não tiver produtos vinculados)."""
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    cat = db.query(Categoria).filter_by(restaurante_id=rest_id, id=categoria_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Categoria não encontrada.")
    if cat.produtos:
        raise HTTPException(status_code=400, detail=f"Categoria tem {len(cat.produtos)} produto(s) vinculado(s). Remova-os primeiro.")
    db.delete(cat)
    db.commit()
    notify_catalog_update(background_tasks, "Categoria excluída", require_tenant_id())
    return


# ─── PREDEFINED OBSERVATIONS ENDPOINTS ───────────────────────────────────────
@router.get("/observacoes", response_model=List[ObservacaoResponse])
def get_observacoes(categoria_id: Optional[str] = None, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """Lista observações predefinidas. Filtra por categoria_id se fornecido."""
    rest_id = require_tenant_id()
    q = db.query(ObservacaoPredefinida).filter(ObservacaoPredefinida.restaurante_id == rest_id)
    if categoria_id:
        q = q.filter_by(categoria_id=categoria_id)
    return q.all()

@router.post("/observacoes", response_model=ObservacaoResponse, status_code=status.HTTP_201_CREATED)
def create_observacao(
    data: ObservacaoCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Adiciona uma nova observação predefinida a uma categoria."""
    rest_id = require_tenant_id()
    if not db.query(Categoria).filter_by(restaurante_id=rest_id, id=data.categoria_id).first():
        raise HTTPException(status_code=404, detail="Categoria não encontrada.")
    obs = ObservacaoPredefinida(
        restaurante_id=rest_id,
        categoria_id=data.categoria_id,
        texto=data.texto,
    )
    db.add(obs)
    db.commit()
    db.refresh(obs)
    notify_catalog_update(background_tasks, "Observação do cardápio criada", rest_id)
    return obs

@router.delete("/observacoes/{obs_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_observacao(
    obs_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Remove uma observação predefinida pelo ID."""
    rest_id = require_tenant_id()
    obs = db.query(ObservacaoPredefinida).filter_by(restaurante_id=rest_id, id=obs_id).first()
    if not obs:
        raise HTTPException(status_code=404, detail="Observação não encontrada.")
    db.delete(obs)
    db.commit()
    notify_catalog_update(background_tasks, "Observação do cardápio removida", rest_id)
    return


# ─── PRODUCTS ENDPOINTS ───────────────────────────────────────────────────────



# ----------------- PRODUCTS ENDPOINTS -----------------
@router.put("/reordenar", response_model=List[dict])
def reordenar_produtos(
    data: ProdutosReordenarRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Reordena produtos do restaurante autenticado de forma determinística."""
    rest_id = require_tenant_id()
    produtos = db.query(Produto).options(selectinload(Produto.vinculos_cardapios_extras)).filter_by(restaurante_id=rest_id).all()
    prod_by_id = {prod.id: prod for prod in produtos}

    if data.produto_ids is not None:
        for idx, prod_id in enumerate(data.produto_ids):
            if prod_id in prod_by_id:
                prod_by_id[prod_id].ordem_exibicao = (idx + 1) * 10
    elif data.ordens is not None:
        for item in data.ordens:
            if item.id in prod_by_id:
                prod_by_id[item.id].ordem_exibicao = item.ordem_exibicao

    db.commit()
    notify_catalog_update(background_tasks, "Produtos reordenados", rest_id)
    produtos_ordenados = ordered_products(produtos)
    modifier_payloads = effective_modifier_payloads_by_product(db, rest_id, produtos_ordenados)
    return [_serialize_product_with_modifiers(prod, modifier_payloads) for prod in produtos_ordenados]

@router.get("", response_model=List[dict])
@router.get("/", response_model=List[dict])
def get_produtos(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """Retorna todos os produtos do tenant, incluindo complementos efetivos por categoria."""
    del current_user
    rest_id = require_tenant_id()
    products = (
        db.query(Produto)
        .options(joinedload(Produto.categoria), selectinload(Produto.vinculos_cardapios_extras))
        .filter(Produto.restaurante_id == rest_id)
        .all()
    )
    products = ordered_products(products)
    modifier_payloads = effective_modifier_payloads_by_product(db, rest_id, products)
    family_metadata = family_metadata_for_products(db, rest_id, products)
    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id).first()
    active_discounts = active_item_discounts_by_product(config, products)
    return [
        _serialize_product_with_modifiers(
            product, modifier_payloads, family_metadata, active_discounts.get(str(product.id)),
        )
        for product in products
    ]

@router.get("/catalogo", response_model=CatalogoResponse)
def get_catalogo(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Snapshot único do catálogo usado pelo caixa e pelo app do garçom."""
    del current_user
    rest_id = require_tenant_id()
    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id).first()
    niche = resolve_restaurant_niche(
        db,
        rest_id,
        fallback_niche=(config.nicho if config and config.nicho else "geral"),
    )
    categorias = ordered_categories(
        db.query(Categoria)
        .filter(Categoria.restaurante_id == rest_id)
        .all(),
        niche=niche,
    )
    products = (
        db.query(Produto)
        .options(joinedload(Produto.categoria), selectinload(Produto.vinculos_cardapios_extras))
        .filter(Produto.restaurante_id == rest_id)
        .all()
    )
    products = ordered_products(products)
    modifier_payloads = effective_modifier_payloads_by_product(db, rest_id, products)
    family_metadata = family_metadata_for_products(db, rest_id, products)
    cardapios = (
        db.query(Cardapio)
        .filter(Cardapio.restaurante_id == rest_id)
        .order_by(Cardapio.ordem_exibicao.asc(), Cardapio.criado_em.asc())
        .all()
    )
    cardapio_ativo_id = config.cardapio_ativo_id if config else None
    cardapio_ativo_nome = next((c.nome for c in cardapios if c.id == cardapio_ativo_id), None) if cardapio_ativo_id else None

    active_discounts = active_item_discounts_by_product(config, products)

    return {
        "categorias": categorias,
        "produtos": [
            _serialize_product_with_modifiers(
                product, modifier_payloads, family_metadata, active_discounts.get(str(product.id)),
            )
            for product in products
        ],
        "cardapio_ativo_id": cardapio_ativo_id,
        "cardapios_ativos_ids": ([cardapio_ativo_id] + list(config.cardapios_adicionais_ids or [])) if cardapio_ativo_id and config else [],
        "cardapio_ativo_nome": cardapio_ativo_nome,
        "cardapios": cardapios,
    }


# ─── MULTI-MENU ENDPOINTS ───────────────────────────────────────────────────
@router.get("/menus", response_model=CardapiosListResponse)
def list_cardapios(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Lista todos os cardápios operacionais do tenant e identifica o ativo."""
    del current_user
    rest_id = require_tenant_id()
    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id).first()
    cardapios = (
        db.query(Cardapio)
        .filter(Cardapio.restaurante_id == rest_id)
        .order_by(Cardapio.ordem_exibicao.asc(), Cardapio.criado_em.asc())
        .all()
    )
    cardapio_ativo_id = config.cardapio_ativo_id if config else None
    cardapio_ativo_nome = next((c.nome for c in cardapios if c.id == cardapio_ativo_id), None) if cardapio_ativo_id else None

    return {
        "cardapio_ativo_id": cardapio_ativo_id,
        "cardapios_ativos_ids": ([cardapio_ativo_id] + list(config.cardapios_adicionais_ids or [])) if cardapio_ativo_id and config else [],
        "cardapio_ativo_nome": cardapio_ativo_nome,
        "multi_cardapio_enabled": bool(cardapio_ativo_id or cardapios),
        "cardapios": cardapios,
    }


@router.post("/menus", response_model=CardapioResponse, status_code=status.HTTP_201_CREATED)
def create_cardapio(
    data: CardapioCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Cadastra um novo cardápio para o estabelecimento."""
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    identificador = data.identificador.strip().lower()
    if not identificador:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Identificador não pode ser vazio.")

    existente = db.query(Cardapio).filter(
        Cardapio.restaurante_id == rest_id,
        Cardapio.identificador == identificador,
    ).first()
    if existente:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Já existe um cardápio com este identificador.")

    novo_cardapio = Cardapio(
        id=str(uuid.uuid4()),
        restaurante_id=rest_id,
        nome=data.nome.strip(),
        identificador=identificador,
        descricao=data.descricao or "",
        ordem_exibicao=data.ordem_exibicao,
    )
    db.add(novo_cardapio)

    config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id).first()
    if config and not config.cardapio_ativo_id:
        config.cardapio_ativo_id = novo_cardapio.id

    db.commit()
    db.refresh(novo_cardapio)
    notify_catalog_update(background_tasks, f"Cardápio {novo_cardapio.nome} criado", rest_id)
    return novo_cardapio


def _menu_selection_has_sellable_items(
    db: Session, restaurante_id: int, menu_ids: list[str], config: ConfiguracaoRestaurante | None,
) -> bool:
    products = db.query(
        Produto.id, Produto.ativo, Produto.somente_promocao, Produto.preco, Produto.preco_promocional,
    ).filter(
        Produto.restaurante_id == restaurante_id,
        matches_any_menu(menu_ids),
        Produto.ativo.is_(True),
    ).all()
    priced = [product for product in products if effective_product_price(product) > 0]
    return any(not product.somente_promocao for product in priced) or bool(
        priced and active_promotions(config, priced)
    )


def _require_sellable_menu_selection(
    db: Session, restaurante_id: int, menu_ids: list[str], config: ConfiguracaoRestaurante | None,
) -> None:
    """Prevent replacing the active selection with nothing that checkout can sell."""
    if not _menu_selection_has_sellable_items(db, restaurante_id, menu_ids, config):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ative pelo menos um produto com preço antes de publicar. O cardápio atual não foi alterado.",
        )


def _live_menu_before_membership_removal(
    db: Session, product: Produto, primary: str | None, extras: list[str],
) -> tuple[list[str], ConfiguracaoRestaurante] | None:
    """Only guard an edit that would remove a currently sellable item's live membership."""
    if not product.ativo or effective_product_price(product) <= 0:
        return None
    before = {product.cardapio_id, *product.cardapios_extras_ids}
    after = {primary, *extras}
    if not before - after:
        return None
    config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=product.restaurante_id).first()
    if not config or not config.cardapio_ativo_id:
        return None
    ids = [config.cardapio_ativo_id, *(config.cardapios_adicionais_ids or [])]
    if not before.intersection(ids) or after.intersection(ids):
        return None
    if not _menu_selection_has_sellable_items(db, product.restaurante_id, ids, config):
        return None
    return ids, config


@router.post("/menus/{cardapio_id}/publicar")
def publish_cardapio(
    cardapio_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Ativa/publica um cardápio operacional em uma única transação atômica."""
    del current_user
    rest_id = require_tenant_id()

    cardapio = db.query(Cardapio).filter(
        Cardapio.restaurante_id == rest_id,
        Cardapio.id == cardapio_id,
    ).first()
    if not cardapio:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cardápio não encontrado.")

    lock_catalog(db, rest_id)
    query = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
    if db.bind and db.bind.dialect.name == "postgresql":
        query = query.with_for_update(of=ConfiguracaoRestaurante)
    config = query.first()
    _require_sellable_menu_selection(db, rest_id, [cardapio.id], config)

    if not config:
        config = ConfiguracaoRestaurante(
            restaurante_id=rest_id,
            cardapio_ativo_id=cardapio.id,
        )
        db.add(config)
    else:
        config.cardapio_ativo_id = cardapio.id
        config.cardapios_adicionais_ids = []

    db.commit()

    notify_catalog_update(
        background_tasks,
        f"Cardápio '{cardapio.nome}' publicado com sucesso",
        rest_id,
    )

    return {
        "status": "publicado",
        "cardapio_ativo_id": cardapio.id,
        "cardapio_ativo_nome": cardapio.nome,
    }


@router.put("/menus/ativos")
def set_active_cardapios(
    data: CheckedMenuSelectionRequest | list[str],
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Replace the active set atomically; compare ordered state for checked requests."""
    del current_user
    rest_id = require_tenant_id()
    desired = data.ids if isinstance(data, CheckedMenuSelectionRequest) else data
    ids = list(dict.fromkeys(desired))
    if not ids or len(ids) > 50 or len(ids) != len(desired):
        raise HTTPException(status_code=400, detail="Selecione ao menos um cardápio, sem duplicações.")
    lock_catalog(db, rest_id)
    query = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
    if db.bind and db.bind.dialect.name == "postgresql":
        query = query.with_for_update(of=ConfiguracaoRestaurante)
    config = query.populate_existing().first()

    if isinstance(data, CheckedMenuSelectionRequest):
        actual = (
            [config.cardapio_ativo_id, *(config.cardapios_adicionais_ids or [])]
            if config and config.cardapio_ativo_id else []
        )
        if actual != data.expected_active_ids:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={
                "code": "active_menu_set_changed",
                "message": "Os cardápios no ar mudaram. Atualize a seleção antes de aplicar.",
            })
        # Reordering an unchanged set is not a publication; preserve the current primary.
        if set(ids) == set(actual):
            return {"cardapios_ativos_ids": actual}

    menus = db.query(Cardapio.id).filter(Cardapio.restaurante_id == rest_id, Cardapio.id.in_(ids)).all()
    if len(menus) != len(ids):
        raise HTTPException(status_code=404, detail="Cardápio não encontrado.")
    _require_sellable_menu_selection(db, rest_id, ids, config)
    if not config:
        config = ConfiguracaoRestaurante(restaurante_id=rest_id)
        db.add(config)
    config.cardapio_ativo_id = ids[0]
    config.cardapios_adicionais_ids = ids[1:]
    db.commit()
    notify_catalog_update(background_tasks, "Cardápios ativos atualizados", rest_id)
    return {"cardapios_ativos_ids": ids}


@router.patch("/{produto_id}/cardapio", response_model=ProdutoResponse)
def move_produto_cardapio(
    produto_id: str,
    data: MoverProdutoCardapioRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Move um produto para outro cardápio do estabelecimento mantendo seu ID e histórico."""
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)

    produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not produto:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Produto não encontrado.")
    if produto.familia_id:
        raise HTTPException(status_code=409, detail="Mova a família inteira, não uma variante isolada.")

    if data.cardapio_id:
        cardapio = db.query(Cardapio).filter(
            Cardapio.restaurante_id == rest_id,
            Cardapio.id == data.cardapio_id,
        ).first()
        if not cardapio:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cardápio de destino não encontrado.")
        produto.cardapio_id = cardapio.id
    else:
        produto.cardapio_id = None

    _set_extra_product_menus(db, produto, produto.cardapios_extras_ids)
    db.commit()
    db.refresh(produto)
    notify_catalog_update(background_tasks, "Produto movido de cardápio", rest_id)
    return produto


class ProdutoPersonalizacoesUpdate(BaseModel):
    """Vínculos diretos apenas; vínculos herdados por categoria não são apagados."""
    model_config = ConfigDict(extra="forbid")
    grupo_ids: List[str] = Field(default_factory=list, max_length=100)
    grupos_diretos_anteriores: List[str] = Field(default_factory=list, max_length=100)


def _produto_personalizacoes(db: Session, rest_id: int, produto: Produto) -> dict:
    diretos = sorted({
        str(row.grupo_id)
        for row in db.query(ProdutoGrupoModificador).filter(
            ProdutoGrupoModificador.restaurante_id == rest_id,
            ProdutoGrupoModificador.produto_id == produto.id,
        ).all()
    })
    efetivos = {
        str(group["id"])
        for group in effective_modifier_payloads_by_product(db, rest_id, [produto]).get(str(produto.id), [])
    }
    return {
        "produto_id": str(produto.id),
        "grupos_diretos": diretos,
        "grupos_herdados": sorted(efetivos - set(diretos)),
    }


@router.get("/{produto_id}/personalizacoes")
def get_produto_personalizacoes(
    produto_id: str,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Permite editar opções por produto sem acessar a tela técnica de grupos."""
    del current_user
    rest_id = require_tenant_id()
    produto = db.query(Produto).filter(
        Produto.id == produto_id, Produto.restaurante_id == rest_id,
    ).first()
    if produto is None:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    return _produto_personalizacoes(db, rest_id, produto)


@router.put("/{produto_id}/personalizacoes")
def atualizar_produto_personalizacoes(
    produto_id: str,
    payload: ProdutoPersonalizacoesUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Salva só vínculos diretos em transação, preservando regras legadas.

    A resolução pública continua centralizada em catalog_addons.
    Marmitas P/M/G usam o editor de composição próprio.
    """
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    produto = db.query(Produto).filter(
        Produto.id == produto_id, Produto.restaurante_id == rest_id,
    ).with_for_update().first()
    if produto is None:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    if produto.marmitaria_tamanho:
        raise HTTPException(status_code=409, detail="Configure a composição desta marmita em Marmitas.")

    requested = [group_id.strip() for group_id in payload.grupo_ids]
    before = [group_id.strip() for group_id in payload.grupos_diretos_anteriores]
    if any(not group_id for group_id in requested + before):
        raise HTTPException(status_code=422, detail="Identificador de personalização inválido.")
    if len(requested) != len(set(requested)) or len(before) != len(set(before)):
        raise HTTPException(status_code=422, detail="Não repita a mesma personalização.")

    existing = db.query(ProdutoGrupoModificador).filter(
        ProdutoGrupoModificador.restaurante_id == rest_id,
        ProdutoGrupoModificador.produto_id == produto_id,
    ).all()
    existing_ids = {str(link.grupo_id) for link in existing}
    if existing_ids != set(before):
        raise HTTPException(status_code=409, detail="As personalizações foram alteradas em outro acesso. Reabra o produto.")

    if requested:
        valid = {
            str(group.id)
            for group in db.query(GrupoModificador).filter(
                GrupoModificador.restaurante_id == rest_id,
                GrupoModificador.id.in_(requested),
                GrupoModificador.tipo.in_(("opcional", "obrigatorio", "meio_a_meio")),
            ).all()
        }
        if valid != set(requested):
            raise HTTPException(status_code=422, detail="Uma personalização não pertence ao restaurante ativo.")

    changed = set(requested) != existing_ids
    before_feasibility = snapshot_required_modifier_feasibility(db, rest_id, [produto]) if changed else None
    for link in existing:
        if str(link.grupo_id) not in requested:
            db.delete(link)
    for group_id in requested:
        if group_id not in existing_ids:
            db.add(ProdutoGrupoModificador(
                restaurante_id=rest_id, produto_id=produto_id, grupo_id=group_id,
            ))
    db.flush()
    if changed:
        validate_feasible_required_modifier_groups(db, rest_id, [produto], before=before_feasibility)
    db.commit()
    notify_catalog_update(background_tasks, "Personalizações do produto atualizadas", rest_id)
    return _produto_personalizacoes(db, rest_id, produto)


@router.get("/{produto_id}", response_model=ProdutoResponse)
def get_produto(produto_id: str, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """Busca um produto específico no cardápio do restaurante ativo pelo ID."""
    rest_id = require_tenant_id()
    produto = db.query(Produto).filter(Produto.id == produto_id, Produto.restaurante_id == rest_id).first()
    if not produto:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Produto não encontrado"
        )
    return produto


@router.patch(
    "/disponibilidade",
    response_model=DisponibilidadeLoteResponse,
)
def update_disponibilidade_lote(
    data: DisponibilidadeLoteRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Publica ou pausa vários produtos do tenant em uma única transação."""
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    product_ids = list(dict.fromkeys(product_id.strip() for product_id in data.produto_ids if product_id.strip()))
    if not product_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Informe ao menos um produto válido.",
        )

    target_products = (
        db.query(Produto)
        .filter(
            Produto.restaurante_id == rest_id,
            Produto.id.in_(product_ids),
        )
        .all()
    )
    if data.ativo:
        ensure_marmitas_available(db, rest_id, target_products)
    newly_activated = [prod for prod in target_products if data.ativo and not prod.ativo]
    updated = 0
    for prod in target_products:
        prod.ativo = data.ativo
        updated += 1
    db.flush()
    if newly_activated:
        validate_feasible_required_modifier_groups(db, rest_id, newly_activated)
    db.commit()
    if updated:
        notify_catalog_update(
            background_tasks,
            "Disponibilidade do cardápio atualizada",
            rest_id,
        )
    return {"atualizados": updated, "ativo": data.ativo}


@router.patch(
    "/edicao-lote",
    response_model=EdicaoLoteResponse,
)
def update_produtos_lote(
    data: EdicaoLoteRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Atualiza preços, categoria, visibilidade e grupos de complementos em lote."""
    del current_user
    rest_id = require_tenant_id()
    product_ids = list(dict.fromkeys(product_id.strip() for product_id in data.produto_ids if product_id.strip()))
    if not product_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Informe ao menos um produto válido.",
        )

    add_group_ids = list(
        dict.fromkeys(gid.strip() for gid in (data.adicionar_grupos_modificadores_ids or []) if gid.strip())
    )
    remove_group_ids = list(
        dict.fromkeys(gid.strip() for gid in (data.remover_grupos_modificadores_ids or []) if gid.strip())
    )
    modifier_scope_changed = bool(data.categoria_id or add_group_ids or remove_group_ids)
    price_ops = [
        op is not None
        for op in (data.reajuste_percentual, data.reajuste_valor, data.preco_fixo)
    ]
    if sum(price_ops) > 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Escolha apenas um tipo de alteração de preço por operação.",
        )

    if modifier_scope_changed or any(price_ops):
        lock_catalog(db, rest_id)

    has_any_change = (
        any(price_ops)
        or bool(data.categoria_id)
        or data.destaque is not None
        or data.somente_promocao is not None
        or bool(add_group_ids)
        or bool(remove_group_ids)
    )
    if not has_any_change:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Informe ao menos uma alteração para aplicar em lote.",
        )

    category = None
    if data.categoria_id:
        category = db.query(Categoria).filter(
            Categoria.restaurante_id == rest_id,
            Categoria.id == data.categoria_id,
        ).first()
        if not category:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A categoria informada não existe",
            )

    requested_group_ids = list(dict.fromkeys([*add_group_ids, *remove_group_ids]))
    if requested_group_ids:
        valid_group_ids = {
            row[0]
            for row in db.query(GrupoModificador.id).filter(
                GrupoModificador.restaurante_id == rest_id,
                GrupoModificador.id.in_(requested_group_ids),
            ).all()
        }
        missing_groups = [gid for gid in requested_group_ids if gid not in valid_group_ids]
        if missing_groups:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Um ou mais grupos de complementos informados não pertencem a este restaurante.",
            )

    products = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id.in_(product_ids),
    ).all()

    if data.categoria_id and any(product.familia_id for product in products):
        raise HTTPException(409, "As variações usam categoria comum. Edite a família.")
    if data.somente_promocao is True and any(product.familia_id for product in products):
        raise HTTPException(409, "As variações usam configuração de promoção na família.")

    if data.categoria_id and marmitaria_enabled(db, rest_id):
        if size_category(category) or any(product.marmitaria_tamanho for product in products):
            raise HTTPException(409, "Os tamanhos ficam na categoria de Marmitas. Configure-os no cadastro de Marmitas.")

    if data.somente_promocao is True and marmitaria_enabled(db, rest_id):
        cat_ids = {product.categoria_id for product in products if product.categoria_id}
        categories_by_id = {
            c.id: c
            for c in db.query(Categoria).filter(
                Categoria.restaurante_id == rest_id,
                Categoria.id.in_(cat_ids),
            ).all()
        } if cat_ids else {}
        for product in products:
            target_cat = category if data.categoria_id else categories_by_id.get(product.categoria_id)
            if product.marmitaria_tamanho or (target_cat and size_category(target_cat)):
                raise HTTPException(409, "Somente produtos comuns da marmitaria podem ser exclusivos de promoção.")

    before = snapshot_required_modifier_feasibility(db, rest_id, products) if modifier_scope_changed else None

    if data.reajuste_percentual is not None:
        factor = Decimal("1") + (Decimal(str(data.reajuste_percentual)) / Decimal("100"))
        for product in products:
            current_price = Decimal(str(product.preco or 0))
            product.preco = float(
                (current_price * factor).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            )
    elif data.reajuste_valor is not None:
        delta = Decimal(str(data.reajuste_valor)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        next_prices: list[tuple[Produto, float]] = []
        for product in products:
            candidate = (Decimal(str(product.preco or 0)) + delta).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if candidate < Decimal("0.00"):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"O reajuste deixaria o preço de '{product.nome}' negativo.",
                )
            next_prices.append((product, float(candidate)))
        for product, new_price in next_prices:
            product.preco = new_price
    elif data.preco_fixo is not None:
        fixed_price = float(Decimal(str(data.preco_fixo)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
        for product in products:
            product.preco = fixed_price

    if data.categoria_id:
        for product in products:
            product.categoria_id = data.categoria_id

    if data.destaque is not None:
        for product in products:
            product.destaque = data.destaque

    if data.somente_promocao is not None:
        for product in products:
            product.somente_promocao = data.somente_promocao

    grupos_adicionados = 0
    grupos_removidos = 0
    matched_product_ids = [product.id for product in products]

    if matched_product_ids and remove_group_ids:
        grupos_removidos = (
            db.query(ProdutoGrupoModificador)
            .filter(
                ProdutoGrupoModificador.restaurante_id == rest_id,
                ProdutoGrupoModificador.produto_id.in_(matched_product_ids),
                ProdutoGrupoModificador.grupo_id.in_(remove_group_ids),
            )
            .delete(synchronize_session=False)
        )

    if matched_product_ids and add_group_ids:
        existing_links = {
            (row.produto_id, row.grupo_id)
            for row in db.query(
                ProdutoGrupoModificador.produto_id,
                ProdutoGrupoModificador.grupo_id,
            ).filter(
                ProdutoGrupoModificador.restaurante_id == rest_id,
                ProdutoGrupoModificador.produto_id.in_(matched_product_ids),
                ProdutoGrupoModificador.grupo_id.in_(add_group_ids),
            ).all()
        }
        for prod_id in matched_product_ids:
            for gid in add_group_ids:
                if (prod_id, gid) in existing_links:
                    continue
                db.add(
                    ProdutoGrupoModificador(
                        restaurante_id=rest_id,
                        produto_id=prod_id,
                        grupo_id=gid,
                    )
                )
                grupos_adicionados += 1

    db.flush()
    if modifier_scope_changed:
        validate_feasible_required_modifier_groups(db, rest_id, products, before=before)
    db.commit()
    if products:
        notify_catalog_update(
            background_tasks,
            "Produtos do cardápio atualizados em lote",
            rest_id,
        )
    return {
        "atualizados": len(products),
        "reajuste_percentual": data.reajuste_percentual,
        "reajuste_valor": data.reajuste_valor,
        "preco_fixo": data.preco_fixo,
        "categoria_id": data.categoria_id,
        "destaque": data.destaque,
        "somente_promocao": data.somente_promocao,
        "grupos_adicionados": grupos_adicionados,
        "grupos_removidos": grupos_removidos,
    }


@router.post("/{produto_id}/duplicar", response_model=ProdutoResponse, status_code=status.HTTP_201_CREATED)
def duplicar_produto(
    produto_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Duplica um produto do tenant atual junto com seus grupos de complementos."""
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    source = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Produto não encontrado",
        )
    if marmitaria_enabled(db, rest_id) and source.marmitaria_tamanho:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cada tamanho de marmita possui um único cadastro.",
        )

    new_id = f"prod-{uuid.uuid4().hex[:8]}"
    while db.query(Produto.id).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == new_id,
    ).first():
        new_id = f"prod-{uuid.uuid4().hex[:8]}"

    existing_orders = [
        p.ordem_exibicao
        for p in db.query(Produto).filter_by(
            restaurante_id=rest_id,
            categoria_id=source.categoria_id,
        ).all()
        if p.ordem_exibicao is not None
    ]
    next_order = ((max(existing_orders) // 10) + 1) * 10 if existing_orders else None

    cloned = Produto(
        id=new_id,
        restaurante_id=rest_id,
        cardapio_id=source.cardapio_id,
        nome=f"{source.nome} (Cópia)",
        categoria_id=source.categoria_id,
        preco=source.preco,
        descricao=source.descricao or "",
        imagem=source.imagem or "",
        imagens_galeria=list(source.imagens_galeria or []),
        ativo=True,
        somente_promocao=bool(source.somente_promocao),
        destaque=False,
        selo=source.selo,
        preco_promocional=source.preco_promocional,
        ordem_exibicao=next_order,
    )
    db.add(cloned)
    db.flush()

    source_links = db.query(ProdutoGrupoModificador).filter(
        ProdutoGrupoModificador.restaurante_id == rest_id,
        ProdutoGrupoModificador.produto_id == source.id,
    ).all()
    for link in source_links:
        db.add(
            ProdutoGrupoModificador(
                restaurante_id=rest_id,
                produto_id=cloned.id,
                grupo_id=link.grupo_id,
                min_selecoes=link.min_selecoes,
                max_selecoes=link.max_selecoes,
                modo_selecao=link.modo_selecao,
            )
        )

    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, [cloned])
    db.commit()
    db.refresh(cloned)
    notify_catalog_update(background_tasks, "Produto duplicado", rest_id)
    return cloned

def _set_extra_product_menus(db: Session, product: Produto, raw_ids: list[str]) -> None:
    ids = set(raw_ids) - {product.cardapio_id}
    if len(ids) > 50:
        raise HTTPException(400, "Selecione no máximo 50 cardápios extras para o produto.")
    if ids:
        available = db.query(Cardapio.id).filter(
            Cardapio.restaurante_id == product.restaurante_id, Cardapio.id.in_(ids),
        ).all()
        if len(available) != len(ids):
            raise HTTPException(400, "Um dos cardápios selecionados não existe neste restaurante.")
    previous = {link.cardapio_id: link for link in product.vinculos_cardapios_extras}
    product.vinculos_cardapios_extras = [
        previous[menu] if menu in previous else ProdutoCardapioExtra(cardapio_id=menu)
        for menu in sorted(ids)
    ]


@router.put("/{produto_id}/cardapios/{cardapio_id}", response_model=ProdutoResponse)
def add_existing_product_to_menu(
    produto_id: str,
    cardapio_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Add only a membership; do not resave price, media, modifiers or activity."""
    del current_user
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    product = db.query(Produto).filter_by(restaurante_id=rest_id, id=produto_id).first()
    if not product:
        raise HTTPException(404, "Produto não encontrado.")
    if product.familia_id:
        raise HTTPException(409, "Produtos com variações usam o cardápio da família.")
    if cardapio_id == product.cardapio_id or cardapio_id in product.cardapios_extras_ids:
        return product
    if not product.cardapio_id:
        menu = db.query(Cardapio.id).filter_by(restaurante_id=rest_id, id=cardapio_id).first()
        if not menu:
            raise HTTPException(400, "O cardápio informado não existe neste restaurante.")
        product.cardapio_id = cardapio_id
        _set_extra_product_menus(db, product, product.cardapios_extras_ids)
    else:
        _set_extra_product_menus(db, product, [*product.cardapios_extras_ids, cardapio_id])
    db.commit()
    notify_catalog_update(background_tasks, "Produto incluído em outro cardápio", rest_id)
    return product


@router.post("/", response_model=ProdutoResponse, status_code=status.HTTP_201_CREATED)
def create_produto(
    produto_data: ProdutoCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Cadastra um novo produto no cardápio."""
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    categoria = db.query(Categoria).filter(
        Categoria.restaurante_id == rest_id,
        Categoria.id == produto_data.categoria_id,
    ).first()
    if not categoria:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A categoria informada não existe"
        )

    if marmitaria_enabled(db, rest_id) and (size_category(categoria) or size_key(produto_data.nome) in {'p', 'm', 'g'}):
        raise HTTPException(409, "Cadastre ou edite este tamanho em Marmitas, junto com o preço e as escolhas.")

    existente = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_data.id,
    ).first()
    if existente:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Já existe um produto cadastrado com este ID"
        )

    payload = produto_data.model_dump()
    extra_ids = payload.pop("cardapios_extras_ids")
    clean_img, clean_gal = _validate_product_media_fields(
        rest_id,
        payload.get("imagem"),
        payload.get("imagens_galeria"),
    )
    if clean_img is not None:
        payload["imagem"] = clean_img
    if clean_gal is not None:
        payload["imagens_galeria"] = clean_gal
    if payload.get("cardapio_id"):
        cardapio = db.query(Cardapio).filter(
            Cardapio.restaurante_id == rest_id,
            Cardapio.id == payload["cardapio_id"],
        ).first()
        if not cardapio:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="O cardápio informado não existe",
            )

    if payload.get("ordem_exibicao") is None:
        existing_orders = [
            p.ordem_exibicao
            for p in db.query(Produto).filter_by(
                restaurante_id=rest_id,
                categoria_id=produto_data.categoria_id,
            ).all()
            if p.ordem_exibicao is not None
        ]
        if existing_orders:
            payload["ordem_exibicao"] = ((max(existing_orders) // 10) + 1) * 10

    novo_produto = Produto(
        **payload,
        restaurante_id=rest_id,
    )
    _set_extra_product_menus(db, novo_produto, extra_ids)
    db.add(novo_produto)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, [novo_produto])
    db.commit()
    db.refresh(novo_produto)
    notify_catalog_update(background_tasks, "Produto criado", require_tenant_id())
    return novo_produto

@router.put("/{produto_id}", response_model=ProdutoResponse)
def update_produto(
    produto_id: str,
    update_data: ProdutoUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Atualiza as informações de um produto, incluindo seu preço ou status de ativação."""
    rest_id = require_tenant_id()
    data = update_data.model_dump(exclude_unset=True)
    extra_ids = data.pop("cardapios_extras_ids", None)
    if extra_ids is not None or {"ativo", "categoria_id", "familia_id", "cardapio_id", "preco", "preco_promocional", "somente_promocao"} & data.keys():
        lock_catalog(db, rest_id)
    db_produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not db_produto:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Produto não encontrado"
        )

    if db_produto.familia_id and (extra_ids is not None or any(key in data for key in ("categoria_id", "cardapio_id", "somente_promocao"))):
        raise HTTPException(409, "As variantes usam categoria e cardápio comuns. Edite a família.")
    if "imagem" in data or "imagens_galeria" in data:
        clean_img, clean_gal = _validate_product_media_fields(
            rest_id,
            data.get("imagem") if "imagem" in data else None,
            data.get("imagens_galeria") if "imagens_galeria" in data else None,
        )
        if "imagem" in data and clean_img is not None:
            data["imagem"] = clean_img
        if "imagens_galeria" in data and clean_gal is not None:
            data["imagens_galeria"] = clean_gal

    if "cardapio_id" in data and data["cardapio_id"]:
        cardapio = db.query(Cardapio).filter(
            Cardapio.restaurante_id == rest_id,
            Cardapio.id == data["cardapio_id"],
        ).first()
        if not cardapio:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="O cardápio informado não existe",
            )

    if "categoria_id" in data:
        categoria = db.query(Categoria).filter(
            Categoria.restaurante_id == rest_id,
            Categoria.id == data["categoria_id"],
        ).first()
        if not categoria:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A categoria informada não existe"
            )

    if marmitaria_enabled(db, rest_id):
        category = db.query(Categoria).filter_by(restaurante_id=rest_id, id=db_produto.categoria_id).first()
        if db_produto.marmitaria_tamanho or size_category(category):
            if any(key in data and data[key] != getattr(db_produto, key) for key in ('nome', 'categoria_id')):
                raise HTTPException(409, "Configure nome e tamanho no cadastro de Marmitas.")
        elif ("categoria_id" in data and size_category(categoria)) or ("nome" in data and size_key(data["nome"] or '') in {'p', 'm', 'g'}):
            raise HTTPException(409, "Configure este produto no cadastro de Marmitas.")

    if data.get('somente_promocao') is True:
        category_to_check = categoria if 'categoria_id' in data else db.query(Categoria).filter_by(
            restaurante_id=rest_id, id=db_produto.categoria_id,
        ).first()
        if marmitaria_enabled(db, rest_id) and (db_produto.marmitaria_tamanho or size_category(category_to_check)):
            raise HTTPException(409, "Somente produtos comuns da marmitaria podem ser exclusivos de promoção.")
    if data.get('ativo'):
        ensure_marmitas_available(db, rest_id, [db_produto])
    if "preco" in data or "preco_promocional" in data:
        effective_preco = data["preco"] if "preco" in data else db_produto.preco
        effective_promo = (
            data["preco_promocional"]
            if "preco_promocional" in data
            else db_produto.preco_promocional
        )
        if effective_promo is not None:
            promo_dec = Decimal(str(effective_promo))
            preco_dec = Decimal(str(effective_preco))
            if promo_dec < 0:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Preço promocional deve ser maior ou igual a zero.",
                )
            if promo_dec >= preco_dec:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Preço promocional deve ser menor que o preço normal do produto.",
                )
    protected_selection = (
        _live_menu_before_membership_removal(
            db, db_produto, data.get("cardapio_id", db_produto.cardapio_id), extra_ids,
        )
        if extra_ids is not None else None
    )
    scope_changed = any(key in data and data[key] != getattr(db_produto, key)
                        for key in ("ativo", "categoria_id", "familia_id"))
    before = snapshot_required_modifier_feasibility(db, rest_id, [db_produto]) if scope_changed else None
    for key, value in data.items():
        setattr(db_produto, key, value)

    if extra_ids is not None:
        _set_extra_product_menus(db, db_produto, extra_ids)
    elif "cardapio_id" in data:
        # Legacy editor can still move the primary without touching other memberships.
        _set_extra_product_menus(db, db_produto, db_produto.cardapios_extras_ids)
    db.flush()
    if protected_selection is not None:
        ids, config = protected_selection
        if not _menu_selection_has_sellable_items(db, rest_id, ids, config):
            raise HTTPException(
                409, "Este é o último produto à venda nos cardápios publicados. Inclua outro produto com preço antes de removê-lo.",
            )
    if scope_changed and db_produto.ativo:
        validate_feasible_required_modifier_groups(db, rest_id, [db_produto], before=before)
    db.commit()
    db.refresh(db_produto)
    notify_catalog_update(background_tasks, "Produto atualizado", require_tenant_id())
    return db_produto

@router.delete("/{produto_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_produto(
    produto_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """Remove um produto dos canais de venda preservando o histórico."""
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    db_produto = db.query(Produto).filter(
        Produto.restaurante_id == rest_id,
        Produto.id == produto_id,
    ).first()
    if not db_produto:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Produto não encontrado"
        )
    db_produto.ativo = False
    db.commit()
    notify_catalog_update(background_tasks, "Produto removido do cardápio", require_tenant_id())
    return

class ProdutoImportItem(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    nome: str = Field(min_length=1, max_length=255)
    preco: float = Field(ge=0, allow_inf_nan=False)
    categoria_id: str = Field(min_length=1, max_length=100)
    cardapio_id: Optional[str] = None
    descricao: Optional[str] = None
    imagem: Optional[str] = None
    imagens_galeria: Optional[List[str]] = None
    ativo: Optional[bool] = True

class CategoriaImportItem(BaseModel):
    id: Optional[str] = None
    nome: str
    destino_impressao: str = "COZINHA"

class CardapioImportPayload(BaseModel):
    mode: Literal["merge", "replace"] = "replace"
    cardapio_id: Optional[str] = None
    categories: Optional[List[Union[str, CategoriaImportItem]]] = Field(
        default=None,
        validation_alias=AliasChoices("categories", "categorias"),
    )
    products: Optional[List[ProdutoImportItem]] = Field(
        default=None,
        validation_alias=AliasChoices("products", "produtos"),
    )

def category_id_from_name(name: str) -> str:
    normalized = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("utf-8").lower()
    slug = re.sub(r"[^a-z0-9-]+", "-", normalized).strip("-")
    return f"cat-{slug}"


_NO_PRINT_CATEGORY_TERMS = ("suco", "refri", "cerveja", "bebida", "agua", "drink", "cha", "cafe", "vinho", "energetico")


def _default_import_destination(category_slug: str) -> str:
    return "NENHUM" if any(term in category_slug for term in _NO_PRINT_CATEGORY_TERMS) else "COZINHA"

@router.post("/importar/rascunho")
def importar_cardapio_rascunho(
    payload: DraftRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Only add paused products after confirmation of the server's exact preview."""
    rest_id = require_tenant_id()
    if payload.confirmacao is not None:
        lock_catalog(db, rest_id)
    plan = prepare_draft(db, rest_id, payload)
    if payload.confirmacao is None:
        return {**plan, "status": "previa"}
    if payload.confirmacao != plan["confirmacao"]:
        raise HTTPException(409, "O catálogo ou a proposta mudou. Gere uma nova prévia antes de salvar.")
    try:
        created_ids = save_draft(db, rest_id, plan)
        if created_ids:
            db.add(ActivityLog(
                restaurante_id=rest_id, garcom_id=current_user.id, action="CATALOG_DRAFT_IMPORT",
                details=json.dumps({"cardapio_id": payload.cardapio_id, "produtos_ids": created_ids}),
            ))
            db.commit()
            notify_catalog_update(background_tasks, "Produtos pausados adicionados ao catálogo", rest_id)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "O catálogo mudou durante o salvamento. Gere uma nova prévia.") from exc
    return {**plan, "status": "salvo", "produtos_criados_ids": created_ids}


@router.post("/importar", response_model=List[ProdutoResponse])
def importar_cardapio(
    payload: Union[List[ProdutoImportItem], CardapioImportPayload],
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar"))
):
    """
    Importa uma lista de produtos sobrescrevendo o cardápio atual.
    Suporta lista direta ou o formato composto {categories, products},
    também aceitando as chaves em português {categorias, produtos}.
    Produtos antigos que não estão no novo cardápio serão inativados (ativo = False).
    O commit é único e depois um evento atualiza caixa, garçom e cardápio digital.
    """
    rest_id = require_tenant_id()
    lock_catalog(db, rest_id)
    incoming = (payload.products or []) if isinstance(payload, CardapioImportPayload) else payload
    if not incoming or len(incoming) > 2000:
        raise HTTPException(422, "Importe entre 1 e 2000 produtos. Nenhum item foi alterado.")
    if len({item.id for item in incoming}) != len(incoming):
        raise HTTPException(422, "O arquivo contém IDs de produtos duplicados.")

    default_cardapio_id: Optional[str] = None
    if isinstance(payload, CardapioImportPayload):
        produtos_data = payload.products or []
        if payload.cardapio_id:
            cardapio = db.query(Cardapio).filter(
                Cardapio.restaurante_id == rest_id,
                Cardapio.id == payload.cardapio_id,
            ).first()
            if not cardapio:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="O cardápio informado não existe",
                )
            default_cardapio_id = cardapio.id
        if payload.categories:
            for category_data in payload.categories:
                if isinstance(category_data, str):
                    cat_nome = category_data
                    id_cat = category_id_from_name(category_data)
                    destino = _default_import_destination(id_cat)
                else:
                    cat_nome = category_data.nome
                    id_cat = category_data.id or category_id_from_name(category_data.nome)
                    destino = category_data.destino_impressao

                if destino not in ("COZINHA", "BAR", "NENHUM"):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Destino de impressão inválido na categoria {cat_nome}.",
                    )

                cat = db.query(Categoria).filter(
                    Categoria.restaurante_id == rest_id,
                    Categoria.id == id_cat,
                ).first()
                if not cat:
                    cat = Categoria(
                        id=id_cat,
                        restaurante_id=rest_id,
                        nome=cat_nome,
                        destino_impressao=destino,
                    )
                    db.add(cat)
                else:
                    cat.nome = cat_nome
                    destino = category_data.destino_impressao if not isinstance(category_data, str) else destino
                    cat.destino_impressao = destino
            db.flush()
    else:
        produtos_data = payload

    # Validate all product media references before mutating DB state.
    validated_media_by_id: dict[str, tuple[str | None, list[str] | None]] = {}
    for item in produtos_data:
        validated_media_by_id[item.id] = _validate_product_media_fields(
            rest_id,
            item.imagem,
            item.imagens_galeria,
        )

    if not isinstance(payload, CardapioImportPayload) or payload.mode == "replace":
        db.query(Produto).filter(Produto.restaurante_id == rest_id).update({Produto.ativo: False})

    imported_products = []

    for item in produtos_data:
        clean_img, clean_gal = validated_media_by_id[item.id]
        cat_id = item.categoria_id
        cat = db.query(Categoria).filter(
            Categoria.restaurante_id == rest_id,
            Categoria.id == cat_id,
        ).first()
        if not cat:
            nome_cat = cat_id.replace("cat-", "").replace("-", " ").replace("_", " ").title()
            destino = _default_import_destination(cat_id.lower())
            cat = Categoria(
                id=cat_id,
                restaurante_id=rest_id,
                nome=nome_cat,
                destino_impressao=destino,
            )
            db.add(cat)
            db.flush()

        item_cardapio_id = item.cardapio_id or default_cardapio_id
        if item.cardapio_id and item.cardapio_id != default_cardapio_id:
            item_cardapio = db.query(Cardapio).filter(
                Cardapio.restaurante_id == rest_id,
                Cardapio.id == item.cardapio_id,
            ).first()
            if not item_cardapio:
                db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="O cardápio informado no item não existe",
                )

        existente = db.query(Produto).filter(
            Produto.restaurante_id == rest_id,
            Produto.id == item.id,
        ).first()
        if marmitaria_enabled(db, rest_id) and (size_category(cat) or size_key(item.nome) in {'p', 'm', 'g'} or (existente and existente.marmitaria_tamanho)):
            if not existente or item.nome != existente.nome or item.categoria_id != existente.categoria_id:
                db.rollback()
                raise HTTPException(409, "Cadastre ou edite tamanhos no cadastro de Marmitas. Nenhum item foi importado.")
        if existente:
            existente.nome = item.nome
            existente.preco = item.preco
            existente.categoria_id = item.categoria_id
            if item_cardapio_id is not None:
                existente.cardapio_id = item_cardapio_id
            if item.descricao is not None:
                existente.descricao = item.descricao
            if clean_img is not None:
                existente.imagem = clean_img
            if clean_gal is not None:
                existente.imagens_galeria = clean_gal
            existente.ativo = item.ativo if item.ativo is not None else True
            imported_products.append(existente)
        else:
            novo = Produto(
                id=item.id,
                restaurante_id=rest_id,
                cardapio_id=item_cardapio_id,
                nome=item.nome,
                preco=item.preco,
                categoria_id=item.categoria_id,
                descricao=item.descricao or "",
                imagem=clean_img or "",
                imagens_galeria=clean_gal or [],
                ativo=item.ativo if item.ativo is not None else True
            )
            db.add(novo)
            imported_products.append(novo)

    db.flush()
    ensure_marmitas_available(db, rest_id, [p for p in imported_products if p.ativo])

    categorias = db.query(Categoria).filter(Categoria.restaurante_id == rest_id).all()
    for c in categorias:
        produtos_ativos_cat = db.query(Produto).filter(
            Produto.restaurante_id == rest_id,
            Produto.categoria_id == c.id,
            Produto.ativo.is_(True),
        ).first()
        if not produtos_ativos_cat:
            obs_vinculo = db.query(ObservacaoPredefinida).filter(
                ObservacaoPredefinida.restaurante_id == rest_id,
                ObservacaoPredefinida.categoria_id == c.id,
            ).first()
            if not obs_vinculo:
                prod_inativo = db.query(Produto).filter(
                    Produto.restaurante_id == rest_id,
                    Produto.categoria_id == c.id,
                ).first()
                if not prod_inativo:
                    db.delete(c)

    db.commit()

    for prod in imported_products:
        db.refresh(prod)

    notify_catalog_update(background_tasks, "Cardápio importado", rest_id)

    return imported_products
