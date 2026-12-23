"""Suíte abrangente do KÔMA Billing V5 — catálogo de tarifas, worker automático, regularização e descomissionamento MP."""
from __future__ import annotations

import datetime as dt
import json
import sys
import uuid
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import SessionLocal
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services import direct_pix_billing_worker
from app.services.saas_asaas import SaasAsaasService
from app.services.saas_asaas_billing import (
    emit_due_subscription_charges,
    is_subscription_eligible_for_auto_billing,
    process_auto_billing_for_tenant,
)
from app.services.saas_billing_provider import resolve_new_saas_subscription_provider
from app.services.saas_pricing_catalog import (
    build_checkout_payment_options,
    calculate_final_price,
    resolve_fee_rule,
)
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent
from test_saas_asaas_billing_v5 import API_KEY, FakeAsaasBackend, WEBHOOK_TOKEN

BACKEND_SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(BACKEND_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_SCRIPTS_DIR))

from regularize_commercial_tenant import _parse_due_at, regularize_tenant_commercial_record  # noqa: E402

# Keep this range separate from the B8 and other billing fixtures.
SYNTHETIC_FOUNDER_ID = 98821
SYNTHETIC_HISTORICAL_ID = 98822
SYNTHETIC_CONFLICT_ID = 98823
SYNTHETIC_OTHER_ID = 98824


@pytest.fixture(autouse=True)
def clean_complete_tenants(monkeypatch):
    from app.database import engine

    ContractEvidenceBase.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", API_KEY)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", WEBHOOK_TOKEN)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS", "true")

    ids = (SYNTHETIC_FOUNDER_ID, SYNTHETIC_HISTORICAL_ID, SYNTHETIC_CONFLICT_ID, SYNTHETIC_OTHER_ID)
    db = SessionLocal()
    try:
        for tid in ids:
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(SaaSBillingSetup).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
        db.commit()

        db.add_all(
            [
                Restaurante(
                    id=SYNTHETIC_FOUNDER_ID,
                    nome="Founder Sintetico V5",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                ),
                Restaurante(
                    id=SYNTHETIC_HISTORICAL_ID,
                    nome="Historico MP Sintetico",
                    plano="pro",
                    billing_mode="subscription",
                    saas_status="active",
                ),
                Restaurante(
                    id=SYNTHETIC_CONFLICT_ID,
                    nome="Conflito Contratual Sintetico",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                ),
                Restaurante(
                    id=SYNTHETIC_OTHER_ID,
                    nome="Outro Restaurante Isolado",
                    plano="pro",
                    billing_mode="subscription",
                    saas_status="active",
                ),
            ]
        )
        db.add_all(
            [
                Usuario(
                    id=f"adm-{SYNTHETIC_FOUNDER_ID}",
                    email="founder-v5@sintetico.test",
                    nome="Admin Founder",
                    cargo="admin",
                    restaurante_id=SYNTHETIC_FOUNDER_ID,
                    status="ativo",
                ),
                Usuario(
                    id=f"adm-{SYNTHETIC_CONFLICT_ID}",
                    email="conflito-v5@sintetico.test",
                    nome="Admin Conflito",
                    cargo="admin",
                    restaurante_id=SYNTHETIC_CONFLICT_ID,
                    status="ativo",
                ),
                Usuario(
                    id=f"adm-{SYNTHETIC_OTHER_ID}",
                    email="outro-v5@sintetico.test",
                    nome="Admin Outro",
                    cargo="admin",
                    restaurante_id=SYNTHETIC_OTHER_ID,
                    status="ativo",
                ),
            ]
        )
        db.commit()
        yield
    finally:
        db.query(SaaSBillingWebhookEvent).delete()
        for tid in ids:
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(SaaSBillingSetup).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
        db.commit()
        db.close()


def _seed_contract(db, *, tenant_id: int, plan: str, cycle: str, fixed_price: str, amount: str):
    acc_id = str(uuid.uuid4())
    protocol = f"KOMA-CTR-20261129-{uuid.uuid4().hex[:12].upper()}"
    receipt = {
        "commercial": {
            "plan": plan,
            "billingCycle": cycle,
            "fixedMonthlyPrice": fixed_price,
            "billingAmount": amount,
            "annualMonthlyEquivalent": None,
            "marketplaceRate": "0.000000",
            "pricingVersion": "2026-11-business-v4",
        },
        "documents": {"version": "3.7"},
    }
    db.add(
        ContractAcceptance(
            id=acc_id,
            protocol=protocol,
            request_id=str(uuid.uuid4()),
            restaurant_name=f"Restaurante {tenant_id}",
            contracting_party_name="Empresa Sintetica LTDA",
            contracting_party_tax_id_encrypted=encrypt_field("52998224725"),
            contracting_party_tax_id_last4="4725",
            representative_name="Admin Sintetico",
            representative_tax_id_encrypted=encrypt_field("52998224725"),
            representative_tax_id_last4="4725",
            representative_role="Titular",
            email=f"tenant-{tenant_id}@sintetico.test",
            phone="85999990000",
            plan=plan,
            billing_cycle=cycle,
            fixed_monthly_price=Decimal(fixed_price),
            billing_amount=Decimal(amount),
            marketplace_rate=Decimal("0.000000"),
            legal_version="3.7",
            terms_hash="a" * 64,
            commercial_hash="b" * 64,
            dpa_hash="c" * 64,
            privacy_hash="d" * 64,
            terms_snapshot="{}",
            commercial_snapshot="{}",
            dpa_snapshot="{}",
            privacy_snapshot="{}",
            legal_source_commit="0" * 40,
            legal_source_blob_sha="0" * 40,
            source_ip_encrypted=encrypt_field("127.0.0.1"),
            source_ip_hash="e" * 64,
            user_agent="pytest",
            user_agent_hash="f" * 64,
            receipt_snapshot_encrypted=encrypt_field(json.dumps(receipt)),
        )
    )
    db.add(
        RestaurantContractAcceptance(
            id=str(uuid.uuid4()),
            acceptance_id=acc_id,
            restaurante_id=tenant_id,
        )
    )
    db.commit()


def test_pricing_catalog_gross_up_promo_expiry_and_founder_protection():
    # Pix convencional sempre tem acréscimo zero.
    pix_quote = build_checkout_payment_options(plan_id="pocket", billing_cycle="mensal")
    pix_opt = next(opt for opt in pix_quote["options"] if opt["method"] == "pix")
    assert pix_opt["totalAmount"] == "99.90"
    assert pix_opt["surchargeAmount"] == "0.00"
    assert pix_opt["available"] is True

    # Cartão e boleto permanecem marcados em homologação quando flags estão false.
    card_opt = next(opt for opt in pix_quote["options"] if opt["method"] == "credit_card")
    assert card_opt["available"] is False
    assert card_opt["availabilityStatus"] == "pending_homologation"
    # Gross-up em promo até 28/02/2027: (99.90 + 0.49) / (1 - 0.0199) = 102.43
    promo_rule = resolve_fee_rule(method="credit_card", cycle="monthly", installments=1, as_of=dt.date(2026, 11, 29))
    promo_calc = calculate_final_price(net_desired=Decimal("99.90"), rule=promo_rule, installments=1)
    assert promo_rule.is_promotional is True
    assert promo_calc["final_total"] == Decimal("102.43")

    # Pós-promo a partir de 01/03/2027 muda automaticamente para tarifa padrão (2.99% + 0.49 => 103.48).
    std_rule = resolve_fee_rule(method="credit_card", cycle="monthly", installments=1, as_of=dt.date(2027, 3, 1))
    std_calc = calculate_final_price(net_desired=Decimal("99.90"), rule=std_rule, installments=1)
    assert std_rule.is_promotional is False
    assert std_calc["final_total"] == Decimal("103.48")

    # Founders sempre absorvem tarifa sem acréscimo em todas as modalidades.
    founder_quote = build_checkout_payment_options(plan_id="pocket", billing_cycle="mensal", is_founder=True)
    for opt in founder_quote["options"]:
        assert opt["appliedPolicy"] == "absorb"
        assert opt["surchargeAmount"] == "0.00"
        assert opt["totalAmount"] == "79.90"


def test_provider_fee_verification_and_exact_annual_installments():
    from dataclasses import replace

    pix = resolve_fee_rule(method="pix_automatic", cycle="monthly", as_of=dt.date(2026, 11, 30))
    assert pix.absorption_policy == "pass_through"
    with pytest.raises(ValueError, match="Não é permitido repassar tarifa ainda não verificada"):
        calculate_final_price(net_desired=Decimal("79.90"), rule=pix)
    quote = calculate_final_price(net_desired=Decimal("79.90"), rule=pix, force_absorb=True)
    assert quote["final_total"] == Decimal("79.90")
    assert quote["estimated_fee"] is None and quote["estimated_net"] is None
    verified_zero = replace(pix, fixed_fee=Decimal("0"), percent_fee=Decimal("0"), absorption_policy="absorb")
    assert calculate_final_price(net_desired=Decimal("79.90"), rule=verified_zero)["estimated_fee"] == 0

    for plan in ("pocket", "pro", "premium"):
        for day in (dt.date(2027, 2, 28), dt.date(2027, 3, 1)):
            for option in build_checkout_payment_options(plan_id=plan, billing_cycle="annual", as_of=day)["options"]:
                assert sum(map(Decimal, option["installmentAmounts"])) == Decimal(option["totalAmount"])
                if option["method"] != "pix":
                    assert option["isPromotionalFee"] is False
                    assert option["available"] is False
    for day in (dt.date(2027, 2, 28), dt.date(2027, 3, 1)):
        options = build_checkout_payment_options(plan_id="pocket", as_of=day)["options"]
        boleto = next(option for option in options if option["method"] == "boleto")
        assert boleto["totalAmount"] == "101.49"
        pix_option = next(option for option in options if option["method"] == "pix")
        assert pix_option["totalAmount"] == "99.90" and pix_option["isPromotionalFee"] is False
        actual_pix = resolve_fee_rule(method="pix", cycle="monthly", as_of=day)
        assert actual_pix.fixed_fee == Decimal("0.79" if day.month == 2 else "1.59")
    annual_card = resolve_fee_rule(method="credit_card", cycle="annual", installments=12, as_of=dt.date(2027, 3, 1))
    partial = replace(annual_card, absorption_policy="partial", partial_absorption_share=Decimal("0.50"),
                      fixed_fee_incidence="per_installment")
    quote = calculate_final_price(net_desired=Decimal("1078.92"), rule=partial, installments=12)
    assert quote["fixed_fee_total"] == Decimal("5.88")
    assert abs(quote["surcharge"] - quote["estimated_fee"] / 2) <= Decimal("0.01")


def test_public_and_authenticated_payment_options_endpoints_and_no_mp_keys():
    client = TestClient(app)
    pub_caps = client.get("/api/contracts/payment-methods-v2")
    assert pub_caps.status_code == 200
    assert pub_caps.json()["provider"] == "asaas"
    assert pub_caps.json()["publicKey"] == ""
    assert pub_caps.json()["account_money"] is False

    pub_opts = client.get("/api/contracts/payment-options?plan=pro&billing_cycle=anual")
    assert pub_opts.status_code == 200, pub_opts.text
    data = pub_opts.json()
    assert data["annualTotal"] == "1942.92"
    pix_annual = next(opt for opt in data["options"] if opt["method"] == "pix")
    assert pix_annual["totalAmount"] == "1942.92"
    assert pix_annual["available"] is True
    assert pix_annual["surchargeAmount"] == "0.00"
    blocked = [opt for opt in data["options"] if opt["method"] != "pix"]
    assert len(blocked) == 3
    assert {opt["method"] for opt in blocked} == {"credit_card", "debit_card", "boleto"}
    assert all(
        not opt["available"]
        and set(opt) == {
            "id", "method", "label", "available", "availabilityStatus", "availabilityReason"
        }
        for opt in blocked
    )
    assert next(opt["label"] for opt in blocked if opt["method"] == "credit_card") == "Cartão de crédito"
    # Internal simulation deliberately retains detail not exposed as a public offer.
    internal = build_checkout_payment_options(plan_id="pro", billing_cycle="anual")
    assert [opt["installments"] for opt in internal["options"] if opt["method"] == "credit_card"] == [1, 3, 6, 12]

    db = SessionLocal()
    try:
        db.add(
            SaaSCommercialGrant(
                id=str(uuid.uuid4()),
                restaurante_id=SYNTHETIC_FOUNDER_ID,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="test",
                reason="Founder test",
            )
        )
        db.commit()
    finally:
        db.close()

    token = create_access_token(f"adm-{SYNTHETIC_FOUNDER_ID}", SYNTHETIC_FOUNDER_ID, role="admin")
    sub_opts = client.get("/api/subscription/payment-options", headers={"Authorization": f"Bearer {token}"})
    assert sub_opts.status_code == 200, sub_opts.text
    assert sub_opts.json()["isFounder"] is True
    assert sub_opts.json()["baseMonthlyPrice"] == "79.90"
    assert resolve_new_saas_subscription_provider() == "asaas"


def test_asaas_disables_paid_notifications_even_in_production_and_sets_postal_false():
    captured_customers: list[dict] = []
    captured_payments: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/v3")
        if request.method == "GET" and path == "/customers":
            return httpx.Response(200, json={"data": []})
        if request.method == "POST" and path == "/customers":
            body = json.loads(request.content.decode())
            captured_customers.append(body)
            return httpx.Response(200, json={"id": "cus_prod_1", **body})
        if request.method == "POST" and path == "/payments":
            body = json.loads(request.content.decode())
            captured_payments.append(body)
            return httpx.Response(
                200,
                json={"id": "pay_prod_1", "status": "PENDING", "invoiceUrl": "https://www.asaas.com/i/pay_prod_1", **body},
            )
        return httpx.Response(404, json={})

    prod_service = SaasAsaasService(
        api_key="$aact_prod_" + "synthetic-only-not-a-real-key",
        webhook_token=WEBHOOK_TOKEN,
        asaas_env="production",
        enabled=True,
        transport=httpx.MockTransport(handler),
    )
    prod_service.ensure_customer(
        tenant_id=SYNTHETIC_FOUNDER_ID,
        name="Founder Sintetico",
        cpf_cnpj="52998224725",
        email="founder-v5@sintetico.test",
    )
    prod_service.create_payment(
        customer_id="cus_prod_1",
        value=Decimal("79.90"),
        due_date=dt.date(2026, 12, 1),
        description="Assinatura KÔMA",
        external_reference=f"KOMA-SAAS-INV-{SYNTHETIC_FOUNDER_ID}-test",
    )
    assert captured_customers[0]["notificationDisabled"] is True
    assert captured_payments[0]["postalService"] is False


def test_server_side_auto_billing_emits_without_ui_and_blocks_ineligible_and_conflicts(monkeypatch):
    fake = FakeAsaasBackend()
    svc = fake.service()
    monkeypatch.setattr("app.services.saas_asaas_billing.default_saas_asaas_service", svc)

    db = SessionLocal()
    try:
        # 1) Tenant Founder elegível cujo trial terminou em 30/11 02:59:59 UTC (29/11 23:59:59 BRT)
        due_at = dt.datetime(2026, 11, 30, 2, 59, 59, tzinfo=dt.timezone.utc)
        _seed_contract(db, tenant_id=SYNTHETIC_FOUNDER_ID, plan="pocket", cycle="monthly", fixed_price="79.90", amount="79.90")
        db.add(
            SaaSCommercialGrant(
                id=str(uuid.uuid4()),
                restaurante_id=SYNTHETIC_FOUNDER_ID,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="test",
                reason="Founder test",
            )
        )
        db.add(
            SaaSSubscription(
                restaurante_id=SYNTHETIC_FOUNDER_ID,
                provider="asaas",
                payment_method_type="pix",
                status="trialing",
                billing_cycle="monthly",
                trial_started_at=due_at - dt.timedelta(days=7),
                trial_ends_at=due_at,
                current_period_start=due_at - dt.timedelta(days=7),
                current_period_end=due_at,
            )
        )

        # 2) Tenant histórico Mercado Pago (tipo ID 7) NÃO deve ser cobrado pelo worker Asaas
        _seed_contract(db, tenant_id=SYNTHETIC_HISTORICAL_ID, plan="pro", cycle="annual", fixed_price="129.00", amount="1393.20")
        db.add(
            SaaSSubscription(
                restaurante_id=SYNTHETIC_HISTORICAL_ID,
                provider="mercado_pago",
                payment_method_type="pix",
                status="trialing",
                billing_cycle="annual",
                trial_started_at=due_at - dt.timedelta(days=7),
                trial_ends_at=due_at,
                current_period_end=due_at,
            )
        )

        # 3) Tenant com divergência Founder grant (79.90) vs contrato (99.90) deve bloquear e auditar
        _seed_contract(db, tenant_id=SYNTHETIC_CONFLICT_ID, plan="pocket", cycle="monthly", fixed_price="99.90", amount="99.90")
        db.add(
            SaaSCommercialGrant(
                id=str(uuid.uuid4()),
                restaurante_id=SYNTHETIC_CONFLICT_ID,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="test",
                reason="Conflict test",
            )
        )
        db.add(
            SaaSSubscription(
                restaurante_id=SYNTHETIC_CONFLICT_ID,
                provider="asaas",
                payment_method_type="pix",
                status="trialing",
                billing_cycle="monthly",
                trial_started_at=due_at - dt.timedelta(days=7),
                trial_ends_at=due_at,
                current_period_end=due_at,
            )
        )

        # 4) Outro tenant Asaas mas ainda dentro do último dia grátis NÃO pode ser cobrado antes do vencimento
        future_due = dt.datetime(2026, 12, 1, 2, 59, 59, tzinfo=dt.timezone.utc)
        _seed_contract(db, tenant_id=SYNTHETIC_OTHER_ID, plan="pro", cycle="monthly", fixed_price="179.90", amount="179.90")
        db.add(
            SaaSSubscription(
                restaurante_id=SYNTHETIC_OTHER_ID,
                provider="asaas",
                payment_method_type="pix",
                status="trialing",
                billing_cycle="monthly",
                trial_started_at=future_due - dt.timedelta(days=7),
                trial_ends_at=future_due,
                current_period_end=future_due,
            )
        )
        db.commit()

        check_at = dt.datetime(2026, 11, 30, 12, 0, 0, tzinfo=dt.timezone.utc)

        # An empty allowlist must not emit across tenants.
        blocked_all = emit_due_subscription_charges(db, now=check_at, dry_run=False, tenant_ids=set(), asaas_service=svc)
        assert blocked_all["candidates"] == []
        assert len(fake.payments) == 0
        # Dry-run não cria fatura nem chama Asaas
        preview = emit_due_subscription_charges(
            db,
            now=check_at,
            dry_run=True,
            tenant_ids={SYNTHETIC_FOUNDER_ID, SYNTHETIC_HISTORICAL_ID, SYNTHETIC_CONFLICT_ID, SYNTHETIC_OTHER_ID},
            asaas_service=svc,
        )
        by_id = {row["restaurantId"]: row for row in preview["results"]}
        assert by_id[SYNTHETIC_FOUNDER_ID]["action"] == "would_emit"
        assert by_id[SYNTHETIC_FOUNDER_ID]["amount"] == "79.90"
        assert SYNTHETIC_HISTORICAL_ID not in preview["candidates"]
        assert by_id[SYNTHETIC_CONFLICT_ID]["action"] == "skipped"
        assert "founder_price_conflict" in by_id[SYNTHETIC_CONFLICT_ID]["reason"]
        assert by_id[SYNTHETIC_OTHER_ID]["action"] == "skipped"
        assert by_id[SYNTHETIC_OTHER_ID]["reason"] == "before_due_at"
        assert len(fake.payments) == 0

        # Execução real emite 1 única cobrança Asaas para o Founder elegível mesmo sem abrir UI
        emitted = emit_due_subscription_charges(
            db,
            now=check_at,
            dry_run=False,
            tenant_ids={SYNTHETIC_FOUNDER_ID, SYNTHETIC_HISTORICAL_ID, SYNTHETIC_CONFLICT_ID, SYNTHETIC_OTHER_ID},
            asaas_service=svc,
        )
        by_id_live = {row["restaurantId"]: row for row in emitted["results"]}
        assert by_id_live[SYNTHETIC_FOUNDER_ID]["action"] == "emitted_or_reused"
        assert by_id_live[SYNTHETIC_FOUNDER_ID]["amount"] == "79.90"
        assert len(fake.payments) == 1

        # Reexecução no ciclo seguinte é 100% idempotente (nenhuma 2ª cobrança)
        emitted_again = emit_due_subscription_charges(
            db,
            now=check_at + dt.timedelta(hours=1),
            dry_run=False,
            tenant_ids={SYNTHETIC_FOUNDER_ID},
            asaas_service=svc,
        )
        assert emitted_again["results"][0]["paymentId"] == by_id_live[SYNTHETIC_FOUNDER_ID]["paymentId"]
        assert len(fake.payments) == 1

        # Cancelamento antes da cobrança impede emissão futura
        sub_other = db.query(SaaSSubscription).filter_by(restaurante_id=SYNTHETIC_OTHER_ID).one()
        sub_other.status = "canceled"
        db.commit()
        ok_after_cancel, reason_cancel, _ = is_subscription_eligible_for_auto_billing(
            db, sub_other, now=future_due + dt.timedelta(hours=1)
        )
        assert ok_after_cancel is False
        assert "ineligible_status:canceled" == reason_cancel
    finally:
        db.close()


def test_regularize_commercial_tenant_cli_dry_run_apply_and_both_date_scenarios():
    due_nov30_end = _parse_due_at(due_date="2026-11-30", due_at_iso=None)
    due_nov29_end = _parse_due_at(due_date="2026-11-29", due_at_iso=None)
    assert due_nov30_end == dt.datetime(2026, 12, 1, 3, 0, 0, tzinfo=dt.timezone.utc)
    assert due_nov29_end == dt.datetime(2026, 11, 30, 3, 0, 0, tzinfo=dt.timezone.utc)

    db = SessionLocal()
    try:
        # 1) Dry-run por padrão não altera nada
        preview = regularize_tenant_commercial_record(
            db,
            restaurant_id=SYNTHETIC_FOUNDER_ID,
            monthly_price=Decimal("79.90"),
            due_at=due_nov30_end,
            apply=False,
            now=dt.datetime(2026, 11, 29, 20, 0, 0, tzinfo=dt.timezone.utc),
        )
        assert preview["mode"] == "dry_run"
        assert preview["applied"] is False
        assert db.query(SaaSCommercialGrant).filter_by(restaurante_id=SYNTHETIC_FOUNDER_ID).count() == 0
        assert db.query(SaaSSubscription).filter_by(restaurante_id=SYNTHETIC_FOUNDER_ID).count() == 0

        # 2) Sem actor/reason falha fechado no --apply
        with pytest.raises(ValueError, match="actor e --reason obrigatórios"):
            regularize_tenant_commercial_record(
                db,
                restaurant_id=SYNTHETIC_FOUNDER_ID,
                due_at=due_nov30_end,
                apply=True,
            )

        # No actual contract or real trial evidence: no commercial write.
        with pytest.raises(ValueError, match="aceite contratual"):
            regularize_tenant_commercial_record(
                db, restaurant_id=SYNTHETIC_FOUNDER_ID, due_at=due_nov30_end,
                actor="test", reason="Synthetic", apply=True,
            )
        _seed_contract(db, tenant_id=SYNTHETIC_FOUNDER_ID, plan="pocket", cycle="monthly", fixed_price="79.90", amount="79.90")
        db.commit()
        # 3) --apply regulariza apenas o tenant alvo sem emitir cobrança e com trilha auditável
        applied = regularize_tenant_commercial_record(
            db,
            restaurant_id=SYNTHETIC_FOUNDER_ID,
            monthly_price=Decimal("79.90"),
            due_at=due_nov30_end,
            actor="founder:georlan",
            reason="Regularizacao Founder idempotente; fixture de inicio do trial",
            verified_trial_started_at=due_nov30_end - dt.timedelta(days=7),
            apply=True,
            now=dt.datetime(2026, 11, 29, 20, 0, 0, tzinfo=dt.timezone.utc),
        )
        assert applied["mode"] == "applied"
        assert applied["after"]["charge_emitted"] is False
        assert applied["after"]["verified_price"] == "79.90"
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=SYNTHETIC_FOUNDER_ID).count() == 0
        assert db.query(SaaSSubscription).filter_by(restaurante_id=SYNTHETIC_OTHER_ID).count() == 0

        # 4) Contrato conflitante bloqueia regularização automática
        _seed_contract(db, tenant_id=SYNTHETIC_CONFLICT_ID, plan="pro", cycle="monthly", fixed_price="179.90", amount="179.90")
        with pytest.raises(ValueError, match="Divergência contratual bloqueia"):
            regularize_tenant_commercial_record(
                db,
                restaurant_id=SYNTHETIC_CONFLICT_ID,
                monthly_price=Decimal("79.90"),
                due_at=due_nov30_end,
                actor="founder:georlan",
                reason="Teste divergencia",
                apply=True,
            )
    finally:
        db.close()
