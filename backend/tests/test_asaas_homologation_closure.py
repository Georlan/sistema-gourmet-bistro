from __future__ import annotations

import datetime as dt
from decimal import Decimal
import uuid

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractEvidenceBase, ContractInvite, RestaurantContractAcceptance
from app.crypt import encrypt_field
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.saas_asaas import NormalizedProviderCustomer, SaasAsaasError, SaasAsaasService, default_saas_asaas_service
from app.services.saas_asaas_billing import (
    derive_invoice_operator_state,
    ensure_asaas_invoice_charge,
    reconcile_asaas_invoice_status,
    reconcile_asaas_payment_event,
)
from app.services.saas_pricing_catalog import build_checkout_payment_options
from app.services.saas_subscription_admin import get_restaurant_subscription_detail
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent, SaaSCompanyReceipt

TENANT_CLOSURE = 9861
TENANT_INVITE_FAIL = 9862
VALID_CPF = "52998224725"


class _ClosureFakeAsaas:
    provider_name = "asaas"

    def __init__(self) -> None:
        self.payments: dict[str, dict] = {}
        self.counter = 0

    def _ensure_ready(self) -> None:
        return None

    def is_configured(self) -> bool:
        return True

    def ensure_customer(
        self,
        *,
        tenant_id: int,
        name: str,
        cpf_cnpj: str,
        email: str,
        mobile_phone: str | None = None,
    ) -> NormalizedProviderCustomer:
        return NormalizedProviderCustomer(
            provider="asaas",
            customer_id=f"cus_closure_{tenant_id}",
            external_reference=f"KOMA-TENANT-{tenant_id}",
            raw={"id": f"cus_closure_{tenant_id}"},
        )

    def find_payment_by_external_reference(self, external_reference: str) -> dict | None:
        for item in reversed(list(self.payments.values())):
            if item.get("externalReference") == external_reference and not item.get("deleted") and item.get("status") != "DELETED":
                return dict(item)
        return None

    def create_payment(self, **kwargs) -> dict:
        self.counter += 1
        pid = f"pay_closure_{self.counter}"
        payload = {
            "id": pid,
            "customer": kwargs["customer_id"],
            "externalReference": kwargs["external_reference"],
            "value": float(kwargs["value"]),
            "netValue": float(Decimal(str(kwargs["value"])) - Decimal("0.99")),
            "status": "PENDING",
            "deleted": False,
            "billingType": "PIX",
            "invoiceUrl": f"https://sandbox.asaas.com/i/{pid}",
            "dueDate": kwargs["due_date"].isoformat(),
        }
        self.payments[pid] = payload
        return dict(payload)

    def get_pix_qr_code(self, payment_id: str) -> dict:
        return {
            "payload": f"000201PIX_{payment_id}",
            "encodedImage": "iVBORw0KGgo=",
            "expirationDate": "2027-12-31 23:59:59",
        }

    def get_payment(self, payment_id: str) -> dict:
        if payment_id not in self.payments:
            raise SaasAsaasError("Cobrança não encontrada.", status_code=404)
        return dict(self.payments[payment_id])

    def normalize_payment(self, payment: dict, pix_qr: dict | None = None) -> dict:
        return SaasAsaasService.normalize_payment(self, payment, pix_qr=pix_qr)

    def get_payment_billing_info(self, payment_id: str) -> dict:
        return {"pix": self.get_pix_qr_code(payment_id)}

    def cancel_payment(self, payment_id: str) -> dict:
        if payment_id in self.payments:
            self.payments[payment_id]["deleted"] = True
        return {"deleted": True, "id": payment_id}


def _cleanup(db, tenant_id: int) -> None:
    db.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(SaaSCompanyReceipt).filter(SaaSCompanyReceipt.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(ContractInvite).filter(ContractInvite.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(ContractAcceptance).filter(ContractAcceptance.protocol.like(f"KOMA-CLOSURE-{tenant_id}%")).delete(synchronize_session=False)
    db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(Usuario).filter(Usuario.restaurante_id == tenant_id).delete(synchronize_session=False)
    db.query(Restaurante).filter(Restaurante.id == tenant_id).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def _clean_closure_tenants():
    Base.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    ContractEvidenceBase.metadata.create_all(bind=engine)
    restaurant_trials.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)
    with SessionLocal() as db:
        _cleanup(db, TENANT_CLOSURE)
        _cleanup(db, TENANT_INVITE_FAIL)
    yield
    with SessionLocal() as db:
        _cleanup(db, TENANT_CLOSURE)
        _cleanup(db, TENANT_INVITE_FAIL)


def _seed_tenant(db, tenant_id: int) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    with tenant_session_scope(db, tenant_id):
        db.add(Restaurante(id=tenant_id, nome=f"Loja Closure {tenant_id}", plano="pocket", billing_mode="subscription", saas_status="active"))
        db.flush()
        user = Usuario(
            restaurante_id=tenant_id,
            nome="Admin Closure",
            email=f"admin{tenant_id}@koma.test.br",
            senha_hash="hash",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        proto = f"KOMA-CLOSURE-{tenant_id}"
        acc_id = str(uuid.uuid4())
        db.add(
            ContractAcceptance(
                id=acc_id,
                protocol=proto,
                request_id=str(uuid.uuid4()),
                contracting_party_name="Admin Closure",
                contracting_party_tax_id_encrypted=encrypt_field(VALID_CPF),
                contracting_party_tax_id_last4="4725",
                restaurant_name=f"Loja Closure {tenant_id}",
                representative_name="Admin Closure",
                representative_tax_id_encrypted=encrypt_field(VALID_CPF),
                representative_tax_id_last4="4725",
                representative_role="Proprietário",
                email=f"admin{tenant_id}@koma.test.br",
                phone="85999990000",
                plan="pocket",
                billing_cycle="monthly",
                fixed_monthly_price=Decimal("79.90"),
                billing_amount=Decimal("79.90"),
                marketplace_rate=Decimal("0.000000"),
                legal_version=LEGAL_VERSION,
                terms_hash="a" * 64,
                commercial_hash="b" * 64,
                dpa_hash="c" * 64,
                privacy_hash="d" * 64,
                terms_snapshot="{}",
                commercial_snapshot="{}",
                dpa_snapshot="{}",
                privacy_snapshot="{}",
                legal_source_commit=LEGAL_SOURCE_COMMIT,
                legal_source_blob_sha=LEGAL_SOURCE_BLOB_SHA,
                source_ip_encrypted=encrypt_field("127.0.0.1"),
                source_ip_hash="e" * 64,
                user_agent="pytest",
                user_agent_hash="f" * 64,
                receipt_snapshot_encrypted=encrypt_field(
                    '{"contractingParty":{"taxId":"' + VALID_CPF + '"},"commercial":{"plan":"pocket","billingCycle":"monthly","fixedMonthlyPrice":"79.90","billingAmount":"79.90","annualMonthlyEquivalent":null,"marketplaceRate":"0.000000","pricingVersion":"2026-11-business-v4"},"documents":{"version":"3.8"}}'
                ),
            )
        )
        db.add(
            RestaurantContractAcceptance(
                id=str(uuid.uuid4()),
                acceptance_id=acc_id,
                restaurante_id=tenant_id,
            )
        )
        db.add(
            SaaSCommercialGrant(
                restaurante_id=tenant_id,
                cohort_code="founders_5",
                fixed_monthly_price=Decimal("79.90"),
                free_addon_licenses=True,
                active=True,
                granted_by="superadmin",
                reason="Closure test grant",
            )
        )
        db.add(
            SaaSSubscription(
                restaurante_id=tenant_id,
                provider="asaas",
                payment_method_type="pix",
                status="past_due",
                billing_cycle="monthly",
                trial_started_at=now - dt.timedelta(days=10),
                trial_ends_at=now - dt.timedelta(days=3),
                current_period_start=now - dt.timedelta(days=3),
                current_period_end=now - dt.timedelta(days=1),
                payer_name="Admin Closure",
                payer_email=f"admin{tenant_id}@koma.test.br",
            )
        )
        db.commit()
        return str(user.id)


def test_deleted_flag_restored_conflict_and_settlement_protection():
    fake = _ClosureFakeAsaas()
    with SessionLocal() as db:
        _seed_tenant(db, TENANT_CLOSURE)
        with tenant_session_scope(db, TENANT_CLOSURE):
            charge1 = ensure_asaas_invoice_charge(
                db,
                restaurant_id=TENANT_CLOSURE,
                payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                payer_cpf_cnpj=VALID_CPF,
                asaas_service=fake,
            )
            pid1 = charge1["paymentId"]
            inv_id = charge1["invoiceId"]

            # 1) Asaas comunica remoção via deleted=True mantendo status="PENDING"
            fake.payments[pid1]["deleted"] = True
            res_del = reconcile_asaas_payment_event(
                db,
                event_id="evt_del_flag_1",
                event_type="PAYMENT_DELETED",
                payment_payload=fake.payments[pid1],
                asaas_service=fake,
            )
            assert res_del["reconciled"] is True
            inv = db.query(DirectPixFeeInvoice).filter_by(id=inv_id).one()
            assert inv.status == "canceled"
            assert inv.provider_status == "DELETED"

            # Replay idempotente
            res_del_replay = reconcile_asaas_payment_event(
                db,
                event_id="evt_del_flag_1",
                event_type="PAYMENT_DELETED",
                payment_payload=fake.payments[pid1],
                asaas_service=fake,
            )
            assert res_del_replay["duplicate"] is True
            assert res_del_replay["reconciled"] is False

            # 2) Restauração pelo mesmo ID reabre a mesma fatura sem quitar nem liberar acesso silenciosamente
            fake.payments[pid1]["deleted"] = False
            fake.payments[pid1]["status"] = "PENDING"
            res_rest = reconcile_asaas_payment_event(
                db,
                event_id="evt_rest_same_1",
                event_type="PAYMENT_RESTORED",
                payment_payload=fake.payments[pid1],
                asaas_service=fake,
            )
            assert res_rest["reconciled"] is True
            db.refresh(inv)
            assert inv.status == "open"
            assert inv.provider_payment_id == pid1

            # 3) Remove novamente com deleted=True; worker (allow_reissue=False) bloqueia, manual (allow_reissue=True) reemite
            fake.payments[pid1]["deleted"] = True
            rec_poll = reconcile_asaas_invoice_status(
                db,
                restaurant_id=TENANT_CLOSURE,
                invoice_id=inv_id,
                asaas_service=fake,
            )
            assert rec_poll["status"] == "canceled"

            with pytest.raises(HTTPException) as exc_worker:
                ensure_asaas_invoice_charge(
                    db,
                    restaurant_id=TENANT_CLOSURE,
                    payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                    payer_cpf_cnpj=VALID_CPF,
                    allow_reissue=False,
                    asaas_service=fake,
                )
            assert exc_worker.value.status_code == 409

            charge2 = ensure_asaas_invoice_charge(
                db,
                restaurant_id=TENANT_CLOSURE,
                payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                payer_cpf_cnpj=VALID_CPF,
                allow_reissue=True,
                asaas_service=fake,
            )
            pid2 = charge2["paymentId"]
            assert pid2 != pid1
            db.refresh(inv)
            assert pid1 in (inv.previous_payment_ids or [])
            assert inv.provider_payment_id == pid2

            # 4) Cobrança antiga (pid1) volta após substituta (pid2) -> sinaliza conflito e interrompe novas emissões
            fake.payments[pid1]["deleted"] = False
            fake.payments[pid1]["status"] = "PENDING"
            res_conflict = reconcile_asaas_payment_event(
                db,
                event_id="evt_conflict_old_1",
                event_type="PAYMENT_RESTORED",
                payment_payload=fake.payments[pid1],
                asaas_service=fake,
            )
            assert res_conflict["conflict"] is True
            assert res_conflict["reason"] == "restored_superseded_payment"
            db.refresh(inv)
            op_state = derive_invoice_operator_state(inv)
            assert op_state["operatorStatus"] == "divergência"
            assert op_state["hasConflict"] is True

            with pytest.raises(HTTPException) as exc_conflict:
                ensure_asaas_invoice_charge(
                    db,
                    restaurant_id=TENANT_CLOSURE,
                    payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                    payer_cpf_cnpj=VALID_CPF,
                    allow_reissue=True,
                    asaas_service=fake,
                )
            assert exc_conflict.value.status_code == 409

            # 5) Remoção fora de ordem não desfaz quitação já confirmada
            inv.payment_payload = {k: v for k, v in (inv.payment_payload or {}).items() if k != "asaas_conflict"}
            db.commit()
            fake.payments[pid2]["status"] = "RECEIVED"
            assert reconcile_asaas_payment_event(
                db,
                event_id="evt_paid_2",
                event_type="PAYMENT_RECEIVED",
                payment_payload=fake.payments[pid2],
                asaas_service=fake,
            )["reconciled"] is True
            fake.payments[pid2]["deleted"] = True
            fake.payments[pid2]["status"] = "DELETED"
            res_del_after = reconcile_asaas_payment_event(
                db,
                event_id="evt_del_after_paid",
                event_type="PAYMENT_DELETED",
                payment_payload=fake.payments[pid2],
                asaas_service=fake,
            )
            assert res_del_after["reason"] == "deleted_after_settled"
            db.refresh(inv)
            assert inv.status == "paid"


def test_refund_operator_states_and_ui_visibility():
    fake = _ClosureFakeAsaas()
    with SessionLocal() as db:
        user_id = _seed_tenant(db, TENANT_CLOSURE)
        with tenant_session_scope(db, TENANT_CLOSURE):
            charge = ensure_asaas_invoice_charge(
                db,
                restaurant_id=TENANT_CLOSURE,
                payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                payer_cpf_cnpj=VALID_CPF,
                asaas_service=fake,
            )
            pid = charge["paymentId"]

            # Pendente antes do pagamento
            detail_pending = get_restaurant_subscription_detail(db, TENANT_CLOSURE)
            assert detail_pending["invoices"][0]["operatorStatus"] == "pendente"

            # Pago após recebimento
            fake.payments[pid]["status"] = "RECEIVED"
            reconcile_asaas_payment_event(
                db,
                event_id="evt_paid_ui",
                event_type="PAYMENT_RECEIVED",
                payment_payload=fake.payments[pid],
                asaas_service=fake,
            )
            detail_paid = get_restaurant_subscription_detail(db, TENANT_CLOSURE)
            assert detail_paid["invoices"][0]["operatorStatus"] == "pago"
            assert detail_paid["invoices"][0]["grossAmount"] is not None
            assert detail_paid["invoices"][0]["providerFeeAmount"] is not None
            assert detail_paid["invoices"][0]["netAmount"] is not None

            # Estorno em andamento -> visível no Meu Plano e Super Admin sem revogar acesso
            reconcile_asaas_payment_event(
                db,
                event_id="evt_refund_progress",
                event_type="PAYMENT_REFUND_IN_PROGRESS",
                payment_payload=fake.payments[pid],
                asaas_service=fake,
            )
            detail_prog = get_restaurant_subscription_detail(db, TENANT_CLOSURE)
            assert detail_prog["invoices"][0]["operatorStatus"] == "estorno em andamento"

            # Falha de estorno -> divergência sem revogar acesso
            reconcile_asaas_payment_event(
                db,
                event_id="evt_refund_denied",
                event_type="PAYMENT_REFUND_DENIED",
                payment_payload=fake.payments[pid],
                asaas_service=fake,
            )
            detail_denied = get_restaurant_subscription_detail(db, TENANT_CLOSURE)
            assert detail_denied["invoices"][0]["operatorStatus"] == "divergência"

        client = TestClient(app)
        token = create_access_token(subject=str(user_id), restaurante_id=TENANT_CLOSURE, role="admin", token_version=1)
        res_sub = client.get("/api/subscription", headers={"Authorization": f"Bearer {token}"})
        assert res_sub.status_code == 200
        cur_inv = res_sub.json()["subscription"]["currentInvoice"]
        assert cur_inv["operatorStatus"] == "divergência"
        assert "Estorno recusado" in cur_inv["operatorNextStep"]


def test_invite_accept_payer_synced_reflects_real_asaas_result(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_INVITE_FAIL):
            db.add(Restaurante(id=TENANT_INVITE_FAIL, nome="Loja Sync Fail", plano="pocket", billing_mode="subscription"))
            db.commit()

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)

    def _boom(**kwargs):
        raise SaasAsaasError("Asaas timeout", status_code=503)

    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _boom)

    client = TestClient(app)
    super_token = create_access_token(subject="superadmin_test", restaurante_id=0, role="superadmin")
    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers={"Authorization": f"Bearer {super_token}"},
        json={
            "restaurant_id": TENANT_INVITE_FAIL,
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "auto_release_on_accept": False,
            "expires_hours": 24,
        },
    )
    assert res_invite.status_code == 201, res_invite.text
    raw_token = res_invite.json()["token"]
    res = client.post(
        "/api/contracts/invite/accept",
        json={
            "request_id": str(uuid.uuid4()),
            "token": raw_token,
            "contracting_party_name": "Dona Ana Sync",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": "Loja Sync Fail",
            "representative_name": "Dona Ana Sync",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietária",
            "email": "ana9862@koma.test.br",
            "phone": "85999998888",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": {
                "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
                "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
                "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
                "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
            },
        },
        headers={"cf-connecting-ip": "203.0.113.99", "user-agent": "KomaTest/1.0"},
    )
    assert res.status_code == 201, res.text
    assert res.json()["payerSynced"] is False


def test_conventional_pix_does_not_enable_card_boleto_or_pix_automatic():
    options = build_checkout_payment_options(plan_id="pocket", billing_cycle="mensal")
    by_method = {opt["method"]: opt for opt in options["options"]}
    assert by_method["pix"]["available"] is True
    assert by_method["credit_card"]["available"] is False
    assert by_method["boleto"]["available"] is False
    assert by_method["pix_automatic"]["available"] is False


def test_late_refund_in_progress_and_denied_after_terminal_refunded_are_ignored():
    fake = _ClosureFakeAsaas()
    with SessionLocal() as db:
        _seed_tenant(db, TENANT_CLOSURE)
        with tenant_session_scope(db, TENANT_CLOSURE):
            charge = ensure_asaas_invoice_charge(
                db,
                restaurant_id=TENANT_CLOSURE,
                payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                payer_cpf_cnpj=VALID_CPF,
                asaas_service=fake,
            )
            pid = charge["paymentId"]
            inv_id = charge["invoiceId"]

            # 1) Liquida pagamento
            fake.payments[pid]["status"] = "RECEIVED"
            fake.payments[pid]["netValue"] = 99.11
            reconcile_asaas_payment_event(
                db,
                event_id="evt_late_paid_1",
                event_type="PAYMENT_RECEIVED",
                payment_payload=fake.payments[pid],
                asaas_service=fake,
            )

            # 2) Estorno integral terminal
            fake.payments[pid]["status"] = "REFUNDED"
            res_ref = reconcile_asaas_payment_event(
                db,
                event_id="evt_late_refunded_1",
                event_type="PAYMENT_REFUNDED",
                payment_payload=fake.payments[pid],
                asaas_service=fake,
            )
            assert res_ref["reconciled"] is True
            inv = db.query(DirectPixFeeInvoice).filter_by(id=inv_id).one()
            assert inv.status == "refunded"

            # 3) Eventos out-of-order atrasados (PAYMENT_REFUND_IN_PROGRESS e PAYMENT_REFUND_DENIED)
            for evt_id, evt_type in [
                ("evt_late_in_progress_after_ref", "PAYMENT_REFUND_IN_PROGRESS"),
                ("evt_late_denied_after_ref", "PAYMENT_REFUND_DENIED"),
            ]:
                res_late = reconcile_asaas_payment_event(
                    db,
                    event_id=evt_id,
                    event_type=evt_type,
                    payment_payload=fake.payments[pid],
                    asaas_service=fake,
                )
                assert res_late["reconciled"] is False
                assert res_late["reason"] == "event_after_refund"

            db.refresh(inv)
            assert inv.status == "refunded"
            op_state = derive_invoice_operator_state(inv)
            assert op_state["operatorStatus"] == "estornada"
            assert op_state["refundState"] == "refunded"
            assert op_state["hasConflict"] is False


def test_asaas_webhook_broadcasts_billing_updated_and_skips_duplicate_replay(monkeypatch):
    fake = _ClosureFakeAsaas()
    with SessionLocal() as db:
        _seed_tenant(db, TENANT_CLOSURE)
        with tenant_session_scope(db, TENANT_CLOSURE):
            charge = ensure_asaas_invoice_charge(
                db,
                restaurant_id=TENANT_CLOSURE,
                payer_email=f"admin{TENANT_CLOSURE}@koma.test.br",
                payer_cpf_cnpj=VALID_CPF,
                asaas_service=fake,
            )
            pid = charge["paymentId"]
            inv_id = charge["invoiceId"]
            fake.payments[pid]["status"] = "RECEIVED"
            fake.payments[pid]["netValue"] = 99.11

    from app.websocket_manager import manager

    tenant_events: list[tuple[dict, int | None]] = []
    super_events: list[tuple[str, str | None]] = []

    monkeypatch.setattr(default_saas_asaas_service, "verify_webhook_token", lambda token: token == "wh-tok-test")
    monkeypatch.setattr(default_saas_asaas_service, "get_payment", fake.get_payment)
    monkeypatch.setattr(
        manager,
        "broadcast_sync",
        lambda msg, restaurante_id=None, **kwargs: tenant_events.append((dict(msg), restaurante_id)),
    )
    monkeypatch.setattr(
        manager,
        "broadcast_super_admin_sync",
        lambda scope="all", *, reason=None: super_events.append((scope, reason)),
    )

    client = TestClient(app)
    webhook_body = {
        "id": f"evt_ws_paid_{uuid.uuid4().hex[:8]}",
        "event": "PAYMENT_RECEIVED",
        "payment": fake.payments[pid],
    }

    res1 = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers={"asaas-access-token": "wh-tok-test"},
        json=webhook_body,
    )
    assert res1.status_code == 200, res1.text
    assert res1.json()["reconciled"] is True
    assert len(tenant_events) == 1
    assert tenant_events[0][0]["event"] == "billing_updated"
    assert tenant_events[0][0]["event_type"] == "PAYMENT_RECEIVED"
    assert tenant_events[0][0]["invoice_id"] == inv_id
    assert tenant_events[0][1] == TENANT_CLOSURE
    assert len(super_events) == 1
    assert super_events[0][0] == "billing"

    # Replay idempotente nao deve reemitir broadcast duplicado
    res2 = client.post(
        "/api/integrations/saas-billing/asaas/webhook",
        headers={"asaas-access-token": "wh-tok-test"},
        json=webhook_body,
    )
    assert res2.status_code == 200, res2.text
    assert res2.json().get("duplicate") is True
    assert len(tenant_events) == 1
    assert len(super_events) == 1
