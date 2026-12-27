"""Read-only B8 preview for a verified FOOD sandbox binding. No ledger or payment writes."""
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal, DecimalException
import re

import httpx

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from ..adapters.orders.ifood_financial import FinancialHomologation, _identifier, _require, _rows
from ..config import is_homologation_environment
from .financial_read import FinancialPeriod
from .financeiro import money
from .ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, _require_only_binding
from .ifood_readiness import _TEST_APP


@dataclass(frozen=True)
class FinancialPreview:
    """A matching balance never constitutes confirmation of a bank transfer."""
    sales: int
    bag: Decimal
    delivery: Decimal
    service_fee: Decimal
    sales_balance: Decimal
    impact_by_name: dict[str, Decimal]
    excluded_events: int
    transfer_impact: Decimal
    settlement_balance: Decimal
    difference: Decimal
    titles_by_type_status: dict[tuple[str, str], Decimal]
    origin_totals_match: bool | None
    anticipation_fee: Decimal
    anticipated: Decimal


def _amount(raw: object) -> Decimal:
    _require(type(raw) in (Decimal, int))
    value = Decimal(raw)
    _require(value.is_finite() and abs(value) < 10 ** 13 and money(value) == value)
    return money(value)


def _code(raw: object) -> str:
    if not isinstance(raw, str) or not re.fullmatch(r"[A-Z][A-Z_0-9]{0,63}", raw):
        raise IfoodAPIError("financial", "invalid_code")
    return raw


def _project(reader: FinancialHomologation) -> FinancialPreview:
    sales = excluded = 0
    bag = delivery = service = net = fees = anticipated = money(0)
    for sale in reader.rows(sales=True):
        sales += 1
        gross = sale["saleGrossValue"]
        bag += _amount(gross["bag"])
        delivery += _amount(gross["deliveryFee"])
        service += _amount(gross["serviceFee"])
        net += _amount(sale["billingSummary"]["saleBalance"])

    by_name = defaultdict(Decimal)
    by_balance = defaultdict(Decimal)
    complete = True
    for row in reader.rows(sales=False):
        _require(type(row.get("hasTransferImpact")) is bool)
        if not row["hasTransferImpact"]:
            excluded += 1
            continue
        value = _amount(row["amount"]["value"])
        by_name[_code(row["name"])] += value
        if balance_id := row["period"].get("idSaldo"):
            by_balance[_identifier(balance_id)] += value
        else:
            complete = False

    impact = sum(by_name.values(), start=money(0))
    balance, titles = reader.closing(advances=False)
    balance = _amount(balance)
    by_title = defaultdict(Decimal)
    by_origin = defaultdict(Decimal)
    seen = set()
    for title in titles:
        key = _identifier(title["id"])
        _require(key not in seen, "duplicate_title")
        seen.add(key)
        by_title[_code(title["type"]), _code(title["status"])] += _amount(title["amount"])
        if not title.get("originDetails"):
            complete = False
            continue
        for origin in _rows(title["originDetails"]):
            by_origin[_identifier(origin["idSaldo"])] += _amount(origin["amount"])

    _, advances = reader.closing(advances=True)
    advance_ids = set()
    for item in advances:
        advance_id = _identifier(item.get("id"))
        _require(advance_id not in advance_ids, "duplicate_advance")
        advance_ids.add(advance_id)
        fee = _amount(item["feeAmount"])
        value = _amount(item["anticipatedPaymentAmount"])
        _require(fee >= 0 and _amount(item["originalPaymentAmount"]) - fee == value)
        status = _code(item["status"])
        if status == "SUCCEED":
            fees += fee
            anticipated += value

    return FinancialPreview(
        sales=sales, bag=bag, delivery=delivery, service_fee=service, sales_balance=net,
        impact_by_name=dict(by_name), excluded_events=excluded, transfer_impact=impact,
        settlement_balance=balance, difference=impact - balance, titles_by_type_status=dict(by_title),
        origin_totals_match=(by_origin == by_balance) if complete and titles else None,
        anticipation_fee=fees, anticipated=anticipated,
    )


def preview_ifood_financial(
    session_factory, *, config: IfoodPilotConfig, credentials: IfoodApplicationCredentials,
    client: httpx.Client, period: FinancialPeriod,
) -> FinancialPreview:
    """One closed Monday–Sunday calculation range. Always request simulated data."""
    if period.start_day.weekday() != 0 or (period.end_day - period.start_day).days != 6:
        raise IfoodPilotBlocked("financial_week_required")

    def revision():
        if not is_homologation_environment() or config.environment != "test" or credentials.client_id != str(_TEST_APP):
            raise IfoodPilotBlocked("financial_sandbox_only")
        with session_factory(restaurante_id=config.restaurant_id) as db:
            row = _require_only_binding(db, config, verified_environment="test")
            if row.authorized_modules.get("financial") is not True:
                raise IfoodPilotBlocked("financial_permission_required")
            return row.id, row.updated_at

    initial = revision()

    def guard():
        if revision() != initial:
            raise IfoodPilotBlocked("financial_binding_changed")

    api = IfoodAPI(client, credentials, before_request=guard)
    reader = FinancialHomologation(api, config.merchant_id, period.start_day, period.end_day)
    try:
        view = _project(reader)
    except (KeyError, AttributeError, TypeError, DecimalException):
        raise IfoodAPIError("financial", "invalid_response") from None
    guard()
    return view
