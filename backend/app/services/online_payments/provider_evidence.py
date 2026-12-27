"""Evidência financeira do próprio recebedor, nunca do plano ou de estimativas."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy import Numeric, cast, func, select

from ...online_order_control_models import OnlineOrderOperationalAudit as Audit

AMOUNTS = "online_pix_provider_amounts"
RELEASE = "online_pix_provider_release"


@dataclass(frozen=True)
class ProviderEvidence:
    collector: str
    fee: Decimal
    net: Decimal
    released_at: datetime | None


def _money(value):
    numeric = Decimal(str(value))
    if not numeric.is_finite() or not 0 <= numeric < 10**12 or numeric != numeric.quantize(Decimal("0.01")):
        raise ValueError()
    return numeric


def mercado_pago_evidence(payload: dict) -> ProviderEvidence | None:
    """Lê apenas fee_details do recebedor e transaction_details.net_received_amount.

    Qualquer inconsistência omite o conjunto. Omitir evidência opcional nunca deve
    impedir que o motor confira uma aprovação válida ou reconcilie um pedido.
    """
    if (
        payload.get("status") != "approved"
        or payload.get("payment_method_id") != "pix"
        or payload.get("currency_id") != "BRL"
        or not str(payload.get("collector_id") or "").isdecimal()
        or not str(payload.get("id") or "").isdecimal()
    ):
        return None
    fees = payload.get("fee_details")
    transaction = payload.get("transaction_details")
    if not isinstance(fees, list) or not isinstance(transaction, dict):
        return None
    try:
        gross = _money(payload.get("transaction_amount"))
        net = _money(transaction.get("net_received_amount"))
        if _money(payload.get("transaction_amount_refunded", 0)) != 0:
            return None
        charged = []
        for entry in fees:
            if not isinstance(entry, dict) or entry.get("fee_payer") not in ("collector", "payer"):
                return None
            if entry["fee_payer"] == "collector":
                if entry.get("type") != "mercadopago_fee":
                    return None
                charged.append(_money(entry.get("amount")))
        # Nunca inferir tarifa zero de uma lista vazia ou de uma diferença.
        if not charged or net + sum(charged) != gross:
            return None
    except (InvalidOperation, ValueError, TypeError):
        return None
    released = None
    if payload.get("money_release_status") == "released":
        try:
            when = datetime.fromisoformat(str(payload.get("money_release_date")))
            if when.tzinfo and when <= datetime.now(UTC):
                released = when.astimezone(UTC)
        except (ValueError, OverflowError):
            pass
    return ProviderEvidence(str(payload["collector_id"]), sum(charged), net, released)


def record_provider_evidence(db, *, intent, account, payment, replay=False):
    """Chamado somente sob lock da intenção, após validar identidade, valor e aprovação."""
    evidence = getattr(payment, "evidence", None)
    if not (
        evidence
        and intent.provider == "mercado_pago"
        and intent.method == "pix"
        and evidence.collector == str(account.provider_user_id)
        and evidence.fee + evidence.net == Decimal(str(intent.amount))
    ):
        return
    identity = {"intent_id": intent.id, "comanda_id": intent.comanda_id, "provider": intent.provider}
    known = set()
    if replay:
        known = set(
            db.scalars(
                select(Audit.action).where(
                    Audit.restaurante_id == intent.restaurante_id,
                    Audit.action.in_((AMOUNTS, RELEASE)),
                    Audit.after_data["intent_id"].as_string() == intent.id,
                )
            )
        )
    entries = []
    if AMOUNTS not in known:
        entries.append(
            Audit(
                restaurante_id=intent.restaurante_id,
                action=AMOUNTS,
                reason="Tarifa e líquido informados pelo Mercado Pago.",
                after_data={
                    **identity,
                    "fee_amount": f"{evidence.fee:.2f}",
                    "net_amount": f"{evidence.net:.2f}",
                },
            )
        )
    if evidence.released_at and RELEASE not in known:
        entries.append(
            Audit(
                restaurante_id=intent.restaurante_id,
                action=RELEASE,
                reason="Liberação informada pelo Mercado Pago.",
                after_data={**identity, "released_at": evidence.released_at.isoformat()},
            )
        )
    if entries:
        db.add_all(entries)
        db.flush(entries)


def provider_amounts(rid: int):
    """Uma linha por intenção para compartilhar com relatórios sem multiplicar vendas."""
    data = Audit.after_data
    identity = (data["intent_id"].as_string(), data["comanda_id"].as_string(), data["provider"].as_string())
    return (
        select(
            *(
                column.label(name)
                for column, name in zip(identity, ("intent_id", "comanda_id", "provider"), strict=True)
            ),
            func.max(cast(data["fee_amount"].as_string(), Numeric(14, 2))).label("fee_amount"),
            func.max(cast(data["net_amount"].as_string(), Numeric(14, 2))).label("net_amount"),
            func.max(data["released_at"].as_string()).label("released_at"),
        )
        .where(
            Audit.restaurante_id == rid,
            Audit.action.in_((AMOUNTS, RELEASE)),
            identity[2] == "mercado_pago",
        )
        .group_by(*identity)
        .having(
            func.count().filter(Audit.action == AMOUNTS) == 1,
            func.count().filter(Audit.action == RELEASE) <= 1,
        )
        .subquery()
    )
