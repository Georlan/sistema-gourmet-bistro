"""Bounded, read-only history of the authenticated waiter's own table launches."""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload

from ..database import get_db, require_tenant_id
from ..domain.orders.types import read_order_display_number
from ..models import CaixaTurno, Comanda, Item, Lancamento, Mesa, Usuario
from ..operational_models import AtendimentoMesa, LancamentoIdentidade
from ..security import get_current_user
from ..services.order_item_composition import load_item_modifiers
from ..timezone_utils import OPERATIONAL_TIMEZONE, get_operational_now, operational_day_bounds_utc, to_database_utc, to_operational_local_time, to_utc

router = APIRouter(prefix='/garcom/historico', tags=['Garçom'])


def _query(db, tenant_id, user_id):
    return db.query(Lancamento, Comanda, Mesa.nome, LancamentoIdentidade.sequencia, AtendimentoMesa.numero_conta).join(
        Comanda, and_(Comanda.id == Lancamento.comanda_id, Comanda.restaurante_id == tenant_id)
    ).outerjoin(Mesa, and_(Mesa.id == Comanda.mesa_id, Mesa.restaurante_id == tenant_id)).outerjoin(
        LancamentoIdentidade, and_(LancamentoIdentidade.lancamento_id == Lancamento.id, LancamentoIdentidade.restaurante_id == tenant_id)
    ).outerjoin(AtendimentoMesa, and_(AtendimentoMesa.id == LancamentoIdentidade.atendimento_id, AtendimentoMesa.restaurante_id == tenant_id)).filter(
        Lancamento.restaurante_id == tenant_id, Lancamento.garcom_id == user_id, Comanda.mesa_id.isnot(None)
    )


def _summary(row, count):
    launch, check, table_name, sequence, account_number = row
    return {
        'id': launch.id,
        'pedido': read_order_display_number(check.tipo, check.mesa_id, check.numero_pedido, account_number, sequence),
        'mesa_id': check.mesa_id,
        'mesa_nome': table_name or f'Mesa {check.mesa_id}',
        'horario': to_utc(launch.timestamp).isoformat(),
        'itens_count': count,
    }


@router.get('')
def list_own_history(
    dia: str | None = None,
    antes: str | None = Query(default=None, max_length=128),
    limite: int = Query(default=20, ge=1, le=30),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
    periodo: Literal['turno'] | None = None,
    turno_id: int | None = None,
):
    tenant_id = require_tenant_id()
    now = get_operational_now()
    if (dia is not None and periodo == 'turno') or (turno_id is not None and periodo != 'turno'):
        raise HTTPException(status_code=422, detail='Escolha um turno ou uma data.')

    turno = None
    if periodo == 'turno':
        shifts = db.query(CaixaTurno).filter(
            CaixaTurno.restaurante_id == tenant_id,
            CaixaTurno.aberto_em.isnot(None),
        )
        if turno_id is None:
            turno = shifts.filter(CaixaTurno.status == 'aberto').order_by(
                CaixaTurno.aberto_em.desc(), CaixaTurno.id.desc(),
            ).first()
        else:
            turno = shifts.filter(CaixaTurno.id == turno_id).first()
            if turno is None:
                raise HTTPException(status_code=422, detail='Turno inválido para este histórico.')

    if turno is not None:
        day = to_operational_local_time(turno.aberto_em).date()
        start, end = turno.aberto_em, turno.fechado_em or now
    else:
        try:
            day = datetime.strptime(dia, '%Y-%m-%d').date() if dia else now.date()
        except ValueError:
            raise HTTPException(status_code=422, detail='Data inválida.')
        start, end = operational_day_bounds_utc(day)

    query = _query(db, tenant_id, current_user.id).filter(
        Lancamento.timestamp >= to_database_utc(start),
        Lancamento.timestamp < to_database_utc(end),
    )
    if antes:
        cursor = query.filter(Lancamento.id == antes).first()
        if cursor is None:
            raise HTTPException(status_code=422, detail='Página inválida para este histórico.')
        query = query.filter(or_(Lancamento.timestamp < cursor[0].timestamp, and_(Lancamento.timestamp == cursor[0].timestamp, Lancamento.id < antes)))
    rows = query.order_by(Lancamento.timestamp.desc(), Lancamento.id.desc()).limit(limite + 1).all()
    page = rows[:limite]
    ids = [row[0].id for row in page]
    counts = dict(db.query(Item.lancamento_id, func.count(Item.id)).filter(
        Item.restaurante_id == tenant_id, Item.lancamento_id.in_(ids)
    ).group_by(Item.lancamento_id).all()) if ids else {}
    return {
        'dia': day.isoformat(),
        'hoje': now.date().isoformat(),
        'fuso': OPERATIONAL_TIMEZONE.key,
        'turno_id': turno.id if turno is not None else None,
        'items': [_summary(row, counts.get(row[0].id, 0)) for row in page],
        'next_cursor': page[-1][0].id if len(rows) > limite else None,
    }


@router.get('/{launch_id}')
def own_history_detail(launch_id: str, db: Session = Depends(get_db), current_user: Usuario = Depends(get_current_user)):
    tenant_id = require_tenant_id()
    row = _query(db, tenant_id, current_user.id).filter(Lancamento.id == launch_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail='Pedido não encontrado no seu histórico.')
    items = db.query(Item).options(joinedload(Item.produto)).filter(
        Item.restaurante_id == tenant_id, Item.lancamento_id == launch_id
    ).order_by(Item.id).all()
    modifiers = load_item_modifiers(db, tenant_id, [item.id for item in items]) if items else {}
    return {**_summary(row, len(items)), 'itens': [{
        'id': item.id, 'nome': item.produto.nome if item.produto else 'Produto removido',
        'preco': float(item.preco_unit), 'cliente': item.cliente_nome, 'observacao': item.observacao,
        'status': item.status, 'modificadores': [{'nome': modifier.nome, 'preco': float(modifier.preco)} for modifier in modifiers.get(str(item.id), [])],
    } for item in items]}
