"""Internal tariff governance only; no checkout or contract reads this registry."""
from __future__ import annotations

import datetime as dt
from dataclasses import asdict
from decimal import Decimal
from zoneinfo import ZoneInfo

from ..super_admin_finance_models import SaaSTariffRevision
from .saas_pricing_catalog import (
    FEE_CATALOG_VERSION,
    FEE_SCHEDULE_RULES,
    build_checkout_payment_options,
)

FORTALEZA = ZoneInfo("America/Fortaleza")


def tariff_today() -> dt.date:
    return dt.datetime.now(FORTALEZA).date()


def _rule_snapshot(rule) -> dict:
    def immutable_value(value):
        if isinstance(value, Decimal):
            return str(value)
        if isinstance(value, dt.date):
            return value.isoformat()
        return value

    return {key: immutable_value(value) for key, value in asdict(rule).items()}


def build_tariff_revision(*, version: str, effective_from: dt.date, actor: str, reason: str) -> SaaSTariffRevision:
    # Freeze proposals, not an offer to an individual customer. Omit availability
    # flags, which describe live provider rollout rather than approved economics.
    drafts = []
    for plan, is_founder in (("pocket", False), ("pro", False), ("premium", False), ("pocket", True)):
        for cycle in ("mensal",) if is_founder else ("mensal", "anual"):
            quote = build_checkout_payment_options(
                plan_id=plan, billing_cycle=cycle, as_of=effective_from, is_founder=is_founder,
            )
            for option in quote["options"]:
                for key in ("available", "availabilityStatus", "availabilityReason"):
                    option.pop(key)
            drafts.append(quote)
    return SaaSTariffRevision(
        version=version, effective_from=effective_from, actor=actor, reason=reason,
        catalog_version=FEE_CATALOG_VERSION,
        tariff_snapshot={
            "standard": [_rule_snapshot(rule) for rule in FEE_SCHEDULE_RULES if not rule.is_promotional],
            "costForecastOnly": [_rule_snapshot(rule) for rule in FEE_SCHEDULE_RULES if rule.is_promotional],
        },
        offer_snapshot={"publishable": False, "quotes": drafts},
    )
