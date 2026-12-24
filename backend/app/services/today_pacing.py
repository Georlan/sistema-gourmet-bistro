"""Same-weekday descriptive baseline; bounded reads, no forecasting or alerts."""
import datetime
from decimal import Decimal
from statistics import median, quantiles
from typing import Iterable

from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from ..financial_models import PagamentoEstorno
from ..models import Comanda, Pagamento
from ..timezone_utils import operational_day_bounds_utc, to_database_utc, to_operational_local_time
from .financeiro import money


def load_weekday_pacing(db: Session, tenant: int, now: datetime.datetime,
                        current_events: Iterable[tuple[datetime.datetime, Decimal]] = ()) -> dict:
    # Seven 4-hour landmarks + the exact current cut. Two bounded grouped reads
    # as before; no row identities, polling, or additional read for the current day.
    current_minute = now.hour * 60 + now.minute
    points = sorted({0, 240, 480, 720, 960, 1200, 1440, current_minute})
    windows = []
    for week in range(1, 9):
        cutoff = now - datetime.timedelta(weeks=week)
        start, end = operational_day_bounds_utc(cutoff.date())
        cuts = {m: to_database_utc(cutoff if m == current_minute else
                     datetime.datetime.combine(cutoff.date(), datetime.time.min, tzinfo=cutoff.tzinfo) + datetime.timedelta(minutes=m))
                for m in points}
        windows.append((to_database_utc(start), to_database_utc(end), cuts))

    def group(timestamp):
        return case(*[(and_(timestamp >= start, timestamp < end), index)
                       for index, (start, end, _) in enumerate(windows)], else_=-1)

    def inside(timestamp):
        return or_(*[and_(timestamp >= start, timestamp < end) for start, end, _ in windows])

    def before_cutoff(timestamp, minute):
        return or_(*[and_(timestamp >= start, timestamp < cuts[minute]) for start, _, cuts in windows])

    def sums(timestamp, value):
        return [func.sum(case((before_cutoff(timestamp, m), value), else_=0)) for m in points]

    pay_day = group(Pagamento.criado_em)
    payments = db.query(pay_day.label("week"), *sums(Pagamento.criado_em, Pagamento.valor)).outerjoin(
        Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
    ).filter(Pagamento.restaurante_id == tenant, Pagamento.status == "aprovado",
             inside(Pagamento.criado_em), or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))
    ).group_by(pay_day).all()

    refund_day = group(PagamentoEstorno.criado_em)
    refunds = db.query(refund_day.label("week"), *sums(PagamentoEstorno.criado_em, PagamentoEstorno.valor)).outerjoin(
        Pagamento, and_(Pagamento.id == PagamentoEstorno.pagamento_id, Pagamento.restaurante_id == tenant)
    ).outerjoin(
        Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
    ).filter(PagamentoEstorno.restaurante_id == tenant, inside(PagamentoEstorno.criado_em),
             or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))
    ).group_by(refund_day).all()
    returned = {row[0]: row[1:] for row in refunds}
    # Do not invent zeros for days of unknown operating coverage. Same cohort of
    # dates with at least one approved receipt is used for each point of the curve.
    sample_count = len(payments)
    common = {"amostras": sample_count, "metodo": "mesmo_dia_semana_mesmo_horario"}
    if sample_count < 4:
        return {**common, "mediana": None, "p25": None, "p75": None, "curva": []}

    def distribution(index):
        values = [money(row[index + 1]) - money(returned.get(row[0], [Decimal("0.00")] * len(points))[index]) for row in payments]
        lower, _, upper = quantiles(values, n=4, method="inclusive")
        return {"mediana": float(money(median(values))), "p25": float(money(lower)), "p75": float(money(upper))}

    actual_events = []
    for timestamp, value in current_events:
        local = to_operational_local_time(timestamp)
        if local is not None and local.date() == now.date():
            actual_events.append((to_database_utc(timestamp), money(value)))
    curve = []
    for index, minute in enumerate(points):
        point = {"minuto": minute, **distribution(index), "recebido": None}
        if minute <= current_minute:
            cut = now if minute == current_minute else datetime.datetime.combine(now.date(), datetime.time.min, tzinfo=now.tzinfo) + datetime.timedelta(minutes=minute)
            utc_cut = to_database_utc(cut)
            point["recebido"] = float(money(sum((amount for timestamp, amount in actual_events if timestamp < utc_cut), Decimal("0.00"))))
        curve.append(point)
    return {**common, **distribution(points.index(current_minute)), "curva": curve}
