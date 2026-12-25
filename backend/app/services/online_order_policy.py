"""Política server-side para disponibilidade e taxa do cardápio online."""

from __future__ import annotations

from dataclasses import dataclass
import datetime
import json
import re
from types import SimpleNamespace
import unicodedata
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.orm import object_session, load_only
from sqlalchemy.orm.exc import UnmappedInstanceError

from ..models import CaixaTurno
from ..timezone_utils import get_operational_now


_DAY_INDEX = {
    "segunda": 0,
    "terca": 1,
    "quarta": 2,
    "quinta": 3,
    "sexta": 4,
    "sabado": 5,
    "domingo": 6,
}
_DAY_PATTERN = re.compile(
    r"\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)\b"
)
_TIME_PATTERN = re.compile(r"\b([01]?\d|2[0-3])(?::([0-5]\d))?h?\b")
_WEEKDAY_LABELS = (
    "segunda-feira",
    "terça-feira",
    "quarta-feira",
    "quinta-feira",
    "sexta-feira",
    "sábado",
    "domingo",
)


@dataclass(frozen=True)
class OnlineOrderPolicy:
    accepting_orders: bool
    delivery_enabled: bool
    pickup_enabled: bool
    reason: str | None = None
    source: str = "automatic"
    # Internal request-local snapshot, never serialized in the public menu.
    cash_open_snapshot: bool | None = None
    indefinite_pause_snapshot: bool | None = None


def _normalize_text(value: Any) -> str:
    raw = unicodedata.normalize("NFD", str(value or ""))
    ascii_text = "".join(char for char in raw if unicodedata.category(char) != "Mn")
    return " ".join(
        ascii_text.casefold().replace("_", " ").replace("-feira", "").split()
    )


def _parse_days(value: Any) -> set[int]:
    normalized = _normalize_text(value)
    if not normalized:
        return set()
    if "todos os dias" in normalized or "todos dias" in normalized:
        return set(range(7))

    names = _DAY_PATTERN.findall(normalized)
    if not names:
        return set()

    indexes = [_DAY_INDEX[name] for name in names]
    if len(indexes) == 2 and re.search(r"\b(?:a|ate)\b", normalized):
        start, end = indexes
        days: set[int] = set()
        current = start
        for _ in range(7):
            days.add(current)
            if current == end:
                break
            current = (current + 1) % 7
        return days

    return set(indexes)


def _parse_hours(value: Any) -> list[tuple[datetime.time, datetime.time]] | None:
    normalized = _normalize_text(value)
    if not normalized:
        return None
    if any(word in normalized for word in ("fechado", "nao abre", "indisponivel")):
        return []
    if normalized in {"24h", "24 horas", "24hrs", "24 hrs"}:
        return [(datetime.time.min, datetime.time.max)]

    matches = _TIME_PATTERN.findall(normalized)
    if len(matches) < 2:
        return None

    times = [
        datetime.time(hour=int(hour), minute=int(minute or 0))
        for hour, minute in matches
    ]
    intervals: list[tuple[datetime.time, datetime.time]] = []
    for index in range(0, len(times) - 1, 2):
        intervals.append((times[index], times[index + 1]))
    return intervals or None


def _decode_structured_schedule(schedule: Any) -> Any:
    if not isinstance(schedule, str):
        return schedule
    try:
        return json.loads(schedule)
    except (TypeError, ValueError, json.JSONDecodeError):
        return schedule


def _schedule_entries(schedule: Any) -> list[tuple[Any, Any]]:
    schedule = _decode_structured_schedule(schedule)
    if isinstance(schedule, dict):
        return list(schedule.items())
    if not isinstance(schedule, list):
        return []

    entries: list[tuple[Any, Any]] = []
    for item in schedule:
        if not isinstance(item, dict):
            continue
        days = item.get("days", item.get("dias"))
        hours = item.get("hours", item.get("horas", item.get("horario")))
        entries.append((days, hours))
    return entries


def schedule_is_open(
    schedule: Any,
    *,
    now: datetime.datetime | None = None,
) -> bool | None:
    """Retorna True/False para agenda válida e None quando não há agenda interpretável.

    Intervalos que atravessam a meia-noite são avaliados também pelo dia anterior,
    por exemplo segunda 18:00-02:00 continua aberto terça às 01:00.
    """

    local_now = now or get_operational_now()
    weekday = local_now.weekday()
    previous_weekday = (weekday - 1) % 7
    current_time = local_now.timetz().replace(tzinfo=None)
    parsed_any = False

    for days_raw, hours_raw in _schedule_entries(schedule):
        days = _parse_days(days_raw)
        intervals = _parse_hours(hours_raw)
        if not days or intervals is None:
            continue
        parsed_any = True

        for start, end in intervals:
            if start <= end:
                if weekday in days and start <= current_time <= end:
                    return True
                continue

            if weekday in days and current_time >= start:
                return True
            if previous_weekday in days and current_time <= end:
                return True

    return False if parsed_any else None


def next_schedule_opening(
    schedule: Any,
    *,
    now: datetime.datetime | None = None,
) -> datetime.datetime | None:
    """Retorna a próxima abertura configurada no fuso operacional.

    A agenda é informativa: esta projeção não libera nem bloqueia pedidos.
    """
    local_now = now or get_operational_now()
    candidates: list[datetime.datetime] = []

    for days_raw, hours_raw in _schedule_entries(schedule):
        days = _parse_days(days_raw)
        intervals = _parse_hours(hours_raw)
        if not days or not intervals:
            continue

        for offset in range(8):
            candidate_date = (local_now + datetime.timedelta(days=offset)).date()
            if candidate_date.weekday() not in days:
                continue
            for start, _end in intervals:
                candidate = datetime.datetime.combine(
                    candidate_date,
                    start,
                    tzinfo=local_now.tzinfo,
                )
                if candidate > local_now:
                    candidates.append(candidate)

    return min(candidates) if candidates else None


def next_schedule_opening_label(
    schedule: Any,
    *,
    now: datetime.datetime | None = None,
) -> str | None:
    local_now = now or get_operational_now()
    opening = next_schedule_opening(schedule, now=local_now)
    if opening is None:
        return None

    days_ahead = (opening.date() - local_now.date()).days
    time_label = opening.strftime("%H:%M")
    if days_ahead == 0:
        return f"hoje às {time_label}"
    if days_ahead == 1:
        return f"amanhã às {time_label}"
    return f"{_WEEKDAY_LABELS[opening.weekday()]} às {time_label}"


def _restaurant_session(restaurante: Any):
    try:
        return object_session(restaurante)
    except UnmappedInstanceError:
        return None


def _infer_open_cash_shift(restaurante: Any) -> bool:
    """Detecta turno aberto quando o restaurante veio anexado a uma sessão ORM."""

    restaurante_id = getattr(restaurante, "id", None)
    if not restaurante_id:
        return False

    db = _restaurant_session(restaurante)
    if db is None:
        return False

    return db.query(CaixaTurno.id).filter(
        CaixaTurno.restaurante_id == restaurante_id,
        CaixaTurno.status == "aberto",
    ).first() is not None


def _infer_emergency_pause(restaurante: Any, *, now: datetime.datetime | None = None) -> bool:
    """Consulta a pausa operacional dedicada sem alterar estado.

    O motivo interno não é propagado ao público. A política expõe somente uma
    mensagem neutra; o motivo e o ator ficam no controle/auditoria do tenant.
    """

    restaurante_id = getattr(restaurante, "id", None)
    if not restaurante_id:
        return False
    db = _restaurant_session(restaurante)
    if db is None:
        return False

    from ..online_order_control_models import OnlineOrderControl
    from .online_order_control import is_effectively_paused

    control = db.query(OnlineOrderControl).options(
        load_only(OnlineOrderControl.paused, OnlineOrderControl.pause_until, raiseload=True),
    ).filter(
        OnlineOrderControl.restaurante_id == restaurante_id,
    ).first()
    return is_effectively_paused(control, now=now)


def _infer_pause_and_cash_shift(
    restaurante: Any,
    *,
    include_cash_shift: bool,
    now: datetime.datetime | None = None,
) -> tuple[bool, bool | None, bool]:
    """Lê pausa operacional, pausa indefinida e turno em uma única consulta SQL."""

    restaurante_id = getattr(restaurante, "id", None)
    if not restaurante_id:
        return False, (False if include_cash_shift else None), False
    db = _restaurant_session(restaurante)
    if db is None:
        return False, (False if include_cash_shift else None), False

    from ..online_order_control_models import OnlineOrderControl
    from .online_order_control import is_effectively_paused

    paused_sq = (
        select(OnlineOrderControl.paused)
        .where(OnlineOrderControl.restaurante_id == restaurante_id)
        .limit(1)
        .scalar_subquery()
    )
    pause_until_sq = (
        select(OnlineOrderControl.pause_until)
        .where(OnlineOrderControl.restaurante_id == restaurante_id)
        .limit(1)
        .scalar_subquery()
    )
    if include_cash_shift:
        cash_open_expr = exists(
            select(CaixaTurno.id).where(
                CaixaTurno.restaurante_id == restaurante_id,
                CaixaTurno.status == "aberto",
            )
        )
        row = db.execute(select(paused_sq, pause_until_sq, cash_open_expr)).one()
        paused_val, pause_until_val, cash_open_val = row[0], row[1], bool(row[2])
    else:
        row = db.execute(select(paused_sq, pause_until_sq)).one()
        paused_val, pause_until_val, cash_open_val = row[0], row[1], None

    control = (
        SimpleNamespace(paused=paused_val, pause_until=pause_until_val)
        if paused_val is not None
        else None
    )
    return is_effectively_paused(control, now=now), cash_open_val, bool(paused_val and pause_until_val is None)


def evaluate_online_order_policy(
    restaurante: Any,
    configuracao: Any = None,
    *,
    modalidade: str | None = None,
    now: datetime.datetime | None = None,
    cash_open: bool | None = None,
    is_provisional: bool | None = None,
    is_scheduled: bool = False,
    scheduled_orders_enabled: bool | None = None,
    qa_token: str | None = None,
) -> OnlineOrderPolicy:
    """Calcula se o servidor aceita um novo pedido e qual taxa deve aplicar.

    O horário cadastrado é informativo para pedidos imediatos, que exigem turno
    de caixa aberto neste restaurante, inclusive com override legado Forçado Aberto.
    Pedidos agendados (``is_scheduled=True``) podem ser recebidos com caixa fechado
    somente quando a capability ``scheduled_orders`` está ativa e o horário futuro
    está dentro de ``horarios_funcionamento``; preparação provisória, fechamento
    manual, pausa operacional efetiva naquele horário e restrições de modalidade
    continuam bloqueando.

    Restaurantes em fase de preparação provisória têm a operação comercial
    bloqueada por padrão, impedindo que o cardápio público anuncie recebimento
    ativo enquanto o backend rejeita pedidos.

    Restrições específicas, como delivery desativado, continuam valendo mesmo
    com caixa aberto.
    """

    resolved_provisional = is_provisional
    db = _restaurant_session(restaurante)
    rest_id = getattr(restaurante, "id", None)
    if db is not None and rest_id is not None:
        from .restaurant_provisioning import (
            is_prepared_tenant_awaiting_commercial_release,
            is_provisional_preparation,
        )

        if resolved_provisional is None:
            resolved_provisional = is_provisional_preparation(
                db,
                rest_id,
                allow_qa=False,
                qa_token=qa_token,
            )
        if not resolved_provisional:
            resolved_provisional = is_prepared_tenant_awaiting_commercial_release(db, rest_id)

    if resolved_provisional is True:
        return OnlineOrderPolicy(
            accepting_orders=False,
            delivery_enabled=False,
            pickup_enabled=False,
            reason="Restaurante em fase de preparação. Operação comercial não liberada.",
            source="provisional_preparation",
        )

    override = _normalize_text(getattr(restaurante, "status_override", "automatico"))
    configured_delivery = (
        getattr(configuracao, "delivery_ativo", True)
        if configuracao is not None
        else True
    )
    delivery_enabled = configured_delivery is not False
    pickup_enabled = True
    is_forced_closed = "forcado fechado" in override or override == "fechado"

    emergency_paused, fetched_cash_open, indefinite_pause = _infer_pause_and_cash_shift(
        restaurante,
        include_cash_shift=(cash_open is None and not is_forced_closed),
        now=now,
    )

    snapshot = {
        "cash_open_snapshot": cash_open if cash_open is not None else fetched_cash_open,
        "indefinite_pause_snapshot": indefinite_pause,
    }

    if emergency_paused:
        return OnlineOrderPolicy(
            **snapshot,
            accepting_orders=False,
            delivery_enabled=delivery_enabled,
            pickup_enabled=pickup_enabled,
            reason="Pedidos temporariamente pausados. Tente novamente em alguns minutos.",
            source="operational_pause",
        )

    if is_forced_closed:
        return OnlineOrderPolicy(
            **snapshot,
            accepting_orders=False,
            delivery_enabled=delivery_enabled,
            pickup_enabled=pickup_enabled,
            reason="O restaurante está fechado para novos pedidos online no momento.",
            source="forced_closed",
        )

    cash_shift_open = (
        fetched_cash_open
        if cash_open is None and fetched_cash_open is not None
        else (_infer_open_cash_shift(restaurante) if cash_open is None else cash_open)
    )
    if not cash_shift_open:
        if not is_scheduled:
            return OnlineOrderPolicy(
                **snapshot,
                accepting_orders=False,
                delivery_enabled=delivery_enabled,
                pickup_enabled=pickup_enabled,
                reason="O estabelecimento está fechado até a abertura do caixa.",
                source="cash_closed",
            )

        resolved_scheduled_enabled = scheduled_orders_enabled
        if resolved_scheduled_enabled is None:
            if db is not None and rest_id is not None:
                from .capabilities import has_capability
                from .scheduled_orders import SCHEDULED_ORDERS_CAPABILITY

                resolved_scheduled_enabled = has_capability(
                    db,
                    rest_id,
                    SCHEDULED_ORDERS_CAPABILITY,
                )
            else:
                resolved_scheduled_enabled = False

        if not resolved_scheduled_enabled:
            return OnlineOrderPolicy(
                **snapshot,
                accepting_orders=False,
                delivery_enabled=delivery_enabled,
                pickup_enabled=pickup_enabled,
                reason="O estabelecimento está fechado até a abertura do caixa.",
                source="cash_closed",
            )

        schedule_open = schedule_is_open(
            getattr(restaurante, "horarios_funcionamento", None),
            now=now,
        )
        if schedule_open is None:
            return OnlineOrderPolicy(
                **snapshot,
                accepting_orders=False,
                delivery_enabled=delivery_enabled,
                pickup_enabled=pickup_enabled,
                reason="O estabelecimento está fechado até a abertura do caixa.",
                source="cash_closed",
            )
        if schedule_open is False:
            return OnlineOrderPolicy(
                **snapshot,
                accepting_orders=False,
                delivery_enabled=delivery_enabled,
                pickup_enabled=pickup_enabled,
                reason="Escolha um horário dentro do funcionamento do restaurante para agendar.",
                source="schedule_closed",
            )

    normalized_mode = _normalize_text(modalidade)
    if normalized_mode == "delivery" and not delivery_enabled:
        return OnlineOrderPolicy(
            **snapshot,
            accepting_orders=False,
            delivery_enabled=False,
            pickup_enabled=pickup_enabled,
            reason="O delivery está desativado para este restaurante.",
            source="delivery_disabled",
        )

    return OnlineOrderPolicy(
        **snapshot,
        accepting_orders=True,
        delivery_enabled=delivery_enabled,
        pickup_enabled=pickup_enabled,
        source="cash_open" if cash_shift_open else "scheduled_cash_closed",
    )


def accepts_scheduled_orders(
    restaurante: Any,
    *,
    policy: OnlineOrderPolicy | None = None,
    scheduled_orders_enabled: bool | None = None,
    cash_open: bool | None = None,
    now: datetime.datetime | None = None,
) -> bool:
    """Informa se o cardápio público pode oferecer agendamento sem vazar dados internos."""
    if policy is not None and policy.source == "provisional_preparation":
        return False

    override = _normalize_text(getattr(restaurante, "status_override", "automatico"))
    if "forcado fechado" in override or override == "fechado":
        return False

    db = _restaurant_session(restaurante)
    rest_id = getattr(restaurante, "id", None)
    resolved_enabled = scheduled_orders_enabled
    if resolved_enabled is None:
        if db is not None and rest_id is not None:
            from .capabilities import has_capability
            from .scheduled_orders import SCHEDULED_ORDERS_CAPABILITY

            resolved_enabled = has_capability(db, rest_id, SCHEDULED_ORDERS_CAPABILITY)
        else:
            resolved_enabled = False
    if not resolved_enabled:
        return False

    # Pausa indefinida (pause_until IS NULL) bloqueia também agendamentos.
    # Pausa temporária permite agendar para depois do término (validado no checkout).
    if policy is not None and policy.indefinite_pause_snapshot is not None:
        if policy.indefinite_pause_snapshot:
            return False
    elif db is not None and rest_id is not None:
        from ..online_order_control_models import OnlineOrderControl

        control = db.query(OnlineOrderControl).options(
            load_only(OnlineOrderControl.paused, OnlineOrderControl.pause_until, raiseload=True),
        ).filter(
            OnlineOrderControl.restaurante_id == rest_id,
        ).first()
        if control is not None and bool(control.paused) and control.pause_until is None:
            return False

    resolved_cash_open = cash_open
    if resolved_cash_open is None:
        if policy is not None and policy.cash_open_snapshot is not None:
            resolved_cash_open = policy.cash_open_snapshot
        elif policy is not None and policy.source == "cash_open":
            resolved_cash_open = True
        elif policy is not None and policy.source == "cash_closed":
            resolved_cash_open = False
        else:
            resolved_cash_open = _infer_open_cash_shift(restaurante)

    if not resolved_cash_open:
        local_now = now or get_operational_now()
        schedule = getattr(restaurante, "horarios_funcionamento", None)
        return (
            schedule_is_open(schedule, now=local_now) is True
            or next_schedule_opening(schedule, now=local_now) is not None
        )

    return True