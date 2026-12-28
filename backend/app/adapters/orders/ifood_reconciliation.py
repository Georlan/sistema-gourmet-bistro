"""Financial v3 homologation. Never follow a provider URL or post a payment."""
import csv
from dataclasses import dataclass, field
from decimal import Decimal
import gzip
from io import BytesIO, StringIO
import re
from time import sleep
from uuid import UUID
from zlib import error as ZlibError

from .ifood_api import IfoodAPI, IfoodAPIError
from .ifood_financial import _identifier, _require

_LIMIT = 8 * 1024 * 1024


@dataclass(frozen=True)
class MonthRequest:
    request_id: UUID = field(repr=False)
    reused: bool


@dataclass(frozen=True)
class MonthImpact:
    orders: dict[str, Decimal] = field(repr=False)
    unallocated: Decimal
    excluded: int

    @property
    def total(self) -> Decimal:
        return sum(self.orders.values(), self.unallocated)


def _scope(mid: UUID, month: str) -> None:
    _require(isinstance(mid, UUID) and mid.int != 0)
    _require(isinstance(month, str) and bool(re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", month)))


def request_month(api: IfoodAPI, mid: UUID, month: str, *, wait=sleep) -> MonthRequest:
    """One generation attempt. A 409 without an explicit reference cannot be retried safely."""
    _scope(mid, month)
    path = f"/financial/v3.0/merchants/{mid}/reconciliation/on-demand"
    headers = {"x-request-homologation": "true"}
    response = api._authorized_request("POST", path, "financial", headers=headers, retry_unauthorized=False, json={"competence": month})
    api._require_status(response, "financial", expected=(200, 202, 409))
    reused = response.status_code == 409
    try:
        data = response.json()
        _require(isinstance(data, dict))
        _require(data.get("merchantId", str(mid) if reused else None) == str(mid), "merchant_mismatch")
        _require(data.get("competence", month if reused else None) == month, "period_mismatch")
        value = data.get("requestId")
        if reused:
            value = data.get("lastRequestId", value)
            _require(data.get("requestId", value) == value)
        request_id = UUID(_identifier(value))
        _require(request_id.int != 0)
        for delay in (0, 30, 45, 60):
            if delay:
                wait(delay)
            response = api._get_response(f"{path}/{request_id}", "financial", headers=headers)
            api._require_status(response, "financial", expected=(200, 202))
            if response.status_code == 202:
                continue
            row = response.json()
            _require(isinstance(row, dict))
            _require(row.get("merchantId") == str(mid), "merchant_mismatch")
            _require(row.get("competence") == month, "period_mismatch")
            _require(row.get("id") == str(request_id), "request_mismatch")
            status = str(row.get("status")).upper()
            if status in ("CREATED", "PROCESSING", "PENDING"):
                continue
            _require(status == "COMPLETED" and isinstance(row.get("filePath"), str) and bool(row["filePath"]))
            return MonthRequest(request_id, reused)
    except ValueError:
        raise IfoodAPIError("financial", "invalid_response") from None
    raise IfoodAPIError("financial", "poll_limit")


def read_month(content: bytes, mid: UUID, month: str) -> MonthImpact:
    """Validate the entire offline file before returning any order totals."""
    _scope(mid, month)
    _require(isinstance(content, bytes) and len(content) <= _LIMIT)
    orders: dict[str, Decimal] = {}
    unallocated = Decimal("0.00")
    excluded = count = 0
    try:
        with gzip.GzipFile(fileobj=BytesIO(content)) as compressed:
            raw = compressed.read(_LIMIT + 1)
        _require(len(raw) <= _LIMIT)
        rows = csv.DictReader(StringIO(raw.decode("utf-8-sig")), delimiter=";", strict=True)
        names = rows.fieldnames or []
        required = {"loja_id", "competencia", "valor", "impacto_no_repasse", "pedido_associado_ifood"}
        _require(all(names.count(key) == 1 for key in required))
        for row in rows:
            count += 1
            _require(None not in row and None not in row.values())
            _require(row["loja_id"] == str(mid), "merchant_mismatch")
            _require(row["competencia"] == month, "period_mismatch")
            impact = row["impacto_no_repasse"]
            _require(impact in ("SIM", "NÃO", "NAO"))
            if impact != "SIM":
                excluded += 1
                continue
            _require(bool(re.fullmatch(r"-?[0-9]{1,13}([.,][0-9]{1,2})?", row["valor"])))
            amount = Decimal(row["valor"].replace(",", "."))
            order = row["pedido_associado_ifood"]
            if order:
                orders[_identifier(order)] = orders.get(order, Decimal(0)) + amount
            else:
                unallocated += amount
        _require(count > 0)
    except (OSError, EOFError, UnicodeError, csv.Error, ZlibError):
        raise IfoodAPIError("financial", "invalid_file") from None
    return MonthImpact(orders, unallocated, excluded)
