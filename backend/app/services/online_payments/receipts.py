"""Leitura de Pix por intenção, sem consultar o PSP ou reclassificar vendas antigas."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import Numeric, and_, case, cast, func, or_, select, true
from sqlalchemy.orm import Session

from ...config import settings
from ...financial_models import PagamentoEstorno as Estorno
from ...models import (
    CaixaTurno,
    Comanda,
    Lancamento,
    Pagamento,
    RestaurantDirectPixConfig,
    Usuario,
)
from ...models import OnlinePaymentIntent as Intent
from ...models import RestaurantPaymentAccount as Account
from ...online_payment_refund_models import OnlinePaymentRefund as Refund
from ...timezone_utils import (
    OPERATIONAL_TIMEZONE,
    get_operational_now,
    operational_day_bounds_utc,
    to_database_utc,
    to_operational_local_time,
)
from .provider_evidence import provider_amounts
from .service import OnlinePaymentService

EXPORT_LIMIT = 10_000
PROVIDERS = ("pagbank", "mercado_pago", "direct_pix")
CHANNELS = {"cardapio": "Cardápio online", "caixa": "Caixa", "garcom": "Garçom", "smartpos": "SmartPOS"}
MONEY = Numeric(20, 2, asdecimal=True)


class ReceiptFilter(BaseModel):
    period: Literal["today", "shift", "7d", "30d", "custom"] = "today"
    start: date | None = None
    end: date | None = None
    provider: Literal["mercado_pago", "pagbank", "direct_pix"] | None = None
    status: (
        Literal[
            "created",
            "pending",
            "approved",
            "rejected",
            "cancelled",
            "expired",
            "error",
            "awaiting",
            "refunded",
        ]
        | None
    ) = None
    comanda_id: str | None = Field(default=None, min_length=1, max_length=128)
    order_number: int | None = Field(default=None, ge=1, le=2147483647)


def _iso(value):
    return to_operational_local_time(value).isoformat() if value else None


def _mask(value):
    if not value or len(value) <= 4:
        return None
    tail = value[-4:]
    return f"••••{tail}" if tail.isascii() and tail.isalnum() else None


def applied_pix_predicate():
    return and_(
        Intent.status == "approved",
        Intent.approved_at.isnot(None),
        Pagamento.id == Intent.pagamento_id,
        Pagamento.restaurante_id == Intent.restaurante_id,
        Pagamento.comanda_id == Intent.comanda_id,
        Pagamento.turno_id == Intent.turno_id,
        Pagamento.metodo == "pix",
        Pagamento.status == "aprovado",
        Pagamento.valor == Intent.amount,
    )


def connection(db: Session, rid: int):
    # A mesma decisão de disponibilidade do cardápio, sem refresh OAuth ou locks.
    enabled, _, manual = OnlinePaymentService.public_payment_capabilities(db, rid, include_direct=True)
    direct = (
        select(RestaurantDirectPixConfig.restaurante_id)
        .where(
            RestaurantDirectPixConfig.restaurante_id == rid,
            RestaurantDirectPixConfig.enabled.is_(True),
        )
        .exists()
    )
    accounts = db.execute(
        select(Account.provider, Account.provider_user_id, Account.status, direct)
        .where(Account.restaurante_id == rid)
        .order_by(Account.updated_at.desc())
    ).all()
    has_direct = accounts[0][3] if accounts else db.scalar(select(direct))
    active = [a for a in accounts if a.status == "active"]
    account = provider = last = None
    state = "disconnected"
    if len(active) + int(has_direct) > 1:
        state = "incomplete"
    elif has_direct:
        provider, state = "direct_pix", "manual" if manual else "incomplete"
    elif active:
        provider, account = active[0].provider, _mask(active[0].provider_user_id)
        state = "active" if enabled and settings.KOMA_PUBLIC_API_URL else "incomplete"
    elif accounts and accounts[0].status == "error":
        provider, state = accounts[0].provider, "error"
    if provider:
        last = db.scalar(
            select(func.max(Intent.approved_at))
            .select_from(Intent)
            .join(Pagamento, applied_pix_predicate())
            .where(
                Intent.restaurante_id == rid,
                Intent.method == "pix",
                Intent.provider == provider,
            )
        )
    return {"provider": provider, "state": state, "account": account, "last_confirmation_at": _iso(last)}


def _period(db, rid, filters):
    if filters.period == "shift":
        shift_id = db.scalar(
            select(CaixaTurno.id)
            .where(
                CaixaTurno.restaurante_id == rid,
                CaixaTurno.status == "aberto",
            )
            .order_by(CaixaTurno.id.desc())
            .limit(1)
        )
        if shift_id is None:
            raise HTTPException(409, "Não há turno aberto. Escolha outro período.")
        # O recebimento pertence ao turno original. A devolução tem turno próprio.
        return Intent.turno_id == shift_id, Intent.turno_id == shift_id, Estorno.turno_id == shift_id

    if filters.period == "custom":
        start, end = filters.start, filters.end
        if not start or not end or not 0 <= (end - start).days < 366 or end == date.max:
            raise HTTPException(422, "Informe um intervalo válido de até 366 dias.")
    else:
        end = get_operational_now().date()
        start = end - timedelta(days={"today": 0, "7d": 6, "30d": 29}[filters.period])
    lo, hi = operational_day_bounds_utc(start)[0], operational_day_bounds_utc(end)[1]

    def within(column, *, legacy=False):
        lower, upper = (to_database_utc(lo), to_database_utc(hi)) if legacy else (lo, hi)
        return and_(column >= lower, column < upper)

    # Evento local imutável. Se a confirmação já foi persistida e o lançamento
    # ainda não existe, a atualização da reserva registra a confirmação remota.
    refund = or_(
        within(Estorno.criado_em, legacy=True), and_(Refund.estorno_id.is_(None), within(Refund.updated_at))
    )
    return within(Intent.created_at), within(Intent.approved_at), refund


def _refunds(rid, refunded):
    return (
        select(
            Refund.intent_id,
            Refund.pagamento_id,
            Refund.provider,
            cast(Refund.amount, MONEY).label("amount"),
            Refund.updated_at,
            Estorno.criado_em,
            Estorno.usuario_id,
            refunded.label("in_period"),
        )
        .outerjoin(
            Estorno,
            and_(
                Estorno.restaurante_id == rid,
                Estorno.id == Refund.estorno_id,
                Estorno.pagamento_id == Refund.pagamento_id,
            ),
        )
        .where(Refund.restaurante_id == rid, Refund.status == "confirmed")
        .cte("refunds")
    )


def _statement(db, rid, filters, offset, limit, detail_only):
    created, approved, refunded = _period(db, rid, filters)
    events = _refunds(rid, refunded)
    # Uma linha por intenção antes do LIMIT e de qualquer soma de recebimentos.
    refunds = (
        select(
            events.c.intent_id,
            events.c.pagamento_id,
            events.c.provider,
            func.count().label("all_count"),
            func.count().filter(events.c.in_period).label("refund_count"),
            func.sum(events.c.amount).filter(events.c.in_period).label("refund_amount"),
        )
        .group_by(events.c.intent_id, events.c.pagamento_id, events.c.provider)
        .cte("totals")
    )
    confirmed = and_(Pagamento.id.isnot(None), approved)
    evidence = provider_amounts(rid)
    in_period = or_(created, confirmed, refunds.c.refund_count > 0)
    # Deep link por pedido inclui a intenção fora da janela, sem alterar os indicadores.
    eligible = or_(in_period, Intent.comanda_id == filters.comanda_id) if filters.comanda_id else in_period
    if detail_only:
        eligible = Intent.comanda_id == filters.comanda_id
    rows = (
        select(
            Intent.id,
            Intent.comanda_id,
            Intent.turno_id,
            evidence.c.fee_amount,
            evidence.c.net_amount,
            evidence.c.released_at,
            Comanda.numero_pedido,
            Intent.provider,
            Intent.status,
            cast(Intent.amount, MONEY).label("amount"),
            Intent.created_at,
            case((Pagamento.id.isnot(None), Intent.approved_at)).label("confirmed_at"),
            Intent.external_payment_id,
            Intent.pagamento_id,
            confirmed.label("confirmed"),
            and_(created, Intent.status.in_(("pending", "created"))).label("awaiting"),
            and_(created, Intent.status == "cancelled").label("cancelled"),
            refunds.c.all_count,
            refunds.c.refund_count,
            refunds.c.refund_amount,
        )
        .select_from(Intent)
        .join(
            Comanda,
            and_(
                Comanda.restaurante_id == rid,
                Comanda.id == Intent.comanda_id,
            ),
        )
        .outerjoin(Pagamento, applied_pix_predicate())
        .outerjoin(
            evidence,
            and_(
                Pagamento.id.isnot(None),
                evidence.c.intent_id == Intent.id,
                evidence.c.comanda_id == Intent.comanda_id,
                evidence.c.provider == Intent.provider,
                # A prova deve continuar correspondendo ao valor conciliado.
                func.round(evidence.c.fee_amount + evidence.c.net_amount, 2) == Intent.amount,
            ),
        )
        .outerjoin(
            refunds,
            and_(
                refunds.c.intent_id == Intent.id,
                refunds.c.pagamento_id == Intent.pagamento_id,
                refunds.c.provider == Intent.provider,
            ),
        )
        .where(
            Intent.restaurante_id == rid,
            Intent.method == "pix",
            eligible,
        )
        .cte("receipts")
    )

    c = rows.c
    match = true()
    if filters.comanda_id:
        match &= c.comanda_id == filters.comanda_id
    if filters.provider:
        match &= c.provider == filters.provider
    if filters.order_number:
        match &= c.numero_pedido == filters.order_number
    if filters.status == "refunded":
        match &= c.all_count > 0
    elif filters.status == "approved":
        match &= c.confirmed_at.isnot(None)
    elif filters.status:
        match &= (
            c.status.in_(("created", "pending"))
            if filters.status == "awaiting"
            else c.status == filters.status
        )
    metrics = [func.count().filter(match).label("total")]
    for key in ("confirmed", "awaiting", "cancelled"):
        metrics.extend(
            [
                func.count().filter(c[key]).label(f"{key}_count"),
                func.sum(c.amount).filter(c[key]).label(f"{key}_amount"),
            ]
        )
    for provider in PROVIDERS:
        included = and_(c.confirmed, c.provider == provider)
        metrics.extend(
            [
                func.count().filter(included).label(f"{provider}_count"),
                func.sum(c.amount).filter(included).label(f"{provider}_amount"),
            ]
        )
    summary = (
        select(
            *metrics,
            func.count(c.fee_amount).filter(c.confirmed).label("fee_count"),
            func.sum(c.fee_amount).filter(c.confirmed).label("fees"),
            func.sum(c.net_amount).filter(c.confirmed).label("net"),
            func.sum(c.refund_count).label("refunded_count"),
            func.sum(c.refund_amount).label("refunded_amount"),
        )
        .select_from(rows)
        .cte("summary")
    )
    page = (
        select(rows)
        .where(match)
        .order_by(c.created_at.desc(), c.id.desc())
        .offset(offset)
        .limit(limit)
        .cte("page")
    )
    # Busca as origens apenas da página, nunca uma consulta por pedido.
    origins = (
        select(Lancamento.comanda_id, func.min(Lancamento.origem).label("origin"))
        .where(
            Lancamento.restaurante_id == rid,
            Lancamento.comanda_id.in_(select(page.c.comanda_id)),
        )
        .group_by(Lancamento.comanda_id)
        .having(func.count(func.distinct(Lancamento.origem)) == 1)
        .subquery()
    )
    # Uma única leitura consistente para totais, página e histórico de estornos.
    return (
        select(
            summary,
            page,
            origins.c.origin,
            events.c.amount.label("event_amount"),
            events.c.updated_at,
            events.c.criado_em,
            Usuario.nome.label("refund_actor"),
        )
        .select_from(summary)
        .outerjoin(page, true())
        .outerjoin(origins, origins.c.comanda_id == page.c.comanda_id)
        .outerjoin(
            events,
            and_(
                events.c.intent_id == page.c.id,
                events.c.pagamento_id == page.c.pagamento_id,
                events.c.provider == page.c.provider,
            ),
        )
        .outerjoin(Usuario, and_(Usuario.restaurante_id == rid, Usuario.id == events.c.usuario_id))
        .order_by(page.c.created_at.desc(), page.c.id.desc(), events.c.updated_at)
    )


def _refund_links(db, rid, candidates):
    """Somente um atalho. O fluxo de estorno revalida saldo e origens com lock."""
    has_shift = (
        select(CaixaTurno.id)
        .where(
            CaixaTurno.restaurante_id == rid,
            CaixaTurno.status == "aberto",
        )
        .exists()
    )
    has_account = (
        select(Account.id)
        .where(
            Account.restaurante_id == rid,
            Account.provider == "mercado_pago",
            Account.status.in_(("active", "disconnected")),
            Account._access_token != "",
        )
        .exists()
    )
    uncertain = (
        select(Refund.id)
        .where(
            Refund.restaurante_id == rid,
            Refund.pagamento_id == Pagamento.id,
            Refund.status.in_(("requested", "confirmed")),
            Refund.estorno_id.is_(None),
        )
        .exists()
    )
    paid_back = (
        select(func.sum(Estorno.valor))
        .where(
            Estorno.restaurante_id == rid,
            Estorno.pagamento_id == Pagamento.id,
        )
        .scalar_subquery()
    )
    return db.scalars(
        select(Pagamento.id).where(
            Pagamento.restaurante_id == rid,
            Pagamento.id.in_(candidates),
            has_shift,
            has_account,
            ~uncertain,
            func.coalesce(paid_back, 0) < Pagamento.valor,
        )
    )


def _optional_amount(amount):
    return f"{amount:.2f}" if amount is not None else None


def read_receipts(
    db: Session,
    rid: int,
    filters: ReceiptFilter,
    *,
    offset: int,
    limit: int,
    include_refund_link=False,
    detail_only=False,
):
    result = db.execute(_statement(db, rid, filters, offset, limit, detail_only)).mappings()
    items = {}
    candidates = {}
    for row in result:
        if not row["id"]:
            continue
        if row["id"] not in items:
            items[row["id"]] = {
                "id": row["id"],
                "comanda_id": row["comanda_id"],
                "order_number": row["numero_pedido"],
                "shift_id": row["turno_id"],
                "channel": CHANNELS.get(row["origin"]),
                "fee_amount": _optional_amount(row["fee_amount"]),
                "net_amount": _optional_amount(row["net_amount"]),
                "released_at": row["released_at"],
                "provider": row["provider"],
                "status": row["status"],
                "amount": f"{row['amount']:.2f}",
                "created_at": _iso(row["created_at"]),
                "confirmed_at": _iso(row["confirmed_at"]),
                "external_ref": None
                if row["provider"] == "direct_pix"
                else _mask(row["external_payment_id"]),
                "refunded_amount": Decimal("0.00"),
                "refunds": [],
                "refund_payment_id": None,
            }
            if (
                include_refund_link
                and row["confirmed_at"]
                and row["provider"] == "mercado_pago"
                and row["external_payment_id"]
            ):
                candidates[row["pagamento_id"]] = row["id"]
        if row["event_amount"] is not None:
            item = items[row["id"]]
            item["refunded_amount"] += row["event_amount"]
            item["refunds"].append(
                {
                    "amount": f"{row['event_amount']:.2f}",
                    "confirmed_at": _iso(row["criado_em"] or row["updated_at"]),
                    "actor": row["refund_actor"] if detail_only else None,
                }
            )
    if candidates:
        for payment_id in _refund_links(db, rid, candidates):
            items[candidates[payment_id]]["refund_payment_id"] = payment_id
    for item in items.values():
        item["refunded_amount"] = str(item["refunded_amount"])
    # O LEFT JOIN do agregado produz uma linha inclusive em páginas vazias.
    summary = {
        key: {"count": int(row[f"{key}_count"] or 0), "amount": f"{row[f'{key}_amount'] or 0:.2f}"}
        for key in ("confirmed", "awaiting", "cancelled", "refunded")
    }
    summary.update(
        by_provider=[
            {
                "provider": provider,
                "count": row[f"{provider}_count"],
                "amount": _optional_amount(row[f"{provider}_amount"]),
            }
            for provider in PROVIDERS
            if row[f"{provider}_count"]
        ],
        fee_count=row["fee_count"],
        fee_amount=_optional_amount(row["fees"]),
        net_amount=_optional_amount(row["net"]),
    )
    return {
        "timezone": OPERATIONAL_TIMEZONE.key,
        "items": list(items.values()),
        "total": row["total"],
        "summary": summary,
    }
