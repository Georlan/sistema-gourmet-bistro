import datetime
from decimal import Decimal
import pytest

from app.services.inicio_panorama import (
    compute_comparison_range,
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
