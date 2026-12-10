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
import uuid

from fastapi.testclient import TestClient
import pytest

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
    MarketplaceMerchantBinding as BindingRow,
    Pagamento,
    Produto,
    Restaurante,
    Usuario,
)
from app.security import create_access_token
from app.services.courier_order_projection import courier_payment


@pytest.fixture()
def qa_ifood_env():
    suffix = uuid.uuid4().hex[:6]
    rid = 70_000 + int(suffix, 16)
    merchant_uuid = uuid.uuid4()
    prod_ext_uuid = uuid.uuid4()
    prod_id = f"prod-ifood-{suffix}"

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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
    with SessionLocal() as db:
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

    with SessionLocal() as db:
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

    with SessionLocal() as db:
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
