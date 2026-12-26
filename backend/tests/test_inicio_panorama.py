import datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch
import pytest

from app.services.financeiro import FinancialTotals, money
from app.services.financial_read import FinancialPeriod, FinancialSnapshot, SaleProjection
from app.services.inicio_panorama import (
    compute_comparison_range,
    is_calendar_month_period,
    load_inicio_panorama,
    parse_hhmm,
    safe_variation_pct,
)


def test_este_mes_parcial_compara_mesmo_trecho_do_mes_anterior():
    today = datetime.date(2026, 12, 26)
    prev_start, prev_end, label = compute_comparison_range(
        datetime.date(2026, 12, 1),
        datetime.date(2026, 12, 26),
        today,
    )
    assert prev_start == datetime.date(2026, 11, 1)
    assert prev_end == datetime.date(2026, 11, 26)
    assert label == "01/11 — 26/11"


def test_mes_fechado_compara_mes_anterior_inteiro():
    today = datetime.date(2026, 12, 26)
    prev_start, prev_end, label = compute_comparison_range(
        datetime.date(2026, 11, 1),
        datetime.date(2026, 11, 30),
        today,
    )
    assert prev_start == datetime.date(2026, 10, 1)
    assert prev_end == datetime.date(2026, 10, 31)
    assert label == "01/10 — 31/10"


def test_mes_31_dias_parcial_em_marco_limita_em_28_fevereiro():
    today = datetime.date(2026, 3, 30)
    prev_start, prev_end, label = compute_comparison_range(
        datetime.date(2026, 3, 1),
        datetime.date(2026, 3, 30),
        today,
    )
    assert prev_start == datetime.date(2026, 2, 1)
    assert prev_end == datetime.date(2026, 2, 28)
    assert label == "01/02 — 28/02"


def test_intervalo_7_dias_compara_7_dias_imediatamente_anteriores():
    today = datetime.date(2026, 12, 26)
    prev_start, prev_end, label = compute_comparison_range(
        datetime.date(2026, 12, 20),
        datetime.date(2026, 12, 26),
        today,
    )
    assert prev_start == datetime.date(2026, 12, 13)
    assert prev_end == datetime.date(2026, 12, 19)
    assert label == "13/12 — 19/12"


def test_hoje_compara_com_ontem():
    today = datetime.date(2026, 12, 26)
    prev_start, prev_end, label = compute_comparison_range(today, today, today)
    assert prev_start == datetime.date(2026, 12, 25)
    assert prev_end == datetime.date(2026, 12, 25)
    assert label == "25/12/2026"


def test_variacao_base_zero_retorna_none():
    assert safe_variation_pct(Decimal("500.00"), Decimal("0.00")) is None
    assert safe_variation_pct(Decimal("0.00"), Decimal("0.00")) is None
    assert safe_variation_pct(Decimal("120.00"), Decimal("100.00")) == 20.0
    assert safe_variation_pct(Decimal("80.00"), Decimal("100.00")) == -20.0


def test_parse_hhmm_valida_limites():
    assert parse_hhmm("08:30", (0, 0)) == (8, 30)
    assert parse_hhmm(None, (23, 59)) == (23, 59)
    with pytest.raises(ValueError):
        parse_hhmm("25:00", (0, 0))
    with pytest.raises(ValueError):
        parse_hhmm("invalido", (0, 0))


def test_is_calendar_month_period_restringe_meta_mensal():
    today = datetime.date(2026, 12, 26)
    # Este mês (parcial) e mês passado (fechado) -> True
    assert is_calendar_month_period(datetime.date(2026, 12, 1), today, today) is True
    assert is_calendar_month_period(datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), today) is True
    # Hoje, Ontem, Últimos 7 dias, Últimos 30 dias, intervalo parcial no meio do mês -> False
    assert is_calendar_month_period(today, today, today) is False
    assert is_calendar_month_period(datetime.date(2026, 12, 25), datetime.date(2026, 12, 25), today) is False
    assert is_calendar_month_period(datetime.date(2026, 12, 20), today, today) is False
    assert is_calendar_month_period(datetime.date(2026, 11, 27), today, today) is False
    assert is_calendar_month_period(datetime.date(2026, 12, 1), datetime.date(2026, 12, 15), today) is False


class _FakeQuery:
    def __init__(self, scalar_val=None, rows=None):
        self._scalar_val = scalar_val
        self._rows = rows or []

    def filter(self, *args, **kwargs):
        return self

    def scalar(self):
        return self._scalar_val

    def all(self):
        return self._rows


class _FakeDb:
    def __init__(self, meta_mensal=Decimal("10000.00")):
        self._meta_mensal = meta_mensal

    def query(self, *cols):
        return _FakeQuery(scalar_val=self._meta_mensal, rows=[])


def _make_snapshot(
    period: FinancialPeriod,
    gross: Decimal,
    refunds: Decimal,
    orders: int,
    day: datetime.date,
) -> FinancialSnapshot:
    tz = datetime.timezone(datetime.timedelta(hours=-3))
    dt = datetime.datetime(day.year, day.month, day.day, 12, 0, tzinfo=tz)
    payments = [SimpleNamespace(valor=gross, criado_em=dt, metodo="pix")] if gross > 0 else []
    refund_rows = [SimpleNamespace(valor=refunds, criado_em=dt, metodo="pix")] if refunds > 0 else []
    sales = {
        f"sale-{i}": SaleProjection(key=f"sale-{i}", gross=money(gross / orders), operational_days={day})
        for i in range(orders)
    }
    totals = FinancialTotals(
        vendas_brutas=money(gross),
        estornos=money(refunds),
        vendas_liquidas=money(gross - refunds),
        bruto_por_metodo={},
        estornos_por_metodo={},
        liquido_por_metodo={},
    )
    return FinancialSnapshot(
        period=period,
        payments=payments,
        refunds=refund_rows,
        allocations=[],
        sales=sales,
        totals=totals,
    )


def test_load_inicio_panorama_ticket_none_sem_pedidos_e_meta_nula_fora_de_mes():
    tz = datetime.timezone(datetime.timedelta(hours=-3))
    fixed_now = datetime.datetime(2026, 12, 26, 14, 30, tzinfo=tz)
    db = _FakeDb(meta_mensal=Decimal("10000.00"))

    def fake_loader(_db, _rest_id, period: FinancialPeriod):
        if period.start_day == datetime.date(2026, 12, 26):
            # Hoje sem pedidos e com estorno de R$ 50 -> líquido negativo -50, ticket None
            return _make_snapshot(period, Decimal("0.00"), Decimal("50.00"), 0, datetime.date(2026, 12, 26))
        # Ontem com 2 pedidos de R$ 100 (ticket R$ 50)
        return _make_snapshot(period, Decimal("100.00"), Decimal("0.00"), 2, datetime.date(2026, 12, 25))

    with (
        patch("app.services.inicio_panorama.get_operational_now", return_value=fixed_now),
        patch("app.services.inicio_panorama.financial_history_start_day", return_value=datetime.date(2026, 8, 4)),
        patch("app.services.inicio_panorama.load_financial_period_snapshot", side_effect=fake_loader),
    ):
        payload = load_inicio_panorama(db, 1, data_inicio="2026-12-26", data_fim="2026-12-26")

    # Meta mensal não se aplica a 1 dia ("Hoje")
    assert payload["meta"] is None
    assert payload["periodo"]["inicio_historico"] == "2026-08-04"
    # Ticket médio sem pedidos é None e não inventa variação -100%
    assert payload["kpis"]["ticket_medio"]["atual"] is None
    assert payload["kpis"]["ticket_medio"]["anterior"] == 50.0
    assert payload["kpis"]["ticket_medio"]["variacao_pct"] is None
    # Líquido negativo preservado e consistente entre KPI, série diária e composição
    assert payload["kpis"]["valor_total"]["atual"] == -50.0
    assert sum(r["liquido"] for r in payload["series"]["diario"]) == -50.0
    comp = {r["id"]: r["atual"] for r in payload["composicao"]}
    assert comp["vendas_brutas"] - comp["estornos"] == comp["receita_liquida"] == -50.0


def test_load_inicio_panorama_meta_presente_em_mes_calendario_e_ausente_com_janela_horaria():
    tz = datetime.timezone(datetime.timedelta(hours=-3))
    fixed_now = datetime.datetime(2026, 12, 26, 14, 30, tzinfo=tz)
    db = _FakeDb(meta_mensal=Decimal("10000.00"))

    def fake_loader(_db, _rest_id, period: FinancialPeriod):
        return _make_snapshot(period, Decimal("2500.00"), Decimal("100.00"), 50, period.start_day)

    with (
        patch("app.services.inicio_panorama.get_operational_now", return_value=fixed_now),
        patch("app.services.inicio_panorama.financial_history_start_day", return_value=datetime.date(2026, 8, 4)),
        patch("app.services.inicio_panorama.load_financial_period_snapshot", side_effect=fake_loader),
    ):
        full_month = load_inicio_panorama(db, 1, data_inicio="2026-12-01", data_fim="2026-12-26")
        lunch_only = load_inicio_panorama(
            db, 1, data_inicio="2026-12-01", data_fim="2026-12-26", hora_inicio="11:00", hora_fim="14:00"
        )

    assert full_month["meta"] == {"valor": 10000.0, "realizada": 2400.0, "percentual": 24.0}
    assert lunch_only["meta"] is None
