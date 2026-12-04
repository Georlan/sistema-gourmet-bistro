from __future__ import annotations

import datetime
from decimal import Decimal
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

from app.config import settings
from app.database import Base, SessionLocal, current_restaurante_id, get_db
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    Item,
    Lancamento,
    OnlinePaymentIntent,
    Produto,
    RestaurantPaymentAccount,
    RestaurantPaymentFeePolicy,
    Restaurante,
    Usuario,
)
from app.security import get_current_user
from app.services.online_payments.base import ProviderPayment
from app.services.online_payments.fee_coverage import (
    PixFeePolicyValidationError,
    calculate_pix_fee_coverage,
    public_pix_fee_coverage_payload,
    resolve_and_quote_pix_fee_coverage,
    validate_fee_parameters,
)
from app.services.online_payments.service import OnlinePaymentService
from app.services.order_financials import open_balance, payable_total


@pytest.fixture
def db():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    token = current_restaurante_id.set(99430)
    session = SessionLocal(bind=engine)
    rest = Restaurante(
        id=99430,
        nome="Restaurante Pix Fee",
        slug="pix-fee-lab",
        plano="pro",
        formas_pagamento_aceitas=["Pix", "Dinheiro"],
    )
    admin = Usuario(
        id="pix-fee-admin",
        restaurante_id=99430,
        nome="Admin Teste",
        email="pix-fee-admin@koma.local",
        senha_hash="unused",
        role="admin",
        cargo="admin",
        status="ativo",
    )
    session.add(rest)
    session.add(admin)
    session.flush()

    shift = CaixaTurno(
        restaurante_id=99430,
        aberto_por_id=admin.id,
        status="aberto",
        saldo_inicial=0.0,
    )
    session.add(shift)

    cat = Categoria(
        id="cat-pix-fee",
        restaurante_id=99430,
        nome="Lanches",
        destino_impressao="COZINHA",
    )
    session.add(cat)
    session.flush()

    prod = Produto(
        id="prod-pix-fee",
        restaurante_id=99430,
        categoria_id=cat.id,
        nome="X-Burger",
        preco=14.00,
        ativo=True,
    )
    session.add(prod)

    account = RestaurantPaymentAccount(
        id=str(uuid.uuid4()),
        restaurante_id=99430,
        provider="pagbank",
        provider_user_id="seller-99430",
        provider_environment="sandbox",
        status="active",
    )
    account.access_token = "seller-access-token"
    account.webhook_secret = "seller-webhook-secret"
    session.add(account)
    session.commit()

    yield session

    session.close()
    current_restaurante_id.reset(token)
    engine.dispose()


def test_calculate_pix_fee_coverage_founder_example():
    quote = calculate_pix_fee_coverage(
        Decimal("14.00"),
        policy_mode="cover",
        percent_fee=Decimal("1.89"),
        fixed_fee=Decimal("0.00"),
    )
    assert quote.applied is True
    assert quote.net_order_amount == Decimal("14.00")
    assert quote.gross_amount == Decimal("14.27")
    assert quote.surcharge_amount == Decimal("0.27")
    assert quote.estimated_provider_fee == Decimal("0.27")
    assert quote.estimated_net_received == Decimal("14.00")


def test_calculate_pix_fee_coverage_absorb_and_zero_and_fixed():
    absorbed = calculate_pix_fee_coverage(
        Decimal("14.00"),
        policy_mode="absorb",
        percent_fee=Decimal("1.89"),
    )
    assert absorbed.applied is False
    assert absorbed.gross_amount == Decimal("14.00")
    assert absorbed.surcharge_amount == Decimal("0.00")
    assert absorbed.estimated_provider_fee == Decimal("0.26")
    assert absorbed.estimated_net_received == Decimal("13.74")

    zero_quote = calculate_pix_fee_coverage(
        Decimal("0.00"),
        policy_mode="cover",
        percent_fee=Decimal("1.89"),
    )
    assert zero_quote.applied is False
    assert zero_quote.gross_amount == Decimal("0.00")
    assert zero_quote.surcharge_amount == Decimal("0.00")

    mixed = calculate_pix_fee_coverage(
        Decimal("100.00"),
        policy_mode="cover",
        percent_fee=Decimal("1.50"),
        fixed_fee=Decimal("0.50"),
    )
    assert mixed.applied is True
    assert mixed.gross_amount == Decimal("102.03")
    assert mixed.surcharge_amount == Decimal("2.03")


def test_validate_fee_parameters_rejects_invalid_inputs():
    with pytest.raises(PixFeePolicyValidationError):
        validate_fee_parameters(
            payment_method="cartao_credito",
            policy_mode="cover",
            percent_fee=Decimal("2.99"),
            fixed_fee=Decimal("0.00"),
        )
    with pytest.raises(PixFeePolicyValidationError):
        validate_fee_parameters(
            payment_method="pix",
            policy_mode="cover",
            percent_fee=Decimal("12.00"),
            fixed_fee=Decimal("0.00"),
        )
    with pytest.raises(PixFeePolicyValidationError):
        validate_fee_parameters(
            payment_method="pix",
            policy_mode="cover",
            percent_fee=Decimal("0.00"),
            fixed_fee=Decimal("0.00"),
        )


def test_feature_flag_disabled_by_default_protects_checkout_and_public_config(db, monkeypatch):
    monkeypatch.setattr(settings, "PIX_FEE_COVERAGE_ENABLED", False)
    db.add(
        RestaurantPaymentFeePolicy(
            restaurante_id=99430,
            payment_method="pix",
            enabled=True,
            policy_mode="cover",
            percent_fee=1.89,
            fixed_fee=0.0,
        )
    )
    db.commit()

    assert public_pix_fee_coverage_payload(
        db,
        99430,
        online_payment_enabled=True,
        is_direct_pix=False,
    ) is None

    quote = resolve_and_quote_pix_fee_coverage(
        db,
        99430,
        net_order_amount=Decimal("14.00"),
        provider="pagbank",
    )
    assert quote.applied is False
    assert quote.gross_amount == Decimal("14.00")
    assert quote.surcharge_amount == Decimal("0.00")


def test_integrated_pix_vs_direct_pix_and_historical_immutability(db, monkeypatch):
    monkeypatch.setattr(settings, "PIX_FEE_COVERAGE_ENABLED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://api.koma.test")
    admin = db.query(Usuario).filter(Usuario.id == "pix-fee-admin").one()

    def _override_db():
        yield db

    def _override_user():
        return admin

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    try:
        client = TestClient(app)

        # 1. Admin reads default policy (absorb)
        res_get = client.get("/payments/pix-fee-policy?sample_amount=14")
        assert res_get.status_code == 200
        body_get = res_get.json()
        assert body_get["feature_enabled"] is True
        assert body_get["koma_commission_percent"] == 0.0
        assert body_get["policy"]["enabled"] is False
        assert body_get["policy"]["policy_mode"] == "absorb"

        # 2. Admin enables cover with 1.89%
        res_put = client.put(
            "/payments/pix-fee-policy",
            json={
                "payment_method": "pix",
                "policy_mode": "cover",
                "enabled": True,
                "percent_fee": 1.89,
                "fixed_fee": 0,
                "sample_amount": 14,
            },
        )
        assert res_put.status_code == 200
        body_put = res_put.json()
        assert body_put["policy"]["enabled"] is True
        assert body_put["policy"]["policy_mode"] == "cover"
        assert body_put["preview"]["gross_amount"] == 14.27
        assert body_put["preview"]["surcharge_amount"] == 0.27
        assert body_put["preview"]["estimated_net_received"] == 14.0

        # 3. Public config exposes pix_fee_coverage for integrated Pix, NOT for direct_pix
        assert public_pix_fee_coverage_payload(
            db,
            99430,
            online_payment_enabled=True,
            is_direct_pix=False,
        ) == {
            "enabled": True,
            "policy_mode": "cover",
            "percent_fee": 1.89,
            "fixed_fee": 0.0,
            "estimated": True,
        }
        assert public_pix_fee_coverage_payload(
            db,
            99430,
            online_payment_enabled=True,
            is_direct_pix=True,
        ) is None

        # 4. Direct Pix quote never applies surcharge
        direct_quote = resolve_and_quote_pix_fee_coverage(
            db,
            99430,
            net_order_amount=Decimal("14.00"),
            provider="direct_pix",
        )
        assert direct_quote.applied is False
        assert direct_quote.gross_amount == Decimal("14.00")

        # 5. Integrated Pix order persists Comanda.payment_fee_surcharge and OnlinePaymentIntent snapshot
        prod = db.query(Produto).filter(Produto.restaurante_id == 99430).first()
        shift = db.query(CaixaTurno).filter(CaixaTurno.restaurante_id == 99430).first()

        comanda = Comanda(
            id=str(uuid.uuid4()),
            restaurante_id=99430,
            garcom_id=admin.id,
            numero_pedido=101,
            tipo="Retirada",
            identificador="Cliente Teste",
            delivery_taxa=0.0,
            payment_fee_surcharge=0.27,
            valor_pago=0.0,
        )
        db.add(comanda)
        db.flush()

        lanc = Lancamento(
            id=str(uuid.uuid4()),
            restaurante_id=99430,
            comanda_id=comanda.id,
            garcom_id=admin.id,
        )
        db.add(lanc)
        db.flush()

        item = Item(
            id=str(uuid.uuid4()),
            restaurante_id=99430,
            comanda_id=comanda.id,
            lancamento_id=lanc.id,
            produto_id=prod.id,
            preco_unit=14.00,
        )
        db.add(item)
        db.flush()

        quote = resolve_and_quote_pix_fee_coverage(
            db,
            99430,
            net_order_amount=Decimal("14.00"),
            provider="pagbank",
        )
        intent = OnlinePaymentService.create_intent_in_session(
            db,
            comanda=comanda,
            turno=shift,
            amount=quote.gross_amount,
            idempotency_key="idem-pix-fee-1",
            provider="pagbank",
            fee_coverage_quote=quote,
        )
        db.commit()

        assert payable_total(comanda) == Decimal("14.27")
        assert Decimal(str(intent.amount)) == Decimal("14.27")
        assert Decimal(str(intent.marketplace_fee)) == Decimal("0.00")
        assert intent.fee_coverage_policy == "cover"
        assert Decimal(str(intent.fee_coverage_percent)) == Decimal("1.8900")
        assert Decimal(str(intent.net_order_amount)) == Decimal("14.00")
        assert Decimal(str(intent.fee_surcharge_amount)) == Decimal("0.27")

        # 6. Simulate provider approval for 14.27 -> Comanda fully paid (open_balance == 0.00)
        account = db.query(RestaurantPaymentAccount).filter(
            RestaurantPaymentAccount.restaurante_id == 99430,
            RestaurantPaymentAccount.provider == "pagbank",
        ).first()
        OnlinePaymentService.apply_provider_snapshot_in_session(
            db,
            account=account,
            intent=intent,
            payment=ProviderPayment(
                external_id="ORDE_TEST_123",
                status="approved",
                amount=Decimal("14.27"),
                external_reference=intent.id,
            ),
        )
        db.commit()
        db.refresh(comanda)
        assert Decimal(str(comanda.valor_pago)) == Decimal("14.27")
        assert open_balance(comanda) == Decimal("0.00")

        # 7. Changing policy back to absorb later does NOT alter existing order or intent
        res_off = client.put(
            "/payments/pix-fee-policy",
            json={
                "payment_method": "pix",
                "policy_mode": "absorb",
                "enabled": False,
                "percent_fee": 1.89,
                "fixed_fee": 0,
            },
        )
        assert res_off.status_code == 200
        db.refresh(comanda)
        db.refresh(intent)
        assert payable_total(comanda) == Decimal("14.27")
        assert Decimal(str(intent.amount)) == Decimal("14.27")
        assert intent.fee_coverage_policy == "cover"
    finally:
        app.dependency_overrides.clear()
