from __future__ import annotations

import calendar
import datetime
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Iterable

from sqlalchemy import func, or_
from sqlalchemy.orm import Session, load_only

from ..financial_models import PagamentoAlocacao, PagamentoEstorno
from ..models import Comanda, ConfiguracaoRestaurante, Pagamento
from ..operational_models import AtendimentoComanda
from ..timezone_utils import (
    get_operational_now,
    operational_day_bounds_utc,
    to_database_utc,
    to_operational_local_time,
)
from .financeiro import FinancialTotals, money, totais_financeiros
from .today_breakdown import monthly_receipt_breakdown
from .today_pacing import weekday_pacing
from .financial_activity import payment_events, read_activity


@dataclass(frozen=True)
class FinancialPeriod:
    start_day: datetime.date
    end_day: datetime.date
    start_utc: datetime.datetime
    end_utc: datetime.datetime


@dataclass
class SaleProjection:
    key: str
    atendimento_id: str | None = None
    command_ids: set[str] = field(default_factory=set)
    gross: Decimal = Decimal("0.00")
    methods: set[str] = field(default_factory=set)
    first_paid_at: datetime.datetime | None = None
    last_paid_at: datetime.datetime | None = None
    operational_days: set[datetime.date] = field(default_factory=set)


@dataclass(frozen=True)
class AllocationProjection:
    payment_id: str
    sale_key: str
    atendimento_id: str | None
    command_id: str
    value: Decimal
    paid_at: datetime.datetime | None
    operational_day: datetime.date
    method: str


@dataclass(frozen=True)
class FinancialSnapshot:
    period: FinancialPeriod
    payments: list[Pagamento]
    refunds: list[PagamentoEstorno]
    allocations: list[AllocationProjection]
    sales: dict[str, SaleProjection]
    totals: FinancialTotals


def _db_bounds(start_day: datetime.date, end_day: datetime.date) -> tuple[datetime.datetime, datetime.datetime]:
    start_utc, _ = operational_day_bounds_utc(start_day)
    _, end_utc = operational_day_bounds_utc(end_day)
    return to_database_utc(start_utc), to_database_utc(end_utc)


def current_operational_day(db: Session, restaurante_id: int) -> datetime.date:
    """Dia civil gerencial no fuso do restaurante; fechamento continua por turno."""
    return get_operational_now().date()


def resolve_financial_period(
    db: Session,
    restaurante_id: int,
    data_inicio: str | None,
    data_fim: str | None,
    *,
    default_days: int = 30,
) -> FinancialPeriod:
    end_default = current_operational_day(db, restaurante_id)
    try:
        end_day = datetime.date.fromisoformat(data_fim) if data_fim else end_default
        start_day = (
            datetime.date.fromisoformat(data_inicio)
            if data_inicio
            else end_day - datetime.timedelta(days=default_days - 1)
        )
    except ValueError as exc:
        raise ValueError("Período inválido. Use datas no formato AAAA-MM-DD.") from exc

    if start_day > end_day:
        raise ValueError("A data inicial não pode ser posterior à data final.")
    start_utc, end_utc = _db_bounds(start_day, end_day)
    return FinancialPeriod(start_day, end_day, start_utc, end_utc)


def _exclude_onboarding_test_condition():
    return or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))


def _payments_in_period(db: Session, restaurante_id: int, period: FinancialPeriod) -> list[Pagamento]:
    return (
        db.query(Pagamento)
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .options(load_only(Pagamento.id, Pagamento.comanda_id, Pagamento.valor,
                           Pagamento.metodo, Pagamento.criado_em,
                           Pagamento.cliente_id, Pagamento.cpf_cliente))
        .filter(Pagamento.restaurante_id == restaurante_id,
                Pagamento.status == "aprovado",
                Pagamento.criado_em >= period.start_utc,
                Pagamento.criado_em < period.end_utc,
                _exclude_onboarding_test_condition())
        .order_by(Pagamento.criado_em, Pagamento.id).all()
    )


def _refunds_in_period(db: Session, restaurante_id: int, period: FinancialPeriod) -> list[PagamentoEstorno]:
    return (
        db.query(PagamentoEstorno)
        .outerjoin(
            Pagamento,
            (Pagamento.id == PagamentoEstorno.pagamento_id)
            & (Pagamento.restaurante_id == PagamentoEstorno.restaurante_id),
        )
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .options(load_only(PagamentoEstorno.id, PagamentoEstorno.pagamento_id, PagamentoEstorno.valor,
                           PagamentoEstorno.metodo, PagamentoEstorno.criado_em))
        .filter(PagamentoEstorno.restaurante_id == restaurante_id,
                PagamentoEstorno.criado_em >= period.start_utc,
                PagamentoEstorno.criado_em < period.end_utc,
                _exclude_onboarding_test_condition())
        .order_by(PagamentoEstorno.criado_em, PagamentoEstorno.id).all()
    )


def financial_history_start_day(
    db: Session,
    restaurante_id: int,
    *,
    now: datetime.datetime | None = None,
) -> datetime.date:
    """Primeiro dia do ledger elegível, sem materializar o histórico financeiro.

    Usa os mesmos joins/filtros dos snapshots: pagamentos aprovados e eventos
    de estorno, excluindo comandas de onboarding do mesmo tenant. O instante
    persistido é UTC; o início retornado pertence ao fuso operacional.
    """
    local_now = to_operational_local_time(now or get_operational_now())
    cutoff_utc = to_database_utc(local_now)
    payment_first = (
        db.query(func.min(Pagamento.criado_em).label("first_at"))
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .filter(
            Pagamento.restaurante_id == restaurante_id,
            Pagamento.status == "aprovado",
            Pagamento.criado_em <= cutoff_utc,
            _exclude_onboarding_test_condition(),
        )
    )
    refund_first = (
        db.query(func.min(PagamentoEstorno.criado_em).label("first_at"))
        .outerjoin(
            Pagamento,
            (Pagamento.id == PagamentoEstorno.pagamento_id)
            & (Pagamento.restaurante_id == PagamentoEstorno.restaurante_id),
        )
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .filter(
            PagamentoEstorno.restaurante_id == restaurante_id,
            PagamentoEstorno.criado_em <= cutoff_utc,
            _exclude_onboarding_test_condition(),
        )
    )
    first_events = payment_first.union_all(refund_first).subquery()
    first_at = db.query(func.min(first_events.c.first_at)).scalar()
    first_local = to_operational_local_time(first_at)
    return first_local.date() if first_local is not None else local_now.date()


def load_period_totals(db: Session, restaurante_id: int, start_day: str, end_day: str) -> FinancialTotals:
    """Duas agregações limitadas ao período, sem carregar identidades/ledger inteiro."""
    period = resolve_financial_period(db, restaurante_id, start_day, end_day)
    payments = (db.query(Pagamento.metodo, func.sum(Pagamento.valor).label("valor"))
                .outerjoin(
                    Comanda,
                    (Comanda.id == Pagamento.comanda_id)
                    & (Comanda.restaurante_id == Pagamento.restaurante_id),
                )
                .filter(Pagamento.restaurante_id == restaurante_id, Pagamento.status == "aprovado",
                        Pagamento.criado_em >= period.start_utc, Pagamento.criado_em < period.end_utc,
                        _exclude_onboarding_test_condition())
                .group_by(Pagamento.metodo).all())
    refunds = (db.query(PagamentoEstorno.metodo, func.sum(PagamentoEstorno.valor).label("valor"))
               .outerjoin(
                   Pagamento,
                   (Pagamento.id == PagamentoEstorno.pagamento_id)
                   & (Pagamento.restaurante_id == PagamentoEstorno.restaurante_id),
               )
               .outerjoin(
                   Comanda,
                   (Comanda.id == Pagamento.comanda_id)
                   & (Comanda.restaurante_id == Pagamento.restaurante_id),
               )
               .filter(PagamentoEstorno.restaurante_id == restaurante_id,
                       PagamentoEstorno.criado_em >= period.start_utc, PagamentoEstorno.criado_em < period.end_utc,
                       _exclude_onboarding_test_condition())
               .group_by(PagamentoEstorno.metodo).all())
    return totais_financeiros(payments, refunds)


def count_period_sales(db: Session, restaurante_id: int, period: FinancialPeriod) -> int:
    """Conta Contas/Comandas financeiras únicas no período em uma única query leve sem ORM."""
    predicate = (Pagamento.criado_em >= period.start_utc) & (Pagamento.criado_em < period.end_utc)
    keys: set[str] = set()
    for _, _, payment_keys in payment_events(db, restaurante_id, predicate):
        keys.update(payment_keys)
    return len(keys)


def load_period_comparison(
    db: Session,
    restaurante_id: int,
    start_day: str,
    end_day: str,
) -> tuple[FinancialTotals, int]:
    """Retorna totais agregados via SQL e contagem de Contas sem carregar o snapshot completo."""
    period = resolve_financial_period(db, restaurante_id, start_day, end_day)
    return load_financial_period_comparison(db, restaurante_id, period)


def load_financial_period_comparison(
    db: Session, restaurante_id: int, period: FinancialPeriod
) -> tuple[FinancialTotals, int]:
    """Mesma identidade e mesma agregação de Relatórios com limites explícitos."""
    payments = (
        db.query(Pagamento.metodo, func.sum(Pagamento.valor).label("valor"))
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .filter(
            Pagamento.restaurante_id == restaurante_id,
            Pagamento.status == "aprovado",
            Pagamento.criado_em >= period.start_utc,
            Pagamento.criado_em < period.end_utc,
            _exclude_onboarding_test_condition(),
        )
        .group_by(Pagamento.metodo)
        .all()
    )
    refunds = (
        db.query(PagamentoEstorno.metodo, func.sum(PagamentoEstorno.valor).label("valor"))
        .outerjoin(
            Pagamento,
            (Pagamento.id == PagamentoEstorno.pagamento_id)
            & (Pagamento.restaurante_id == PagamentoEstorno.restaurante_id),
        )
        .outerjoin(
            Comanda,
            (Comanda.id == Pagamento.comanda_id)
            & (Comanda.restaurante_id == Pagamento.restaurante_id),
        )
        .filter(
            PagamentoEstorno.restaurante_id == restaurante_id,
            PagamentoEstorno.criado_em >= period.start_utc,
            PagamentoEstorno.criado_em < period.end_utc,
            _exclude_onboarding_test_condition(),
        )
        .group_by(PagamentoEstorno.metodo)
        .all()
    )
    totals = totais_financeiros(payments, refunds)
    if totals.vendas_brutas <= Decimal("0.00") and not payments:
        return totals, 0
    return totals, count_period_sales(db, restaurante_id, period)



def report_activity(db: Session, tenant: int, snapshot: FinancialSnapshot,
                    prior_start: datetime.date, prior_end: datetime.date, goal: Decimal):
    """Use the same local cutoff, partial-day reference and active sample as Hoje."""
    now = get_operational_now()
    previous = FinancialPeriod(prior_start, prior_end, *_db_bounds(prior_start, prior_end))
    activity = read_activity(db, tenant, now, snapshot, previous)
    days = calendar.monthrange(now.year, now.month)[1]
    elapsed = Decimal(now.day - 1) + Decimal(now.hour * 60 + now.minute) / 1440
    remaining = max(Decimal("0.00"), goal - activity.month_net)
    start = now.date().replace(day=1).isoformat()
    count = sum(row["data"] >= start for row in activity.history)
    projection = money(activity.month_net * days / elapsed) if goal > 0 and count >= 7 else None
    return activity, {
        "corte_local": now.isoformat(),
        "meta_historico": activity.history,
        "meta_quantidade_pedidos": activity.month_count,
        "meta_realizada": float(activity.month_net),
        "meta_restante": float(remaining),
        "meta_percentual": round(float(activity.month_net * 100 / goal), 1) if goal > 0 else 0.0,
        "meta_projecao": float(projection) if projection is not None else None,
        "meta_media_diaria_necessaria": float(money(remaining / (days - elapsed))),
    }


def load_today_financial_summary(db: Session, restaurante_id: int) -> dict[str, object]:
    """Recebimentos intradiários e do mês até um único instante no fuso operacional."""
    now = get_operational_now()
    today = now.date()

    def through(start_day: datetime.date, cutoff: datetime.datetime) -> FinancialPeriod:
        end_day = cutoff.date()
        start, end = _db_bounds(start_day, end_day)
        return FinancialPeriod(start_day, end_day, start, min(end, to_database_utc(cutoff)))

    def summary(net: Decimal, count: int) -> dict[str, object]:
        return {"recebido": float(net), "pedidos": count,
                "ticket_medio": float(money(net / count)) if count else 0.0}

    def delta(current: dict, previous: dict) -> float | None:
        prior_net = Decimal(str(previous["recebido"]))
        current_net = Decimal(str(current["recebido"]))
        return (round(float((current_net - prior_net) / prior_net * 100), 1)
                if previous["pedidos"] > 0 and prior_net > 0 else None)

    month_start = today.replace(day=1)
    snapshot = load_financial_period_snapshot(db, restaurante_id, through(month_start, now))
    days = daily_financial_rows(snapshot)
    today_row = next((row for row in days if row["data"] == today.isoformat()), None)
    if days:
        by_day = {row["data"]: row for row in days}
        days = [
            by_day.get(day.isoformat(), {"data": day.isoformat(), "bruto": 0.0, "estornos": 0.0, "total": 0.0, "quantidade_pedidos": 0})
            for offset in range((today - month_start).days + 1)
            for day in [month_start + datetime.timedelta(days=offset)]
        ]
    today_net = money(today_row["total"]) if today_row else Decimal("0.00")
    today_count = int(today_row["quantidade_pedidos"]) if today_row else 0
    current = {"recebido": float(today_net), "pedidos": today_count,
               "ticket_medio": float(money(today_net / today_count)) if today_count else 0.0}
    month = summary(snapshot.totals.vendas_liquidas, len(snapshot.sales))

    last_month_end = month_start - datetime.timedelta(days=1)
    previous_end = last_month_end.replace(day=min(today.day, last_month_end.day))
    previous_cut = now.replace(year=previous_end.year, month=previous_end.month, day=previous_end.day)
    activity = read_activity(db, restaurante_id, now, snapshot,
                             through(previous_end.replace(day=1), previous_cut), include_pacing=True)
    previous_month = summary(activity.previous_net, activity.previous_count)
    goal = money(db.query(ConfiguracaoRestaurante.meta_mensal)
                 .filter(ConfiguracaoRestaurante.restaurante_id == restaurante_id).scalar())
    return {
        "hoje": current,
        "corte_local": now.isoformat(),
        "fuso": str(now.tzinfo),
        "ritmo": weekday_pacing(now, activity.pacing),
        "mes": {
            **month,
            "inicio": month_start.isoformat(),
            "dias": days,
            "historico": activity.history,
            **monthly_receipt_breakdown(db, restaurante_id, snapshot),
            "variacao_recebido_pct": delta(month, previous_month),
            "meta": {"valor": float(goal), "percentual": round(float(snapshot.totals.vendas_liquidas / goal * 100), 1)} if goal > 0 else None,
        },
        "mes_anterior": {**previous_month, "fim": previous_end.isoformat()},
    }


def _fallback_attendance_map(
    db: Session,
    restaurante_id: int,
    command_ids: set[str],
) -> dict[str, str]:
    if not command_ids:
        return {}
    rows = (
        db.query(AtendimentoComanda.comanda_id, AtendimentoComanda.atendimento_id)
        .filter(
            AtendimentoComanda.restaurante_id == restaurante_id,
            AtendimentoComanda.comanda_id.in_(command_ids),
        )
        .all()
    )
    return {str(command_id): str(atendimento_id) for command_id, atendimento_id in rows}


def _allocation_rows(
    db: Session,
    restaurante_id: int,
    payment_ids: list[str],
) -> dict[str, list[PagamentoAlocacao]]:
    result: dict[str, list[PagamentoAlocacao]] = defaultdict(list)
    if not payment_ids:
        return result
    rows = (
        db.query(PagamentoAlocacao)
        .filter(
            PagamentoAlocacao.restaurante_id == restaurante_id,
            PagamentoAlocacao.pagamento_id.in_(payment_ids),
        )
        .order_by(PagamentoAlocacao.pagamento_id, PagamentoAlocacao.id)
        .all()
    )
    for row in rows:
        result[str(row.pagamento_id)].append(row)
    return result


def project_payment_allocations(
    db: Session,
    restaurante_id: int,
    payments: list[Pagamento],
) -> list[AllocationProjection]:
    """Projeta pagamentos no grão Conta/Atendimento sem alterar o ledger.

    `PagamentoAlocacao` é a fonte preferencial. Pagamentos históricos sem
    alocação usam AtendimentoComanda da comanda original; fluxos sem Atendimento
    (delivery/balcão/legado) usam a própria comanda como identidade financeira.

    Um ledger parcialmente conhecido conserva as parcelas válidas e deixa o
    residual positivo como `unattributed:<payment>`. Se o ledger estiver
    sobrealocado (soma maior que o pagamento), nenhuma atribuição é confiável:
    a leitura descarta as parcelas daquele pagamento e projeta exatamente o
    valor aprovado como não atribuído. Assim uma inconsistência histórica nunca
    consegue fabricar receita adicional em detalhes, gráficos ou contagens.
    """
    payment_ids = [str(payment.id) for payment in payments]
    by_payment = _allocation_rows(db, restaurante_id, payment_ids)
    command_ids = {str(payment.comanda_id) for payment in payments if payment.comanda_id}
    fallback_attendance = _fallback_attendance_map(db, restaurante_id, command_ids)

    projections: list[AllocationProjection] = []
    for payment in payments:
        local_paid_at = to_operational_local_time(payment.criado_em)
        if local_paid_at is None:
            continue
        operational_day = local_paid_at.date()

        rows = by_payment.get(str(payment.id), [])
        payment_total = money(payment.valor)
        payment_projection_start = len(projections)
        allocated = Decimal("0.00")

        for row in rows:
            value = money(row.valor)
            if value <= 0:
                continue
            command_id = str(row.comanda_id)
            atendimento_id = (
                str(row.atendimento_id)
                if row.atendimento_id
                else fallback_attendance.get(command_id)
            )
            sale_key = (
                f"atendimento:{atendimento_id}"
                if atendimento_id
                else f"comanda:{command_id}"
            )
            projections.append(
                AllocationProjection(
                    payment_id=str(payment.id),
                    sale_key=sale_key,
                    atendimento_id=atendimento_id,
                    command_id=command_id,
                    value=value,
                    paid_at=payment.criado_em,
                    operational_day=operational_day,
                    method=str(payment.metodo or ""),
                )
            )
            allocated += value

        if not rows:
            command_id = str(payment.comanda_id)
            atendimento_id = fallback_attendance.get(command_id)
            sale_key = (
                f"atendimento:{atendimento_id}"
                if atendimento_id
                else f"comanda:{command_id}"
            )
            projections.append(
                AllocationProjection(
                    payment_id=str(payment.id),
                    sale_key=sale_key,
                    atendimento_id=atendimento_id,
                    command_id=command_id,
                    value=payment_total,
                    paid_at=payment.criado_em,
                    operational_day=operational_day,
                    method=str(payment.metodo or ""),
                )
            )
            continue

        allocated = money(allocated)
        if allocated > payment_total:
            # Fail-safe: os detalhes daquele ledger estão corrompidos. Preserva
            # apenas a verdade incontestável — o valor do Pagamento aprovado.
            del projections[payment_projection_start:]
            projections.append(
                AllocationProjection(
                    payment_id=str(payment.id),
                    sale_key=f"unattributed:{payment.id}",
                    atendimento_id=None,
                    command_id=str(payment.comanda_id),
                    value=payment_total,
                    paid_at=payment.criado_em,
                    operational_day=operational_day,
                    method=str(payment.metodo or ""),
                )
            )
            continue

        residual = money(payment_total - allocated)
        if residual > Decimal("0.00"):
            # As parcelas conhecidas continuam válidas; apenas o restante fica
            # sem atribuição em vez de ser rateado por suposição.
            projections.append(
                AllocationProjection(
                    payment_id=str(payment.id),
                    sale_key=f"unattributed:{payment.id}",
                    atendimento_id=None,
                    command_id=str(payment.comanda_id),
                    value=residual,
                    paid_at=payment.criado_em,
                    operational_day=operational_day,
                    method=str(payment.metodo or ""),
                )
            )

    return projections


def aggregate_sales(allocations: Iterable[AllocationProjection]) -> dict[str, SaleProjection]:
    sales: dict[str, SaleProjection] = {}
    for allocation in allocations:
        sale = sales.setdefault(
            allocation.sale_key,
            SaleProjection(
                key=allocation.sale_key,
                atendimento_id=allocation.atendimento_id,
            ),
        )
        sale.command_ids.add(allocation.command_id)
        sale.gross = money(sale.gross + allocation.value)
        if allocation.method:
            sale.methods.add(allocation.method)
        sale.operational_days.add(allocation.operational_day)
        if allocation.paid_at is not None:
            if sale.first_paid_at is None or allocation.paid_at < sale.first_paid_at:
                sale.first_paid_at = allocation.paid_at
            if sale.last_paid_at is None or allocation.paid_at > sale.last_paid_at:
                sale.last_paid_at = allocation.paid_at
    return sales


def load_financial_snapshot(
    db: Session,
    restaurante_id: int,
    data_inicio: str | None,
    data_fim: str | None,
    *,
    default_days: int = 30,
    include_refunds: bool = True,
) -> FinancialSnapshot:
    period = resolve_financial_period(
        db,
        restaurante_id,
        data_inicio,
        data_fim,
        default_days=default_days,
    )
    return load_financial_period_snapshot(db, restaurante_id, period, include_refunds=include_refunds)


def load_financial_period_snapshot(
    db: Session, restaurante_id: int, period: FinancialPeriod, *, include_refunds: bool = True,
) -> FinancialSnapshot:
    payments = _payments_in_period(db, restaurante_id, period)
    refunds = _refunds_in_period(db, restaurante_id, period) if include_refunds else []
    allocations = project_payment_allocations(db, restaurante_id, payments)
    sales = aggregate_sales(allocations)
    totals = totais_financeiros(payments, refunds)
    return FinancialSnapshot(
        period=period,
        payments=payments,
        refunds=refunds,
        allocations=allocations,
        sales=sales,
        totals=totals,
    )


def daily_financial_rows(snapshot: FinancialSnapshot) -> list[dict[str, object]]:
    gross_by_day: dict[datetime.date, Decimal] = defaultdict(lambda: Decimal("0.00"))
    refunds_by_day: dict[datetime.date, Decimal] = defaultdict(lambda: Decimal("0.00"))
    sale_keys_by_day: dict[datetime.date, set[str]] = defaultdict(set)

    for payment in snapshot.payments:
        local = to_operational_local_time(payment.criado_em)
        day = local.date() if local else None
        if day is not None:
            gross_by_day[day] += money(payment.valor)
    for refund in snapshot.refunds:
        local = to_operational_local_time(refund.criado_em)
        day = local.date() if local else None
        if day is not None:
            refunds_by_day[day] += money(refund.valor)
    for allocation in snapshot.allocations:
        sale_keys_by_day[allocation.operational_day].add(allocation.sale_key)

    days_with_activity = set(gross_by_day) | set(refunds_by_day) | set(sale_keys_by_day)
    if not days_with_activity:
        return []
    first_activity = max(snapshot.period.start_day, min(days_with_activity))

    rows: list[dict[str, object]] = []
    day = first_activity
    while day <= snapshot.period.end_day:
        gross = money(gross_by_day.get(day, Decimal("0.00")))
        refunds = money(refunds_by_day.get(day, Decimal("0.00")))
        net = money(gross - refunds)
        rows.append(
            {
                "data": day.isoformat(),
                "bruto": float(gross),
                "estornos": float(refunds),
                "total": float(net),  # compatibilidade: `total` passa a ser líquido
                "quantidade_pedidos": len(sale_keys_by_day.get(day, set())),
            }
        )
        day += datetime.timedelta(days=1)
    return rows


def peak_hour_rows(snapshot: FinancialSnapshot) -> list[dict[str, object]]:
    gross_by_hour: dict[int, Decimal] = defaultdict(lambda: Decimal("0.00"))
    refunds_by_hour: dict[int, Decimal] = defaultdict(lambda: Decimal("0.00"))
    sale_keys_by_hour: dict[int, set[str]] = defaultdict(set)

    for payment in snapshot.payments:
        local = to_operational_local_time(payment.criado_em)
        if local is not None:
            gross_by_hour[local.hour] += money(payment.valor)
    for refund in snapshot.refunds:
        local = to_operational_local_time(refund.criado_em)
        if local is not None:
            refunds_by_hour[local.hour] += money(refund.valor)
    for allocation in snapshot.allocations:
        local = to_operational_local_time(allocation.paid_at)
        if local is not None:
            sale_keys_by_hour[local.hour].add(allocation.sale_key)

    return [
        {
            "hora": f"{hour:02d}h",
            "total_pedidos": len(sale_keys_by_hour.get(hour, set())),
            "bruto": float(money(gross_by_hour.get(hour, Decimal("0.00")))),
            "estornos": float(money(refunds_by_hour.get(hour, Decimal("0.00")))),
            "faturamento": float(
                money(
                    gross_by_hour.get(hour, Decimal("0.00"))
                    - refunds_by_hour.get(hour, Decimal("0.00"))
                )
            ),
        }
        for hour in range(24)
    ]
