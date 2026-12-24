"""Supplement an existing snapshot without rereading its interval or exposing identities."""
from __future__ import annotations

import datetime
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from itertools import groupby
from typing import TYPE_CHECKING, Iterator

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from ..financial_models import PagamentoAlocacao, PagamentoEstorno
from ..models import CaixaTurno, Comanda, Pagamento
from ..operational_models import AtendimentoComanda
from ..timezone_utils import operational_day_bounds_utc, to_database_utc, to_operational_local_time
from .financeiro import money

if TYPE_CHECKING:
    from .financial_read import FinancialPeriod, FinancialSnapshot


def payment_events(db: Session, restaurante_id: int, predicate) -> Iterator[tuple[datetime.datetime, Decimal, set[str]]]:
    """Same sale keys as count_period_sales, streaming one approved payment at a time."""
    effective_cmd = func.coalesce(PagamentoAlocacao.comanda_id, Pagamento.comanda_id)
    rows = (
        db.query(
            Pagamento.id,
            Pagamento.comanda_id,
            Pagamento.valor,
            PagamentoAlocacao.comanda_id,
            PagamentoAlocacao.atendimento_id,
            PagamentoAlocacao.valor,
            AtendimentoComanda.atendimento_id,
            Pagamento.criado_em,
        )
        .select_from(Pagamento)
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .outerjoin(
            PagamentoAlocacao,
            (PagamentoAlocacao.pagamento_id == Pagamento.id)
            & (PagamentoAlocacao.restaurante_id == Pagamento.restaurante_id),
        )
        .outerjoin(
            AtendimentoComanda,
            (AtendimentoComanda.comanda_id == effective_cmd)
            & (AtendimentoComanda.restaurante_id == Pagamento.restaurante_id),
        )
        .filter(
            Pagamento.restaurante_id == restaurante_id,
            Pagamento.status == "aprovado",
            predicate,
            or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False)),
        )
        .order_by(Pagamento.id, PagamentoAlocacao.id)
        .yield_per(1000)
    )
    for pid, group in groupby(rows, key=lambda row: row[0]):
        allocations = list(group)
        _, command, value, alloc_cmd, _, _, fallback, stamp = allocations[0]
        total = money(value)
        if alloc_cmd is None:
            yield stamp, total, {f"atendimento:{fallback}" if fallback else f"comanda:{command}"}
            continue
        allocated = Decimal("0.00")
        keys = set()
        for _, _, _, cmd, att, amount, fallback_att, _ in allocations:
            part = money(amount)
            if part > 0:
                att_id = att or fallback_att
                keys.add(f"atendimento:{att_id}" if att_id else f"comanda:{cmd}")
                allocated += part
        if allocated > total:
            keys.clear()
        if allocated != total:
            keys.add(f"unattributed:{pid}")
        yield stamp, total, keys


@dataclass
class Activity:
    history: list[dict] = field(default_factory=list)
    month_net: Decimal = Decimal("0.00")
    month_count: int = 0
    previous_net: Decimal = Decimal("0.00")
    previous_gross: Decimal = Decimal("0.00")
    previous_count: int = 0
    pacing: dict = field(default_factory=dict)


def read_activity(db: Session, tenant: int, now: datetime.datetime, snapshot: FinancialSnapshot,
                  previous: FinancialPeriod, *, include_pacing: bool = False) -> Activity:
    """Cover [today - 56, now) + the requested comparison, excluding the main snapshot.

    Additional reads: paid events with their allocations, refunds, and turn openings.
    A missing turn is never evidence of closure. A refund alone is not an opening.
    """
    today = now.date()
    first = today - datetime.timedelta(weeks=8)
    month = today.replace(day=1)
    start = to_database_utc(operational_day_bounds_utc(first)[0])
    stop = to_database_utc(now)
    midnight = to_database_utc(operational_day_bounds_utc(today)[0])
    openings = {
        to_operational_local_time(stamp).date()
        for stamp, in db.query(CaixaTurno.aberto_em).filter(
            CaixaTurno.restaurante_id == tenant,
            CaixaTurno.aberto_em >= start, CaixaTurno.aberto_em < midnight,
        )
    }
    result = Activity()
    active = set(openings)
    nets = defaultdict(Decimal)
    keys = defaultdict(set)
    monthly_keys = set()
    prior_keys = set()
    # Sparse minute buckets retain a bounded 9 x 1,440 values even on busy days.
    buckets = defaultdict(lambda: defaultdict(Decimal))

    def consume(stamp, amount, identities):
        utc = to_database_utc(stamp)
        if previous.start_utc <= utc < previous.end_utc:
            result.previous_net += amount
            if identities is not None:
                result.previous_gross += amount
                prior_keys.update(identities)
        if not start <= utc < stop:
            return
        local = to_operational_local_time(utc)
        day = local.date()
        nets[day] += amount
        if day >= month:
            result.month_net += amount
        if identities is not None:
            active.add(day)
            keys[day].update(identities)
            if day >= month:
                monthly_keys.update(identities)
        if include_pacing and day.weekday() == today.weekday():
            # Compare same minute at the exact local second/microsecond of the cut.
            minute = local.hour * 60 + local.minute
            before = local.time() < now.time()
            buckets[day][(minute, before)] += amount

    known = defaultdict(set)
    for allocation in snapshot.allocations:
        known[allocation.payment_id].add(allocation.sale_key)
    for payment in snapshot.payments:
        consume(payment.criado_em, money(payment.valor), known[str(payment.id)])
    for refund in snapshot.refunds:
        consume(refund.criado_em, -money(refund.valor), None)

    def missing(column):
        return and_(
            or_(and_(column >= start, column < stop),
                and_(column >= previous.start_utc, column < previous.end_utc)),
            or_(column < snapshot.period.start_utc, column >= snapshot.period.end_utc),
        )

    for event in payment_events(db, tenant, missing(Pagamento.criado_em)):
        consume(*event)
    refunds = db.query(PagamentoEstorno.criado_em, PagamentoEstorno.valor).outerjoin(
        Pagamento, and_(Pagamento.id == PagamentoEstorno.pagamento_id, Pagamento.restaurante_id == tenant)
    ).outerjoin(
        Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
    ).filter(PagamentoEstorno.restaurante_id == tenant, missing(PagamentoEstorno.criado_em),
             or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))).yield_per(1000)
    for stamp, value in refunds:
        consume(stamp, -money(value), None)

    result.month_count = len(monthly_keys)
    result.previous_count = len(prior_keys)
    result.history = [
        {"data": day.isoformat(), "total": float(nets[day]),
         "quantidade_pedidos": len(keys[day]), "aberto": day in openings}
        for day in sorted(active) if day < today
    ]
    if include_pacing:
        result.pacing = {day: buckets[day] for day in active | {today} if day.weekday() == today.weekday()}
    return result
