"""Financial v3.0 homologation only. Never request a CSV, follow a URL or send a mutation."""

from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from uuid import UUID

from .ifood_api import IfoodAPI, IfoodAPIError


def _require(condition: bool, reason: str = "invalid_response") -> None:
    if not condition:
        raise IfoodAPIError("financial", reason)


def _rows(value: object) -> list[dict]:
    if not isinstance(value, list) or not all(isinstance(x, dict) for x in value):
        raise IfoodAPIError("financial", "invalid_response")
    return value


def _identifier(value: object) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise IfoodAPIError("financial", "invalid_response")
    return value


class FinancialHomologation:
    """Shared OAuth/error handling. Only the scoped service supplies the request guard."""

    def __init__(self, api: IfoodAPI, merchant_id: UUID, begin: date, end: date):
        self._api = api
        self._merchant = str(merchant_id)
        self._begin, self._end = begin.isoformat(), end.isoformat()

    def _get(self, operation: str, suffix: str, **extra: int) -> dict:
        path = f"/financial/v3.0/merchants/{self._merchant}/{operation}"
        response = self._api._get_response(
            path, "financial", headers={"x-request-homologation": "true", "Accept": "application/json"},
            params={"begin" + suffix: self._begin, "end" + suffix: self._end, **extra},
        )
        self._api._require_status(response, "financial", expected=200)
        try:
            data = response.json(parse_float=Decimal)
        except ValueError:
            raise IfoodAPIError("financial", "invalid_response") from None
        _require(isinstance(data, dict))
        if "merchantId" in data:
            self._merchant_check(data["merchantId"])
        _require(not data.get("consolidatedMerchants"), "consolidated_merchants")
        return data

    def _merchant_check(self, merchant: object) -> None:
        _require(merchant == self._merchant, "merchant_mismatch")

    def _dates(self, data: dict, start: str, end: str) -> None:
        _require((data.get(start), data.get(end)) == (self._begin, self._end), "period_mismatch")

    def rows(self, *, sales: bool) -> Iterator[dict]:
        seen = set()
        expected = None
        for number in range(1, 101):
            if sales:
                data = self._get("sales", "SalesDate", page=number)
                self._dates(data, "beginSalesDate", "endSalesDate")
                total, pages = data.get("total"), data.get("pageCount")
                _require(type(total) is int and total >= 0 and type(pages) is int and 0 <= pages <= 100)
                expected = expected or (total, pages)
                _require(expected == (total, pages) and (pages >= number or (not total and number == 1)))
                more = number < pages
            else:
                data = self._get("financial-events", "Date", page=number, size=100)
                more = data.get("hasNextPage")
                _require(type(more) is bool)
            _require(type(data.get("page")) is int and data["page"] == number, "pagination_mismatch")
            entries = _rows(data.get("sales" if sales else "financialEvents"))
            _require(bool(entries) or not more)
            for row in entries:
                if sales:
                    self._merchant_check(row["merchant"]["id"])
                else:
                    self._dates(row["period"], "beginDate", "endDate")
                    receiver = row.get("receiver", {})
                    if "merchantId" in receiver:
                        self._merchant_check(receiver["merchantId"])
                key = _identifier(row["id"])
                _require(key not in seen, "duplicate_row")
                seen.add(key)
                yield row
            if not more:
                _require(expected is None or len(seen) == expected[0], "incomplete_result")
                return
        raise IfoodAPIError("financial", "pagination_limit")

    def closing(self, *, advances: bool) -> tuple[object, list[dict]]:
        data = self._get("anticipations" if advances else "settlements", "CalculationDate")
        self._merchant_check(data.get("merchantId"))
        self._dates(data, "beginDate", "endDate")
        items = []
        for group in _rows(data.get("settlements")):
            self._dates(group, "startDateCalculation", "endDateCalculation")
            items.extend(_rows(group.get("closingItems")))
        return data["balance"], items
