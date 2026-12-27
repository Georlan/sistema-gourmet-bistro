"""Classificação dos métodos normalizados pelo adaptador, isolada por loja e canal."""

from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from ..models import MarketplacePaymentMapping


def classify_marketplace_payment_for_display(
    db: Session,
    *,
    restaurant_id: int,
    provider: str,
    methods: list[dict[str, Any]],
) -> dict[str, Any]:
    """ONLINE/OFFLINE indicam quem cobra. O repasse depende de conciliação.

    Apenas iFood provisiona regras padrão. Um canal sem regra própria
    mantém o valor informado e sinaliza revisão sem criar mapeamentos.
    """
    channel = provider.strip().lower()
    if channel == "ifood":
        from .ifood_channel_settings import ensure_default_payment_mappings

        mappings = ensure_default_payment_mappings(db, restaurant_id, provider=channel)
    else:
        mappings = db.query(MarketplacePaymentMapping).filter_by(
            restaurante_id=restaurant_id, provider=channel,
        ).all()
    by_key = {
        (m.bucket, m.external_method.upper(), (m.external_brand or "").upper()): m
        for m in mappings
    }

    paid_online = Decimal("0.00")
    collect_on_delivery = Decimal("0.00")
    parts: list[dict[str, Any]] = []
    needs_review = False

    for entry in methods:
        pay_type = str(entry.get("type") or "").strip().upper()
        ext_method = str(entry.get("method") or "UNKNOWN").strip().upper() or "UNKNOWN"
        ext_brand = str(entry.get("brand") or "").strip().upper()
        amount = Decimal(str(entry.get("value") or "0.00"))
        bucket = "prepaid" if pay_type == "ONLINE" else "collect_on_delivery" if pay_type == "OFFLINE" else "review"

        if bucket == "prepaid":
            paid_online += amount
        elif bucket == "collect_on_delivery":
            collect_on_delivery += amount

        rule = by_key.get((bucket, ext_method, ext_brand)) or by_key.get((bucket, ext_method, ""))
        part_review = False
        review_reason: str | None = None
        internal_method: str | None = None
        if bucket == "review" or rule is None or not rule.internal_method:
            part_review = True
            review_reason = "unknown_or_unlinked_method"
        elif not rule.internal_active:
            part_review = True
            review_reason = "inactive_internal_method"
        else:
            internal_method = rule.internal_method

        if part_review:
            needs_review = True

        parts.append({
            "bucket": bucket,
            "external_method": ext_method,
            "external_brand": ext_brand,
            "amount": float(amount),
            "internal_method": internal_method,
            "needs_review": part_review,
            "review_reason": review_reason,
            "is_manual_pix": False,  # Pix online externo jamais é tratado como Pix manual KÔMA
            "requires_local_collection": bucket == "collect_on_delivery",
        })

    is_mixed = paid_online > Decimal("0.00") and collect_on_delivery > Decimal("0.00")
    return {
        "paid_online_amount": float(paid_online),
        "collect_on_delivery_amount": float(collect_on_delivery),
        "is_mixed": is_mixed,
        "needs_review": needs_review,
        "payout_received": False,  # Nunca inferido pelo pedido
        "parts": parts,
    }
