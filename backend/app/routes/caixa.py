from fastapi import APIRouter, Depends, HTTPException, status, BackgroundTasks
from sqlalchemy import and_, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from typing import List, Optional, Union, Literal
from decimal import Decimal, ROUND_HALF_UP
import uuid
import datetime
import logging
import json
from pydantic import BaseModel, ConfigDict
import re
from ..database import get_db, require_tenant_id
from ..services.restaurant_profile import apply_restaurant_profile_update
from ..services.cash_reconciliation import cash_shift_totals, count_operational_open_commands as _comandas_abertas_count
from ..services.online_payments.pending_review import shift_financial_pending_metrics
from ..services.cash_activity import recent_cash_activities as _atividades_recentes_turno
from ..services.order_financials import has_operational_fulfillment, open_balance, payable_total
from ..models import (
    Usuario, Comanda, Item, CaixaTurno, CaixaMovimentacao, Pagamento,
    ConfiguracaoRestaurante, ConfigFidelizacao, HistoricoFidelidade, Cliente,
    Restaurante, Motoboy, ActivityLog,
)
from ..schemas import (
    CaixaTurnoCreate, CaixaTurnoResponse, CaixaTurnoDetalhe,
    CaixaMovimentacaoResponse, PagamentoRequest,
    PagamentoMesaRequest, PagamentoResponse,
    UsuarioResponse, UsuarioInviteResponse, UsuarioCreate, SangriaCreate, SuprimentoCreate, CaixaTurnoResumoResponse,
)
from ..security import (
    ensure_permission,
    get_current_garcom_optional,
    get_current_user,
    require_permission,
)
from ..subscription import (
    get_effective_subscription_plan,
    is_test_premium_restaurant,
)
from ..services.plan_entitlements import resolve_plan_entitlements
from .websocket import manager
from ..services.clientes import (
    buscar_cliente_por_id,
    buscar_cliente_por_telefone,
    cadastrar_ou_atualizar_cliente,
    registrar_movimento_fidelidade,
)
from ..services.capabilities import has_capability
from ..services.delivery_fee_policy import (
    normalize_distance_fee_config,
    normalize_neighborhood_fee_table,
    validate_delivery_fee,
)
from ..services.delivery_fee_suggestion import suggest_delivery_fee
from ..services.team_invitations import enqueue_invite, with_delivery_status
from ..timezone_utils import elapsed_minutes_since

logger = logging.getLogger("koma.caixa")

router = APIRouter(
    prefix="/caixa",
    tags=["Caixa / PDV"]
)

_CENTAVO = Decimal("0.01")
_METODOS_PAGAMENTO = {
    "dinheiro",
    "pix",
    "cartao",
    "cartao_debito",
    "cartao_credito",
}


def _valor_monetario(valor: object) -> Decimal:
    return Decimal(str(valor or 0)).quantize(_CENTAVO, rounding=ROUND_HALF_UP)


_ITEM_SELECTION_CHANGED_DETAIL = (
    "A conta mudou enquanto você recebia. Um ou mais itens selecionados já foram "
    "pagos, cancelados ou alterados. Atualize a conta, revise a seleção e confirme novamente."
)


def _normalized_item_ids(item_ids: Optional[List[str]]) -> List[str]:
    return list(dict.fromkeys(item_ids or []))


def _same_item_scope(existing: Pagamento, item_ids: Optional[List[str]]) -> bool:
    return sorted(existing.item_ids or []) == sorted(_normalized_item_ids(item_ids))


def _lock_exact_payment_items(
    db: Session,
    *,
    restaurante_id: int,
    comanda_ids: List[str],
    item_ids: Optional[List[str]],
    require_ready: bool,
) -> List[Item]:
    requested_ids = _normalized_item_ids(item_ids)
    if not requested_ids:
        return []

    items = db.query(Item).filter(
        Item.restaurante_id == restaurante_id,
        Item.comanda_id.in_(comanda_ids),
        Item.id.in_(requested_ids),
    ).with_for_update().all()
    by_id = {item.id: item for item in items}

    changed = any(
        item_id not in by_id
        or by_id[item_id].pago
        or by_id[item_id].status == "cancelado"
        or (
            require_ready
            and by_id[item_id].status not in {"pronto", "entregue"}
        )
        for item_id in requested_ids
    )
    if changed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=_ITEM_SELECTION_CHANGED_DETAIL,
        )
    return [by_id[item_id] for item_id in requested_ids]


def _totais_financeiros_turno(db: Session, restaurante_id: int, turno: CaixaTurno) -> dict:
    return cash_shift_totals(db, restaurante_id, turno).as_legacy_dict()


def check_caixa_permission(
    user: Usuario,
    permission: str = "caixa:operar"
):
    return ensure_permission(user, permission)

# ----------------- FUNCIONÁRIOS / EQUIPE ENDPOINTS -----------------

@router.get("/funcionarios", response_model=List[UsuarioResponse])
def obter_funcionarios(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """Retorna a lista de usuários pertencentes ao restaurante_id do contexto ativo."""
    rest_id = require_tenant_id()
    return with_delivery_status(db, db.query(Usuario).filter(Usuario.restaurante_id == rest_id, Usuario.removed_at.is_(None)).all(), rest_id)


@router.post("/funcionarios", response_model=UsuarioInviteResponse, status_code=status.HTTP_201_CREATED)
def cadastrar_funcionario(
    user_in: UsuarioCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """Cadastra um novo funcionário por convite de telefone."""
    tel_clean = re.sub(r"\D", "", user_in.telefone)
    if not 10 <= len(tel_clean) <= 15:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe um telefone válido com 10 a 15 dígitos."
        )

    rest_id = require_tenant_id()
    existente = db.query(Usuario).filter(
        Usuario.restaurante_id == rest_id,
        Usuario.telefone == tel_clean,
    ).first()
    if existente:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este telefone já está cadastrado no sistema"
        )
        
    token_convite = str(uuid.uuid4())
    token_expira_em = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=24)

    novo_usuario = Usuario(
        id=str(uuid.uuid4())[:8],
        nome=user_in.nome,
        telefone=tel_clean,
        email=user_in.email,
        cargo=user_in.cargo,
        restaurante_id=rest_id,
        senha_hash=None,
        token_convite=token_convite,
        token_expira_em=token_expira_em,
        status="pendente_ativacao",
        created_at=datetime.datetime.now(datetime.timezone.utc)
    )
    
    db.add(novo_usuario)
    if novo_usuario.cargo == "motoboy":
        motoboy_existente = db.query(Motoboy).filter(
            Motoboy.restaurante_id == rest_id,
            Motoboy.telefone == tel_clean,
            or_(Motoboy.usuario_id.is_(None), Motoboy.usuario.has(Usuario.removed_at.is_(None))),
        ).first()
        if motoboy_existente:
            motoboy_existente.usuario_id = novo_usuario.id
            motoboy_existente.nome = novo_usuario.nome
            motoboy_existente.ativo = True
        else:
            novo_motoboy = Motoboy(
                restaurante_id=rest_id,
                usuario_id=novo_usuario.id,
                nome=novo_usuario.nome,
                telefone=tel_clean,
                ativo=True,
            )
            db.add(novo_motoboy)
    restaurante_nome = db.query(Restaurante.nome).filter(Restaurante.id == rest_id).scalar() or "Kôma"
    convite_agendado = enqueue_invite(db, novo_usuario, restaurante_nome)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Telefone ou e-mail indisponível para cadastro.",
        )
    db.refresh(novo_usuario)

    novo_usuario.convite_agendado = convite_agendado
    novo_usuario.convite_email_status = "na_fila" if convite_agendado else "email_ausente"

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "team_updated",
            "detail": {"action": "created", "user_id": novo_usuario.id},
        },
        restaurante_id=rest_id,
        target_audience="internal",
    )
    
    return novo_usuario


# ----------------- TURNO ENDPOINTS -----------------

@router.post("/turno/abrir", response_model=CaixaTurnoResponse, status_code=status.HTTP_201_CREATED)
def abrir_turno(
    turno_in: CaixaTurnoCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Abre um novo turno de caixa com um saldo de troco inicial."""
    check_caixa_permission(current_user)
    
    rest_id = require_tenant_id()

    from ..services.restaurant_provisioning import get_or_start_preparation_qa, is_provisional_preparation
    if is_provisional_preparation(db, rest_id):
        if getattr(current_user, "is_support_mode", False):
            raise HTTPException(403, "Inicie a homologação com uma conta do restaurante.")
        restaurant = db.query(Restaurante).filter_by(id=rest_id).with_for_update().one()
        get_or_start_preparation_qa(db, restaurant, actor=str(current_user.id))

    # A restrição parcial no banco também protege contra duas aberturas simultâneas.
    turno_ativo = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == rest_id,
        CaixaTurno.status == "aberto"
    ).first()
    if turno_ativo:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Já existe um turno de caixa aberto. Feche o anterior antes de abrir um novo."
        )
        
    novo_turno = CaixaTurno(
        restaurante_id=rest_id,
        aberto_por_id=current_user.id,
        aberto_em=datetime.datetime.now(datetime.timezone.utc),
        saldo_inicial=turno_in.saldo_inicial,
        status="aberto"
    )
    db.add(novo_turno)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        turno_concorrente = db.query(CaixaTurno).filter(
            CaixaTurno.restaurante_id == rest_id,
            CaixaTurno.status == "aberto",
        ).first()
        if turno_concorrente:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Outro turno de caixa já foi aberto para este restaurante.",
            )
        logger.exception("Falha de integridade ao abrir turno de caixa")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Não foi possível abrir o turno com os valores informados.",
        )
    db.refresh(novo_turno)
    background_tasks.add_task(
        manager.broadcast,
        {"event": "cash_updated", "detail": {"type": "turno_aberto"}},
        rest_id,
    )
    background_tasks.add_task(manager.broadcast, {"event": "store_status_changed"}, rest_id)
    return novo_turno


# ----------------- TURNO DE CAIXA / OPERACIONAL ENDPOINTS -----------------

@router.get("/turno-atual/resumo", response_model=CaixaTurnoResumoResponse)
@router.get("/turno/resumo", response_model=CaixaTurnoResumoResponse)
def obter_resumo_turno_atual(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Retorna dados consolidados e métricas em tempo real do turno de caixa aberto para o tenant."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    turno_row = (
        db.query(CaixaTurno, Usuario.nome)
        .outerjoin(
            Usuario,
            and_(
                CaixaTurno.aberto_por_id == Usuario.id,
                Usuario.restaurante_id == rest_id,
            ),
        )
        .filter(CaixaTurno.restaurante_id == rest_id, CaixaTurno.status == "aberto")
        .first()
    )
    if not turno_row:
        pending_metrics = shift_financial_pending_metrics(
            db,
            restaurant_id=rest_id,
            current_shift_id=None,
        )
        return CaixaTurnoResumoResponse(
            turno_id=None,
            status="sem_turno",
            operador_id=None,
            operador_nome=None,
            aberto_em=None,
            tempo_aberto_minutos=0,
            saldo_inicial=0.0,
            total_vendas=0.0,
            total_dinheiro=0.0,
            total_pix=0.0,
            total_cartao=0.0,
            total_sangrias=0.0,
            total_suprimentos=0.0,
            saldo_esperado_dinheiro=0.0,
            total_pedidos_pagos=0,
            comandas_abertas_count=_comandas_abertas_count(db, rest_id),
            pendencias_financeiras_count=pending_metrics["pendencias_financeiras_count"],
            pendencias_financeiras_turno_atual_count=pending_metrics["pendencias_financeiras_turno_atual_count"],
            pendencias_financeiras_anteriores_count=pending_metrics["pendencias_financeiras_anteriores_count"],
            pendencias_financeiras_total=float(pending_metrics["pendencias_financeiras_total"]),
            pendencias_financeiras_turno_atual_total=float(pending_metrics["pendencias_financeiras_turno_atual_total"]),
            atividades_recentes=[],
            ultima_movimentacao=None,
            resumo_dia=None
        )

    turno, operador_nome_row = turno_row
    operador_nome = operador_nome_row or "Operador"

    totals = _totais_financeiros_turno(db, rest_id, turno)
    atividades_recentes, ultima_atividade_caixa = _atividades_recentes_turno(
        db,
        rest_id,
        turno,
    )

    tempo_minutos = elapsed_minutes_since(turno.aberto_em)

    ult_mov = None
    if ultima_atividade_caixa:
        ult_mov = {
            "id": int(ultima_atividade_caixa["id"].split(":")[-1]),
            "tipo": ultima_atividade_caixa["tipo"],
            "valor": ultima_atividade_caixa["valor"],
            "descricao": ultima_atividade_caixa["descricao"],
            "criado_em": ultima_atividade_caixa["criado_em"],
            "operador_nome": ultima_atividade_caixa["operador_nome"] or operador_nome,
        }

    pending_metrics = shift_financial_pending_metrics(
        db,
        restaurant_id=rest_id,
        current_shift_id=turno.id,
    )
    return CaixaTurnoResumoResponse(
        turno_id=turno.id,
        status="aberto",
        operador_id=turno.aberto_por_id,
        operador_nome=operador_nome,
        aberto_em=turno.aberto_em,
        tempo_aberto_minutos=max(0, tempo_minutos),
        turno_esquecido=(tempo_minutos > 1440),
        saldo_inicial=turno.saldo_inicial,
        total_vendas=totals["total_vendas"],
        total_dinheiro=totals["total_dinheiro"],
        total_pix=totals["total_pix"],
        total_cartao=totals["total_cartao"],
        total_sangrias=totals["total_sangrias"],
        total_suprimentos=totals["total_suprimentos"],
        saldo_esperado_dinheiro=totals["saldo_esperado_dinheiro"],
        total_pedidos_pagos=totals["total_pedidos_pagos"],
        comandas_abertas_count=_comandas_abertas_count(db, rest_id),
        pendencias_financeiras_count=pending_metrics["pendencias_financeiras_count"],
        pendencias_financeiras_turno_atual_count=pending_metrics["pendencias_financeiras_turno_atual_count"],
        pendencias_financeiras_anteriores_count=pending_metrics["pendencias_financeiras_anteriores_count"],
        pendencias_financeiras_total=float(pending_metrics["pendencias_financeiras_total"]),
        pendencias_financeiras_turno_atual_total=float(pending_metrics["pendencias_financeiras_turno_atual_total"]),
        atividades_recentes=atividades_recentes,
        ultima_movimentacao=ult_mov,
        resumo_dia={
            "total_vendas": totals["total_vendas"],
            "pedidos_pagos": totals["total_pedidos_pagos"],
        }
    )


@router.get("/turno/atual", response_model=Optional[CaixaTurnoDetalhe])
def obter_turno_atual(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Retorna os dados do turno de caixa atual aberto para o tenant."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    turno = db.query(CaixaTurno).filter_by(restaurante_id=rest_id, status="aberto").first()
    if not turno:
        return None

    movs = db.query(CaixaMovimentacao).filter_by(
        restaurante_id=rest_id,
        turno_id=turno.id,
    ).all()
    pags = db.query(Pagamento).filter_by(restaurante_id=rest_id, turno_id=turno.id, status="aprovado").all()
    totals = _totais_financeiros_turno(db, rest_id, turno)

    return {
        "id": turno.id,
        "aberto_por_id": turno.aberto_por_id,
        "aberto_em": turno.aberto_em,
        "fechado_em": turno.fechado_em,
        "fechado_por_id": turno.fechado_por_id,
        "saldo_inicial": turno.saldo_inicial,
        "declarado_dinheiro": turno.declarado_dinheiro,
        "declarado_pix": turno.declarado_pix,
        "declarado_cartao": turno.declarado_cartao,
        "status": turno.status,
        "movimentacoes": movs,
        "pagamentos": pags,
        "total_esperado_dinheiro": totals["saldo_esperado_dinheiro"],
        "total_esperado_pix": totals["total_pix"],
        "total_esperado_cartao": totals["total_cartao"]
    }


@router.get("/movimentacoes", response_model=List[CaixaMovimentacaoResponse])
def listar_movimentacoes_caixa(
    data_inicio: Optional[str] = None,
    data_fim: Optional[str] = None,
    tipo: Optional[str] = None,
    operador_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Lista até 100 ajustes recentes do tenant, com filtros e operador em uma consulta."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    query = db.query(CaixaMovimentacao, Usuario).join(
        CaixaTurno,
        and_(
            CaixaMovimentacao.turno_id == CaixaTurno.id,
            CaixaMovimentacao.restaurante_id == CaixaTurno.restaurante_id,
        ),
    ).outerjoin(
        Usuario,
        and_(
            CaixaMovimentacao.usuario_id == Usuario.id,
            CaixaMovimentacao.restaurante_id == Usuario.restaurante_id,
        ),
    ).filter(
        CaixaMovimentacao.restaurante_id == rest_id,
        CaixaTurno.restaurante_id == rest_id,
    )

    if tipo:
        query = query.filter(CaixaMovimentacao.tipo == tipo)
    if operador_id:
        query = query.filter(CaixaMovimentacao.usuario_id == operador_id)
    if data_inicio:
        try:
            dt_ini = datetime.datetime.fromisoformat(data_inicio)
            query = query.filter(CaixaMovimentacao.criado_em >= dt_ini)
        except ValueError:
            pass
    if data_fim:
        try:
            dt_fim = datetime.datetime.fromisoformat(data_fim)
            query = query.filter(CaixaMovimentacao.criado_em <= dt_fim)
        except ValueError:
            pass

    rows = query.order_by(
        CaixaMovimentacao.criado_em.desc(),
        CaixaMovimentacao.id.desc(),
    ).limit(100).all()

    return [
        CaixaMovimentacaoResponse(
            id=movimentacao.id,
            turno_id=movimentacao.turno_id,
            usuario_id=movimentacao.usuario_id,
            usuario_nome=operador.nome if operador else None,
            tipo=movimentacao.tipo,
            valor=movimentacao.valor,
            saldo_anterior=movimentacao.saldo_anterior or 0.0,
            saldo_posterior=movimentacao.saldo_posterior or 0.0,
            descricao=movimentacao.descricao or "",
            observacao=movimentacao.observacao or "",
            criado_em=movimentacao.criado_em,
        )
        for movimentacao, operador in rows
    ]


@router.post("/turno/movimentar", response_model=CaixaMovimentacaoResponse, status_code=status.HTTP_201_CREATED)
def movimentar_turno(
    payload: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    tipo = str(payload.get("tipo", "")).lower()
    valor = float(payload.get("valor", 0.0))
    desc = str(payload.get("descricao", payload.get("observacao", "")))
    if tipo == "sangria":
        return registrar_sangria(
            SangriaCreate(valor=valor, observacao=desc),
            background_tasks=background_tasks,
            db=db,
            current_user=current_user,
        )
    else:
        return registrar_suprimento(
            SuprimentoCreate(valor=valor, observacao=desc),
            background_tasks=background_tasks,
            db=db,
            current_user=current_user,
        )


@router.post("/sangria", response_model=CaixaMovimentacaoResponse, status_code=status.HTTP_201_CREATED)
def registrar_sangria(
    sangria_in: SangriaCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Registra uma sangria no turno aberto com validação de saldo disponível."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    valor_sangria = _valor_monetario(sangria_in.valor)
    if valor_sangria <= 0:
        raise HTTPException(status_code=400, detail="O valor da sangria deve ser maior que zero.")

    turno = db.query(CaixaTurno).with_for_update().filter_by(
        restaurante_id=rest_id,
        status="aberto",
    ).first()
    if not turno:
        raise HTTPException(status_code=400, detail="Não há nenhum turno de caixa aberto no momento.")

    totals = _totais_financeiros_turno(db, rest_id, turno)
    saldo_disponivel = totals["saldo_esperado_dinheiro"]

    if valor_sangria > saldo_disponivel:
        raise HTTPException(
            status_code=400,
            detail=f"Sangria de R$ {valor_sangria:.2f} excede o saldo em dinheiro disponível no caixa (R$ {saldo_disponivel:.2f})."
        )

    saldo_posterior = _valor_monetario(saldo_disponivel - valor_sangria)
    motivo_txt = sangria_in.motivo or "Sangria de caixa"

    nova_mov = CaixaMovimentacao(
        restaurante_id=rest_id,
        turno_id=turno.id,
        usuario_id=current_user.id if current_user else None,
        tipo="sangria",
        valor=valor_sangria,
        saldo_anterior=saldo_disponivel,
        saldo_posterior=saldo_posterior,
        descricao=motivo_txt,
        observacao=sangria_in.observacao or "",
        criado_em=datetime.datetime.now(datetime.timezone.utc)
    )
    db.add(nova_mov)
    db.commit()
    db.refresh(nova_mov)
    background_tasks.add_task(
        manager.broadcast,
        {"event": "cash_updated", "detail": {"type": "sangria_registrada"}},
        rest_id,
    )

    return CaixaMovimentacaoResponse(
        id=nova_mov.id,
        turno_id=nova_mov.turno_id,
        usuario_id=nova_mov.usuario_id,
        usuario_nome=current_user.nome if current_user else None,
        tipo=nova_mov.tipo,
        valor=nova_mov.valor,
        saldo_anterior=nova_mov.saldo_anterior,
        saldo_posterior=nova_mov.saldo_posterior,
        descricao=nova_mov.descricao,
        observacao=nova_mov.observacao,
        criado_em=nova_mov.criado_em
    )


@router.post("/suprimento", response_model=CaixaMovimentacaoResponse, status_code=status.HTTP_201_CREATED)
def registrar_suprimento(
    suprimento_in: SuprimentoCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Registra um suprimento no turno aberto do tenant."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    valor_suprimento = _valor_monetario(suprimento_in.valor)
    if valor_suprimento <= 0:
        raise HTTPException(status_code=400, detail="O valor do suprimento deve ser maior que zero.")

    turno = db.query(CaixaTurno).with_for_update().filter_by(
        restaurante_id=rest_id,
        status="aberto",
    ).first()
    if not turno:
        raise HTTPException(status_code=400, detail="Não há nenhum turno de caixa aberto no momento.")

    totals = _totais_financeiros_turno(db, rest_id, turno)
    saldo_anterior = totals["saldo_esperado_dinheiro"]
    saldo_posterior = _valor_monetario(saldo_anterior + valor_suprimento)
    motivo_txt = suprimento_in.motivo or "Suprimento de troco"

    nova_mov = CaixaMovimentacao(
        restaurante_id=rest_id,
        turno_id=turno.id,
        usuario_id=current_user.id if current_user else None,
        tipo="suprimento",
        valor=valor_suprimento,
        saldo_anterior=saldo_anterior,
        saldo_posterior=saldo_posterior,
        descricao=motivo_txt,
        observacao=suprimento_in.observacao or "",
        criado_em=datetime.datetime.now(datetime.timezone.utc)
    )
    db.add(nova_mov)
    db.commit()
    db.refresh(nova_mov)
    background_tasks.add_task(
        manager.broadcast,
        {"event": "cash_updated", "detail": {"type": "suprimento_registrado"}},
        rest_id,
    )

    return CaixaMovimentacaoResponse(
        id=nova_mov.id,
        turno_id=nova_mov.turno_id,
        usuario_id=nova_mov.usuario_id,
        usuario_nome=current_user.nome if current_user else None,
        tipo=nova_mov.tipo,
        valor=nova_mov.valor,
        saldo_anterior=nova_mov.saldo_anterior,
        saldo_posterior=nova_mov.saldo_posterior,
        descricao=nova_mov.descricao,
        observacao=nova_mov.observacao,
        criado_em=nova_mov.criado_em
    )


# ----------------- COMPATIBLE/INTEGRATED PAYMENTS ENDPOINT -----------------

def _subtotal_ativo(comanda: Comanda) -> Decimal:
    return _valor_monetario(sum(
        Decimal(str(item.preco_unit or 0))
        for item in comanda.itens
        if item.status != "cancelado"
    ))

def _apply_fully_paid_state(comanda: Comanda) -> tuple[bool, bool]:
    """Marca quitação financeira sem encerrar fulfillment digital implicitamente.

    Retorna (quitada, fechada_agora). Pedidos digitais permanecem operacionais
    até a ação explícita de conclusão. Delivery já concluído pode fechar ao
    quitar o saldo; comandas tradicionais preservam o fechamento histórico.
    """
    total_devido = payable_total(comanda)
    quitada = _valor_monetario(comanda.valor_pago) + _CENTAVO >= total_devido
    if not quitada:
        return False, False

    for item in comanda.itens:
        if item.status != "cancelado":
            item.pago = True

    from ..domain.orders.types import OrderStatus, normalize_to_order_status, requires_manual_pix_order_acceptance
    current_status = normalize_to_order_status(comanda.delivery_status)
    # Venda rápida normalmente encerra ao receber. Um Pix aguardando aceite é
    # uma exceção: quitação não pode arquivar o pedido antes de o Caixa decidir.
    if (
        comanda.delivery_status is not None
        and current_status == OrderStatus.PENDING
        and requires_manual_pix_order_acceptance(comanda.delivery_forma_pagamento)
    ):
        return True, False
    delivery_completed = (
        str(comanda.tipo or "").strip().casefold() in {"delivery", "entrega"}
        and current_status == OrderStatus.COMPLETED
    )
    if has_operational_fulfillment(comanda) and not delivery_completed:
        return True, False

    if comanda.fechada:
        return True, False
    comanda.fechada = True
    comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)
    return True, True


def _percentual_taxa_servico(
    incluir_taxa_servico: bool,
    config: Optional[ConfiguracaoRestaurante],
) -> Decimal:
    if not incluir_taxa_servico or not (
        config.taxa_servico_ativa if config else True
    ):
        return Decimal("0.00")

    taxa_configurada = (
        config.taxa_servico_padrao
        if config and config.taxa_servico_padrao is not None
        else 10.0
    )
    return Decimal(str(taxa_configurada))


def _debitos_da_mesa(
    comandas: List[Comanda],
    incluir_taxa_servico: bool,
    config: Optional[ConfiguracaoRestaurante],
):
    """Calcula o saldo de cada comanda sem usar o estado ``Item.pago``."""
    subtotais = [_subtotal_ativo(comanda) for comanda in comandas]
    subtotal_mesa = sum(subtotais, Decimal("0.00"))

    taxa_percentual = _percentual_taxa_servico(
        incluir_taxa_servico,
        config,
    )

    total_mesa = _valor_monetario(
        subtotal_mesa * (Decimal("1.00") + taxa_percentual / Decimal("100"))
    )

    # Arredonda por comanda, ajustando a última para que a soma seja exatamente
    # igual ao total monetário da mesa.
    totais_comanda: List[Decimal] = []
    acumulado = Decimal("0.00")
    for index, subtotal in enumerate(subtotais):
        if index == len(subtotais) - 1:
            total_comanda = total_mesa - acumulado
        else:
            total_comanda = _valor_monetario(
                subtotal * (Decimal("1.00") + taxa_percentual / Decimal("100"))
            )
            acumulado += total_comanda
        totais_comanda.append(max(Decimal("0.00"), total_comanda))

    debitos = []
    for comanda, total_comanda in zip(comandas, totais_comanda):
        valor_pago = _valor_monetario(comanda.valor_pago)
        saldo = max(Decimal("0.00"), total_comanda - valor_pago)
        debitos.append({
            "comanda": comanda,
            "total": total_comanda,
            "pago": valor_pago,
            "saldo": saldo,
        })
    return debitos


def _registrar_fidelidade_quitacao(
    db: Session,
    comanda: Comanda,
    cliente_fallback: Optional[Cliente] = None,
) -> bool:
    """Registra fidelidade uma única vez quando uma comanda é quitada."""
    if getattr(comanda, "onboarding_test", False):
        return False
    cliente = None
    if comanda.cliente_id:
        cliente = buscar_cliente_por_id(
            db,
            restaurante_id=comanda.restaurante_id,
            cliente_id=comanda.cliente_id,
            bloquear=True,
        )
    if cliente is None and cliente_fallback is not None:
        if cliente_fallback.restaurante_id != comanda.restaurante_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cliente não pertence a este restaurante.",
            )
        cliente = cliente_fallback
        comanda.cliente_id = cliente.id
    if cliente is None:
        return False

    ja_registrado = db.query(HistoricoFidelidade).filter(
        HistoricoFidelidade.restaurante_id == comanda.restaurante_id,
        HistoricoFidelidade.comanda_id == comanda.id,
        HistoricoFidelidade.tipo_movimentacao == "ACUMULO",
    ).first()
    if ja_registrado:
        return False

    fidel_config = db.query(ConfigFidelizacao).filter(
        ConfigFidelizacao.restaurante_id == comanda.restaurante_id
    ).first()
    if not fidel_config or not fidel_config.ativo:
        return False

    total_pago = _valor_monetario(comanda.valor_pago)
    taxa = Decimal(str(fidel_config.taxa_conversao or 0))
    if fidel_config.tipo_recompensa == "PONTOS":
        delta_val = total_pago * taxa
        # Pontos são inteiros no saldo materializado. Compras cujo resultado
        # arredondaria para zero simplesmente não geram um lançamento vazio.
        if delta_val < Decimal("0.5"):
            return False
    else:
        delta_val = (total_pago * taxa / Decimal("100")).quantize(
            Decimal("0.01"),
            rounding=ROUND_HALF_UP,
        )
        if delta_val <= Decimal("0.00"):
            return False

    try:
        registrar_movimento_fidelidade(
            db,
            cliente=cliente,
            tipo_movimentacao="ACUMULO",
            valor_delta=delta_val,
            tipo_recompensa=fidel_config.tipo_recompensa,
            comanda_id=comanda.id,
        )
        return True
    except Exception:
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte.",
        )


def _resolver_cliente_pagamento(
    db: Session,
    *,
    restaurante_id: int,
    cliente_id: Optional[str],
    telefone: Optional[str],
    nome: Optional[str],
) -> Optional[Cliente]:
    """Resolve a mesma entidade de cliente usada no CRM e no cardápio."""
    cliente = None
    if cliente_id:
        cliente = buscar_cliente_por_id(
            db,
            restaurante_id=restaurante_id,
            cliente_id=cliente_id,
            bloquear=True,
        )
        if cliente is None:
            raise HTTPException(status_code=404, detail="Cliente não encontrado.")

    telefone_informado = (telefone or "").strip()
    if cliente is not None and telefone_informado:
        try:
            cliente_por_telefone = buscar_cliente_por_telefone(
                db,
                restaurante_id=restaurante_id,
                telefone=telefone_informado,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if cliente_por_telefone is None or cliente_por_telefone.id != cliente.id:
            raise HTTPException(
                status_code=409,
                detail="O telefone informado pertence a outro cliente.",
            )

    if cliente is None and telefone_informado:
        try:
            # Identificar alguém no pagamento não autoriza substituir sua
            # ficha. Nomes como "Mesa 4" ou snapshots antigos chegam neste
            # campo; se o telefone já existe, preserve o cadastro canônico.
            cliente = buscar_cliente_por_telefone(
                db,
                restaurante_id=restaurante_id,
                telefone=telefone_informado,
                bloquear=True,
            )
            if cliente is None and (nome or "").strip():
                cliente = cadastrar_ou_atualizar_cliente(
                    db,
                    restaurante_id=restaurante_id,
                    telefone=telefone_informado,
                    nome=nome or "",
                )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return cliente


@router.post(
    "/mesas/{mesa_id}/pagar",
    response_model=PagamentoResponse,
    status_code=status.HTTP_201_CREATED,
)
def registrar_pagamento_mesa(
    mesa_id: int,
    pag_in: PagamentoMesaRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """
    Abate um valor do saldo global da mesa em uma única transação.

    O pagamento pode ser parcial e é distribuído entre as comandas abertas.
    Opcionalmente, item_ids registra quais itens foram quitados, sem fazer o
    fechamento depender deles: a mesa só é liberada quando todo o saldo
    monetário chega a zero.
    """
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()

    existing = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.idempotency_key == pag_in.idempotency_key,
    ).first()
    if existing:
        if (
            _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
            or existing.metodo != pag_in.metodo
            or not _same_item_scope(existing, pag_in.item_ids)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada em outro pagamento.",
            )
        return existing

    if pag_in.metodo not in _METODOS_PAGAMENTO:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Método de pagamento inválido. Use 'dinheiro', 'pix', "
                "'cartao_debito' ou 'cartao_credito'."
            ),
        )

    turno = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == rest_id,
        CaixaTurno.status == "aberto",
    ).with_for_update().first()
    if not turno:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O caixa precisa estar aberto para processar pagamentos de mesas.",
        )

    comandas = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.mesa_id == mesa_id,
        Comanda.tipo == "Consumo no Local",
        Comanda.fechada == False,
    ).order_by(
        Comanda.criado_em.asc(),
        Comanda.id.asc(),
    ).with_for_update().all()
    # A primeira leitura idempotente acontece antes dos locks. Duas chamadas
    # iguais podem ter observado "ausente" ao mesmo tempo; após serializar no
    # turno/comandas, revalide a chave antes de interpretar o estado dos itens.
    existing = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.idempotency_key == pag_in.idempotency_key,
    ).first()
    if existing:
        if (
            _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
            or existing.metodo != pag_in.metodo
            or not _same_item_scope(existing, pag_in.item_ids)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada em outro pagamento.",
            )
        return existing

    if not comandas:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Nenhuma comanda aberta foi encontrada para esta mesa.",
        )

    config = db.query(ConfiguracaoRestaurante).filter(
        ConfiguracaoRestaurante.restaurante_id == rest_id
    ).first()

    ids_solicitados = _normalized_item_ids(pag_in.item_ids)
    itens_selecionados = _lock_exact_payment_items(
        db,
        restaurante_id=rest_id,
        comanda_ids=[comanda.id for comanda in comandas],
        item_ids=ids_solicitados,
        require_ready=True,
    )

    debitos = _debitos_da_mesa(
        comandas,
        pag_in.incluir_taxa_servico,
        config,
    )
    saldo_mesa = sum(
        (debito["saldo"] for debito in debitos),
        Decimal("0.00"),
    )
    if saldo_mesa <= Decimal("0.00"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A mesa já está integralmente liquidada.",
        )

    valor_solicitado = _valor_monetario(pag_in.valor)
    if itens_selecionados:
        subtotal_selecionado = _valor_monetario(sum(
            Decimal(str(item.preco_unit or 0))
            for item in itens_selecionados
        ))
        taxa_percentual = _percentual_taxa_servico(
            pag_in.incluir_taxa_servico,
            config,
        )
        total_selecionado = _valor_monetario(
            subtotal_selecionado
            * (Decimal("1.00") + taxa_percentual / Decimal("100"))
        )
        if total_selecionado > saldo_mesa:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_ITEM_SELECTION_CHANGED_DETAIL,
            )
        if valor_solicitado != total_selecionado:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Para pagar itens selecionados, o valor deve corresponder "
                    "exatamente ao total da seleção."
                ),
            )

    valor_aplicado = (
        valor_solicitado
        if itens_selecionados
        else min(valor_solicitado, saldo_mesa)
    )
    agora = datetime.datetime.now(datetime.timezone.utc)
    comandas_quitadas: List[Comanda] = []
    debitos_by_comanda = {
        debito["comanda"].id: debito
        for debito in debitos
    }

    if itens_selecionados:
        # Pagamento por itens não usa a distribuição FIFO da mesa. O valor
        # confirmado é atribuído somente às comandas que possuem os itens
        # selecionados, preservando o escopo escolhido pelo operador.
        selected_subtotals: dict[str, Decimal] = {}
        selected_comanda_ids: List[str] = []
        for item in itens_selecionados:
            if item.comanda_id not in selected_subtotals:
                selected_subtotals[item.comanda_id] = Decimal("0.00")
                selected_comanda_ids.append(item.comanda_id)
            selected_subtotals[item.comanda_id] += _valor_monetario(item.preco_unit)

        selected_allocations: dict[str, Decimal] = {}
        allocated = Decimal("0.00")
        for index, comanda_id in enumerate(selected_comanda_ids):
            if index == len(selected_comanda_ids) - 1:
                amount = valor_aplicado - allocated
            else:
                amount = _valor_monetario(
                    selected_subtotals[comanda_id]
                    * (Decimal("1.00") + taxa_percentual / Decimal("100"))
                )
                allocated += amount
            selected_allocations[comanda_id] = amount

        if any(
            selected_allocations[comanda_id] > debitos_by_comanda[comanda_id]["saldo"]
            for comanda_id in selected_comanda_ids
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_ITEM_SELECTION_CHANGED_DETAIL,
            )

        for comanda_id in selected_comanda_ids:
            debito = debitos_by_comanda[comanda_id]
            novo_total_pago = _valor_monetario(
                debito["pago"] + selected_allocations[comanda_id]
            )
            comanda = debito["comanda"]
            comanda.valor_pago = float(novo_total_pago)
            if novo_total_pago >= debito["total"]:
                for item in comanda.itens:
                    if item.status != "cancelado":
                        item.pago = True
                comanda.fechada = True
                comanda.fechado_em = agora
                comanda.status_comanda = None
                comandas_quitadas.append(comanda)

        for item in itens_selecionados:
            item.pago = True

        comanda_referencia = debitos_by_comanda[selected_comanda_ids[0]]["comanda"]
    else:
        restante_a_distribuir = valor_aplicado
        for debito in debitos:
            if restante_a_distribuir <= Decimal("0.00"):
                break
            if debito["saldo"] <= Decimal("0.00"):
                continue

            valor_na_comanda = min(restante_a_distribuir, debito["saldo"])
            novo_total_pago = min(
                debito["total"],
                debito["pago"] + valor_na_comanda,
            )
            comanda = debito["comanda"]
            comanda.valor_pago = float(_valor_monetario(novo_total_pago))
            restante_a_distribuir -= valor_na_comanda

            if novo_total_pago >= debito["total"]:
                for item in comanda.itens:
                    if item.status != "cancelado":
                        item.pago = True
                comanda.fechada = True
                comanda.fechado_em = agora
                comanda.status_comanda = None
                comandas_quitadas.append(comanda)

        comanda_referencia = next(
            debito["comanda"]
            for debito in debitos
            if debito["saldo"] > Decimal("0.00")
        )

    cliente_pagamento = _resolver_cliente_pagamento(
        db,
        restaurante_id=rest_id,
        cliente_id=pag_in.cliente_id,
        telefone=pag_in.cpf_cliente,
        nome=pag_in.nome_cliente,
    )
    if cliente_pagamento is None:
        comanda_com_cliente = next(
            (comanda for comanda in comandas if comanda.cliente_id),
            None,
        )
        if comanda_com_cliente is not None:
            cliente_pagamento = buscar_cliente_por_id(
                db,
                restaurante_id=rest_id,
                cliente_id=comanda_com_cliente.cliente_id,
                bloquear=True,
            )
    if cliente_pagamento is None:
        pagamento_anterior = db.query(Pagamento).join(
            Comanda,
            Pagamento.comanda_id == Comanda.id,
        ).filter(
            Pagamento.restaurante_id == rest_id,
            Comanda.restaurante_id == rest_id,
            Comanda.mesa_id == mesa_id,
            Comanda.tipo == "Consumo no Local",
            Pagamento.cliente_id.isnot(None),
        ).order_by(Pagamento.criado_em.desc()).first()
        if pagamento_anterior and pagamento_anterior.cliente_id:
            cliente_pagamento = buscar_cliente_por_id(
                db,
                restaurante_id=rest_id,
                cliente_id=pagamento_anterior.cliente_id,
                bloquear=True,
            )

    if cliente_pagamento is not None:
        for comanda in comandas:
            if comanda.cliente_id is None:
                comanda.cliente_id = cliente_pagamento.id

    novo_pagamento = Pagamento(
        id=f"p-{uuid.uuid4().hex[:8]}",
        restaurante_id=rest_id,
        comanda_id=comanda_referencia.id,
        turno_id=turno.id,
        valor=float(valor_aplicado),
        metodo=pag_in.metodo,
        status="aprovado",
        idempotency_key=pag_in.idempotency_key,
        item_ids=ids_solicitados or None,
        cliente_id=cliente_pagamento.id if cliente_pagamento else None,
        cpf_cliente=(
            cliente_pagamento.telefone if cliente_pagamento else pag_in.cpf_cliente
        ),
        nome_cliente=(
            cliente_pagamento.nome if cliente_pagamento else pag_in.nome_cliente
        ),
        criado_em=agora,
    )
    db.add(novo_pagamento)

    fidelidade_atualizada = False
    for comanda in comandas_quitadas:
        fidelidade_atualizada = (
            _registrar_fidelidade_quitacao(db, comanda, cliente_pagamento)
            or fidelidade_atualizada
        )

    try:
        db.flush()
        mesa_liberada = db.query(Comanda).filter(
            Comanda.restaurante_id == rest_id,
            Comanda.mesa_id == mesa_id,
            Comanda.tipo == "Consumo no Local",
            Comanda.fechada == False,
        ).first() is None
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.query(Pagamento).filter(
            Pagamento.restaurante_id == rest_id,
            Pagamento.idempotency_key == pag_in.idempotency_key,
        ).first()
        if existing:
            if (
                _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
                or existing.metodo != pag_in.metodo
                or not _same_item_scope(existing, pag_in.item_ids)
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A chave idempotente já foi usada em outro pagamento.",
                )
            return existing
        logger.exception("Falha de integridade ao processar pagamento da mesa")
        raise HTTPException(
            status_code=500,
            detail="Erro interno ao processar pagamento.",
        )

    db.refresh(novo_pagamento)

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "tables_updated",
            "detail": {
                "type": "pagamento_mesa_registrado",
                "mesa_id": mesa_id,
                "metodo": pag_in.metodo,
                "valor": float(valor_aplicado),
                "status": "aprovado",
                "operador_id": current_user.id,
                "operador_nome": current_user.nome,
            },
        },
        rest_id,
    )
    if mesa_liberada:
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "MESA_ATUALIZADA",
                "data": {
                    "mesa_id": mesa_id,
                    "status": "livre",
                    "comanda_id": None,
                },
            },
            rest_id,
        )
    if cliente_pagamento is not None or fidelidade_atualizada:
        background_tasks.add_task(
            manager.broadcast,
            {"event": "customers_updated"},
            rest_id,
        )
    return novo_pagamento


@router.post("/comandas/{comanda_id}/pagar", response_model=PagamentoResponse, status_code=status.HTTP_201_CREATED)
def registrar_pagamento_comanda(
    comanda_id: str,
    pag_in: PagamentoRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Registra o recebimento financeiro parcial ou total de uma comanda."""
    rest_id = require_tenant_id()
    if pag_in.origem == "smartpos":
        ensure_permission(current_user, "smartpos:receber")
        if not has_capability(db, rest_id, "smartpos"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="SmartPOS não habilitado para este restaurante.",
            )
    elif not (
        (current_user.role or "").lower().strip() == "garcom"
        and pag_in.metodo == "dinheiro"
    ):
        check_caixa_permission(current_user)
    # Idempotency Check
    existing = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.idempotency_key == pag_in.idempotency_key
    ).first()
    if existing:
        if (
            existing.comanda_id != comanda_id
            or _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
            or existing.metodo != pag_in.metodo
            or not _same_item_scope(existing, pag_in.item_ids)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada em outro pagamento.",
            )
        return existing

    # 1. Check if there is an active shift FOR THIS TENANT
    turno = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == rest_id,
        CaixaTurno.status == "aberto"
    ).with_for_update().first()
    if not turno:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O caixa precisa estar aberto para processar pagamentos de comandas."
        )
        
    # 2. Check if comanda exists
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == comanda_id,
    ).with_for_update().first()
    if not comanda:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Comanda não encontrada"
        )

    # Releia a chave depois do lock da comanda. Isso transforma retries
    # simultâneos da mesma tentativa no mesmo Pagamento, em vez de tratá-los
    # como uma seleção stale criada pelo commit concorrente.
    existing = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.idempotency_key == pag_in.idempotency_key,
    ).first()
    if existing:
        if (
            existing.comanda_id != comanda_id
            or _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
            or existing.metodo != pag_in.metodo
            or not _same_item_scope(existing, pag_in.item_ids)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada em outro pagamento.",
            )
        return existing

    cliente_pagamento = _resolver_cliente_pagamento(
        db,
        restaurante_id=rest_id,
        cliente_id=pag_in.cliente_id,
        telefone=pag_in.cpf_cliente,
        nome=pag_in.nome_cliente,
    )
    if cliente_pagamento is None and comanda.cliente_id:
        cliente_pagamento = buscar_cliente_por_id(
            db,
            restaurante_id=rest_id,
            cliente_id=comanda.cliente_id,
            bloquear=True,
        )
    if (
        cliente_pagamento is not None
        and comanda.cliente_id is not None
        and comanda.cliente_id != cliente_pagamento.id
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A comanda já está vinculada a outro cliente.",
        )
    if cliente_pagamento is not None:
        comanda.cliente_id = cliente_pagamento.id
        
    if comanda.fechada:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Comanda já está fechada e liquidada."
        )

    # Validate payment method before interpreting the financial scope.
    if pag_in.metodo not in _METODOS_PAGAMENTO:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Método de pagamento inválido. Use 'dinheiro', 'pix', 'cartao_debito' ou 'cartao_credito'."
        )

    ids_solicitados = _normalized_item_ids(pag_in.item_ids)
    itens_selecionados = _lock_exact_payment_items(
        db,
        restaurante_id=rest_id,
        comanda_ids=[comanda_id],
        item_ids=ids_solicitados,
        require_ready=False,
    )
    valor_solicitado = _valor_monetario(pag_in.valor)
    if itens_selecionados:
        total_selecionado = _valor_monetario(sum(
            (_valor_monetario(item.preco_unit) for item in itens_selecionados),
            Decimal("0.00"),
        ))
        if valor_solicitado != total_selecionado:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="O valor deve corresponder exatamente aos itens selecionados.",
            )

    saldo_aberto = open_balance(comanda)
    if valor_solicitado > saldo_aberto:
        if itens_selecionados:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_ITEM_SELECTION_CHANGED_DETAIL,
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "O pagamento excede o saldo aberto da comanda. "
                f"Saldo atual: R$ {saldo_aberto:.2f}."
            ),
        )

    # Determine if payment should be pending confirmation (Garçom + Dinheiro).
    # A seleção permanece persistida no Pagamento para ser revalidada no Caixa.
    is_pending = (
        current_user.role == "garcom"
        and pag_in.metodo == "dinheiro"
        and pag_in.origem != "smartpos"
    )
    pag_status = "pendente" if is_pending else "aprovado"

    if not is_pending:
        for item in itens_selecionados:
            item.pago = True

    # Create the Pagamento transaction
    novo_pagamento = Pagamento(
        id=f"p-{uuid.uuid4().hex[:8]}",
        restaurante_id=rest_id,
        comanda_id=comanda_id,
        turno_id=turno.id,
        valor=pag_in.valor,
        metodo=pag_in.metodo,
        status=pag_status,
        idempotency_key=pag_in.idempotency_key,
        item_ids=ids_solicitados or None,
        cliente_id=cliente_pagamento.id if cliente_pagamento else None,
        cpf_cliente=(
            cliente_pagamento.telefone if cliente_pagamento else pag_in.cpf_cliente
        ),
        nome_cliente=(
            cliente_pagamento.nome if cliente_pagamento else pag_in.nome_cliente
        ),
        criado_em=datetime.datetime.now(datetime.timezone.utc)
    )
    db.add(novo_pagamento)
    
    if not is_pending:
        # Increment the comanda's general paid value
        comanda.valor_pago = float(_valor_monetario(
            _valor_monetario(comanda.valor_pago) + _valor_monetario(pag_in.valor)
        ))
        
        # Quitação financeira e conclusão operacional são dimensões separadas.
        # Um delivery/retirada pago continua visível até a ação explícita de
        # concluir o fulfillment. Comandas tradicionais mantêm o fechamento
        # automático após quitação.
        quitada, fechada_agora = _apply_fully_paid_state(comanda)
        if fechada_agora and comanda.mesa_id and comanda.tipo == "Consumo no Local":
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

        if quitada:
            _registrar_fidelidade_quitacao(db, comanda, cliente_pagamento)
                    
    try:
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        existing = db.query(Pagamento).filter(
            Pagamento.restaurante_id == rest_id,
            Pagamento.idempotency_key == pag_in.idempotency_key
        ).first()
        if existing:
            if (
                existing.comanda_id != comanda_id
                or _valor_monetario(existing.valor) != _valor_monetario(pag_in.valor)
                or existing.metodo != pag_in.metodo
                or not _same_item_scope(existing, pag_in.item_ids)
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A chave idempotente já foi usada em outro pagamento.",
                )
            return existing
        logger.exception("Falha de integridade ao processar pagamento idempotente")
        raise HTTPException(
            status_code=500,
            detail="Erro interno ao processar pagamento."
        )
    except Exception:
        db.rollback()
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte."
        )
    db.refresh(novo_pagamento)
    db.refresh(comanda)
    
    # Trigger WebSocket sync update
    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "tables_updated",
            "detail": {
                "type": "pagamento_registrado",
                "comanda_id": comanda_id,
                "metodo": pag_in.metodo,
                "valor": pag_in.valor,
                "status": pag_status,
                "garcom_nome": current_user.nome,
                "mesa_id": comanda.mesa_id
            }
        },
        rest_id,
    )
    if cliente_pagamento is not None:
        background_tasks.add_task(
            manager.broadcast,
            {"event": "customers_updated"},
            rest_id,
        )
    return novo_pagamento


@router.get("/pagamentos/pendentes", response_model=List[PagamentoResponse])
def listar_pagamentos_pendentes(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Lista todos os pagamentos em dinheiro pendentes de aprovação pelo caixa."""
    check_caixa_permission(current_user)
    return db.query(Pagamento).filter(
        Pagamento.restaurante_id == current_user.restaurante_id,
        Pagamento.status == "pendente"
    ).all()


@router.post("/pagamentos/{pagamento_id}/aprovar", response_model=PagamentoResponse)
def aprovar_pagamento(
    pagamento_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Aprova um pagamento pendente em dinheiro, debitando os valores e liquidando a comanda."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()
    pagamento_ref = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.id == pagamento_id,
    ).first()
    if not pagamento_ref:
        raise HTTPException(status_code=404, detail="Pagamento não encontrado")

    turno = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == rest_id,
        CaixaTurno.id == pagamento_ref.turno_id,
    ).with_for_update().first()
    if turno is None or turno.status != "aberto":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este pagamento pertence a um turno já encerrado e não pode mais ser aprovado.",
        )

    pagamento = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.id == pagamento_id,
    ).with_for_update().first()
    if not pagamento:
        raise HTTPException(status_code=404, detail="Pagamento não encontrado")
    if pagamento.status != "pendente":
        raise HTTPException(status_code=400, detail="Pagamento já processado")

    # Pagamentos pendentes diferentes da mesma comanda também precisam
    # disputar o mesmo lock. Assim somente um fluxo recalcula e baixa o saldo
    # por vez, mesmo quando aprovação e pagamento imediato chegam juntos.
    comanda = db.query(Comanda).filter(
        Comanda.restaurante_id == rest_id,
        Comanda.id == pagamento.comanda_id,
    ).with_for_update().first()
    if comanda is None:
        raise HTTPException(status_code=409, detail="Comanda do pagamento não encontrada.")
    itens_selecionados = _lock_exact_payment_items(
        db,
        restaurante_id=rest_id,
        comanda_ids=[comanda.id],
        item_ids=pagamento.item_ids,
        require_ready=False,
    )
    if itens_selecionados:
        total_selecionado = _valor_monetario(sum(
            (_valor_monetario(item.preco_unit) for item in itens_selecionados),
            Decimal("0.00"),
        ))
        if _valor_monetario(pagamento.valor) != total_selecionado:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_ITEM_SELECTION_CHANGED_DETAIL,
            )

    saldo_aberto = open_balance(comanda)
    if comanda.fechada or _valor_monetario(pagamento.valor) > saldo_aberto:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                _ITEM_SELECTION_CHANGED_DETAIL
                if itens_selecionados
                else (
                    "A comanda já foi liquidada ou não possui saldo suficiente "
                    "para aprovar este pagamento pendente."
                )
            ),
        )

    pagamento.status = "aprovado"
    comanda.valor_pago = float(_valor_monetario(
        _valor_monetario(comanda.valor_pago) + _valor_monetario(pagamento.valor)
    ))
    for item in itens_selecionados:
        item.pago = True

    # Aprovar dinheiro pendente também respeita a separação entre pagamento
    # e conclusão operacional.
    quitada, fechada_agora = _apply_fully_paid_state(comanda)
    if fechada_agora and comanda.mesa_id and comanda.tipo == "Consumo no Local":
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

    if quitada:
        cliente_pagamento = None
        if pagamento.cliente_id:
            cliente_pagamento = buscar_cliente_por_id(
                db,
                restaurante_id=rest_id,
                cliente_id=pagamento.cliente_id,
                bloquear=True,
            )
        _registrar_fidelidade_quitacao(db, comanda, cliente_pagamento)

    db.commit()
    db.refresh(pagamento)
    db.refresh(comanda)
    
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    if pagamento.cliente_id:
        background_tasks.add_task(
            manager.broadcast,
            {"event": "customers_updated"},
            rest_id,
        )
    return pagamento


@router.post("/pagamentos/{pagamento_id}/recusar", response_model=PagamentoResponse)
def recusar_pagamento(
    pagamento_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_garcom_optional)
):
    """Rejeita e cancela um pagamento pendente em dinheiro."""
    check_caixa_permission(current_user)
    rest_id = require_tenant_id()
    pagamento = db.query(Pagamento).filter(
        Pagamento.restaurante_id == rest_id,
        Pagamento.id == pagamento_id,
    ).with_for_update().first()
    if not pagamento:
        raise HTTPException(status_code=404, detail="Pagamento não encontrado")
    if pagamento.status != "pendente":
        raise HTTPException(status_code=400, detail="Pagamento já processado")
        
    pagamento.status = "cancelado"
    db.commit()
    db.refresh(pagamento)
    
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    return pagamento


from ..models import ConfiguracaoRestaurante
from ..schemas import ConfiguracaoRestauranteResponse, ConfiguracaoRestauranteUpdate, DeliveryOriginUpdate
from sqlalchemy.orm import joinedload


def _serializar_configuracoes(db: Session, config: ConfiguracaoRestaurante) -> dict:
    from ..restaurant_profile_models import RestauranteOperationProfile

    payload = ConfiguracaoRestauranteResponse.model_validate(config).model_dump()
    profile = db.query(RestauranteOperationProfile).filter(
        RestauranteOperationProfile.restaurante_id == config.restaurante_id
    ).one_or_none()
    payload["operation_profile"] = profile.profile_key if profile else "generic"
    payload["delivery_origin_configured"] = bool(
        config.restaurante
        and config.restaurante.latitude is not None
        and config.restaurante.longitude is not None
    )
    payload["plano_efetivo"] = get_effective_subscription_plan(
        config.restaurante_id,
        config.plano,
    )
    payload["plano_modo_teste"] = is_test_premium_restaurant(
        config.restaurante_id
    )
    payload["entitlements"] = resolve_plan_entitlements(
        db,
        config.restaurante_id,
        stored_plan=config.plano,
    )
    return payload

@router.get("/configuracoes", response_model=ConfiguracaoRestauranteResponse)
def obter_configuracoes(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user)
):
    """Retorna, sem efeitos colaterais, as configurações do tenant autenticado."""
    config = (
        db.query(ConfiguracaoRestaurante)
        .options(joinedload(ConfiguracaoRestaurante.restaurante))
        .filter(ConfiguracaoRestaurante.restaurante_id == current_user.restaurante_id)
        .first()
    )
    if not config:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Configurações do restaurante ainda não foram provisionadas.",
        )
    payload = _serializar_configuracoes(db, config)
    role = (current_user.cargo or current_user.role or "").strip().lower()
    if role in {"admin", "gerente"} and not getattr(current_user, "is_support_mode", False):
        from ..services.restaurant_provisioning import is_provisional_preparation
        payload["cardapio_teste_disponivel"] = is_provisional_preparation(
            db, current_user.restaurante_id, allow_qa=False,
        )
    return payload


class PresentialModeUpdate(BaseModel):
    enabled: bool
    expected_order_types: list[Literal["consumo_local", "retirada", "delivery"]] | None
    model_config = ConfigDict(extra="forbid")


@router.put("/configuracoes/atendimento-presencial")
def atualizar_atendimento_presencial(
    payload: PresentialModeUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Altera o modelo presencial, sem ativar trial, salão online ou apagar mesas."""
    from ..services.operational_modes import ALLOWED_ORDER_TYPES, explicit_order_types, set_global_order_types
    role = str(current_user.role or current_user.cargo or "").strip().lower()
    if role not in {"admin", "gerente"} or getattr(current_user, "is_support_mode", False):
        raise HTTPException(403, "Somente administradores e gerentes podem alterar o modelo operacional.")
    rid = require_tenant_id()
    db.query(Restaurante.id).filter(Restaurante.id == rid).with_for_update().one()
    config = db.query(ConfiguracaoRestaurante).filter(
        ConfiguracaoRestaurante.restaurante_id == rid,
    ).with_for_update(of=ConfiguracaoRestaurante).one_or_none()
    if config is None:
        raise HTTPException(409, "Configurações do restaurante ainda não foram provisionadas.")
    before = explicit_order_types(config)
    expected = payload.expected_order_types
    if (before is None) != (expected is None) or (before is not None and set(before) != set(expected or [])):
        raise HTTPException(409, "O modelo operacional mudou. Atualize e tente novamente.")
    resolved = list(ALLOWED_ORDER_TYPES) if before is None else list(before)
    if payload.enabled == ("consumo_local" in resolved):
        return {"tipos_pedido_ativos": before}
    after = [*resolved, "consumo_local"] if payload.enabled else [item for item in resolved if item != "consumo_local"]
    if not after:
        raise HTTPException(409, "Habilite retirada ou entrega antes de desativar o atendimento presencial.")
    online_before = config.tipos_pedido_online_ativos
    set_global_order_types(config, after)
    db.add(ActivityLog(
        restaurante_id=rid, garcom_id=current_user.id, action="PRESENTIAL_MODE_UPDATE",
        details=json.dumps({"before": before, "after": after,
            "online_before": online_before, "online_after": config.tipos_pedido_online_ativos}, ensure_ascii=False),
    ))
    db.commit()
    background_tasks.add_task(manager.broadcast, {"event": "config_updated", "source": "operation_model"}, rid)
    return {"tipos_pedido_ativos": after}


@router.get("/configuracoes/delivery-suggestion")
def obter_sugestao_taxa_entrega(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Sugere valores sem sobrescrever a decisão manual do restaurante."""
    del current_user
    return suggest_delivery_fee(db, require_tenant_id())


@router.put("/configuracoes/delivery-origin")
def atualizar_origem_entrega(
    origin: DeliveryOriginUpdate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Salva o ponto de origem usado no cálculo local de distância do delivery."""
    restaurante = (
        db.query(Restaurante)
        .filter(Restaurante.id == current_user.restaurante_id)
        .first()
    )
    if restaurante is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado.",
        )
    restaurante.latitude = origin.latitude
    restaurante.longitude = origin.longitude
    db.commit()
    return {"configured": True}


@router.put("/configuracoes", response_model=ConfiguracaoRestauranteResponse)
def atualizar_configuracoes(
    config_in: ConfiguracaoRestauranteUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar"))
):
    if config_in.tipo_taxa_entrega is not None and config_in.tipo_taxa_entrega not in {"fixa", "bairro", "distancia"}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Use taxa fixa, taxa por bairro ou cobrança automática por distância.",
        )
    try:
        normalized_fixed_fee = (
            validate_delivery_fee(config_in.taxa_entrega_fixa)
            if config_in.taxa_entrega_fixa is not None else None
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc

    config = db.query(ConfiguracaoRestaurante).options(joinedload(ConfiguracaoRestaurante.restaurante)).filter(
        ConfiguracaoRestaurante.restaurante_id == current_user.restaurante_id
    ).first()
    if not config:
        config = ConfiguracaoRestaurante(
            restaurante_id=current_user.restaurante_id
        )
        db.add(config)
        db.commit()
        db.refresh(config)

    effective_fee_mode = config_in.tipo_taxa_entrega or config.tipo_taxa_entrega
    normalized_neighborhoods = None
    normalized_distance_config = None
    if effective_fee_mode == "bairro":
        try:
            # Clientes sem suporte a cidade/UF não podem apagar silenciosamente
            # vínculos de cobertura já gravados. Uma remoção explícita é permitida.
            incoming = config_in.tabela_taxas_bairros
            if (
                incoming and any(isinstance(row, dict) and row.get("cidade") for row in (config.tabela_taxas_bairros or []))
                and any(isinstance(row, dict) and "cidade" not in row and "uf" not in row for row in incoming)
            ):
                raise ValueError("Confira a cidade e a UF de cada bairro antes de salvar a entrega.")
            normalized_neighborhoods = normalize_neighborhood_fee_table(
                config_in.tabela_taxas_bairros
                if config_in.tabela_taxas_bairros is not None
                else (config.tabela_taxas_bairros or []),
                existing_table=incoming is None or incoming == config.tabela_taxas_bairros,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc
    if effective_fee_mode == "distancia":
        try:
            normalized_distance_config = normalize_distance_fee_config(
                config_in.tabela_taxas_km
                if config_in.tabela_taxas_km is not None
                else (config.tabela_taxas_km or [])
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

    if config_in.nicho is not None:
        config.nicho = config_in.nicho
    if config_in.mapa_mesas_ativo is not None:
        config.mapa_mesas_ativo = config_in.mapa_mesas_ativo
    if config_in.delivery_ativo is not None:
        config.delivery_ativo = config_in.delivery_ativo
    if config_in.pedido_minimo is not None:
        config.pedido_minimo = config_in.pedido_minimo
    if config_in.pedido_minimo_retirada is not None:
        config.pedido_minimo_retirada = config_in.pedido_minimo_retirada
    if config_in.frete_gratis_valor is not None:
        config.frete_gratis_valor = config_in.frete_gratis_valor
    if config_in.tipo_taxa_entrega is not None:
        config.tipo_taxa_entrega = config_in.tipo_taxa_entrega
    if config_in.taxa_entrega_fixa is not None:
        config.taxa_entrega_fixa = float(normalized_fixed_fee)
    if config_in.tabela_taxas_bairros is not None:
        config.tabela_taxas_bairros = list(
            normalized_neighborhoods or config_in.tabela_taxas_bairros
        )
    if config_in.tabela_taxas_km is not None:
        config.tabela_taxas_km = (
            [normalized_distance_config]
            if normalized_distance_config is not None
            else config_in.tabela_taxas_km
        )

    if config_in.taxa_servico_ativa is not None:
        config.taxa_servico_ativa = config_in.taxa_servico_ativa
    if config_in.taxa_servico_padrao is not None:
        config.taxa_servico_padrao = config_in.taxa_servico_padrao
    if config_in.unificar_vias_delivery is not None:
        config.unificar_vias_delivery = config_in.unificar_vias_delivery
    if config_in.impressao_nome_restaurante is not None:
        config.impressao_nome_restaurante = (
            config_in.impressao_nome_restaurante.strip() or None
        )
    if config_in.impressao_nome_posicao is not None:
        config.impressao_nome_posicao = config_in.impressao_nome_posicao
    if config_in.impressao_mensagem_rodape is not None:
        config.impressao_mensagem_rodape = (
            config_in.impressao_mensagem_rodape.strip() or None
        )
    if config_in.impressao_mostrar_descricao is not None:
        config.impressao_mostrar_descricao = (
            config_in.impressao_mostrar_descricao
        )
    if config_in.modo_exclusivo_salao is not None:
        config.modo_exclusivo_salao = config_in.modo_exclusivo_salao
    if config_in.perm_garcom_delivery is not None:
        config.perm_garcom_delivery = config_in.perm_garcom_delivery
    if config_in.perm_garcom_editar is not None:
        config.perm_garcom_editar = config_in.perm_garcom_editar
    if config_in.perm_garcom_taxas is not None:
        config.perm_garcom_taxas = config_in.perm_garcom_taxas
    if config_in.perm_garcom_cancelar is not None:
        config.perm_garcom_cancelar = config_in.perm_garcom_cancelar
    if config_in.perm_garcom_status is not None:
        config.perm_garcom_status = config_in.perm_garcom_status
    if config_in.perm_garcom_abrir_vazia is not None:
        config.perm_garcom_abrir_vazia = config_in.perm_garcom_abrir_vazia
    if config_in.perm_garcom_print is not None:
        config.perm_garcom_print = config_in.perm_garcom_print
    if config_in.perm_garcom_fechar is not None:
        config.perm_garcom_fechar = config_in.perm_garcom_fechar
    if config_in.perm_garcom_desconto is not None:
        config.perm_garcom_desconto = config_in.perm_garcom_desconto
    if config_in.perm_garcom_acrescimo is not None:
        config.perm_garcom_acrescimo = config_in.perm_garcom_acrescimo
    if config_in.perm_garcom_pessoas is not None:
        config.perm_garcom_pessoas = config_in.perm_garcom_pessoas
    if config_in.perm_garcom_transferir_mesa is not None:
        config.perm_garcom_transferir_mesa = config_in.perm_garcom_transferir_mesa
    if config_in.perm_garcom_transferir_item is not None:
        config.perm_garcom_transferir_item = config_in.perm_garcom_transferir_item
    if config_in.perm_garcom_chamar is not None:
        config.perm_garcom_chamar = config_in.perm_garcom_chamar
    if config_in.perm_garcom_ociosas is not None:
        config.perm_garcom_ociosas = config_in.perm_garcom_ociosas
        
    db.commit()
    db.refresh(config)
    rest_id = require_tenant_id()
    background_tasks.add_task(manager.broadcast, {"event": "tables_updated"}, rest_id)
    background_tasks.add_task(manager.broadcast, {"event": "config_updated"}, rest_id)
    return _serializar_configuracoes(db, config)


# ----------------- CONFIGURAÇÕES WHITELABEL DO RESTAURANTE -----------------
from ..models import Restaurante
from ..schemas import RestauranteConfigResponse, RestauranteConfigUpdate

@router.get("/restaurante/config", response_model=RestauranteConfigResponse)
@router.get("/config-cardapio/{tenant_id}", response_model=RestauranteConfigResponse)
def obter_configuracao_restaurante(
    tenant_id: Optional[Union[int, str]] = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Obtém as configurações whitelabel de personalização do restaurante ativo."""
    rest_id = require_tenant_id()
    restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()

    if not restaurante:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado."
        )

    # Mantém compatibilidade com URLs antigas, mas o parâmetro nunca escolhe
    # o tenant. Ele só pode confirmar o restaurante autenticado no JWT.
    if tenant_id is not None and str(tenant_id) not in {
        str(restaurante.id),
        str(restaurante.slug),
    }:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado.",
        )
        
    return restaurante


@router.put("/restaurante/config", response_model=RestauranteConfigResponse)
@router.post("/restaurante/config", response_model=RestauranteConfigResponse)
@router.put("/config-cardapio", response_model=RestauranteConfigResponse)
@router.post("/config-cardapio", response_model=RestauranteConfigResponse)
@router.put("/config-cardapio/{tenant_id}", response_model=RestauranteConfigResponse)
@router.post("/config-cardapio/{tenant_id}", response_model=RestauranteConfigResponse)
def atualizar_configuracao_restaurante(
    config_in: RestauranteConfigUpdate,
    background_tasks: BackgroundTasks,
    tenant_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar"))
):
    """Atualiza e persiste as configurações whitelabel de personalização do restaurante ativo."""
    rest_id = require_tenant_id()

    # O restaurante é sempre o do JWT. Um ID divergente recebe 404 para não
    # revelar se o recurso de outro tenant existe.
    if tenant_id is not None and tenant_id != rest_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado.",
        )
    
    restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
    if not restaurante:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado."
        )
        
    apply_restaurant_profile_update(restaurante, config_in)
        
    db.commit()
    db.refresh(restaurante)
    
    restaurante_data = {
        "id": restaurante.id,
        "nome": restaurante.nome,
        "slug": restaurante.slug,
        "logo_url": restaurante.logo_url,
        "banner_url": restaurante.banner_url,
        "subtitulo": restaurante.subtitulo,
        "sobre_nos": restaurante.sobre_nos,
        "endereco": restaurante.endereco,
        "google_maps_url": restaurante.google_maps_url,
        "latitude": restaurante.latitude,
        "longitude": restaurante.longitude,
        "status_override": restaurante.status_override,
        "socials": restaurante.socials,
        "horarios_funcionamento": restaurante.horarios_funcionamento,
        "formas_pagamento_aceitas": restaurante.formas_pagamento_aceitas,
        "cor_primaria": restaurante.cor_primaria,
        "cor_fundo": restaurante.cor_fundo
    }
    
    background_tasks.add_task(
        manager.broadcast,
        {"event": "config_updated", "data": restaurante_data},
        rest_id
    )
    
    return restaurante




# Canonical financial handlers; aliases share a function, never a second route owner.
from .financial_cash_routes import (
    obter_pagamento_estornavel, listar_estornos_pagamento, estornar_pagamento,
    obter_reconciliacao_turno, fechar_turno_reconciliado,
)
from .financial_refund_listing import listar_pagamentos_estornaveis_paginado

router.add_api_route("/pagamentos/estornaveis", listar_pagamentos_estornaveis_paginado, methods=["GET"])
router.add_api_route("/pagamentos/{pagamento_id}/estornavel", obter_pagamento_estornavel, methods=["GET"])
router.add_api_route("/pagamentos/{pagamento_id}/estornos", listar_estornos_pagamento, methods=["GET"])
router.add_api_route("/pagamentos/{pagamento_id}/estornar", estornar_pagamento, methods=["POST"], status_code=201)
router.add_api_route("/turno-atual/reconciliacao", obter_reconciliacao_turno, methods=["GET"])
router.add_api_route("/fechamento", fechar_turno_reconciliado, methods=["POST"])
router.add_api_route("/turno/fechar", fechar_turno_reconciliado, methods=["POST"], name="fechar_turno_reconciliado_alias")
