"""Simulação ponta a ponta do ciclo oficial iFood e cenários de falha pré-sandbox."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import os
import uuid

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
from app.adapters.orders.ifood_catalog_mapping import (
    IfoodCatalogLink,
    IfoodCatalogMapping,
    IfoodCatalogMappingError,
)
from app.adapters.orders.ifood_order_translator import IfoodOrderTranslator
from app.application.orders.commands import AcceptOrderCommand, CreateOrderCommand, OrderItemInput
from app.application.orders.marketplace_ingress import UnmappedMarketplaceItemError
from app.application.orders.service import OrderApplicationService
from app.database import SessionLocal, TenantSession
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ExternalOrderReference,
    IfoodInboxEvent,
    Insumo,
    IntegrationOutbox,
    MarketplaceMerchantBinding,
    Motoboy,
    OpcaoModificador,
    GrupoModificador,
    ProdutoGrupoModificador,
    PrintJob,
    Produto,
    ProdutoInsumo,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.ifood_event_ingress import IfoodEventIngress
from app.services.marketplace_inbox_consumer import (
    claim_due_events,
    consume_tenant_inbox,
    process_claimed_event,
    reprocess_inbox_event,
    run_inbox_cycle,
)
from app.services.marketplace_outbound_sync import IfoodOutboundSyncService
from test_marketplace_inbox_consumer import pg17_envs  # noqa: F401


MERCHANT_UUID = UUID_MERCHANT = uuid.UUID("11111111-1111-4111-8111-111111111111")
PROD_EXT_UUID = uuid.UUID("22222222-2222-4222-8222-222222222222")
OPT_EXT_UUID = uuid.UUID("33333333-3333-4333-8333-333333333333")


def _build_ifood_order_payload(
    *,
    order_id: uuid.UUID,
    merchant_uuid: uuid.UUID = MERCHANT_UUID,
    order_type: str = "DELIVERY",
    delivered_by: str = "MERCHANT",
    prepaid: bool = True,
) -> dict:
    payload: dict = {
        "id": str(order_id),
        "displayId": "4242",
        "orderType": order_type,
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-05T14:00:00Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(merchant_uuid), "name": "Loja Teste iFood"},
        "customer": {"name": "Cliente iFood Teste", "phone": {"number": "11999998888"}},
        "items": [
            {
                "index": 1,
                "id": str(PROD_EXT_UUID),
                "uniqueId": str(uuid.uuid4()),
                "name": "Burger iFood",
                "quantity": 1,
                "unit": "UN",
                "unitPrice": 32.00,
                "price": 32.00,
                "optionsPrice": 5.00,
                "totalPrice": 37.00,
                "options": [
                    {
                        "index": 1,
                        "id": str(OPT_EXT_UUID),
                        "name": "Bacon Extra",
                        "quantity": 1,
                        "unit": "UN",
                        "unitPrice": 5.00,
                        "price": 5.00,
                    }
                ],
            }
        ],
        "total": {
            "subTotal": 37.00,
            "deliveryFee": 8.00 if order_type == "DELIVERY" else 0.00,
            "benefits": 0.00,
            "additionalFees": 0.00,
            "orderAmount": 45.00 if order_type == "DELIVERY" else 37.00,
        },
        "payments": {
            "prepaid": 45.00 if prepaid and order_type == "DELIVERY" else (37.00 if prepaid else 0.00),
            "pending": 0.00 if prepaid else (45.00 if order_type == "DELIVERY" else 37.00),
            "methods": [
                {
                    "value": 45.00 if order_type == "DELIVERY" else 37.00,
                    "currency": "BRL",
                    "type": "ONLINE" if prepaid else "OFFLINE",
                    "method": "CREDIT" if prepaid else "CASH",
                    **({} if prepaid else {"cash": {"changeFor": 50.00}}),
                }
            ],
        },
    }
    if order_type == "DELIVERY":
        payload["delivery"] = {
            "mode": "DEFAULT",
            "deliveredBy": delivered_by,
            "deliveryDateTime": "2026-12-05T14:40:00Z",
            "deliveryAddress": {
                "streetName": "Av. Brasil",
                "streetNumber": "100",
                "formattedAddress": "Av. Brasil, 100",
                "neighborhood": "Centro",
                "city": "São Paulo",
                "state": "SP",
                "postalCode": "01000000",
            },
        }
    elif order_type == "TAKEOUT":
        payload["takeout"] = {"mode": "DEFAULT", "takeoutDateTime": "2026-12-05T14:25:00Z"}
    return payload


@pytest.fixture()
def sim_env():
    return _make_sim_env()


def _make_sim_env(seed_sessions=SessionLocal):
    suffix = uuid.uuid4().hex[:6]
    merchant_uuid = uuid.uuid4()
    with seed_sessions() as db:
        rest = Restaurante(id=50_000 + int(suffix, 16), nome=f"Sim iFood {suffix}", plano="premium")
        db.add(rest)
        db.flush()

        user = Usuario(
            restaurante_id=rest.id,
            nome="Caixa Sim",
            email=f"sim-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()

        db.add(CaixaTurno(restaurante_id=rest.id, aberto_por_id=user.id, status="aberto", saldo_inicial=100.0))

        cat = Categoria(id=f"cat-{suffix}", restaurante_id=rest.id, nome="Lanches")
        db.add(cat)
        db.flush()

        prod = Produto(id=f"prod-{suffix}", restaurante_id=rest.id, categoria_id=cat.id, nome="Burger", preco=30.0, ativo=True)
        db.add(prod)
        db.flush()

        grp = GrupoModificador(id=f"grp-{suffix}", restaurante_id=rest.id, nome="Extras", tipo="opcional")
        db.add(grp)
        db.flush()
        opt = OpcaoModificador(id=f"opt-{suffix}", restaurante_id=rest.id, grupo_id=grp.id, nome="Bacon", preco_adicional=4.0, ativo=True)
        db.add(opt)
        db.flush()
        db.add(ProdutoGrupoModificador(restaurante_id=rest.id, produto_id=prod.id, grupo_id=grp.id))

        ing = Insumo(id=f"ins-{suffix}", restaurante_id=rest.id, nome=f"Pão {suffix}", unidade_medida="un", estoque_atual=10.0, estoque_minimo=1.0)
        db.add(ing)
        db.flush()
        db.add(ProdutoInsumo(restaurante_id=rest.id, produto_id=prod.id, insumo_id=ing.id, quantidade=1.0))

        motoboy = Motoboy(restaurante_id=rest.id, nome="Motoboy Sim", telefone="11911112222", ativo=True)
        db.add(motoboy)

        db.add(
            MarketplaceMerchantBinding(
                id=f"bind-{suffix}",
                restaurante_id=rest.id,
                provider="ifood",
                merchant_id=str(merchant_uuid),
                active=True,
                auto_accept=False,
            )
        )
        db.commit()

        token = create_access_token(subject=user.id, restaurante_id=rest.id, role="admin")
        mapping = IfoodCatalogMapping(
            restaurant_id=rest.id,
            merchant_id=merchant_uuid,
            links=(
                IfoodCatalogLink(path=(PROD_EXT_UUID,), local_id=prod.id),
                IfoodCatalogLink(path=(PROD_EXT_UUID, OPT_EXT_UUID), local_id=opt.id),
            ),
        )
        return {
            "rid": rest.id,
            "merchant_uuid": merchant_uuid,
            "prod_id": prod.id,
            "category_id": cat.id,
            "group_id": grp.id,
            "opt_id": opt.id,
            "ing_id": ing.id,
            "motoboy_id": motoboy.id,
            "mapping": mapping,
            "headers": {"Authorization": f"Bearer {token}"},
            "client": TestClient(app),
        }


@pytest.fixture
def authorized_pilot(sim_env, monkeypatch):
    rid, merchant = sim_env["rid"], sim_env["merchant_uuid"]
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(merchant))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", "synthetic")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "synthetic")
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(merchant)).one()
        row.authorization_status = "authorized"
        row.authorized_modules = {"events": True, "order": True}
        db.commit()


@pytest.mark.usefixtures("authorized_pilot")
def test_full_ifood_mock_cycle_poll_ack_translate_kanban_and_outbound_sync(sim_env):
    rid = sim_env["rid"]
    merchant_uuid = sim_env["merchant_uuid"]
    client = sim_env["client"]
    headers = sim_env["headers"]

    order_merchant_id = uuid.uuid4()
    order_ifood_id = uuid.uuid4()
    event_1 = uuid.uuid4()
    event_2 = uuid.uuid4()

    orders_db = {
        str(order_merchant_id): _build_ifood_order_payload(order_id=order_merchant_id, merchant_uuid=merchant_uuid, order_type="DELIVERY", delivered_by="MERCHANT", prepaid=True),
        str(order_ifood_id): _build_ifood_order_payload(order_id=order_ifood_id, merchant_uuid=merchant_uuid, order_type="DELIVERY", delivered_by="IFOOD", prepaid=True),
    }
    outbound_calls: list[tuple[str, str, dict | None]] = []

    def _transport(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/authentication/v1.0/oauth/token":
            return httpx.Response(200, json={"accessToken": "tok-sim", "type": "Bearer", "expiresIn": 3600})
        if path == "/events/v1.0/events:polling":
            return httpx.Response(
                200,
                json=[
                    {"id": str(event_1), "code": "PLC", "fullCode": "PLACED", "orderId": str(order_merchant_id), "merchantId": str(merchant_uuid), "createdAt": "2026-12-05T14:00:00Z"},
                    {"id": str(event_2), "code": "PLC", "fullCode": "PLACED", "orderId": str(order_ifood_id), "merchantId": str(merchant_uuid), "createdAt": "2026-12-05T14:00:01Z"},
                ],
            )
        if path == "/events/v1.0/events/acknowledgment":
            outbound_calls.append(("POST", path, json.loads(request.content.decode())))
            return httpx.Response(202)
        if path.startswith("/order/v1.0/orders/") and request.method == "GET":
            oid = path.split("/")[-1]
            return httpx.Response(200, json=orders_db[oid])
        if request.method == "POST" and path.startswith("/order/v1.0/orders/"):
            body = json.loads(request.content.decode()) if request.content else None
            outbound_calls.append(("POST", path, body))
            return httpx.Response(202)
        return httpx.Response(404)

    http_client = httpx.Client(transport=httpx.MockTransport(_transport))
    api = IfoodAPI(http_client, IfoodApplicationCredentials("cid", "csec"))
    ingress = IfoodEventIngress(SessionLocal, {merchant_uuid: rid})

    # 1. Poll + Persist + ACK em lote
    poll_res = ingress.poll(api)
    assert poll_res.inserted == 2
    assert any(c[1] == "/events/v1.0/events/acknowledgment" for c in outbound_calls)

    # 2. Consumidor durável busca detalhes fora da transação e traduz com IfoodOrderTranslator
    def _fetch(provider: str, merchant_id: str, external_order_id: str):
        raw = api.get_order(uuid.UUID(external_order_id), merchant_id=uuid.UUID(merchant_id))
        return IfoodOrderTranslator.translate(
            raw,
            mapping=sim_env["mapping"],
            restaurant_id=rid,
            expected_merchant_id=uuid.UUID(merchant_id),
            expected_order_id=uuid.UUID(external_order_id),
        )

    cycle = run_inbox_cycle(SessionLocal, details_fetcher=_fetch, worker_id="w-sim")
    assert len(cycle[rid]) == 2, cycle[rid]
    assert all(r.created for r in cycle[rid]), [r.error for r in cycle[rid]]

    # 3. Kanban pendentes lista os dois pedidos
    pendentes = client.get("/comandas/delivery/pendentes", headers=headers).json()
    by_ext = {}
    with SessionLocal() as db:
        for ref in db.query(ExternalOrderReference).filter(ExternalOrderReference.restaurante_id == rid).all():
            by_ext[ref.external_order_id] = db.query(Comanda).filter(Comanda.restaurante_id == rid).all()
        refs = {r.external_order_id: r.internal_order_id for r in db.query(ExternalOrderReference).filter(ExternalOrderReference.restaurante_id == rid).all()}
        c_merchant = db.query(Comanda).join(Comanda.lancamentos).filter(Comanda.restaurante_id == rid, Comanda.lancamentos.any(id=refs[str(order_merchant_id)])).one()
        c_ifood = db.query(Comanda).join(Comanda.lancamentos).filter(Comanda.restaurante_id == rid, Comanda.lancamentos.any(id=refs[str(order_ifood_id)])).one()
        cid_m, cid_i = c_merchant.id, c_ifood.id

    assert {o["id"] for o in pendentes} >= {cid_m, cid_i}

    # 4. PR #1699: fechar antes de pronto/trânsito retorna 409
    early_close = client.put(f"/comandas/{cid_m}/fechar", headers=headers)
    assert early_close.status_code == 409

    # 5. Aceite -> Pronto -> Despacho (MERCHANT envia /dispatch; IFOOD pula /dispatch) -> Fechar
    assert client.put(f"/comandas/{cid_m}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
    assert client.put(f"/comandas/{cid_i}/delivery/status?status_novo=aceito", headers=headers).status_code == 200

    assert client.put(f"/comandas/{cid_m}/delivery/status?status_novo=pronto", headers=headers).status_code == 200
    assert client.put(f"/comandas/{cid_i}/delivery/status?status_novo=pronto", headers=headers).status_code == 200

    assert client.post(f"/comandas/{cid_m}/delivery/despachar", json={"motoboy_id": sim_env["motoboy_id"]}, headers=headers).status_code == 200
    assert client.put(f"/comandas/{cid_i}/delivery/status?status_novo=transito", headers=headers).status_code == 200

    # Exercise a replay and a dispatch received before ready in the outbox.
    with SessionLocal() as db:
        rows = db.query(IntegrationOutbox).filter_by(restaurante_id=rid).order_by(
            IntegrationOutbox.created_at
        ).all()
        snapshots = [{
            "id": row.id,
            "restaurante_id": row.restaurante_id,
            "event_name": row.event_name,
            "aggregate_id": row.aggregate_id,
            "payload": row.payload,
        } for row in rows]
        first_dispatch = next(
            snapshot for snapshot in snapshots
            if snapshot["event_name"] == "koma.order.dispatched"
            and snapshot["payload"]["check_id"] == cid_m
        )
        with pytest.raises(IfoodAPIError, match="ready_to_pickup_pending"):
            IfoodOutboundSyncService.dispatch_snapshot(db, snapshot=first_dispatch, api=api)
        db.rollback()
        for snapshot in snapshots:
            IfoodOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=api)
        assert IfoodOutboundSyncService.dispatch_snapshot(
            db, snapshot=first_dispatch, api=api,
        )["reason"] == "already_submitted"

    sent_paths = [p for _, p, _ in outbound_calls]
    assert f"/order/v1.0/orders/{order_merchant_id}/confirm" in sent_paths
    assert f"/order/v1.0/orders/{order_merchant_id}/readyToPickup" in sent_paths
    assert f"/order/v1.0/orders/{order_merchant_id}/dispatch" in sent_paths
    assert f"/order/v1.0/orders/{order_ifood_id}/confirm" in sent_paths
    assert f"/order/v1.0/orders/{order_ifood_id}/readyToPickup" in sent_paths
    assert f"/order/v1.0/orders/{order_ifood_id}/dispatch" not in sent_paths

    # Fechamento após trânsito funciona para ambos pré-pagos
    assert client.put(f"/comandas/{cid_m}/fechar", headers=headers).status_code == 200
    assert client.put(f"/comandas/{cid_i}/fechar", headers=headers).status_code == 200


def test_failure_simulations_429_timeout_unmapped_restart_and_cancel_after_accept(sim_env):
    rid = sim_env["rid"]
    merchant_uuid = sim_env["merchant_uuid"]
    client = sim_env["client"]
    headers = sim_env["headers"]
    now = datetime(2026, 12, 5, 14, 10, tzinfo=timezone.utc)

    # 1. 429 / 503 transitório na consulta de detalhes -> backoff exponencial sem afetar canal próprio
    oid_429 = uuid.uuid4()
    ev_429 = uuid.uuid4()
    with SessionLocal() as db:
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id=str(merchant_uuid),
                event_id=str(ev_429),
                order_id=str(oid_429),
                code="PLC",
                full_code="PLACED",
                occurred_at=now,
            )
        )
        db.commit()

    def _fetch_429(_p: str, _m: str, _o: str):
        raise IfoodAPIError("order", "rate_limited", status=429, retry_after="30")

    res_429 = run_inbox_cycle(SessionLocal, details_fetcher=_fetch_429, worker_id="w-1", now=now)
    assert res_429[rid][0].status == "retry_scheduled"

    with SessionLocal() as db:
        row = db.get(IfoodInboxEvent, (rid, str(merchant_uuid), str(ev_429)))
        assert row.processing_status == "pending"
        next_at = row.next_attempt_at if row.next_attempt_at.tzinfo else row.next_attempt_at.replace(tzinfo=timezone.utc)
        assert next_at > now
        # Canal próprio segue normal durante indisponibilidade
        own = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id=sim_env["prod_id"], quantity=Decimal("1")),),
                payment_method="dinheiro",
            ),
            commit=True,
        )
        assert own.check_id is not None

    # 2. Produto sem mapeamento -> needs_review -> corrigir -> reprocess_inbox_event
    oid_unmapped = uuid.uuid4()
    ev_unmapped = uuid.uuid4()
    raw_unmapped = _build_ifood_order_payload(order_id=oid_unmapped, merchant_uuid=merchant_uuid, order_type="TAKEOUT", prepaid=True)
    with SessionLocal() as db:
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id=str(merchant_uuid),
                event_id=str(ev_unmapped),
                order_id=str(oid_unmapped),
                code="PLC",
                full_code="PLACED",
                occurred_at=now,
            )
        )
        db.commit()

    empty_mapping = IfoodCatalogMapping(restaurant_id=rid, merchant_id=merchant_uuid, links=())

    def _fetch_unmapped(_p: str, m: str, o: str):
        try:
            return IfoodOrderTranslator.translate(
                raw_unmapped, mapping=empty_mapping, restaurant_id=rid,
                expected_merchant_id=uuid.UUID(m), expected_order_id=uuid.UUID(o),
            )
        except IfoodCatalogMappingError as exc:
            raise UnmappedMarketplaceItemError(str(exc)) from exc

    res_unm = run_inbox_cycle(SessionLocal, details_fetcher=_fetch_unmapped, worker_id="w-1", now=now)
    assert res_unm[rid][0].status == "needs_review"

    from app.database import tenant_session_scope
    with SessionLocal() as db:
        with tenant_session_scope(db, rid):
            assert reprocess_inbox_event(db, restaurant_id=rid, merchant_id=str(merchant_uuid), event_id=str(ev_unmapped)) is True

    res_fixed = run_inbox_cycle(
        SessionLocal,
        details_fetcher=lambda _p, m, o: IfoodOrderTranslator.translate(
            raw_unmapped, mapping=sim_env["mapping"], restaurant_id=rid,
            expected_merchant_id=uuid.UUID(m), expected_order_id=uuid.UUID(o),
        ),
        worker_id="w-2",
        now=now + timedelta(seconds=5),
    )
    assert res_fixed[rid][0].created is True

    # 3. Reinício no meio do processamento (lease expirada) -> outro worker recupera e não duplica
    oid_crash = uuid.uuid4()
    ev_crash = uuid.uuid4()
    raw_crash = _build_ifood_order_payload(order_id=oid_crash, merchant_uuid=merchant_uuid, order_type="TAKEOUT", prepaid=True)
    with SessionLocal() as db:
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id=str(merchant_uuid),
                event_id=str(ev_crash),
                order_id=str(oid_crash),
                code="PLC",
                full_code="PLACED",
                occurred_at=now,
                processing_status="processing",
                locked_by="crashed-worker",
                locked_at=now - timedelta(seconds=120),
                attempts=1,
            )
        )
        db.commit()

    res_crash = run_inbox_cycle(
        SessionLocal,
        details_fetcher=lambda _p, m, o: IfoodOrderTranslator.translate(
            raw_crash, mapping=sim_env["mapping"], restaurant_id=rid,
            expected_merchant_id=uuid.UUID(m), expected_order_id=uuid.UUID(o),
        ),
        worker_id="recovered-worker",
        now=now,
        lease_seconds=60,
    )
    assert any(r.event_id == str(ev_crash) and r.created for r in res_crash[rid])

    # 4. Cancelamento após aceite -> estorna estoque e marca recusado mesmo se pré-pago
    with SessionLocal() as db:
        ref_unm = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.external_order_id == str(oid_unmapped),
        ).one()
        check_id = db.query(Comanda).filter(
            Comanda.restaurante_id == rid,
            Comanda.lancamentos.any(id=ref_unm.internal_order_id),
        ).one().id
        ing_before = db.get(Insumo, sim_env["ing_id"]).estoque_atual
    assert client.put(f"/comandas/{check_id}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
    with SessionLocal() as db:
        ing_after_accept = db.get(Insumo, sim_env["ing_id"]).estoque_atual
        assert ing_after_accept == ing_before - 1.0

    # Evento CANCELLED chega na inbox após aceite
    ev_cancel = uuid.uuid4()
    with SessionLocal() as db:
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id=str(merchant_uuid),
                event_id=str(ev_cancel),
                order_id=str(oid_unmapped),
                code="CAN",
                full_code="CANCELLED",
                occurred_at=now + timedelta(seconds=30),
            )
        )
        db.commit()

    res_cancel = run_inbox_cycle(
        SessionLocal,
        details_fetcher=lambda *_a: None,
        worker_id="w-cancel",
        now=now + timedelta(seconds=31),
    )
    assert any(r.event_id == str(ev_cancel) and r.status == "completed" for r in res_cancel[rid])
    with SessionLocal() as db:
        assert db.get(Comanda, check_id).delivery_status == "recusado"
        assert db.get(Insumo, sim_env["ing_id"]).estoque_atual == ing_before
        cancel_event = db.query(IntegrationOutbox).filter_by(
            restaurante_id=rid, event_name="koma.order.cancelled",
        ).one()
        assert cancel_event.payload["external_origin"] == "ifood"


@pytest.mark.usefixtures("authorized_pilot")
def test_outbound_requires_authorized_cancellation_code_and_holds_ambiguous_post(sim_env):
    rid = sim_env["rid"]
    external_id = uuid.uuid4()
    order_id = str(uuid.uuid4())
    api_calls = []

    def handle(request):
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "mock-token", "expiresIn": 3600, "type": "bearer"})
        api_calls.append(request.url.path)
        if request.url.path.endswith("/cancellationReasons"):
            return httpx.Response(200, json={"reasons": [{"cancelCodeId": "501"}, {"cancelCodeId": "503", "description": "Item indisponível"}]})
        assert request.url.path.endswith("/requestCancellation")
        assert json.loads(request.content) == {"cancellationCode": "503", "reason": "Item indisponível"}
        raise httpx.ReadTimeout("resposta perdida", request=request)

    with SessionLocal(restaurante_id=rid) as db, httpx.Client(transport=httpx.MockTransport(handle)) as client:
        db.add(ExternalOrderReference(
            restaurante_id=rid, provider="ifood", internal_order_id=order_id,
            external_order_id=str(external_id), merchant_id=str(sim_env["merchant_uuid"]),
            raw_payload={"delivered_by": "merchant"},
        ))
        db.commit()
        api = IfoodAPI(client, IfoodApplicationCredentials("test-client", "fixture-secret"))
        snapshot = {
            "restaurante_id": rid,
            "event_name": "koma.order.cancelled",
            "aggregate_id": order_id,
            "payload": {"external_origin": "ifood"},
        }

        def submit():
            return IfoodOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=api)

        assert submit()["reason"] == "external_origin"
        snapshot["payload"] = {}
        assert submit()["reason"] == "cancellation_code_required"
        assert not api_calls

        snapshot["payload"] = {"ifood_cancellation_code": "999"}
        with pytest.raises(IfoodAPIError, match="invalid_cancellation_code"):
            submit()
        assert [path.rsplit("/", 1)[-1] for path in api_calls] == ["cancellationReasons"]

        snapshot["payload"] = {"ifood_cancellation_code": "503"}
        with pytest.raises(IfoodAPIError, match="timeout"):
            submit()
        with pytest.raises(IfoodAPIError, match="reconciliation_required"):
            submit()
        assert [path.rsplit("/", 1)[-1] for path in api_calls] == [
            "cancellationReasons", "cancellationReasons", "requestCancellation",
        ]


@pytest.mark.usefixtures("authorized_pilot")
def test_food_platform_fee_replay_in_cashier(sim_env, monkeypatch):
    from pathlib import Path
    from app.models import Pagamento
    from app.services.ifood_inbox import store_ifood_events
    from app.adapters.orders.ifood_event_payload import parse_ifood_event

    raw = json.loads((Path(__file__).parent / "fixtures/ifood_prepaid_platform_fee.json").read_text())
    merchant = sim_env["merchant_uuid"]
    raw["merchant"]["id"] = str(merchant)
    rid = sim_env["rid"]
    event = parse_ifood_event({
        "id": str(uuid.uuid4()), "code": "PLC", "fullCode": "PLACED",
        "orderId": raw["id"], "merchantId": str(merchant), "createdAt": raw["createdAt"],
    })
    links = []
    with SessionLocal(restaurante_id=rid) as db:
        category = sim_env["category_id"]
        group = sim_env["group_id"]
        for index, item in enumerate(raw["items"], start=1):
            product = (uuid.UUID(item["id"]),)
            pid = str(uuid.uuid4())
            db.add(Produto(id=pid, restaurante_id=rid, categoria_id=category, nome=f"Lanche {index}",
                           preco=item["unitPrice"], ativo=True))
            db.flush()
            db.add(ProdutoGrupoModificador(restaurante_id=rid, produto_id=pid, grupo_id=group))
            links.append(IfoodCatalogLink(product, pid))
            for number, option in enumerate(item.get("options", []), start=1):
                path = (*product, uuid.UUID(option["id"]))
                entries = [(path, option, f"Extra {number}")]
                for sub, child in enumerate(option.get("customizations", []), start=1):
                    entries.append(((*path, uuid.UUID(child["id"])), child, f"Escolha {number}.{sub}"))
                for key, entry, label in entries:
                    oid = str(uuid.uuid4())
                    db.add(OpcaoModificador(id=oid, restaurante_id=rid, grupo_id=group, nome=label,
                                            preco_adicional=entry["unitPrice"], ativo=True))
                    links.append(IfoodCatalogLink(key, oid))
        db.commit()
    mapping = IfoodCatalogMapping(rid, merchant, tuple(links))

    def fetch(provider, mid, oid):
        return IfoodOrderTranslator.translate(
            raw, mapping=mapping, restaurant_id=rid, expected_merchant_id=mid, expected_order_id=oid,
        )

    def effects(db):
        return (
            db.get(Insumo, sim_env["ing_id"]).estoque_atual,
            *(db.query(model).filter_by(restaurante_id=rid).count()
              for model in (Comanda, PrintJob, IntegrationOutbox, Pagamento)),
        )

    for inserted in (1, 0):
        with SessionLocal(restaurante_id=rid) as db:
            assert store_ifood_events(db, restaurant_id=rid, events=[event]) == inserted
            db.commit()
        result = run_inbox_cycle(SessionLocal, details_fetcher=fetch, worker_id="fee-replay")
        with SessionLocal(restaurante_id=rid) as db:
            if inserted:
                assert result[rid][0].created
                original_effects = effects(db)
            else:
                assert not result.get(rid)
                assert effects(db) == original_effects
            ref = db.query(ExternalOrderReference).filter_by(restaurante_id=rid).one()
            assert ref.raw_payload["customer_total"] == 27
            assert ref.raw_payload["merchant_payout_expected"] == 26
            assert ref.raw_payload["platform_fee"]["prepaid_parts"] == [17, 10]
            assert ref.raw_payload["platform_fee"]["beneficiary"] == "ifood"
            assert ref.raw_payload["platform_fee"]["type"] == "SMALL_ORDER_FEE_35_PROMOTIONS"
    # A new unsupported charge or inconsistent settlement stays in review.
    from app.domain.orders.errors import OrderValidationError
    fee = raw["additionalFees"][0]
    for field, invalid, reason in [
        ("type", "NEW_FEE", "ifood_fee_type"),
        ("value", 2, "ifood_fee_amount_mismatch"),
    ]:
        previous = fee[field]
        fee[field] = invalid
        with pytest.raises(OrderValidationError, match=reason):
            fetch("ifood", str(merchant), raw["id"])
        fee[field] = previous
    raw["payments"]["methods"][0]["value"] -= 1
    with pytest.raises(OrderValidationError, match="ifood_fee_payment_amount_mismatch"):
        fetch("ifood", str(merchant), raw["id"])
    response = sim_env["client"].get("/comandas/delivery/pendentes", headers=sim_env["headers"])
    assert response.status_code == 200
    check, = response.json()
    assert check["prepaid_platform_fee"] == 1
    assert check["delivery_taxa"] == 5
    assert check["online_payment_status"] == "approved"
    assert sum(item["preco_unit"] for item in check["itens"]) == 21

    text = json.dumps(check["itens"], ensure_ascii=False)
    for name in ["Lanche 1", "Lanche 2", "Extra 1", "Extra 2", "Extra 3", "Extra 4",
                 "Escolha 4.1", "Escolha 4.2", "Escolha 4.3"]:
        assert name in text

    client, headers = sim_env["client"], sim_env["headers"]
    assert client.put(f"/comandas/{check['id']}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
    kitchen = client.get("/comandas/detalhes/todos", headers=headers)
    assert kitchen.status_code == 200
    projection = next(row for row in kitchen.json() if row["id"] == check["id"])
    with SessionLocal(restaurante_id=rid) as db:
        tickets = db.query(PrintJob).filter_by(restaurante_id=rid, document_type="producao").all()
        from app.application.printing.comanda_renderer import _clean_esc_text
        raw_ticket = " ".join(ticket.payload_text for ticket in tickets)
        printed = " ".join(_clean_esc_text(raw_ticket.replace(r"\x00", chr(0))).lower().split())
        assert "total do pedido: r$ 27,00" in printed
        assert "taxa de serviço ifood: r$ 1,00" in printed
        assert "origem: ifood" in printed
        assert "não cobrar" in printed
    for name in ["Lanche 1", "Lanche 2", "Extra 1", "Extra 2", "Extra 3", "Extra 4",
                 "Escolha 4.1", "Escolha 4.2", "Escolha 4.3"]:
        assert name in json.dumps(projection["itens"], ensure_ascii=False)
        assert name.lower() in printed

    from app.services import ifood_cancellation
    from app.services.outbox.dispatcher import dispatch_single_outbox_event
    calls = []

    def transport(request):
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "fixture", "type": "Bearer", "expiresIn": 3600})
        if request.url.path.endswith("/cancellationReasons"):
            return httpx.Response(200, json=[{"cancelCodeId": "503", "description": "Item indisponível"}])
        assert request.url.path.endswith("/requestCancellation")
        calls.append(json.loads(request.content))
        return httpx.Response(202)

    api = IfoodAPI(httpx.Client(transport=httpx.MockTransport(transport)), IfoodApplicationCredentials("id", "fixture"))
    monkeypatch.setattr(ifood_cancellation, "application_api", lambda: api)
    endpoint = f"/comandas/{check['id']}/ifood/cancelamento"
    client, headers = sim_env["client"], sim_env["headers"]
    assert client.get(endpoint, headers=headers).json()["reasons"][0]["code"] == "503"
    for _ in range(2):
        assert client.post(endpoint, headers=headers, json={"code": "503"}).status_code == 202
    assert client.get(endpoint, headers=headers).json()["pending"]
    with SessionLocal(restaurante_id=rid) as db:
        row = db.query(IntegrationOutbox).filter_by(restaurante_id=rid, event_name=ifood_cancellation.EVENT).one()
        for _ in range(2):
            assert dispatch_single_outbox_event(db, row)
        assert not db.get(Comanda, check["id"]).fechada
    assert calls == [{"cancellationCode": "503", "reason": "Item indisponível"}]

    cancelled = parse_ifood_event({
        "id": str(uuid.uuid4()), "code": "CAN", "fullCode": "CANCELLED", "orderId": raw["id"],
        "merchantId": str(merchant), "createdAt": "2026-01-01T13:00:00Z",
    })
    with SessionLocal(restaurante_id=rid) as db:
        assert store_ifood_events(db, restaurant_id=rid, events=[cancelled]) == 1
        db.commit()
    assert run_inbox_cycle(SessionLocal, details_fetcher=fetch, worker_id="cancel")[rid][0].status == "completed"
    with SessionLocal(restaurante_id=rid) as db:
        ref = db.query(ExternalOrderReference).filter_by(restaurante_id=rid).one()
        sync = ref.raw_payload["external_sync"]
        assert sync["external_status"] == "cancelled"
        assert sync["commands"]["request_cancellation"] == {"status": "confirmed", "event_id": cancelled.event_id}


@pytest.mark.parametrize("response_status,commercial", [(202, False), (409, False), (502, False), (502, True)])
@pytest.mark.usefixtures("authorized_pilot")
def test_pilot_ingests_one_approved_merchant_and_dispatches_from_real_outbox(
    sim_env, monkeypatch, response_status, commercial,
):
    from app.services.ifood_pilot import IfoodPilotConfig, run_ifood_pilot_cycle
    from app.services.outbox.dispatcher import dispatch_single_outbox_event

    rid, merchant = sim_env["rid"], sim_env["merchant_uuid"]
    if commercial:
        # Production policy, always on the same synthetic MockTransport.
        monkeypatch.setenv("ENVIRONMENT", "production")
        monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "production")
        monkeypatch.setenv("KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED", "1")
        monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", "synthetic")
        from app.services.ifood_catalog_linking import apply_batch_catalog_links

        with SessionLocal(restaurante_id=rid) as db:
            db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(merchant)).update(
                {"environment": "production"},
            )
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=str(merchant), entries=[
                {"external_path_key": str(PROD_EXT_UUID), "local_id": sim_env["prod_id"]},
                {"external_path_key": f"{PROD_EXT_UUID}/{OPT_EXT_UUID}", "local_id": sim_env["opt_id"]},
            ])
            db.commit()
    order_id, unmatched_order = uuid.uuid4(), uuid.uuid4()
    placed_id, unmatched_event = str(uuid.uuid4()), str(uuid.uuid4())
    other_merchant = uuid.uuid4()
    posts = []
    remote_status = "PLACED"
    reads = []

    def payload(mid, oid, eid):
        return {"id": eid, "code": "PLC", "fullCode": "PLACED", "orderId": str(oid),
                "merchantId": str(mid), "createdAt": "2026-12-05T14:00:00Z"}

    def transport(request):
        url = request.url.path
        if url.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if url.endswith(":polling"):
            assert request.headers["x-polling-merchants"] == str(merchant)
            assert "excludeHeartbeat" not in request.url.params
            return httpx.Response(200, json=[
                payload(merchant, order_id, placed_id),
                payload(other_merchant, unmatched_order, unmatched_event),
            ])
        if url.endswith("acknowledgment"):
            assert json.loads(request.content) == [{"id": placed_id}]
            return httpx.Response(202)
        if request.method == "GET" and url.endswith(str(order_id)):
            reads.append(remote_status)
            detail = _build_ifood_order_payload(order_id=order_id, merchant_uuid=merchant)
            return httpx.Response(200, json={**detail, "orderStatus": remote_status, "isTest": not commercial})
        if request.method == "POST" and url.endswith(f"{order_id}/confirm"):
            posts.append(url)
            return httpx.Response(response_status)
        raise AssertionError(f"Rota externa inesperada: {url}")

    with httpx.Client(transport=httpx.MockTransport(transport)) as client:
        api = IfoodAPI(client, IfoodApplicationCredentials("cid", "synthetic"))
        monkeypatch.setattr("app.services.ifood_cancellation.application_api", lambda: api)
        poll, outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=IfoodPilotConfig(
                rid, merchant, True, True, environment="production" if commercial else "test",
                detail_recovery_verified=commercial,
            ),
            mapping=None if commercial else sim_env["mapping"], api=api, worker_id="qa-pilot",
            production_database_catalog=commercial,
        )
        assert (poll.inserted, poll.rejected) == (1, 1)
        assert len(outcomes) == 1 and outcomes[0].created
        assert posts == []
        with SessionLocal(restaurante_id=rid) as db:
            ref = db.query(ExternalOrderReference).filter_by(external_order_id=str(order_id)).one()
            OrderApplicationService.accept_order(
                db, AcceptOrderCommand(restaurant_id=rid, order_id=ref.internal_order_id, start_preparation=False),
            )
            record = db.query(IntegrationOutbox).filter_by(
                aggregate_id=ref.internal_order_id, event_name="koma.order.accepted",
            ).one()
            if response_status != 202:
                assert not dispatch_single_outbox_event(db, record)
                assert record.status == "failed"
                assert not dispatch_single_outbox_event(db, record)
                assert record.status == "failed"
                assert len(posts) == 1
                if commercial:
                    from app.adapters.orders.ifood_event_payload import parse_ifood_event
                    from app.services.ifood_inbox import store_ifood_events

                    assert reads == ["PLACED"]
                    confirmation = parse_ifood_event({
                        **payload(merchant, order_id, str(uuid.uuid4())),
                        "code": "CFM", "fullCode": "CONFIRMED", "createdAt": "2026-12-05T14:01:00Z",
                    })
                    store_ifood_events(db, restaurant_id=rid, events=[confirmation])
                    db.commit()
                    # Match the pilot scope. A retry due in another fixture must
                    # never be served by this order's fail-on-fetch callback.
                    with SessionLocal(restaurante_id=rid) as consumer:
                        confirmed = consume_tenant_inbox(
                            consumer, restaurant_id=rid, merchant_id=str(merchant),
                            details_fetcher=lambda *_: pytest.fail("Repeated detail"), worker_id="qa-cfm",
                        )
                    assert len(confirmed) == 1 and confirmed[0].status == "completed"
                    assert reads == ["PLACED"]
                else:
                    assert reads == ["PLACED", "PLACED"]
                    remote_status = "CONFIRMED"
                assert dispatch_single_outbox_event(db, record)
                assert reads == (["PLACED"] if commercial else ["PLACED", "PLACED", "CONFIRMED"])
                assert record.status == "delivered"
                db.refresh(ref)
                assert ref.raw_payload["external_sync"]["commands"]["confirm"]["status"] == "confirmed"
            else:
                assert dispatch_single_outbox_event(db, record)
            assert dispatch_single_outbox_event(db, record)  # replay is inert
            assert len(posts) == 1
            db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid, provider="ifood").update({"active": False})
            db.commit()
            with pytest.raises(IfoodAPIError, match="inactive_binding"):
                IfoodOutboundSyncService.dispatch_snapshot(db, snapshot={
                    "restaurante_id": rid, "event_name": "koma.order.ready",
                    "aggregate_id": ref.internal_order_id,
                }, api=api)
            assert len(posts) == 1


@pytest.mark.parametrize("case", ["off", "wrong_store", "auto_accept", "multiple", "bad_mapping"])
@pytest.mark.usefixtures("authorized_pilot")
def test_pilot_blocked_before_any_provider_call(sim_env, case):
    from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, run_ifood_pilot_cycle

    rid, merchant = sim_env["rid"], sim_env["merchant_uuid"]
    mapping = sim_env["mapping"]
    if case in {"wrong_store", "auto_accept", "multiple"}:
        with SessionLocal(restaurante_id=rid) as db:
            if case == "wrong_store":
                db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid, provider="ifood").update({"merchant_id": str(uuid.uuid4())})
            elif case == "auto_accept":
                db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid, provider="ifood").update({"auto_accept": True})
            else:
                db.add(MarketplaceMerchantBinding(
                    restaurante_id=rid, provider="ifood", merchant_id=str(uuid.uuid4()), active=True,
                ))
            db.commit()
    if case == "bad_mapping":
        mapping = IfoodCatalogMapping(rid, uuid.uuid4(), mapping.links)
    with pytest.raises(IfoodPilotBlocked):
        run_ifood_pilot_cycle(
            SessionLocal, config=IfoodPilotConfig(rid, merchant, case != "off", True),
            mapping=mapping, api=None, worker_id="qa-pilot",
        )


@pytest.mark.parametrize("rid", [0, 1, 6])
def test_pilot_rejects_protected_tenants(rid):
    from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig

    with pytest.raises(IfoodPilotBlocked, match="pilot_tenant_not_eligible"):
        IfoodPilotConfig(rid, uuid.uuid4(), True)


@pytest.mark.parametrize("prepaid", [True, False])
@pytest.mark.parametrize("production_catalog", [False, True])
def test_verified_database_catalog_queue_recovers_exactly_once(sim_env, prepaid, production_catalog):
    _exercise_verified_database_catalog(sim_env, prepaid, production_catalog)


@pytest.mark.parametrize("prepaid", [True, False])
def test_production_database_catalog_recovery_against_pg17_rls(prepaid):
    owner = os.environ.get("KOMA_IFOOD_PG_TEST_URL")
    runtime = os.environ.get("KOMA_IFOOD_PG_RUNTIME_TEST_URL")
    if not owner or not runtime:
        pytest.skip("Configure URLs de PostgreSQL 17 descartável e do runtime restrito.")
    owner_url, runtime_url = make_url(owner), make_url(runtime)
    assert owner_url.get_backend_name() == runtime_url.get_backend_name() == "postgresql"
    assert owner_url.host == runtime_url.host and owner_url.host in {"127.0.0.1", "localhost"}
    assert (owner_url.port, owner_url.database) == (runtime_url.port, runtime_url.database)
    assert "test" in (owner_url.database or "").lower()
    owner_engine = create_engine(owner_url)
    runtime_engine = create_engine(runtime_url)
    try:
        with runtime_engine.connect() as conn:
            assert int(conn.scalar(text("SHOW server_version_num"))) // 10000 == 17
            assert conn.execute(text(
                "SELECT rolsuper, rolbypassrls, pg_has_role(current_user, 'koma_app', 'member'), "
                "row_security_active('ifood_inbox_events') FROM pg_roles WHERE rolname = current_user"
            )).one() == (False, False, True, True)
        seed_sessions = sessionmaker(bind=owner_engine, class_=TenantSession)
        runtime_sessions = sessionmaker(bind=runtime_engine, class_=TenantSession)
        _exercise_verified_database_catalog(
            _make_sim_env(seed_sessions), prepaid, True,
            runtime_sessions=runtime_sessions, seed_sessions=seed_sessions,
        )
    finally:
        runtime_engine.dispose()
        owner_engine.dispose()


def _exercise_verified_database_catalog(
    sim_env, prepaid, production_catalog, *, runtime_sessions=SessionLocal, seed_sessions=SessionLocal,
):
    from app.services.ifood_catalog_linking import apply_batch_catalog_links, list_catalog_linking_state
    from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, run_ifood_pilot_cycle

    rid, merchant = sim_env["rid"], sim_env["merchant_uuid"]
    order, event = uuid.uuid4(), uuid.uuid4()
    detail_reads = []

    def transport(req):
        path = req.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "test-only", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            return httpx.Response(200, json=[{"id": str(event), "code": "PLC", "fullCode": "PLACED",
                                               "orderId": str(order), "merchantId": str(merchant),
                                               "createdAt": "2026-12-05T14:00:00Z"}])
        if path.endswith("/acknowledgment"):
            return httpx.Response(202)
        if req.method == "GET" and path.endswith(str(order)):
            detail_reads.append(path)
            raw = _build_ifood_order_payload(order_id=order, merchant_uuid=merchant, prepaid=prepaid)
            raw["isTest"] = not production_catalog
            return httpx.Response(200, json=raw)
        raise AssertionError("Rota externa fora da bancada autorizada")

    with httpx.Client(transport=httpx.MockTransport(transport)) as client:
        api = IfoodAPI(client, IfoodApplicationCredentials("test", "test-only"))
        expected_env = "production" if production_catalog else "test"
        config = IfoodPilotConfig(
            rid, merchant, True, False, environment=expected_env, detail_recovery_verified=production_catalog,
        )

        def cycle():
            return run_ifood_pilot_cycle(
                runtime_sessions, config=config, mapping=None, api=api, worker_id="qa-catalog",
                production_database_catalog=production_catalog,
            )

        with pytest.raises(IfoodPilotBlocked, match=f"verified_{expected_env}_binding_required"):
            cycle()

        with runtime_sessions(restaurante_id=rid) as db:
            binding = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(merchant)).one()
            binding.environment = "test"
            binding.authorization_status = "authorized"
            binding.authorized_modules = {"events": True, "order": True}
            db.commit()

        if production_catalog:
            with pytest.raises(IfoodPilotBlocked, match="verified_production_binding_required"):
                cycle()
            with runtime_sessions(restaurante_id=rid) as db:
                binding = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(merchant)).one()
                binding.environment = "production"
                binding.authorized_modules = {"events": True, "order": False}
                db.commit()
            with pytest.raises(IfoodPilotBlocked, match="verified_production_binding_required"):
                cycle()
            assert detail_reads == []
            with runtime_sessions(restaurante_id=rid) as db:
                binding = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(merchant)).one()
                binding.authorized_modules = {"events": True, "order": True}
                db.commit()

        poll, outcomes = cycle()
        assert poll.inserted == 1
        assert len(outcomes) == 1 and outcomes[0].status == "needs_review"
        with runtime_sessions(restaurante_id=rid) as db:
            pending = list_catalog_linking_state(db, restaurant_id=rid, merchant_id=str(merchant))["pending_items"]
            assert len(pending) == 1 and pending[0]["external_path_key"] == str(PROD_EXT_UUID)
            assert db.query(ExternalOrderReference).filter_by(external_order_id=str(order)).count() == 0
            assert db.query(PrintJob).filter_by(restaurante_id=rid).count() == 0

        if production_catalog:
            other = _make_sim_env(seed_sessions)
            with runtime_sessions(restaurante_id=other["rid"]) as db:
                assert db.query(IfoodInboxEvent).filter_by(event_id=str(event)).count() == 0
                binding = db.query(MarketplaceMerchantBinding).filter_by(
                    merchant_id=str(other["merchant_uuid"]),
                ).one()
                binding.authorization_status = "authorized"
                binding.authorized_modules = {"events": True, "order": True}
                binding.environment = "production"
                db.commit()
                apply_batch_catalog_links(
                    db, restaurant_id=other["rid"], merchant_id=str(other["merchant_uuid"]), entries=[
                        {"external_path_key": str(PROD_EXT_UUID), "local_id": other["prod_id"]},
                    ],
                )
                db.commit()
            poll, outcomes = cycle()
            assert poll.duplicates == 1 and not outcomes
            assert len(detail_reads) == 1

        with runtime_sessions(restaurante_id=rid) as db:
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=str(merchant), entries=[
                {"external_path_key": str(PROD_EXT_UUID), "local_id": sim_env["prod_id"]},
                {"external_path_key": f"{PROD_EXT_UUID}/{OPT_EXT_UUID}", "local_id": sim_env["opt_id"]},
            ])
            db.commit()

        # Recriar a API descarta qualquer token/cache do primeiro ciclo.
        api = IfoodAPI(client, IfoodApplicationCredentials("test", "test-only"))
        poll, outcomes = cycle()
        assert poll.duplicates == 1
        assert len(outcomes) == 1 and outcomes[0].created
        # Tanto a retomada quanto o replay usam só o detalhe já recuperado.
        poll, outcomes = cycle()
        assert poll.duplicates == 1 and not outcomes
        assert len(detail_reads) == 1
        with runtime_sessions(restaurante_id=rid) as db:
            ref = db.query(ExternalOrderReference).filter_by(external_order_id=str(order)).one()
            assert list_catalog_linking_state(db, restaurant_id=rid, merchant_id=str(merchant))["pending_items"] == []
            assert ref.internal_order_id
            comanda = db.query(Comanda).filter_by(restaurante_id=rid).one()
            assert comanda.delivery_forma_pagamento == ("credit" if prepaid else "cash")


def test_pg17_link_guard_rejects_wrong_group_and_cross_tenant_under_concurrent_apply(pg17_envs):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from app.models import MarketplaceCatalogLink, MarketplaceCatalogPendingItem
    from app.services.ifood_catalog_linking import apply_batch_catalog_links, record_pending_catalog_item

    owner, runtime = pg17_envs["owner_sessions"], pg17_envs["runtime_sessions"]
    a, b = _make_sim_env(owner), _make_sim_env(owner)
    rid, mid = a["rid"], str(a["merchant_uuid"])
    root, ext_option = str(uuid.uuid4()), str(uuid.uuid4())
    path = f"{root}/{ext_option}"
    wrong_group, wrong_option = str(uuid.uuid4()), str(uuid.uuid4())
    with runtime(restaurante_id=rid) as db:
        binding = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=mid).one()
        binding.authorization_status = "authorized"
        binding.authorized_modules = {"events": True, "order": True}
        binding.environment = "test"
        db.add(GrupoModificador(id=wrong_group, restaurante_id=rid, nome="Outro grupo", tipo="opcional"))
        db.flush()
        db.add(OpcaoModificador(id=wrong_option, restaurante_id=rid, grupo_id=wrong_group, nome="Bacon", preco_adicional=4, ativo=True))
        db.commit()
        apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[
            {"external_path_key": root, "local_id": a["prod_id"]},
        ])
        record_pending_catalog_item(db, restaurant_id=rid, merchant_id=mid,
                                    external_path_key=path, external_name="Bacon")
        db.commit()
        with pytest.raises(ValueError):
            apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[
                {"external_path_key": path, "local_id": b["opt_id"]},
            ])
        db.rollback()

    barrier = Barrier(2)

    def try_link(local_id):
        with runtime(restaurante_id=rid) as db:
            barrier.wait(timeout=5)
            try:
                result = apply_batch_catalog_links(db, restaurant_id=rid, merchant_id=mid, entries=[
                    {"external_path_key": path, "local_id": local_id},
                ])
                db.commit()
                return result["applied"]
            except ValueError:
                db.rollback()
                return 0

    with ThreadPoolExecutor(max_workers=2) as pool:
        applied = list(pool.map(try_link, [wrong_option, a["opt_id"]]))
    assert applied == [0, 1]
    with runtime(restaurante_id=rid) as db:
        link = db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=path).one()
        assert link.local_id == a["opt_id"]
        assert db.query(MarketplaceCatalogPendingItem).filter_by(restaurante_id=rid, external_path_key=path).one().status == "resolved"
    with runtime(restaurante_id=b["rid"]) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, external_path_key=path).count() == 0
