import uuid
import datetime
from hashlib import sha256
import json
import re
from fastapi import APIRouter, Depends, HTTPException, status, BackgroundTasks, Request, Body
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy import and_, exists, func, or_
from typing import List, Literal, Optional
from time import perf_counter
from pydantic import BaseModel, Field
import logging

from ..database import get_db, current_restaurante_id, require_tenant_id, tenant_session_scope
from ..config import settings
from ..domain.orders.state_machine import OrderStateMachine
from ..domain.orders.types import FulfillmentType, normalize_to_fulfillment
from ..services.operational_modes import mode_is_allowed, presential_enabled_for_tenant
from ..models import (
    CaixaTurno,
    Comanda,
    ConfiguracaoRestaurante,
    Mesa,
    Usuario,
    Lancamento,
    Item,
    ActivityLog,
    Motoboy,
    MotoboyTokenAtivo,
    Restaurante,
)
from ..schemas import (
    ComandaResponse, ComandaDetail, ComandaCreate, ExternalOrderSource,
    LancamentoCreate, ItemResponse, ItemUpdate,
    MotoboyCreate, MotoboyResponse, VendaDiretaCreate
)
from ..security import (
    ensure_permission,
    get_current_user,
    require_permission,
    create_motoboy_token,
    verify_motoboy_token,
    motoboy_rate_limiter,
)
from ..websocket_manager import manager
from ..services.order_read_projection import project_check_details
from ..services.courier_order_projection import load_external_order_sources
from ..services.order_financials import payable_total
from ..services.inventory import consumir_estoque_dos_itens, estornar_estoque_dos_itens
from ..services.atendimentos import (
    ensure_atendimento_for_comanda,
)
from ..application.printing import (
    PrintAction,
    PrintIntent,
    PrintSourceType,
    PrintingApplicationService,
    UniversalPrintingError,
)
from ..waiter_permissions import (
    is_waiter,
    require_order_reader,
    require_salon_order_operator,
    require_waiter_permission,
)
from ..services.plan_entitlements import (
    ENTITLEMENT_COURIER_APP,
    require_plan_entitlement,
)
from ..adapters.orders.pos_adapter import PosAdapter

logger = logging.getLogger("koma.orders")

router = APIRouter(
    prefix="/comandas",
    tags=["Comandas e Pedidos"]
)


from ..services.shifts import require_open_cash_shift
from ..services.order_numbers import gerar_novo_numero_pedido_atomico as gerar_novo_numero_pedido
from ..domain.orders.types import OrderStatus, normalize_to_order_status, uses_table_order_family


def _agendar_notificacao_whatsapp_status(
    background_tasks: BackgroundTasks,
    db: Session,
    comanda: Comanda,
    status_anterior: Optional[str],
    novo_status: str,
) -> None:
    # Compatibility hook for existing order routes. The central transactional
    # outbox owns notices; legacy per-status background sends are retired.
    return

# ----------------- READ ENDPOINTS -----------------

from ..services.cash_reconciliation import (
    operational_online_payment_filter as _operational_online_payment_filter,
)


@router.get("/", response_model=List[ComandaResponse])
def get_comandas(
    mesa_id: Optional[int] = None,
    fechada: Optional[bool] = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Retorna a lista de comandas, com filtros opcionais por mesa e status (aberta/fechada).
    """
    require_order_reader(current_user)
    rest_id = require_tenant_id()
    query = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        _operational_online_payment_filter(),
    )
    if mesa_id is not None:
        query = query.filter(Comanda.mesa_id == mesa_id)
    if fechada is not None:
        query = query.filter(Comanda.fechada == fechada)
    return query.order_by(Comanda.criado_em.asc(), Comanda.id.asc()).all()

@router.get("/detalhes/todos", response_model=List[ComandaDetail])
def get_comandas_detalhes(
    mesa_id: Optional[int] = None,
    fechada: Optional[bool] = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Retorna a lista de comandas completas (com itens e lançamentos), com filtros opcionais.
    """
    require_order_reader(current_user)
    query = db.query(Comanda).options(
        selectinload(Comanda.itens).joinedload(Item.produto),
        joinedload(Comanda.criada_por),
        selectinload(Comanda.lancamentos),
    ).filter(
        Comanda.restaurante_id == require_tenant_id(),
        _operational_online_payment_filter(),
    )
    if mesa_id is not None:
        query = query.filter(Comanda.mesa_id == mesa_id)
    if fechada is not None:
        query = query.filter(Comanda.fechada == fechada)
    checks = query.order_by(Comanda.criado_em.asc(), Comanda.id.asc()).all()
    for check in checks:
        items_by_launch: dict[str, list[Item]] = {}
        for item in check.itens:
            if item.lancamento_id:
                items_by_launch.setdefault(item.lancamento_id, []).append(item)
        for launch in check.lancamentos:
            set_committed_value(launch, "itens", items_by_launch.get(launch.id, []))
    return project_check_details(db, checks, require_tenant_id())

@router.get("/{comanda_id}", response_model=ComandaDetail)
def get_comanda(comanda_id: str, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """
    Retorna os detalhes completos de uma comanda específica (incluindo lançamentos e itens).
    """
    require_order_reader(current_user)
    comanda = (
        db.query(Comanda)
        .options(
            joinedload(Comanda.itens).joinedload(Item.produto),
            joinedload(Comanda.criada_por),
            selectinload(Comanda.lancamentos).selectinload(Lancamento.itens).joinedload(Item.produto),
        )
        .filter(
            Comanda.restaurante_id == require_tenant_id(),
            Comanda.id == comanda_id,
            _operational_online_payment_filter(),
        )
        .first()
    )
    if not comanda:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda não encontrada"
        )
    return project_check_details(db, [comanda], require_tenant_id())[0]

# ----------------- WRITE/ACTION ENDPOINTS -----------------

def _find_pickup_open_replay(db: Session, tenant_id: int, key: str, fingerprint: str) -> Comanda | None:
    existing = db.query(Comanda).filter_by(restaurante_id=tenant_id, idempotency_key=key).first()
    if existing and existing.idempotency_fingerprint != fingerprint:
        raise HTTPException(status_code=409, detail="A chave já foi usada para abrir outra retirada.")
    return existing


@router.post("/", response_model=ComandaResponse, status_code=status.HTTP_201_CREATED)
def abrir_comanda(comanda_in: ComandaCreate, background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """
    Abre uma nova comanda para uma mesa (ou sem mesa para retirada).
    """
    if comanda_in.tipo.strip().lower() in {
        "delivery", "entrega", "retirada", "viagem"
    }:
        require_waiter_permission(
            db,
            current_user,
            "perm_garcom_delivery",
        )
    else:
        require_salon_order_operator(current_user, "abrir comandas de mesa")

    rid = require_tenant_id()
    pickup_key = None
    fingerprint = None
    if comanda_in.idempotency_key:
        if comanda_in.tipo != "Retirada" or comanda_in.mesa_id is None:
            raise HTTPException(status_code=422, detail="A chave de abertura exige uma retirada vinculada a uma mesa.")
        pickup_key = f"abrir-retirada:{comanda_in.idempotency_key}"
        intent = comanda_in.model_dump_json(exclude={"idempotency_key"})
        fingerprint = sha256(f"{current_user.id}:{intent}".encode()).hexdigest()
        existing = _find_pickup_open_replay(db, rid, pickup_key, fingerprint)
        if existing is not None:
            return existing

    require_open_cash_shift(db, rid)

    # 1. Validar se a mesa existe (se mesa_id for informado)
    if comanda_in.mesa_id is not None:
        if comanda_in.tipo in ("Delivery", "Entrega"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Pedidos de delivery não podem ser vinculados a uma mesa.",
            )
        mesa = db.query(Mesa).filter(
            Mesa.restaurante_id == rid,
            Mesa.id == comanda_in.mesa_id,
        ).with_for_update().first()
        if not mesa:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Mesa {comanda_in.mesa_id} não encontrada"
            )

        if pickup_key is not None and fingerprint is not None:
            existing = _find_pickup_open_replay(db, rid, pickup_key, fingerprint)
            if existing is not None:
                return existing

        # 2. A mesma mesa pode ter comandas separadas por cliente (apenas Consumo no Local).
        if comanda_in.tipo == "Consumo no Local":
            comandas_abertas = db.query(Comanda).filter(
                Comanda.restaurante_id == rid,
                Comanda.mesa_id == comanda_in.mesa_id,
                Comanda.tipo == "Consumo no Local",
                Comanda.fechada == False
            ).order_by(Comanda.criado_em.asc()).all()
        else:
            comandas_abertas = []
        identificador = (comanda_in.identificador or "").strip()
        if comandas_abertas:
            if not identificador:
                comanda_geral = next(
                    (
                        comanda
                        for comanda in comandas_abertas
                        if not (comanda.identificador or "").strip()
                    ),
                    None,
                )
                existing_command = comanda_geral or comandas_abertas[0]
                ensure_atendimento_for_comanda(db, existing_command, actor_id=current_user.id)
                db.commit()
                return existing_command

            identificador_normalizado = identificador.casefold()
            comanda_do_cliente = next(
                (
                    comanda
                    for comanda in comandas_abertas
                    if (
                        (comanda.identificador or "").strip().casefold()
                        == identificador_normalizado
                    )
                ),
                None,
            )
            if comanda_do_cliente:
                ensure_atendimento_for_comanda(db, comanda_do_cliente, actor_id=current_user.id)
                db.commit()
                return comanda_do_cliente
            numero_pedido = comandas_abertas[0].numero_pedido
        else:
            numero_pedido = gerar_novo_numero_pedido(db)
    else:
        numero_pedido = gerar_novo_numero_pedido(db)

    requested_fulfillment = normalize_to_fulfillment(comanda_in.tipo)
    if requested_fulfillment == FulfillmentType.DINE_IN and not presential_enabled_for_tenant(db, rid):
        raise HTTPException(409, "Atendimento presencial está desativado. Conclua as comandas existentes.")
    if requested_fulfillment in {FulfillmentType.DELIVERY, FulfillmentType.PICKUP}:
        config = (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == rid)
            .one_or_none()
        )
        canonical_mode = "delivery" if requested_fulfillment == FulfillmentType.DELIVERY else "retirada"
        if not mode_is_allowed(config, canonical_mode):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Esta modalidade de pedido está desativada para o restaurante.",
            )

    # 3. Validar se o garçom existe
    garcom = db.query(Usuario).filter(
        Usuario.restaurante_id == rid,
        Usuario.id == comanda_in.garcom_id,
    ).first()
    if not garcom:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Garçom '{comanda_in.garcom_id}' não encontrado"
        )

    # 4. Criar comanda
    # Auto-define delivery_status: Entrega começa como 'pendente' (gaveta de aceite), Retirada já entra como 'producao'
    auto_delivery_status = comanda_in.delivery_status
    if comanda_in.tipo in ("Entrega", "Delivery") and auto_delivery_status is None:
        auto_delivery_status = "pendente"
    elif comanda_in.tipo == "Retirada" and auto_delivery_status is None:
        auto_delivery_status = "producao"

    try:
        nova_comanda = Comanda(
            id=f"c-{uuid.uuid4().hex[:8]}",
            restaurante_id=rid,
            mesa_id=comanda_in.mesa_id,
            garcom_id=comanda_in.garcom_id,
            tipo=comanda_in.tipo,
            identificador=comanda_in.identificador,
            numero_pedido=numero_pedido,
            fechada=False,
            criado_em=datetime.datetime.now(datetime.timezone.utc),
            delivery_status=auto_delivery_status,
            delivery_telefone=comanda_in.delivery_telefone,
            delivery_endereco=comanda_in.delivery_endereco,
            delivery_taxa=comanda_in.delivery_taxa,
            motoboy_id=comanda_in.motoboy_id,
            idempotency_key=pickup_key,
            idempotency_fingerprint=fingerprint,
            idempotency_fingerprint_version=1 if pickup_key else None,
        )
        db.add(nova_comanda)
        db.flush()
        if nova_comanda.tipo == "Consumo no Local" and nova_comanda.mesa_id is not None:
            ensure_atendimento_for_comanda(db, nova_comanda, actor_id=current_user.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        if pickup_key is not None and fingerprint is not None:
            existing = _find_pickup_open_replay(db, rid, pickup_key, fingerprint)
            if existing is not None:
                return existing
        logger.exception("Conflito ao abrir comanda")
        raise HTTPException(status_code=409, detail="Não foi possível abrir a comanda. Atualize e tente novamente.")
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte."
        )
    db.refresh(nova_comanda)
    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "tables_updated",
            "detail": {
                "type": "comanda_aberta",
                "mesa_id": nova_comanda.mesa_id,
                "comanda_id": nova_comanda.id,
            },
        },
        require_tenant_id(),
    )
    return nova_comanda


def criar_venda_direta(
    venda_in: VendaDiretaCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """
    Cria uma comanda e insere todos os itens via PosAdapter / OrderApplicationService.
    Elimina a necessidade de 2 chamadas HTTP separadas no PDV. Pedidos de
    delivery e retirada criados pelo caixa já entram aceitos em produção.
    """
    return PosAdapter.handle_create_pos_order(
        venda_in=venda_in,
        background_tasks=background_tasks,
        db=db,
        current_user=current_user,
    )


@router.put("/{comanda_id}/pedir-conta", response_model=ComandaResponse)
def pedir_conta(
    comanda_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_garcom: Usuario = Depends(get_current_user)
):
    """
    Garçom solicita a conta para a mesa. Altera status_comanda para 'aguardando_pagamento',
    movendo a mesa para a coluna 3 do Kanban (Fechar Conta) sem passar pela coluna 2.
    """
    require_salon_order_operator(current_garcom, "solicitar a conta de uma comanda")
    rest_id = require_tenant_id()
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == comanda_id,
    ).with_for_update().first()
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if comanda.fechada:
        raise HTTPException(status_code=400, detail="Comanda já está fechada")
    comanda.status_comanda = "aguardando_pagamento"
    db.commit()
    db.refresh(comanda)
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    return comanda

def lancar_itens(
    comanda_id: str,
    lancamento_in: LancamentoCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """
    Lança novos itens na comanda delegando ao WaiterAdapter e OrderApplicationService.
    """
    from ..adapters.orders.waiter_adapter import WaiterAdapter

    return WaiterAdapter.handle_launch_items(
        comanda_id=comanda_id,
        lancamento_in=lancamento_in,
        background_tasks=background_tasks,
        db=db,
        current_user=current_user,
    )

@router.post("/{comanda_id}/dividir", response_model=List[ComandaResponse])
def dividir_comanda(comanda_id: str, itens_ids: List[str], novo_identificador: str, background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """
    Divide itens de uma comanda aberta criando uma comanda separada (com mesmo número de pedido).
    """
    from ..models import Pagamento

    require_waiter_permission(
        db,
        current_user,
        "perm_garcom_transferir_item",
    )
    cleaned_ids = [str(item_id).strip() for item_id in (itens_ids or []) if str(item_id).strip()]
    if not cleaned_ids or len(set(cleaned_ids)) != len(itens_ids or []):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Informe ao menos um item válido e sem duplicidades para dividir a comanda.",
        )
    identificador_limpo = (novo_identificador or "").strip()
    if not identificador_limpo:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Informe um identificador válido para a nova comanda.",
        )
    rest_id = require_tenant_id()

    # 1. Validar comanda original
    comanda_origem = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == comanda_id,
    ).with_for_update().first()
    if not comanda_origem:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda original não encontrada"
        )
    if comanda_origem.fechada:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Não é possível dividir uma comanda que já está fechada"
        )
    if (comanda_origem.tipo or "").strip() != "Consumo no Local":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente comandas de Consumo no Local podem ser divididas.",
        )
    if str(comanda_origem.online_payment_status or "").lower() in ("pending", "pending_released", "approved"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Há uma cobrança Pix online neste pedido. Estorne ou cancele a cobrança antes de dividir.",
        )
    pagamento_ativo = db.query(Pagamento.id).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.comanda_id == comanda_origem.id,
        or_(Pagamento.status.is_(None), Pagamento.status != "cancelado"),
    ).first()
    if pagamento_ativo or float(comanda_origem.valor_pago or 0) > 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Há pagamento registrado nesta comanda. Estorne ou conclua o recebimento antes de dividir.",
        )

    # 2. Validar se os itens pertencem à comanda
    itens = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.id.in_(cleaned_ids),
        Item.comanda_id == comanda_id,
    ).with_for_update().all()

    if len(itens) != len(cleaned_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Alguns dos itens selecionados não pertencem a esta comanda ou são inválidos"
        )

    for item in itens:
        if item.status == "cancelado":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Não é possível mover o item '{item.id}' porque ele está cancelado"
            )
        if item.pago:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Não é possível dividir itens já pagos.",
            )

    active_items_count = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.comanda_id == comanda_id,
        Item.status != "cancelado",
    ).count()
    if len(itens) >= active_items_count:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A comanda original precisa manter ao menos um item ativo após a divisão.",
        )

    try:
        # 3. Criar a nova comanda compartilhando o mesmo numero_pedido e mesa
        nova_comanda = Comanda(
            id=f"c-{uuid.uuid4().hex[:8]}",
            restaurante_id=rest_id,
            mesa_id=comanda_origem.mesa_id,
            garcom_id=comanda_origem.garcom_id,
            tipo=comanda_origem.tipo,
            identificador=identificador_limpo,
            numero_pedido=comanda_origem.numero_pedido,
            fechada=False,
            criado_em=datetime.datetime.now(datetime.timezone.utc)
        )
        db.add(nova_comanda)
        db.flush()
        if nova_comanda.tipo == "Consumo no Local" and nova_comanda.mesa_id is not None:
            ensure_atendimento_for_comanda(db, nova_comanda, actor_id=current_user.id)

        # 4. Mover os itens
        for item in itens:
            item.comanda_id = nova_comanda.id

        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte."
        )
    db.refresh(comanda_origem)
    db.refresh(nova_comanda)
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    return [comanda_origem, nova_comanda]

@router.put("/{comanda_id}/fechar", response_model=ComandaResponse)
def fechar_comanda(
    comanda_id: str,
    background_tasks: BackgroundTasks,
    force: bool = False,
    db: Session = Depends(get_db),
    current_garcom: Usuario = Depends(get_current_user)
):
    """
    Fecha a comanda. Aceita qualquer operador autenticado (garçom ou caixa).
    """

    require_waiter_permission(
        db,
        current_garcom,
        "perm_garcom_fechar",
    )
    rest_id = require_tenant_id()
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == comanda_id,
    ).with_for_update().first()
    if not comanda:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda não encontrada"
        )

    if comanda.fechada:
        return comanda

    # Calcula o total devido pela mesma regra usada em criação, tracking e Caixa.
    total_devido = float(payable_total(comanda))
    valor_pago = float(comanda.valor_pago or 0.0)

    # Verifica se há saldo devedor
    if force:
        ensure_permission(current_garcom, "comandas:forcar_fechamento")
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "O fechamento forçado de uma comanda isolada foi desativado. "
                "Use a ação 'Cancelar consumo e liberar mesa', que cancela todas "
                "as comandas abertas da mesa com auditoria."
            ),
        )
    is_marketplace_prepaid = False
    if valor_pago + 0.01 < total_devido and str(comanda.online_payment_status or "").strip().lower() == "approved":
        ext_info = load_external_order_sources(
            db,
            rest_id,
            [comanda.id],
            launch_ids=[str(l.id) for l in (comanda.lancamentos or [])],
        ).get(comanda.id)
        if ext_info:
            # Verifica se a referência externa confirma pagamento pré-pago no marketplace
            from ..models import ExternalOrderReference
            launch_ids = [str(l.id) for l in (comanda.lancamentos or [])]
            ext_ref = (
                db.query(ExternalOrderReference)
                .filter(
                    ExternalOrderReference.restaurante_id == rest_id,
                    (ExternalOrderReference.internal_order_id == comanda.id)
                    | (ExternalOrderReference.internal_order_id.in_(launch_ids)),
                )
                .first()
            )
            if ext_ref is not None and isinstance(ext_ref.raw_payload, dict) and ext_ref.raw_payload.get("payment_status") == "prepaid":
                is_marketplace_prepaid = True

    if valor_pago + 0.01 < total_devido:
        if not is_marketplace_prepaid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Não é possível fechar uma comanda com saldo em aberto. "
                    f"Valor devido: R${total_devido:.2f}. Valor pago: R${valor_pago:.2f}"
                ),
            )

    status_anterior = comanda.delivery_status
    fulfillment = normalize_to_fulfillment(comanda.tipo)
    if status_anterior is not None or fulfillment != FulfillmentType.DINE_IN:
        current_status = normalize_to_order_status(status_anterior)
        if current_status != OrderStatus.COMPLETED and OrderStatus.COMPLETED not in (
            OrderStateMachine.get_allowed_targets(current_status, fulfillment)
        ):
            raise HTTPException(
                status_code=409,
                detail="Confirme o preparo ou o despacho do pedido antes de registrar a entrega.",
            )

    comanda.fechada = True
    comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)
    if comanda.delivery_status is not None or comanda.tipo in {"Delivery", "Entrega", "Retirada", "Viagem", "balcao", "balcão"}:
        if comanda.delivery_status not in {"recusado", "cancelado"}:
            comanda.delivery_status = "finalizado"
            for lanc in (comanda.lancamentos or []):
                if lanc.status not in {"recusado", "cancelado"}:
                    lanc.status = "finalizado"
            if status_anterior != "finalizado":
                _agendar_notificacao_whatsapp_status(
                    background_tasks,
                    db,
                    comanda,
                    status_anterior,
                    "finalizado",
                )
    db.commit()
    db.refresh(comanda)
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    if comanda.mesa_id and comanda.tipo == "Consumo no Local":
        other_open = db.query(Comanda).filter(
            Comanda.restaurante_id == rest_id,
            Comanda.mesa_id == comanda.mesa_id,
            Comanda.tipo == "Consumo no Local",
            Comanda.fechada == False,
            Comanda.id != comanda.id
        ).first()
        if not other_open:
            background_tasks.add_task(manager.broadcast, {
                "event": "MESA_ATUALIZADA",
                "data": {
                    "mesa_id": comanda.mesa_id,
                    "status": "livre",
                    "comanda_id": None
                }
            }, rest_id)
    return comanda

# ----------------- ITEM CANCELLATION ENDPOINT -----------------

class CancelItemRequest(BaseModel):
    client_request_id: Optional[str] = Field(default=None, min_length=1, max_length=128)


@router.put("/itens/{item_id}/cancelar", response_model=ItemResponse)
def cancelar_item(
    item_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_garcom: Usuario = Depends(get_current_user),
    cancel_data: Optional[CancelItemRequest] = Body(default=None),
):
    """
    Cancela um item específico de uma comanda (requer autenticação do garçom).
    Se for o único item ativo da comanda, o garçom não pode cancelar.
    """
    from ..models import Pagamento

    require_waiter_permission(
        db,
        current_garcom,
        "perm_garcom_cancelar",
    )
    rest_id = require_tenant_id()
    item = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.id == item_id,
    ).first()
    if not item:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Item não encontrado"
        )

    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == item.comanda_id,
    ).with_for_update().first()
    if not comanda:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda associada ao item não encontrada"
        )

    item = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.id == item_id,
    ).with_for_update().populate_existing().first()
    if not item:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Item não encontrado"
        )

    if item.status == "cancelado":
        return item

    if comanda.fechada:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não é possível cancelar itens de uma comanda já fechada."
        )

    if str(comanda.online_payment_status or '').lower() in ('pending', 'pending_released', 'approved'):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Há uma cobrança Pix online neste pedido. Cancele a cobrança ou devolva o pagamento antes de corrigir os itens.",
        )

    if item.pago:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não é possível cancelar um item já pago. Solicite o estorno no Caixa."
        )

    pagamento_ativo = db.query(Pagamento.id).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.comanda_id == comanda.id,
        or_(Pagamento.status.is_(None), Pagamento.status != "cancelado"),
    ).first()
    if pagamento_ativo or float(comanda.valor_pago or 0) > 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Há pagamento registrado nesta comanda. Solicite o cancelamento ou estorno no Caixa."
        )

    # Contar itens ativos restantes na comanda
    active_items_count = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.comanda_id == item.comanda_id,
        Item.status != "cancelado"
    ).count()

    if active_items_count <= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O garçom não pode cancelar o único item ativo restante da comanda."
        )

    item.status = "cancelado"
    item.cancelado_por = current_garcom.id
    estornar_estoque_dos_itens(db, [item], usuario_id=current_garcom.id)

    # Audit log
    audit = ActivityLog(
        restaurante_id=rest_id,
        garcom_id=current_garcom.id,
        action="CANCEL_ITEM",
        details=f"Item ID {item_id} (Produto {item.produto_id}) cancelado na comanda {item.comanda_id}."
    )
    db.add(audit)
    # Item correction changes the amount/items, never the fulfillment lifecycle.
    # Both hints leave the transaction only after its successful commit.
    from ..services.courier_realtime import queue_courier_refresh
    from ..services.order_chat_service import queue_order_tracking_refresh
    queue_courier_refresh(db, rest_id, comanda.motoboy_id)
    queue_order_tracking_refresh(db, rest_id, comanda.id)
    db.commit()
    db.refresh(item)
    background_tasks.add_task(manager.broadcast, {
        "event": "tables_updated",
        "detail": {
            "type": "item_cancelled",
            "comanda_id": comanda.id,
            "client_request_id": cancel_data.client_request_id if cancel_data else None,
        },
    }, rest_id)
    return item

@router.put("/itens/{item_id}", response_model=ItemResponse)
def update_item_details(
    item_id: str,
    update_data: ItemUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_garcom: Usuario = Depends(get_current_user)
):
    """
    Permite atualizar as observações ou o nome do cliente de um item na comanda ativa.
    Respeita a permissão 'perm_garcom_editar' configurada na retaguarda.
    """
    require_waiter_permission(
        db,
        current_garcom,
        "perm_garcom_editar",
    )
    restaurante_id = require_tenant_id()
    item = db.query(Item).filter(
        Item.restaurante_id == restaurante_id,
        Item.id == item_id,
    ).first()
    if not item:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Item não encontrado"
        )

    # Verificar se a comanda já está fechada
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == restaurante_id,
        Comanda.id == item.comanda_id,
    ).with_for_update().first()
    # Serialize lifecycle checks with closing the check, then refresh the item.
    item = db.query(Item).filter(
        Item.restaurante_id == restaurante_id, Item.id == item_id,
    ).with_for_update().populate_existing().first()
    if item is None:
        raise HTTPException(status_code=404, detail="Item não encontrado")
    if comanda is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda associada ao item não encontrada",
        )
    if comanda.fechada:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Não é possível editar itens de uma comanda já fechada"
        )
    if item.status == "cancelado":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não é possível editar ou duplicar um item já cancelado.",
        )

    if update_data.observacao is not None:
        if item.status != "preparando" or item.pago:
            raise HTTPException(status_code=409, detail="A observação só pode ser alterada durante o preparo de um item não pago.")
        if len(update_data.observacao) > 1000:
            raise HTTPException(status_code=422, detail="A observação deve ter no máximo 1000 caracteres.")

    if update_data.quantidade_adicional is not None:
        if update_data.quantidade_adicional < 1 or update_data.quantidade_adicional > 50:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A quantidade adicional deve estar entre 1 e 50.",
            )
        if update_data.quantidade_adicional > 1:
            if item.pago:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Não é possível adicionar quantidade a partir de um item já pago.",
                )
            if str(comanda.online_payment_status or "").lower() in ("pending", "pending_released", "approved"):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Há uma cobrança Pix online neste pedido. Não é possível alterar a quantidade de itens.",
                )

    try:
        if update_data.observacao is not None:
            item.observacao = update_data.observacao
        if update_data.cliente_nome is not None:
            item.cliente_nome = update_data.cliente_nome

        added_count = 0
        novos_itens = []
        if update_data.quantidade_adicional and update_data.quantidade_adicional > 1:
            additional_qty = update_data.quantidade_adicional - 1
            for _ in range(additional_qty):
                new_item = Item(
                    id=f"i-{uuid.uuid4().hex[:8]}",
                    restaurante_id=restaurante_id,
                    comanda_id=item.comanda_id,
                    lancamento_id=item.lancamento_id,
                    produto_id=item.produto_id,
                    preco_unit=item.preco_unit,
                    observacao=item.observacao,
                    cliente_nome=item.cliente_nome,
                    status="preparando",
                    cancelado_por=None,
                    impresso_em=None
                )
                db.add(new_item)
                novos_itens.append(new_item)
                added_count += 1

        if novos_itens:
            db.flush()
            consumir_estoque_dos_itens(db, novos_itens, usuario_id=current_garcom.id)

        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte."
        )
    db.refresh(item)

    # A mutação já foi confirmada. A impressão continua best-effort, porém a
    # rota declara apenas a intenção; o Core escolhe documento e destino.
    try:
        PrintingApplicationService.request_print(
            db,
            PrintIntent(
                restaurant_id=restaurante_id,
                source_type=PrintSourceType.ITEM,
                source_id=item.id,
                action=PrintAction.ITEM_CHANGE,
                requested_by=current_garcom.nome,
                quantity_added=added_count,
            ),
        )
        db.commit()
    except UniversalPrintingError as exc:
        db.rollback()
        logger.warning(
            "Impressão de alteração do item %s ignorada após mutação confirmada: %s",
            item.id,
            exc,
        )
    except Exception:
        db.rollback()
        logger.exception(
            "Falha inesperada ao enfileirar impressão de alteração do item %s",
            item.id,
        )

    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, require_tenant_id())
    return item

class KdsBatchReadyRequest(BaseModel):
    # Bound each write. Larger launches can be confirmed in successive batches.
    item_ids: List[str] = Field(min_length=1, max_length=40)
    client_request_id: Optional[str] = Field(default=None, min_length=1, max_length=64)


class KdsBatchReadyResponse(BaseModel):
    confirmed_ids: List[str]
    already_ready_ids: List[str]
    delivery_status: Optional[str] = None


def _advance_kds_check_if_all_ready(
    db: Session, comanda: Comanda, launch_id: str, rest_id: int, operator_id: str,
) -> bool:
    """Reconcile table launches independently and digital checks as a whole."""
    if uses_table_order_family(comanda.tipo, comanda.mesa_id):
        still_preparing = db.query(Item.id).filter(
            Item.restaurante_id == rest_id, Item.comanda_id == comanda.id,
            Item.lancamento_id == launch_id,
            or_(Item.status.is_(None), Item.status == "preparando"),
        ).first()
        if still_preparing:
            return False
        launch = db.query(Lancamento).filter(
            Lancamento.restaurante_id == rest_id, Lancamento.comanda_id == comanda.id,
            Lancamento.id == launch_id, Lancamento.status.in_(("aceito", "producao")),
        ).first()
        if launch is None:
            return False
        launch.status = "pronto"
        return True

    if normalize_to_order_status(comanda.delivery_status) not in {OrderStatus.ACCEPTED, OrderStatus.PREPARING}:
        return False
    active_items = db.query(Item).filter(
        Item.restaurante_id == rest_id, Item.comanda_id == comanda.id,
        or_(Item.status.is_(None), Item.status != "cancelado"),
    ).all()
    if active_items and all(entry.status in {"pronto", "entregue"} for entry in active_items):
        from ..application.orders.lifecycle import OrderLifecycleCoordinator
        outcome = OrderLifecycleCoordinator.transition_check_status(
            db, restaurant_id=rest_id, comanda_id=comanda.id,
            target_status="pronto", operator_user_id=operator_id, commit=False,
            locked_comanda=comanda,
        )
        return bool(outcome.changed)
    return False


def _require_ifood_preparation_started(db, rest_id, comanda):
    from ..services.ifood_schedule import ifood_schedule_for_check

    if comanda.delivery_status == "aceito" and ifood_schedule_for_check(db, rest_id, comanda.id):
        raise HTTPException(status_code=409, detail="Inicie no Caixa o preparo do pedido agendado do iFood.")


@router.put("/kds/itens/prontos", response_model=KdsBatchReadyResponse)
def update_kds_items_ready(
    payload: KdsBatchReadyRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """One atomic action per launch; no N HTTP calls or intermediary refreshes.

    Locks the check first, as the single-item path does, to serialize requests
    from concurrent cook/cashier terminals and avoid double lifecycle changes.
    """
    started_at = perf_counter()
    ensure_permission(current_user, "pedidos:alterar_status")
    rest_id = require_tenant_id()
    ids = [item_id.strip() for item_id in payload.item_ids]
    if any(not item_id for item_id in ids) or len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="IDs de itens inválidos ou repetidos.")
    owner = db.query(Item.comanda_id).filter(Item.restaurante_id == rest_id, Item.id == ids[0]).first()
    if not owner:
        raise HTTPException(status_code=404, detail="Item não encontrado.")
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id, Comanda.id == owner.comanda_id,
    ).with_for_update().first()
    if not comanda or comanda.fechada:
        raise HTTPException(status_code=409, detail="Pedido indisponível para preparo.")
    if comanda.delivery_status in {"analise", "pendente", "recusado", "transito", "finalizado"}:
        raise HTTPException(status_code=409, detail="O pedido não está autorizado para preparo.")
    _require_ifood_preparation_started(db, rest_id, comanda)
    items = db.query(Item).filter(
        Item.restaurante_id == rest_id, Item.id.in_(ids),
    ).order_by(Item.id).with_for_update().all()
    if (len(items) != len(ids)
        or any(item.comanda_id != comanda.id for item in items)
        or len({item.lancamento_id for item in items}) > 1):
        raise HTTPException(status_code=409, detail="Os itens precisam pertencer ao mesmo lançamento.")
    if any(item.status not in {None, "preparando", "pronto"} for item in items):
        raise HTTPException(status_code=409, detail="O pedido foi alterado. Atualize a cozinha antes de confirmar.")
    launch_row = (
        db.query(Lancamento.status)
        .filter(Lancamento.restaurante_id == rest_id, Lancamento.id == items[0].lancamento_id)
        .first()
        if items[0].lancamento_id
        else None
    )
    if launch_row is not None and launch_row.status in {"recusado", "cancelado", "finalizado"}:
        raise HTTPException(status_code=409, detail="O lançamento já foi cancelado ou encerrado.")
    already_ready = [item.id for item in items if item.status == "pronto"]
    changed = False
    for item in items:
        if item.status in (None, "preparando"):
            item.status = "pronto"
            changed = True
    if changed:
        db.flush()
    # Reconcile an all-ready launch or digital check even on an idempotent replay.
    lifecycle_changed = _advance_kds_check_if_all_ready(db, comanda, items[0].lancamento_id, rest_id, current_user.id)
    final_delivery_status = comanda.delivery_status
    if changed or lifecycle_changed:
        manager.queue_committed_broadcast(
            db,
            {
                "event": "tables_updated",
                "detail": {
                    "type": "kds_items_ready",
                    "comanda_id": comanda.id,
                    "client_request_id": payload.client_request_id,
                    "resource": "salon" if uses_table_order_family(comanda.tipo, comanda.mesa_id) else "digital",
                },
            },
            rest_id,
        )
        db.commit()
    # Numeric metrics only: never put customer names, tokens or item IDs in logs.
    logger.info("kds_batch_ready count=%d changed=%s duration_ms=%.1f", len(ids), changed, (perf_counter() - started_at) * 1000)
    return KdsBatchReadyResponse(confirmed_ids=ids, already_ready_ids=already_ready, delivery_status=final_delivery_status)


class ServeLaunchItemsRequest(BaseModel):
    comanda_id: str = Field(min_length=1, max_length=128)
    mesa_id: int = Field(gt=0)
    item_ids: List[str] = Field(min_length=1, max_length=40)


@router.put("/lancamentos/{launch_id}/servir")
def serve_launch_items(
    launch_id: str,
    payload: ServeLaunchItemsRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    require_salon_order_operator(current_user, "servir itens do salão")
    if not is_waiter(current_user):
        ensure_permission(current_user, "pedidos:alterar_status")

    rid = require_tenant_id()
    ids = [item_id.strip() for item_id in payload.item_ids]
    if any(not item_id for item_id in ids) or len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="IDs de itens inválidos ou repetidos.")

    check = db.query(Comanda).filter(
        Comanda.restaurante_id == rid, Comanda.id == payload.comanda_id,
    ).with_for_update().first()
    if check is None:
        raise HTTPException(status_code=404, detail="Comanda não encontrada.")
    if (check.fechada or check.tipo != "Consumo no Local" or check.mesa_id != payload.mesa_id
        or check.delivery_status in {"recusado", "cancelado", "finalizado"}):
        raise HTTPException(status_code=409, detail="O atendimento mudou. Confira a mesa antes de servir.")
    launch_row = (
        db.query(Lancamento.status)
        .filter(Lancamento.restaurante_id == rid, Lancamento.id == launch_id)
        .first()
    )
    if launch_row is not None and launch_row.status in {"recusado", "cancelado"}:
        raise HTTPException(status_code=409, detail="O lançamento já foi cancelado ou recusado.")

    items = db.query(Item).filter(
        Item.restaurante_id == rid, Item.comanda_id == check.id,
        Item.lancamento_id == launch_id, Item.id.in_(ids),
    ).order_by(Item.id).with_for_update().all()
    if len(items) != len(ids) or any(item.status not in {"pronto", "entregue"} for item in items):
        raise HTTPException(status_code=409, detail="O pedido mudou. Confira os itens prontos antes de servir.")

    ready = [item for item in items if item.status == "pronto"]
    for item in ready:
        item.status = "entregue"
    if ready:
        manager.queue_committed_broadcast(
            db,
            {"event": "tables_updated", "detail": {"type": "item_status_updated", "comanda_id": check.id}},
            rid,
        )
        db.commit()
    return {"served_ids": ids}


@router.put("/itens/{item_id}/status", response_model=ItemResponse)
def update_item_status(
    item_id: str,
    status: str,
    background_tasks: BackgroundTasks,
    avancar_pedido: bool = False,
    db: Session = Depends(get_db),
    current_garcom: Usuario = Depends(get_current_user)
):
    """
    Atualiza o status de um item.
    A cozinha confirma apenas preparo -> pronto. Servir, cancelar, reabrir e
    logística pertencem a outros papéis. O garçom pode servir um item pronto.
    """
    kds_started_at = perf_counter() if avancar_pedido and status == "pronto" else None
    user_role = (current_garcom.role or current_garcom.cargo or "garcom").lower().strip()
    if not (user_role == "garcom" and status == "entregue"):
        ensure_permission(current_garcom, "pedidos:alterar_status")
    if user_role == "cozinha" and status != "pronto":
        raise HTTPException(
            status_code=403,
            detail="A equipe da cozinha pode apenas confirmar itens prontos.",
        )

    if status == "cancelado":
        raise HTTPException(
            status_code=409,
            detail="O cancelamento de item deve usar o fluxo auditado (/comandas/itens/{item_id}/cancelar).",
        )
    if status not in ["preparando", "pronto", "entregue"]:
        raise HTTPException(
            status_code=400,
            detail="Status inválido",
        )

    rest_id = require_tenant_id()
    # Serialize item status mutations by parent check first to avoid races with
    # closing, cancellation or concurrent KDS last-item order advancement.
    item_owner = db.query(Item.comanda_id).filter(
        Item.restaurante_id == rest_id, Item.id == item_id,
    ).first()
    if not item_owner:
        raise HTTPException(
            status_code=404,
            detail="Item não encontrado",
        )
    locked_check = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id, Comanda.id == item_owner.comanda_id,
    ).with_for_update().first()
    if not locked_check or locked_check.fechada:
        raise HTTPException(status_code=409, detail="Pedido indisponível: comanda encerrada.")
    if locked_check.delivery_status in {"recusado", "finalizado"}:
        raise HTTPException(status_code=409, detail="Pedido encerrado ou recusado não permite alteração de item.")
    if user_role == "cozinha" and locked_check.delivery_status in {"pendente", "analise", "transito"}:
        raise HTTPException(status_code=409, detail="Pedido indisponível para preparo.")

    _require_ifood_preparation_started(db, rest_id, locked_check)

    item = db.query(Item).filter(
        Item.restaurante_id == rest_id,
        Item.id == item_id,
    ).with_for_update().populate_existing().first()
    if not item:
        raise HTTPException(
            status_code=404,
            detail="Item não encontrado"
        )
    if item.comanda_id != locked_check.id:
        raise HTTPException(
            status_code=409,
            detail="O item mudou de comanda durante a operação. Atualize e tente novamente.",
        )
    if item.status == "cancelado":
        raise HTTPException(
            status_code=409,
            detail="Não é possível alterar o status de um item já cancelado.",
        )
    if item.lancamento_id:
        launch_row = (
            db.query(Lancamento.status)
            .filter(Lancamento.restaurante_id == rest_id, Lancamento.id == item.lancamento_id)
            .first()
        )
        if launch_row is not None and launch_row.status in {"recusado", "cancelado"}:
            raise HTTPException(
                status_code=409,
                detail="Não é possível alterar item de um lançamento cancelado ou recusado.",
            )
    if user_role == "garcom" and item.status not in ("pronto", "entregue"):
        raise HTTPException(
            status_code=409,
            detail="Somente itens prontos podem ser marcados como servidos pelo garçom."
        )
    if user_role == "cozinha" and item.status not in (None, "preparando", "pronto"):
        raise HTTPException(status_code=409, detail="O item não está mais em preparo.")
    # Replays of 'pronto' must retain the canonical lifecycle reconciliation:
    # a legacy all-ready check can still need the order-level transition.
    item.status = status
    db.flush()
    if avancar_pedido and status == "pronto":
        _advance_kds_check_if_all_ready(db, locked_check, item.lancamento_id, rest_id, current_garcom.id)
    response_item = ItemResponse.model_validate(item)
    # The opt-in KDS transition above shares the canonical order transaction.
    # Item readiness is a production signal only. Customer-facing "ready" status
    # belongs to the canonical order lifecycle and is emitted only when the
    # operator explicitly advances the order to `pronto`.
    manager.queue_committed_broadcast(
        db,
        {
            "event": "tables_updated",
            "detail": {"type": "item_status_updated", "comanda_id": locked_check.id},
        },
        rest_id,
    )
    db.commit()
    if kds_started_at is not None:
        logger.info("kds_item_ready duration_ms=%.1f", (perf_counter() - kds_started_at) * 1000)
    return response_item


# ----------------- DELIVERY & MOTOBOYS ENDPOINTS -----------------

@router.get("/delivery/ativos", response_model=List[ComandaDetail])
def listar_delivery_ativos(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """
    Retorna comandas com ciclo operacional da coluna central que ainda estão abertas.\n    Inclui delivery, retirada, consumo local online e consumo local do Caixa sem mesa;\n    salão tradicional continua fora porque não possui esse ciclo operacional.

    Usa a mesma projeção canônica de detalhes do Caixa e carrega relações em
    lote. Retornar ORM cru aqui fazia a serialização disparar lazy-loads por
    pedido/item e transformava uma query de ~milissegundos em segundos.
    """
    require_order_reader(current_user)
    return _listar_delivery_operacional(db, pending_only=False)


@router.get("/delivery/pendentes", response_model=List[ComandaDetail])
def listar_delivery_pendentes(db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    """Somente pedidos cujo estado persistido ainda aguarda o primeiro aceite."""
    require_order_reader(current_user)
    return _listar_delivery_operacional(db, pending_only=True)


def _listar_delivery_operacional(db: Session, *, pending_only: bool) -> List[ComandaDetail]:
    rest_id = require_tenant_id()
    checks = (
        db.query(Comanda)
        .options(
            selectinload(Comanda.itens).joinedload(Item.produto),
            joinedload(Comanda.criada_por),
            selectinload(Comanda.lancamentos)
            .selectinload(Lancamento.itens)
            .joinedload(Item.produto),
        )
        .filter(
            Comanda.restaurante_id == rest_id,
            or_(
                Comanda.tipo.in_(["Delivery", "Entrega", "Retirada", "Viagem"]),
                and_(
                    Comanda.tipo.in_(["Consumo no Local", "Mesa", "Local"]),
                    Comanda.delivery_status.isnot(None),
                    Comanda.lancamentos.any(Lancamento.origem.in_(["cardapio", "caixa"])),
                ),
            ),
            Comanda.fechada == False,
            or_(Comanda.delivery_status.is_(None), Comanda.delivery_status != "recusado"),
            _operational_online_payment_filter(),
            *([Comanda.delivery_status.in_(["pendente", "analise", "recebido", "pending"])] if pending_only else []),
        )
        .order_by(Comanda.criado_em.asc(), Comanda.id.asc())
        .all()
    )
    details = project_check_details(db, checks, rest_id)
    from ..application.printing.acceptance import load_unqueued_first_prints
    print_failures = load_unqueued_first_prints(
        db, rest_id, [detail.id for detail in details if detail.delivery_status not in ("pendente", "analise")],
    )
    known_launch_ids = [str(launch.id) for detail in details for launch in (detail.lancamentos or ())]
    sources = load_external_order_sources(
        db,
        rest_id,
        [detail.id for detail in details],
        launch_ids=known_launch_ids,
    )
    for detail in details:
        detail.impressao_primeira_via_falhou = detail.id in print_failures
        info = sources.get(detail.id)
        if info:
            detail.source = ExternalOrderSource(channel=info['channel'])
            detail.delivered_by = info.get('delivered_by')
            detail.pending_external_confirm = bool(info.get('pending_external_confirm'))
            detail.has_sync_divergence = bool(info.get('has_sync_divergence'))
            detail.outbound_status = info.get('outbound_status')
            detail.prepaid_platform_fee = info.get('prepaid_platform_fee')
            detail.payment_needs_review = bool(info.get('payment_needs_review'))
            detail.payment_review_reason = info.get('payment_review_reason')
    return details


@router.get("/{comanda_id}/modalidade/opcoes")
def fulfillment_options(comanda_id: str, db: Session = Depends(get_db),
                        current_user: Usuario = Depends(require_permission("pedidos:alterar_modalidade"))):
    from ..application.orders.fulfillment_conversion import locked_order, options
    return options(db, locked_order(db, require_tenant_id(), comanda_id))


@router.post("/{comanda_id}/modalidade/previa")
def fulfillment_preview(comanda_id: str, payload: dict, db: Session = Depends(get_db),
                        current_user: Usuario = Depends(require_permission("pedidos:alterar_modalidade"))):
    from ..application.orders.fulfillment_conversion import locked_order, preview
    quote, _address = preview(db, locked_order(db, require_tenant_id(), comanda_id), payload)
    return quote


@router.post("/{comanda_id}/modalidade", response_model=ComandaDetail)
def change_fulfillment(comanda_id: str, payload: dict, background_tasks: BackgroundTasks,
                       db: Session = Depends(get_db),
                       current_user: Usuario = Depends(require_permission("pedidos:alterar_modalidade"))):
    from ..application.orders.fulfillment_conversion import locked_order, apply
    rid = require_tenant_id()
    order = locked_order(db, rid, comanda_id)
    try:
        apply(db, order, payload, current_user.id)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(order)
    background_tasks.add_task(manager.broadcast, {
        "event": "tables_updated", "detail": {"type": "fulfillment_changed", "comanda_id": order.id}
    }, rid)
    return project_check_details(db, [order], rid)[0]


@router.post("/{comanda_id}/delivery/converter-retirada", response_model=ComandaResponse)
def converter_delivery_para_retirada(
    comanda_id: str,
    payload: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:alterar_modalidade")),
):
    """Converte excepcionalmente delivery em retirada sem reescrever o lifecycle.

    A modalidade inicial não prende o fechamento do pedido. A conversão é
    permitida antes do despacho, exige motivo auditável, remove a logística de
    entrega e preserva o status de preparo/pronto e as instruções de pagamento.
    Entregas já em rota exigem outro fluxo operacional e são rejeitadas aqui.
    """
    rid = require_tenant_id()
    comanda = (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        )
        .with_for_update()
        .first()
    )
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if str(comanda.tipo or "").strip().casefold() not in {"delivery", "entrega"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente pedidos de delivery podem ser convertidos para retirada.",
        )
    if comanda.fechada:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Pedido encerrado não pode mudar de modalidade.",
        )

    current_status = normalize_to_order_status(comanda.delivery_status)
    if current_status == OrderStatus.DISPATCHED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "O pedido já saiu para entrega. Corrija primeiro a operação logística "
                "antes de mudar a modalidade."
            ),
        )
    if current_status in {OrderStatus.COMPLETED, OrderStatus.REJECTED, OrderStatus.CANCELLED}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Pedido encerrado ou recusado não pode mudar de modalidade.",
        )

    from ..application.orders.fulfillment_conversion import options
    conversion_block = options(db, comanda)["blocked_reason"]
    if conversion_block:
        raise HTTPException(status_code=409, detail=conversion_block)

    reason = str(payload.get("motivo") or payload.get("reason") or "").strip()
    if len(reason) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Informe um motivo com pelo menos 3 caracteres.",
        )
    if len(reason) > 500:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="O motivo deve ter no máximo 500 caracteres.",
        )

    previous_fee = float(comanda.delivery_taxa or 0.0)
    previous_courier_id = comanda.motoboy_id
    active_subtotal = sum(
        float(item.preco_unit or 0.0)
        for item in (comanda.itens or [])
        if item.status != "cancelado"
    )
    discounts = float(comanda.valor_desconto_cupom or 0.0) + float(
        comanda.valor_desconto_cashback or 0.0
    )
    item_total_after_discounts = max(0.0, active_subtotal - discounts)
    paid_value = float(comanda.valor_pago or 0.0)
    online_paid = str(comanda.online_payment_status or "").strip().lower() == "approved"

    if previous_fee > 0.0 and (
        online_paid or paid_value > item_total_after_discounts + 0.01
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "A taxa de entrega já participa de um pagamento confirmado. "
                "Faça o ajuste financeiro/estorno antes de converter para retirada."
            ),
        )

    previous_type = str(comanda.tipo or "Delivery")
    audit_details = {
        "comanda_id": comanda.id,
        "fulfillment_original": previous_type,
        "fulfillment_atual": "Retirada",
        "delivery_status_preservado": comanda.delivery_status,
        "motoboy_id_anterior": previous_courier_id,
        "delivery_taxa_anterior": previous_fee,
        "delivery_taxa_atual": 0.0,
        "motivo": reason,
    }

    # Endereço e telefone permanecem no registro histórico; a projeção de
    # retirada não os usa para logística. Pagamento/troco também permanecem,
    # pois método de pagamento é uma dimensão independente do fulfillment.
    from ..services.courier_realtime import queue_courier_refresh
    queue_courier_refresh(db, rid, previous_courier_id)
    comanda.tipo = "Retirada"
    comanda.motoboy_id = None
    comanda.delivery_taxa = 0.0
    db.add(
        ActivityLog(
            restaurante_id=rid,
            garcom_id=current_user.id,
            action="CONVERT_FULFILLMENT",
            details=json.dumps(audit_details, ensure_ascii=False, sort_keys=True),
        )
    )
    # O cliente precisa reler também a modalidade, mas isso não é uma transição
    # de lifecycle. Envie apenas um hint commit-safe de refresh do snapshot.
    from ..services.order_chat_service import queue_order_tracking_refresh
    queue_order_tracking_refresh(db, rid, comanda.id)
    db.commit()
    db.refresh(comanda)

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "tables_updated",
            "detail": {
                "type": "fulfillment_changed",
                "comanda_id": comanda.id,
                "fulfillment_from": "delivery",
                "fulfillment_to": "pickup",
            },
        },
        rid,
    )
    return comanda


class CurrentShiftSummary(BaseModel):
    id: int
    aberto_em: datetime.datetime


class ShiftOrderHistoryRow(BaseModel):
    id: str
    numero_pedido: int
    mesa_id: int | None
    tipo: str | None
    fechado_em: datetime.datetime


class ShiftOrderHistoryResponse(BaseModel):
    turno: CurrentShiftSummary | None
    pedidos: list[ShiftOrderHistoryRow]
    mais_resultados: bool


@router.get("/turno-atual/{situacao}", response_model=ShiftOrderHistoryResponse)
def listar_pedidos_encerrados_turno_atual(
    situacao: Literal["concluidos", "cancelados"],
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Histórico operacional pelo instante de encerramento, não pelo pagamento."""
    require_order_reader(current_user)
    rid = require_tenant_id()
    turno = db.query(CaixaTurno.id, CaixaTurno.aberto_em, CaixaTurno.fechado_em).filter(
        CaixaTurno.restaurante_id == rid,
        CaixaTurno.status == "aberto",
    ).order_by(CaixaTurno.aberto_em.desc(), CaixaTurno.id.desc()).first()
    if turno is None or turno.aberto_em is None:
        return ShiftOrderHistoryResponse(turno=None, pedidos=[], mais_resultados=False)

    base_items = (Item.restaurante_id == rid, Item.comanda_id == Comanda.id)
    has_item = exists().where(*base_items)
    has_active_item = exists().where(
        *base_items, or_(Item.status.is_(None), Item.status != "cancelado"),
    )
    has_cancelled_item = exists().where(*base_items, Item.status == "cancelado")
    delivery_status = func.coalesce(func.lower(Comanda.delivery_status), "")
    cancelled = or_(
        delivery_status.in_(("recusado", "rejected", "cancelado", "canceled", "cancelled")),
        and_(has_cancelled_item, ~has_active_item),
    )
    condition = cancelled if situacao == "cancelados" else and_(
        ~cancelled, or_(has_item, delivery_status == "finalizado"),
    )
    limit = 50
    rows = db.query(
        Comanda.id, Comanda.numero_pedido, Comanda.mesa_id, Comanda.tipo, Comanda.fechado_em,
    ).filter(
        Comanda.restaurante_id == rid,
        Comanda.fechada.is_(True),
        Comanda.fechado_em >= turno.aberto_em,
        Comanda.fechado_em < (turno.fechado_em or datetime.datetime.now(datetime.timezone.utc)),
        condition,
    ).order_by(Comanda.fechado_em.desc(), Comanda.id.desc()).limit(limit + 1).all()
    return ShiftOrderHistoryResponse(
        turno=CurrentShiftSummary(id=turno.id, aberto_em=turno.aberto_em),
        pedidos=[ShiftOrderHistoryRow(**row._asdict()) for row in rows[:limit]],
        mais_resultados=len(rows) > limit,
    )


def _completed_fulfillment_query(db: Session):
    """Um pedido cancelado pode estar fechado, mas não configura entrega/retirada concluída."""
    return db.query(Comanda).options(
        joinedload(Comanda.criada_por),
        selectinload(Comanda.itens).joinedload(Item.produto),
        selectinload(Comanda.lancamentos).selectinload(Lancamento.itens).joinedload(Item.produto),
    ).filter(
        func.coalesce(func.lower(Comanda.delivery_status), "").not_in(
            ("recusado", "rejected", "cancelado", "canceled", "cancelled"),
        )
    )


@router.get("/delivery/retiradas/concluidas-recentes", response_model=List[ComandaDetail])
def listar_retiradas_concluidas_recentes(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Retorna retiradas fechadas recentemente para a visão operacional do dia.

    A tela filtra o dia local do operador no cliente. O backend limita a janela
    a 36 horas para cobrir viradas de fuso sem carregar o histórico inteiro.
    Este endpoint é somente leitura; o ciclo de vida continua pertencendo à
    máquina de estados e às ações canônicas de comanda.
    """
    require_order_reader(current_user)
    cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=36)
    return (
        _completed_fulfillment_query(db)
        .filter(
            Comanda.restaurante_id == require_tenant_id(),
            Comanda.tipo.in_(["Retirada", "Viagem"]),
            Comanda.fechada.is_(True),
            Comanda.fechado_em.isnot(None),
            Comanda.fechado_em >= cutoff,
            _operational_online_payment_filter(),
        )
        .order_by(Comanda.fechado_em.desc())
        .limit(100)
        .all()
    )


@router.get("/delivery/entregas/concluidas-recentes", response_model=List[ComandaDetail])
def listar_entregas_concluidas_recentes(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Retorna deliveries fechados recentemente para consulta operacional.

    A resposta é somente leitura e usa a mesma janela curta das retiradas. O
    cliente recorta o dia local sem introduzir uma segunda máquina de estados.
    """
    require_order_reader(current_user)
    cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=36)
    return (
        _completed_fulfillment_query(db)
        .filter(
            Comanda.restaurante_id == require_tenant_id(),
            Comanda.tipo.in_(["Delivery", "Entrega"]),
            Comanda.fechada.is_(True),
            Comanda.fechado_em.isnot(None),
            Comanda.fechado_em >= cutoff,
            _operational_online_payment_filter(),
        )
        .order_by(Comanda.fechado_em.desc())
        .limit(100)
        .all()
    )


@router.get("/motoboys/lista", response_model=List[MotoboyResponse])
def listar_motoboys(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:operar_logistica")),
):
    """
    Lista todos os motoboys cadastrados do restaurante atual.
    """
    rest_id = require_tenant_id()
    return db.query(Motoboy).filter(Motoboy.restaurante_id == rest_id).all()


@router.post("/motoboys/cadastro", response_model=MotoboyResponse, status_code=status.HTTP_201_CREATED)
@router.post("/motoboys", response_model=MotoboyResponse, status_code=status.HTTP_201_CREATED)
def cadastrar_motoboy(
    motoboy_in: MotoboyCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar")),
):
    """
    Cadastra ou vincula o perfil operacional de motoboy à identidade canônica na Equipe.
    """
    rest_id = require_tenant_id()
    tel_clean = re.sub(r"\D", "", motoboy_in.telefone or "")
    if not 10 <= len(tel_clean) <= 15:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe um telefone válido com 10 a 15 dígitos.",
        )

    nome_clean = (motoboy_in.nome or "").strip()
    if not nome_clean:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nome do entregador é obrigatório.",
        )

    ativo_req = motoboy_in.ativo if motoboy_in.ativo is not None else True

    # 1. Verifica se já existe Usuario no restaurante com esse telefone
    usuario_existente = db.query(Usuario).filter(
        Usuario.restaurante_id == rest_id,
        Usuario.telefone == tel_clean,
    ).first()

    if usuario_existente:
        if usuario_existente.cargo != "motoboy":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Este telefone já está cadastrado para outro membro da equipe com o cargo '{usuario_existente.cargo}'.",
            )
        # Se for motoboy, vincula ou reativa
        motoboy = db.query(Motoboy).filter(
            Motoboy.restaurante_id == rest_id,
            Motoboy.usuario_id == usuario_existente.id,
        ).first()
        if not motoboy:
            motoboy = db.query(Motoboy).filter(
                Motoboy.restaurante_id == rest_id,
                Motoboy.telefone == tel_clean,
            ).first()

        if motoboy:
            motoboy.usuario_id = usuario_existente.id
            motoboy.nome = nome_clean
            motoboy.telefone = tel_clean
            motoboy.ativo = ativo_req
            if not ativo_req:
                from ..services.courier_realtime import queue_courier_revocation
                db.query(MotoboyTokenAtivo).filter(
                    MotoboyTokenAtivo.motoboy_id == motoboy.id,
                    MotoboyTokenAtivo.restaurante_id == rest_id,
                    MotoboyTokenAtivo.revogado == False,
                ).update({MotoboyTokenAtivo.revogado: True})
                queue_courier_revocation(db, rest_id, motoboy.id)
            if usuario_existente.status == "inativo" and ativo_req:
                usuario_existente.status = "ativo"
        else:
            motoboy = Motoboy(
                restaurante_id=rest_id,
                usuario_id=usuario_existente.id,
                nome=nome_clean,
                telefone=tel_clean,
                ativo=ativo_req,
            )
            db.add(motoboy)

        db.commit()
        db.refresh(motoboy)
        background_tasks.add_task(
            manager.broadcast,
            {"event": "team_updated", "detail": {"action": "updated", "user_id": usuario_existente.id}},
            restaurante_id=rest_id,
            target_audience="internal",
        )
        return motoboy

    # 2. Não existe usuário com esse telefone: cria Usuario na equipe e Motoboy vinculado
    token_convite = str(uuid.uuid4())
    token_expira_em = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=24)
    novo_usuario = Usuario(
        id=str(uuid.uuid4())[:8],
        nome=nome_clean,
        telefone=tel_clean,
        cargo="motoboy",
        restaurante_id=rest_id,
        senha_hash=None,
        token_convite=token_convite,
        token_expira_em=token_expira_em,
        status="ativo" if ativo_req else "inativo",
        created_at=datetime.datetime.now(datetime.timezone.utc),
    )
    db.add(novo_usuario)
    db.flush()

    novo_motoboy = Motoboy(
        restaurante_id=rest_id,
        usuario_id=novo_usuario.id,
        nome=nome_clean,
        telefone=tel_clean,
        ativo=ativo_req,
    )
    db.add(novo_motoboy)
    db.commit()
    db.refresh(novo_motoboy)

    background_tasks.add_task(
        manager.broadcast,
        {"event": "team_updated", "detail": {"action": "created", "user_id": novo_usuario.id}},
        restaurante_id=rest_id,
        target_audience="internal",
    )
    return novo_motoboy


def _criar_acesso_motoboy(db: Session, motoboy: Motoboy, rest_id: int, *, reuse_active: bool = False) -> dict:
    """Dispatch reuses an unexpired access; explicit link generation rotates it."""
    # Serialize concurrent dispatch/link generation for this courier only.
    db.query(Motoboy).filter(Motoboy.id == motoboy.id, Motoboy.restaurante_id == rest_id).with_for_update().one()
    now = datetime.datetime.now(datetime.timezone.utc)
    active = None
    if reuse_active:
        active = db.query(MotoboyTokenAtivo).filter(
            MotoboyTokenAtivo.motoboy_id == motoboy.id,
            MotoboyTokenAtivo.restaurante_id == rest_id,
            MotoboyTokenAtivo.revogado.is_(False),
            MotoboyTokenAtivo.criado_em > now - datetime.timedelta(hours=4),
        ).order_by(MotoboyTokenAtivo.criado_em.desc()).first()
    if active:
        # Preserve the original four-hour deadline, never renew on dispatch.
        created_at = active.criado_em
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=datetime.timezone.utc)
        expires = created_at + datetime.timedelta(hours=4)
        token = create_motoboy_token(motoboy.id, rest_id, active.jti, expires_at=expires)
        return {
            "token": token,
            "link": f"/entregador#token={token}",
            "link_publico": f"{settings.KOMA_PUBLIC_APP_URL}/entregador#token={token}",
            "expires_at": expires.isoformat(),
            "motoboy_nome": motoboy.nome,
        }
    from ..services.courier_realtime import queue_courier_revocation
    queue_courier_revocation(db, rest_id, motoboy.id)
    # 1. Revogar tokens ativos prévios deste motoboy
    db.query(MotoboyTokenAtivo).filter(
        MotoboyTokenAtivo.motoboy_id == motoboy.id,
        MotoboyTokenAtivo.restaurante_id == rest_id,
        MotoboyTokenAtivo.revogado == False
    ).update({MotoboyTokenAtivo.revogado: True})

    # 2. Criar novo JTI e token JWT
    new_jti = str(uuid.uuid4())
    novo_token_db = MotoboyTokenAtivo(
        jti=new_jti,
        motoboy_id=motoboy.id,
        restaurante_id=rest_id,
        revogado=False
    )
    db.add(novo_token_db)
    db.flush()

    created_at = novo_token_db.criado_em
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=datetime.timezone.utc)
    expires = created_at + datetime.timedelta(hours=4)
    token = create_motoboy_token(motoboy.id, rest_id, new_jti, expires_at=expires)
    exp = expires.isoformat()
    return {
        "token": token,
        "link": f"/entregador#token={token}",
        "link_publico": f"{settings.KOMA_PUBLIC_APP_URL}/entregador#token={token}",
        "expires_at": exp,
        "motoboy_nome": motoboy.nome
    }


@router.post("/motoboys/me/acesso")
def acessar_app_entregador(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Exchange an authenticated courier identity for its existing scoped access.

    The client cannot choose a courier or tenant. Reusing active access preserves
    its original deadline and other devices; only the Caixa rotation revokes it.
    """
    rest_id = require_tenant_id()
    if current_user.role != "motoboy":
        raise HTTPException(status_code=403, detail="Acesso exclusivo do entregador.")
    require_plan_entitlement(
        db, rest_id, ENTITLEMENT_COURIER_APP,
        detail="App do Entregador disponível apenas no plano Premium ou com add-on ativo.",
    )
    motoboy = db.query(Motoboy).filter(
        Motoboy.restaurante_id == rest_id,
        Motoboy.usuario_id == current_user.id,
        Motoboy.ativo.is_(True),
    ).first()
    if not motoboy:
        raise HTTPException(status_code=403, detail="Seu perfil de entregador não está ativo. Consulte o Caixa.")
    acesso = _criar_acesso_motoboy(db, motoboy, rest_id, reuse_active=True)
    db.commit()
    return acesso


@router.post("/motoboys/{motoboy_id}/gerar-link")
def gerar_link_motoboy(
    motoboy_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """
    Gera um link/token de acesso temporário (TTL: 4h) para o PWA do entregador.
    Invalida/revoga automaticamente qualquer token ativo gerado anteriormente para este motoboy.
    """
    rest_id = require_tenant_id()
    require_plan_entitlement(
        db,
        rest_id,
        ENTITLEMENT_COURIER_APP,
        detail="App do Entregador disponível apenas no plano Premium ou com add-on ativo.",
    )
    motoboy = db.query(Motoboy).filter(
        Motoboy.id == motoboy_id,
        Motoboy.restaurante_id == rest_id
    ).first()
    if not motoboy:
        raise HTTPException(status_code=404, detail="Motoboy não encontrado")
    if not motoboy.ativo:
        raise HTTPException(status_code=400, detail="Não é possível gerar link para um entregador inativo.")

    acesso = _criar_acesso_motoboy(db, motoboy, rest_id)
    db.commit()
    return acesso


@router.post("/motoboys/{motoboy_id}/revogar-link")
def revogar_link_motoboy(
    motoboy_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """
    Revoga manualmente todos os links/tokens de acesso ativos para um motoboy.
    """
    rest_id = require_tenant_id()
    require_plan_entitlement(
        db,
        rest_id,
        ENTITLEMENT_COURIER_APP,
        detail="App do Entregador disponível apenas no plano Premium ou com add-on ativo.",
    )
    motoboy = db.query(Motoboy).filter(
        Motoboy.id == motoboy_id,
        Motoboy.restaurante_id == rest_id
    ).first()
    if not motoboy:
        raise HTTPException(status_code=404, detail="Motoboy não encontrado")

    db.query(MotoboyTokenAtivo).filter(
        MotoboyTokenAtivo.motoboy_id == motoboy_id,
        MotoboyTokenAtivo.restaurante_id == rest_id,
        MotoboyTokenAtivo.revogado == False
    ).update({MotoboyTokenAtivo.revogado: True})
    db.commit()

    from ..websocket_manager import manager as courier_manager
    courier_manager.revoke(rest_id, f"courier:{motoboy.id}")
    return {"status": "sucesso", "mensagem": f"Acesso do entregador '{motoboy.nome}' revogado com sucesso."}


@router.get("/motoboys/painel-entregador")
def painel_entregador(
    token: str,
    request: Request,
    db: Session = Depends(get_db)
):
    """
    Endpoint público acessível via token do motoboy para carregar o painel do PWA Entregador.
    """
    motoboy_rate_limiter.check(request)
    token_data = verify_motoboy_token(token, db)
    motoboy_id = token_data["motoboy_id"]
    rest_id = token_data["restaurante_id"]

    with tenant_session_scope(db, rest_id):
        require_plan_entitlement(
            db,
            rest_id,
            ENTITLEMENT_COURIER_APP,
            detail="App do Entregador disponível apenas no plano Premium ou com add-on ativo.",
        )

        motoboy = db.query(Motoboy).filter(
            Motoboy.id == motoboy_id,
            Motoboy.restaurante_id == rest_id
        ).first()
        if not motoboy or not motoboy.ativo:
            raise HTTPException(status_code=403, detail="Entregador inativo ou não encontrado.")

        comandas = db.query(Comanda).options(
            selectinload(Comanda.itens).joinedload(Item.produto),
            selectinload(Comanda.lancamentos),
        ).filter(
            Comanda.restaurante_id == rest_id,
            Comanda.fechada == False,
            Comanda.delivery_status == "transito",
            Comanda.tipo.in_(["Delivery", "Entrega"]),
            Comanda.motoboy_id == motoboy_id,
        ).order_by(Comanda.criado_em.desc()).all()

        from ..services.courier_order_projection import project_courier_orders
        entregas = project_courier_orders(db, rest_id, comandas)

        return {
            "motoboy": {
                "id": motoboy.id,
                "nome": motoboy.nome,
                "telefone": motoboy.telefone
            },
            "entregas": entregas,
            "contract_version": 2,
        }
