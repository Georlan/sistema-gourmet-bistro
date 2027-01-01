"""Regressão ponta a ponta: ingestão iFood -> persistência -> Caixa real (QA).

Cobre:
- Pago no iFood (CREDIT e PIX online) com taxa separada, sem gerar Pagamento local nem marcar repasse recebido.
- Dinheiro na entrega: permanece em aberto (status='collect', amount_due=total) sem virar Pix ou pagamento confirmado.
- Pagamento misto: bloqueado no tradutor (split_or_mixed_payment_not_supported) sem gerar venda/comanda.
- Método desconhecido ou vínculo interno inativo: entra identificado com payment_needs_review=True no Caixa, sem Pagamento local.
- Replay idempotente e preservação de histórico após alteração posterior de MarketplacePaymentMapping.
"""

from __future__ import annotations

from decimal import Decimal
import json
import uuid

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import text

from app.adapters.orders.ifood_api import IfoodAPI, IfoodApplicationCredentials
from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogLink, IfoodCatalogMapping
from app.adapters.orders.ifood_order_translator import IfoodOrderTranslator
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
)
from app.database import SessionLocal
from app.domain.orders.errors import OrderValidationError
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ExternalOrderReference,
    Insumo,
    Item,
    IntegrationOutbox,
    Lancamento,
    MarketplaceMerchantBinding as BindingRow,
    Motoboy,
    Pagamento,
    PrintJob,
    Produto,
    ProdutoInsumo,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.courier_order_projection import courier_payment
from app.services.ifood_pilot import IfoodPilotConfig, run_ifood_pilot_cycle
from app.services.outbox.dispatcher import dispatch_single_outbox_event


@pytest.fixture()
def qa_ifood_env():
    suffix = uuid.uuid4().hex[:6]
    rid = 70_000 + int(suffix, 16)
    merchant_uuid = uuid.uuid4()
    prod_ext_uuid = uuid.uuid4()
    prod_id = f"prod-ifood-{suffix}"

    with SessionLocal(restaurante_id=rid) as db:
        if db.get_bind().dialect.name == "postgresql":
            assert int(db.scalar(text("SHOW server_version_num"))) // 10000 == 17
            assert db.execute(text(
                "SELECT rolsuper, rolbypassrls, pg_has_role(current_user, 'koma_app', 'member'), "
                "row_security_active('ifood_inbox_events'), row_security_active('comandas') "
                "FROM pg_roles WHERE rolname = current_user"
            )).one() == (False, False, True, True, True)
        db.add(Restaurante(id=rid, nome=f"QA iFood {suffix}", plano="premium"))
        db.flush()
        user = Usuario(
            restaurante_id=rid,
            nome="Caixa QA",
            email=f"caixa-qa-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()
        db.add(CaixaTurno(restaurante_id=rid, aberto_por_id=user.id, status="aberto", saldo_inicial=100.0))
        cat = Categoria(id=f"cat-qa-{suffix}", restaurante_id=rid, nome="Lanches")
        db.add(cat)
        db.flush()
        db.add(
            Produto(
                id=prod_id,
                restaurante_id=rid,
                categoria_id=cat.id,
                nome="Burger QA",
                preco=40.0,
                ativo=True,
            )
        )
        db.add(
            BindingRow(
                id=f"bind-{suffix}",
                restaurante_id=rid,
                provider="ifood",
                merchant_id=str(merchant_uuid),
                merchant_name="Loja QA iFood",
                active=True,
                auto_accept=False,
                environment="test",
                authorization_status="authorized",
                authorized_modules={"events": True, "order": True},
            )
        )
        db.commit()
        token = create_access_token(str(user.id), rid, role="admin")

    return {
        "rid": rid,
        "merchant_uuid": merchant_uuid,
        "prod_ext_uuid": prod_ext_uuid,
        "prod_id": prod_id,
        "headers": {"Authorization": f"Bearer {token}"},
    }


def _build_raw_ifood_order(
    *,
    order_id: uuid.UUID,
    merchant_uuid: uuid.UUID,
    prod_ext_uuid: uuid.UUID,
    methods: list[dict],
    prepaid: float,
    pending: float,
    delivery_fee: float = 8.0,
    platform_fee: float = 0.0,
) -> dict:
    sub_total = 40.0
    order_amount = sub_total + delivery_fee + platform_fee
    additional_fees = (
        [
            {
                "type": "SMALL_ORDER_FEE_35_PROMOTIONS",
                "description": "Taxa de serviço",
                "value": platform_fee,
                "liabilities": [{"name": "IFOOD", "percentage": 100}],
            }
        ]
        if platform_fee > 0
        else []
    )
    return {
        "id": str(order_id),
        "displayId": "7701",
        "orderType": "DELIVERY",
        "orderTiming": "IMMEDIATE",
        "createdAt": "2026-12-08T14:00:00Z",
        "isTest": True,
        "category": "FOOD",
        "salesChannel": "IFOOD",
        "merchant": {"id": str(merchant_uuid), "name": "Loja QA iFood"},
        "customer": {"name": "Cliente QA", "phone": {"number": "11999990000"}},
        "items": [
            {
                "index": 1,
                "id": str(prod_ext_uuid),
                "uniqueId": str(uuid.uuid4()),
                "name": "Burger QA",
                "quantity": 1,
                "unit": "UN",
                "unitPrice": sub_total,
                "price": sub_total,
                "optionsPrice": 0.0,
                "totalPrice": sub_total,
                "options": [],
            }
        ],
        "delivery": {
            "mode": "DEFAULT",
            "deliveredBy": "MERCHANT",
            "deliveryAddress": {
                "streetName": "Rua QA",
                "streetNumber": "100",
                "neighborhood": "Centro",
                "city": "Sao Paulo",
                "state": "SP",
                "postalCode": "01000-000",
            },
        },
        "total": {
            "subTotal": sub_total,
            "deliveryFee": delivery_fee,
            "benefits": 0.0,
            "additionalFees": platform_fee,
            "orderAmount": order_amount,
        },
        "additionalFees": additional_fees,
        "payments": {
            "prepaid": prepaid,
            "pending": pending,
            "methods": [{**m, "currency": m.get("currency", "BRL")} for m in methods],
        },
    }


def _ingest_raw_order(db, env: dict, raw_order: dict):
    translator = IfoodOrderTranslator()
    catalog = IfoodCatalogMapping(
        restaurant_id=env["rid"],
        merchant_id=env["merchant_uuid"],
        links=(IfoodCatalogLink(path=(env["prod_ext_uuid"],), local_id=env["prod_id"]),),
    )
    intake = translator.translate(
        raw_order,
        mapping=catalog,
        restaurant_id=env["rid"],
        expected_merchant_id=env["merchant_uuid"],
        expected_order_id=uuid.UUID(raw_order["id"]),
    )
    binding = MarketplaceMerchantBinding(
        provider="ifood",
        merchant_id=str(env["merchant_uuid"]),
        restaurant_id=env["rid"],
        active=True,
    )
    return MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=False)


def _fetch_pending_entry(client: TestClient, headers: dict, comanda_id: str) -> dict:
    resp = client.get("/comandas/delivery/pendentes", headers=headers)
    assert resp.status_code == 200, resp.text
    entries = resp.json()
    matches = [item for item in entries if item["id"] == comanda_id]
    assert len(matches) == 1, f"Comanda {comanda_id} não encontrada no Caixa: {entries}"
    return matches[0]


@pytest.mark.parametrize(
    ("method_code", "brand", "expected_method"),
    [
        ("CREDIT", "VISA", "credit"),
        ("PIX", None, "pix"),
    ],
)
def test_ifood_prepaid_and_pix_online_ingest_to_caixa_without_local_pagamento(
    qa_ifood_env,
    method_code: str,
    brand: str | None,
    expected_method: str,
):
    order_id = uuid.uuid4()
    platform_fee = 1.99
    total = 40.0 + 8.0 + platform_fee
    method_payload: dict = {"type": "ONLINE", "method": method_code, "prepaid": True, "value": total}
    if brand:
        method_payload["card"] = {"brand": brand}

    raw_order = _build_raw_ifood_order(
        order_id=order_id,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[method_payload],
        prepaid=total,
        pending=0.0,
        delivery_fee=8.0,
        platform_fee=platform_fee,
    )

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        result = _ingest_raw_order(db, qa_ifood_env, raw_order)
        db.commit()
        assert result.created is True
        comanda_id = result.order.check_id

        pagamentos = db.query(Pagamento).filter(Pagamento.comanda_id == comanda_id).all()
        assert pagamentos == []

        ext_ref = (
            db.query(ExternalOrderReference)
            .filter(
                ExternalOrderReference.restaurante_id == qa_ifood_env["rid"],
                ExternalOrderReference.external_order_id == str(order_id),
            )
            .one()
        )
        classification = (ext_ref.raw_payload or {}).get("payment_classification") or {}
        assert classification["payout_received"] is False
        assert classification["needs_review"] is False
        assert Decimal(str(classification["paid_online_amount"])) == Decimal("49.99")
        assert Decimal(str(classification["collect_on_delivery_amount"])) == Decimal("0.00")

    client = TestClient(app)
    entry = _fetch_pending_entry(client, qa_ifood_env["headers"], comanda_id)
    assert entry["online_payment_status"] == "approved"
    assert float(entry["prepaid_platform_fee"]) == pytest.approx(platform_fee)
    assert entry["payment_needs_review"] is False
    assert entry["delivery_forma_pagamento"] == expected_method
    assert entry.get("pagamentos", []) == []
    # PIX online iFood não pode virar Pix manual KÔMA
    assert entry["confirmed_payment_method"] != "pix"

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        comanda = db.get(Comanda, comanda_id)
        cp = courier_payment(comanda)
        assert cp["status"] == "paid"
        assert float(cp["amount_due"]) == 0.0


def test_ifood_cash_on_delivery_stays_open_until_authorized_receipt(qa_ifood_env):
    order_id = uuid.uuid4()
    total = 48.0
    raw_order = _build_raw_ifood_order(
        order_id=order_id,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[{"type": "OFFLINE", "method": "CASH", "prepaid": False, "value": total, "cash": {"changeFor": 100.0}}],
        prepaid=0.0,
        pending=total,
        delivery_fee=8.0,
        platform_fee=0.0,
    )

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        result = _ingest_raw_order(db, qa_ifood_env, raw_order)
        db.commit()
        comanda_id = result.order.check_id
        assert db.query(Pagamento).filter(Pagamento.comanda_id == comanda_id).count() == 0

    client = TestClient(app)
    entry = _fetch_pending_entry(client, qa_ifood_env["headers"], comanda_id)
    assert entry["online_payment_status"] is None
    assert entry["delivery_forma_pagamento"] == "cash"
    assert entry["confirmed_payment_method"] is None
    assert entry["payment_needs_review"] is False
    assert entry.get("pagamentos", []) == []
    assert float(entry["delivery_taxa"]) == pytest.approx(8.0)

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        comanda = db.get(Comanda, comanda_id)
        cp = courier_payment(comanda)
        assert cp["status"] == "collect"
        assert float(cp["amount_due"]) == pytest.approx(total)


def test_ifood_mixed_payment_blocked_at_translator_no_comanda_or_pagamento(qa_ifood_env):
    order_id = uuid.uuid4()
    raw_order = _build_raw_ifood_order(
        order_id=order_id,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[
            {"type": "ONLINE", "method": "CREDIT", "prepaid": True, "value": 20.0},
            {"type": "OFFLINE", "method": "CASH", "prepaid": False, "value": 28.0},
        ],
        prepaid=20.0,
        pending=28.0,
    )

    translator = IfoodOrderTranslator()
    catalog = IfoodCatalogMapping(
        restaurant_id=qa_ifood_env["rid"],
        merchant_id=qa_ifood_env["merchant_uuid"],
        links=(IfoodCatalogLink(path=(qa_ifood_env["prod_ext_uuid"],), local_id=qa_ifood_env["prod_id"]),),
    )
    with pytest.raises(OrderValidationError, match="split_or_mixed_payment_not_supported"):
        translator.translate(
            raw_order,
            mapping=catalog,
            restaurant_id=qa_ifood_env["rid"],
            expected_merchant_id=qa_ifood_env["merchant_uuid"],
            expected_order_id=order_id,
        )

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        assert db.query(Comanda).filter(Comanda.restaurante_id == qa_ifood_env["rid"]).count() == 0
        assert db.query(Pagamento).filter(Pagamento.restaurante_id == qa_ifood_env["rid"]).count() == 0


def test_ifood_unknown_method_and_inactive_mapping_flagged_for_review_in_caixa(qa_ifood_env):
    client = TestClient(app)
    # Caso A: método desconhecido
    order_unknown = uuid.uuid4()
    raw_unknown = _build_raw_ifood_order(
        order_id=order_unknown,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[{"type": "ONLINE", "method": "WALLET_DESCONHECIDA", "prepaid": True, "value": 48.0}],
        prepaid=48.0,
        pending=0.0,
    )

    # Caso B: vínculo interno desativado no de-para via API oficial de recebimentos
    r_map = client.put(
        "/api/integracoes/canais/ifood/recebimentos",
        json={
            "bucket": "prepaid",
            "external_method": "MEAL_VOUCHER",
            "external_brand": "",
            "internal_method": "ifood_online",
            "internal_active": False,
        },
        headers=qa_ifood_env["headers"],
    )
    assert r_map.status_code == 200, r_map.text

    order_inactive = uuid.uuid4()
    raw_inactive = _build_raw_ifood_order(
        order_id=order_inactive,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[
            {
                "type": "ONLINE",
                "method": "MEAL_VOUCHER",
                "prepaid": True,
                "value": 48.0,
                "card": {"brand": "ALELO"},
            }
        ],
        prepaid=48.0,
        pending=0.0,
    )

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        res_unknown = _ingest_raw_order(db, qa_ifood_env, raw_unknown)
        res_inactive = _ingest_raw_order(db, qa_ifood_env, raw_inactive)
        db.commit()
        assert (
            db.query(Pagamento)
            .filter(Pagamento.comanda_id.in_([res_unknown.order.check_id, res_inactive.order.check_id]))
            .count()
            == 0
        )

    entry_unknown = _fetch_pending_entry(client, qa_ifood_env["headers"], res_unknown.order.check_id)
    assert entry_unknown["payment_needs_review"] is True
    assert entry_unknown["payment_review_reason"]

    entry_inactive = _fetch_pending_entry(client, qa_ifood_env["headers"], res_inactive.order.check_id)
    assert entry_inactive["payment_needs_review"] is True
    assert entry_inactive["payment_review_reason"] == "inactive_internal_method"


def test_ifood_brand_specific_inactive_mapping_not_bypassed_by_generic(qa_ifood_env):
    client = TestClient(app)
    r_map = client.put(
        "/api/integracoes/canais/ifood/recebimentos",
        json={
            "bucket": "prepaid",
            "external_method": "CREDIT",
            "external_brand": "VISA",
            "internal_method": "ifood_online",
            "internal_active": False,
        },
        headers=qa_ifood_env["headers"],
    )
    assert r_map.status_code == 200, r_map.text

    order_id = uuid.uuid4()
    raw_order = _build_raw_ifood_order(
        order_id=order_id,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[
            {
                "type": "ONLINE",
                "method": "CREDIT",
                "prepaid": True,
                "value": 48.0,
                "card": {"brand": "VISA"},
            }
        ],
        prepaid=48.0,
        pending=0.0,
    )
    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        res = _ingest_raw_order(db, qa_ifood_env, raw_order)
        db.commit()
        assert res.created is True

    entry = _fetch_pending_entry(client, qa_ifood_env["headers"], res.order.check_id)
    assert entry["payment_needs_review"] is True
    assert entry["payment_review_reason"] == "inactive_internal_method"


def test_ifood_replay_idempotency_and_mapping_change_preserves_history(qa_ifood_env):
    client = TestClient(app)
    order_id = uuid.uuid4()
    raw_order = _build_raw_ifood_order(
        order_id=order_id,
        merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[{"type": "ONLINE", "method": "CREDIT", "prepaid": True, "value": 48.0, "card": {"brand": "MASTERCARD"}}],
        prepaid=48.0,
        pending=0.0,
    )

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        first = _ingest_raw_order(db, qa_ifood_env, raw_order)
        db.commit()
        assert first.created is True

        replay = _ingest_raw_order(db, qa_ifood_env, raw_order)
        db.commit()
        assert replay.created is False
        assert replay.deduplicated is True
        assert replay.order.check_id == first.order.check_id
        assert db.query(Comanda).filter(Comanda.restaurante_id == qa_ifood_env["rid"]).count() == 1

    # Altera o de-para posteriormente: não deve reescrever o histórico já persistido
    r_map = client.put(
        "/api/integracoes/canais/ifood/recebimentos",
        json={
            "bucket": "prepaid",
            "external_method": "CREDIT",
            "external_brand": "",
            "internal_method": "ifood_online",
            "internal_active": False,
        },
        headers=qa_ifood_env["headers"],
    )
    assert r_map.status_code == 200, r_map.text

    with SessionLocal(restaurante_id=qa_ifood_env["rid"]) as db:
        comanda = db.query(Comanda).filter(Comanda.id == first.order.check_id).one()
        ext_ref = (
            db.query(ExternalOrderReference)
            .filter(
                ExternalOrderReference.restaurante_id == qa_ifood_env["rid"],
                ExternalOrderReference.external_order_id == str(order_id),
            )
            .one()
        )
        assert comanda.delivery_forma_pagamento == "credit"
        assert ext_ref.raw_payload["payment_classification"]["needs_review"] is False


def test_ifood_price_snapshot_not_local_catalog_price_after_replay(qa_ifood_env):
    rid = qa_ifood_env["rid"]
    order_id = uuid.uuid4()
    raw = _build_raw_ifood_order(
        order_id=order_id, merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=[{"type": "ONLINE", "method": "PIX", "value": 48.0}],
        prepaid=48.0, pending=0.0,
    )
    with SessionLocal(restaurante_id=rid) as db:
        product = db.query(Produto).filter_by(restaurante_id=rid, id=qa_ifood_env["prod_id"]).one()
        product.preco = 21
        db.commit()
        first = _ingest_raw_order(db, qa_ifood_env, raw)
        db.commit()
        assert first.created
        product.preco = 77
        db.commit()
        replay = _ingest_raw_order(db, qa_ifood_env, raw)
        db.commit()
        assert replay.deduplicated and not replay.created
        ref = db.query(ExternalOrderReference).filter_by(restaurante_id=rid, external_order_id=str(order_id)).one()
        item = db.query(Item).filter_by(restaurante_id=rid, lancamento_id=ref.internal_order_id).one()
        assert item.preco_unit == 40
        assert product.preco == 77


@pytest.mark.parametrize(
    ("prepaid", "pending", "methods"),
    [
        (48, 0, [{"type": "OFFLINE", "method": "CASH", "value": 48}]),
        (0, 48, [{"type": "ONLINE", "method": "PIX", "value": 48}]),
        (48, 0, [{"type": "ONLINE", "method": "CREDIT", "value": 47}]),
        (0, 47, [{"type": "OFFLINE", "method": "CASH", "value": 47}]),
        (0, 0, []),
    ],
)
def test_inconsistent_payment_does_not_mark_paid_or_charge_again(qa_ifood_env, prepaid, pending, methods):
    rid = qa_ifood_env["rid"]
    raw = _build_raw_ifood_order(
        order_id=uuid.uuid4(), merchant_uuid=qa_ifood_env["merchant_uuid"],
        prod_ext_uuid=qa_ifood_env["prod_ext_uuid"], methods=methods, prepaid=prepaid, pending=pending,
    )
    with SessionLocal(restaurante_id=rid) as db:
        with pytest.raises(OrderValidationError, match="ifood_payment_amount_mismatch"):
            _ingest_raw_order(db, qa_ifood_env, raw)
        for model in (Comanda, Pagamento, ExternalOrderReference):
            assert db.query(model).filter_by(restaurante_id=rid).count() == 0


def test_production_local_link_rechecks_current_scope_without_import_permission(qa_ifood_env):
    """Only production policy is exercised. All fixtures remain synthetic."""
    rid = qa_ifood_env["rid"]
    mid, product = str(qa_ifood_env["merchant_uuid"]), qa_ifood_env["prod_id"]
    catalog = "/api/integracoes/canais/ifood/catalogo"
    payload = {
        "merchant_id": mid,
        "entries": [{"external_path_key": str(qa_ifood_env["prod_ext_uuid"]), "local_id": product}],
    }
    client = TestClient(app, headers=qa_ifood_env["headers"])
    modules = {"order": True, "events": True, "catalog": "false"}

    def configure(*, active_product=True, **changes):
        with SessionLocal(restaurante_id=rid) as db:
            db.query(BindingRow).filter_by(restaurante_id=rid, merchant_id=mid).update({
                "active": True, "environment": "production", "auto_accept": False,
                "authorization_status": "authorized", "authorized_modules": modules, **changes,
            })
            db.query(Produto).filter_by(restaurante_id=rid, id=product).one().ativo = active_product
            db.commit()

    configure()
    assert client.post(f"{catalog}/vinculos/previa", json=payload).status_code == 200
    for revoked in (
        {"active": False}, {"auto_accept": True}, {"authorization_status": "pending"},
        {"authorized_modules": {**modules, "events": "true"}},
        {"authorized_modules": {**modules, "order": False}},
        {"active_product": False},
    ):
        configure(**revoked)
        assert client.post(f"{catalog}/vinculos/aplicar", json=payload).status_code == 422, revoked
    configure()
    response = client.post(f"{catalog}/vinculos/aplicar", json=payload)
    assert response.status_code == 200 and response.json()["applied"] == 1
    for action in ("previa", "aplicar"):
        assert client.post(f"{catalog}/importar/{action}", json={"merchant_id": mid, "items": []}).status_code == 403


@pytest.mark.parametrize("outcome", ["delivered", "cancelled", "mixed"])
def test_acknowledged_order_recovers_via_cashier_without_redelivery(qa_ifood_env, monkeypatch, outcome):
    """No event redelivery after ACK. Only resolving the missing item can resume processing."""
    rid, mid = qa_ifood_env["rid"], qa_ifood_env["merchant_uuid"]
    product, external_item = qa_ifood_env["prod_id"], str(qa_ifood_env["prod_ext_uuid"])
    order_id = uuid.uuid4()
    with SessionLocal(restaurante_id=rid) as db:
        ingredient = Insumo(id=str(uuid.uuid4()), restaurante_id=rid, nome="Pão QA",
                            unidade_medida="un", estoque_atual=10, estoque_minimo=1)
        courier = Motoboy(restaurante_id=rid, nome="Entrega QA", telefone="11999990000", ativo=True)
        db.add_all([ingredient, courier])
        db.flush()
        ingredient_id, courier_id = ingredient.id, courier.id
        db.add(ProdutoInsumo(restaurante_id=rid, produto_id=product, insumo_id=ingredient_id, quantidade=1))
        db.commit()

    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", str(mid))
    monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", "synthetic")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "synthetic")
    mixed = outcome == "mixed"
    methods = [{"type": "ONLINE", "method": "PIX", "value": 20 if mixed else 49}]
    if mixed:
        methods.append({"type": "OFFLINE", "method": "CASH", "value": 28})
    raw = _build_raw_ifood_order(
        order_id=order_id, merchant_uuid=mid, prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
        methods=methods, prepaid=20 if mixed else 49, pending=28 if mixed else 0,
        platform_fee=0 if mixed else 1,
    )
    placed = {"id": str(uuid.uuid4()), "orderId": str(order_id), "merchantId": str(mid),
              "code": "PLC", "fullCode": "PLACED", "createdAt": raw["createdAt"]}
    events = [placed]
    calls = []

    def transport(request):
        path = request.url.path
        if path.endswith("/oauth/token"):
            return httpx.Response(200, json={"accessToken": "synthetic", "type": "bearer", "expiresIn": 3600})
        if path.endswith(":polling"):
            assert request.headers["x-polling-merchants"] == str(mid)
            return httpx.Response(200, json=events) if events else httpx.Response(204)
        if path.endswith("/acknowledgment"):
            assert json.loads(request.content) == [{"id": e["id"]} for e in events]
            events.clear()
            return httpx.Response(202)
        assert path.startswith(f"/order/v1.0/orders/{order_id}")
        calls.append(path.rsplit("/", 1)[-1])
        if path.endswith(str(order_id)):
            return httpx.Response(200, json=raw)
        if path.endswith("/cancellationReasons"):
            return httpx.Response(200, json=[{"cancelCodeId": "503", "description": "Item indisponível"}])
        assert request.method == "POST"
        return httpx.Response(202)

    def effects():
        with SessionLocal(restaurante_id=rid) as db:
            return (
                db.get(Insumo, ingredient_id).estoque_atual,
                *(db.query(model).filter_by(restaurante_id=rid).count() for model in
                  (Comanda, Lancamento, ExternalOrderReference, Pagamento)),
                db.query(PrintJob).filter_by(restaurante_id=rid, document_type="producao").count(),
            )

    def dispatch(event_name):
        with SessionLocal(restaurante_id=rid) as db:
            row = db.query(IntegrationOutbox).filter_by(restaurante_id=rid, event_name=event_name).one()
            assert dispatch_single_outbox_event(db, row)
            assert dispatch_single_outbox_event(db, row)  # A settled command must not POST twice.

    client, headers = TestClient(app), qa_ifood_env["headers"]
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        api = IfoodAPI(http, IfoodApplicationCredentials("synthetic", "synthetic"))
        monkeypatch.setattr("app.services.ifood_cancellation.application_api", lambda: api)

        def cycle():
            return run_ifood_pilot_cycle(
                SessionLocal, config=IfoodPilotConfig(rid, mid, enabled=True), mapping=None,
                api=api, worker_id="qa-caixa",
            )

        poll, results = cycle()
        assert poll.inserted == 1 and not events
        assert results[0].status == "needs_review"
        assert effects() == (10, 0, 0, 0, 0, 0)
        catalog = "/api/integracoes/canais/ifood/catalogo"
        payload = {"merchant_id": str(mid), "entries": [{"external_path_key": external_item, "local_id": product}]}
        # A wrong merchant in the same tenant cannot release this event.
        wrong = {**payload, "merchant_id": str(uuid.uuid4())}
        assert client.post(f"{catalog}/vinculos/aplicar", headers=headers, json=wrong).status_code == 422
        assert cycle()[1] == []
        assert client.post(f"{catalog}/vinculos/aplicar", headers=headers, json=payload).status_code == 200
        poll, results = cycle()
        assert poll.received == 0 and len(results) == 1 and calls == [str(order_id)]
        if mixed:
            assert results[0].status == "needs_review"
            assert "split_or_mixed_payment_not_supported" in results[0].error
            assert effects() == (10, 0, 0, 0, 0, 0)
            return

        assert results[0].created and effects() == (10, 1, 1, 1, 0, 0)
        entry, = client.get("/comandas/delivery/pendentes", headers=headers).json()
        assert entry["delivery_status"] == "pendente"
        assert entry["online_payment_status"] == "approved" and entry["prepaid_platform_fee"] == 1
        path = f"/comandas/{entry['id']}"
        status_url = f"{path}/delivery/status?status_novo="
        assert client.put(status_url + "aceito", headers=headers).status_code == 200
        dispatch("koma.order.accepted")
        assert calls.count("confirm") == 1
        assert effects() == (9, 1, 1, 1, 0, 1)

        if outcome == "cancelled":
            assert client.put(status_url + "recusado", headers=headers).status_code == 409
            cancel_url = f"{path}/ifood/cancelamento"
            assert client.get(cancel_url, headers=headers).json()["reasons"][0]["code"] == "503"
            assert client.post(cancel_url, headers=headers, json={"code": "503"}).status_code == 202
            dispatch("koma.ifood.cancellation_requested")
            assert calls.count("requestCancellation") == 1
            assert client.get(cancel_url, headers=headers).json()["pending"]
            assert effects() == (9, 1, 1, 1, 0, 1)
            cancelled = {**placed, "id": str(uuid.uuid4()), "code": "CAN", "fullCode": "CANCELLED",
                         "createdAt": "2026-12-08T14:01:00Z"}
            events.append(cancelled)
            assert cycle()[1][0].status == "completed"
            events.append(cancelled)
            with SessionLocal(restaurante_id=rid) as db:
                assert db.get(Comanda, entry["id"]).delivery_status == "recusado"
            assert effects() == (10, 1, 1, 1, 0, 1)
        else:
            assert client.put(status_url + "producao", headers=headers).status_code == 200
            dispatch("koma.order.preparing")
            assert client.put(status_url + "pronto", headers=headers).status_code == 200
            dispatch("koma.order.ready")
            sent = client.post(f"{path}/delivery/despachar", json={"motoboy_id": courier_id}, headers=headers)
            assert sent.status_code == 200
            dispatch("koma.order.dispatched")
            assert calls[1:] == ["confirm", "startPreparation", "readyToPickup", "dispatch"]
            assert client.put(f"{path}/fechar", headers=headers).status_code == 200
            with SessionLocal(restaurante_id=rid) as db:
                check = db.get(Comanda, entry["id"])
                assert check.fechada and courier_payment(check)["amount_due"] == 0
            assert effects() == (9, 1, 1, 1, 0, 1)

        before = effects(), list(calls)
        events.append(placed)
        poll, results = cycle()
        assert poll.duplicates == (2 if outcome == "cancelled" else 1) and not results
        assert (effects(), calls) == before


def test_ifood_order_keeps_source_price_when_local_public_menu_changes(qa_ifood_env):
    from app.application.orders.validation_loader import ValidationDataLoader
    from app.domain.orders.errors import ProductInactiveError, ProductMenuInactiveError
    from app.domain.orders.types import FulfillmentType
    from app.domain.orders.validation import OrderValidationService
    from app.models import Cardapio, ConfiguracaoRestaurante, Item

    rid = qa_ifood_env["rid"]
    local_menu, public_menu = str(uuid.uuid4()), str(uuid.uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add_all([
            Cardapio(id=local_menu, restaurante_id=rid, nome="Mercado externo", identificador="externo"),
            Cardapio(id=public_menu, restaurante_id=rid, nome="Vitrine própria", identificador="proprio"),
        ])
        db.flush()
        product = db.query(Produto).filter_by(restaurante_id=rid, id=qa_ifood_env["prod_id"]).one()
        product.cardapio_id = local_menu
        product.preco = 99.0  # Local price must not replace the iFood price.
        db.add(ConfiguracaoRestaurante(restaurante_id=rid, cardapio_ativo_id=public_menu))
        db.commit()

    # The local ordering rule remains unchanged: this product is not on
    # the current KÔMA menu. A paid external order is independently mapped.
    with SessionLocal(restaurante_id=rid) as db:
        context = ValidationDataLoader.build_validation_context(
            db=db, restaurante_id=rid, fulfillment=FulfillmentType.PICKUP,
            itens_solicitados=[{"produto_id": qa_ifood_env["prod_id"], "quantidade": 1}],
        )
        with pytest.raises(ProductMenuInactiveError):
            OrderValidationService.validate(context)

    def raw():
        return _build_raw_ifood_order(
            order_id=uuid.uuid4(), merchant_uuid=qa_ifood_env["merchant_uuid"],
            prod_ext_uuid=qa_ifood_env["prod_ext_uuid"],
            methods=[{"type": "ONLINE", "method": "PIX", "prepaid": True, "value": 48.0}],
            prepaid=48.0, pending=0.0,
        )

    with SessionLocal(restaurante_id=rid) as db:
        first = _ingest_raw_order(db, qa_ifood_env, raw())
        db.commit()
        assert first.created
        item = db.query(Item).filter_by(restaurante_id=rid, comanda_id=first.order.check_id).one()
        # Closed remote snapshot, not the local product price.
        assert float(item.preco_unit) == pytest.approx(40.0)
        assert db.query(Pagamento).filter_by(comanda_id=first.order.check_id).count() == 0

    entry = _fetch_pending_entry(TestClient(app), qa_ifood_env["headers"], first.order.check_id)
    assert entry["online_payment_status"] == "approved"

    # A globally paused/unavailable product remains an operational block.
    with SessionLocal(restaurante_id=rid) as db:
        product = db.query(Produto).filter_by(restaurante_id=rid, id=qa_ifood_env["prod_id"]).one()
        product.ativo = False
        db.commit()
    with SessionLocal(restaurante_id=rid) as db:
        with pytest.raises(ProductInactiveError):
            _ingest_raw_order(db, qa_ifood_env, raw())
