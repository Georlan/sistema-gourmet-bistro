"""Same-weekday/same-hour descriptive baseline, not a forecast or alert."""
import datetime
from decimal import Decimal
from statistics import median, quantiles

from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from ..financial_models import PagamentoEstorno
from ..models import Comanda, Pagamento
from ..timezone_utils import operational_day_bounds_utc, to_database_utc
from .financeiro import money


def load_weekday_pacing(db: Session, tenant: int, now: datetime.datetime) -> dict:
    # Two bounded grouped reads; no history rows, identities or extra client request.
    windows = []
    for week in range(1, 9):
        cutoff = now - datetime.timedelta(weeks=week)
        start, end = operational_day_bounds_utc(cutoff.date())
        windows.append((to_database_utc(start), to_database_utc(end), to_database_utc(cutoff)))

    def group(timestamp):
        return case(*[(and_(timestamp >= start, timestamp < end), index)
                       for index, (start, end, _) in enumerate(windows)], else_=-1)

    def inside(timestamp):
        return or_(*[and_(timestamp >= start, timestamp < end) for start, end, _ in windows])

    def before_cutoff(timestamp):
        return or_(*[and_(timestamp >= start, timestamp < cut) for start, _, cut in windows])

    pay_day = group(Pagamento.criado_em)
    payments = db.query(pay_day.label("week"),
                        func.sum(case((before_cutoff(Pagamento.criado_em), Pagamento.valor), else_=0))).outerjoin(
        Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
    ).filter(Pagamento.restaurante_id == tenant, Pagamento.status == "aprovado",
             inside(Pagamento.criado_em), or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))
    ).group_by(pay_day).all()

    refund_day = group(PagamentoEstorno.criado_em)
    refunds = db.query(refund_day.label("week"),
                       func.sum(case((before_cutoff(PagamentoEstorno.criado_em), PagamentoEstorno.valor), else_=0))).outerjoin(
        Pagamento, and_(Pagamento.id == PagamentoEstorno.pagamento_id, Pagamento.restaurante_id == tenant)
    ).outerjoin(
        Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
    ).filter(PagamentoEstorno.restaurante_id == tenant, inside(PagamentoEstorno.criado_em),
             or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))
    ).group_by(refund_day).all()
    returned = dict(refunds)
    # A day with no approved receipt at all has unknown operating coverage
    # (closed, new store, or no sales). Do not silently replace it with zero.
    values = [money(value) - money(returned.get(week, Decimal("0.00"))) for week, value in payments]
    common = {"amostras": len(values), "metodo": "mesmo_dia_semana_mesmo_horario"}
    if len(values) < 4:
        return {**common, "mediana": None, "p25": None, "p75": None}
    lower, _, upper = quantiles(values, n=4, method="inclusive")
    return {**common, "mediana": float(money(median(values))), "p25": float(money(lower)), "p75": float(money(upper))}
