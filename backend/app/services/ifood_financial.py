"""Read-only B8 preview for a verified FOOD sandbox binding. No ledger or payment writes."""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal, DecimalException
import re

import httpx

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from ..adapters.orders.ifood_financial import FinancialHomologation, _identifier, _require, _rows
from ..adapters.orders.ifood_reconciliation import MonthRequest, request_month
from ..config import is_homologation_environment
from .financial_read import FinancialPeriod
from .financeiro import money
from .ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, _require_only_binding
from .ifood_readiness import _TEST_APP


@dataclass(frozen=True)
class OrderBalance:
    """Competence and transfer impact may fall in different weeks."""
    sale_balance: Decimal | None
    billing_entries: dict[str, Decimal] | None
    impacts: dict[str, Decimal]

    @property
    def difference(self) -> Decimal | None:
        if self.sale_balance is None or not self.impacts:
            return None
        return sum(self.impacts.values(), start=money(0)) - self.sale_balance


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
    orders: dict[str, OrderBalance] = field(repr=False)
    unallocated: dict[str, Decimal]
    successful_transfers: Decimal | None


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
    balances = {}
    billing = {}
    impacts = defaultdict(lambda: defaultdict(Decimal))
    unallocated = defaultdict(Decimal)
    for sale in reader.rows(sales=True):
        sales += 1
        gross = sale["saleGrossValue"]
        bag += _amount(gross["bag"])
        delivery += _amount(gross["deliveryFee"])
        service += _amount(gross["serviceFee"])
        key = _identifier(sale["id"])
        summary = sale["billingSummary"]
        balances[key] = _amount(summary["saleBalance"])
        net += balances[key]
        if "billingEntries" in summary:
            entries = defaultdict(Decimal)
            for entry in _rows(summary["billingEntries"]):
                entries[_code(entry["name"])] += _amount(entry["value"])
            billing[key] = dict(entries)

    by_name = defaultdict(Decimal)
    by_balance = defaultdict(Decimal)
    complete = True
    for row in reader.rows(sales=False):
        _require(type(row.get("hasTransferImpact")) is bool)
        if not row["hasTransferImpact"]:
            excluded += 1
            continue
        value = _amount(row["amount"]["value"])
        name = _code(row["name"])
        by_name[name] += value
        reference = row.get("reference", {})
        _require(isinstance(reference, dict))
        if reference.get("type") == "ORDER" and reference.get("id"):
            impacts[_identifier(reference["id"])][name] += value
        else:
            unallocated[name] += value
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
        orders={
            key: OrderBalance(balances.get(key), billing.get(key), dict(impacts.get(key, {})))
            for key in sorted(balances.keys() | impacts.keys())
        },
        unallocated=dict(unallocated),
        successful_transfers=by_title.get(("REPASSE", "SUCCEED")),
    )


def _financial_guard(session_factory, config: IfoodPilotConfig, credentials: IfoodApplicationCredentials):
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

    return guard


def request_ifood_month(
    session_factory, *, config: IfoodPilotConfig, credentials: IfoodApplicationCredentials,
    client: httpx.Client, month: str,
) -> MonthRequest:
    """Explicit sandbox job only, outside the cashier request path."""
    guard = _financial_guard(session_factory, config, credentials)
    api = IfoodAPI(client, credentials, before_request=guard)
    result = request_month(api, config.merchant_id, month)
    guard()
    return result


def preview_ifood_financial(
    session_factory, *, config: IfoodPilotConfig, credentials: IfoodApplicationCredentials,
    client: httpx.Client, period: FinancialPeriod,
) -> FinancialPreview:
    """One closed Monday–Sunday calculation range. Always request simulated data."""
    if period.start_day.weekday() != 0 or (period.end_day - period.start_day).days != 6:
        raise IfoodPilotBlocked("financial_week_required")

    guard = _financial_guard(session_factory, config, credentials)
    api = IfoodAPI(client, credentials, before_request=guard)
    reader = FinancialHomologation(api, config.merchant_id, period.start_day, period.end_day)
    try:
        view = _project(reader)
    except (KeyError, AttributeError, TypeError, DecimalException):
        raise IfoodAPIError("financial", "invalid_response") from None
    guard()
    return view
