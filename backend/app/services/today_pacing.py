"""Same-weekday descriptive baseline, derived from the existing activity window."""
import datetime
from decimal import Decimal
from statistics import median, quantiles

from .financeiro import money


def weekday_pacing(now: datetime.datetime, buckets: dict) -> dict:
    current_minute = now.hour * 60 + now.minute
    points = sorted({*range(0, 1441, 60), current_minute})
    sample = [day for day in buckets if day < now.date()]
    common = {"amostras": len(sample), "metodo": "mesmo_dia_semana_mesmo_horario"}
    if len(sample) < 4:
        return {**common, "mediana": None, "p25": None, "p75": None, "curva": [], "curva_horaria": []}

    def through(day, minute):
        return sum((value for (at, before_cut), value in buckets[day].items()
                    if (before_cut if minute == current_minute else at < minute)), Decimal("0.00"))

    def distribution(minute):
        values = [through(day, minute) for day in sample]
        lower, _, upper = quantiles(values, n=4, method="inclusive")
        return {"mediana": float(money(median(values))), "p25": float(money(lower)), "p75": float(money(upper))}

    curve = []
    for minute in points:
        actual = float(through(now.date(), minute)) if minute <= current_minute else None
        curve.append({"minuto": minute, **distribution(minute), "recebido": actual})
    # Legacy clients reject a whole summary if curva contains more than eight
    # entries. Derive both series from the exact same buckets and cutoff.
    legacy = [p for p in curve if p["minuto"] % 240 == 0 or p["minuto"] == current_minute]
    return {**common, **distribution(current_minute), "curva": legacy, "curva_horaria": curve}
