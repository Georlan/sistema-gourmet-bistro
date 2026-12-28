"""On-demand reports use homologation responses and synthetic in-memory files only."""
import gzip
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_reconciliation import request_month, read_month
from app.services.ifood_readiness import _TEST_APP


@pytest.mark.parametrize("issue", ["ok", "conflict", "timeout", "merchantId", "competence", "id", "missing_id", "missing_scope", "collision", "unauthorized"])
def test_monthly_report_reuses_request_and_rejects_foreign_result(issue):
    mid, request_id = uuid4(), str(uuid4())
    calls, waits = [], []
    scope = {"merchantId": str(mid), "competence": "2025-08"}

    def respond(req):
        if req.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "fixture", "expiresIn": 60, "type": "bearer"})
        assert req.headers["x-request-homologation"] == "true"
        calls.append(req.method)
        if req.method == "POST":
            assert req.url.path == f"/financial/v3.0/merchants/{mid}/reconciliation/on-demand"
            if issue == "unauthorized":
                return httpx.Response(401)
            if issue == "missing_scope":
                return httpx.Response(202, json={"requestId": request_id})
            if issue == "collision":
                return httpx.Response(409, json={"lastRequestId": request_id, "requestId": str(uuid4())})
            if issue == "missing_id":
                return httpx.Response(409, json={})
            if issue == "conflict":
                return httpx.Response(409, json={"lastRequestId": request_id})
            return httpx.Response(202, json={**scope, "requestId": request_id})
        assert req.url.path.endswith("/" + request_id)
        if issue == "timeout" or len(calls) == 2:
            return httpx.Response(202)
        result = {**scope, "id": request_id, "status": "COMPLETED", "filePath": "private-url"}
        if issue in result:
            result[issue] = "foreign"
        return httpx.Response(200, json=result)

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        api = IfoodAPI(client, IfoodApplicationCredentials(str(_TEST_APP), "fixture"))
        if issue in ("ok", "conflict"):
            result = request_month(api, mid, "2025-08", wait=waits.append)
            assert result.reused == (issue == "conflict")
            assert waits == [30] and "private-url" not in repr(result)
        else:
            with pytest.raises(IfoodAPIError):
                request_month(api, mid, "2025-08", wait=waits.append)
        assert calls.count("POST") == 1
        assert calls.count("GET") <= 4


def test_monthly_file_counts_only_transfer_impact_and_keeps_unallocated():
    mid = uuid4()
    header = "loja_id;competencia;pedido_associado_ifood;valor;impacto_no_repasse\n"
    rows = f"{mid};2025-08;abc;40,50;SIM\n{mid};2025-08;abc;-4.10;SIM\n{mid};2025-08;;-2;SIM\n{mid};2025-08;abc;55;NÃO\n"

    def read(text):
        return read_month(gzip.compress((header + text).encode()), mid, "2025-08")

    result = read(rows)
    assert result.orders == {"abc": Decimal("36.40")} and result.unallocated == -2
    assert result.total == Decimal("34.40") and result.excluded == 1
    for bad in [rows.replace("08;", "07;"), rows.replace(str(mid), str(uuid4())),
                rows.replace("NÃO", "unknown"), rows.replace("40,50", "40.501"), ""]:
        with pytest.raises(IfoodAPIError):
            read(bad)


def test_invalid_gzip_or_expanded_size_is_rejected(monkeypatch):
    from app.adapters.orders import ifood_reconciliation

    monkeypatch.setattr(ifood_reconciliation, "_LIMIT", 128)
    for content in (b"invalid", gzip.compress(b"x" * 129), gzip.compress(b"abc")[:-4]):
        with pytest.raises(IfoodAPIError):
            read_month(content, uuid4(), "2025-08")
