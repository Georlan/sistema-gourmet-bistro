from decimal import Decimal
import datetime as dt

import pytest
from fastapi import HTTPException

from app.database import SessionLocal, tenant_session_scope
from app.models import DirectPixFeeInvoice, Restaurante
from app.saas_billing_models import SaaSSubscription
from app.services.saas_asaas import SaasAsaasService
from app.services.saas_asaas_billing import _resolve_auto_billing_payer, reconcile_asaas_payment_event
from app.super_admin_finance_models import SaaSBillingWebhookEvent
from app.services.saas_subscription_admin import (
    get_restaurant_subscription_detail,
    sync_subscription_with_asaas,
    update_subscription_payer,
)


class _FakeAsaasService:
    provider_name = "asaas"

    def __init__(self) -> None:
        self.customers_created = 0
        self.subscriptions_created = 0
        self.last_subscription_value: float | None = None
        self.payment_payload: dict | None = None

    def get_payment(self, payment_id: str):
        if self.payment_payload and self.payment_payload.get("id") == payment_id:
            return self.payment_payload
        raise AssertionError(f"Unexpected get_payment({payment_id})")

    def normalize_payment(self, payment: dict):
        return SaasAsaasService.normalize_payment(self, payment)

    def ensure_customer(self, *, external_reference: str, name: str, email: str, cpf_cnpj: str | None = None):
        self.customers_created += 1
        return {
            "id": "cus_test_001",
            "externalReference": external_reference,
            "name": name,
            "email": email,
            "cpfCnpj": cpf_cnpj,
        }

    def create_subscription(
        self,
        *,
        customer_id: str,
        value: Decimal,
        next_due_date: dt.date,
        cycle: str,
        description: str,
        external_reference: str,
        billing_type: str = "UNDEFINED",
        pix_automatic_authorization_mode: str | None = None,
    ):
        self.subscriptions_created += 1
        self.last_subscription_value = float(value)
        return {
            "id": "sub_test_001",
            "customer": customer_id,
            "value": float(value),
            "nextDueDate": next_due_date.isoformat(),
            "cycle": cycle,
            "billingType": billing_type,
        }


def test_update_payer_and_sync_asaas_subscription():
    fake_asaas = _FakeAsaasService()
    with SessionLocal() as db:
        rest = Restaurante(nome="Restaurante Asaas Sync QA", plano="pro", billing_mode="legacy")
        db.add(rest)
        db.commit()
        db.refresh(rest)
        rid = int(rest.id)

        with tenant_session_scope(db, rid):
            with pytest.raises(HTTPException) as exc_info:
                update_subscription_payer(
                    db,
                    rid,
                    payer_name="Pagador QA",
                    payer_email="financeiro@qa.com.br",
                    payer_cpf_cnpj="123",
                    actor="superadmin",
                    reason="Teste validação CPF inválido",
                )
            assert exc_info.value.status_code == 422

            res = update_subscription_payer(
                db,
                rid,
                payer_name="Pagador QA",
                payer_email="financeiro@qa.com.br",
                payer_cpf_cnpj="123.456.789-01",
                actor="superadmin",
                reason="Cadastro de pagador para cobrança Asaas",
            )
            assert res["updated"] is True
            readiness = res["detail"]["payerReadiness"]
            assert readiness["hasEmail"] is True
            assert readiness["emailPreview"] == "financeiro@qa.com.br"
            assert readiness["hasTaxId"] is True
            assert readiness["taxIdMasked"] == "***8901"

            sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == rid).one()
            assert sub.payer_tax_id_encrypted and "12345678901" not in sub.payer_tax_id_encrypted
            sub.status = "active"
            sub.provider = "asaas"
            db.commit()

            email, name, tax_id = _resolve_auto_billing_payer(
                db, restaurant_id=rid, restaurant=rest, subscription=sub
            )
            assert email == "financeiro@qa.com.br"
            assert name == "Pagador QA"
            assert tax_id == "12345678901"

            sync_res = sync_subscription_with_asaas(
                db,
                rid,
                create_recurring_subscription=True,
                actor="superadmin",
                reason="Ativar assinatura recorrente no Asaas",
                asaas_service=fake_asaas,
            )
            assert sync_res["synced"] is True
            assert sync_res["providerCustomerId"] == "cus_test_001"
            assert sync_res["providerSubscriptionId"] == "sub_test_001"
            assert fake_asaas.customers_created == 1
            assert fake_asaas.subscriptions_created == 1

            # Idempotência: segunda chamada não cria assinatura duplicada
            sync_again = sync_subscription_with_asaas(
                db,
                rid,
                create_recurring_subscription=True,
                actor="superadmin",
                reason="Re-sincronizar sem duplicar",
                asaas_service=fake_asaas,
            )
            assert sync_again["providerSubscriptionId"] == "sub_test_001"
            assert fake_asaas.subscriptions_created == 1

            detail = get_restaurant_subscription_detail(db, rid)
            assert detail["subscription"]["providerCustomerId"] == "cus_test_001"
            assert detail["subscription"]["providerSubscriptionId"] == "sub_test_001"

            # Webhook de pagamento recorrente (koma-sub-{rid}) deve criar/baixar fatura automaticamente
            fake_asaas.payment_payload = {
                "id": "pay_sub_cycle_001",
                "customer": "cus_test_001",
                "subscription": "sub_test_001",
                "externalReference": f"koma-sub-{rid}",
                "value": fake_asaas.last_subscription_value,
                "status": "RECEIVED",
                "dueDate": "2026-12-10",
                "billingType": "PIX",
                "invoiceUrl": "https://www.asaas.com/i/pay_sub_cycle_001",
                "clientPaymentDate": "2026-12-02",
            }
            SaaSBillingWebhookEvent.__table__.create(bind=db.get_bind(), checkfirst=True)
            wh_res = reconcile_asaas_payment_event(
                db,
                event_id="evt_sub_cycle_001",
                event_type="PAYMENT_RECEIVED",
                payment_payload=fake_asaas.payment_payload,
                asaas_service=fake_asaas,
            )
            assert wh_res["reconciled"] is True, wh_res
            inv = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == rid,
                    DirectPixFeeInvoice.provider_payment_id == "pay_sub_cycle_001",
                )
                .one()
            )
            assert inv.status == "paid"
