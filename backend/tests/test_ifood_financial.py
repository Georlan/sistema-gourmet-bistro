"""Read-only homologation, with no accounting side effects."""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal
import os
from uuid import uuid4

import httpx
import pytest

from app.adapters.orders.ifood_api import IfoodAPIError, IfoodApplicationCredentials
from app.database import SessionLocal
from app.models import MarketplaceMerchantBinding, Pagamento, Restaurante
from app.services.financial_read import resolve_financial_period
from app.services.ifood_financial import preview_ifood_financial
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import _TEST_APP

from test_marketplace_inbox_consumer import pg17_envs


BEGIN, END = "2026-12-07", "2026-12-13"
CREDENTIALS = IfoodApplicationCredentials(str(_TEST_APP), "synthetic")


def _seed(sessions):
    cfg = IfoodPilotConfig(uuid4().int % 10_000_000 + 800_000, uuid4())
    with sessions(restaurante_id=cfg.restaurant_id) as db:
        db.add(Restaurante(id=cfg.restaurant_id, nome="Synthetic", account_type="test"))
        db.flush()
        db.add(MarketplaceMerchantBinding(
            restaurante_id=cfg.restaurant_id, provider="ifood", merchant_id=str(cfg.merchant_id),
            environment="test", authorization_status="authorized", active=True, auto_accept=False,
            authorized_modules={"order": True, "events": True, "financial": True},
        ))
        db.commit()
    return cfg


def _data(cfg):
    mid = str(cfg.merchant_id)
    def sale():
        return {"id": str(uuid4()), "merchant": {"id": mid}, "saleGrossValue": {
            "bag": 70.1, "deliveryFee": 5, "serviceFee": 2}, "billingSummary": {"saleBalance": 55}}
    def event(name, value, impact=True):
        return {"id": str(uuid4()), "name": name, "hasTransferImpact": impact,
                "period": {"beginDate": BEGIN, "endDate": END, "idSaldo": "A"},
                "receiver": {"merchantId": mid}, "amount": {"value": value}}
    common = {"beginDate": BEGIN, "endDate": END, "merchantId": mid}
    span = {"startDateCalculation": BEGIN, "endDateCalculation": END}
    return {
        "sales": [{"page": page, "pageCount": 2, "total": 2, "beginSalesDate": BEGIN,
                   "endSalesDate": END, "sales": [sale()]} for page in (1, 2)],
        "financial-events": [
            {"page": 1, "hasNextPage": True, "financialEvents": [
                event("ORDER_PAYMENT", 70.1), event("COMMISSION", -5.2)]},
            {"page": 2, "hasNextPage": False, "financialEvents": [
                event("STORE_REFUND", -3.5), event("ORDER_PAYMENT", 60, False)]},
        ],
        "settlements": [{**common, "balance": 61.4, "settlements": [
            {**span, "closingItems": [{"id": str(uuid4()), "type": "REPASSE", "status": "SUCCEED",
             "amount": 61.4, "accountDetails": {"accountNumber": "do-not-log"},
             "originDetails": [{"idSaldo": "A", "amount": 61.4}]}]}]}],
        "anticipations": [{**common, "balance": 59.4, "settlements": [
            {**span, "closingItems": [{"id": str(uuid4()), "originalPaymentAmount": 61.4, "feeAmount": 2,
             "anticipatedPaymentAmount": 59.4, "status": "SUCCEED"}]}]}],
    }


def _read(cfg, data, *, sessions=SessionLocal, credentials=CREDENTIALS, calls=None,
          before_send=None, begin=BEGIN, end=END):
    calls = [] if calls is None else calls
    def handle(req):
        assert req.url.host == "merchant-api.ifood.com.br"
        if req.url.path.endswith("/oauth/token"):
            calls.append("oauth")
            return httpx.Response(200, json={"accessToken": "private", "expiresIn": 60, "type": "bearer"})
        op = req.url.path.rsplit("/", 1)[1]
        assert req.url.path == f"/financial/v3.0/merchants/{cfg.merchant_id}/{op}"
        assert req.method == "GET" and req.headers["x-request-homologation"] == "true"
        page = int(req.url.params.get("page", 1))
        calls.append((op, page))
        suffix = {"sales": "SalesDate", "financial-events": "Date"}.get(op, "CalculationDate")
        assert req.url.params["begin" + suffix] == begin and req.url.params["end" + suffix] == end
        if before_send:
            response = before_send(op)
            if response is not None:
                return response
        return httpx.Response(200, json=data[op][page-1])

    with sessions(restaurante_id=cfg.restaurant_id) as db:
        period = resolve_financial_period(db, cfg.restaurant_id, begin, end)
    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        return preview_ifood_financial(sessions, config=cfg, credentials=credentials, client=client, period=period)


def test_project_weekly_sales_events_balance_and_advances_without_posting():
    cfg = _seed(SessionLocal)
    calls = []
    view = _read(cfg, _data(cfg), calls=calls)
    assert calls == ["oauth", ("sales", 1), ("sales", 2), ("financial-events", 1),
                     ("financial-events", 2), ("settlements", 1), ("anticipations", 1)]
    assert (view.sales, view.bag, view.delivery, view.service_fee) == (2, Decimal("140.20"), 10, 4)
    assert view.sales_balance == 110
    assert view.excluded_events == 1 and view.impact_by_name["STORE_REFUND"] == Decimal("-3.50")
    assert view.impact_by_name["COMMISSION"] == Decimal("-5.20")
    assert view.transfer_impact == view.settlement_balance == Decimal("61.40")
    assert view.anticipation_fee == 2 and view.anticipated == Decimal("59.40")
    assert view.difference == 0 and view.origin_totals_match is True
    assert all(value not in repr(view) for value in ("private", "do-not-log", str(cfg.merchant_id)))
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        assert not db.query(Pagamento).filter_by(restaurante_id=cfg.restaurant_id).count()


def test_different_totals_and_missing_origin_never_fabricate_a_match():
    cfg = _seed(SessionLocal)
    data = _data(cfg)
    settlement = data["settlements"][0]
    settlement["balance"] = 60
    item = settlement["settlements"][0]["closingItems"][0]
    item["originDetails"][0]["idSaldo"] = "B"
    view = _read(cfg, data)
    assert view.difference == Decimal("1.40") and view.origin_totals_match is False
    del item["originDetails"]
    assert _read(cfg, data).origin_totals_match is None


@pytest.mark.parametrize("issue", ["sale_merchant", "event_merchant", "settlement_merchant", "advance_period",
                                  "page", "missing_sale", "duplicate_sale", "duplicate_advance", "duplicate_event", "malformed",
                                  "bad_impact", "subcent", "boolean", "negative_fee", "date", "consolidated"])
def test_invalid_or_off_scope_page_never_returns_partial_totals(issue):
    cfg = _seed(SessionLocal)
    data = _data(cfg)
    sales, events = data["sales"], data["financial-events"]
    first = events[0]["financialEvents"][0]
    if issue == "sale_merchant":
        sales[1]["sales"][0]["merchant"]["id"] = str(uuid4())
    elif issue == "event_merchant":
        first["receiver"]["merchantId"] = str(uuid4())
    elif issue == "settlement_merchant":
        data["settlements"][0]["merchantId"] = str(uuid4())
    elif issue == "advance_period":
        data["anticipations"][0]["endDate"] = BEGIN
    elif issue == "page":
        events[1]["page"] = 1
    elif issue == "missing_sale":
        sales[1]["sales"] = []
    elif issue == "duplicate_sale":
        sales[1]["sales"] = deepcopy(sales[0]["sales"])
    elif issue == "duplicate_advance":
        advances = data["anticipations"][0]["settlements"][0]["closingItems"]
        advances.append(deepcopy(advances[0]))
    elif issue == "duplicate_event":
        events[1]["financialEvents"].append(first)
    elif issue == "malformed":
        first["amount"] = None
    elif issue == "bad_impact":
        first["hasTransferImpact"] = "false"
    elif issue == "subcent":
        first["amount"]["value"] = 0.001
    elif issue == "boolean":
        first["amount"]["value"] = True
    elif issue == "negative_fee":
        data["anticipations"][0]["settlements"][0]["closingItems"][0]["feeAmount"] = -1
    elif issue == "date":
        first["period"]["endDate"] = "2027-01-02"
    else:
        data["settlements"][0]["consolidatedMerchants"] = [str(uuid4())]
    with pytest.raises(IfoodAPIError):
        _read(cfg, data)


@pytest.mark.parametrize("status", [401, 403, 429, 500, 302])
def test_errors_stop_without_exporting_data_or_retrying_financial_mutations(status):
    cfg, calls = _seed(SessionLocal), []
    def fail(_):
        return httpx.Response(status, headers={"Retry-After": "60"}, text="private")
    with pytest.raises(IfoodAPIError) as exc:
        _read(cfg, {}, calls=calls, before_send=fail)
    assert exc.value.status == status and "private" not in str(exc.value)
    assert len(calls) == (4 if status == 401 else 2)
    if status == 429:
        assert exc.value.retry_after == "60"


def _revise(sessions, cfg, *, remove=False):
    with sessions(restaurante_id=cfg.restaurant_id) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=cfg.restaurant_id).one()
        if remove:
            row.authorized_modules = {"order": True, "events": True}
        row.updated_at += timedelta(minutes=1)
        db.commit()


def test_recheck_scope_before_http_and_after_last_response(monkeypatch):
    cfg, calls = _seed(SessionLocal), []
    for credentials in (IfoodApplicationCredentials(str(uuid4()), "fixture"),):
        with pytest.raises(IfoodPilotBlocked):
            _read(cfg, {}, credentials=credentials, calls=calls)
    with pytest.raises(IfoodPilotBlocked):
        _read(cfg, {}, calls=calls, end="2026-12-12")
    with monkeypatch.context() as ctx:
        ctx.setenv("ENVIRONMENT", "production")
        with pytest.raises(IfoodPilotBlocked):
            _read(cfg, {}, calls=calls)
    assert calls == []
    def change(op):
        if op == "anticipations":
            _revise(SessionLocal, cfg)
    with pytest.raises(IfoodPilotBlocked):
        _read(cfg, _data(cfg), before_send=change)
    _revise(SessionLocal, cfg, remove=True)
    with pytest.raises(IfoodPilotBlocked):
        _read(cfg, {}, calls=calls)
    assert calls == []


@pytest.mark.skipif(not os.getenv("KOMA_IFOOD_PG_RUNTIME_TEST_URL"), reason="PG17 runtime")
def test_pg17_no_cross_tenant_or_revoked_read(pg17_envs):
    seed, sessions = pg17_envs["owner_sessions"], pg17_envs["runtime_sessions"]
    a, b = _seed(seed), _seed(seed)
    calls = []
    with pytest.raises(IfoodPilotBlocked):
        _read(IfoodPilotConfig(b.restaurant_id, a.merchant_id), {}, sessions=sessions, calls=calls)
    assert not calls
    def revoke(op):
        if op == "financial-events":
            _revise(seed, a, remove=True)
    with pytest.raises(IfoodPilotBlocked):
        _read(a, _data(a), sessions=sessions, calls=calls, before_send=revoke)
    assert calls[-1] == ("financial-events", 1)
    assert _read(b, _data(b), sessions=sessions).sales == 2


def test_order_reconciliation_preserves_unallocated_and_prior_period_events():
    cfg = _seed(SessionLocal)
    data = _data(cfg)
    first, second = [page["sales"][0] for page in data["sales"]]
    first["billingSummary"]["billingEntries"] = [
        {"name": "IFOOD_SUBSIDY", "value": 3}, {"name": "IFOOD_SUBSIDY", "value": 2},
        {"name": "ORDER_COMMISSION", "value": -5}]
    payment, commission = data["financial-events"][0]["financialEvents"]
    refund, ignored = data["financial-events"][1]["financialEvents"]
    prior = str(uuid4())
    payment["reference"] = ignored["reference"] = {"type": "ORDER", "id": first["id"]}
    commission["reference"] = {"type": "OTHER", "id": first["id"]}
    refund["reference"] = {"type": "ORDER", "id": prior}
    view = _read(cfg, data)
    assert view.orders[first["id"]].billing_entries == {"IFOOD_SUBSIDY": 5, "ORDER_COMMISSION": -5}
    assert view.orders[first["id"]].difference == Decimal("15.10")
    assert view.orders[second["id"]].difference is None
    assert view.orders[prior].sale_balance is None and view.orders[prior].difference is None
    assert view.unallocated == {"COMMISSION": Decimal("-5.20")}
    assert view.successful_transfers == Decimal("61.40")
    assert prior not in repr(view)
    data["settlements"][0]["settlements"][0]["closingItems"][0]["status"] = "PENDING"
    assert _read(cfg, data).successful_transfers is None


def test_month_request_rechecks_binding_between_generation_and_poll():
    from app.services.ifood_financial import request_ifood_month

    cfg = _seed(SessionLocal)
    calls = []

    def handle(req):
        if req.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "fixture", "expiresIn": 60, "type": "bearer"})
        calls.append(req.method)
        _revise(SessionLocal, cfg, remove=True)
        return httpx.Response(202, json={"requestId": str(uuid4()), "competence": "2025-08",
                                        "merchantId": str(cfg.merchant_id)})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(IfoodPilotBlocked):
            request_ifood_month(SessionLocal, config=cfg, credentials=CREDENTIALS, client=client, month="2025-08")
        assert calls == ["POST"]
