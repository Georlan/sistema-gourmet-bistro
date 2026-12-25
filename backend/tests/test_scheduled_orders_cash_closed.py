"""Regressões para exceção controlada de pedidos agendados com caixa fechado."""

from __future__ import annotations

import datetime
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from app.database import Base, SessionLocal, current_restaurante_id, engine
from app.models import CaixaTurno, Comanda, Restaurante, Usuario
from app.online_order_control_models import OnlineOrderControl
from app.services.online_order_policy import (
    accepts_scheduled_orders,
    evaluate_online_order_policy,
)
from app.services.scheduled_orders import (
    release_due_scheduled_orders_in_session,
    schedule_order_in_session,
)

TZ = ZoneInfo("America/Fortaleza")
RESTAURANTE_ID = 910301
USUARIO_ID = "usuario-scheduled-cash-closed"
OPEN_SCHEDULE = [{"days": "Quinta", "hours": "18:30 - 23:30"}]
INSIDE_SCHEDULE = datetime.datetime(2026, 8, 27, 19, 0, tzinfo=TZ)  # Quinta 19:00
OUTSIDE_SCHEDULE = datetime.datetime(2026, 8, 27, 10, 0, tzinfo=TZ)  # Quinta 10:00


def _restaurant(*, status_override: str = "Automático", schedule=OPEN_SCHEDULE):
    return SimpleNamespace(
        id=RESTAURANTE_ID,
        status_override=status_override,
        horarios_funcionamento=schedule,
    )


def _config(*, delivery_ativo: bool = True):
    return SimpleNamespace(delivery_ativo=delivery_ativo)


def test_imediato_com_caixa_fechado_dentro_do_horario_continua_bloqueado():
    policy = evaluate_online_order_policy(
        _restaurant(),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        scheduled_orders_enabled=True,
    )
    assert policy.accepting_orders is False
    assert policy.source == "cash_closed"


def test_agendado_caixa_fechado_dentro_do_horario_com_capability_aceita():
    policy = evaluate_online_order_policy(
        _restaurant(),
        _config(),
        modalidade="delivery",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert policy.accepting_orders is True
    assert policy.source == "scheduled_cash_closed"


def test_agendado_caixa_fechado_fora_do_horario_bloqueia():
    policy = evaluate_online_order_policy(
        _restaurant(),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=OUTSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert policy.accepting_orders is False
    assert policy.source == "schedule_closed"


def test_agendado_caixa_fechado_sem_agenda_bloqueia():
    policy = evaluate_online_order_policy(
        _restaurant(schedule=[]),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert policy.accepting_orders is False
    assert policy.source == "cash_closed"


def test_agendado_caixa_fechado_sem_capability_bloqueia():
    policy = evaluate_online_order_policy(
        _restaurant(),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=False,
    )
    assert policy.accepting_orders is False
    assert policy.source == "cash_closed"


def test_agendado_respeita_forcado_fechado_e_preparacao_e_delivery_desativado():
    forced = evaluate_online_order_policy(
        _restaurant(status_override="Forçado Fechado"),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert forced.accepting_orders is False
    assert forced.source == "forced_closed"

    provisional = evaluate_online_order_policy(
        _restaurant(),
        _config(),
        modalidade="retirada",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_provisional=True,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert provisional.accepting_orders is False
    assert provisional.source == "provisional_preparation"

    delivery_off = evaluate_online_order_policy(
        _restaurant(),
        _config(delivery_ativo=False),
        modalidade="delivery",
        cash_open=False,
        now=INSIDE_SCHEDULE,
        is_scheduled=True,
        scheduled_orders_enabled=True,
    )
    assert delivery_off.accepting_orders is False
    assert delivery_off.source == "delivery_disabled"


def test_agendado_pausa_temporaria_vs_indefinida_e_nao_impressao_com_caixa_fechado():
    Base.metadata.create_all(bind=engine)
    token = current_restaurante_id.set(RESTAURANTE_ID)
    db = SessionLocal()
    try:
        db.query(OnlineOrderControl).filter(OnlineOrderControl.restaurante_id == RESTAURANTE_ID).delete()
        db.query(CaixaTurno).filter(CaixaTurno.restaurante_id == RESTAURANTE_ID).delete()
        db.query(Comanda).filter(Comanda.restaurante_id == RESTAURANTE_ID).delete()
        db.query(Usuario).filter(Usuario.id == USUARIO_ID).delete()
        db.query(Restaurante).filter(Restaurante.id == RESTAURANTE_ID).delete()
        db.commit()

        restaurante = Restaurante(
            id=RESTAURANTE_ID,
            nome="Restaurante Agendamento Teste",
            slug=f"agendamento-teste-{RESTAURANTE_ID}",
            status_override="Automático",
            horarios_funcionamento=OPEN_SCHEDULE,
        )
        user = Usuario(
            id=USUARIO_ID,
            restaurante_id=RESTAURANTE_ID,
            nome="Operador",
            email=f"op-{RESTAURANTE_ID}@koma.local",
            cargo="admin",
            status="ativo",
        )
        control = OnlineOrderControl(
            restaurante_id=RESTAURANTE_ID,
            paused=True,
            pause_reason="Cozinha cheia",
            pause_until=INSIDE_SCHEDULE - datetime.timedelta(minutes=15),
        )
        db.add_all([restaurante, user, control])
        db.commit()

        # Pausa temporária vencida antes do horário agendado permite agendar.
        temp_policy = evaluate_online_order_policy(
            restaurante,
            _config(),
            modalidade="retirada",
            now=INSIDE_SCHEDULE,
            is_scheduled=True,
            scheduled_orders_enabled=True,
        )
        assert temp_policy.accepting_orders is True
        assert temp_policy.source == "scheduled_cash_closed"

        # Cardápio público anuncia agendamento com caixa fechado + pausa temporária.
        public_policy = evaluate_online_order_policy(
            restaurante,
            _config(),
            now=INSIDE_SCHEDULE - datetime.timedelta(minutes=30),
            scheduled_orders_enabled=True,
        )
        assert public_policy.accepting_orders is False
        assert accepts_scheduled_orders(
            restaurante,
            policy=public_policy,
            scheduled_orders_enabled=True,
            now=INSIDE_SCHEDULE - datetime.timedelta(minutes=30),
        ) is True

        # Pausa temporária + Forçado Fechado: continua bloqueando agendamento público.
        restaurante.status_override = "Forçado Fechado"
        assert accepts_scheduled_orders(
            restaurante,
            policy=public_policy,
            scheduled_orders_enabled=True,
            now=INSIDE_SCHEDULE - datetime.timedelta(minutes=30),
        ) is False
        restaurante.status_override = "Automático"

        # Pausa temporária + caixa fechado + sem agenda: bloqueia agendamento público.
        restaurante.horarios_funcionamento = []
        assert accepts_scheduled_orders(
            restaurante,
            policy=public_policy,
            scheduled_orders_enabled=True,
            now=INSIDE_SCHEDULE - datetime.timedelta(minutes=30),
        ) is False
        restaurante.horarios_funcionamento = OPEN_SCHEDULE

        # Pausa indefinida bloqueia tanto o checkout quanto o anúncio público.
        control.pause_until = None
        db.commit()
        indef_policy = evaluate_online_order_policy(
            restaurante,
            _config(),
            modalidade="retirada",
            now=INSIDE_SCHEDULE,
            is_scheduled=True,
            scheduled_orders_enabled=True,
        )
        assert indef_policy.accepting_orders is False
        assert indef_policy.source == "operational_pause"
        assert accepts_scheduled_orders(
            restaurante,
            policy=indef_policy,
            scheduled_orders_enabled=True,
            now=INSIDE_SCHEDULE,
        ) is False

        # Com caixa fechado, agendar não imprime na chegada.
        control.paused = False
        db.commit()
        comanda = Comanda(
            id=f"cmd-sched-closed-{RESTAURANTE_ID}",
            restaurante_id=RESTAURANTE_ID,
            garcom_id=USUARIO_ID,
            identificador="Cliente Teste",
            tipo="Retirada",
            numero_pedido=101,
            fechada=False,
        )
        db.add(comanda)
        db.flush()

        target = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=2)
        with (
            patch("app.services.scheduled_orders.has_capability", return_value=True),
            patch("app.services.scheduled_orders._publish_created_event"),
            patch("app.services.scheduled_orders.print_scheduled_order_in_session") as print_mock,
            patch("app.services.online_order_control.auto_accept_online_order_if_enabled"),
        ):
            schedule_order_in_session(
                db,
                restaurante_id=RESTAURANTE_ID,
                comanda_id=comanda.id,
                scheduled_for=target,
            )
            print_mock.assert_not_called()

        # Mesmo após vencer o horário, sem caixa aberto mantém released_at=NULL (não perde impressão).
        from app.scheduled_models import ScheduledOrder
        sched_row = db.query(ScheduledOrder).filter(
            ScheduledOrder.restaurante_id == RESTAURANTE_ID,
            ScheduledOrder.comanda_id == comanda.id,
        ).one()
        sched_row.scheduled_for = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)
        db.flush()
        with patch("app.services.scheduled_orders.print_scheduled_order_in_session") as print_mock:
            released_closed = release_due_scheduled_orders_in_session(db, restaurante_id=RESTAURANTE_ID)
            assert released_closed == 0
            assert sched_row.released_at is None
            print_mock.assert_not_called()

        # Com caixa aberto, a impressão ocorre na chegada e libera o vencido pendente.
        turno = CaixaTurno(
            restaurante_id=RESTAURANTE_ID,
            aberto_por_id=USUARIO_ID,
            status="aberto",
            saldo_inicial=0.0,
        )
        comanda_open = Comanda(
            id=f"cmd-sched-open-{RESTAURANTE_ID}",
            restaurante_id=RESTAURANTE_ID,
            garcom_id=USUARIO_ID,
            identificador="Cliente Teste 2",
            tipo="Retirada",
            numero_pedido=102,
            fechada=False,
        )
        db.add_all([turno, comanda_open])
        db.flush()
        with (
            patch("app.services.scheduled_orders.has_capability", return_value=True),
            patch("app.services.scheduled_orders._publish_created_event"),
            patch("app.services.scheduled_orders.print_scheduled_order_in_session") as print_mock,
            patch("app.services.online_order_control.auto_accept_online_order_if_enabled"),
        ):
            schedule_order_in_session(
                db,
                restaurante_id=RESTAURANTE_ID,
                comanda_id=comanda_open.id,
                scheduled_for=target,
            )
            print_mock.assert_called_once()
    finally:
        db.rollback()
        db.close()
        current_restaurante_id.reset(token)
