from decimal import Decimal
import datetime as dt

import pytest
from fastapi import HTTPException

from app.database import SessionLocal, tenant_session_scope
from app.models import DirectPixFeeInvoice, Restaurante
from app.saas_billing_models import SaaSSubscription
from app.services.saas_asaas import NormalizedProviderCustomer, SaasAsaasError, SaasAsaasService
from app.services.saas_asaas_billing import (
    _cycle_billing_type,
    _resolve_auto_billing_payer,
    ensure_asaas_invoice_charge,
    is_subscription_eligible_for_auto_billing,
    reconcile_asaas_payment_event,
    reconcile_asaas_subscription_event,
)
from app.services.saas_subscription_admin import (
    emit_restaurant_eligible_invoice,
    get_restaurant_subscription_detail,
    pull_subscription_from_asaas,
    sync_subscription_with_asaas,
    update_subscription_payer,
)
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

    def ensure_customer(
        self,
        *,
        tenant_id: int,
        name: str,
        email: str,
        cpf_cnpj: str | None = None,
        mobile_phone: str | None = None,
    ) -> NormalizedProviderCustomer:
        self.customers_created += 1
        external_reference = f"KOMA-TENANT-{int(tenant_id)}"
        return NormalizedProviderCustomer(
            provider=self.provider_name,
            customer_id="cus_test_001",
            external_reference=external_reference,
            raw={
                "id": "cus_test_001",
                "externalReference": external_reference,
                "name": name,
                "email": email,
                "cpfCnpj": cpf_cnpj,
                "mobilePhone": mobile_phone,
            },
        )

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
            sub.trial_started_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=10)
            sub.trial_ends_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=3)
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

            # Autoridade única por ciclo: com provider_subscription_id ativo, worker e emissão avulsa ficam bloqueados
            rest.billing_mode = "subscription"
            db.commit()
            eligible, reason, _meta = is_subscription_eligible_for_auto_billing(db, sub)
            assert eligible is False
            assert reason == "managed_by_asaas_recurring_subscription"

            with pytest.raises(HTTPException) as exc_emit:
                emit_restaurant_eligible_invoice(
                    db,
                    rid,
                    actor="superadmin",
                    reason="Tentativa de emissão avulsa concorrente",
                    asaas_service=fake_asaas,
                )
            assert exc_emit.value.status_code == 409

            with pytest.raises(HTTPException) as exc_charge:
                ensure_asaas_invoice_charge(
                    db,
                    restaurant_id=rid,
                    payer_email="financeiro@qa.com.br",
                    asaas_service=fake_asaas,
                )
            assert exc_charge.value.status_code == 409


def test_cycle_billing_type_and_recurring_guards():
    assert _cycle_billing_type("pix") == "PIX"
    assert _cycle_billing_type("boleto") == "BOLETO"
    assert _cycle_billing_type("credit_card") == "CREDIT_CARD"
    with pytest.raises(ValueError):
        _cycle_billing_type("pix_automatic")
    with pytest.raises(ValueError):
        _cycle_billing_type("desconhecido")

    class _CancelThenFailCreateAsaas(_FakeAsaasService):
        def __init__(self) -> None:
            super().__init__()
            self.cancelled: list[str] = []

        def cancel_subscription(self, subscription_id: str):
            self.cancelled.append(subscription_id)
            return {"deleted": True, "id": subscription_id}

        def create_subscription(self, **kwargs):
            raise SaasAsaasError("Simulated create failure", status_code=502)

    fake = _CancelThenFailCreateAsaas()
    with SessionLocal() as db:
        rest = Restaurante(nome="Restaurante Guards QA", plano="pro", billing_mode="subscription")
        db.add(rest)
        db.commit()
        db.refresh(rest)
        rid = int(rest.id)

        with tenant_session_scope(db, rid):
            update_subscription_payer(
                db,
                rid,
                payer_name="Pagador Guards",
                payer_email="guards@qa.com.br",
                payer_cpf_cnpj="123.456.789-01",
                actor="superadmin",
                reason="Setup pagador guards",
            )
            sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == rid).one()
            sub.status = "active"
            sub.provider = "asaas"
            sub.trial_started_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=8)
            sub.trial_ends_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)

            # Sem aceite comercial nem grant Founders -> bloqueado (409)
            db.commit()
            with pytest.raises(HTTPException) as exc_no_terms:
                sync_subscription_with_asaas(
                    db,
                    rid,
                    create_recurring_subscription=True,
                    actor="superadmin",
                    reason="Tentar sem aceite",
                    asaas_service=fake,
                )
            assert exc_no_terms.value.status_code == 409

            # Modalidade não homologada (credit_card) -> bloqueado (409)
            sub.payment_method_type = "credit_card"
            db.commit()
            with pytest.raises(HTTPException) as exc_method:
                sync_subscription_with_asaas(
                    db,
                    rid,
                    create_recurring_subscription=True,
                    actor="superadmin",
                    reason="Tentar cartão não homologado",
                    asaas_service=fake,
                )
            assert exc_method.value.status_code == 409

            # Cancelamento seguido de falha na criação -> limpa provider_subscription_id no banco
            rest.billing_mode = "legacy"
            sub.payment_method_type = "pix"
            sub.provider_subscription_id = "sub_old_999"
            db.commit()
            with pytest.raises(HTTPException) as exc_fail_create:
                sync_subscription_with_asaas(
                    db,
                    rid,
                    create_recurring_subscription=True,
                    replace_existing_subscription=True,
                    actor="superadmin",
                    reason="Recriar com falha simulada",
                    asaas_service=fake,
                )
            assert exc_fail_create.value.status_code == 502
            assert fake.cancelled == ["sub_old_999"]
            db.refresh(sub)
            assert sub.provider_subscription_id is None


def test_bidirectional_pull_and_subscription_webhook():
    class _BidirectionalAsaas(_FakeAsaasService):
        def __init__(self) -> None:
            super().__init__()
            self.sub_record: dict = {}

        def find_subscriptions(self, *, customer_id=None, external_reference=None, limit=10):
            if self.sub_record and (
                (external_reference and self.sub_record.get("externalReference") == external_reference)
                or (customer_id and self.sub_record.get("customer") == customer_id)
            ):
                return [self.sub_record]
            return []

        def get_subscription(self, subscription_id: str):
            if self.sub_record and self.sub_record.get("id") == subscription_id:
                return self.sub_record
            raise SaasAsaasError("Not found", status_code=404)

        def get_customer(self, customer_id: str):
            if customer_id == "cus_foreign_999":
                return {"id": customer_id, "externalReference": "KOMA-TENANT-999999"}
            return {"id": customer_id, "externalReference": f"KOMA-TENANT-{rid}"}

    fake = _BidirectionalAsaas()
    with SessionLocal() as db:
        from app.subscription import legacy_v25_annual_total

        rest = Restaurante(nome="Restaurante Bidirecional QA", plano="pro", billing_mode="legacy")
        db.add(rest)
        db.commit()
        db.refresh(rest)
        rid = int(rest.id)

        with tenant_session_scope(db, rid):
            sub = SaaSSubscription(
                restaurante_id=rid,
                provider="asaas",
                status="active",
                billing_cycle="monthly",
                payment_method_type="pix",
                trial_started_at=dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=10),
            )
            db.add(sub)
            db.commit()

            # 1. Valor divergente do contrato/benefício -> bloqueia (409)
            fake.sub_record = {
                "id": "sub_direct_asaas_01",
                "customer": "cus_direct_asaas_01",
                "externalReference": f"koma-sub-{rid}",
                "status": "ACTIVE",
                "cycle": "YEARLY",
                "value": 99.90,
            }
            with pytest.raises(HTTPException) as exc_val:
                pull_subscription_from_asaas(
                    db,
                    rid,
                    actor="superadmin",
                    reason="Valor divergente",
                    asaas_service=fake,
                )
            assert exc_val.value.status_code == 409

            # 2. Assinatura de outro restaurante -> bloqueia (409)
            fake.sub_record["externalReference"] = f"koma-sub-{rid + 99}"
            fake.sub_record["value"] = float(legacy_v25_annual_total("pro"))
            with pytest.raises(HTTPException) as exc_other:
                pull_subscription_from_asaas(
                    db,
                    rid,
                    provider_subscription_id="sub_direct_asaas_01",
                    actor="superadmin",
                    reason="Assinatura de outro restaurante",
                    asaas_service=fake,
                )
            assert exc_other.value.status_code == 409

            # 3. Puxar assinatura válida correspondente
            fake.sub_record["externalReference"] = f"koma-sub-{rid}"
            pulled = pull_subscription_from_asaas(
                db,
                rid,
                actor="superadmin",
                reason="Puxar assinatura criada direto no Asaas",
                asaas_service=fake,
            )
            assert pulled["pulled"] is True
            assert pulled["foundSubscription"] is True
            assert pulled["providerCustomerId"] == "cus_direct_asaas_01"
            assert pulled["providerSubscriptionId"] == "sub_direct_asaas_01"
            db.refresh(sub)
            assert sub.billing_cycle == "annual"

            # 4. Impedir sobrescrever recorrência ativa diferente
            fake.sub_record = {
                "id": "sub_other_active_02",
                "customer": "cus_direct_asaas_01",
                "externalReference": f"koma-sub-{rid}",
                "status": "ACTIVE",
                "cycle": "YEARLY",
                "value": float(legacy_v25_annual_total("pro")),
            }
            with pytest.raises(HTTPException) as exc_overwrite:
                pull_subscription_from_asaas(
                    db,
                    rid,
                    provider_subscription_id="sub_other_active_02",
                    actor="superadmin",
                    reason="Tentar sobrescrever ativa",
                    asaas_service=fake,
                )
            assert exc_overwrite.value.status_code == 409

            # 5. Evento antigo de assinatura recriada deve ser ignorado (stale_subscription_event)
            SaaSBillingWebhookEvent.__table__.create(bind=db.get_bind(), checkfirst=True)
            stale_wh = reconcile_asaas_subscription_event(
                db,
                event_id="evt_sub_stale_01",
                event_type="SUBSCRIPTION_INACTIVATED",
                subscription_payload={
                    "id": "sub_other_active_02",
                    "customer": "cus_direct_asaas_01",
                    "externalReference": f"koma-sub-{rid}",
                    "status": "INACTIVE",
                },
                asaas_service=fake,
            )
            assert stale_wh["reconciled"] is False
            assert stale_wh["reason"] == "stale_subscription_event"

            # 6. Webhook SUBSCRIPTION_INACTIVATED da assinatura ativa atual limpa provider_subscription_id
            fake.sub_record = {
                "id": "sub_direct_asaas_01",
                "customer": "cus_direct_asaas_01",
                "externalReference": f"koma-sub-{rid}",
                "status": "INACTIVE",
            }
            wh = reconcile_asaas_subscription_event(
                db,
                event_id="evt_sub_inact_01",
                event_type="SUBSCRIPTION_INACTIVATED",
                subscription_payload=fake.sub_record,
                asaas_service=fake,
            )
            assert wh["reconciled"] is True
            db.refresh(sub)
            assert sub.provider_subscription_id is None

            # 7. Evento antigo recebido depois da remoção do vínculo local -> ignored (already_unlinked_or_stale)
            after_unlink = reconcile_asaas_subscription_event(
                db,
                event_id="evt_sub_after_unlink_01",
                event_type="SUBSCRIPTION_INACTIVATED",
                subscription_payload=fake.sub_record,
                asaas_service=fake,
            )
            assert after_unlink["reconciled"] is False
            assert after_unlink["reason"] == "already_unlinked_or_stale"

            # 8. Evento SUBSCRIPTION_UPDATED com valor divergente do contrato -> disputed (contract_or_amount_mismatch)
            fake.sub_record = {
                "id": "sub_direct_asaas_03",
                "customer": "cus_direct_asaas_01",
                "externalReference": f"koma-sub-{rid}",
                "status": "ACTIVE",
                "cycle": "YEARLY",
                "value": 10.00,
            }
            bad_val_wh = reconcile_asaas_subscription_event(
                db,
                event_id="evt_sub_bad_val_01",
                event_type="SUBSCRIPTION_UPDATED",
                subscription_payload=fake.sub_record,
                asaas_service=fake,
            )
            assert bad_val_wh["reconciled"] is False
            assert bad_val_wh["reason"] == "contract_or_amount_mismatch"

            # 9. Importação apenas por ID do cliente: rejeita cliente de outro tenant (409) e aceita cliente válido
            fake.sub_record = {}
            sub.provider_customer_id = None
            db.commit()
            with pytest.raises(HTTPException) as exc_foreign_cust:
                pull_subscription_from_asaas(
                    db,
                    rid,
                    provider_customer_id="cus_foreign_999",
                    actor="superadmin",
                    reason="Tentar vincular cliente de outro restaurante",
                    asaas_service=fake,
                )
            assert exc_foreign_cust.value.status_code == 409

            cust_only = pull_subscription_from_asaas(
                db,
                rid,
                provider_customer_id="cus_only_valid_01",
                actor="superadmin",
                reason="Vincular cliente válido sem assinatura",
                asaas_service=fake,
            )
            assert cust_only["pulled"] is True
            assert cust_only["foundSubscription"] is False
            assert cust_only["providerCustomerId"] == "cus_only_valid_01"
