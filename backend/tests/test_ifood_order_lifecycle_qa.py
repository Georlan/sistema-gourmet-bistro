"""Regressão ponta a ponta do ciclo completo iFood Order/Events (QA/Sandbox).

Cobre em ambiente sintético isolado (sem rede externa e sem tenants protegidos):
- ACK estritamente após persistência durável na inbox (verificado em outra sessão) e replay sem duplicação.
- Retirada (TAKEOUT) com adicionais/modificadores + customizações + observações:
  projeção no Kanban, PrintJob gerado somente após aceite manual com modificadores/observações,
  KDS (PUT /kds/itens/prontos) avançando para pronto -> readyToPickup e conclusão sem dispatch/motoboy.
- Agendado (SCHEDULED): projeção de ifood_preparation_starts_at no Kanban, bloqueio no KDS e no
  preparo antes do horário autorizado, e liberação completa na janela agendada.
- Pagamentos: cobrar na entrega (CASH + troco + benefícios MERCHANT/IFOOD) vs saldo parcial/misto
  bloqueado fail-closed (split_or_mixed_payment_not_supported).
- Recuperação após falha (crash após GET do detalhe, reutilizando IfoodOrderRecovery cifrado sem
  segundo GET) e cancelamento com códigos oficiais (cancellationReasons -> requestCancellation -> CANCELLED).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import uuid

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import select

from app.adapters.orders.ifood_api import IfoodAPI, IfoodApplicationCredentials
from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogLink, IfoodCatalogMapping
from app.application.orders.marketplace_ingress import MarketplaceIngressService
from app.database import SessionLocal
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ExternalOrderReference,
    GrupoModificador,
    IfoodInboxEvent,
    IfoodOrderRecovery,
    Insumo,
    IntegrationOutbox,
    Item,
    Lancamento,
    MarketplaceMerchantBinding,
    Motoboy,
    OpcaoModificador,
    Pagamento,
    PrintJob,
    Produto,
    ProdutoGrupoModificador,
    ProdutoInsumo,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.courier_order_projection import courier_payment
from app.services.ifood_pilot import IfoodPilotConfig, run_ifood_pilot_cycle
from app.services.outbox.dispatcher import dispatch_single_outbox_event


@pytest.fixture()
def lifecycle_env(monkeypatch):
    suffix = uuid.uuid4().hex[:6]
    rid = 80_000 + int(suffix, 16)
    merchant_uuid = uuid.uuid4()
    prod_ext_uuid = uuid.uuid4()
    opt_ext_uuid = uuid.uuid4()
    cust_ext_uuid = uuid.uuid4()
    prod_id = f"prod-lc-{suffix}"
    opt_id = f"opt-lc-{suffix}"
    cust_id = f"cust-lc-{suffix}"

    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome=f"QA Lifecycle {suffix}", plano="premium", account_type="test"))
        db.flush()
        user = Usuario(
            restaurante_id=rid,
            nome="Operador QA",
            email=f"op-lc-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()
        db.add(CaixaTurno(restaurante_id=rid, aberto_por_id=user.id, status="aberto", saldo_inicial=100.0))
        cat = Categoria(id=f"cat-lc-{suffix}", restaurante_id=rid, nome="Lanches")
        db.add(cat)
        db.flush()
        db.add(
            Produto(
                id=prod_id,
                restaurante_id=rid,
                categoria_id=cat.id,
                nome="X-Burger QA",
                preco=30.0,
                ativo=True,
            )
        )
        grp = GrupoModificador(id=f"grp-lc-{suffix}", restaurante_id=rid, nome="Adicionais", tipo="opcional")
        db.add(grp)
        db.flush()
        db.add_all([
            OpcaoModificador(
                id=opt_id, restaurante_id=rid, grupo_id=grp.id, nome="Bacon Extra", preco_adicional=6.0, ativo=True,
            ),
            OpcaoModificador(
                id=cust_id, restaurante_id=rid, grupo_id=grp.id, nome="Molho Especial", preco_adicional=2.5, ativo=True,
            ),
            ProdutoGrupoModificador(restaurante_id=rid, produto_id=prod_id, grupo_id=grp.id),
        ])
        ingredient = Insumo(
            id=str(uuid.uuid4()),
            restaurante_id=rid,
            nome="Carne QA",
            unidade_medida="un",
            estoque_atual=10,
            estoque_minimo=1,
        )
        courier = Motoboy(restaurante_id=rid, nome="Motoboy QA", telefone="11988887777", ativo=True)
        db.add_all([ingredient, courier])
        db.flush()
        ingredient_id, courier_id = ingredient.id, courier.id
        db.add(ProdutoInsumo(restaurante_id=rid, produto_id=prod_id, insumo_id=ingredient_id, quantidade=1))
        db.add(
            MarketplaceMerchantBinding(
                id=f"bind-lc-{suffix}",
                restaurante_id=rid,
                provider="ifood",
                merchant_id=str(merchant_uuid),
                merchant_name="Loja QA Lifecycle",
                active=True,
                auto_accept=False,
                environment="test",
                authorization_status="authorized",
                authorized_modules={"events": True, "order": True},
            )
        )
        db.commit()
        token = create_access_token(str(user.id), rid, role="admin")

    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(merchant_uuid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", "synthetic")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "synthetic")

    mapping = IfoodCatalogMapping(
        restaurant_id=rid,
        merchant_id=merchant_uuid,
        links=(
            IfoodCatalogLink(path=(prod_ext_uuid,), local_id=prod_id),
            IfoodCatalogLink(path=(prod_ext_uuid, opt_ext_uuid), local_id=opt_id),
            IfoodCatalogLink(path=(prod_ext_uuid, opt_ext_uuid, cust_ext_uuid), local_id=cust_id),
        ),
    )

    return {
        "rid": rid,
        "merchant_uuid": merchant_uuid,
        "prod_ext_uuid": prod_ext_uuid,
        "opt_ext_uuid": opt_ext_uuid,
        "cust_ext_uuid": cust_ext_uuid,
        "prod_id": prod_id,
        "opt_id": opt_id,
        "cust_id": cust_id,
        "ingredient_id": ingredient_id,
        "courier_id": courier_id,
        "mapping": mapping,
        "headers": {"Authorization": f"Bearer {token}"},
    }


def _dispatch_outbox(rid: int, event_name: str) -> None:
    with SessionLocal(restaurante_id=rid) as db:
        row = (
            db.query(IntegrationOutbox)
            .filter_by(restaurante_id=rid, event_name=event_name)
            .order_by(IntegrationOutbox.created_at.desc())
            .first()
        )
        assert row is not None, f"Outbox event {event_name} não encontrado"
        assert dispatch_single_outbox_event(db, row) is True
        # Re-dispatch sobre comando já liquidado não deve reenviar POST.
        assert dispatch_single_outbox_event(db, row) is True


def test_takeout_with_modifiers_kds_print_ack_after_persist_and_no_dispatch(lifecycle_env, monkeypatch):
    rid = lifecycle_env["rid"]
    mid = lifecycle_env["merchant_uuid"]
    order_id = uuid.uuid4()
    placed_event = {
        "id": str(uuid.uuid4()),
        "orderId": str(order_id),
        "merchantId": str(mid),
        "code": "PLC",
        "fullCode": "PLACED",
        "createdAt": "2026-12-27T12:00:00Z",
    }
    raw_order = {
        "id": str(order_id),
        "displayId": "4102",
        "orderType": "TAKEOUT",
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-27T12:00:00Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(mid), "name": "Loja QA Lifecycle"},
        "customer": {"name": "Cliente Retirada", "phone": {"number": "11999991111"}},
        "takeout": {"mode": "DEFAULT", "takeoutDateTime": "2026-12-27T12:25:00Z", "observations": "Retira no balcão"},
        "items": [{
            "index": 1,
            "id": str(lifecycle_env["prod_ext_uuid"]),
            "uniqueId": str(uuid.uuid4()),
            "name": "X-Burger QA",
            "quantity": 1,
            "unit": "UN",
            "unitPrice": 30.0,
            "price": 30.0,
            "optionsPrice": 8.5,
            "customizationPrice": 2.5,
            "totalPrice": 38.5,
            "observations": "Sem cebola",
            "options": [{
                "index": 1,
                "id": str(lifecycle_env["opt_ext_uuid"]),
                "name": "Bacon Extra",
                "groupName": "Adicionais",
                "quantity": 1,
                "unitPrice": 6.0,
                "price": 6.0,
                "customizations": [{
                    "id": str(lifecycle_env["cust_ext_uuid"]),
                    "name": "Molho Especial",
                    "groupName": "Molhos",
                    "quantity": 1,
                    "unitPrice": 2.5,
                    "price": 2.5,
                }],
            }],
        }],
        "total": {
            "subTotal": 38.5,
            "deliveryFee": 0.0,
            "benefits": 0.0,
            "additionalFees": 0.0,
            "orderAmount": 38.5,
        },
        "payments": {
            "prepaid": 38.5,
            "pending": 0.0,
            "methods": [{"type": "ONLINE", "currency": "BRL", "method": "PIX", "prepaid": True, "value": 38.5}],
        },
    }

    events = [placed_event]
    calls: list[str] = []
    ack_saw_persisted = []

    def transport(request):
        path = request.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            return httpx.Response(200, json=events) if events else httpx.Response(204)
        if path.endswith("/acknowledgment"):
            # ACK só pode acontecer depois do commit durável na ifood_inbox_events.
            acked_ids = [item["id"] for item in json.loads(request.content)]
            with SessionLocal(restaurante_id=rid) as verify_db:
                for ev_id in acked_ids:
                    row = verify_db.get(IfoodInboxEvent, (rid, str(mid), ev_id))
                    ack_saw_persisted.append(row is not None)
            events.clear()
            calls.append("ack")
            return httpx.Response(202)
        calls.append(path.rsplit("/", 1)[-1])
        if path.endswith(str(order_id)):
            return httpx.Response(200, json=raw_order)
        assert request.method == "POST"
        return httpx.Response(202)

    client, headers = TestClient(app), lifecycle_env["headers"]
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("synthetic", "synthetic"))
        monkeypatch.setattr("app.services.ifood_cancellation.application_api", lambda: api)
        cfg = IfoodPilotConfig(rid, mid, enabled=True)

        polled, outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-takeout",
        )
        assert polled.inserted == 1
        assert ack_saw_persisted == [True]
        assert len(outcomes) == 1 and outcomes[0].created is True

        # Replay com mesmo event_id e com novo event_id não pode duplicar comanda ou PrintJob
        events.append(placed_event)
        events.append({**placed_event, "id": str(uuid.uuid4())})
        polled_replay, replay_outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-takeout",
        )
        assert polled_replay.duplicates == 1 and polled_replay.inserted == 1
        assert len(replay_outcomes) == 1 and replay_outcomes[0].deduplicated is True

        with SessionLocal(restaurante_id=rid) as db:
            assert db.query(Comanda).filter_by(restaurante_id=rid).count() == 1
            # Zero impressão antes do aceite manual
            assert db.query(PrintJob).filter_by(restaurante_id=rid).count() == 0

        # Projeção no Kanban/Caixa
        entries = client.get("/comandas/delivery/pendentes", headers=headers).json()
        assert len(entries) == 1
        entry = entries[0]
        comanda_id = entry["id"]
        assert entry["delivery_status"] == "pendente"
        assert entry["tipo"] == "Retirada"
        assert entry["delivered_by"] == "pickup"
        assert entry["online_payment_status"] == "approved"
        assert len(entry["itens"]) == 1
        assert entry["itens"][0]["observacao"] == "Sem cebola"
        mod_names = {m["nome"] for m in entry["itens"][0].get("modificadores", [])}
        assert {"Bacon Extra", "Molho Especial"} <= mod_names
        assert float(entry["itens"][0]["preco_unit"]) == pytest.approx(38.5)

        # Aceite manual -> envia confirm e gera PrintJob de produção com modificadores/observações
        assert client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.accepted")
        with SessionLocal(restaurante_id=rid) as db:
            jobs = db.query(PrintJob).filter_by(restaurante_id=rid, document_type="producao").all()
            assert len(jobs) == 1
            job_blob = jobs[0].payload_text.upper()
            assert "X-BURGER QA" in job_blob
            assert "BACON EXTRA" in job_blob
            assert "MOLHO ESPECIAL" in job_blob
            assert "SEM CEBOLA" in job_blob
            item_ids = [row.id for row in db.query(Item).filter_by(restaurante_id=rid, comanda_id=comanda_id).all()]
            assert len(item_ids) == 1

        # Preparo -> startPreparation
        assert client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=producao", headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.preparing")

        # KDS marca itens prontos -> avança delivery_status para pronto e enfileira readyToPickup
        kds_res = client.put("/comandas/kds/itens/prontos", json={"item_ids": item_ids}, headers=headers)
        assert kds_res.status_code == 200, kds_res.text
        assert kds_res.json()["delivery_status"] == "pronto"
        _dispatch_outbox(rid, "koma.order.ready")

        # Conclusão de retirada (sem motoboy e sem POST /dispatch)
        assert client.put(f"/comandas/{comanda_id}/fechar", headers=headers).status_code == 200
        events.append({
            **placed_event, "id": str(uuid.uuid4()), "code": "CON", "fullCode": "CONCLUDED",
            "createdAt": "2026-12-27T12:30:00Z",
        })
        _, concluded = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-takeout",
        )
        assert len(concluded) == 1 and concluded[0].status == "completed"
        assert "dispatch" not in calls
        assert [c for c in calls if c in {"confirm", "startPreparation", "readyToPickup"}] == [
            "confirm", "startPreparation", "readyToPickup",
        ]


def test_scheduled_order_blocks_early_kds_and_prep_then_completes_in_window(lifecycle_env, monkeypatch):
    rid = lifecycle_env["rid"]
    mid = lifecycle_env["merchant_uuid"]
    order_id = uuid.uuid4()
    now_utc = datetime.now(timezone.utc).replace(microsecond=0)
    prep_start = now_utc + timedelta(hours=2)
    win_start = now_utc + timedelta(hours=3)
    win_end = now_utc + timedelta(hours=3, minutes=30)

    placed_event = {
        "id": str(uuid.uuid4()),
        "orderId": str(order_id),
        "merchantId": str(mid),
        "code": "PLC",
        "fullCode": "PLACED",
        "createdAt": now_utc.isoformat(),
    }
    raw_order = {
        "id": str(order_id),
        "displayId": "5201",
        "orderType": "DELIVERY",
        "orderTiming": "SCHEDULED",
        "createdAt": now_utc.isoformat(),
        "preparationStartDateTime": prep_start.isoformat(),
        "schedule": {
            "preparationStartDateTime": prep_start.isoformat(),
            "deliveryDateTimeStart": win_start.isoformat(),
            "deliveryDateTimeEnd": win_end.isoformat(),
        },
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(mid), "name": "Loja QA Lifecycle"},
        "customer": {"name": "Cliente Agendado", "phone": {"number": "11999992222"}},
        "delivery": {
            "mode": "DEFAULT",
            "deliveredBy": "MERCHANT",
            "deliveryAddress": {
                "streetName": "Av Paulista",
                "streetNumber": "1000",
                "neighborhood": "Bela Vista",
                "city": "Sao Paulo",
                "state": "SP",
                "postalCode": "01310-100",
            },
        },
        "items": [{
            "index": 1,
            "id": str(lifecycle_env["prod_ext_uuid"]),
            "uniqueId": str(uuid.uuid4()),
            "name": "X-Burger QA",
            "quantity": 1,
            "unit": "UN",
            "unitPrice": 30.0,
            "price": 30.0,
            "optionsPrice": 0.0,
            "totalPrice": 30.0,
            "options": [],
        }],
        "total": {
            "subTotal": 30.0,
            "deliveryFee": 5.0,
            "benefits": 0.0,
            "additionalFees": 0.0,
            "orderAmount": 35.0,
        },
        "payments": {
            "prepaid": 35.0,
            "pending": 0.0,
            "methods": [{"type": "ONLINE", "currency": "BRL", "method": "CREDIT", "prepaid": True, "value": 35.0}],
        },
    }

    events = [placed_event]
    calls: list[str] = []

    def transport(request):
        path = request.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            return httpx.Response(200, json=events) if events else httpx.Response(204)
        if path.endswith("/acknowledgment"):
            events.clear()
            return httpx.Response(202)
        calls.append(path.rsplit("/", 1)[-1])
        if path.endswith(str(order_id)):
            return httpx.Response(200, json=raw_order)
        return httpx.Response(202)

    client, headers = TestClient(app), lifecycle_env["headers"]
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("synthetic", "synthetic"))
        monkeypatch.setattr("app.services.ifood_cancellation.application_api", lambda: api)
        cfg = IfoodPilotConfig(rid, mid, enabled=True)

        _, outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-scheduled",
        )
        assert len(outcomes) == 1 and outcomes[0].created is True

        entry, = client.get("/comandas/delivery/pendentes", headers=headers).json()
        comanda_id = entry["id"]
        assert entry["ifood_preparation_starts_at"] is not None

        # Aceite manual é permitido antes da janela de preparo
        assert client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.accepted")

        with SessionLocal(restaurante_id=rid) as db:
            item_ids = [row.id for row in db.query(Item).filter_by(restaurante_id=rid, comanda_id=comanda_id).all()]

        # Antes do horário de preparo: KDS bloqueado (409) e iniciar preparo no Caixa bloqueado
        assert client.put("/comandas/kds/itens/prontos", json={"item_ids": item_ids}, headers=headers).status_code == 409
        early_prep = client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=producao", headers=headers)
        assert early_prep.status_code in (400, 409, 422)

        # Simula chegada da janela de entrega/preparo
        class InWindowDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return win_start + timedelta(minutes=5)

        monkeypatch.setattr("app.services.ifood_schedule.datetime", InWindowDateTime)
        assert client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=producao", headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.preparing")
        assert client.put("/comandas/kds/itens/prontos", json={"item_ids": item_ids}, headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.ready")
        assert client.post(
            f"/comandas/{comanda_id}/delivery/despachar",
            json={"motoboy_id": lifecycle_env["courier_id"]},
            headers=headers,
        ).status_code == 200
        _dispatch_outbox(rid, "koma.order.dispatched")
        assert [c for c in calls if c in {"confirm", "startPreparation", "readyToPickup", "dispatch"}] == [
            "confirm", "startPreparation", "readyToPickup", "dispatch",
        ]


@pytest.mark.parametrize("sale_day", ["2027-02-28", "2027-03-01"])
def test_collect_on_delivery_with_partial_benefits_vs_mixed_payment_blocked(lifecycle_env, monkeypatch, sale_day):
    rid = lifecycle_env["rid"]
    mid = lifecycle_env["merchant_uuid"]
    cash_order_id = uuid.uuid4()
    mixed_order_id = uuid.uuid4()

    # Pedido 1: cobrar na entrega (CASH + troco) com benefício dividido entre MERCHANT (3.0) e IFOOD (5.0)
    raw_cash = {
        "id": str(cash_order_id),
        "displayId": "6301",
        "orderType": "DELIVERY",
        "orderTiming": "IMMEDIATE",
        "createdAt": f"{sale_day}T13:00:00Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(mid), "name": "Loja QA Lifecycle"},
        "customer": {"name": "Cliente Dinheiro", "phone": {"number": "11999993333"}},
        "delivery": {
            "mode": "DEFAULT",
            "deliveredBy": "MERCHANT",
            "deliveryAddress": {
                "streetName": "Rua Dinheiro",
                "streetNumber": "50",
                "neighborhood": "Centro",
                "city": "Sao Paulo",
                "state": "SP",
                "postalCode": "01000-000",
            },
        },
        "items": [{
            "index": 1,
            "id": str(lifecycle_env["prod_ext_uuid"]),
            "uniqueId": str(uuid.uuid4()),
            "name": "X-Burger QA",
            "quantity": 1,
            "unit": "UN",
            "unitPrice": 30.0,
            "price": 30.0,
            "optionsPrice": 0.0,
            "totalPrice": 30.0,
            "options": [],
        }],
        "benefits": [{
            "value": 8.0,
            "target": "CART",
            "sponsorshipValues": [
                {"name": "MERCHANT", "value": 3.0},
                {"name": "IFOOD", "value": 5.0},
            ],
        }],
        "total": {
            "subTotal": 30.0,
            "deliveryFee": 6.0,
            "benefits": 8.0,
            "additionalFees": 0.0,
            "orderAmount": 28.0,
        },
        "payments": {
            "prepaid": 0.0,
            "pending": 28.0,
            "methods": [{
                "type": "OFFLINE", "currency": "BRL", "method": "CASH", "prepaid": False, "value": 28.0,
                "cash": {"changeFor": 50.0},
            }],
        },
    }

    # Pedido 2: saldo parcial/misto (prepaid > 0 e pending > 0) -> deve bloquear fail-closed
    raw_mixed = {
        **raw_cash,
        "id": str(mixed_order_id),
        "displayId": "6302",
        "benefits": [],
        "total": {
            "subTotal": 30.0, "deliveryFee": 6.0, "benefits": 0.0, "additionalFees": 0.0, "orderAmount": 36.0,
        },
        "payments": {
            "prepaid": 16.0,
            "pending": 20.0,
            "methods": [
                {"type": "ONLINE", "currency": "BRL", "method": "PIX", "prepaid": True, "value": 16.0},
                {"type": "OFFLINE", "currency": "BRL", "method": "CASH", "prepaid": False, "value": 20.0},
            ],
        },
    }

    events = [
        {"id": str(uuid.uuid4()), "orderId": str(cash_order_id), "merchantId": str(mid),
         "code": "PLC", "fullCode": "PLACED", "createdAt": f"{sale_day}T13:00:00Z"},
        {"id": str(uuid.uuid4()), "orderId": str(mixed_order_id), "merchantId": str(mid),
         "code": "PLC", "fullCode": "PLACED", "createdAt": f"{sale_day}T13:00:05Z"},
    ]

    def transport(request):
        path = request.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            return httpx.Response(200, json=events) if events else httpx.Response(204)
        if path.endswith("/acknowledgment"):
            events.clear()
            return httpx.Response(202)
        if path.endswith(str(cash_order_id)):
            return httpx.Response(200, json=raw_cash)
        if path.endswith(str(mixed_order_id)):
            return httpx.Response(200, json=raw_mixed)
        return httpx.Response(202)

    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("synthetic", "synthetic"))
        cfg = IfoodPilotConfig(rid, mid, enabled=True)
        _, outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-payments",
        )

    assert len(outcomes) == 2
    by_order = {o.order_id: o for o in outcomes}
    assert by_order[str(cash_order_id)].created is True
    assert by_order[str(mixed_order_id)].status == "needs_review"
    assert "split_or_mixed_payment_not_supported" in (by_order[str(mixed_order_id)].error or "")

    with SessionLocal(restaurante_id=rid) as db:
        comandas = db.query(Comanda).filter_by(restaurante_id=rid).all()
        assert len(comandas) == 1
        assert db.query(Pagamento).filter_by(restaurante_id=rid).count() == 0
        cp = courier_payment(comandas[0])
        assert cp["status"] == "collect"
        assert float(cp["amount_due"]) == pytest.approx(28.0)
        ext_ref = db.query(ExternalOrderReference).filter_by(
            restaurante_id=rid, external_order_id=str(cash_order_id),
        ).one()
        assert Decimal(str(ext_ref.raw_payload["merchant_discount"])) == Decimal("3.0")
        assert Decimal(str(ext_ref.raw_payload["marketplace_discount"])) == Decimal("5.0")
        # Fiscal presentation must not change customer collection or merchant payout.
        assert Decimal(str(ext_ref.raw_payload["merchant_payout_expected"])) == Decimal("33.0")


def test_crash_recovery_without_second_get_and_official_cancellation_restores_stock(lifecycle_env, monkeypatch):
    rid = lifecycle_env["rid"]
    mid = lifecycle_env["merchant_uuid"]
    order_id = uuid.uuid4()
    placed_event = {
        "id": str(uuid.uuid4()),
        "orderId": str(order_id),
        "merchantId": str(mid),
        "code": "PLC",
        "fullCode": "PLACED",
        "createdAt": "2026-12-27T14:00:00Z",
    }
    raw_order = {
        "id": str(order_id),
        "displayId": "7401",
        "orderType": "DELIVERY",
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-27T14:00:00Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(mid), "name": "Loja QA Lifecycle"},
        "customer": {"name": "Cliente Recuperacao", "phone": {"number": "11999994444"}},
        "delivery": {
            "mode": "DEFAULT",
            "deliveredBy": "MERCHANT",
            "deliveryAddress": {
                "streetName": "Rua Recovery",
                "streetNumber": "77",
                "neighborhood": "Centro",
                "city": "Sao Paulo",
                "state": "SP",
                "postalCode": "01000-000",
            },
        },
        "items": [{
            "index": 1,
            "id": str(lifecycle_env["prod_ext_uuid"]),
            "uniqueId": str(uuid.uuid4()),
            "name": "X-Burger QA",
            "quantity": 1,
            "unit": "UN",
            "unitPrice": 30.0,
            "price": 30.0,
            "optionsPrice": 0.0,
            "totalPrice": 30.0,
            "options": [],
        }],
        "total": {"subTotal": 30.0, "deliveryFee": 5.0, "benefits": 0.0, "additionalFees": 0.0, "orderAmount": 35.0},
        "payments": {
            "prepaid": 35.0, "pending": 0.0,
            "methods": [{"type": "ONLINE", "currency": "BRL", "method": "PIX", "prepaid": True, "value": 35.0}],
        },
    }

    events = [placed_event]
    detail_gets = 0
    cancel_calls = []

    def transport(request):
        nonlocal detail_gets
        path = request.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            return httpx.Response(200, json=events) if events else httpx.Response(204)
        if path.endswith("/acknowledgment"):
            events.clear()
            return httpx.Response(202)
        if path.endswith(str(order_id)):
            detail_gets += 1
            return httpx.Response(200, json=raw_order)
        if path.endswith("/cancellationReasons"):
            return httpx.Response(200, json=[{"cancelCodeId": "503", "description": "Item indisponível"}])
        if path.endswith("/requestCancellation"):
            cancel_calls.append(json.loads(request.content))
            return httpx.Response(202)
        return httpx.Response(202)

    class SimulatedCrash(BaseException):
        pass

    client, headers = TestClient(app), lifecycle_env["headers"]
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("synthetic", "synthetic"))
        monkeypatch.setattr("app.services.ifood_cancellation.application_api", lambda: api)
        cfg = IfoodPilotConfig(rid, mid, enabled=True)

        # 1) Crash após GET do detalhe (antes de criar comanda)
        with monkeypatch.context() as patch:
            patch.setattr(MarketplaceIngressService, "ingest_order", lambda *a, **kw: (_ for _ in ()).throw(SimulatedCrash()))
            with pytest.raises(SimulatedCrash):
                run_ifood_pilot_cycle(
                    SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-crash",
                )

        assert detail_gets == 1
        with SessionLocal(restaurante_id=rid) as db:
            assert db.scalar(select(Comanda.id)) is None
            sealed = db.scalars(select(IfoodOrderRecovery).filter_by(restaurante_id=rid)).one()
            assert sealed.ciphertext and "Cliente Recuperacao" not in sealed.ciphertext
            inbox_row = db.get(IfoodInboxEvent, (rid, str(mid), placed_event["id"]))
            inbox_row.locked_at = inbox_row.locked_at - timedelta(seconds=61)
            db.commit()

        # 2) Retomada após crash: reutiliza ciphertext sem segundo GET e limpa recuperação
        polled, outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-recover",
        )
        assert polled.received == 0 and len(outcomes) == 1 and outcomes[0].created is True
        assert detail_gets == 1
        with SessionLocal(restaurante_id=rid) as db:
            assert db.scalars(select(IfoodOrderRecovery).filter_by(restaurante_id=rid)).all() == []
            comanda_id = db.scalars(select(Comanda.id).filter_by(restaurante_id=rid)).one()

        # 3) Aceite baixa estoque; cancelamento com código oficial + evento CANCELLED estorna estoque
        assert client.put(f"/comandas/{comanda_id}/delivery/status?status_novo=aceito", headers=headers).status_code == 200
        _dispatch_outbox(rid, "koma.order.accepted")
        with SessionLocal(restaurante_id=rid) as db:
            assert db.get(Insumo, lifecycle_env["ingredient_id"]).estoque_atual == 9

        cancel_url = f"/comandas/{comanda_id}/ifood/cancelamento"
        reasons = client.get(cancel_url, headers=headers).json()["reasons"]
        assert reasons == [{"code": "503", "description": "Item indisponível"}]
        assert client.post(cancel_url, headers=headers, json={"code": "503"}).status_code == 202
        _dispatch_outbox(rid, "koma.ifood.cancellation_requested")
        assert cancel_calls == [{"cancellationCode": "503", "reason": "Item indisponível"}]

        # Só muda para recusado e estorna estoque quando o evento oficial CANCELLED chega
        with SessionLocal(restaurante_id=rid) as db:
            assert db.get(Comanda, comanda_id).delivery_status == "aceito"
            assert db.get(Insumo, lifecycle_env["ingredient_id"]).estoque_atual == 9

        events.append({
            **placed_event, "id": str(uuid.uuid4()), "code": "CAN", "fullCode": "CANCELLED",
            "createdAt": "2026-12-27T14:02:00Z",
        })
        _, cancel_outcomes = run_ifood_pilot_cycle(
            SessionLocal, config=cfg, mapping=lifecycle_env["mapping"], api=api, worker_id="qa-cancel",
        )
        assert len(cancel_outcomes) == 1 and cancel_outcomes[0].status == "completed"
        with SessionLocal(restaurante_id=rid) as db:
            assert db.get(Comanda, comanda_id).delivery_status == "recusado"
            assert db.get(Insumo, lifecycle_env["ingredient_id"]).estoque_atual == 10
