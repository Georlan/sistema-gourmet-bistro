"""Homologação QA: 03.07 (Trial), 03.08 (Calendário Financeiro), 03.09 e 03.10 (Cancelamentos)."""
from __future__ import annotations

import datetime as dt
import json
import threading
import uuid
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, ContractEvidenceBase, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import SessionLocal, engine
from app.main import app
from app.models import DirectPixFeeInvoice, RestaurantDirectPixConfig, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services import direct_pix_billing_worker
from app.services.direct_pix_billing import close_month, invoice_due
from app.services.onboarding_trial import ensure_trial_started_after_onboarding
from app.services.saas_asaas import SaasAsaasError, SaasAsaasService
from app.services.saas_asaas_billing import (
    _calculate_paid_period,
    advance_paid_period_preserving_anchor,
    emit_due_subscription_charges,
    ensure_asaas_invoice_charge,
    is_subscription_eligible_for_auto_billing,
    process_auto_billing_for_tenant,
    reconcile_asaas_payment_event,
    reconcile_asaas_subscription_event,
)
from app.services.saas_subscription_admin import (
    cancel_unpaid_restaurant_invoice,
    get_restaurant_subscription_detail,
    preview_or_apply_subscription_config,
    transition_subscription_lifecycle,
)
from app.services.signup_notifications import SignupNotification, enqueue_billing_owner, enqueue_contract_reminder
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent
from test_saas_asaas_billing_v5 import API_KEY, FakeAsaasBackend, WEBHOOK_TOKEN

FORTALEZA = ZoneInfo("America/Fortaleza")

QA_TENANT_1 = 98911
QA_TENANT_2 = 98912
QA_TENANT_3 = 98913
QA_TENANTS = (QA_TENANT_1, QA_TENANT_2, QA_TENANT_3)


@pytest.fixture(autouse=True)
def clean_qa_tenants(monkeypatch):
    import os
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    is_pg = engine.dialect.name == "postgresql"
    admin_url = (
        os.getenv("KOMA_SAAS_PG_TEST_URL")
        or os.getenv("KOMA_IFOOD_PG_TEST_URL")
        or ""
    ).strip()
    admin_engine = create_engine(admin_url) if (is_pg and admin_url.startswith("postgresql")) else None
    AdminSession = sessionmaker(bind=admin_engine, autocommit=False, autoflush=False) if admin_engine else SessionLocal

    if not is_pg:
        ContractEvidenceBase.metadata.create_all(bind=engine)
        FinanceBase.metadata.create_all(bind=engine)
        SignupNotification.__table__.create(bind=engine, checkfirst=True)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", API_KEY)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", WEBHOOK_TOKEN)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", ",".join(str(t) for t in QA_TENANTS))

    db = AdminSession()
    try:
        for tid in QA_TENANTS:
            db.query(SaaSBillingWebhookEvent).filter_by(restaurante_id=tid).delete()
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantDirectPixConfig).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
            db.query(SignupNotification).filter(
                SignupNotification.id.like(f"contract-offer-{tid}:%")
                | SignupNotification.id.like(f"tenant-{tid}:%")
            ).delete(synchronize_session=False)
        db.commit()

        for tid in QA_TENANTS:
            db.add(
                Restaurante(
                    id=tid,
                    nome=f"Restaurante QA {tid}",
                    plano="pocket",
                    billing_mode="subscription",
                    saas_status="active",
                )
            )
            db.add(
                Usuario(
                    id=f"adm-{tid}",
                    restaurante_id=tid,
                    nome=f"Admin QA {tid}",
                    email=f"admin{tid}@koma.qa",
                    cargo="admin",
                    status="ativo",
                )
            )
        db.commit()
        yield
    finally:
        for tid in QA_TENANTS:
            db.query(SaaSBillingWebhookEvent).filter_by(restaurante_id=tid).delete()
            db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
            db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantDirectPixConfig).filter_by(restaurante_id=tid).delete()
            db.query(SaaSCommercialGrant).filter_by(restaurante_id=tid).delete()
            db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
            db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
            db.query(Usuario).filter_by(restaurante_id=tid).delete()
            db.query(Restaurante).filter_by(id=tid).delete()
            db.query(SignupNotification).filter(
                SignupNotification.id.like(f"contract-offer-{tid}:%")
                | SignupNotification.id.like(f"tenant-{tid}:%")
            ).delete(synchronize_session=False)
        db.commit()
        db.close()
        if admin_engine is not None:
            admin_engine.dispose()


def _seed_contract_and_sub(
    db,
    tid: int,
    *,
    status: str = "trialing",
    plan: str = "pocket",
    billing_cycle: str = "monthly",
    billing_amount: Decimal = Decimal("129.90"),
    trial_started_at: dt.datetime | None = None,
    trial_ends_at: dt.datetime | None = None,
    current_period_start: dt.datetime | None = None,
    current_period_end: dt.datetime | None = None,
    billing_due_day: int | None = None,
    provider_customer_id: str | None = None,
    provider_subscription_id: str | None = None,
    accepted_at: str | None = None,
    legal_version: str = "3.7",
    reuse_subscription: bool = False,
) -> tuple[SaaSSubscription, str]:
    protocol = f"KOMA-QA-{tid}-{uuid.uuid4().hex[:8]}"
    acc_id = str(uuid.uuid4())
    db.add(
        ContractAcceptance(
            id=acc_id,
            protocol=protocol,
            request_id=str(uuid.uuid4()),
            restaurant_name=f"Restaurante QA {tid}",
            contracting_party_name="Empresa QA LTDA",
            contracting_party_tax_id_encrypted=encrypt_field("52998224725"),
            contracting_party_tax_id_last4="4725",
            representative_name=f"Resp {tid}",
            representative_tax_id_encrypted=encrypt_field("52998224725"),
            representative_tax_id_last4="4725",
            representative_role="Titular",
            email=f"admin{tid}@koma.qa",
            phone="85999990000",
            plan=plan,
            billing_cycle=billing_cycle,
            fixed_monthly_price=billing_amount,
            billing_amount=billing_amount,
            marketplace_rate=Decimal("0.000000"),
            legal_version=legal_version,
            accepted_at=dt.datetime.fromisoformat(accepted_at) if accepted_at else dt.datetime.now(dt.timezone.utc),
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
            user_agent="pytest-qa",
            user_agent_hash="f" * 64,
            receipt_snapshot_encrypted=encrypt_field(
                json.dumps(
                    {
                        "commercial": {
                            "plan": plan,
                            "billingCycle": billing_cycle,
                            "fixedMonthlyPrice": f"{billing_amount:.2f}",
                            "billingAmount": f"{billing_amount:.2f}",
                            "annualMonthlyEquivalent": None,
                            "marketplaceRate": "0.000000",
                            "pricingVersion": "2026-11-business-v4",
                            **({"trialPolicy":"acceptance_anchored_v1","trialStartsAt":accepted_at}
                               if legal_version=="3.8.1" and accepted_at else {}),
                        },
                        "documents": {"version": legal_version},
                        **({"acceptedAtUtc": accepted_at} if accepted_at else {}),
                    }
                )
            ),
        )
    )
    db.add(
        RestaurantContractAcceptance(
            id=str(uuid.uuid4()),
            restaurante_id=tid,
            acceptance_id=acc_id,
        )
    )
    if reuse_subscription:
        db.commit()
        return db.query(SaaSSubscription).filter_by(restaurante_id=tid).one(),protocol
    sub = SaaSSubscription(
        restaurante_id=tid,
        provider="asaas",
        provider_customer_id=provider_customer_id,
        provider_subscription_id=provider_subscription_id,
        payer_tax_id_encrypted=encrypt_field("52998224725"),
        billing_cycle=billing_cycle,
        payment_method_type="pix",
        status=status,
        trial_started_at=trial_started_at,
        trial_ends_at=trial_ends_at,
        current_period_start=current_period_start,
        current_period_end=current_period_end,
        billing_due_day=billing_due_day,
    )
    db.add(sub)
    db.commit()
    return sub, protocol


def _make_asaas_service(backend: FakeAsaasBackend) -> SaasAsaasService:
    return backend.service()


# ---------------------------------------------------------------------------
# 03.07 Preservação da gratuidade restante
# ---------------------------------------------------------------------------


def test_0307_trial_7_days_starts_only_after_onboarding_and_no_early_charge():
    backend = FakeAsaasBackend()
    asaas = _make_asaas_service(backend)
    db = SessionLocal()
    try:
        sub, _ = _seed_contract_and_sub(db, QA_TENANT_1, status="onboarding")

        eligible, reason, _ = is_subscription_eligible_for_auto_billing(db, sub)
        assert not eligible
        assert reason == "ineligible_status:onboarding"

        pre_charge = ensure_asaas_invoice_charge(
            db, restaurant_id=QA_TENANT_1, payer_email=f"admin{QA_TENANT_1}@koma.qa", asaas_service=asaas
        )
        assert pre_charge["status"] == "not_due"
        assert pre_charge["trialStartsAfterSetup"] is True
        assert len(backend.payments) == 0

        # Concluir implantação essencial -> inicia 7 dias grátis
        res = ensure_trial_started_after_onboarding(db, restaurante_id=QA_TENANT_1, actor="superadmin:qa")
        assert res is not None
        assert res["status"] == "trialing"
        db.refresh(sub)
        assert sub.trial_started_at is not None
        assert sub.trial_ends_at is not None
        assert (sub.trial_ends_at - sub.trial_started_at) == dt.timedelta(days=7)

        # Repetição de aceite/implantação é estritamente idempotente
        res2 = ensure_trial_started_after_onboarding(db, restaurante_id=QA_TENANT_1, actor="superadmin:qa")
        assert res2["trial_started_at"].replace(tzinfo=dt.timezone.utc) == res["trial_started_at"].replace(tzinfo=dt.timezone.utc)
        assert res2["trial_ends_at"].replace(tzinfo=dt.timezone.utc) == res["trial_ends_at"].replace(tzinfo=dt.timezone.utc)

        # D+6:59 ainda dentro do trial -> zero cobrança automática
        before_end = sub.trial_ends_at - dt.timedelta(minutes=1)
        eligible_mid, reason_mid, _ = is_subscription_eligible_for_auto_billing(db, sub, now=before_end)
        assert not eligible_mid
        assert reason_mid == "before_due_at"
        mid_charge = ensure_asaas_invoice_charge(
            db,
            restaurant_id=QA_TENANT_1,
            payer_email=f"admin{QA_TENANT_1}@koma.qa",
            allow_early=True,
            now=before_end,
            asaas_service=asaas,
        )
        assert mid_charge["status"] == "not_due"
        assert len(backend.payments) == 0
    finally:
        db.close()


def test_0307_early_payment_plan_change_due_change_and_asaas_failure_preserve_trial(monkeypatch):
    backend = FakeAsaasBackend()
    asaas = _make_asaas_service(backend)
    db = SessionLocal()
    try:
        t0 = dt.datetime(2026, 3, 10, 12, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        t_end = t0 + dt.timedelta(days=7)  # 2026-03-17 12:00-03:00
        sub, _ = _seed_contract_and_sub(
            db,
            QA_TENANT_1,
            status="trialing",
            trial_started_at=t0,
            trial_ends_at=t_end,
            current_period_start=t0,
            current_period_end=t_end,
            billing_due_day=17,
        )

        # Mudança de plano pelo Super Admin durante o trial preserva trial_started_at e trial_ends_at
        preview_or_apply_subscription_config(
            db,
            QA_TENANT_1,
            {
                "plan": "pro",
                "billing_cycle": "monthly",
                "status": "trialing",
                "reason": "Troca de plano solicitada no trial QA",
            },
            actor="superadmin:qa",
            apply=False,
            now=t0 + dt.timedelta(days=2),
            asaas_service=asaas,
        )
        db.refresh(sub)
        assert sub.trial_started_at.replace(tzinfo=dt.timezone.utc) == t0
        assert sub.trial_ends_at.replace(tzinfo=dt.timezone.utc) == t_end

        # Tentativa de antecipar vencimento para dentro do trial é barrada
        preview_due = preview_or_apply_subscription_config(
            db,
            QA_TENANT_1,
            {
                "next_due_date": "2026-03-14",
                "status": "trialing",
                "reason": "Teste antecipar vencimento no trial",
            },
            actor="superadmin:qa",
            apply=True,
            now=t0 + dt.timedelta(days=2),
            asaas_service=asaas,
        )
        db.refresh(sub)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc) >= t_end

        # Mudança de vencimento para após o trial atualiza billing_due_day automaticamente
        preview_or_apply_subscription_config(
            db,
            QA_TENANT_1,
            {
                "next_due_date": "2026-03-25",
                "status": "trialing",
                "reason": "Alteracao administrativa de vencimento para dia 25",
            },
            actor="superadmin:qa",
            apply=True,
            now=t0 + dt.timedelta(days=2),
            asaas_service=asaas,
        )
        db.refresh(sub)
        assert sub.billing_due_day == 25
        expected_due = dt.datetime(2026, 3, 25, 0, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc) == expected_due

        # Pagamento antecipado autorizado no D+2 não consome os dias grátis restantes
        paid_early = t0 + dt.timedelta(days=2)
        advance_paid_period_preserving_anchor(sub, due_at=expected_due, paid_at=paid_early)
        assert sub.current_period_start.replace(tzinfo=dt.timezone.utc) == expected_due
        expected_next = dt.datetime(2026, 4, 25, 12, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc) == expected_next
        db.commit()

        # Falha transitória do Asaas na emissão não corrompe datas nem cria duplicidade; reconcilia depois
        def _fail_create(*args, **kwargs):
            raise SaasAsaasError("Asaas 500", status_code=500)

        with monkeypatch.context() as patch:
            patch.setattr(asaas, "create_payment", _fail_create)
            err_res = process_auto_billing_for_tenant(
                db, QA_TENANT_1, now=expected_next + dt.timedelta(hours=1), asaas_service=asaas, max_retries=1
            )
        # A 500 does not prove that the provider rejected the POST. Keep the
        # durable uncertain attempt and never create a second payment blindly.
        assert err_res["action"] == "verifying"
        assert len(backend.payments) == 0
        invoice=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_1).one()
        assert invoice.status=="open" and not invoice.provider_payment_id
        assert (invoice.payment_payload or {}).get("asaas_charge_attempt")
        assert invoice.subscription_due_at.replace(tzinfo=dt.timezone.utc)==expected_next
        replay=process_auto_billing_for_tenant(db,QA_TENANT_1,
            now=expected_next+dt.timedelta(hours=1,seconds=1),asaas_service=asaas,max_retries=1)
        assert replay["action"]=="verifying" and len(backend.payments)==0
        assert backend.calls.count(("POST","/payments"))==0
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_1).count()==1
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 03.08 Calendário financeiro (America/Fortaleza -> UTC)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "anchor_day,start_ym,months_cycle,expected_sequence",
    [
        # Recuperação do dia 31 após fevereiro não-bissexto (2026) e meses de 30 dias
        (31, (2026, 1, 31), "monthly", [(2026, 2, 28), (2026, 3, 31), (2026, 4, 30), (2026, 5, 31)]),
        # Fevereiro bissexto (2028) recuperando dia 30/31
        (30, (2028, 1, 30), "monthly", [(2028, 2, 29), (2028, 3, 30), (2028, 4, 30)]),
        # Virada de ano (Dez -> Jan -> Fev)
        (15, (2026, 12, 15), "monthly", [(2027, 1, 15), (2027, 2, 15)]),
        # Dia 1 e dia 28 estáveis
        (1, (2026, 1, 1), "monthly", [(2026, 2, 1), (2026, 3, 1)]),
        # Assinatura anual atravessando 29/02 bissexto -> 28/02 não-bissexto
        (29, (2028, 2, 29), "annual", [(2029, 2, 28), (2030, 2, 28)]),
    ],
)
def test_0308_financial_calendar_anchored_sequences(anchor_day, start_ym, months_cycle, expected_sequence):
    y0, m0, d0 = start_ym
    due = dt.datetime(y0, m0, d0, 0, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
    sub = SaaSSubscription(
        restaurante_id=QA_TENANT_1,
        provider="asaas",
        billing_cycle=months_cycle,
        payment_method_type="pix",
        status="active",
        trial_started_at=due - dt.timedelta(days=7),
        trial_ends_at=due,
        current_period_start=due - dt.timedelta(days=7),
        current_period_end=due,
        billing_due_day=anchor_day,
    )
    for exp_y, exp_m, exp_d in expected_sequence:
        paid_at = due - dt.timedelta(hours=2)  # pagamento antes do vencimento
        p_start, p_end = _calculate_paid_period(sub, due_at=due, paid_at=paid_at)
        assert p_start == due
        local_end = p_end.astimezone(FORTALEZA)
        assert (local_end.year, local_end.month, local_end.day) == (exp_y, exp_m, exp_d)
        sub.current_period_start = p_start
        sub.current_period_end = p_end
        due = p_end


def test_0308_trial_crossing_month_late_renewal_extension_and_api_consistency():
    db = SessionLocal()
    try:
        # Trial iniciando em 28/01 22:00 Fortaleza -> termina 04/02 22:00 Fortaleza (atravessa mês)
        t_start = dt.datetime(2026, 1, 28, 22, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        t_end = t_start + dt.timedelta(days=7)
        sub, _ = _seed_contract_and_sub(
            db,
            QA_TENANT_1,
            status="trialing",
            trial_started_at=t_start,
            trial_ends_at=t_end,
            current_period_start=t_start,
            current_period_end=t_end,
            billing_due_day=4,
        )

        # Prorrogação de +3 dias grátis -> 07/02
        preview_or_apply_subscription_config(
            db,
            QA_TENANT_1,
            {"extend_free_days": 3, "reason": "Prorrogacao de trial QA"},
            actor="superadmin:qa",
            apply=True,
            now=t_start + dt.timedelta(days=1),
        )
        db.refresh(sub)
        assert sub.trial_ends_at.astimezone(FORTALEZA).date() == dt.date(2026, 2, 7)

        # Consistência entre Central (admin detail), Meu Plano (API) e worker (invoice_due)
        detail = get_restaurant_subscription_detail(db, QA_TENANT_1, now=t_start + dt.timedelta(days=1))
        assert detail["subscription"]["trialEndsAt"]["fortalezaDate"] == "2026-02-07"
        assert detail["subscription"]["lastFreeDay"] == "2026-02-07"

        token = create_access_token(f"adm-{QA_TENANT_1}", QA_TENANT_1, role="admin")
        with TestClient(app) as client:
            resp = client.get("/api/subscription", headers={"Authorization": f"Bearer {token}"})
            assert resp.status_code == 200
            acct_sub = resp.json()["subscription"]
            assert acct_sub["lastFreeDay"] == "2026-02-07"
            assert acct_sub["billingDueDay"] == 4

        # Worker invoice_due usa mesma âncora Fortaleza
        march_due = invoice_due(sub, dt.datetime(2026, 3, 1, 0, 0, tzinfo=FORTALEZA))
        assert march_due.astimezone(FORTALEZA).date() == dt.date(2026, 3, 4)

        # Renovação após atraso moderado (pago 5 dias depois) preserva âncora dia 4
        due_feb = sub.current_period_end.replace(tzinfo=dt.timezone.utc)
        p_start, p_end = _calculate_paid_period(sub, due_at=due_feb, paid_at=due_feb + dt.timedelta(days=5))
        assert p_start == due_feb
        assert p_end.astimezone(FORTALEZA).date() == dt.date(2026, 3, 4)

        # Renovação após atraso > 1 mês reinicia ciclo a partir do pagamento mantendo billing_due_day=4
        very_late_paid = dt.datetime(2026, 4, 10, 14, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        p_start_late, p_end_late = _calculate_paid_period(sub, due_at=due_feb, paid_at=very_late_paid)
        assert p_start_late == very_late_paid
        assert p_end_late.astimezone(FORTALEZA).date() == dt.date(2026, 5, 4)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 03.09 Cancelamento antes da primeira cobrança
# ---------------------------------------------------------------------------


def test_0309_cancel_before_first_charge_stops_worker_reminders_and_handles_concurrency(monkeypatch):
    from app.routes import subscription_account
    backend = FakeAsaasBackend()
    asaas = _make_asaas_service(backend)
    # Both racing paths must use the very same isolated fake gateway.
    # The endpoint's module-level client is distinct from the worker injection.
    monkeypatch.setattr(subscription_account,"default_saas_asaas_service",asaas)
    def cancel_fake_payment(payment_id):
        assert payment_id in backend.payments
        backend.payments[payment_id]["status"]="DELETED"
        return {"id":payment_id,"deleted":True}
    monkeypatch.setattr(asaas,"cancel_payment",cancel_fake_payment)
    db = SessionLocal()
    try:
        t0 = dt.datetime(2026, 4, 1, 10, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        t_end = t0 + dt.timedelta(days=7)
        sub, _ = _seed_contract_and_sub(
            db,
            QA_TENANT_2,
            status="trialing",
            trial_started_at=t0,
            trial_ends_at=t_end,
            current_period_start=t0,
            current_period_end=t_end,
            billing_due_day=8,
        )
        db.add(RestaurantDirectPixConfig(restaurante_id=QA_TENANT_2, key_type="email", pix_key="qa@koma.test", holder_name="Rest QA", city="Fortaleza", accepted_by=f"adm-{QA_TENANT_2}", accepted_at=t0, terms_version="1.0"))
        enqueue_contract_reminder(
            db,
            tenant_id=QA_TENANT_2,
            restaurant_name="Rest QA",
            representative_name="Admin QA",
            email=f"admin{QA_TENANT_2}@koma.qa",
            plan_label="Pocket",
            amount_label="R$ 129,90",
            billing_cycle="mensal",
            stage="24h",
        )
        enqueue_billing_owner(
            db,
            tenant_id=QA_TENANT_2,
            invoice_id="subscription-20260408",
            period="2026-04",
            event="due_soon",
            amount=Decimal("129.90"),
        )
        db.commit()

        # Cancelar durante o trial antes da 1a emissão via API do painel
        token = create_access_token(f"adm-{QA_TENANT_2}", QA_TENANT_2, role="admin")
        with TestClient(app) as client:
            resp = client.post("/api/subscription/cancel", headers={"Authorization": f"Bearer {token}"})
            assert resp.status_code == 200
            body = resp.json()
            assert body["status"] == "canceled"
            assert "Nenhum novo Pix" in body["message"]

        db.expire_all()
        db.refresh(sub)
        assert sub.status == "canceled"

        # Lembretes pendentes devem estar cancelados
        pending_notices = (
            db.query(SignupNotification)
            .filter(
                (SignupNotification.id.like(f"contract-offer-{QA_TENANT_2}:%"))
                | (SignupNotification.id.like(f"tenant-{QA_TENANT_2}:%")),
                SignupNotification.status == "pending",
            )
            .count()
        )
        assert pending_notices == 0

        # Histórico registrado
        cancel_audit = (
            db.query(SuperAdminAuditLog)
            .filter_by(restaurante_id=QA_TENANT_2, action="SUBSCRIPTION_CANCEL")
            .one_or_none()
        )
        assert cancel_audit is not None

        # Avançar relógio além do trial e rodar worker Asaas + worker DirectPix
        future_now = t_end + dt.timedelta(days=35)
        batch = emit_due_subscription_charges(db, now=future_now, tenant_ids={QA_TENANT_2}, asaas_service=asaas)
        assert batch["candidates"] == []
        direct_pix_billing_worker.maintain_tenant(db, QA_TENANT_2, now=future_now)
        db.commit()

        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_2).count() == 0
        assert len(backend.payments) == 0
        db.refresh(sub)
        assert sub.status == "canceled"

        # Concorrência: cancelamento x worker simultâneos (nunca gera cobrança em assinatura cancelada)
        sub.status = "trialing"
        db.commit()
        results = {}

        def _worker_call():
            s = SessionLocal()
            try:
                results["worker"] = process_auto_billing_for_tenant(
                    s, QA_TENANT_2, now=t_end + dt.timedelta(hours=1), asaas_service=asaas
                )
            finally:
                s.close()

        def _cancel_call():
            with TestClient(app) as c:
                r = c.post("/api/subscription/cancel", headers={"Authorization": f"Bearer {token}"})
                results["cancel"] = r.status_code

        t1 = threading.Thread(target=_cancel_call)
        t2 = threading.Thread(target=_worker_call)
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)
        assert not t1.is_alive() and not t2.is_alive()
        assert results["cancel"] == 200
        db.expire_all()
        db.refresh(sub)
        assert sub.status == "canceled"
        assert all(p.get("status")=="DELETED" for p in backend.payments.values())
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_2,status="open").count()==0
        assert process_auto_billing_for_tenant(db,QA_TENANT_2,now=future_now,asaas_service=asaas)["action"]=="skipped"
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 03.10 Cancelamento de assinatura e cobranças futuras (9 cenários)
# ---------------------------------------------------------------------------


def test_0310_cancellation_matrix_all_9_scenarios(monkeypatch):
    backend = FakeAsaasBackend()
    asaas = _make_asaas_service(backend)
    monkeypatch.setattr(asaas, "get_subscription", lambda sid: backend.subscriptions[sid])
    db = SessionLocal()
    try:
        t0 = dt.datetime(2026, 5, 1, 12, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        t_trial_end = t0 + dt.timedelta(days=7)
        t_paid_end = dt.datetime(2026, 6, 8, 12, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)

        # 1) Durante trial + 2) Assinatura paga: preserva período pago e não estorna
        sub, _ = _seed_contract_and_sub(
            db,
            QA_TENANT_3,
            status="active",
            trial_started_at=t0,
            trial_ends_at=t_trial_end,
            current_period_start=t_trial_end,
            current_period_end=t_paid_end,
            billing_due_day=8,
            provider_customer_id="cus_qa_3",
        )
        paid_inv = DirectPixFeeInvoice(
            id=str(uuid.uuid4()),
            restaurante_id=QA_TENANT_3,
            period="2026-05",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("129.90"),
            subscription_due_at=t_trial_end,
            due_at=t_trial_end,
            status="paid",
            provider="asaas",
            provider_status="RECEIVED",
            paid_at=t_trial_end,
        )
        # 3) Mensalidade pendente + 5) Pagamento em processamento
        pending_inv_id = str(uuid.uuid4())
        pending_ext_ref = f"KOMA-SAAS-INV-{QA_TENANT_3}-{pending_inv_id}"
        pending_pay_id = "pay_qa_processing_3"
        backend.payments[pending_pay_id] = {
            "id": pending_pay_id,
            "customer": "cus_qa_3",
            "billingType": "PIX",
            "value": 129.90,
            "netValue": 128.00,
            "status": "AWAITING_RISK_ANALYSIS",
            "dueDate": "2026-06-08",
            "externalReference": pending_ext_ref,
        }
        pending_inv = DirectPixFeeInvoice(
            id=pending_inv_id,
            restaurante_id=QA_TENANT_3,
            period="2026-06",
            fees=Decimal("0.00"),
            subscription_amount=Decimal("129.90"),
            subscription_due_at=t_paid_end,
            due_at=t_paid_end,
            status="open",
            provider="asaas",
            provider_payment_id=pending_pay_id,
            provider_customer_id="cus_qa_3",
            provider_status="AWAITING_RISK_ANALYSIS",
            external_reference=pending_ext_ref,
        )
        db.add_all([paid_inv, pending_inv])
        db.commit()

        # Cancelar assinatura paga (cancelar assinatura != estornar)
        transition_subscription_lifecycle(
            db, QA_TENANT_3, action="cancel", actor="superadmin:qa", reason="Cancelamento QA periodo pago", asaas_service=asaas
        )
        db.refresh(sub)
        db.refresh(paid_inv)
        assert sub.status == "canceled"
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc) == t_paid_end
        assert paid_inv.status == "paid"  # não estornado

        # 8) Tentativa de renovação pós-cancelamento é bloqueada
        eligible, reason, _ = is_subscription_eligible_for_auto_billing(db, sub, now=t_paid_end + dt.timedelta(days=1))
        assert not eligible
        assert reason == "ineligible_status:canceled"

        # 9a) Webhook atrasado PAYMENT_CONFIRMED pós-cancelamento: quita fatura em processamento e preserva acesso sem reativar
        backend.payments[pending_pay_id]["status"] = "RECEIVED"
        backend.payments[pending_pay_id]["paymentDate"] = "2026-06-08"
        backend.payments[pending_pay_id]["confirmedDate"] = "2026-06-08"
        wh_res = reconcile_asaas_payment_event(
            db,
            event_id=f"evt_paid_{uuid.uuid4().hex[:8]}",
            event_type="PAYMENT_RECEIVED",
            payment_payload=backend.payments[pending_pay_id],
            asaas_service=asaas,
        )
        assert wh_res["reconciled"] is True
        db.refresh(sub)
        db.refresh(pending_inv)
        assert pending_inv.status == "paid"
        assert sub.status == "canceled"  # não reativa indevidamente!
        assert sub.current_period_end.astimezone(FORTALEZA).date() == dt.date(2026, 7, 8)

        # 9b) Webhook atrasado PAYMENT_OVERDUE pós-cancelamento não sobrescreve status canceled
        overdue_id = str(uuid.uuid4())
        overdue_ref = f"KOMA-SAAS-INV-{QA_TENANT_3}-{overdue_id}"
        backend.payments["pay_qa_overdue_3"] = {
            "id": "pay_qa_overdue_3",
            "customer": "cus_qa_3",
            "billingType": "PIX",
            "value": 129.90,
            "status": "OVERDUE",
            "dueDate": "2026-07-08",
            "externalReference": overdue_ref,
        }
        db.add(
            DirectPixFeeInvoice(
                id=overdue_id,
                restaurante_id=QA_TENANT_3,
                period="2026-07",
                fees=Decimal("0.00"),
                subscription_amount=Decimal("129.90"),
                subscription_due_at=sub.current_period_end,
                due_at=sub.current_period_end,
                status="open",
                provider="asaas",
                provider_payment_id="pay_qa_overdue_3",
                provider_customer_id="cus_qa_3",
                external_reference=overdue_ref,
            )
        )
        db.commit()
        reconcile_asaas_payment_event(
            db,
            event_id=f"evt_ovd_{uuid.uuid4().hex[:8]}",
            event_type="PAYMENT_OVERDUE",
            payment_payload=backend.payments["pay_qa_overdue_3"],
            asaas_service=asaas,
        )
        db.refresh(sub)
        assert sub.status == "canceled"

        # 9c) Webhook atrasado SUBSCRIPTION_CREATED pós-cancelamento é ignorado
        backend.subscriptions["sub_late_3"] = {
            "id": "sub_late_3",
            "customer": "cus_qa_3",
            "status": "ACTIVE",
            "cycle": "MONTHLY",
            "value": 129.90,
            "externalReference": f"koma-sub-{QA_TENANT_3}",
        }
        sub_wh = reconcile_asaas_subscription_event(
            db,
            event_id=f"evt_sub_{uuid.uuid4().hex[:8]}",
            event_type="SUBSCRIPTION_CREATED",
            subscription_payload=backend.subscriptions["sub_late_3"],
            asaas_service=asaas,
        )
        assert sub_wh["reconciled"] is False
        assert sub_wh["reason"] == "subscription_canceled_locally"
        db.refresh(sub)
        assert sub.provider_subscription_id is None

        # 7) Reativação posterior autorizada
        transition_subscription_lifecycle(
            db,
            QA_TENANT_3,
            action="reactivate",
            actor="superadmin:qa",
            reason="Reativacao autorizada QA",
            now=dt.datetime(2026, 6, 15, 12, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc),
            asaas_service=asaas,
        )
        db.refresh(sub)
        assert sub.status == "active"

        # 6) Cancelar cobrança não paga != cancelar contrato
        cancel_unpaid_restaurant_invoice(
            db, QA_TENANT_3, overdue_id, actor="superadmin:qa", reason="Cancelar cobranca nao paga QA", asaas_service=asaas
        )
        db.refresh(sub)
        overdue_row = db.query(DirectPixFeeInvoice).filter_by(id=overdue_id).one()
        assert overdue_row.status == "canceled"
        assert sub.status == "active"

        # 4) Cancelamento após vencimento (past_due -> canceled)
        sub.status = "past_due"
        db.commit()
        transition_subscription_lifecycle(
            db, QA_TENANT_3, action="cancel", actor="superadmin:qa", reason="Cancelamento apos vencimento QA", asaas_service=asaas
        )
        db.refresh(sub)
        assert sub.status == "canceled"
    finally:
        db.close()


def _wait_pg_lock(pg_url: str, *, timeout: float = 4.0) -> bool:
    import time
    from sqlalchemy import create_engine, text

    eng = create_engine(pg_url)
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            with eng.connect() as conn:
                waiting = conn.execute(
                    text(
                        "SELECT count(*) FROM pg_stat_activity "
                        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                    )
                ).scalar()
                if waiting and int(waiting) > 0:
                    return True
            time.sleep(0.05)
        return False
    finally:
        eng.dispose()


def _mp_cancel_wins_cancel_worker(
    runtime_url: str,
    admin_url: str,
    tid: int,
    token: str,
    lock_acquired_evt,
    result_queue,
) -> None:
    import os
    import sys
    from pathlib import Path

    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)

    os.environ["DATABASE_URL"] = runtime_url
    os.environ["KOMA_PYTEST_USE_EXTERNAL_DATABASE"] = "true"
    os.environ["KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED"] = "true"
    os.environ["KOMA_SAAS_BILLING_PROVIDER"] = "asaas"
    os.environ["KOMA_SAAS_ASAAS_ENABLED"] = "true"
    os.environ["KOMA_SAAS_AUTO_BILLING_ENABLED"] = "true"
    os.environ["KOMA_SAAS_ASAAS_ENV"] = "sandbox"

    from fastapi.testclient import TestClient
    from app.main import app
    from app.services import signup_notifications

    orig_cancel_reminders = signup_notifications.cancel_pending_subscription_reminders

    def _wrapped_cancel_reminders(db, tenant_id: int, *, reason: str = "subscription_canceled") -> int:
        res = orig_cancel_reminders(db, tenant_id, reason=reason)
        # Neste ponto a transação de cancelamento já detém FOR UPDATE em saas_subscriptions.
        lock_acquired_evt.set()
        _wait_pg_lock(admin_url, timeout=4.0)
        return res

    signup_notifications.cancel_pending_subscription_reminders = _wrapped_cancel_reminders
    try:
        client = TestClient(app)
        resp = client.post("/api/subscription/cancel", headers={"Authorization": f"Bearer {token}"})
        result_queue.put(("cancel", resp.status_code, resp.json()))
    finally:
        signup_notifications.cancel_pending_subscription_reminders = orig_cancel_reminders


def _mp_cancel_wins_emit_worker(
    pg_url: str,
    tid: int,
    due_iso: str,
    lock_acquired_evt,
    result_queue,
) -> None:
    import datetime as _dt
    import os
    import sys
    from pathlib import Path

    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)

    os.environ["DATABASE_URL"] = pg_url
    os.environ["KOMA_PYTEST_USE_EXTERNAL_DATABASE"] = "true"
    os.environ["KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED"] = "true"
    os.environ["KOMA_SAAS_BILLING_PROVIDER"] = "asaas"
    os.environ["KOMA_SAAS_ASAAS_ENABLED"] = "true"
    os.environ["KOMA_SAAS_AUTO_BILLING_ENABLED"] = "true"
    os.environ["KOMA_SAAS_ASAAS_ENV"] = "sandbox"
    os.environ["KOMA_SAAS_AUTO_BILLING_TENANT_IDS"] = str(tid)

    import httpx
    from app.database import SessionLocal, current_restaurante_id
    from app.services.saas_asaas import SaasAsaasService
    from app.services.saas_asaas_billing import process_auto_billing_for_tenant

    class _NoCallAsaas(SaasAsaasService):
        def __init__(self):
            super().__init__(
                api_key="test-key",
                asaas_env="sandbox",
                enabled=True,
                transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"data": []})),
            )
            self.created_payments = 0

        def ensure_customer(self, **kwargs):
            return {"id": f"cus_qa_{tid}"}

        def list_payments_by_external_reference(self, external_reference: str):
            return []

        def get_pix_qr_code(self, payment_id: str):
            return {"payload": "000201010212", "encodedImage": "base64img"}

        def create_payment(self, **kwargs):
            self.created_payments += 1
            raise AssertionError("create_payment não pode ser chamado quando cancelamento venceu!")

    asaas = _NoCallAsaas()
    assert lock_acquired_evt.wait(timeout=8.0)
    token_ctx = current_restaurante_id.set(tid)
    db = SessionLocal()
    try:
        res = process_auto_billing_for_tenant(
            db,
            tid,
            now=_dt.datetime.fromisoformat(due_iso),
            asaas_service=asaas,
            max_retries=1,
        )
        result_queue.put(("emit", res, asaas.created_payments))
    finally:
        db.close()
        current_restaurante_id.reset(token_ctx)


def _mp_emit_wins_emit_worker(
    runtime_url: str,
    admin_url: str,
    tid: int,
    due_iso: str,
    emit_locked_evt,
    result_queue,
) -> None:
    import datetime as _dt
    import os
    import sys
    from pathlib import Path

    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)

    os.environ["DATABASE_URL"] = runtime_url
    os.environ["KOMA_PYTEST_USE_EXTERNAL_DATABASE"] = "true"
    os.environ["KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED"] = "true"
    os.environ["KOMA_SAAS_BILLING_PROVIDER"] = "asaas"
    os.environ["KOMA_SAAS_ASAAS_ENABLED"] = "true"
    os.environ["KOMA_SAAS_AUTO_BILLING_ENABLED"] = "true"
    os.environ["KOMA_SAAS_ASAAS_ENV"] = "sandbox"
    os.environ["KOMA_SAAS_AUTO_BILLING_TENANT_IDS"] = str(tid)

    import httpx
    from app.database import SessionLocal, current_restaurante_id
    from app.services.saas_asaas import SaasAsaasService
    from app.services.saas_asaas_billing import process_auto_billing_for_tenant

    class _SyncAsaas(SaasAsaasService):
        def __init__(self):
            super().__init__(
                api_key="test-key",
                asaas_env="sandbox",
                enabled=True,
                transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"data": []})),
            )
            self.created_payments = 0

        def ensure_customer(self, **kwargs):
            return {"id": f"cus_qa_{tid}"}

        def list_payments_by_external_reference(self, external_reference: str):
            return []

        def get_pix_qr_code(self, payment_id: str):
            return {"payload": "000201010212", "encodedImage": "base64img"}

        def create_payment(self, **kwargs):
            self.created_payments += 1
            emit_locked_evt.set()
            _wait_pg_lock(admin_url, timeout=4.0)
            return {
                "id": f"pay_mp_race_{tid}",
                "status": "PENDING",
                "value": float(kwargs.get("value") or 129.90),
                "dueDate": str(kwargs.get("due_date") or "2026-04-08"),
                "invoiceUrl": f"https://sandbox.asaas.com/i/pay_mp_race_{tid}",
                "pixQrCode": {"payload": "000201010212", "encodedImage": "base64img"},
            }

    asaas = _SyncAsaas()
    token_ctx = current_restaurante_id.set(tid)
    db = SessionLocal()
    try:
        res = process_auto_billing_for_tenant(
            db,
            tid,
            now=_dt.datetime.fromisoformat(due_iso),
            asaas_service=asaas,
            max_retries=1,
        )
        result_queue.put(("emit", res, asaas.created_payments))
    finally:
        db.close()
        current_restaurante_id.reset(token_ctx)


def _mp_emit_wins_cancel_worker(
    pg_url: str,
    tid: int,
    token: str,
    emit_locked_evt,
    result_queue,
) -> None:
    import os
    import sys
    from pathlib import Path

    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)

    os.environ["DATABASE_URL"] = pg_url
    os.environ["KOMA_PYTEST_USE_EXTERNAL_DATABASE"] = "true"
    os.environ["KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED"] = "true"
    os.environ["KOMA_SAAS_BILLING_PROVIDER"] = "asaas"
    os.environ["KOMA_SAAS_ASAAS_ENABLED"] = "true"
    os.environ["KOMA_SAAS_AUTO_BILLING_ENABLED"] = "true"
    os.environ["KOMA_SAAS_ASAAS_ENV"] = "sandbox"

    from fastapi.testclient import TestClient
    from app.main import app

    assert emit_locked_evt.wait(timeout=8.0)
    client = TestClient(app)
    resp = client.post("/api/subscription/cancel", headers={"Authorization": f"Bearer {token}"})
    result_queue.put(("cancel", resp.status_code, resp.json()))


def test_0309_pg_multiprocess_cancel_vs_emission_both_orders():
    """Testa as duas ordens da corrida cancelamento x emissão com processos e sessões independentes no PostgreSQL."""
    import multiprocessing as mp
    import os
    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker

    admin_url = (
        os.getenv("KOMA_SAAS_PG_TEST_URL")
        or (os.getenv("DATABASE_URL") if str(os.getenv("DATABASE_URL", "")).startswith("postgresql") else "")
    ).strip()
    runtime_url = (
        os.getenv("KOMA_SAAS_PG_RUNTIME_TEST_URL")
        or (os.getenv("DATABASE_URL") if str(os.getenv("DATABASE_URL", "")).startswith("postgresql") else "")
        or admin_url
    ).strip()
    if not admin_url.startswith("postgresql") or not runtime_url.startswith("postgresql"):
        pytest.skip("Configure KOMA_SAAS_PG_TEST_URL / KOMA_SAAS_PG_RUNTIME_TEST_URL para testar corrida multiprocesso.")

    admin_eng = create_engine(admin_url)
    AdminSession = sessionmaker(bind=admin_eng, autocommit=False, autoflush=False)
    ctx = mp.get_context("spawn")
    t0 = dt.datetime(2026, 4, 1, 10, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
    t_end = t0 + dt.timedelta(days=7)
    emit_now = (t_end + dt.timedelta(hours=1)).isoformat()

    try:
        # ------------------------------------------------------------------
        # Ordem 1: Cancelamento adquire FOR UPDATE primeiro e vence a corrida.
        # ------------------------------------------------------------------
        db = AdminSession()
        try:
            for tid in (QA_TENANT_1, QA_TENANT_2):
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete()
                db.query(SaaSSubscription).filter_by(restaurante_id=tid).delete()
                db.query(RestaurantContractAcceptance).filter_by(restaurante_id=tid).delete()
                db.query(SuperAdminAuditLog).filter_by(restaurante_id=tid).delete()
                db.query(SignupNotification).filter(
                    SignupNotification.id.like(f"contract-offer-{tid}:%")
                    | SignupNotification.id.like(f"tenant-{tid}:%")
                ).delete(synchronize_session=False)
                if not db.query(Restaurante).filter_by(id=tid).first():
                    db.add(
                        Restaurante(
                            id=tid,
                            nome=f"Restaurante QA {tid}",
                            plano="pocket",
                            billing_mode="subscription",
                            saas_status="active",
                        )
                    )
                if not db.query(Usuario).filter_by(id=f"adm-{tid}").first():
                    db.add(
                        Usuario(
                            id=f"adm-{tid}",
                            restaurante_id=tid,
                            nome=f"Admin QA {tid}",
                            email=f"admin{tid}@koma.qa",
                            cargo="admin",
                            status="ativo",
                        )
                    )
            db.commit()

            sub1, _ = _seed_contract_and_sub(
                db,
                QA_TENANT_1,
                status="trialing",
                trial_started_at=t0,
                trial_ends_at=t_end,
                current_period_start=t0,
                current_period_end=t_end,
                billing_due_day=8,
                provider_customer_id=f"cus_qa_{QA_TENANT_1}",
            )
            enqueue_billing_owner(
                db,
                tenant_id=QA_TENANT_1,
                invoice_id="subscription-20260408",
                period="2026-04",
                event="due_soon",
                amount=Decimal("129.90"),
            )
            db.commit()
        finally:
            db.close()

        token1 = create_access_token(f"adm-{QA_TENANT_1}", QA_TENANT_1, role="admin")
        evt1 = ctx.Event()
        q1 = ctx.Queue()
        p_cancel_1 = ctx.Process(
            target=_mp_cancel_wins_cancel_worker,
            args=(runtime_url, admin_url, QA_TENANT_1, token1, evt1, q1),
        )
        p_emit_1 = ctx.Process(
            target=_mp_cancel_wins_emit_worker,
            args=(runtime_url, QA_TENANT_1, emit_now, evt1, q1),
        )
        p_cancel_1.start()
        p_emit_1.start()
        p_cancel_1.join(timeout=20)
        p_emit_1.join(timeout=20)
        assert p_cancel_1.exitcode == 0, f"cancel worker exitcode={p_cancel_1.exitcode}"
        assert p_emit_1.exitcode == 0, f"emit worker exitcode={p_emit_1.exitcode}"

        outcomes_1 = [q1.get(timeout=2), q1.get(timeout=2)]
        by_role_1 = {item[0]: item for item in outcomes_1}
        assert by_role_1["cancel"][1] == 200
        assert by_role_1["cancel"][2]["status"] == "canceled"
        assert by_role_1["emit"][2] == 0  # nenhuma cobrança criada no Asaas
        assert by_role_1["emit"][1]["action"] in {"failed", "error", "rejected", "skipped"}
        assert "cancelada" in str(by_role_1["emit"][1]).lower()

        with admin_eng.connect() as conn:
            inv_count_1 = conn.execute(
                text("SELECT count(*) FROM public.direct_pix_fee_invoices WHERE restaurante_id = :tid"),
                {"tid": QA_TENANT_1},
            ).scalar()
            sub_status_1 = conn.execute(
                text("SELECT status FROM public.saas_subscriptions WHERE restaurante_id = :tid"),
                {"tid": QA_TENANT_1},
            ).scalar()
            pending_1 = conn.execute(
                text(
                    "SELECT count(*) FROM public.signup_notifications "
                    "WHERE status = 'pending' AND (id LIKE :p1 OR id LIKE :p2)"
                ),
                {"p1": f"contract-offer-{QA_TENANT_1}:%", "p2": f"tenant-{QA_TENANT_1}:%"},
            ).scalar()
        assert inv_count_1 == 0
        assert sub_status_1 == "canceled"
        assert pending_1 == 0

        # ------------------------------------------------------------------
        # Ordem 2: Emissão adquire FOR UPDATE primeiro e vence a corrida.
        # ------------------------------------------------------------------
        db = AdminSession()
        try:
            sub2, _ = _seed_contract_and_sub(
                db,
                QA_TENANT_2,
                status="trialing",
                trial_started_at=t0,
                trial_ends_at=t_end,
                current_period_start=t0,
                current_period_end=t_end,
                billing_due_day=8,
                provider_customer_id=f"cus_qa_{QA_TENANT_2}",
            )
            enqueue_billing_owner(
                db,
                tenant_id=QA_TENANT_2,
                invoice_id="subscription-20260408",
                period="2026-04",
                event="due_soon",
                amount=Decimal("129.90"),
            )
            db.commit()
        finally:
            db.close()

        token2 = create_access_token(f"adm-{QA_TENANT_2}", QA_TENANT_2, role="admin")
        evt2 = ctx.Event()
        q2 = ctx.Queue()
        p_emit_2 = ctx.Process(
            target=_mp_emit_wins_emit_worker,
            args=(runtime_url, admin_url, QA_TENANT_2, emit_now, evt2, q2),
        )
        p_cancel_2 = ctx.Process(
            target=_mp_emit_wins_cancel_worker,
            args=(runtime_url, QA_TENANT_2, token2, evt2, q2),
        )
        p_emit_2.start()
        p_cancel_2.start()
        p_emit_2.join(timeout=20)
        p_cancel_2.join(timeout=20)
        assert p_emit_2.exitcode == 0, f"emit worker exitcode={p_emit_2.exitcode}"
        assert p_cancel_2.exitcode == 0, f"cancel worker exitcode={p_cancel_2.exitcode}"

        outcomes_2 = [q2.get(timeout=2), q2.get(timeout=2)]
        by_role_2 = {item[0]: item for item in outcomes_2}
        assert by_role_2["emit"][2] == 1
        assert by_role_2["emit"][1]["action"] == "emitted_or_reused"
        assert by_role_2["cancel"][1] == 200
        assert by_role_2["cancel"][2]["status"] == "canceled"

        with admin_eng.connect() as conn:
            inv_rows_2 = conn.execute(
                text(
                    "SELECT id, status, provider_payment_id FROM public.direct_pix_fee_invoices "
                    "WHERE restaurante_id = :tid"
                ),
                {"tid": QA_TENANT_2},
            ).fetchall()
            sub_status_2 = conn.execute(
                text("SELECT status FROM public.saas_subscriptions WHERE restaurante_id = :tid"),
                {"tid": QA_TENANT_2},
            ).scalar()
            pending_2 = conn.execute(
                text(
                    "SELECT count(*) FROM public.signup_notifications "
                    "WHERE status = 'pending' AND (id LIKE :p1 OR id LIKE :p2)"
                ),
                {"p1": f"contract-offer-{QA_TENANT_2}:%", "p2": f"tenant-{QA_TENANT_2}:%"},
            ).scalar()
        assert len(inv_rows_2) == 1
        assert inv_rows_2[0][1] == "open"
        assert inv_rows_2[0][2] == f"pay_mp_race_{QA_TENANT_2}"
        assert sub_status_2 == "canceled"
        assert pending_2 == 0

        # Nenhuma duplicação ou cobrança futura indevida após cancelamento.
        db = AdminSession()
        try:
            future_now = t_end + dt.timedelta(days=35)
            batch = emit_due_subscription_charges(
                db,
                now=future_now,
                tenant_ids={QA_TENANT_2},
                asaas_service=_make_asaas_service(FakeAsaasBackend()),
            )
            assert batch["candidates"] == []
            assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_2).count() == 1
        finally:
            db.close()
    finally:
        admin_eng.dispose()


def test_subscription_cancel_requires_admin_and_isolates_tenant_reminders():
    """Garante autorização por papel/tenant no cancelamento e isolamento estrito de lembretes."""
    db = SessionLocal()
    try:
        t0 = dt.datetime(2026, 4, 1, 10, 0, tzinfo=FORTALEZA).astimezone(dt.timezone.utc)
        t_end = t0 + dt.timedelta(days=7)
        _seed_contract_and_sub(
            db,
            QA_TENANT_1,
            status="trialing",
            trial_started_at=t0,
            trial_ends_at=t_end,
            current_period_start=t0,
            current_period_end=t_end,
        )
        _seed_contract_and_sub(
            db,
            QA_TENANT_2,
            status="trialing",
            trial_started_at=t0,
            trial_ends_at=t_end,
            current_period_start=t0,
            current_period_end=t_end,
        )
        enqueue_contract_reminder(
            db,
            tenant_id=QA_TENANT_1,
            restaurant_name="Rest 1",
            representative_name="Admin 1",
            email=f"admin{QA_TENANT_1}@koma.qa",
            plan_label="Pocket",
            amount_label="R$ 129,90",
            billing_cycle="mensal",
            stage="24h",
        )
        enqueue_contract_reminder(
            db,
            tenant_id=QA_TENANT_2,
            restaurant_name="Rest 2",
            representative_name="Admin 2",
            email=f"admin{QA_TENANT_2}@koma.qa",
            plan_label="Pocket",
            amount_label="R$ 129,90",
            billing_cycle="mensal",
            stage="24h",
        )
        # Notificação não-lembrete do próprio tenant 1 deve permanecer intacta.
        db.add(
            SignupNotification(
                id=f"tenant-{QA_TENANT_1}:signup-confirmation",
                status="pending",
                payload_encrypted="enc-keep",
                attempts=0,
                next_attempt_at=t0,
                expires_at=t0 + dt.timedelta(days=7),
            )
        )
        db.add(
            Usuario(
                id=f"waiter-{QA_TENANT_1}",
                restaurante_id=QA_TENANT_1,
                nome="Garcom QA",
                email=f"garcom{QA_TENANT_1}@koma.qa",
                cargo="garcom",
                status="ativo",
            )
        )
        db.commit()

        waiter_token = create_access_token(f"waiter-{QA_TENANT_1}", QA_TENANT_1, role="garcom")
        admin_token_1 = create_access_token(f"adm-{QA_TENANT_1}", QA_TENANT_1, role="admin")
        with TestClient(app) as client:
            assert client.post("/api/subscription/cancel").status_code == 401
            assert (
                client.post(
                    "/api/subscription/cancel",
                    headers={"Authorization": f"Bearer {waiter_token}"},
                ).status_code
                == 403
            )
            resp = client.post(
                "/api/subscription/cancel",
                headers={"Authorization": f"Bearer {admin_token_1}"},
            )
            assert resp.status_code == 200

        db.expire_all()
        sub1 = db.query(SaaSSubscription).filter_by(restaurante_id=QA_TENANT_1).one()
        sub2 = db.query(SaaSSubscription).filter_by(restaurante_id=QA_TENANT_2).one()
        assert sub1.status == "canceled"
        assert sub2.status == "trialing"

        n1_rem = db.query(SignupNotification).filter(SignupNotification.id.like(f"contract-offer-{QA_TENANT_1}:contract-reminder-%")).one()
        n2_rem = db.query(SignupNotification).filter(SignupNotification.id.like(f"contract-offer-{QA_TENANT_2}:contract-reminder-%")).one()
        n1_keep = db.query(SignupNotification).filter_by(id=f"tenant-{QA_TENANT_1}:signup-confirmation").one()
        assert n1_rem.status == "canceled"
        assert n2_rem.status == "pending"
        assert n1_keep.status == "pending"
    finally:
        db.query(SignupNotification).filter_by(id=f"tenant-{QA_TENANT_1}:signup-confirmation").delete()
        db.commit()
        db.close()


def test_cancel_pending_subscription_reminders_runs_under_restricted_postgres_role():
    """Garante SECURITY DEFINER seguro, isolamento por tenant e bloqueio para papéis públicos no PostgreSQL."""
    import os
    from sqlalchemy import create_engine, text
    from sqlalchemy.exc import DBAPIError
    from sqlalchemy.orm import sessionmaker
    from app.services.signup_notifications import cancel_pending_subscription_reminders

    runtime_url = (
        os.getenv("KOMA_SAAS_PG_RUNTIME_TEST_URL")
        or os.getenv("KOMA_IFOOD_PG_RUNTIME_TEST_URL")
        or ""
    ).strip()
    admin_url = (
        os.getenv("KOMA_SAAS_PG_TEST_URL")
        or os.getenv("KOMA_IFOOD_PG_TEST_URL")
        or ""
    ).strip()
    if not runtime_url.startswith("postgresql"):
        pytest.skip("Configure KOMA_SAAS_PG_RUNTIME_TEST_URL/KOMA_IFOOD_PG_RUNTIME_TEST_URL para validar koma_app.")

    engine = create_engine(runtime_url)
    RuntimeSession = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    tid = 9799
    tid_prefix_collision = 97990
    tid_other = 9800
    nid_contract = f"contract-offer-{tid}:contract-reminder-24h"
    nid_billing = f"tenant-{tid}:invoice-inv1:billing-due_soon:2026-12"
    nid_keep_other_prefix = f"contract-offer-{tid_prefix_collision}:contract-reminder-24h"
    nid_keep_other_tenant = f"tenant-{tid_other}:invoice-inv2:billing-overdue:2026-12"
    nid_keep_non_reminder = f"tenant-{tid}:signup-confirmation"
    all_ids = (nid_contract, nid_billing, nid_keep_other_prefix, nid_keep_other_tenant, nid_keep_non_reminder)

    if admin_url.startswith("postgresql"):
        _pre_admin = create_engine(admin_url)
        with _pre_admin.begin() as conn:
            conn.execute(
                text("DELETE FROM public.signup_notifications WHERE id = ANY(:ids)"),
                {"ids": list(all_ids)},
            )
        _pre_admin.dispose()

    with RuntimeSession() as db:
        db.execute(
            text(
                """
                INSERT INTO public.signup_notifications (id, status, payload_encrypted, attempts, next_attempt_at, expires_at)
                VALUES (:id1, 'pending', 'enc1', 0, NOW(), NOW() + INTERVAL '7 days'),
                       (:id2, 'pending', 'enc2', 0, NOW(), NOW() + INTERVAL '7 days'),
                       (:id3, 'pending', 'enc3', 0, NOW(), NOW() + INTERVAL '7 days'),
                       (:id4, 'pending', 'enc4', 0, NOW(), NOW() + INTERVAL '7 days'),
                       (:id5, 'pending', 'enc5', 0, NOW(), NOW() + INTERVAL '7 days')
                """
            ),
            {
                "id1": nid_contract,
                "id2": nid_billing,
                "id3": nid_keep_other_prefix,
                "id4": nid_keep_other_tenant,
                "id5": nid_keep_non_reminder,
            },
        )
        db.commit()

        with pytest.raises(ValueError, match="tenant_id inválido"):
            cancel_pending_subscription_reminders(db, 0)

        canceled = cancel_pending_subscription_reminders(db, tid, reason="pg_runtime_role_test")
        db.commit()
        assert canceled == 2

    if admin_url.startswith("postgresql"):
        admin_engine = create_engine(admin_url)
        with admin_engine.connect() as conn:
            fn_meta = conn.execute(
                text(
                    "SELECT prosecdef, proconfig "
                    "FROM pg_proc "
                    "WHERE oid = 'koma_internal.cancel_pending_subscription_reminders(integer, text)'::regprocedure"
                )
            ).one()
            assert fn_meta[0] is True
            assert fn_meta[1] is not None and any(
                "search_path=pg_catalog" in str(cfg) for cfg in fn_meta[1]
            )

            assert conn.execute(
                text(
                    "SELECT has_function_privilege('koma_app', "
                    "'koma_internal.cancel_pending_subscription_reminders(integer, text)', 'EXECUTE')"
                )
            ).scalar() is True
            assert conn.execute(
                text(
                    "SELECT has_function_privilege('public', "
                    "'koma_internal.cancel_pending_subscription_reminders(integer, text)', 'EXECUTE')"
                )
            ).scalar() is False

            for role in ("anon", "authenticated"):
                if conn.execute(text("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = :r)"), {"r": role}).scalar():
                    assert conn.execute(
                        text(
                            "SELECT has_function_privilege(:r, "
                            "'koma_internal.cancel_pending_subscription_reminders(integer, text)', 'EXECUTE')"
                        ),
                        {"r": role},
                    ).scalar() is False
                    conn.execute(text(f"SET LOCAL ROLE {role}"))
                    with pytest.raises(DBAPIError) as exc_info:
                        conn.execute(
                            text("SELECT koma_internal.cancel_pending_subscription_reminders(:tid, 'attack')"),
                            {"tid": tid},
                        )
                    assert getattr(exc_info.value.orig, "pgcode", None) == "42501"
                    conn.rollback()

            rows = conn.execute(
                text("SELECT id, status FROM public.signup_notifications WHERE id = ANY(:ids)"),
                {"ids": list(all_ids)},
            ).fetchall()
            assert {r[0]: r[1] for r in rows} == {
                nid_contract: "canceled",
                nid_billing: "canceled",
                nid_keep_other_prefix: "pending",
                nid_keep_other_tenant: "pending",
                nid_keep_non_reminder: "pending",
            }
            conn.execute(
                text("DELETE FROM public.signup_notifications WHERE id = ANY(:ids)"),
                {"ids": list(all_ids)},
            )
            conn.commit()
        admin_engine.dispose()
    engine.dispose()


def test_general_commercial_scope_excludes_test_and_requires_real_receipt_and_trial(monkeypatch):
    from app.database import tenant_session_scope
    from app.services.universal_provisioning import restaurant_trials
    from app.services.commercial_auto_billing_scope import commercial_block_reason, discover_ids
    now=dt.datetime.now(dt.timezone.utc)
    start=now-dt.timedelta(days=7)
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS","")
    fake=FakeAsaasBackend()
    fake.payments.update({f"reserved-{i}":{} for i in range(8000)})
    with SessionLocal() as db:
        for rid,account_type,accepted in (
            (QA_TENANT_1,"real",start.isoformat()),
            (QA_TENANT_2,"test",start.isoformat()),
            (QA_TENANT_3,"real",None),
        ):
            with tenant_session_scope(db,rid):
                rest=db.query(Restaurante).filter_by(id=rid).one()
                rest.account_type=account_type
                db.commit()
                sub,_=_seed_contract_and_sub(db,rid,status="trialing",trial_started_at=start,trial_ends_at=now,
                    current_period_start=start,current_period_end=now,accepted_at=accepted)
                db.execute(restaurant_trials.insert().values(restaurante_id=rid,trial_started_at=start,
                    trial_ends_at=now,trial_status="active",created_at=start,updated_at=start))
                sub.onboarding_completed_at=start
                db.commit()
                if rid!=QA_TENANT_1:
                    result=process_auto_billing_for_tenant(db,rid,now=now,dry_run=False,asaas_service=fake.service())
                    assert result["reason"]==("non_real_tenant" if account_type=="test" else "missing_accepted_contract")
                    assert not fake.calls
        # Race: a correctly classified tenant is changed to test after the
        # durable attempt is committed. A second connection flips the record.
        # It must not reach payment POST, and its own unsent marker is cleared.
        from sqlalchemy import event
        with tenant_session_scope(db,QA_TENANT_2):
            rest=db.query(Restaurante).filter_by(id=QA_TENANT_2).one()
            rest.account_type="real";db.commit()
            commits=0
            def reclassify(_session):
                nonlocal commits
                if _session.in_nested_transaction():
                    return
                commits+=1
                if commits==2:
                    with SessionLocal(restaurante_id=QA_TENANT_2) as other:
                        other.query(Restaurante).filter_by(id=QA_TENANT_2).one().account_type="test"
                        other.commit()
            event.listen(db,"after_commit",reclassify)
            try:
                result=process_auto_billing_for_tenant(db,QA_TENANT_2,now=now,asaas_service=fake.service())
                assert result["action"]=="failed",result
            finally:
                event.remove(db,"after_commit",reclassify)
            assert fake.calls.count(("POST","/payments"))==0
            inv=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=QA_TENANT_2).one()
            assert not inv.provider_payment_id and inv.provider_status is None
        fake.calls.clear()
        # Discovery returns only identifiers, real scope is resolved in tenant context.
        assert set(QA_TENANTS).issubset(discover_ids(db,after_id=QA_TENANT_1-1))
        with tenant_session_scope(db,QA_TENANT_1):
            sub=db.query(SaaSSubscription).filter_by(restaurante_id=QA_TENANT_1).one()
            rest=db.query(Restaurante).filter_by(id=QA_TENANT_1).one()
            assert commercial_block_reason(db,rest,sub) is None
            # A matching ledger alone does not prove a commercial start.
            sub.onboarding_completed_at=None
            db.flush()
            assert process_auto_billing_for_tenant(db,QA_TENANT_1,now=now,dry_run=True)["reason"]=="trial_evidence_incomplete"
            sub.onboarding_completed_at=start-dt.timedelta(seconds=1)
            db.flush()
            assert process_auto_billing_for_tenant(db,QA_TENANT_1,now=now,dry_run=True)["reason"]=="trial_evidence_incomplete"
            sub.onboarding_completed_at=start
            db.commit()
            assert process_auto_billing_for_tenant(db,QA_TENANT_1,now=now-dt.timedelta(seconds=1),dry_run=True)["reason"]=="before_due_at"
            preview=process_auto_billing_for_tenant(db,QA_TENANT_1,now=now,dry_run=True)
            assert preview["action"]=="would_emit",preview
            assert not fake.calls
            response=process_auto_billing_for_tenant(db,QA_TENANT_1,now=now,asaas_service=fake.service())
            assert response["action"]=="emitted_or_reused",response
            second=process_auto_billing_for_tenant(db,QA_TENANT_1,now=now,asaas_service=fake.service())
            assert response["paymentId"]==second["paymentId"]
            assert fake.calls.count(("POST","/payments"))==1


def test_new_trial_calendar_free_days_and_test_tenant_guard(monkeypatch):
    from app.database import tenant_session_scope
    from app.services.commercial_auto_billing_scope import maybe_start_ready_trial
    from app.config import settings
    from app.routes import onboarding
    monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",False)
    with SessionLocal() as db:
        for rid,account_type in ((QA_TENANT_1,"real"),(QA_TENANT_2,"test")):
            with tenant_session_scope(db,rid):
                rest=db.query(Restaurante).filter_by(id=rid).one()
                rest.account_type=account_type
                db.commit()
                sub,_=_seed_contract_and_sub(db,rid,status="onboarding",accepted_at=dt.datetime.now(dt.timezone.utc).isoformat())
                monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":False}})
                assert maybe_start_ready_trial(db,rid,actor="worker:synthetic") == ("non_real_tenant" if account_type=="test" else "configuration_incomplete")
                monkeypatch.setattr(onboarding,"_build_onboarding_status",lambda db:{"readiness":{"configurationComplete":True}})
                if account_type=="test":
                    assert ensure_trial_started_after_onboarding(db,restaurante_id=rid,actor="onboarding_complete:synthetic") is None
                    assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="non_real_tenant"
                    db.refresh(sub)
                    assert sub.trial_started_at is None
                    continue
                assert maybe_start_ready_trial(db,rid,actor="worker:synthetic")=="trial_started"
                db.refresh(sub)
                first={"trial_ends_at":sub.trial_ends_at}
                assert sub.status=="trialing"
                assert sub.trial_ends_at-sub.trial_started_at==dt.timedelta(days=7)
                assert sub.onboarding_completed_at==sub.trial_started_at
                assert sub.first_charge_eligible_at==sub.trial_ends_at
                assert sub.next_emission_at==sub.trial_ends_at
                assert sub.billing_due_day==sub.trial_ends_at.replace(tzinfo=dt.timezone.utc).astimezone(FORTALEZA).day
                assert sub.grace_days==5
                second=ensure_trial_started_after_onboarding(db,restaurante_id=rid,actor="onboarding_complete:synthetic")
                assert second["trial_ends_at"]==first["trial_ends_at"]
                # A new commercial trial's immutable calendar policy prevents
                # late payment from silently skipping subsequent months.
                from app.services.commercial_auto_billing_scope import fixed_due_calendar_started
                from app.services.saas_asaas_billing import reconcile_asaas_invoice_status
                assert fixed_due_calendar_started(db,sub)
                fake=FakeAsaasBackend()
                fake.payments.update({f"reserved-{i}":{} for i in range(9000)})
                due=sub.trial_ends_at.replace(tzinfo=dt.timezone.utc)
                response=ensure_asaas_invoice_charge(db,restaurant_id=rid,payer_email="qa@example.test",
                    payer_cpf_cnpj="52998224725",now=due,asaas_service=fake.service())
                late=due+dt.timedelta(days=65)
                expected=_calculate_paid_period(sub,due_at=due,paid_at=late,preserve_due_cycle=True)[1]
                fake.payments[response["paymentId"]].update(status="RECEIVED",paymentDate=late.date().isoformat(),
                    confirmedDate=late.date().isoformat(),creditDate=late.date().isoformat())
                reconcile_asaas_invoice_status(db,restaurant_id=rid,invoice_id=response["invoiceId"],asaas_service=fake.service())
                db.refresh(sub)
                assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==expected and sub.current_period_end.replace(tzinfo=dt.timezone.utc)<late


def test_general_commercial_worker_rotates_bounded_discovery(monkeypatch):
    """The real sweep uses scoped discovery instead of a per-ID deployment list."""
    from contextlib import contextmanager
    from types import SimpleNamespace
    from app import database
    from app.services import commercial_auto_billing_scope as scope
    from app.services import saas_asaas_billing as service

    class FakeSession:
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def query(self,*args): return self
        def filter_by(self,**kwargs): return self
        def one_or_none(self): return SimpleNamespace()
        def commit(self): pass

    @contextmanager
    def tenant_scope(db,rid):
        yield rid

    all_ids=list(range(100,155))
    trials=[];reconciled=[];issued=[]
    monkeypatch.setattr(database,"SessionLocal",lambda *a,**k:FakeSession())
    monkeypatch.setattr(database,"tenant_session_scope",tenant_scope)
    monkeypatch.setattr(scope,"discover_ids",lambda db,after_id=0,limit=50:[x for x in all_ids if x>after_id][:limit])
    monkeypatch.setattr(scope,"maybe_start_ready_trial",lambda db,rid,**kwargs:trials.append(rid))
    monkeypatch.setattr(scope,"commercial_block_reason",lambda *a,**k:None)
    monkeypatch.setattr(direct_pix_billing_worker,"reconcile_tenant_invoices",lambda db,rid,**kwargs:reconciled.append(rid))
    monkeypatch.setattr(service,"process_auto_billing_for_tenant",lambda db,rid,**kwargs:issued.append(rid) or {"action":"synthetic"})
    monkeypatch.setattr(direct_pix_billing_worker,"_commercial_scope_cursor",0)
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS","")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS","")
    monkeypatch.setenv("DIRECT_PIX_BILLING_TENANT_IDS","")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED","false")
    direct_pix_billing_worker.sweep()
    assert trials==all_ids[:50] and reconciled==all_ids[:50] and issued==[]
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED","true")
    direct_pix_billing_worker.sweep()
    assert trials==all_ids and issued==all_ids[50:]
    direct_pix_billing_worker.sweep()
    assert issued==all_ids[50:]+all_ids[:50]


@pytest.mark.parametrize("field", ["first_charge_eligible_at","trial_ends_at","next_emission_at"])
@pytest.mark.parametrize("commit_gap", [1,2])
def test_general_commercial_scope_timing_changes_during_attempt(monkeypatch,field,commit_gap):
    """A date deferral during either committed gap must prevent the provider POST."""
    from sqlalchemy import event
    from app.database import tenant_session_scope
    from app.services.universal_provisioning import restaurant_trials
    now=dt.datetime.now(dt.timezone.utc)
    start=now-dt.timedelta(days=7)
    postponed=now+dt.timedelta(days=1)
    rid=QA_TENANT_1
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS","")
    fake=FakeAsaasBackend()
    with SessionLocal() as db, tenant_session_scope(db,rid):
        rest=db.query(Restaurante).filter_by(id=rid).one()
        rest.account_type="real";db.commit()
        sub,_=_seed_contract_and_sub(db,rid,status="trialing",trial_started_at=start,trial_ends_at=now,
            current_period_start=start,current_period_end=now,accepted_at=start.isoformat())
        sub.onboarding_completed_at=start
        sub.first_charge_eligible_at=now
        sub.next_emission_at=now
        db.execute(restaurant_trials.insert().values(restaurante_id=rid,trial_started_at=start,
            trial_ends_at=now,trial_status="active",created_at=start,updated_at=start))
        db.commit()
        assert process_auto_billing_for_tenant(db,rid,now=now,dry_run=True)["action"]=="would_emit"
        commits=0
        def postpone(_session):
            nonlocal commits
            if _session.in_nested_transaction():
                return
            commits+=1
            if commits==commit_gap:
                with SessionLocal(restaurante_id=rid) as other:
                    fresh=other.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
                    setattr(fresh,field,postponed)
                    if field=="trial_ends_at":
                        # An authorized trial extension updates its ledger too.
                        other.execute(restaurant_trials.update().where(
                            restaurant_trials.c.restaurante_id==rid).values(trial_ends_at=postponed))
                    other.commit()
        event.listen(db,"after_commit",postpone)
        try:
            result=process_auto_billing_for_tenant(db,rid,now=now,asaas_service=fake.service())
        finally:
            event.remove(db,"after_commit",postpone)
        assert result["action"]=="failed",result
        assert "data de emissão foi adiada" in result["reason"]
        assert fake.calls.count(("POST","/payments"))==0
        db.refresh(sub)
        assert sub.current_period_end.replace(tzinfo=dt.timezone.utc)==now
        assert getattr(sub,field).replace(tzinfo=dt.timezone.utc)==postponed
        inv=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).one()
        assert not inv.provider_payment_id and inv.provider_status is None
        assert not (inv.payment_payload or {}).get("asaas_charge_attempt")
        assert process_auto_billing_for_tenant(db,rid,now=now,dry_run=True)["action"]=="skipped"


def test_general_commercial_scope_customer_binding_changes_before_post(monkeypatch):
    """An attempt prepared for a previously linked payer may never issue to it."""
    from sqlalchemy import event
    from app.database import tenant_session_scope
    from app.services.universal_provisioning import restaurant_trials
    now=dt.datetime.now(dt.timezone.utc)
    start=now-dt.timedelta(days=7)
    rid=QA_TENANT_1
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS","")
    fake=FakeAsaasBackend()
    with SessionLocal() as db, tenant_session_scope(db,rid):
        rest=db.query(Restaurante).filter_by(id=rid).one()
        rest.account_type="real";db.commit()
        sub,_=_seed_contract_and_sub(db,rid,status="trialing",trial_started_at=start,trial_ends_at=now,
            current_period_start=start,current_period_end=now,accepted_at=start.isoformat())
        sub.onboarding_completed_at=start
        db.execute(restaurant_trials.insert().values(restaurante_id=rid,trial_started_at=start,
            trial_ends_at=now,trial_status="active",created_at=start,updated_at=start))
        db.commit()
        commits=0
        def relink(_session):
            nonlocal commits
            if _session.in_nested_transaction():
                return
            commits+=1
            if commits==2:
                with SessionLocal(restaurante_id=rid) as other:
                    other.query(SaaSSubscription).filter_by(restaurante_id=rid).one().provider_customer_id="cus_relinked_synthetic"
                    other.commit()
        event.listen(db,"after_commit",relink)
        try:
            result=process_auto_billing_for_tenant(db,rid,now=now,asaas_service=fake.service())
        finally:
            event.remove(db,"after_commit",relink)
        assert result["action"]=="failed",result
        assert fake.calls.count(("POST","/payments"))==0
        db.refresh(sub)
        assert sub.provider_customer_id=="cus_relinked_synthetic"
        inv=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).one()
        assert not inv.provider_payment_id and inv.provider_status is None
        assert not (inv.payment_payload or {}).get("asaas_charge_attempt")
        # Reentry cannot silently reuse the stale prior customer reference.
        assert process_auto_billing_for_tenant(db,rid,now=now,asaas_service=fake.service())["action"]=="failed"
        assert fake.calls.count(("POST","/payments"))==0
