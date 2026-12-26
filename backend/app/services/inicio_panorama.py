"""Leitura consolidada do panorama analítico da tela Início.

Reutiliza a mesma fonte de verdade financeira (`financial_read`) com:
- comparação justa por mês-calendário anterior (mesmo trecho decorrido) ou intervalo anterior;
- bloqueio de período futuro e corte parcial explícito para o dia de hoje;
- variação nula quando a base anterior é zero (nunca exibe alta artificial sobre base zero);
- composição do total com semântica de sinal (custo caindo = positivo) e vendas por origem com sparkline.
"""
from __future__ import annotations

import calendar
import datetime
from collections import defaultdict
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy.orm import Session

from ..models import Comanda, ConfiguracaoRestaurante
from ..timezone_utils import get_operational_now, to_database_utc, to_operational_local_time
from .financial_read import (
    FinancialPeriod,
    FinancialSnapshot,
    _db_bounds,
    aggregate_sales,
    financial_history_start_day,
    load_financial_period_snapshot,
    money,
    totais_financeiros,
)


def _float(value: Decimal | float | int | None) -> float:
    return float(money(value or 0))


def safe_variation_pct(current: Decimal | float, previous: Decimal | float) -> Optional[float]:
    prev = Decimal(str(previous or 0))
    curr = Decimal(str(current or 0))
    if prev <= Decimal("0.00"):
        return None
    return round(float((curr - prev) / prev * Decimal("100")), 1)


def parse_hhmm(value: Optional[str], fallback: tuple[int, int]) -> tuple[int, int]:
    if not value:
        return fallback
    parts = value.strip().split(":")
    if len(parts) != 2:
        raise ValueError("Horário inválido. Use HH:MM.")
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError("Horário fora do intervalo 00:00–23:59.")
    return hour, minute


def _prev_month_year_month(year: int, month: int) -> tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def is_calendar_month_period(
    start_day: datetime.date,
    end_day: datetime.date,
    today: datetime.date,
) -> bool:
    """Retorna True somente quando o intervalo representa um mês-calendário (em andamento ou fechado)."""
    if start_day.year != end_day.year or start_day.month != end_day.month:
        return False
    if start_day.day != 1:
        return False
    last_day_of_end_month = calendar.monthrange(end_day.year, end_day.month)[1]
    return end_day == today or end_day.day == last_day_of_end_month


def compute_comparison_range(
    start_day: datetime.date,
    end_day: datetime.date,
    today: datetime.date,
) -> tuple[datetime.date, datetime.date, str]:
    """Calcula o intervalo de comparação justo sem deslocar dias do mês."""
    if start_day > end_day:
        raise ValueError("data_inicio deve ser anterior ou igual a data_fim.")

    last_day_of_end_month = calendar.monthrange(end_day.year, end_day.month)[1]
    is_month_to_date_or_full_month = is_calendar_month_period(start_day, end_day, today)

    if is_month_to_date_or_full_month:
        py, pm = _prev_month_year_month(start_day.year, start_day.month)
        prev_last_day = calendar.monthrange(py, pm)[1]
        prev_start = datetime.date(py, pm, 1)
        if end_day.day == last_day_of_end_month and end_day != today:
            prev_end = datetime.date(py, pm, prev_last_day)
        else:
            prev_end = datetime.date(py, pm, min(end_day.day, prev_last_day))
    else:
        span_days = (end_day - start_day).days + 1
        prev_end = start_day - datetime.timedelta(days=1)
        prev_start = prev_end - datetime.timedelta(days=span_days - 1)

    if prev_start == prev_end:
        label = prev_start.strftime("%d/%m/%Y")
    else:
        label = f"{prev_start.strftime('%d/%m')} — {prev_end.strftime('%d/%m')}"
    return prev_start, prev_end, label


def _build_period(
    start_day: datetime.date,
    end_day: datetime.date,
    cutoff_time: Optional[datetime.time] = None,
    tzinfo: Optional[datetime.tzinfo] = None,
) -> FinancialPeriod:
    start_utc, end_utc = _db_bounds(start_day, end_day)
    if cutoff_time is not None and tzinfo is not None:
        cutoff_local = datetime.datetime.combine(end_day, cutoff_time, tzinfo=tzinfo)
        end_utc = min(end_utc, to_database_utc(cutoff_local))
    return FinancialPeriod(start_day, end_day, start_utc, end_utc)


def _filter_snapshot_by_time_window(
    snapshot: FinancialSnapshot,
    start_hhmm: tuple[int, int],
    end_hhmm: tuple[int, int],
) -> FinancialSnapshot:
    if start_hhmm == (0, 0) and end_hhmm == (23, 59):
        return snapshot

    start_min = start_hhmm[0] * 60 + start_hhmm[1]
    end_min = end_hhmm[0] * 60 + end_hhmm[1]

    def in_window(dt: Optional[datetime.datetime]) -> bool:
        local = to_operational_local_time(dt)
        if local is None:
            return False
        minute_of_day = local.hour * 60 + local.minute
        return start_min <= minute_of_day <= end_min

    payments = [p for p in snapshot.payments if in_window(p.criado_em)]
    refunds = [r for r in snapshot.refunds if in_window(r.criado_em)]
    allocations = [a for a in snapshot.allocations if in_window(a.paid_at)]
    sales = aggregate_sales(allocations)
    totals = totais_financeiros(payments, refunds)
    return FinancialSnapshot(
        period=snapshot.period,
        payments=payments,
        refunds=refunds,
        allocations=allocations,
        sales=sales,
        totals=totals,
    )


def _complete_daily_series(
    snapshot: FinancialSnapshot,
    today: datetime.date,
) -> list[dict[str, Any]]:
    gross_by_day: dict[datetime.date, Decimal] = defaultdict(lambda: Decimal("0.00"))
    refunds_by_day: dict[datetime.date, Decimal] = defaultdict(lambda: Decimal("0.00"))
    sale_keys_by_day: dict[datetime.date, set[str]] = defaultdict(set)

    for p in snapshot.payments:
        local = to_operational_local_time(p.criado_em)
        if local is not None:
            gross_by_day[local.date()] += money(p.valor)
    for r in snapshot.refunds:
        local = to_operational_local_time(r.criado_em)
        if local is not None:
            refunds_by_day[local.date()] += money(r.valor)
    for alloc in snapshot.allocations:
        sale_keys_by_day[alloc.operational_day].add(alloc.sale_key)

    rows: list[dict[str, Any]] = []
    day = snapshot.period.start_day
    while day <= snapshot.period.end_day:
        gross = money(gross_by_day.get(day, Decimal("0.00")))
        refunds = money(refunds_by_day.get(day, Decimal("0.00")))
        net = money(gross - refunds)
        rows.append(
            {
                "data": day.isoformat(),
                "bruto": float(gross),
                "estornos": float(refunds),
                "liquido": float(net),
                "pedidos": len(sale_keys_by_day.get(day, set())),
                "parcial": day == today,
            }
        )
        day += datetime.timedelta(days=1)
    return rows


def _hourly_series(snapshot: FinancialSnapshot) -> list[dict[str, Any]]:
    gross_by_hour: dict[int, Decimal] = defaultdict(lambda: Decimal("0.00"))
    refunds_by_hour: dict[int, Decimal] = defaultdict(lambda: Decimal("0.00"))
    sale_keys_by_hour: dict[int, set[str]] = defaultdict(set)

    for p in snapshot.payments:
        local = to_operational_local_time(p.criado_em)
        if local is not None:
            gross_by_hour[local.hour] += money(p.valor)
    for r in snapshot.refunds:
        local = to_operational_local_time(r.criado_em)
        if local is not None:
            refunds_by_hour[local.hour] += money(r.valor)
    for alloc in snapshot.allocations:
        local = to_operational_local_time(alloc.paid_at)
        if local is not None:
            sale_keys_by_hour[local.hour].add(alloc.sale_key)

    return [
        {
            "hora": f"{h:02d}h",
            "bruto": float(money(gross_by_hour[h])),
            "estornos": float(money(refunds_by_hour[h])),
            "liquido": float(money(gross_by_hour[h] - refunds_by_hour[h])),
            "pedidos": len(sale_keys_by_hour[h]),
        }
        for h in range(24)
    ]


def _classify_origin(raw_types: set[str]) -> tuple[str, str]:
    normalized = {t.strip().lower() for t in raw_types if t}
    if any("ifood" in t for t in normalized):
        return "ifood", "iFood"
    if any("delivery" in t or "entrega" in t for t in normalized):
        return "delivery", "Delivery"
    if any("retirada" in t or "pickup" in t for t in normalized):
        return "retirada", "Retirada"
    if any("balc" in t or "pdv" in t for t in normalized):
        return "balcao", "Balcão / PDV"
    return "salao", "Salão / Mesa"


def _command_aggregates(
    db: Session,
    rest_id: int,
    snapshot: FinancialSnapshot,
) -> tuple[Decimal, Decimal, dict[str, dict[str, Any]]]:
    """Calcula descontos, taxas de entrega e vendas por origem (com série diária para sparkline)."""
    command_ids = {cid for sale in snapshot.sales.values() for cid in sale.command_ids}
    if not command_ids:
        return Decimal("0.00"), Decimal("0.00"), {}

    rows = (
        db.query(
            Comanda.id,
            Comanda.tipo,
            Comanda.delivery_taxa,
            Comanda.valor_desconto_cupom,
            Comanda.valor_desconto_cashback,
        )
        .filter(Comanda.restaurante_id == rest_id, Comanda.id.in_(command_ids))
        .all()
    )
    cmd_type: dict[str, str] = {}
    total_delivery_fee = Decimal("0.00")
    total_discounts = Decimal("0.00")
    for cid, ctipo, dfee, dcupom, dcash in rows:
        cmd_type[str(cid)] = str(ctipo or "")
        total_delivery_fee += money(dfee or 0)
        total_discounts += money(dcupom or 0) + money(dcash or 0)

    origins: dict[str, dict[str, Any]] = {}
    for sale in snapshot.sales.values():
        types = {cmd_type.get(str(cid), "") for cid in sale.command_ids}
        origin_id, origin_label = _classify_origin(types)
        bucket = origins.setdefault(
            origin_id,
            {
                "id": origin_id,
                "label": origin_label,
                "valor": Decimal("0.00"),
                "pedidos": 0,
                "by_day": defaultdict(lambda: Decimal("0.00")),
            },
        )
        bucket["valor"] += money(sale.gross)
        bucket["pedidos"] += 1
        if sale.operational_days:
            op_day = max(sale.operational_days)
            bucket["by_day"][op_day] += money(sale.gross)

    return total_delivery_fee, total_discounts, origins


def load_inicio_panorama(
    db: Session,
    rest_id: int,
    data_inicio: Optional[str] = None,
    data_fim: Optional[str] = None,
    hora_inicio: Optional[str] = None,
    hora_fim: Optional[str] = None,
) -> dict[str, Any]:
    now = get_operational_now()
    today = now.date()

    start_day = datetime.date.fromisoformat(data_inicio) if data_inicio else today.replace(day=1)
    end_day = datetime.date.fromisoformat(data_fim) if data_fim else today
    if end_day > today:
        end_day = today
    if start_day > end_day:
        raise ValueError("A data inicial deve ser anterior ou igual à data final.")

    start_hhmm = parse_hhmm(hora_inicio, (0, 0))
    end_hhmm = parse_hhmm(hora_fim, (23, 59))
    if start_hhmm > end_hhmm:
        raise ValueError("A hora inicial deve ser anterior ou igual à hora final.")

    includes_today = end_day == today
    now_hhmm = (now.hour, now.minute)
    is_partial = includes_today and end_hhmm >= now_hhmm
    cutoff_time = now.time() if is_partial else None
    parcial_ate = now.strftime("%H:%M") if is_partial else None

    prev_start, prev_end, comp_label = compute_comparison_range(start_day, end_day, today)

    curr_period = _build_period(start_day, end_day, cutoff_time, now.tzinfo)
    prev_period = _build_period(prev_start, prev_end, cutoff_time, now.tzinfo)

    curr_snap = _filter_snapshot_by_time_window(
        load_financial_period_snapshot(db, rest_id, curr_period), start_hhmm, end_hhmm
    )
    prev_snap = _filter_snapshot_by_time_window(
        load_financial_period_snapshot(db, rest_id, prev_period), start_hhmm, end_hhmm
    )

    curr_net = curr_snap.totals.vendas_liquidas
    curr_gross = curr_snap.totals.vendas_brutas
    curr_refunds = curr_snap.totals.estornos
    curr_orders = len(curr_snap.sales)
    curr_ticket: Optional[Decimal] = money(curr_net / curr_orders) if curr_orders > 0 else None

    prev_net = prev_snap.totals.vendas_liquidas
    prev_gross = prev_snap.totals.vendas_brutas
    prev_refunds = prev_snap.totals.estornos
    prev_orders = len(prev_snap.sales)
    prev_ticket: Optional[Decimal] = money(prev_net / prev_orders) if prev_orders > 0 else None
    ticket_variation = (
        safe_variation_pct(curr_ticket, prev_ticket)
        if curr_ticket is not None and prev_ticket is not None
        else None
    )

    curr_daily = _complete_daily_series(curr_snap, today)
    prev_daily = _complete_daily_series(prev_snap, today)
    curr_hourly = _hourly_series(curr_snap)

    curr_fee, curr_disc, curr_origins = _command_aggregates(db, rest_id, curr_snap)
    prev_fee, prev_disc, prev_origins = _command_aggregates(db, rest_id, prev_snap)

    is_meta_applicable = (
        is_calendar_month_period(start_day, end_day, today)
        and start_hhmm == (0, 0)
        and end_hhmm == (23, 59)
    )
    meta = None
    if is_meta_applicable:
        raw_goal = (
            db.query(ConfiguracaoRestaurante.meta_mensal)
            .filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
            .scalar()
        )
        goal_val = money(raw_goal or 0)
        if goal_val > Decimal("0.00"):
            meta = {
                "valor": float(goal_val),
                "realizada": float(curr_net),
                "percentual": round(float(curr_net * Decimal("100") / goal_val), 1),
            }

    composition = [
        {
            "id": "vendas_brutas",
            "label": "Vendas brutas",
            "kind": "income",
            "atual": float(curr_gross),
            "anterior": float(prev_gross),
            "variacao_pct": safe_variation_pct(curr_gross, prev_gross),
        },
        {
            "id": "taxas_entrega",
            "label": "Taxas de entrega",
            "kind": "income",
            "atual": float(curr_fee),
            "anterior": float(prev_fee),
            "variacao_pct": safe_variation_pct(curr_fee, prev_fee),
        },
        {
            "id": "descontos",
            "label": "Descontos",
            "kind": "cost",
            "atual": float(curr_disc),
            "anterior": float(prev_disc),
            "variacao_pct": safe_variation_pct(curr_disc, prev_disc),
        },
        {
            "id": "estornos",
            "label": "Estornos",
            "kind": "cost",
            "atual": float(curr_refunds),
            "anterior": float(prev_refunds),
            "variacao_pct": safe_variation_pct(curr_refunds, prev_refunds),
        },
        {
            "id": "receita_liquida",
            "label": "Receita líquida",
            "kind": "income",
            "atual": float(curr_net),
            "anterior": float(prev_net),
            "variacao_pct": safe_variation_pct(curr_net, prev_net),
        },
    ]

    all_origin_ids = set(curr_origins) | set(prev_origins)
    all_days = [
        start_day + datetime.timedelta(days=offset)
        for offset in range((end_day - start_day).days + 1)
    ]
    origins_list: list[dict[str, Any]] = []
    for oid in all_origin_ids:
        c_o = curr_origins.get(oid)
        p_o = prev_origins.get(oid)
        label = (c_o or p_o)["label"]
        c_val = c_o["valor"] if c_o else Decimal("0.00")
        p_val = p_o["valor"] if p_o else Decimal("0.00")
        c_cnt = c_o["pedidos"] if c_o else 0
        by_day = c_o["by_day"] if c_o else {}
        spark = [float(money(by_day.get(d, Decimal("0.00")))) for d in all_days[-14:]]
        origins_list.append(
            {
                "id": oid,
                "label": label,
                "atual": float(c_val),
                "anterior": float(p_val),
                "pedidos": c_cnt,
                "variacao_pct": safe_variation_pct(c_val, p_val),
                "sparkline": spark,
            }
        )
    origins_list.sort(key=lambda item: (-item["atual"], item["label"]))

    return {
        "periodo": {
            "inicio": start_day.isoformat(),
            "inicio_historico": financial_history_start_day(db, rest_id, now=now).isoformat(),
            "fim": end_day.isoformat(),
            "hora_inicio": f"{start_hhmm[0]:02d}:{start_hhmm[1]:02d}",
            "hora_fim": f"{end_hhmm[0]:02d}:{end_hhmm[1]:02d}",
            "inclui_hoje": includes_today,
            "parcial_ate": parcial_ate,
            "corte_local": now.isoformat(),
            "fuso": str(now.tzinfo),
        },
        "comparacao": {
            "inicio": prev_start.isoformat(),
            "fim": prev_end.isoformat(),
            "rotulo": comp_label,
            "tem_base": prev_orders > 0 or prev_net > Decimal("0.00"),
        },
        "kpis": {
            "valor_total": {
                "atual": float(curr_net),
                "anterior": float(prev_net),
                "variacao_pct": safe_variation_pct(curr_net, prev_net),
                "pedidos_atual": curr_orders,
                "pedidos_anterior": prev_orders,
            },
            "ticket_medio": {
                "atual": float(curr_ticket) if curr_ticket is not None else None,
                "anterior": float(prev_ticket) if prev_ticket is not None else None,
                "variacao_pct": ticket_variation,
                "pedidos_atual": curr_orders,
                "pedidos_anterior": prev_orders,
            },
        },
        "series": {
            "diario": curr_daily,
            "diario_anterior": [
                {"data": r["data"], "liquido": r["liquido"], "pedidos": r["pedidos"]}
                for r in prev_daily
            ],
            "horario": curr_hourly,
        },
        "meta": meta,
        "composicao": composition,
        "origens": origins_list,
    }
