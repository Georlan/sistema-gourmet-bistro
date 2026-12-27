"""Read-only receipt breakdown on canonical allocations; unresolved origins stay explicit."""
from collections import defaultdict
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from ..financial_models import PagamentoAlocacao
from ..financial_refund_models import PagamentoEstornoAlocacao
from ..models import Comanda, ExternalOrderReference, Lancamento, Pagamento
from .financeiro import money

if TYPE_CHECKING:
    from .financial_read import FinancialSnapshot

UNKNOWN = "desconhecida"
EXTERNAL = {"ifood", "99food", "keeta", "whatsapp", "api"}


def channels_by_check(db: Session, tenant: int, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    commands = dict(db.query(Comanda.id, Comanda.mesa_id).filter(
        Comanda.restaurante_id == tenant, Comanda.id.in_(ids)).all())
    origins: dict[str, set[str]] = defaultdict(set)
    for cid, origin in db.query(Lancamento.comanda_id, Lancamento.origem).filter(
        Lancamento.restaurante_id == tenant, Lancamento.comanda_id.in_(ids)
    ).distinct().all():
        origins[str(cid)].add(str(origin))
    external: dict[str, set[str]] = defaultdict(set)
    for provider, internal, check in (
        db.query(ExternalOrderReference.provider, ExternalOrderReference.internal_order_id, Lancamento.comanda_id)
        .outerjoin(Lancamento, and_(Lancamento.id == ExternalOrderReference.internal_order_id, Lancamento.restaurante_id == tenant))
        .filter(ExternalOrderReference.restaurante_id == tenant,
                or_(ExternalOrderReference.internal_order_id.in_(ids), Lancamento.comanda_id.in_(ids)))
        .distinct().all()
    ):
        external[str(check or internal)].add(str(provider))
    result = {}
    for cid, mesa in commands.items():
        providers = external.get(cid, set())
        if providers:
            result[cid] = next(iter(providers)) if len(providers) == 1 and providers <= EXTERNAL else UNKNOWN
            continue
        source = origins.get(cid, set())
        if source == {"cardapio"}:
            result[cid] = "cardapio"
        elif source == {"garcom"} or source == {"caixa"} and mesa is not None:
            result[cid] = "salao"
        elif source in ({"caixa"}, {"smartpos"}):
            result[cid] = "balcao"
        else:
            result[cid] = UNKNOWN
    return result


def _rows(totals: dict[str, Decimal]) -> list[dict]:
    net = money(sum(totals.values(), Decimal("0.00")))
    # Percentages of net negative categories or net zero are not meaningful.
    positive_distribution = net > 0 and all(v >= 0 for v in totals.values())
    return [
        {"id": key, "valor": float(money(value)),
         "percentual": round(float(value / net * 100), 1) if positive_distribution else None}
        for key, value in sorted(totals.items(), key=lambda row: (-abs(row[1]), row[0]))
        if value != 0
    ]


def monthly_receipt_breakdown(db: Session, tenant: int, snapshot: "FinancialSnapshot", *, include_detail: bool = False) -> dict:
    original_ids = {str(ref.pagamento_id) for ref in snapshot.refunds}
    refund_ids = [str(ref.id) for ref in snapshot.refunds]
    refund_alloc: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
    original_alloc: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
    original_payments: dict[str, tuple[str, Decimal]] = {}
    if refund_ids:
        for rid, cid, value in db.query(PagamentoEstornoAlocacao.estorno_id, PagamentoEstornoAlocacao.comanda_id, PagamentoEstornoAlocacao.valor).filter(
            PagamentoEstornoAlocacao.restaurante_id == tenant, PagamentoEstornoAlocacao.estorno_id.in_(refund_ids)
        ).all():
            refund_alloc[str(rid)].append((str(cid), money(value)))
        for pid, cid, value in db.query(PagamentoAlocacao.pagamento_id, PagamentoAlocacao.comanda_id, PagamentoAlocacao.valor).filter(
            PagamentoAlocacao.restaurante_id == tenant, PagamentoAlocacao.pagamento_id.in_(original_ids)
        ).all():
            original_alloc[str(pid)].append((str(cid), money(value)))
        original_payments = {str(pid): (str(cid), money(value)) for pid, cid, value in db.query(Pagamento.id, Pagamento.comanda_id, Pagamento.valor).filter(
            Pagamento.restaurante_id == tenant, Pagamento.id.in_(original_ids)
        ).all()}
    ids = {a.command_id for a in snapshot.allocations}
    ids.update(cid for rows in refund_alloc.values() for cid, _ in rows)
    ids.update(cid for rows in original_alloc.values() for cid, _ in rows)
    ids.update(cid for cid, _ in original_payments.values())
    channels = channels_by_check(db, tenant, ids)
    def channel(cid: str) -> str:
        return channels.get(cid, UNKNOWN)

    origin: dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
    for alloc in snapshot.allocations:
        key = UNKNOWN if alloc.sale_key.startswith("unattributed:") else channel(alloc.command_id)
        origin[key] += alloc.value
    gross_remainder = money(snapshot.totals.vendas_brutas - sum(origin.values(), Decimal("0.00")))
    if gross_remainder:
        origin[UNKNOWN] += gross_remainder
    gross_by_origin = dict(origin)
    for refund in snapshot.refunds:
        value = money(refund.valor)
        rows = refund_alloc.get(str(refund.id), [])
        allocated = sum((amount for _, amount in rows), Decimal("0.00"))
        if rows and allocated <= value:
            for cid, amount in rows:
                origin[channel(cid)] -= amount
            origin[UNKNOWN] -= value - allocated
        elif rows:
            origin[UNKNOWN] -= value
        else:
            # Historical refunds without explicit split: attribute only if the
            # original payment proves one channel, otherwise never guess a split.
            pid = str(refund.pagamento_id)
            original_rows = original_alloc.get(pid, [])
            original = original_payments.get(pid)
            key = UNKNOWN
            if original and not original_rows:
                key = channel(original[0])
            elif original and sum((amount for _, amount in original_rows), Decimal("0.00")) == original[1]:
                possible = {channel(cid) for cid, _ in original_rows}
                if len(possible) == 1:
                    key = next(iter(possible))
            origin[key] -= value
    # Keep reconciliation exact, including malformed historical ledger rows.
    remainder = money(snapshot.totals.vendas_liquidas - sum(origin.values(), Decimal("0.00")))
    if remainder:
        origin[UNKNOWN] += remainder
    result = {"origens": _rows(origin), "pagamentos": _rows(snapshot.totals.liquido_por_metodo)}
    if include_detail:
        result["origens_detalhe"] = [
            {"id": key, "bruto": float(money(gross_by_origin.get(key, 0))),
             "estornos": float(money(gross_by_origin.get(key, 0) - value)), "liquido": float(money(value))}
            for key, value in sorted(origin.items())
            if value != 0 or gross_by_origin.get(key, 0) != 0
        ]
    return result


def report_pix_sources(db: Session, tenant: int, snapshot: "FinancialSnapshot") -> list[dict]:
    """Partition the report's existing gross Pix payments, never sum intents as extra receipts."""
    from ..models import OnlinePaymentIntent as Intent
    from .online_payments.provider_evidence import provider_amounts
    from .online_payments.receipts import applied_pix_predicate

    payments = {p.id: money(p.valor) for p in snapshot.payments if (p.metodo or "").strip().lower() == "pix"}
    if not payments:
        return []

    evidence = provider_amounts(tenant)
    # Use the exact reporting window, not a potentially different confirmation day.
    rows = (
        db.query(Pagamento.id, Intent.provider, evidence.c.fee_amount, evidence.c.net_amount)
        .select_from(Pagamento)
        .join(Intent, applied_pix_predicate())
        .outerjoin(evidence, and_(
            evidence.c.intent_id == Intent.id,
            evidence.c.comanda_id == Intent.comanda_id,
            evidence.c.provider == Intent.provider,
        ))
        .filter(
            Pagamento.restaurante_id == tenant,
            Intent.restaurante_id == tenant,
            Intent.method == "pix",
            Pagamento.criado_em >= snapshot.period.start_utc,
            Pagamento.criado_em < snapshot.period.end_utc,
        )
    )
    grouped = {}
    for pid, provider, fee, net in rows:
        # The canonical snapshot already excludes onboarding tests and handles payment identity.
        gross = payments.pop(pid, None)
        if gross is None:
            continue
        group = grouped.setdefault(provider, dict(
            provider=provider, count=0, amount=Decimal("0.00"), fee_count=0,
            fee_amount=None, net_amount=None,
        ))
        group["amount"] += gross
        group["count"] += 1
        if fee is not None and net is not None and fee >= 0 and net >= 0 and fee + net == gross:
            group["fee_count"] += 1
            group["fee_amount"] = money((group["fee_amount"] or 0) + money(fee))
            group["net_amount"] = money((group["net_amount"] or 0) + money(net))
    result = [grouped[key] for key in sorted(grouped)]
    if payments:
        result.append(dict(provider=None, count=len(payments), amount=money(sum(payments.values())),
                           fee_count=0, fee_amount=None, net_amount=None))
    return result
