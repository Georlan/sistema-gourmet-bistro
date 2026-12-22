import hashlib
import json
import uuid
from typing import List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Path, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy.orm import Session, joinedload

from ..adapters.orders.pos_adapter import PosAdapter
from ..adapters.orders.waiter_modifiers_adapter import WaiterModifiersAdapter
from ..catalog_addons import (
    CategoriaGrupoModificador,
    category_hierarchy_payload,
    inherited_modifier_groups,
    effective_modifier_payloads_by_product,
    replace_category_links_for_group,
    affected_modifier_group_ids,
    lock_catalog as _lock_catalog,
    snapshot_required_modifier_feasibility,
    validate_feasible_required_modifier_groups,
)
from ..database import get_db, require_tenant_id
from ..models import (
    Comanda,
    GrupoModificador,
    Item,
    ItemModificador,
    Lancamento,
    ModifierGroupCreationReceipt,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
    Usuario,
)
from ..schemas import (
    ComandaDetail,
    GrupoModificadorCreate,
    GrupoModificadorResponse,
    LancamentoResponse,
    OpcaoModificadorResponse,
    VendaDiretaCreate,
)
from ..security import get_current_user, require_permission
from ..services.atendimentos import (
    AtendimentoError,
    materialize_table_accounts_for_write,
    principal_command_for_table,
)
from ..websocket_manager import manager
from ..services.linked_complements import sync_linked_complements

router = APIRouter(
    prefix="/cardapio/modificadores",
    tags=["Modificadores e Complementos"]
)

# Tombstone interno para remover um grupo da configuração ativa sem quebrar
# referências históricas de pedidos. O schema público de criação não aceita esse
# valor; ele existe somente para reparos administrativos auditados.
ARCHIVED_MODIFIER_TYPE = "__archived__"


class OpcaoModificadorSnapshot(BaseModel):
    """State the editor actually loaded before the user started changing a group."""
    id: str
    nome: str
    preco_adicional: float
    ativo: StrictBool


class GrupoModificadorConfigSnapshot(BaseModel):
    """Editable group state read by the form, independent of option changes."""
    nome: str
    tipo: str
    min_selecoes: int
    max_selecoes: int
    validar_limites_no_pedido: StrictBool
    regra_preco_meio_a_meio: str
    categoria_ids: List[str]
    incluir_subcategorias: StrictBool
    grupo_origem_id: str | None
    preco_novo_adicional: float | None
    preco_novo_ovo: float | None


class GrupoModificadorCreateV2(GrupoModificadorCreate):
    validar_limites_no_pedido: StrictBool | None = None
    produto_ids_anteriores: Optional[List[str]] = None
    opcoes_originais: Optional[List[OpcaoModificadorSnapshot]] = None
    configuracao_original: GrupoModificadorConfigSnapshot | None = None
    categoria_ids: List[str] = Field(default_factory=list)
    incluir_subcategorias: bool = True
    grupo_origem_id: Optional[str] = None
    preco_novo_adicional: Optional[float] = Field(default=None, gt=0)
    preco_novo_ovo: Optional[float] = Field(default=None, gt=0)


class GrupoModificadorResponseV2(GrupoModificadorResponse):
    produto_ids_herdados: List[str] = Field(default_factory=list)
    validar_limites_no_pedido: bool = False
    categoria_ids: List[str] = Field(default_factory=list)
    incluir_subcategorias: bool = True
    grupo_origem_id: Optional[str] = None
    preco_novo_adicional: Optional[float] = None
    preco_novo_ovo: Optional[float] = None
    regra_preco_meio_a_meio: str = "maior_preco"


class ItemComModificadoresCreate(BaseModel):
    produto_id: str
    observacao: str = ""
    cliente_nome: str = "Consumo Geral"
    modificador_ids: List[str] = Field(default_factory=list, max_length=100)


class LancamentoComModificadoresCreate(BaseModel):
    garcom_id: str
    origem: Optional[Literal["smartpos"]] = None
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=128)
    itens: List[ItemComModificadoresCreate] = Field(min_length=1, max_length=200)


class VendaDiretaComModificadoresCreate(VendaDiretaCreate):
    itens: List[ItemComModificadoresCreate] = Field(min_length=1, max_length=200)


def _notify_catalog_update(
    background_tasks: BackgroundTasks,
    restaurante_id: int,
    message: str,
) -> None:
    background_tasks.add_task(
        manager.broadcast,
        {"event": "catalog_updated", "message": message},
        restaurante_id,
    )


def _serialize_grupo(
    grupo: GrupoModificador,
    db: Session,
    *,
    include_inactive_options: bool = True,
) -> GrupoModificadorResponseV2:
    options_query = db.query(OpcaoModificador).filter(
        OpcaoModificador.grupo_id == grupo.id,
        OpcaoModificador.arquivada.is_(False),
        OpcaoModificador.restaurante_id == grupo.restaurante_id,
    )
    if not include_inactive_options:
        options_query = options_query.filter(OpcaoModificador.ativo.is_(True))
    opcoes = options_query.all()
    produtos_vinculados = db.query(ProdutoGrupoModificador.produto_id).filter(
        ProdutoGrupoModificador.grupo_id == grupo.id,
        ProdutoGrupoModificador.restaurante_id == grupo.restaurante_id,
    ).all()
    categorias_vinculadas = db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.grupo_id == grupo.id,
        CategoriaGrupoModificador.restaurante_id == grupo.restaurante_id,
    ).all()
    return GrupoModificadorResponseV2(
        id=grupo.id,
        nome=grupo.nome,
        grupo_origem_id=grupo.grupo_origem_id,
        preco_novo_adicional=grupo.preco_novo_adicional,
        preco_novo_ovo=grupo.preco_novo_ovo,
        min_selecoes=grupo.min_selecoes,
        max_selecoes=grupo.max_selecoes,
        tipo=grupo.tipo,
        regra_preco_meio_a_meio=getattr(grupo, "regra_preco_meio_a_meio", None) or "maior_preco",
        validar_limites_no_pedido=bool(grupo.validar_limites_no_pedido),
        opcoes=[
            OpcaoModificadorResponse(
                id=op.id,
                opcao_origem_id=op.opcao_origem_id,
                grupo_id=op.grupo_id,
                nome=op.nome,
                preco_adicional=float(op.preco_adicional or 0.0),
                ativo=op.ativo,
            )
            for op in opcoes
        ],
        produto_ids=[p[0] for p in produtos_vinculados],
        categoria_ids=[str(link.categoria_id) for link in categorias_vinculadas],
        incluir_subcategorias=(
            all(bool(link.incluir_subcategorias) for link in categorias_vinculadas)
            if categorias_vinculadas else True
        ),
    )


def _serialize_grupos(
    grupos: List[GrupoModificador],
    db: Session,
    *,
    include_inactive_options: bool = True,
) -> List[GrupoModificadorResponseV2]:
    """Serializa uma coleção em lote sem fazer três consultas por grupo."""
    if not grupos:
        return []

    restaurante_id = grupos[0].restaurante_id
    group_ids = [grupo.id for grupo in grupos]

    options_query = db.query(OpcaoModificador).filter(
        OpcaoModificador.restaurante_id == restaurante_id,
        OpcaoModificador.grupo_id.in_(group_ids),
        OpcaoModificador.arquivada.is_(False),
    )
    if not include_inactive_options:
        options_query = options_query.filter(OpcaoModificador.ativo.is_(True))
    options_by_group: dict[str, list[OpcaoModificador]] = {}
    for option in options_query.all():
        options_by_group.setdefault(str(option.grupo_id), []).append(option)

    product_ids_by_group: dict[str, list[str]] = {}
    for product_id, group_id in db.query(
        ProdutoGrupoModificador.produto_id,
        ProdutoGrupoModificador.grupo_id,
    ).filter(
        ProdutoGrupoModificador.restaurante_id == restaurante_id,
        ProdutoGrupoModificador.grupo_id.in_(group_ids),
    ).all():
        product_ids_by_group.setdefault(str(group_id), []).append(str(product_id))

    categories_by_group: dict[str, list[CategoriaGrupoModificador]] = {}
    for link in db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.restaurante_id == restaurante_id,
        CategoriaGrupoModificador.grupo_id.in_(group_ids),
    ).all():
        categories_by_group.setdefault(str(link.grupo_id), []).append(link)

    payloads: list[GrupoModificadorResponseV2] = []
    for grupo in grupos:
        opcoes = options_by_group.get(str(grupo.id), [])
        categorias_vinculadas = categories_by_group.get(str(grupo.id), [])
        payloads.append(
            GrupoModificadorResponseV2(
                id=grupo.id,
                nome=grupo.nome,
                grupo_origem_id=grupo.grupo_origem_id,
                preco_novo_adicional=grupo.preco_novo_adicional,
                preco_novo_ovo=grupo.preco_novo_ovo,
                min_selecoes=grupo.min_selecoes,
                max_selecoes=grupo.max_selecoes,
                tipo=grupo.tipo,
                regra_preco_meio_a_meio=getattr(grupo, "regra_preco_meio_a_meio", None) or "maior_preco",
                validar_limites_no_pedido=bool(grupo.validar_limites_no_pedido),
                opcoes=[
                    OpcaoModificadorResponse(
                        id=op.id,
                        opcao_origem_id=op.opcao_origem_id,
                        grupo_id=op.grupo_id,
                        nome=op.nome,
                        preco_adicional=float(op.preco_adicional or 0.0),
                        ativo=op.ativo,
                    )
                    for op in opcoes
                ],
                produto_ids=product_ids_by_group.get(str(grupo.id), []),
                categoria_ids=[str(link.categoria_id) for link in categorias_vinculadas],
                incluir_subcategorias=(
                    all(bool(link.incluir_subcategorias) for link in categorias_vinculadas)
                    if categorias_vinculadas else True
                ),
            )
        )
    return payloads


def _configure_sync(db: Session, rest_id: int, grupo: GrupoModificador, payload: GrupoModificadorCreateV2) -> None:
    # Older clients can edit unrelated fields without silently disabling the link.
    if "grupo_origem_id" not in payload.model_fields_set:
        return
    source_id = payload.grupo_origem_id
    if source_id:
        source = db.query(GrupoModificador).filter_by(id=source_id, restaurante_id=rest_id).first()
        if not source or source.id == grupo.id or source.grupo_origem_id or source.tipo == ARCHIVED_MODIFIER_TYPE:
            raise HTTPException(422, "Escolha um grupo de origem independente deste restaurante.")
        if db.query(GrupoModificador).filter_by(restaurante_id=rest_id, grupo_origem_id=grupo.id).first():
            raise HTTPException(422, "Um grupo de origem não pode depender de outro grupo.")
        if grupo.grupo_origem_id and grupo.grupo_origem_id != source_id:
            raise HTTPException(409, "Desative a sincronização antes de trocar a origem.")
        if payload.preco_novo_adicional is None or payload.preco_novo_ovo is None:
            raise HTTPException(422, "Informe os preços dos novos adicionais e ovos.")
    else:
        for option in db.query(OpcaoModificador).filter_by(restaurante_id=rest_id, grupo_id=grupo.id).all():
            option.opcao_origem_id = None
    grupo.grupo_origem_id = source_id
    grupo.preco_novo_adicional = payload.preco_novo_adicional if source_id else None
    grupo.preco_novo_ovo = payload.preco_novo_ovo if source_id else None


def _validate_product_ids(db: Session, restaurante_id: int, product_ids: List[str]) -> None:
    normalized = list(dict.fromkeys(str(pid).strip() for pid in product_ids if str(pid).strip()))
    if not normalized:
        return
    count = db.query(Produto).filter(
        Produto.restaurante_id == restaurante_id,
        Produto.id.in_(normalized),
    ).count()
    if count != len(normalized):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Um ou mais produtos não pertencem ao restaurante ativo.",
        )


def _assert_group_snapshot(
    db: Session,
    restaurante_id: int,
    grupo_id: str,
    original_options: List[OpcaoModificadorSnapshot],
) -> None:
    """Do not let an old group form restore paused items or archive newly added items."""
    current = db.query(OpcaoModificador).filter(
        OpcaoModificador.restaurante_id == restaurante_id,
        OpcaoModificador.grupo_id == grupo_id,
        OpcaoModificador.arquivada.is_(False),
    ).all()
    expected_by_id = {option.id: option for option in original_options}
    current_by_id = {option.id: option for option in current}
    if len(expected_by_id) != len(original_options) or expected_by_id.keys() != current_by_id.keys():
        raise HTTPException(409, "O grupo mudou em outro acesso. Feche e reabra o cadastro antes de salvar.")
    for option_id, expected in expected_by_id.items():
        actual = current_by_id[option_id]
        if (
            bool(actual.ativo) != expected.ativo
            or actual.nome != expected.nome
            or float(actual.preco_adicional or 0) != expected.preco_adicional
        ):
            raise HTTPException(409, "O grupo mudou em outro acesso. Feche e reabra o cadastro antes de salvar.")


def _sync_group_options(
    db: Session,
    *,
    restaurante_id: int,
    grupo_id: str,
    requested_options: list,
) -> None:
    """Atualiza opções em lugar para preservar FKs históricas de pedidos."""
    existing = db.query(OpcaoModificador).filter(
        OpcaoModificador.restaurante_id == restaurante_id,
        OpcaoModificador.grupo_id == grupo_id,
        OpcaoModificador.arquivada.is_(False),
    ).all()
    existing_by_id = {str(option.id): option for option in existing}

    requested_existing_ids: set[str] = set()
    for option in requested_options:
        if not option.id:
            continue
        option_id = str(option.id)
        if option_id in requested_existing_ids:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A mesma opção não pode aparecer mais de uma vez no grupo.",
            )
        current = existing_by_id.get(option_id)
        if current is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Uma ou mais opções não pertencem ao grupo ativo.",
            )
        requested_existing_ids.add(option_id)

    removed_ids = [
        option_id
        for option_id in existing_by_id
        if option_id not in requested_existing_ids
    ]
    if any(existing_by_id[option_id].opcao_origem_id for option_id in removed_ids):
        raise HTTPException(409, "Remova o complemento no grupo de origem; seu adicional acompanha a remoção.")

    for option in requested_options:
        if option.id:
            current = existing_by_id[str(option.id)]
            current.nome = option.nome.strip()
            current.preco_adicional = option.preco_adicional or 0.0
            current.ativo = option.ativo
            continue
        db.add(
            OpcaoModificador(
                id=f"opmod-{uuid.uuid4().hex[:8]}",
                restaurante_id=restaurante_id,
                grupo_id=grupo_id,
                nome=option.nome.strip(),
                preco_adicional=option.preco_adicional or 0.0,
                ativo=option.ativo,
            )
        )

    if removed_ids:
        # Keep option/group IDs and historical prices; remove only from active catalog.
        followers = db.query(OpcaoModificador).filter(
            OpcaoModificador.restaurante_id == restaurante_id,
            OpcaoModificador.opcao_origem_id.in_(removed_ids),
        ).all()
        for option in [existing_by_id[option_id] for option_id in removed_ids] + followers:
            option.arquivada = True
            option.ativo = False


@router.get("/grupos", response_model=List[GrupoModificadorResponseV2])
def listar_grupos(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    del current_user
    rest_id = require_tenant_id()
    grupos = db.query(GrupoModificador).filter(
        GrupoModificador.restaurante_id == rest_id,
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).all()
    result = _serialize_grupos(grupos, db)
    by_id = {group.id: group for group in result}
    for pid, ids in inherited_modifier_groups(db, rest_id).items():
        for gid in ids:
            if gid in by_id:
                by_id[gid].produto_ids_herdados.append(pid)
    return result


@router.get("/categorias-hierarquia")
def listar_categorias_hierarquia(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    del current_user
    return category_hierarchy_payload(db, require_tenant_id())


@router.get("/efetivos")
def listar_modificadores_efetivos(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    del current_user
    rest_id = require_tenant_id()
    products = db.query(Produto).filter(Produto.restaurante_id == rest_id).all()
    return effective_modifier_payloads_by_product(db, rest_id, products)


@router.get("/publico/{restaurante_id}", response_model=List[GrupoModificadorResponseV2])
def listar_grupos_publico(restaurante_id: int = Path(..., gt=0), db: Session = Depends(get_db)):
    from .cardapio_digital import public_tenant_scope

    with public_tenant_scope(str(restaurante_id), None, db) as rest_id:
        grupos = db.query(GrupoModificador).filter(
            GrupoModificador.restaurante_id == rest_id,
            GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
        ).all()
        return _serialize_grupos(grupos, db, include_inactive_options=False)


@router.post("/grupos", response_model=GrupoModificadorResponseV2, status_code=status.HTTP_201_CREATED)
def criar_grupo(
    payload: GrupoModificadorCreateV2,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    del current_user
    return _create_group(payload, background_tasks, db, require_tenant_id())


@router.post("/grupos/criacao-confirmada", response_model=GrupoModificadorResponseV2, status_code=status.HTTP_201_CREATED)
def criar_grupo_confirmado(
    payload: GrupoModificadorCreateV2,
    background_tasks: BackgroundTasks,
    intention_id: uuid.UUID = Header(alias="X-Idempotency-Key"),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    del current_user
    return _create_group(payload, background_tasks, db, require_tenant_id(), intention_id)


def _create_group(
    payload: GrupoModificadorCreateV2,
    background_tasks: BackgroundTasks,
    db: Session,
    rest_id: int,
    intention_id: uuid.UUID | None = None,
) -> GrupoModificadorResponseV2:
    _lock_catalog(db, rest_id)
    # Read under the same tenant lock as other catalog mutations. A concurrent
    # submit will see the committed receipt or retry the rolled-back creation.
    receipt_key = str(intention_id) if intention_id is not None else None
    if receipt_key is not None:
        serialized_payload = json.dumps(payload.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        digest = hashlib.sha256(serialized_payload.encode("utf-8")).hexdigest()
        receipt = db.get(ModifierGroupCreationReceipt, (rest_id, receipt_key))
        if receipt is not None:
            if receipt.payload_digest != digest:
                raise HTTPException(409, "Esta tentativa pertence a outro cadastro de complementos. Confira o cadastro antes de tentar novamente.")
            return GrupoModificadorResponseV2.model_validate(receipt.response)
    _validate_product_ids(db, rest_id, payload.produto_ids or [])
    if payload.validar_limites_no_pedido and payload.max_selecoes < payload.min_selecoes:
        raise HTTPException(422, "O máximo de escolhas deve ser maior ou igual ao mínimo.")
    grupo_id = f"gmod-{uuid.uuid4().hex[:8]}"
    novo_grupo = GrupoModificador(
        id=grupo_id,
        restaurante_id=rest_id,
        nome=payload.nome.strip(),
        min_selecoes=payload.min_selecoes,
        max_selecoes=payload.max_selecoes,
        tipo=payload.tipo,
        validar_limites_no_pedido=bool(payload.validar_limites_no_pedido),
        regra_preco_meio_a_meio=(
            payload.regra_preco_meio_a_meio if payload.tipo == "meio_a_meio" else "maior_preco"
        ),
    )
    db.add(novo_grupo)
    db.flush()
    if payload.opcoes:
        for op in payload.opcoes:
            db.add(OpcaoModificador(
                id=f"opmod-{uuid.uuid4().hex[:8]}", restaurante_id=rest_id,
                grupo_id=grupo_id, nome=op.nome.strip(),
                preco_adicional=op.preco_adicional or 0.0, ativo=op.ativo,
            ))
    if payload.produto_ids:
        for pid in dict.fromkeys(payload.produto_ids):
            db.add(ProdutoGrupoModificador(restaurante_id=rest_id, produto_id=pid, grupo_id=grupo_id))
    try:
        replace_category_links_for_group(
            db, restaurante_id=rest_id, grupo_id=grupo_id,
            categoria_ids=payload.categoria_ids,
            incluir_subcategorias=payload.incluir_subcategorias,
        )
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    _configure_sync(db, rest_id, novo_grupo, payload)
    db.flush()
    sync_linked_complements(db, rest_id, novo_grupo.id)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, group_ids={novo_grupo.id})
    result = None
    if receipt_key is not None:
        # Use the stored values (including Numeric rounding), as the legacy
        # response does after commit, without separating the receipt's commit.
        db.expire_all()
        result = _serialize_grupo(novo_grupo, db)
        db.add(ModifierGroupCreationReceipt(
            restaurante_id=rest_id,
            intention_id=receipt_key,
            payload_digest=digest,
            response=result.model_dump(mode="json"),
        ))
    db.commit()
    if result is None:
        db.refresh(novo_grupo)
    _notify_catalog_update(background_tasks, rest_id, "Grupo de complementos criado.")
    return result if result is not None else _serialize_grupo(novo_grupo, db)


class OpcaoDisponibilidadeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ativo: StrictBool
    ativo_anterior: Optional[StrictBool] = None


class OpcaoDisponibilidadeDiaria(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=200)
    ativo: StrictBool
    ativo_anterior: StrictBool


class CardapioDiarioUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    opcoes: List[OpcaoDisponibilidadeDiaria] = Field(min_length=1, max_length=500)


@router.patch("/cardapio-diario")
def atualizar_cardapio_diario(
    payload: CardapioDiarioUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """One transaction for availability only; preserve identities, prices and size rules."""
    del current_user
    rest_id = require_tenant_id()
    ids = [option.id for option in payload.opcoes]
    if len(ids) != len(set(ids)):
        raise HTTPException(422, "Há opções repetidas na revisão do cardápio.")
    _lock_catalog(db, rest_id)
    options = db.query(OpcaoModificador).join(
        GrupoModificador,
        (GrupoModificador.id == OpcaoModificador.grupo_id)
        & (GrupoModificador.restaurante_id == OpcaoModificador.restaurante_id),
    ).filter(
        OpcaoModificador.restaurante_id == rest_id,
        OpcaoModificador.id.in_(ids),
        OpcaoModificador.arquivada.is_(False),
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).all()
    by_id = {option.id: option for option in options}
    if len(by_id) != len(ids):
        db.rollback()
        raise HTTPException(404, "Uma opção não está mais disponível neste cadastro. Atualize antes de revisar.")
    for change in payload.opcoes:
        option = by_id[change.id]
        if option.opcao_origem_id:
            db.rollback()
            raise HTTPException(409, "Altere a disponibilidade no complemento de origem.")
        # Refuse a stale availability snapshot rather than overwriting a concurrent edit.
        if option.ativo != change.ativo_anterior:
            db.rollback()
            raise HTTPException(409, "O cardápio foi alterado em outro acesso. Atualize e revise novamente.")
    changed_groups = {by_id[change.id].grupo_id for change in payload.opcoes if by_id[change.id].ativo != change.ativo}
    affected_groups = affected_modifier_group_ids(db, rest_id, changed_groups)
    before = snapshot_required_modifier_feasibility(db, rest_id, group_ids=affected_groups)
    updated = 0
    for change in payload.opcoes:
        option = by_id[change.id]
        if option.ativo != change.ativo:
            option.ativo = change.ativo
            updated += 1
    db.flush()
    for group_id in sorted(changed_groups):
        sync_linked_complements(db, rest_id, group_id)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, group_ids=affected_groups, before=before)
    db.commit()
    if updated:
        _notify_catalog_update(background_tasks, rest_id, "Cardápio do dia atualizado.")
    return {"atualizadas": updated}


@router.patch("/opcoes/{opcao_id}/disponibilidade", response_model=OpcaoModificadorResponse)
def atualizar_disponibilidade_opcao(
    opcao_id: str,
    payload: OpcaoDisponibilidadeUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    """Pausa/reativa uma opção sem recriar grupo, vínculos ou IDs históricos."""
    del current_user
    rest_id = require_tenant_id()
    _lock_catalog(db, rest_id)
    opcao = db.query(OpcaoModificador).join(
        GrupoModificador,
        (GrupoModificador.id == OpcaoModificador.grupo_id)
        & (GrupoModificador.restaurante_id == OpcaoModificador.restaurante_id),
    ).filter(
        OpcaoModificador.id == opcao_id,
        OpcaoModificador.arquivada.is_(False),
        OpcaoModificador.restaurante_id == rest_id,
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).one_or_none()
    if opcao is None:
        raise HTTPException(status_code=404, detail="Opção não encontrada.")
    if opcao.opcao_origem_id:
        raise HTTPException(409, "Altere a disponibilidade no complemento de origem.")
    if payload.ativo_anterior is not None and opcao.ativo != payload.ativo_anterior:
        raise HTTPException(409, "A disponibilidade mudou em outro acesso. Atualize o cadastro antes de tentar novamente.")
    affected_groups = affected_modifier_group_ids(db, rest_id, {opcao.grupo_id})
    before = snapshot_required_modifier_feasibility(db, rest_id, group_ids=affected_groups)
    opcao.ativo = payload.ativo
    db.flush()
    sync_linked_complements(db, rest_id, opcao.grupo_id)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, group_ids=affected_groups, before=before)
    db.commit()
    db.refresh(opcao)
    _notify_catalog_update(background_tasks, rest_id, "Disponibilidade de complemento atualizada.")
    return opcao


def _replace_direct_links(db, rest_id, grupo_id, product_ids, previous):
    links = db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rest_id, grupo_id=grupo_id).all()
    by_product = {link.produto_id: link for link in links}
    if previous is not None and set(previous) != set(by_product):
        raise HTTPException(409, "Os vínculos mudaram. Reabra o grupo para conferir.")
    if any(link.min_selecoes is not None and link.produto_id not in product_ids for link in links):
        db.rollback()
        raise HTTPException(422, "Remova o grupo na configuração da marmita antes de desvincular.")
    for link in links:
        if link.produto_id not in product_ids:
            db.delete(link)
    for pid in product_ids - by_product.keys():
        db.add(ProdutoGrupoModificador(restaurante_id=rest_id, produto_id=pid, grupo_id=grupo_id))


class DirectLinks(BaseModel):
    model_config = ConfigDict(extra="forbid")
    produto_ids: List[str]
    produto_ids_anteriores: List[str]


@router.patch("/grupos/{grupo_id}/produtos")
def assign_products(
    grupo_id: str,
    payload: DirectLinks,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    rest_id = require_tenant_id()
    _lock_catalog(db, rest_id)
    group = db.query(GrupoModificador).filter(
        GrupoModificador.restaurante_id == rest_id,
        GrupoModificador.id == grupo_id,
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).first()
    if not group:
        raise HTTPException(404, "Grupo não encontrado.")
    if any(not pid or pid != pid.strip() for pid in payload.produto_ids):
        raise HTTPException(422, "Produto inválido.")
    _validate_product_ids(db, rest_id, payload.produto_ids)
    selected = set(payload.produto_ids)
    added = selected - set(payload.produto_ids_anteriores)
    if added:
        inherited = inherited_modifier_groups(db, rest_id)
        if any(grupo_id in inherited.get(pid, ()) for pid in added):
            raise HTTPException(409, "O produto já recebe o grupo da categoria ou família.")
        if db.query(Produto).filter(Produto.restaurante_id == rest_id, Produto.id.in_(added),
                                    Produto.marmitaria_tamanho.isnot(None)).first():
            raise HTTPException(422, "Configure os limites da quentinha em Produtos.")
    affected = affected_modifier_group_ids(db, rest_id, {grupo_id})
    before = snapshot_required_modifier_feasibility(db, rest_id, group_ids=affected)
    _replace_direct_links(db, rest_id, grupo_id, selected, payload.produto_ids_anteriores)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, group_ids=affected, before=before)
    db.commit()
    _notify_catalog_update(background_tasks, rest_id, "Vínculos de complementos atualizados.")
    return {"produto_ids": sorted(selected)}


@router.put("/grupos/{grupo_id}", response_model=GrupoModificadorResponseV2)
def atualizar_grupo(
    grupo_id: str,
    payload: GrupoModificadorCreateV2,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    del current_user
    rest_id = require_tenant_id()
    _lock_catalog(db, rest_id)
    grupo = db.query(GrupoModificador).filter(
        GrupoModificador.restaurante_id == rest_id,
        GrupoModificador.id == grupo_id,
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).first()
    if not grupo:
        raise HTTPException(status_code=404, detail="Grupo não encontrado.")
    if payload.configuracao_original is not None:
        current_config = _serialize_grupo(grupo, db).model_dump()
        expected_config = payload.configuracao_original.model_dump()
        for field, expected in expected_config.items():
            actual = current_config[field]
            if field == "categoria_ids":
                actual, expected = set(actual), set(expected)
            if actual != expected:
                raise HTTPException(409, "O grupo mudou em outro acesso. Feche e reabra o cadastro antes de salvar.")
    _validate_product_ids(db, rest_id, payload.produto_ids or [])
    strict_limits = (
        grupo.validar_limites_no_pedido
        if payload.validar_limites_no_pedido is None
        else payload.validar_limites_no_pedido
    )
    if strict_limits and payload.max_selecoes < payload.min_selecoes:
        raise HTTPException(422, "O máximo de escolhas deve ser maior ou igual ao mínimo.")
    affected_groups = affected_modifier_group_ids(db, rest_id, {grupo.id})
    before = snapshot_required_modifier_feasibility(db, rest_id, group_ids=affected_groups)
    if payload.opcoes is not None:
        if payload.opcoes_originais is not None:
            _assert_group_snapshot(db, rest_id, grupo_id, payload.opcoes_originais)
        _sync_group_options(
            db,
            restaurante_id=rest_id,
            grupo_id=grupo_id,
            requested_options=payload.opcoes,
        )
    grupo.nome = payload.nome.strip()
    grupo.min_selecoes = payload.min_selecoes
    grupo.max_selecoes = payload.max_selecoes
    grupo.tipo = payload.tipo
    grupo.validar_limites_no_pedido = strict_limits
    grupo.regra_preco_meio_a_meio = (
        payload.regra_preco_meio_a_meio if payload.tipo == "meio_a_meio" else "maior_preco"
    )
    if payload.produto_ids is not None:
        product_ids = set(payload.produto_ids)
        _replace_direct_links(db, rest_id, grupo_id, product_ids, payload.produto_ids_anteriores)
    try:
        replace_category_links_for_group(
            db, restaurante_id=rest_id, grupo_id=grupo_id,
            categoria_ids=payload.categoria_ids,
            incluir_subcategorias=payload.incluir_subcategorias,
        )
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    _configure_sync(db, rest_id, grupo, payload)
    db.flush()
    sync_linked_complements(db, rest_id, grupo.id)
    db.flush()
    validate_feasible_required_modifier_groups(db, rest_id, group_ids=affected_groups, before=before)
    db.commit()
    db.refresh(grupo)
    _notify_catalog_update(background_tasks, rest_id, "Grupo de complementos atualizado.")
    return _serialize_grupo(grupo, db)


@router.delete("/grupos/{grupo_id}", status_code=status.HTTP_204_NO_CONTENT)
def deletar_grupo(
    grupo_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("catalogo:administrar")),
):
    del current_user
    rest_id = require_tenant_id()
    _lock_catalog(db, rest_id)
    grupo = db.query(GrupoModificador).filter(
        GrupoModificador.restaurante_id == rest_id,
        GrupoModificador.id == grupo_id,
        GrupoModificador.tipo != ARCHIVED_MODIFIER_TYPE,
    ).first()
    if not grupo:
        raise HTTPException(status_code=404, detail="Grupo não encontrado.")
    if grupo.grupo_origem_id or db.query(GrupoModificador).filter_by(restaurante_id=rest_id, grupo_origem_id=grupo_id).first():
        raise HTTPException(409, "Desative a sincronização dos adicionais antes de excluir o grupo.")
    if db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rest_id, grupo_id=grupo_id).filter(ProdutoGrupoModificador.min_selecoes.isnot(None)).first() or db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.restaurante_id == rest_id,
        CategoriaGrupoModificador.grupo_id == grupo_id,
        CategoriaGrupoModificador.min_selecoes.isnot(None),
    ).first():
        raise HTTPException(409, "Grupo usado por tamanhos de marmita. Remova-o na configuração dos tamanhos antes de excluir.")
    db.query(ProdutoGrupoModificador).filter(
        ProdutoGrupoModificador.restaurante_id == rest_id,
        ProdutoGrupoModificador.grupo_id == grupo_id,
    ).delete()
    db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.restaurante_id == rest_id,
        CategoriaGrupoModificador.grupo_id == grupo_id,
    ).delete()
    db.query(OpcaoModificador).filter(
        OpcaoModificador.restaurante_id == rest_id,
        OpcaoModificador.grupo_id == grupo_id,
    ).update({OpcaoModificador.ativo: False, OpcaoModificador.arquivada: True}, synchronize_session=False)
    grupo.tipo = ARCHIVED_MODIFIER_TYPE
    db.commit()
    _notify_catalog_update(background_tasks, rest_id, "Grupo de complementos removido.")
    return None


@router.post("/venda-direta", response_model=ComandaDetail)
def criar_venda_direta_com_modificadores(
    payload: VendaDiretaComModificadoresCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:criar_rapido")),
):
    """Venda rápida preservando complementos e a família ativa da mesa."""
    normalized_type = (payload.tipo or "").strip().casefold()
    is_local = normalized_type in {"consumo no local", "mesa", "local"}

    # O PDV do Caixa usa sempre este endpoint, inclusive quando nenhum item tem
    # complemento. Se a mesa já possui atendimento, um novo clique é um novo
    # lote da MESMA família (#9-A -> #9-B), não uma nova conta numérica.
    if is_local and payload.mesa_id is not None:
        rid = require_tenant_id()
        try:
            materialize_table_accounts_for_write(
                db,
                rid,
                int(payload.mesa_id),
                actor_id=current_user.id,
            )
            principal = principal_command_for_table(db, rid, int(payload.mesa_id))
            if principal is not None:
                launch_payload = LancamentoComModificadoresCreate(
                    garcom_id=payload.garcom_id or current_user.id,
                    origem=(
                        "smartpos"
                        if getattr(payload, "origem", None) == "smartpos"
                        else None
                    ),
                    idempotency_key=payload.idempotency_key,
                    itens=payload.itens,
                )
                WaiterModifiersAdapter.handle_launch_items(
                    comanda_id=principal.id,
                    lancamento_in=launch_payload,
                    background_tasks=background_tasks,
                    db=db,
                    current_user=current_user,
                )
                completed = (
                    db.query(Comanda)
                    .options(
                        joinedload(Comanda.itens).joinedload(Item.produto),
                        joinedload(Comanda.lancamentos).joinedload(Lancamento.itens).joinedload(Item.produto),
                        joinedload(Comanda.criada_por),
                    )
                    .filter(
                        Comanda.restaurante_id == rid,
                        Comanda.id == principal.id,
                    )
                    .first()
                )
                if completed is None:
                    raise HTTPException(
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="Pedido confirmado, mas a comanda não pôde ser reconstruída.",
                    )
                return completed
        except AtendimentoError as exc:
            db.rollback()
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    return PosAdapter.handle_create_pos_order(
        venda_in=payload,
        background_tasks=background_tasks,
        db=db,
        current_user=current_user,
    )


@router.post("/lancamentos/{comanda_id}", response_model=LancamentoResponse)
def lancar_itens_com_modificadores(
    comanda_id: str,
    payload: LancamentoComModificadoresCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Lança pedido de garçom/caixa preservando os IDs canônicos dos complementos."""
    return WaiterModifiersAdapter.handle_launch_items(
        comanda_id=comanda_id,
        lancamento_in=payload,
        background_tasks=background_tasks,
        db=db,
        current_user=current_user,
    )