from decimal import Decimal
import datetime as dt

import pytest
from fastapi import HTTPException

from app.database import SessionLocal, tenant_session_scope
from app.models import Restaurante
from app.saas_billing_models import SaaSSubscription
from app.services.saas_asaas_billing import _resolve_auto_billing_payer
from app.services.saas_subscription_admin import (
    get_restaurant_subscription_detail,
    sync_subscription_with_asaas,
    update_subscription_payer,
)


class _FakeAsaasService:
    def __init__(self) -> None:
        self.customers_created = 0
        self.subscriptions_created = 0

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
        rest = Restaurante(nome="Restaurante Asaas Sync QA", plano="pro")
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
