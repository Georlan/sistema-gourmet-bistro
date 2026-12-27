"""Consultas de homologação Food. O chamador fornece o cliente e a loja de teste verificados."""

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from ...config import is_homologation_environment
from .ifood_api import IfoodAPI, IfoodAPIError


@dataclass(frozen=True)
class Review:
    id: str
    status: str
    visibility: str
    score: Decimal | None
    comment: str | None = field(repr=False)

    def suggested_reply(self) -> str | None:
        """Rascunho local para edição humana. Nunca reproduz o texto do cliente."""
        if self.status != "NOT_REPLIED" or self.visibility != "PUBLIC":
            return None
        if self.score is not None and self.score >= 4:
            return "Obrigado pela avaliação! Esperamos receber seu pedido novamente em breve."
        return "Obrigado por nos contar como foi seu pedido. Vamos avaliar seu comentário com a equipe."


@dataclass(frozen=True)
class ChannelKPI:
    sales_channel: str
    order_status: str
    orders: int
    gmv: Decimal | None


@dataclass(frozen=True)
class InsightsPage:
    merchant_id: UUID
    page: int
    pages: int
    total_rows: int
    rows: tuple[Review, ...] | tuple[ChannelKPI, ...]
    reference_date: date | None = None


def _metric(value: object, operation: str) -> Decimal | None:
    if value is None:
        return None
    if type(value) not in (int, float):
        raise IfoodAPIError(operation, "invalid_response")
    parsed = Decimal(str(value))
    if not parsed.is_finite():
        raise IfoodAPIError(operation, "invalid_response")
    return parsed


def _review(row: dict) -> Review:
    if (
        not all(isinstance(row.get(key), str) and row[key].strip() for key in ("id", "status", "version"))
        or row.get("visibility") not in ("PUBLIC", "PRIVATE")
        or not isinstance(row.get("replies"), list)
        or (row.get("comment") is not None and not isinstance(row["comment"], str))
    ):
        raise IfoodAPIError("reviews", "invalid_response")
    score = _metric(row.get("score"), "reviews")
    if score is not None and not 0 <= score <= 5:
        raise IfoodAPIError("reviews", "invalid_response")
    return Review(row["id"], row["status"], row["visibility"], score, row.get("comment"))


def _kpi(row: dict) -> ChannelKPI:
    group = row.get("groupByKey")
    values = group.get("value") if isinstance(group, dict) else None
    metric = row.get("gmv")
    if (
        not isinstance(values, dict)
        or not all(isinstance(values.get(k), str) and values[k].strip() for k in ("salesChannel", "orderStatus"))
        or type(group.get("count")) is not int or group["count"] < 0
        or (metric is not None and not isinstance(metric, dict))
    ):
        raise IfoodAPIError("analytics", "invalid_response")
    return ChannelKPI(
        values["salesChannel"], values["orderStatus"], group["count"],
        _metric((metric or {}).get("sum"), "analytics"),
    )


@dataclass(frozen=True)
class IfoodTestInsights:
    """Apenas sandbox. Um cliente por aplicação e um merchant por instância."""

    api: IfoodAPI = field(repr=False)
    merchant_id: UUID

    def _validate(self, page: int, size: int) -> None:
        if not is_homologation_environment():
            raise IfoodAPIError("insights", "test_environment_required")
        if not isinstance(self.merchant_id, UUID) or not self.merchant_id.int:
            raise ValueError("Loja de teste inválida.")
        if type(page) is not int or page < 1 or type(size) is not int or not 1 <= size <= 50:
            raise ValueError("Paginação inválida.")

    def reviews(self, *, page: int = 1, size: int = 10) -> InsightsPage:
        self._validate(page, size)
        response = self.api._get_response(
            f"/review/v2.0/merchants/{self.merchant_id}/reviews", "reviews",
            params={"page": page, "pageSize": size, "addCount": "true"},
        )
        data = self.api._json_object(response, "reviews")
        return self._parse(data, page, size)

    def yesterday(self, *, page: int = 1, now: datetime | None = None) -> InsightsPage:
        """Datas locais do iFood Brasil. POST de consulta, sempre com o cabeçalho de homologação."""
        size = 20
        self._validate(page, size)
        zone = ZoneInfo("America/Sao_Paulo")
        if now is not None and now.utcoffset() is None:
            raise ValueError("Informe uma data com fuso horário.")
        day = (now or datetime.now(zone)).astimezone(zone).date() - timedelta(days=1)
        response = self.api._authorized_request(
            "POST", f"/analytics/v1.0/merchants/{self.merchant_id}/orders/kpis", "analytics",
            headers={"x-request-homologation": "true"},
            json={
                "agg": {"metrics": {"gmv": ["sum"]}, "groupBy": {"fields": ["orderStatus", "salesChannel"]}},
                "filter": {"referenceDate": {"gte": f"{day} 00:00:00", "lte": f"{day} 23:59:59"}},
                "page": page, "size": size, "sort": {"groupByKey": "asc"},
            },
        )
        data = self.api._json_object(response, "analytics")
        return self._parse(data, page, size, day)

    def _parse(self, data: dict, page: int, size: int, day: date | None = None) -> InsightsPage:
        if day is None:
            op, keys = "reviews", ("page", "pageCount", "total", "reviews")
        else:
            op, keys = "analytics", ("currentPage", "totalPages", "totalItems", "data")
        current, pages, total, rows = (data.get(k) for k in keys)
        if day is not None and total == 0 and "data" in data and rows is None:
            rows = []
        if (
            any(type(n) is not int or n < 0 for n in (current, pages, total, data.get("size")))
            or current != page or data["size"] != size or not isinstance(rows, list)
            or pages != (total + size - 1) // size or page > max(pages, 1)
            or len(rows) != min(size, total - (page - 1) * size)
        ):
            raise IfoodAPIError(op, "invalid_response")
        for entry in (data, *rows):
            if not isinstance(entry, dict):
                raise IfoodAPIError(op, "invalid_response")
            if "merchantId" in entry and entry["merchantId"] != str(self.merchant_id):
                raise IfoodAPIError(op, "merchant_mismatch")
        records = tuple(map(_review, rows)) if day is None else tuple(map(_kpi, rows))
        return InsightsPage(self.merchant_id, page, pages, total, records, day)
