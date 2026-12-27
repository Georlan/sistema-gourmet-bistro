import datetime
import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base, current_restaurante_id, get_db
from app.financial_models import PagamentoAlocacao, PagamentoEstorno
from app.main import app
from app.models import CaixaTurno, Comanda, Pagamento, Restaurante, Usuario
from app.operational_models import AtendimentoComanda, AtendimentoMesa
from app.security import get_password_hash


DB_FILE = "./test_financial_read_stage3b.db"
engine = create_engine(
    f"sqlite:///{DB_FILE}",
    connect_args={"check_same_thread": False, "timeout": 30},
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
TENANT = 3302
ADMIN = "usr-stage3b-admin"


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def stage3b_db():
    token = current_restaurante_id.set(TENANT)
    app.dependency_overrides[get_db] = override_get_db
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    try:
        db.add(Restaurante(id=TENANT, nome="Stage 3B", plano="bistro"))
        db.flush()
        db.add(
            Usuario(
                id=ADMIN,
                restaurante_id=TENANT,
                nome="Admin Stage 3B",
                usuario="admin-stage3b",
                senha_hash=get_password_hash("123"),
                role="admin",
                cargo="admin",
                status="ativo",
            )
        )
        db.commit()
        yield
    finally:
        db.close()
        app.dependency_overrides.pop(get_db, None)
        current_restaurante_id.reset(token)
        engine.dispose()
        try:
            os.remove(DB_FILE)
        except OSError:
            pass


def auth_headers(client: TestClient) -> dict[str, str]:
    response = client.post(
        "/auth/login",
        json={"username": "admin-stage3b", "password": "123"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def add_turn(
    db,
    turn_id: int,
    opened_utc: datetime.datetime,
    *,
    status: str = "fechado",
):
    db.add(
        CaixaTurno(
            id=turn_id,
            restaurante_id=TENANT,
            aberto_por_id=ADMIN,
            aberto_em=opened_utc,
            fechado_em=(opened_utc + datetime.timedelta(hours=8)) if status == "fechado" else None,
            fechado_por_id=ADMIN if status == "fechado" else None,
            saldo_inicial=0,
            status=status,
        )
    )
    db.flush()


def add_account(
    db,
    attendance_id: str,
    account_number: int,
    command_ids: list[str],
    *,
    command_type: str = "Consumo no Local",
):
    db.add(
        AtendimentoMesa(
            id=attendance_id,
            restaurante_id=TENANT,
            numero_conta=account_number,
            periodo_ref="2026-08",
            mesa_id=None,
            status="fechado",
            proxima_sequencia=2,
        )
    )
    db.flush()
    for index, command_id in enumerate(command_ids):
        db.add(
            Comanda(
                id=command_id,
                restaurante_id=TENANT,
                mesa_id=None,
                garcom_id=ADMIN,
                tipo=command_type,
                numero_pedido=account_number + index,
                valor_pago=0,
                fechada=True,
            )
        )
        db.flush()
        db.add(
            AtendimentoComanda(
                restaurante_id=TENANT,
                atendimento_id=attendance_id,
                comanda_id=command_id,
            )
        )
    db.flush()


def add_payment(
    db,
    payment_id: str,
    turn_id: int,
    command_id: str,
    value: float,
    paid_utc: datetime.datetime,
    *,
    method: str = "pix",
    allocations: list[tuple[str, str | None, float]] | None = None,
):
    payment = Pagamento(
        id=payment_id,
        restaurante_id=TENANT,
        comanda_id=command_id,
        turno_id=turn_id,
        valor=value,
        metodo=method,
        status="aprovado",
        criado_em=paid_utc,
        idempotency_key=f"idem-{payment_id}",
    )
    db.add(payment)
    db.flush()
    for allocated_command, attendance_id, allocated_value in allocations or [
        (command_id, None, value)
    ]:
        db.add(
            PagamentoAlocacao(
                restaurante_id=TENANT,
                pagamento_id=payment_id,
                comanda_id=allocated_command,
                atendimento_id=attendance_id,
                valor=allocated_value,
                criado_em=paid_utc,
            )
        )
    db.flush()
    return payment


def test_payment_after_midnight_uses_payment_local_day():
    db = TestingSessionLocal()
    try:
        # 21:00 UTC = 18:00 em Fortaleza no dia 16.
        add_turn(db, 1, datetime.datetime(2026, 8, 16, 21, 0))
        add_account(db, "att-46", 46, ["cmd-46"])
        # 03:30 UTC do dia 17 = 00:30 local do dia 17, ainda no turno do dia 16.
        add_payment(
            db,
            "pay-midnight",
            1,
            "cmd-46",
            100,
            datetime.datetime(2026, 8, 17, 3, 30),
            allocations=[("cmd-46", "att-46", 100)],
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = auth_headers(client)
    day16 = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    )
    assert day16.status_code == 200, day16.text
    assert day16.json()["faturamento_total"] == 0.0
    day17 = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-17&data_fim=2026-08-17",
        headers=headers,
    )
    assert day17.status_code == 200
    data = day17.json()
    assert data["faturamento_total"] == 100.0
    assert data["vendas_brutas"] == 100.0
    assert data["estornos"] == 0.0
    assert data["vendas_por_dia"] == [
        {
            "data": "2026-08-17",
            "bruto": 100.0,
            "estornos": 0.0,
            "total": 100.0,
            "quantidade_pedidos": 1,
        }
    ]
    assert next(row for row in data["horarios_pico"] if row["hora"] == "00h")[
        "faturamento"
    ] == 100.0


def test_two_commands_of_same_account_are_one_financial_sale():
    db = TestingSessionLocal()
    try:
        add_turn(db, 2, datetime.datetime(2026, 8, 16, 21, 0))
        add_account(db, "att-70", 70, ["cmd-70-a", "cmd-70-b"])
        add_payment(
            db,
            "pay-70-a",
            2,
            "cmd-70-a",
            30,
            datetime.datetime(2026, 8, 16, 22, 0),
            allocations=[("cmd-70-a", "att-70", 30)],
        )
        add_payment(
            db,
            "pay-70-b",
            2,
            "cmd-70-b",
            20,
            datetime.datetime(2026, 8, 16, 23, 0),
            method="dinheiro",
            allocations=[("cmd-70-b", "att-70", 20)],
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = auth_headers(client)
    response = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["total_pedidos"] == 1
    assert data["vendas_brutas"] == 50.0
    assert data["ticket_medio_bruto"] == 50.0
    assert data["breakdown_bruto"] == {
        "dinheiro": 20.0,
        "pix": 30.0,
        "cartao": 0.0,
    }

    details = client.get(
        "/relatorios/vendas-detalhes?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    )
    assert details.status_code == 200
    rows = details.json()
    assert len(rows) == 1
    assert rows[0]["numero_pedido"] == 70
    assert rows[0]["identidade_financeira"] == "Conta"
    assert rows[0]["valor_bruto"] == 50.0


def test_one_payment_split_across_two_merged_families_counts_two_accounts_without_duplication():
    db = TestingSessionLocal()
    try:
        add_turn(db, 3, datetime.datetime(2026, 8, 16, 21, 0))
        add_account(db, "att-80", 80, ["cmd-80"])
        add_account(db, "att-81", 81, ["cmd-81"])
        add_payment(
            db,
            "pay-merged",
            3,
            "cmd-80",
            50,
            datetime.datetime(2026, 8, 16, 23, 30),
            allocations=[
                ("cmd-80", "att-80", 20),
                ("cmd-81", "att-81", 30),
            ],
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = auth_headers(client)
    response = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["vendas_brutas"] == 50.0
    assert data["total_pedidos"] == 2
    assert data["ticket_medio_bruto"] == 25.0

    details = client.get(
        "/relatorios/vendas-detalhes?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    ).json()
    assert {row["numero_pedido"] for row in details} == {80, 81}
    assert sum(row["valor_bruto"] for row in details) == 50.0


def test_refund_uses_event_day_even_when_turn_belongs_to_previous_day():
    db = TestingSessionLocal()
    try:
        add_turn(db, 4, datetime.datetime(2026, 8, 16, 21, 0))
        add_turn(db, 5, datetime.datetime(2026, 8, 16, 21, 0))
        add_account(db, "att-90", 90, ["cmd-90"])
        payment = add_payment(
            db,
            "pay-refund-base",
            4,
            "cmd-90",
            100,
            datetime.datetime(2026, 8, 16, 22, 0),
            method="cartao_credito",
            allocations=[("cmd-90", "att-90", 100)],
        )
        db.add(
            PagamentoEstorno(
                id="refund-20",
                restaurante_id=TENANT,
                pagamento_id=payment.id,
                turno_id=5,
                usuario_id=ADMIN,
                valor=20,
                metodo="cartao_credito",
                motivo="Devolução parcial de teste",
                idempotency_key="refund-stage3b-20",
                criado_em=datetime.datetime(2026, 8, 17, 22, 0),
            )
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    headers = auth_headers(client)

    day16 = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-16&data_fim=2026-08-16",
        headers=headers,
    ).json()
    assert day16["vendas_brutas"] == 100.0
    assert day16["estornos"] == 0.0
    assert day16["vendas_liquidas"] == 100.0

    day17 = client.get(
        "/relatorios/visao-geral?data_inicio=2026-08-17&data_fim=2026-08-17",
        headers=headers,
    ).json()
    assert day17["vendas_brutas"] == 0.0
    assert day17["estornos"] == 20.0
    assert day17["vendas_liquidas"] == -20.0

    period_url = "?data_inicio=2026-08-16&data_fim=2026-08-17"
    report = client.get(f"/relatorios/visao-geral{period_url}", headers=headers)
    dashboard = client.get(f"/comandas/estatisticas/geral{period_url}", headers=headers)
    assert report.status_code == 200, report.text
    assert dashboard.status_code == 200, dashboard.text
    report_data = report.json()
    dashboard_data = dashboard.json()

    assert report_data["vendas_brutas"] == dashboard_data["vendas_brutas"] == 100.0
    assert report_data["estornos"] == dashboard_data["estornos"] == 20.0
    assert report_data["vendas_liquidas"] == dashboard_data["vendas_liquidas"] == 80.0
    assert report_data["faturamento_total"] == dashboard_data["faturamento"] == 80.0
    assert report_data["breakdown_pagamentos"] == dashboard_data["breakdown_pagamentos"] == {
        "dinheiro": 0.0,
        "pix": 0.0,
        "cartao": 80.0,
    }


def test_many_turns_do_not_determine_payment_day_and_split_account_is_unique():
    from app.services.financial_read import load_financial_snapshot, daily_financial_rows

    db = TestingSessionLocal()
    try:
        for turn_id in range(1, 31):
            add_turn(db, turn_id, datetime.datetime(2026, 10, 2, 18), status="aberto")
        add_account(db, "att-split", 91, ["cmd-split"])
        for turn_id in range(1, 31):
            add_payment(db, f"pay-{turn_id}", turn_id, "cmd-split", 10,
                        datetime.datetime(2026, 10, 3, 15),
                        allocations=[("cmd-split", "att-split", 10)])
        add_payment(db, "pay-next", 1, "cmd-split", 80,
                    datetime.datetime(2026, 10, 4, 15),
                    allocations=[("cmd-split", "att-split", 80)])
        db.commit()
        snapshot = load_financial_snapshot(db, TENANT, "2026-10-02", "2026-10-04")
        rows = daily_financial_rows(snapshot)
        assert len(snapshot.sales) == 1
        assert [(row["data"], row["total"], row["quantidade_pedidos"]) for row in rows] == [
            ("2026-10-03", 300.0, 1), ("2026-10-04", 80.0, 1)]
        assert not load_financial_snapshot(db, TENANT, "2026-10-02", "2026-10-02").payments
    finally:
        db.close()


@pytest.mark.parametrize("utc_time, expected_day", [
    (datetime.datetime(2027, 1, 1, 2, 59, 59), "2026-12-31"),
    (datetime.datetime(2027, 1, 1, 3, 0), "2027-01-01"),
])
def test_civil_day_boundary_across_year(utc_time, expected_day):
    from app.services.financial_read import load_financial_snapshot, daily_financial_rows

    db = TestingSessionLocal()
    try:
        add_turn(db, 1, datetime.datetime(2026, 12, 30, 18))
        add_account(db, "att-year", 92, ["cmd-year"])
        add_payment(db, "pay-year", 1, "cmd-year", 20, utc_time)
        db.commit()
        snapshot = load_financial_snapshot(db, TENANT, expected_day, expected_day)
        assert daily_financial_rows(snapshot)[0]["total"] == 20.0
    finally:
        db.close()


def test_hoje_respects_receipts_refunds_same_hour_and_reporting_identity(monkeypatch):
    from app.services import financial_read
    from app.timezone_utils import OPERATIONAL_TIMEZONE

    now = datetime.datetime(2026, 8, 17, 12, 0, tzinfo=OPERATIONAL_TIMEZONE)
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: now)
    db = TestingSessionLocal()
    try:
        add_turn(db, 901, datetime.datetime(2026, 8, 16, 12, 0))
        add_account(db, "att-hoje", 901, ["cmd-hoje-a", "cmd-hoje-b"])
        today_payment = add_payment(db, "hoje-pay-a", 901, "cmd-hoje-a", 100, datetime.datetime(2026, 8, 17, 10), allocations=[("cmd-hoje-a", "att-hoje", 100)])
        add_payment(db, "hoje-pay-b", 901, "cmd-hoje-b", 50, datetime.datetime(2026, 8, 17, 14), method="dinheiro", allocations=[("cmd-hoje-b", "att-hoje", 50)])
        from app.models import Lancamento
        db.add_all([
            Lancamento(id="hoje-cmd-launch-a", restaurante_id=TENANT, comanda_id="cmd-hoje-a", garcom_id=ADMIN, origem="cardapio", status="finalizado"),
            Lancamento(id="hoje-cmd-launch-b", restaurante_id=TENANT, comanda_id="cmd-hoje-b", garcom_id=ADMIN, origem="caixa", status="finalizado"),
        ])
        add_account(db, "att-ontem", 902, ["cmd-ontem"])
        add_payment(db, "ontem-antes", 901, "cmd-ontem", 80, datetime.datetime(2026, 8, 16, 14))
        add_payment(db, "ontem-depois", 901, "cmd-ontem", 500, datetime.datetime(2026, 8, 16, 16))
        db.add(PagamentoEstorno(id="hoje-refund", restaurante_id=TENANT, pagamento_id=today_payment.id, turno_id=901, usuario_id=ADMIN, valor=20, metodo="pix", motivo="Teste", idempotency_key="hoje-refund", criado_em=datetime.datetime(2026, 8, 17, 13)))
        db.commit()
    finally:
        db.close()
    client = TestClient(app)
    headers = auth_headers(client)
    response = client.get("/relatorios/hoje", headers=headers)
    assert response.status_code == 200, response.text
    result = response.json()
    report = client.get("/relatorios/visao-geral?data_inicio=2026-08-17&data_fim=2026-08-17", headers=headers).json()
    assert result["hoje"]["recebido"] == report["faturamento_total"] == 130
    assert result["hoje"]["pedidos"] == report["total_pedidos"] == 1
    assert result["hoje"]["ticket_medio"] == report["ticket_medio"] == 130
    assert result["corte_local"].startswith("2026-08-17T12:00:00")
    assert result["ritmo"]["mediana"] is None
    assert result["fuso"] == str(OPERATIONAL_TIMEZONE)
    assert result["ativacao"] is None
    assert sum(row["valor"] for row in result["mes"]["origens"]) == result["mes"]["recebido"]
    assert {row["id"]: row["valor"] for row in result["mes"]["origens"]} == {"cardapio": 80, "balcao": 50, "desconhecida": 580}
    assert {row["id"]: row["valor"] for row in result["mes"]["pagamentos"]} == {"pix": 660, "dinheiro": 50}
    detail = client.get("/comandas/estatisticas/geral?data_inicio=2026-08-01&data_fim=2026-08-17&incluir_origens=true", headers=headers).json()
    assert {row["id"]: row["liquido"] for row in detail["origens_detalhe"]} == {"cardapio":80, "balcao":50, "desconhecida":580}
    assert sum(row["liquido"] for row in detail["origens_detalhe"]) == detail["vendas_liquidas"]


def test_hoje_without_previous_base_uses_null_and_no_mock_data(monkeypatch):
    from app.services import financial_read
    from app.timezone_utils import OPERATIONAL_TIMEZONE
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: datetime.datetime(2026, 8, 17, 12, 0, tzinfo=OPERATIONAL_TIMEZONE))
    client = TestClient(app)
    result = client.get("/relatorios/hoje", headers=auth_headers(client))
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["hoje"] == {"recebido": 0, "pedidos": 0, "ticket_medio": 0}
    assert data["ritmo"]["mediana"] is None
    assert data["ativacao"] == {"catalogo": False, "horarios": False, "pagamento": False}


def test_hoje_financial_requires_reports_entitlement_and_role():
    db = TestingSessionLocal()
    try:
        db.query(Restaurante).filter_by(id=TENANT).update({"plano": "pocket"})
        db.commit()
    finally:
        db.close()
    client = TestClient(app)
    headers = auth_headers(client)
    restricted = client.get("/relatorios/hoje", headers=headers)
    assert restricted.status_code == 200
    assert restricted.json()["financeiro_disponivel"] is False
    assert "hoje" not in restricted.json() and "mes" not in restricted.json()
    db = TestingSessionLocal()
    try:
        db.query(Restaurante).filter_by(id=TENANT).update({"plano": "bistro"})
        db.query(Usuario).filter_by(id=ADMIN).update({"role": "garcom", "cargo": "garcom"})
        db.commit()
    finally:
        db.close()
    assert client.get("/relatorios/hoje", headers=auth_headers(client)).status_code == 403


def test_hoje_month_is_calendar_month_and_goal_is_optional(monkeypatch):
    from app.services import financial_read
    from app.models import ConfiguracaoRestaurante
    from app.timezone_utils import OPERATIONAL_TIMEZONE
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: datetime.datetime(2026, 3, 31, 12, 0, tzinfo=OPERATIONAL_TIMEZONE))
    db = TestingSessionLocal()
    try:
        add_turn(db, 991, datetime.datetime(2026, 2, 28, 12))
        add_account(db, "att-mes1", 991, ["cmd-mes1"])
        add_account(db, "att-mes2", 992, ["cmd-mes2"])
        add_payment(db, "mes-old-before", 991, "cmd-mes1", 40, datetime.datetime(2026, 2, 28, 14))
        add_payment(db, "mes-old-after", 991, "cmd-mes1", 400, datetime.datetime(2026, 2, 28, 18))
        add_payment(db, "mes-current", 991, "cmd-mes2", 100, datetime.datetime(2026, 3, 2, 15))
        db.add(ConfiguracaoRestaurante(restaurante_id=TENANT, meta_mensal=200))
        db.commit()
    finally:
        db.close()
    client = TestClient(app)
    result = client.get("/relatorios/hoje", headers=auth_headers(client)).json()
    assert result["mes"]["recebido"] == 100
    assert result["mes_anterior"]["recebido"] == 40
    assert result["mes_anterior"]["fim"] == "2026-02-28"
    assert result["mes"]["variacao_recebido_pct"] == 150
    assert result["mes"]["meta"] == {"valor": 200, "percentual": 50}
    assert sum(row["total"] for row in result["mes"]["dias"]) == 100


def test_hoje_operation_has_tenant_scoped_stock_without_false_activation():
    from app.models import Insumo
    db = TestingSessionLocal()
    try:
        db.add(Restaurante(id=TENANT + 1, nome="Outro tenant sintético", plano="bistro"))
        db.flush()
        db.add_all([
            Insumo(id="hoje-stock-low", restaurante_id=TENANT, nome="Insumo QA", estoque_atual=1, estoque_minimo=2),
            Insumo(id="hoje-stock-good", restaurante_id=TENANT, nome="Insumo QA bom", estoque_atual=5, estoque_minimo=2),
            Insumo(id="hoje-stock-other", restaurante_id=TENANT + 1, nome="Outro QA", estoque_atual=0, estoque_minimo=2),
        ])
        db.commit()
    finally:
        db.close()
    client = TestClient(app)
    response = client.get("/relatorios/hoje", headers=auth_headers(client))
    assert response.status_code == 200, response.text
    assert response.json()["alertas"] == [{"id":"estoque_minimo","quantidade":1}]
    assert response.json()["ativacao"] is not None


def test_hoje_pacing_uses_only_same_weekday_same_local_hour(monkeypatch):
    from app.services import financial_read
    from app.timezone_utils import OPERATIONAL_TIMEZONE
    now = datetime.datetime(2026, 8, 17, 12, 0, tzinfo=OPERATIONAL_TIMEZONE)
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: now)
    db = TestingSessionLocal()
    try:
        add_turn(db, 998, datetime.datetime(2026, 7, 1, 12))
        add_account(db, "att-ritmo", 998, ["cmd-ritmo"])
        for index, value in enumerate([70, 90, 110, 130], 1):
            day = now.date() - datetime.timedelta(weeks=index)
            add_payment(db, f"ritmo-{index}", 998, "cmd-ritmo", value, datetime.datetime.combine(day, datetime.time(14)))
            # Same weekday but later than 12h local; must be excluded.
            add_payment(db, f"ritmo-tarde-{index}", 998, "cmd-ritmo", 1000, datetime.datetime.combine(day, datetime.time(16)))
            # Sunday, not a comparable day.
            add_payment(db, f"ritmo-domingo-{index}", 998, "cmd-ritmo", 500, datetime.datetime.combine(day - datetime.timedelta(days=1), datetime.time(14)))
        db.commit()
    finally:
        db.close()
    client = TestClient(app)
    response = client.get("/relatorios/hoje", headers=auth_headers(client))
    assert response.status_code == 200, response.text
    pacing = response.json()["ritmo"]
    assert pacing["amostras"] == 4
    assert pacing["mediana"] == 100
    assert pacing["p25"] == 85
    assert pacing["p75"] == 115
    assert pacing["metodo"] == "mesmo_dia_semana_mesmo_horario"
    curve = {point["minuto"]: point for point in pacing["curva"]}
    assert curve[0]["mediana"] == 0
    assert curve[720]["mediana"] == 100
    assert curve[720]["recebido"] == 0
    assert curve[960]["mediana"] == 1100
    assert curve[960]["recebido"] is None  # Hoje não tem dados futuros.
    assert curve[1440]["mediana"] == 1100
    assert len(curve) == 7
    hourly = {p["minuto"]: p for p in pacing["curva_horaria"]}
    assert list(hourly) == list(range(0, 1441, 60))
    assert all(hourly[minute] == point for minute, point in curve.items())
    assert hourly[660]["mediana"] == 0
    assert hourly[780]["recebido"] is None

    monkeypatch.setattr(financial_read, "get_operational_now", lambda: now.replace(minute=17))
    pacing = client.get("/relatorios/hoje", headers=auth_headers(client)).json()["ritmo"]
    assert len(pacing["curva"]) == 8
    assert len(pacing["curva_horaria"]) == 26
    cut = pacing["curva_horaria"][13]
    assert cut["minuto"] == 737 and cut["mediana"] == pacing["mediana"] == 100
    assert cut["recebido"] == 0
    assert all(row["recebido"] is None for row in pacing["curva_horaria"][14:])


def test_hoje_and_reports_share_eight_weeks_and_fractional_month_goal(monkeypatch):
    from app.services import financial_read
    from app.models import ConfiguracaoRestaurante
    from app.timezone_utils import OPERATIONAL_TIMEZONE
    now = datetime.datetime(2026, 8, 17, 12, 0, tzinfo=OPERATIONAL_TIMEZONE)
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: now)
    with TestingSessionLocal() as db:
        db.add(ConfiguracaoRestaurante(restaurante_id=TENANT, meta_mensal=3100))
        add_account(db, "att-goal", 700, ["cmd-goal"])
        for offset in [0, 1, 2, 3, 4, 5, 6, 7, 56, 57]:
            stamp = datetime.datetime(2026, 8, 17, 12) - datetime.timedelta(days=offset)
            add_turn(db, 700 + offset, stamp)
            if offset != 7:  # Turno comprovado sem recebimento.
                add_payment(db, f"goal-{offset}", 700 + offset, "cmd-goal", 100, stamp)
        add_payment(db, "goal-after", 700, "cmd-goal", 999, datetime.datetime(2026, 8, 17, 16))
        db.add(Restaurante(id=TENANT + 1, nome="QA ano", plano="bistro"))
        db.flush()
        db.add(CaixaTurno(id=812, restaurante_id=TENANT + 1, aberto_por_id=ADMIN,
                         aberto_em=datetime.datetime(2026, 8, 2, 12), saldo_inicial=0, status="fechado"))
        db.commit()
    client = TestClient(app)
    headers = auth_headers(client)
    data = client.get("/relatorios/hoje", headers=headers).json()
    month = data["mes"]
    history = month["historico"]
    assert len(history) == 8
    assert history[0]["data"] == "2026-06-22"
    assert history[1] == {"data": "2026-08-10", "aberto": True, "total": 0, "quantidade_pedidos": 0}
    assert history[-1]["data"] == "2026-08-16"
    for a, b in [("2026-08-01", "2026-08-17"), ("2026-08-13", "2026-08-14"), ("2025-01-01", "2025-01-01")]:
        resp = client.get(f"/relatorios/visao-geral?data_inicio={a}&data_fim={b}", headers=headers)
        assert resp.status_code == 200, resp.text
        report = resp.json()
        assert report["meta_historico"] == history
        assert report["meta_realizada"] == month["recebido"] == 700
        assert report["meta_quantidade_pedidos"] == month["pedidos"] == 1
        assert report["corte_local"] == data["corte_local"]
        assert report["meta_projecao"] == round(700 * 31 / 16.5, 2)
        assert report["meta_media_diaria_necessaria"] == round(2400 / 14.5, 2)
        if a == "2026-08-13":
            assert report["comparativo_anterior"]["faturamento_anterior"] == 200
            assert report["comparativo_anterior"]["pedidos_anteriores"] == 1


def test_activity_history_bounded_reads_and_no_projection_before_seven_days(monkeypatch):
    from sqlalchemy import event
    from app.services import financial_read
    from app.timezone_utils import OPERATIONAL_TIMEZONE
    now = datetime.datetime(2026, 8, 7, 12, 15, tzinfo=OPERATIONAL_TIMEZONE)
    monkeypatch.setattr(financial_read, "get_operational_now", lambda: now)
    with TestingSessionLocal() as db:
        for offset in range(56):
            add_turn(db, 900 + offset, datetime.datetime(2026, 8, 6, 12) - datetime.timedelta(days=offset))
        add_account(db, "att-open", 900, ["cmd-open"])
        add_payment(db, "open-payment", 900, "cmd-open", 40, datetime.datetime(2026, 8, 6, 13))
        db.commit()
        snapshot = financial_read.load_financial_snapshot(db, TENANT, "2026-08-01", "2026-08-07")
        queries = []

        def collect(conn, cursor, statement, *args):
            queries.append(statement)

        event.listen(engine, "before_cursor_execute", collect)
        try:
            _, summary = financial_read.report_activity(
                db, TENANT, snapshot, datetime.date(2026, 7, 25), datetime.date(2026, 7, 31), 1000)
        finally:
            event.remove(engine, "before_cursor_execute", collect)
    assert len(queries) == 3
    assert len(summary["meta_historico"]) == 56
    assert summary["meta_projecao"] is None
    assert summary["meta_realizada"] == 40


def test_hoje_exposes_only_actionable_pix_work_without_recounting_receipts(monkeypatch):
    from app.models import OnlinePaymentIntent
    from app.security import PERMISSION_ROLES

    now = datetime.datetime.now(datetime.timezone.utc)
    oldest = now - datetime.timedelta(hours=2)
    with TestingSessionLocal() as db:
        # Operational exceptions are not an advanced sales report.
        db.query(Restaurante).filter_by(id=TENANT).update({"plano": "pocket"})
        db.query(Usuario).filter_by(id=ADMIN).update({"role": "caixa", "cargo": "caixa"})
        add_turn(db, 1, now - datetime.timedelta(hours=9))
        add_turn(db, 2, now - datetime.timedelta(minutes=30), status="aberto")
        for number, provider, shift, created in (
            (41, "direct_pix", 1, oldest),
            (42, "direct_pix", 2, now),
            (43, "pagbank", 2, now),
        ):
            order = f"order-{number}"
            db.add(Comanda(id=order, restaurante_id=TENANT, garcom_id=ADMIN, tipo="Delivery",
                           numero_pedido=number, valor_pago=0, fechada=False))
            db.flush()
            db.add(OnlinePaymentIntent(
                restaurante_id=TENANT, comanda_id=order, turno_id=shift, provider=provider,
                created_at=created, status="pending", method="pix", amount=12.34,
                idempotency_key=order, external_payment_id=f"external-{number}",
                expires_at=now + datetime.timedelta(minutes=10),
            ))
        db.commit()

    client = TestClient(app)
    headers = auth_headers(client)
    data = client.get("/relatorios/hoje", headers=headers).json()
    assert data["financeiro_disponivel"] is False
    assert "hoje" not in data and "mes" not in data
    review = data["pix_review"]
    assert review == {"count": 2, "current_count": 1, "previous_count": 1, "oldest_at": oldest.isoformat()}
    queue = client.get("/payments/pending-review?actionable_only=true&include_resolved=false", headers=headers)
    assert queue.status_code == 200
    assert review["count"] == len(queue.json()["items"])
    with monkeypatch.context() as scope:
        scope.setattr("app.security.PERMISSION_ROLES", {**PERMISSION_ROLES, "caixa:operar": frozenset({"admin", "gerente"})})
        restricted = client.get("/relatorios/hoje", headers=headers)
        assert restricted.status_code == 200
        assert "pix_review" not in restricted.json()

    with TestingSessionLocal() as db:
        db.query(OnlinePaymentIntent).filter_by(restaurante_id=TENANT, provider="direct_pix").update(
            {"status": "cancelled"}
        )
        db.commit()
    quiet = client.get("/relatorios/hoje", headers=headers)
    assert quiet.status_code == 200
    assert "pix_review" not in quiet.json()


def test_report_partitions_gross_pix_by_applied_source_and_verified_provider_fee_only():
    from app.models import OnlinePaymentIntent
    from app.online_order_control_models import OnlineOrderOperationalAudit as Audit
    from app.services.online_payments.provider_evidence import AMOUNTS

    paid = datetime.datetime(2026, 8, 17, 3, 1)
    with TestingSessionLocal() as db:
        add_turn(db, 1, paid - datetime.timedelta(hours=2))
        for number, provider in enumerate(("mercado_pago", "mercado_pago", "pagbank", "direct_pix", None), 1):
            order = f"order-{number}"
            add_account(db, f"att-{number}", number, [order])
            payment = add_payment(db, f"payment-{number}", 1, order, 10.01, paid)
            if provider:
                db.add(OnlinePaymentIntent(
                    id=f"intent-{number}", restaurante_id=TENANT, comanda_id=order, turno_id=1,
                    pagamento_id=payment.id, provider=provider, method="pix", status="approved",
                    amount=payment.valor, approved_at=paid - datetime.timedelta(minutes=2),
                    idempotency_key=order, marketplace_fee=0.48,
                ))
        for rid, identity, net in ((TENANT, 1, "9.70"), (TENANT + 1, 2, "9.70"), (TENANT, 2, "9.69")):
            db.add(Audit(
                restaurante_id=rid, action=AMOUNTS, reason="Tarifa comprovada na fixture",
                after_data=dict(intent_id=f"intent-{identity}", comanda_id=f"order-{identity}",
                                provider="mercado_pago", fee_amount="0.31", net_amount=net),
            ))
        db.commit()

    client = TestClient(app)
    headers = auth_headers(client)
    url = "/comandas/estatisticas/geral?data_inicio=2026-08-17&data_fim=2026-08-17"
    assert "pix_por_provedor" not in client.get(url, headers=headers).json()
    report = client.get(url + "&incluir_origens=true", headers=headers).json()
    rows = {row["provider"]: row for row in report["pix_por_provedor"]}
    assert report["breakdown_bruto"]["pix"] == 50.05
    assert report["vendas_liquidas"] == 50.05
    assert rows["mercado_pago"] == dict(
        provider="mercado_pago", amount=20.02, count=2, fee_count=1, fee_amount=0.31, net_amount=9.70,
    )
    for key in ("pagbank", "direct_pix", None):
        assert rows[key] == dict(provider=key, amount=10.01, count=1, fee_count=0, fee_amount=None, net_amount=None)
