"""Testes do PR 1: Integrações -> Canais -> iFood (conexão, recebimentos e isolamento)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
import pytest

from app.application.orders.commands import CustomerInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from app.database import SessionLocal
from app.domain.orders.types import FulfillmentType
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    IfoodInboxEvent,
    MarketplaceMerchantBinding as BindingRow,
    Produto,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.ifood_channel_settings import classify_ifood_payment_for_display


@pytest.fixture()
def channel_env():
    suffix = uuid.uuid4().hex[:6]
    rid_a = 60_000 + 2 * int(suffix, 16)
    rid_b = rid_a + 1
    with SessionLocal() as db:
        for rid, label in ((rid_a, "A"), (rid_b, "B")):
            db.add(Restaurante(id=rid, nome=f"Canal iFood {label} {suffix}", plano="premium"))
            db.flush()
            user = Usuario(
                restaurante_id=rid,
                nome=f"Admin {label}",
                email=f"admin-{label.lower()}-{suffix}@koma.local",
                senha_hash="x",
                role="admin",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            db.flush()
            db.add(CaixaTurno(restaurante_id=rid, aberto_por_id=user.id, status="aberto", saldo_inicial=100.0))
            cat = Categoria(id=f"cat-{label}-{suffix}", restaurante_id=rid, nome="Pratos")
            db.add(cat)
            db.flush()
            db.add(
                Produto(
                    id=f"prod-{label}-{suffix}",
                    restaurante_id=rid,
                    categoria_id=cat.id,
                    nome="Prato Canal",
                    preco=40.0,
                    ativo=True,
                )
            )
        db.commit()
        user_a = db.query(Usuario).filter(Usuario.restaurante_id == rid_a).one()
        user_b = db.query(Usuario).filter(Usuario.restaurante_id == rid_b).one()
        return {
            "rid_a": rid_a,
            "rid_b": rid_b,
            "prod_a": f"prod-A-{suffix}",
            "headers_a": {"Authorization": f"Bearer {create_access_token(str(user_a.id), rid_a, role='admin')}"},
            "headers_b": {"Authorization": f"Bearer {create_access_token(str(user_b.id), rid_b, role='admin')}"},
        }


def test_connection_states_test_vs_prod_idle_vs_error_and_isolation(channel_env):
    client = TestClient(app)
    headers_a = channel_env["headers_a"]
    headers_b = channel_env["headers_b"]
    merchant_uuid = str(uuid.uuid4())

    # 1. Estado inicial: não conectado, sem expor tokens/segredos
    r0 = client.get("/api/integracoes/canais/ifood", headers=headers_a)
    assert r0.status_code == 200
    body0 = r0.json()
    assert body0["connection"]["state"] == "nao_conectado"
    assert body0["connection"]["server_managed_credentials"] is True
    assert "client_secret" not in str(body0).lower()
    assert "access_token" not in str(body0).lower()

    result = client.put(
        "/api/integracoes/canais/ifood/conexao",
        json={"merchant_id": merchant_uuid, "merchant_name": "Loja Teste A", "environment": "test"},
        headers=headers_a,
    )
    assert result.status_code == 200
    assert result.json()["connection"]["state"] == "aguardando_autorizacao"
    assert result.json()["connection"]["merchant_id"] == merchant_uuid
    assert not any(result.json()["connection"]["authorized_modules"].values())

    # A simulação de autorização vem da infraestrutura de teste, jamais do formulário.
    with SessionLocal(restaurante_id=channel_env["rid_a"]) as db:
        row = db.query(BindingRow).filter_by(merchant_id=merchant_uuid).one()
        assert not row.active
        assert not row.auto_accept
        row.active = True
        row.authorization_status = "authorized"
        row.authorized_modules = {"events": True, "order": True}
        db.commit()

    conn_ok = client.get("/api/integracoes/canais/ifood", headers=headers_a).json()["connection"]
    assert conn_ok["state"] == "conectado"
    assert conn_ok["activity_state"] == "idle_no_orders"
    assert conn_ok["authorized_modules"]["catalog"] is False

    updated = client.put(
        "/api/integracoes/canais/ifood/conexao",
        json={"merchant_id": merchant_uuid, "merchant_name": "Loja revisada", "environment": "test"},
        headers=headers_a,
    )
    assert updated.status_code == 200
    assert updated.json()["connection"]["authorized_modules"] == conn_ok["authorized_modules"]
    assert client.get("/api/integracoes/canais/ifood", headers=headers_b).json()["connection"]["state"] == "nao_conectado"

    with SessionLocal(restaurante_id=channel_env["rid_a"]) as db:
        row = db.query(BindingRow).filter_by(merchant_id=merchant_uuid).one()
        row.last_sync_error = "Falha de transporte em ambiente de teste"
        db.commit()
    conn_err = client.get("/api/integracoes/canais/ifood", headers=headers_a).json()["connection"]
    assert conn_err["state"] == "acao_necessaria"
    assert conn_err["activity_state"] == "error"

    # 7. Desconectar retorna a nao_conectado
    r_disc = client.post("/api/integracoes/canais/ifood/desconectar", headers=headers_a)
    assert r_disc.status_code == 200
    assert r_disc.json()["connection"]["state"] == "nao_conectado"


def test_payment_mappings_mixed_unknown_inactive_and_history_preservation(channel_env):
    client = TestClient(app)
    rid = channel_env["rid_a"]
    headers = channel_env["headers_a"]

    # 1. Pedido histórico pré-pago via Pix online iFood (distinto de Pix manual KÔMA)
    binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="m-pay-1", restaurant_id=rid, active=True)
    intake = MarketplaceOrderIntake(
        provider="ifood",
        merchant_id="m-pay-1",
        external_order_id="ord-pay-hist-1",
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(MarketplaceOrderItem(external_item_id="i1", product_id=channel_env["prod_a"], quantity=Decimal("1"), unit_price=Decimal("40.00")),),
        payment=MarketplaceOrderPayment(status="prepaid", method="PIX", customer_total=Decimal("40.00")),
        customer=CustomerInput(name="Cliente Pago Online"),
    )
    with SessionLocal() as db:
        res = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        comanda_before = db.get(Comanda, res.order.check_id)
        assert comanda_before.online_payment_status == "approved"
        assert comanda_before.delivery_forma_pagamento == "PIX"

    # 2. Desativar forma interna do PIX pré-pago move a regra para "review"
    r_map = client.put(
        "/api/integracoes/canais/ifood/recebimentos",
        json={
            "bucket": "prepaid",
            "external_method": "PIX",
            "external_brand": "",
            "internal_method": "ifood_online",
            "internal_active": False,
        },
        headers=headers,
    )
    assert r_map.status_code == 200
    review_rows = r_map.json()["settings"]["payment_mappings"]["review"]
    assert any(r["external_method"] == "PIX" and r["review_reason"] == "inactive_internal_method" for r in review_rows)

    # 3. Pedido histórico permanece intacto (mudança de vínculo não reescreve histórico)
    with SessionLocal() as db:
        comanda_after = db.get(Comanda, res.order.check_id)
        assert comanda_after.online_payment_status == "approved"
        assert comanda_after.delivery_forma_pagamento == "PIX"

        # 4. Classificação mista (online + entrega) e método desconhecido
        mixed = classify_ifood_payment_for_display(
            db,
            restaurant_id=rid,
            methods=[
                {"type": "ONLINE", "method": "CREDIT", "brand": "VISA", "value": 25.00},
                {"type": "OFFLINE", "method": "CASH", "brand": "", "value": 15.00},
            ],
        )
        assert mixed["is_mixed"] is True
        assert mixed["paid_online_amount"] == 25.0
        assert mixed["collect_on_delivery_amount"] == 15.0
        assert mixed["payout_received"] is False
        assert mixed["parts"][0]["is_manual_pix"] is False
        assert mixed["parts"][1]["requires_local_collection"] is True

        unknown = classify_ifood_payment_for_display(
            db,
            restaurant_id=rid,
            methods=[{"type": "OFFLINE", "method": "CRYPTO_UNKNOWN", "value": 40.00}],
        )
        assert unknown["needs_review"] is True
        assert unknown["parts"][0]["review_reason"] == "unknown_or_unlinked_method"


@pytest.mark.parametrize("scenario", ["verified", "ambiguous", "pending"])
def test_legacy_form_cannot_overwrite_or_disconnect_onboarding(channel_env, scenario):
    client = TestClient(app)
    headers = channel_env["headers_a"]
    rid = channel_env["rid_a"]
    merchant = str(uuid.uuid4())
    channel = "/api/integracoes/canais/ifood"
    if scenario == "pending":
        result = client.post(
            channel + "/onboarding", headers=headers,
            json={"cnpj": "11222333000181", "merchant_id": merchant},
        )
        assert result.status_code == 201
    else:
        with SessionLocal(restaurante_id=rid) as db:
            for unit in ([merchant, str(uuid.uuid4())] if scenario == "ambiguous" else [merchant]):
                db.add(BindingRow(
                    restaurante_id=rid, provider="ifood", merchant_id=unit,
                    active=scenario == "ambiguous", authorization_status="authorized",
                    environment="production", auto_accept=False,
                ))
            db.commit()
    connection = client.get(channel, headers=headers).json()["connection"]
    if scenario == "ambiguous":
        assert connection["state"] == "acao_necessaria"
        assert connection["merchant_id"] is None
    else:
        assert connection["state"] != "conectado"
    assert client.put(
        channel + "/conexao", headers=headers, json={"merchant_id": str(uuid.uuid4())},
    ).status_code == 422
    assert client.post(channel + "/desconectar", headers=headers).status_code == 409
    with SessionLocal(restaurante_id=rid) as db:
        rows = db.query(BindingRow).filter_by(restaurante_id=rid, provider="ifood").all()
        if scenario == "pending":
            assert not rows
            return
        assert len(rows) == (2 if scenario == "ambiguous" else 1)
        assert merchant in {row.merchant_id for row in rows}
        assert all(row.active == (scenario == "ambiguous") for row in rows)
        assert all(row.authorization_status == "authorized" for row in rows)


def test_merchant_only_authorized_test_scope(channel_env, monkeypatch):
    import httpx
    from app.services.ifood_readiness import _TEST_APP

    client = TestClient(app)
    path = "/api/integracoes/canais/ifood/merchant"
    merchant = str(uuid.uuid4())
    headers = channel_env["headers_a"]
    rid = channel_env["rid_a"]
    for key, val in dict(PILOT_ENVIRONMENT="test", PILOT_RESTAURANT_ID=str(rid), PILOT_MERCHANT_ID=merchant,
                         CLIENT_ID=str(_TEST_APP), CLIENT_SECRET="fixture", PILOT_ENABLED="0").items():
        monkeypatch.setenv("KOMA_IFOOD_" + key, val)
    monkeypatch.setenv("ENVIRONMENT", "test")
    calls = []

    original_send = httpx.Client._send_single_request

    def send(self, request, **kwargs):
        if self is client:
            return original_send(self, request, **kwargs)
        resource = request.url.path.split("/")[-1]
        calls.append(resource)
        return httpx.Response(200, json={
            "token": dict(accessToken="fixture", type="bearer", expiresIn=3600),
            merchant: {"id": merchant},
            "status": [dict(operation="DELIVERY", salesChannel="MARKETPLACE", state="CLOSED", available=False)],
            "opening-hours": {"shifts": []}, "interruptions": [],
        }[resource])

    monkeypatch.setattr(httpx.Client, "_send_single_request", send)
    assert client.get(path, headers=channel_env["headers_b"]).status_code == 403
    with SessionLocal(restaurante_id=rid) as db:
        row = BindingRow(restaurante_id=rid, provider="ifood", merchant_id=merchant, environment="test",
                         active=True, auto_accept=False, authorization_status="authorized",
                         authorized_modules={"events": True, "order": True})
        db.add(row)
        db.commit()
        assert client.get(path, headers=headers).status_code == 403
        assert not calls
        row.authorized_modules = dict(row.authorized_modules, merchant=True)
        db.commit()
    result = client.get(path, headers=headers)
    assert result.status_code == 200
    assert result.json()["operations"][0]["available"] is False
    assert calls == ["token", merchant, "opening-hours", "interruptions", "status"]
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert client.get(path, headers=headers).status_code == 403
    assert len(calls) == 5

    monkeypatch.setenv("ENVIRONMENT", "test")
    change = dict(action="hours", revision=result.json()["revision"], confirm="sandbox",
                  day="MONDAY", shifts=[dict(dayOfWeek="MONDAY", start="10:00", duration=90)])
    assert not result.json()["can_edit"]
    assert client.post(path, headers=headers, json=change).status_code == 403
    monkeypatch.setenv("KOMA_IFOOD_MERCHANT_WRITES", "sandbox")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_PRESENCE", "0")
    assert client.post(path, headers=channel_env["headers_b"], json=change).status_code == 403
    assert client.post(path, headers=headers, json=dict(change, merchant_id=merchant)).status_code == 422
    assert client.post(path, headers=headers, json=dict(change, revision="0"*64)).status_code == 409
    writes = []

    def edit(self, request, **kwargs):
        if self is not client and request.url.path.endswith("/opening-hours"):
            if request.method == "PUT":
                import json
                writes.append(json.loads(request.content))
                return httpx.Response(201)
            if writes:
                return httpx.Response(200, json=writes[-1])
        return send(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", edit)
    changed = client.post(path, headers=headers, json=change)
    assert changed.status_code == 200
    assert changed.json()["hours"][0]["start"] == "10:00:00"
    assert client.post(path, headers=headers, json=change).status_code == 409
    assert len(writes) == 1

    # A real sandbox attempt returned 201, but a subsequent GET returned no pause.
    # Report uncertain outcome and do not retry the write automatically.
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    pause_attempts = []

    def pause_without_readback(self, request, **kwargs):
        if self is not client and request.url.path.endswith("/interruptions") and request.method == "POST":
            pause_attempts.append(request.method)
            return httpx.Response(201)
        return edit(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", pause_without_readback)
    pause_result = client.post(path, headers=headers, json={
        "action": "pause", "revision": changed.json()["revision"], "confirm": "sandbox",
        "pause": {"description": "QA", "start": (now + timedelta(hours=1)).isoformat(),
                  "end": (now + timedelta(hours=2)).isoformat()},
    })
    assert pause_result.status_code == 502
    assert "não repita" in pause_result.json()["detail"].lower()
    assert pause_attempts == ["POST"]

    # Upstream 409 on pause overlap maps to HTTP 409 (not 502) and does not retry
    overlap_attempts = []

    def pause_overlap(self, request, **kwargs):
        if self is not client and request.url.path.endswith("/interruptions") and request.method == "POST":
            overlap_attempts.append(request.method)
            return httpx.Response(409, json={"message": "InterruptionOverlap"})
        return edit(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", pause_overlap)
    overlap_res = client.post(path, headers=headers, json={
        "action": "pause", "revision": changed.json()["revision"], "confirm": "sandbox",
        "pause": {"description": "QA Overlap", "start": (now + timedelta(hours=1)).isoformat(),
                  "end": (now + timedelta(hours=2)).isoformat()},
    })
    assert overlap_res.status_code == 409
    assert overlap_attempts == ["POST"]

    # Upstream 400 on opening-hours conflict maps to HTTP 400
    def hours_conflict(self, request, **kwargs):
        if self is not client and request.url.path.endswith("/opening-hours") and request.method == "PUT":
            return httpx.Response(400, json={"message": "Overlapping shifts"})
        return edit(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", hours_conflict)
    conflict_res = client.post(path, headers=headers, json={
        "action": "hours", "revision": changed.json()["revision"], "confirm": "sandbox",
        "day": "TUESDAY", "shifts": [{"dayOfWeek": "TUESDAY", "start": "11:00", "duration": 120}],
    })
    assert conflict_res.status_code == 400

    # Paginated merchants list endpoint (/merchants?page=1&size=10)
    def list_handler(self, request, **kwargs):
        if self is not client and request.url.path == "/merchant/v1.0/merchants":
            return httpx.Response(200, json=[{"id": merchant, "name": "Loja Sandbox", "corporateName": "KOMA LTDA"}])
        return edit(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", list_handler)
    listed = client.get("/api/integracoes/canais/ifood/merchants?page=1&size=10", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["items"][0]["id"] == merchant
    assert listed.json()["page"] == 1
    assert listed.json()["size"] == 10

    # Upstream 429 propagates Retry-After
    def rate_limited(self, request, **kwargs):
        if self is not client and request.url.path.endswith("/status"):
            return httpx.Response(429, headers={"Retry-After": "45"})
        return edit(self, request, **kwargs)

    monkeypatch.setattr(httpx.Client, "_send_single_request", rate_limited)
    limited_res = client.get(path, headers=headers)
    assert limited_res.status_code == 429
    assert limited_res.headers.get("retry-after") == "45"


def test_recent_inbox_wins_over_old_binding_and_is_scoped(channel_env):
    rid, mid = channel_env["rid_a"], str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(BindingRow(restaurante_id=rid, provider="ifood", merchant_id=mid, active=True,
                          authorization_status="authorized", authorized_modules={"events": True, "order": True},
                          auto_accept=False, environment="test", last_event_at=now - timedelta(hours=1)))
        for unit, when in [(mid, now - timedelta(minutes=2)), (str(uuid.uuid4()), now)]:
            db.add(IfoodInboxEvent(restaurante_id=rid, merchant_id=unit, event_id=str(uuid.uuid4()),
                                   order_id=str(uuid.uuid4()), code="PLC", full_code="PLACED",
                                   occurred_at=when, received_at=when))
        db.commit()
    connection = TestClient(app).get("/api/integracoes/canais/ifood", headers=channel_env["headers_a"]).json()["connection"]
    assert connection["activity_state"] == "active_recent"
    assert datetime.fromisoformat(connection["last_event_at"]).replace(tzinfo=timezone.utc) == now - timedelta(minutes=2)
    assert connection["order_test_ready"] is False


def test_ready_for_sandbox_requires_exact_scope_and_open_shift_without_extra_modules(channel_env, monkeypatch):
    from app.models import MarketplaceCatalogLink
    from app.services.ifood_readiness import _TEST_APP

    rid, mid = channel_env["rid_a"], str(uuid.uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(BindingRow(restaurante_id=rid, provider="ifood", merchant_id=mid, active=True,
                          authorization_status="authorized", authorized_modules={"events": True, "order": True},
                          auto_accept=False, environment="test"))
        db.add(MarketplaceCatalogLink(restaurante_id=rid, provider="ifood", merchant_id=mid,
                                      external_path_key=str(uuid.uuid4()), local_id=channel_env["prod_a"]))
        db.commit()
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_TEST_APP))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "fixture")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(uuid.uuid4()))
    client = TestClient(app)

    def ready():
        response = client.get("/api/integracoes/canais/ifood", headers=channel_env["headers_a"])
        return response.json()["connection"]["order_test_ready"]

    assert ready() is False
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", mid)
    assert ready() is True
    with SessionLocal(restaurante_id=rid) as db:
        db.query(CaixaTurno).filter_by(restaurante_id=rid).one().status = "fechado"
        db.commit()
    assert ready() is False


@pytest.mark.parametrize("later", ["target", "conflict", "old"])
def test_merchant_hours_accepted_waits_for_durable_authenticated_readback(channel_env, monkeypatch, later):
    import httpx
    import json
    from app.services.ifood_readiness import _TEST_APP

    client = TestClient(app)
    path = "/api/integracoes/canais/ifood/merchant"
    merchant = str(uuid.uuid4())
    headers, rid = channel_env["headers_a"], channel_env["rid_a"]
    for key, val in dict(PILOT_ENVIRONMENT="test", PILOT_RESTAURANT_ID=str(rid), PILOT_MERCHANT_ID=merchant,
                         CLIENT_ID=str(_TEST_APP), CLIENT_SECRET="fixture", PILOT_ENABLED="0",
                         PILOT_PRESENCE="0", MERCHANT_WRITES="sandbox").items():
        monkeypatch.setenv("KOMA_IFOOD_" + key, val)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(BindingRow(restaurante_id=rid, provider="ifood", merchant_id=merchant, environment="test",
                          active=True, auto_accept=False, authorization_status="authorized",
                          authorized_modules={"events": True, "order": True, "merchant": True}))
        db.commit()

    original_send = httpx.Client._send_single_request
    writes, observed, claims = [], [], []

    def send(self, req, **kw):
        nonlocal observed
        if self is client:
            return original_send(self, req, **kw)
        resource = req.url.path.rsplit("/", 1)[-1]
        if req.method == "PUT":
            # Verify claim really committed before the external send.
            with SessionLocal(restaurante_id=rid) as db:
                row = db.query(BindingRow).filter_by(merchant_id=merchant).one()
                claims.append(getattr(row, "merchant_hours_receipt", None))
            writes.append(json.loads(req.content)["shifts"])
            return httpx.Response(201)
        return httpx.Response(200, json={
            "token": dict(accessToken="fixture", type="bearer", expiresIn=3600),
            merchant: {"id": merchant}, "status": [], "interruptions": [],
            "opening-hours": {"shifts": observed},
        }[resource])

    monkeypatch.setattr(httpx.Client, "_send_single_request", send)
    before = client.get(path, headers=headers).json()
    request = dict(action="hours", revision=before["revision"], confirm="sandbox", day="SATURDAY",
                   shifts=[dict(dayOfWeek="SATURDAY", start="10:00", duration=540)])
    pending = client.post(path, headers=headers, json=request)
    assert pending.status_code == 202
    assert claims[0]["status"] == "sending"
    body = pending.json()
    assert body["hours"] == [] and body["hours_reconciliation"]["status"] == "pending"
    assert body["can_edit"] is False
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(BindingRow).filter_by(merchant_id=merchant).one()
        assert row.merchant_hours_receipt["status"] == "pending"
        assert row.merchant_hours_receipt["target"] == writes[0]
        assert row.merchant_hours_receipt["expected"] == []
    assert client.get(path, headers=channel_env["headers_b"]).status_code == 403
    # Replay and a different request must not send another PUT.
    assert client.post(path, headers=headers, json=request).status_code == 202
    different = {**request, "day": "SUNDAY", "shifts": [{"dayOfWeek": "SUNDAY", "start": "09:00", "duration": 180}]}
    assert client.post(path, headers=headers, json=different).status_code == 409
    if later == "target":
        observed = writes[0]
    elif later == "conflict":
        observed = [{"dayOfWeek": "SATURDAY", "start": "12:00:00", "duration": 30}]
    refreshed = client.get(path, headers=headers)
    assert refreshed.status_code == 200
    assert refreshed.json()["hours"] == observed
    state = {"target": "matched", "conflict": "conflict", "old": "pending"}[later]
    assert refreshed.json()["hours_reconciliation"]["status"] == state
    assert refreshed.json()["can_edit"] == (later == "target")
    assert len(writes) == 1
    if later == "target":
        # A legitimate reversal can restore the same remote snapshot as the
        # original request; that old revision must still not replay its PUT.
        reversal = {**request, "revision": refreshed.json()["revision"], "shifts": []}
        assert client.post(path, headers=headers, json=reversal).status_code == 202
        observed = []
        reversed_state = client.get(path, headers=headers).json()
        assert reversed_state["hours_reconciliation"]["status"] == "matched"
        assert client.post(path, headers=headers, json=request).status_code == 409
        assert len(writes) == 2
