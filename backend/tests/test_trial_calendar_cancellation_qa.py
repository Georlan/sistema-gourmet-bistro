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

    db = SessionLocal()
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
                        },
                        "documents": {"version": "3.7"},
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

        monkeypatch.setattr(asaas, "create_payment", _fail_create)
        err_res = process_auto_billing_for_tenant(
            db, QA_TENANT_1, now=expected_next + dt.timedelta(hours=1), asaas_service=asaas, max_retries=1
        )
        assert err_res["action"] == "error"
        assert len(backend.payments) == 0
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


def test_0309_cancel_before_first_charge_stops_worker_reminders_and_handles_concurrency():
    backend = FakeAsaasBackend()
    asaas = _make_asaas_service(backend)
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
        assert results["cancel"] == 200
        db.expire_all()
        db.refresh(sub)
        assert sub.status == "canceled"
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


def test_cancel_pending_subscription_reminders_runs_under_restricted_postgres_role():
    """Garante que cancel_pending_subscription_reminders funciona sob a role restrita koma_app no PostgreSQL."""
    import os
    from sqlalchemy import create_engine, text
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
    nid_contract = f"contract-offer-{tid}:contract-reminder-24h"
    nid_billing = f"tenant-{tid}:invoice-inv1:billing-due_soon:2026-12"
    with RuntimeSession() as db:
        db.execute(
            text(
                """
                INSERT INTO public.signup_notifications (id, status, payload_encrypted, attempts, next_attempt_at, expires_at)
                VALUES (:id1, 'pending', 'enc1', 0, NOW(), NOW() + INTERVAL '7 days'),
                       (:id2, 'pending', 'enc2', 0, NOW(), NOW() + INTERVAL '7 days')
                """
            ),
            {"id1": nid_contract, "id2": nid_billing},
        )
        db.commit()

        canceled = cancel_pending_subscription_reminders(db, tid, reason="pg_runtime_role_test")
        db.commit()
        assert canceled >= 2

    if admin_url.startswith("postgresql"):
        admin_engine = create_engine(admin_url)
        with admin_engine.connect() as conn:
            rows = conn.execute(
                text("SELECT id, status FROM public.signup_notifications WHERE id IN (:id1, :id2)"),
                {"id1": nid_contract, "id2": nid_billing},
            ).fetchall()
            assert {r[0]: r[1] for r in rows} == {nid_contract: "canceled", nid_billing: "canceled"}
        admin_engine.dispose()
    engine.dispose()
